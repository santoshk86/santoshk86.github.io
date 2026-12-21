---
title: "Producer-Consumer Pipelines in .NET: Channels, Backpressure, and Graceful Shutdown"
pubDatetime: 2026-12-18T12:00:00Z
description: "A queue does not remove overload. It decides where overload goes, and a bounded queue makes that decision explicit."
series: high-performance-dotnet
tags:
  - dotnet
  - dotnet10
  - aspnetcore
  - async
  - concurrency
  - background-jobs
  - performance
  - advanced
---

A queue does not remove overload. It decides where overload goes, and a bounded queue makes that decision explicit. `System.Threading.Channels` provides fast, async-friendly, in-process queues that suit background work, batching, and multi-stage pipelines. The API is small. The design work lies in choosing limits, handling failure, and shutting down cleanly.

Know when a channel is the right tool
------
A channel lives in the memory of one process. Choose it when:

- producers and consumers run in the same process
- work can be lost on a crash, or can be rebuilt from durable state
- the goal is smoothing bursts, batching, or limiting concurrency

Choose a durable broker such as Azure Service Bus when work must survive restarts, be shared across instances, or be retried over hours. If losing one item would require an apology to a customer, that item does not belong only in a channel.

Bound the queue
------
An unbounded channel accepts everything until the process runs out of memory. A bounded channel forces a decision when it is full:

```csharp
var channel = Channel.CreateBounded<ThumbnailJob>(
    new BoundedChannelOptions(capacity: 500)
    {
        FullMode = BoundedChannelFullMode.Wait,
        SingleReader = false,
        SingleWriter = false
    });
```

The full mode is a product decision:

- **Wait:** `WriteAsync` waits for space, so producers slow to the consumer's pace.
- **DropOldest:** discard the oldest item in the queue. This suits live readings where only recent values matter.
- **DropNewest:** discard the newest item already in the queue to make room.
- **DropWrite:** discard the item being written.

With any drop mode, `TryWrite` still returns `true` when an item is discarded. Pass an `itemDropped` callback to `CreateBounded` and count the drops, or the data loss will be invisible.

Choose capacity from time, not instinct
------
Capacity determines the longest wait an accepted item can face. If consumers complete 50 jobs per second and a job is useful only when started within 10 seconds, a queue longer than 500 accepts work that will be late.

```text
capacity = drain rate per second x maximum acceptable wait in seconds
500      = 50                    x 10
```

Large queues do not improve throughput when consumers are the bottleneck. They only delay the moment when callers learn that the system is overloaded.

Turn backpressure into an HTTP response
------
An endpoint should not hold a request open while waiting for queue space. Try to write, and tell the caller when there is no room:

```csharp
app.MapPost("/thumbnails", (
    ThumbnailRequest request,
    ChannelWriter<ThumbnailJob> writer,
    HttpContext context) =>
{
    var job = new ThumbnailJob(Guid.NewGuid(), request.ImageId);

    if (writer.TryWrite(job))
    {
        return Results.Accepted($"/thumbnails/{job.Id}", new { job.Id });
    }

    context.Response.Headers.RetryAfter = "5";
    return Results.StatusCode(StatusCodes.Status503ServiceUnavailable);
});
```

This check requires `BoundedChannelFullMode.Wait`, where `TryWrite` returns `false` on a full channel. A quick, honest rejection lets clients back off. A slow acceptance invites timeouts and duplicate retries.

Consume from a hosted service
------
Run consumers in a `BackgroundService` and create a dependency injection scope for each item, so scoped services such as `DbContext` are never shared:

```csharp
public sealed class ThumbnailWorker(
    ChannelReader<ThumbnailJob> reader,
    IServiceScopeFactory scopes,
    ILogger<ThumbnailWorker> logger) : BackgroundService
{
    private const int WorkerCount = 4;

    protected override Task ExecuteAsync(CancellationToken stoppingToken) =>
        Task.WhenAll(Enumerable.Range(0, WorkerCount)
            .Select(_ => ConsumeAsync(stoppingToken)));

    private async Task ConsumeAsync(CancellationToken stoppingToken)
    {
        await foreach (var job in reader.ReadAllAsync(stoppingToken))
        {
            try
            {
                await using var scope = scopes.CreateAsyncScope();
                var generator = scope.ServiceProvider
                    .GetRequiredService<IThumbnailGenerator>();

                await generator.GenerateAsync(job, stoppingToken);
            }
            catch (Exception ex) when (!stoppingToken.IsCancellationRequested)
            {
                logger.LogError(ex, "Thumbnail job {JobId} failed", job.Id);
            }
        }
    }
}
```

The `try` block belongs inside the loop. Without it, one malformed item ends that consumer, and the queue drains more slowly until nothing drains it at all.

Register the channel as a singleton and expose only the side each component needs:

```csharp
builder.Services.AddSingleton(channel);
builder.Services.AddSingleton(channel.Reader);
builder.Services.AddSingleton(channel.Writer);
builder.Services.AddHostedService<ThumbnailWorker>();
```

Batch for expensive destinations
------
Writing rows one at a time wastes round trips. Collect items until a batch is full or no more are immediately available:

```csharp
while (await reader.WaitToReadAsync(cancellationToken))
{
    var batch = new List<AuditEvent>(capacity: 200);

    while (batch.Count < 200 && reader.TryRead(out var item))
    {
        batch.Add(item);
    }

    if (batch.Count > 0)
    {
        await store.InsertAsync(batch, cancellationToken);
    }
}
```

This loop adapts to load without a timer. When traffic is light, batches are small and latency is low. When traffic is heavy, items accumulate during each insert, so batches grow and throughput rises.

Build multi-stage pipelines
------
When stages have different costs, connect them with separate bounded channels and give each its own concurrency:

```text
download (8 workers) -> [100] -> resize (4 workers) -> [100] -> upload (8 workers)
```

A slow upload fills the second channel, which pauses resizing, which fills the first channel, which pauses downloads. Backpressure travels upstream without any coordination code.

Completion must travel downstream too. When all writers for a stage finish, call `Complete()` on its output channel, passing the exception if the stage failed. Readers then finish their loops naturally. A stage that forgets to complete its writer leaves the next stage waiting forever.

Shut down deliberately
------
During shutdown, the host signals the stopping token and waits for a limited time. Decide what happens to queued items:

- **Abandon:** stop immediately. Acceptable when the work can be rebuilt.
- **Drain:** stop accepting work, call `Complete()` on the writer, and process what remains before the deadline.
- **Persist:** save unprocessed items to durable storage and resume later.

The worker above abandons queued items, because `ReadAllAsync` observes the stopping token. To drain instead, complete the writer when shutdown begins, read without the stopping token, and set the host's `ShutdownTimeout` to cover the worst-case drain. Keep it below the orchestrator's termination grace period, or the process will be killed partway through.

Observe the queue
------
Queue depth is the earliest sign of trouble. Expose it as a gauge, with counters for accepted, rejected, dropped, completed, and failed items:

```csharp
var meter = new Meter("Contoso.Thumbnails");

meter.CreateObservableGauge(
    "thumbnails.queue.depth",
    () => channel.Reader.Count,
    unit: "{job}");
```

Also record how long each item waited before processing. Depth shows that a queue is growing, and wait time shows whether anyone will notice.

Common mistakes to avoid
------
Watch for these issues:

- using unbounded channels for externally triggered work
- choosing a drop mode without counting dropped items
- treating an in-memory channel as durable storage
- letting one failed item end the consumer loop
- sharing a scoped service across items
- forgetting to complete the writer between pipeline stages
- assuming shutdown will drain the queue automatically

A well-designed channel keeps overload small and visible. The limit is known, the rejection is explicit, and every item has a planned fate, including the ones still waiting when the process stops.

------------------------------------------------------------------------

**Next Article:** Low-Allocation C#: Span, ArrayPool, Source-Generated JSON, and Knowing When to Stop
