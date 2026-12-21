---
title: "Async in Depth for .NET: Thread Pool Starvation, Cancellation, ValueTask, and Bounded Concurrency"
pubDatetime: 2026-12-17T12:00:00Z
description: "Async code does not make a single operation faster. It lets a service do more work with fewer threads, as long as nothing in the call path blocks them."
series: high-performance-dotnet
tags:
  - dotnet
  - dotnet10
  - csharp
  - async
  - concurrency
  - performance
  - advanced
---

Async code does not make a single operation faster. It lets a service do more work with fewer threads, as long as nothing in the call path blocks them. Most async problems in production come from breaking that one condition: a hidden blocking call, a missing cancellation token, or a fan-out with no limit. Each works in development and fails under load.

Know what await actually does
------
When a method awaits an incomplete task, the compiler-generated state machine records where to resume and returns the thread to the pool. When the operation finishes, a pool thread picks up the continuation. No thread waits for the network in between.

Two consequences follow:

- async helps when work is waiting on I/O, not when it is using the CPU
- an awaited task that has already completed continues synchronously, without a thread switch

Wrapping CPU-heavy code in `Task.Run` inside an ASP.NET Core request does not free capacity. It moves the work from one pool thread to another and adds overhead.

Recognize thread pool starvation
------
Starvation happens when pool threads are blocked and new work arrives faster than the pool adds threads. The pool grows gradually, so a burst of blocked requests can stall a service for many seconds.

The usual cause is sync-over-async:

```csharp
// Blocks a pool thread until the call completes.
public Order GetOrder(int id) =>
    client.GetFromJsonAsync<Order>($"/orders/{id}").Result!;

// Releases the thread while waiting.
public Task<Order?> GetOrderAsync(int id, CancellationToken cancellationToken) =>
    client.GetFromJsonAsync<Order>($"/orders/{id}", cancellationToken);
```

The symptoms are distinctive: latency climbs sharply while CPU stays low, the thread count rises steadily, and the thread pool queue grows. Confirm it with counters:

```bash
dotnet-counters monitor --process-id 12345 --counters System.Runtime
```

Watch the thread pool thread count and queue length together. Raising the minimum thread count can buy time during an incident, but the fix is removing the blocking call.

Carry cancellation all the way down
------
When a client disconnects, ASP.NET Core signals the request's cancellation token. If the token stops at the endpoint, the database query and downstream calls keep running for a caller who has left.

```csharp
app.MapGet("/reports/{id:int}", async (
    int id,
    ReportService reports,
    CancellationToken cancellationToken) =>
        await reports.BuildAsync(id, cancellationToken) is { } report
            ? Results.Ok(report)
            : Results.NotFound());
```

Accept a token in every async method that performs I/O and pass it to every call that supports one. Make an exception for work that must finish once started, such as recording a payment that has already been captured. Stopping halfway through that work is worse than completing it.

Combine timeouts with caller cancellation
------
An operation often needs its own time limit as well as the caller's token. Link them, then check which one fired:

```csharp
public async Task<Quote> GetQuoteAsync(
    string symbol,
    CancellationToken cancellationToken)
{
    using var timeout = CancellationTokenSource
        .CreateLinkedTokenSource(cancellationToken);
    timeout.CancelAfter(TimeSpan.FromSeconds(2));

    try
    {
        return await quotes.FetchAsync(symbol, timeout.Token);
    }
    catch (OperationCanceledException)
        when (!cancellationToken.IsCancellationRequested)
    {
        throw new TimeoutException($"Quote for {symbol} exceeded 2 seconds.");
    }
}
```

The exception filter separates a slow dependency from a departed client. The first belongs in error metrics. The second usually does not.

Bound every fan-out
------
Starting one task per item is safe for five items and dangerous for five thousand. An unbounded `Task.WhenAll` can exhaust connection pools, trigger rate limits, and hold every result in memory.

`Parallel.ForEachAsync` puts an explicit limit on concurrent work:

```csharp
await Parallel.ForEachAsync(
    customerIds,
    new ParallelOptions
    {
        MaxDegreeOfParallelism = 8,
        CancellationToken = cancellationToken
    },
    async (customerId, token) =>
    {
        await synchronizer.SyncAsync(customerId, token);
    });
```

Choose the limit from the capacity of the dependency, not the number of CPU cores. A database that comfortably serves twenty connections from this service does not benefit from two hundred concurrent queries.

Remember that the limit applies per call and per instance. Ten requests that each fan out to eight produce eighty concurrent operations, and four replicas multiply that again.

Start independent work together
------
A fixed, small number of independent calls should run concurrently rather than one after another:

```csharp
var profileTask = profiles.GetAsync(userId, cancellationToken);
var ordersTask = orders.GetRecentAsync(userId, cancellationToken);

await Task.WhenAll(profileTask, ordersTask);

var dashboard = new Dashboard(await profileTask, await ordersTask);
```

Awaiting `Task.WhenAll` ensures both tasks are observed even if one fails. Do not use this pattern with two queries on the same EF Core `DbContext`, which does not support concurrent operations.

Use ValueTask for a measured reason
------
`Task<T>` is a reference type, so an async method that completes synchronously may still allocate one. `ValueTask<T>` avoids that when a result is usually available immediately, such as a cache hit:

```csharp
public ValueTask<Product?> GetAsync(int id, CancellationToken cancellationToken)
{
    return cache.TryGetValue(id, out var product)
        ? ValueTask.FromResult<Product?>(product)
        : new ValueTask<Product?>(LoadAsync(id, cancellationToken));
}
```

It carries stricter rules. Await a `ValueTask` exactly once, never await it concurrently, and call `AsTask()` if it must be stored or combined. Default to `Task`, and switch when profiling shows the allocation matters.

Protect async critical sections
------
The `lock` statement cannot contain an `await`. Use `SemaphoreSlim` when an async operation needs mutual exclusion:

```csharp
private readonly SemaphoreSlim gate = new(1, 1);

public async Task RefreshAsync(CancellationToken cancellationToken)
{
    await gate.WaitAsync(cancellationToken);
    try
    {
        await ReloadAsync(cancellationToken);
    }
    finally
    {
        gate.Release();
    }
}
```

Call `WaitAsync` outside the `try` block. If the wait is cancelled, the semaphore was never acquired and must not be released. This gate also protects only one process, so it is not a substitute for a distributed lock or a database constraint.

Do not lose background work
------
A discarded task hides its exceptions and can outlive the scoped services it captured. An `async void` method is worse, because an unhandled exception there can terminate the process. Send background work to a hosted service through a queue, where failures are logged and shutdown is coordinated. The next article builds exactly that.

Common mistakes to avoid
------
Watch for these issues:

- calling `.Result`, `.Wait()`, or `GetAwaiter().GetResult()` on a request path
- wrapping CPU work in `Task.Run` inside a request and expecting more throughput
- accepting a cancellation token but not passing it on
- reporting client disconnects as server errors
- using `Task.WhenAll` over an unbounded collection
- awaiting the same `ValueTask` twice
- starting fire-and-forget tasks that capture scoped services

Async is a capacity tool. When nothing blocks, every call can be cancelled, and every fan-out has a limit, a service degrades gradually under load instead of stalling all at once.

------------------------------------------------------------------------

**Next Article:** Producer-Consumer Pipelines in .NET: Channels, Backpressure, and Graceful Shutdown
