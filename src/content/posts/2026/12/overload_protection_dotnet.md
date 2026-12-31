---
title: "Overload Protection in .NET: Concurrency Limits, Load Shedding, Deadlines, and Priorities"
pubDatetime: 2026-12-31T12:00:00Z
description: "A service that accepts every request can end up finishing none of them in time. Rejecting the excess early is what keeps the rest fast."
series: high-performance-dotnet
tags:
  - dotnet
  - dotnet10
  - csharp
  - aspnetcore
  - rate-limiting
  - performance
  - advanced
---

A service that accepts every request can end up finishing none of them in time. When traffic passes capacity, requests wait. When the wait passes the caller's timeout, the service spends its capacity on answers that nobody will read.

Tuning raises the point where this happens but does not remove it. A retry storm or a slow dependency can push any service past its limit. This article is about what happens next, using the rate limiting middleware built into ASP.NET Core.

See how overload destroys useful work
------
I tested a small .NET 10 API that calls a simulated dependency with 16 slots, each held for 50 ms. It can complete about 290 requests per second. I sent 640 per second for 15 seconds, from clients that give up after one second:

| Version | Successes per second, last 10 s | 99th percentile of successes |
| --- | --- | --- |
| No limit | 0 | 968 ms |
| No limit, cancellation honoured | 13 | 1,022 ms |
| Concurrency limit | 282 | 188 ms |

Without a limit, the API worked at full speed for the whole test. It completed 3,374 requests, but only about 470 of them reached a client that was still waiting, nearly all in the first two seconds.

Cancellation helped less than I expected. It removes requests that have already expired, but the queue is served in order, so the next request in line has almost no time left either. It gets a slot and then expires halfway through.

This was one local run with a fake dependency, so your numbers will differ. The pattern is general: once the queue is longer than the caller's patience, throughput can look healthy while useful throughput falls to almost nothing.

Limit concurrency, not only rate
------
A rate limit such as 100 requests per minute per client is about fairness. It does not protect capacity, because a thousand well-behaved clients can still overload you. It also cannot notice that each request has become slower.

A concurrency limit caps the work in progress. If a dependency slows down, permits come back more slowly and the service admits less, without any change in configuration:

```csharp
builder.Services.AddRateLimiter(options =>
{
    options.RejectionStatusCode = StatusCodes.Status503ServiceUnavailable;

    options.AddConcurrencyLimiter("orders", limiter =>
    {
        limiter.PermitLimit = 16;
        limiter.QueueLimit = 32;
        limiter.QueueProcessingOrder = QueueProcessingOrder.OldestFirst;
    });
});

var app = builder.Build();

app.UseRateLimiter();

app.MapGet("/orders/{id:int}", GetOrderAsync)
    .RequireRateLimiting("orders");
```

Endpoints that use the same policy name share the same permits. Use `503` when the service is full and `429` when one client has exceeded its own quota. The caller can fix the second problem but not the first.

Choose the limit and the queue from numbers
------
The permits you need are the request rate multiplied by the time each request takes. At 290 requests per second and 55 ms each, that is about 16. Start from the real bottleneck, such as the connection pool, and then confirm the value with a load test. Increase the limit until throughput stops rising. Beyond that point, extra permits only add latency.

The queue absorbs short bursts. Its longest wait is easy to estimate:

```text
queue limit / permit limit x request duration
32 / 16 x 55 ms = 110 ms
```

Add the request itself and the total is about 165 ms, which matches the median of 166 ms that I measured under overload. Work backwards from this: decide how long a caller can reasonably wait, and set the queue to match. A queue of 5,000 is not safer. It is the collapse from the first section with a configuration setting.

`QueueProcessingOrder.NewestFirst` is worth testing when callers have short timeouts. It serves the requests that have the most time left and drops the oldest when the queue is full. The cost is fairness.

The limit applies to each process. Ten replicas with 16 permits can send 160 concurrent calls to a shared dependency, so check the total whenever autoscaling limits change.

Protect important work from bulk work
------
With a single limit, a burst of report requests can take every permit and block checkout. Give each class of work its own share:

```csharp
options.AddConcurrencyLimiter("checkout", limiter =>
{
    limiter.PermitLimit = 12;
    limiter.QueueLimit = 24;
});

options.AddConcurrencyLimiter("reports", limiter =>
{
    limiter.PermitLimit = 4;
    limiter.QueueLimit = 0;
});
```

Reports now fail first and checkout keeps its capacity. The price is that idle report permits cannot be used by checkout. That is usually a good trade for the few operations the business depends on. Resist creating a policy for every endpoint.

Health checks need the opposite treatment. If you set a `GlobalLimiter`, exclude them:

```csharp
app.MapHealthChecks("/health/live").DisableRateLimiting();
```

Otherwise a full service rejects its own liveness probe, the orchestrator restarts it, and the remaining replicas receive even more traffic.

Handle deadlines inside the queue
------
Time in the queue should count against the request's deadline. Register the timeout middleware before the rate limiter:

```csharp
builder.Services.AddRequestTimeouts(options =>
    options.DefaultPolicy = new RequestTimeoutPolicy
    {
        Timeout = TimeSpan.FromMilliseconds(500)
    });

app.UseRequestTimeouts();
app.UseRateLimiter();
```

There is a trap here. When the timeout fires while a request is still queued, the rate limiter treats it as cancelled and returns without setting a status code. In my test on .NET 10, the client received `200 OK` with an empty body. `OnRejected` does not help, because the request was not rejected.

A small middleware between the two corrects it:

```csharp
app.UseRequestTimeouts();

app.Use(async (context, next) =>
{
    await next(context);

    if (context.RequestAborted.IsCancellationRequested
        && !context.Response.HasStarted)
    {
        context.Response.StatusCode = StatusCodes.Status504GatewayTimeout;
    }
});

app.UseRateLimiter();
```

A short queue makes this rare, but an empty success is a bad thing to leave possible.

Pass the cancellation token through your handlers as well. The timeout only signals cancellation. Code that ignores the token keeps running and keeps its permit.

Make rejection cheap and informative
------
A rejection is useful only if it costs much less than the work it replaces. Place the limiter before expensive steps such as reading large bodies or loading data. Across my test runs, 99% of rejections were returned within 1 to 12 ms.

Tell well-behaved clients when to come back:

```csharp
options.OnRejected = (context, _) =>
{
    context.HttpContext.Response.Headers.RetryAfter =
        Random.Shared.Next(1, 6).ToString(CultureInfo.InvariantCulture);

    return ValueTask.CompletedTask;
};
```

The random value matters. If every rejected client returns after exactly two seconds, you have scheduled the next spike.

Clients have a part to play too. Three attempts per call can triple the traffic at the worst moment, so keep retries few and let only one layer perform them.

Watch the limiter
------
ASP.NET Core publishes metrics for the middleware:

```bash
dotnet-counters monitor --process-id 12345 --counters Microsoft.AspNetCore.RateLimiting
```

These answer most questions:

- `aspnetcore.rate_limiting.active_request_leases` shows permits in use. If it stays at the limit, the service is full.
- `aspnetcore.rate_limiting.queued_requests` shows how many requests are waiting.
- `aspnetcore.rate_limiting.request.time_in_queue` shows how long they waited.
- `aspnetcore.rate_limiting.requests` counts outcomes, with a result tag that separates acquired, rejected, and cancelled requests.

Alert on sustained rejection rather than on a single one. A brief burst of `503` responses means that the protection worked. An hour of them means that you need more capacity or less work per request.

Scale on demand, not only on CPU. A service that waits on a dependency can reject half its traffic while its CPU is nearly idle.

Test the full state
------
Overload behaviour is easy to test without a load generator. Hold the only permit, send another request, and check the result:

```csharp
[Fact]
public async Task Excess_requests_are_rejected_while_the_service_is_full()
{
    var entered = new TaskCompletionSource(
        TaskCreationOptions.RunContinuationsAsynchronously);
    var release = new TaskCompletionSource(
        TaskCreationOptions.RunContinuationsAsynchronously);

    var builder = WebApplication.CreateBuilder();
    builder.WebHost.UseTestServer();
    builder.Services.AddRateLimiter(options =>
    {
        options.RejectionStatusCode = StatusCodes.Status503ServiceUnavailable;
        options.AddConcurrencyLimiter("orders", limiter =>
        {
            limiter.PermitLimit = 1;
            limiter.QueueLimit = 0;
        });
    });

    await using var app = builder.Build();
    app.UseRateLimiter();
    app.MapGet("/orders", async () =>
    {
        entered.TrySetResult();
        await release.Task;
        return "ok";
    }).RequireRateLimiting("orders");
    await app.StartAsync();

    using var client = app.GetTestClient();
    var first = client.GetAsync("/orders");
    await entered.Task;

    using var second = await client.GetAsync("/orders");
    Assert.Equal(HttpStatusCode.ServiceUnavailable, second.StatusCode);

    release.SetResult();
    using var completed = await first;
    Assert.Equal(HttpStatusCode.OK, completed.StatusCode);
}
```

The two completion sources make the test deterministic, with no delays to tune. Run the same check against your real endpoint registration, because a missing `RequireRateLimiting` call is the most likely mistake.

Then run a load test at twice the expected peak. Use an open model that keeps sending when responses slow down, and count only the successes that arrive before the client's timeout.

Common mistakes to avoid
------
Watch for these issues:

- relying on per-client rate limits to protect total capacity
- setting a long queue to avoid returning errors
- assuming cancellation alone prevents collapse
- letting bulk work share permits with critical operations
- applying a global limit to liveness probes
- returning the same `Retry-After` value to every client
- measuring completed requests instead of useful ones

Decide what the service can finish in time, admit that much, and refuse the rest quickly. An overloaded service will disappoint someone either way. With a limit, you choose how many and how soon they find out.

------------------------------------------------------------------------

**Series Complete:** These nine articles cover high-performance .NET from the thread pool to the point of overload: async that scales, bounded pipelines, low-allocation code, evidence-based production diagnostics, performance tests that can fail, locks that nobody waits for, outbound calls that do not queue, connections that are returned quickly, and services that stay useful when demand exceeds capacity.
