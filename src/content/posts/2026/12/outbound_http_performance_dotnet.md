---
title: "Outbound HTTP Performance in .NET: Connection Pools, HTTP/2, Streaming, and Timeouts"
pubDatetime: 2026-12-26T12:00:00Z
description: "A slow dependency is not always slow. Sometimes the request spent most of its time in your own process, waiting for a connection."
series: high-performance-dotnet
tags:
  - dotnet
  - dotnet10
  - csharp
  - httpclient
  - networking
  - performance
  - advanced
---

A slow dependency is not always slow. Sometimes the request spent most of its time in your own process, waiting for a connection. The remote team reports a 20 ms response, your trace shows 400 ms, and both are right. The difference is hidden in the connection pool, the handshake, or the way the response body is read.

Know where the time goes
------
An outbound call has several stages, and each has a different fix:

- **queueing:** waiting for a free connection
- **connecting:** DNS lookup, TCP handshake, and TLS handshake
- **waiting:** the server is processing the request
- **reading:** the response body is arriving and being parsed

Only the third stage belongs to the dependency. .NET 8 and later publish metrics that help separate them:

```bash
dotnet-counters monitor --process-id 12345 --counters System.Net.Http
```

Watch these instruments:

- `http.client.request.time_in_queue` shows how long requests waited for a connection.
- `http.client.open_connections` counts connections, split into active and idle.
- `http.client.connection.duration` shows how long connections live. Short lifetimes mean that you keep paying for handshakes.
- `http.client.request.duration` measures up to the response headers, so a slow body does not appear in it.

In production, collect the same meter with OpenTelemetry through `AddMeter("System.Net.Http")`.

Estimate the connections you need
------
An HTTP/1.1 connection carries one request at a time. The number of connections in use is therefore the request rate multiplied by the time each request holds its connection. At 200 requests per second and 250 ms each, about 50 connections are busy on average. Peaks need more.

If the dependency slows to 2 seconds, the same traffic needs 400. By default, `SocketsHttpHandler` does not limit connections per server, so it will open them. That can exhaust ports on your side or overwhelm a dependency that is already struggling.

Setting `MaxConnectionsPerServer` puts a ceiling on this. Requests above the limit wait in a queue, so a value that is too low creates exactly the hidden latency described above. Choose it from measured traffic, leave headroom, and alert on time in queue.

Configure the handler once
------
The pool belongs to the handler, not to `HttpClient`. Creating a handler for each request creates a pool for each request, and every call pays for a new connection. Configure one long-lived handler per dependency:

```csharp
builder.Services
    .AddHttpClient<CatalogClient>(client =>
    {
        client.BaseAddress = new Uri("https://catalog.internal.example/");
        client.Timeout = TimeSpan.FromSeconds(10);
    })
    .UseSocketsHttpHandler((handler, _) =>
    {
        handler.PooledConnectionLifetime = TimeSpan.FromMinutes(5);
        handler.PooledConnectionIdleTimeout = TimeSpan.FromMinutes(1);
        handler.ConnectTimeout = TimeSpan.FromSeconds(2);
        handler.MaxConnectionsPerServer = 100;
        handler.AutomaticDecompression = DecompressionMethods.All;
    })
    .SetHandlerLifetime(Timeout.InfiniteTimeSpan);
```

DNS is resolved when a connection opens, so a connection that never closes keeps using the old address after a failover. `PooledConnectionLifetime` is unlimited by default. Setting it retires connections gradually and picks up DNS changes without rebuilding the pool.

With that in place, the factory no longer needs to rotate handlers, so its lifetime can be infinite. This also makes it safer for a singleton to hold a typed client, which would otherwise keep one handler beyond its intended lifetime.

`ConnectTimeout` is also unlimited by default. A short value separates "cannot reach the server" from "the server is slow", and those failures deserve different responses.

Use HTTP/2 for many small calls
------
HTTP/2 runs many requests over one connection. That removes most queueing and handshakes when a service makes frequent small calls to the same host. `HttpClient` requests HTTP/1.1 unless told otherwise:

```csharp
client.DefaultRequestVersion = HttpVersion.Version20;
client.DefaultVersionPolicy = HttpVersionPolicy.RequestVersionOrLower;
```

Over HTTPS, the two sides negotiate the version, and this policy falls back to HTTP/1.1 if the server does not support HTTP/2.

The server limits concurrent streams per connection, often to around 100. Beyond that, requests queue again. Allow the handler to open more connections when that happens:

```csharp
handler.EnableMultipleHttp2Connections = true;
```

HTTP/2 has costs too. All streams share one TCP connection, so a lost packet delays all of them. A connection-level load balancer also sends every stream to the same backend, which can leave one replica busy and the others idle. For large downloads or lossy networks, compare both versions before switching.

Stream large responses
------
By default, `GetAsync` and `SendAsync` buffer the entire body before returning. A 50 MB response becomes a 50 MB buffer on the large object heap, for every concurrent request. Ask for the headers first and copy the body as it arrives:

```csharp
public async Task DownloadAsync(
    string path,
    Stream destination,
    CancellationToken cancellationToken)
{
    using var response = await httpClient.GetAsync(
        path,
        HttpCompletionOption.ResponseHeadersRead,
        cancellationToken);

    response.EnsureSuccessStatusCode();
    await response.Content.CopyToAsync(destination, cancellationToken);
}
```

The `using` matters more here than in buffered code. An HTTP/1.1 connection stays busy until the body has been read or the response is disposed. Forgetting to dispose it can leak connections until the pool runs dry.

For a large JSON array, process one item at a time instead of building a list:

```csharp
public async IAsyncEnumerable<CatalogItem> ReadItemsAsync(
    [EnumeratorCancellation] CancellationToken cancellationToken = default)
{
    await foreach (var item in httpClient.GetFromJsonAsAsyncEnumerable<CatalogItem>(
        "items",
        cancellationToken))
    {
        if (item is not null)
        {
            yield return item;
        }
    }
}
```

Streaming ties the connection to your processing speed. If each item triggers a slow database write, the connection stays open for the whole import. Write in batches, or save the response first when the dependency cannot tolerate slow readers.

Put a deadline on the body
------
`HttpClient.Timeout` has a gap that streaming exposes. With `ResponseHeadersRead`, it stops applying once the headers arrive. A server that sends headers and then stalls can hold your request indefinitely.

Cover the whole operation with a linked token:

```csharp
using var deadline = CancellationTokenSource
    .CreateLinkedTokenSource(cancellationToken);
deadline.CancelAfter(TimeSpan.FromSeconds(30));

await catalogClient.DownloadAsync("export.csv", destination, deadline.Token);
```

The linked token still reacts when the original caller disconnects. Time spent in the connection queue counts as well, so a timeout does not prove that the dependency was slow. Check the queue metric before blaming it.

Make fewer calls
------
The fastest request is the one you do not send. Before tuning a pool, look at a trace of one operation. Twenty sequential calls of 30 ms take 600 ms, and no handler setting will fix that.

Prefer a batch endpoint when one exists. Otherwise, run independent calls concurrently with a limit:

```csharp
var prices = new ConcurrentDictionary<string, decimal>();

await Parallel.ForEachAsync(
    skus,
    new ParallelOptions
    {
        MaxDegreeOfParallelism = 8,
        CancellationToken = cancellationToken
    },
    async (sku, token) =>
    {
        prices[sku] = await catalogClient.GetPriceAsync(sku, token);
    });
```

That limit applies per operation. If 50 requests run this code at once, up to 400 calls are in flight, so check it against the connection limit.

Retries multiply traffic in the same way, and they do so when the dependency is least able to handle it. Keep attempts few, add jitter, and make sure the total fits within the caller's deadline.

Test connection reuse
------
Connection reuse is easy to break and hard to notice, because the code still works. A small test with a real local server can protect it:

```csharp
[Fact]
public async Task Sequential_requests_reuse_one_connection()
{
    var connections = new ConcurrentDictionary<string, byte>();

    var builder = WebApplication.CreateBuilder();
    builder.WebHost.UseUrls("http://127.0.0.1:0");
    await using var app = builder.Build();
    app.MapGet("/", (HttpContext context) =>
    {
        connections.TryAdd(context.Connection.Id, 0);
        return "ok";
    });
    await app.StartAsync();

    using var client = new HttpClient { BaseAddress = new Uri(app.Urls.First()) };
    for (var i = 0; i < 10; i++)
    {
        await client.GetStringAsync("/");
    }

    Assert.Single(connections);
}
```

Run the same check through your real client registration, since that is where the mistakes happen. `WebApplicationFactory` cannot replace the local server here: its default in-memory transport has no connections to count.

For load tests, give the fake dependency realistic latency. A stub that answers in 1 ms never fills the pool, so the test passes and production queues.

Common mistakes to avoid
------
Watch for these issues:

- creating a new `HttpClient` and handler for every request
- leaving `PooledConnectionLifetime` unlimited when DNS can change
- setting a low connection limit without monitoring time in queue
- using `ResponseHeadersRead` without disposing the response
- assuming `HttpClient.Timeout` covers a streamed body
- enabling HTTP/2 behind a connection-level load balancer without checking the traffic distribution
- tuning the pool when the real problem is too many sequential calls

Start by finding the stage that takes the time. Reuse connections, size the pool from measured traffic, stream what is large, and give every call a deadline that includes the body. Then, when a dependency looks slow, you can tell whether it really is.

------------------------------------------------------------------------

**Series Complete:** These seven articles cover high-performance .NET from the thread pool to the network: async that scales, bounded pipelines, low-allocation code, evidence-based production diagnostics, performance tests that can fail, locks that nobody waits for, and outbound calls that do not queue.
