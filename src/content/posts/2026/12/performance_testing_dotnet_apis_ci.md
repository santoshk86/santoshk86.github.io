---
title: "Performance Testing for .NET APIs: Load Models, Latency Percentiles, Budgets, and CI Gates"
pubDatetime: 2026-12-21T12:00:00Z
description: "A performance test is useful only when it can fail. That requires a realistic load model, a written budget, and results stable enough to trust."
series: high-performance-dotnet
tags:
  - dotnet
  - dotnet10
  - aspnetcore
  - performance
  - testing
  - load-testing
  - cicd
  - advanced
---

A performance test is useful only when it can fail. That requires a realistic load model, a written budget, and results stable enough to trust. Many teams run a load test once before launch, admire the graph, and never run it again. Performance then erodes one reasonable pull request at a time. Treating it as a tested requirement prevents that.

Write the budget first
------
Turn "it should be fast" into numbers tied to user journeys:

```text
Journey           Peak load    p95      p99      Error rate
Browse catalog    300 req/s    150 ms   400 ms   < 0.1%
Place order        40 req/s    400 ms   900 ms   < 0.1%
Export report       2 req/s    5 s      10 s     < 1%
```

Derive the load from production telemetry plus expected growth, and the latency from what the journey needs. A budget agreed before testing prevents the temptation to accept whatever number the test produces.

Report percentiles, not averages
------
An average hides the requests users complain about. If 95 requests take 50 ms and 5 take 3 seconds, the average is about 200 ms, a latency that nobody experienced.

Two rules keep percentiles honest:

- never average percentiles across instances or time windows; combine the underlying histograms
- consider fan-out, because a page making 20 independent parallel calls waits for the slowest one, and about 18 percent of page loads will include at least one call slower than p99

Use the right kind of test
------
Different questions need different load shapes:

- **Smoke:** minimal load. Does the script work and does the system respond?
- **Load:** expected peak for a sustained period. Is the budget met?
- **Stress:** increase until something fails. Where is the limit, and how does it fail?
- **Soak:** moderate load for hours. Does memory, connection use, or latency drift?
- **Spike:** a sudden jump. Do queues, autoscaling, and rate limits respond properly?

Stress tests are the most instructive. A service that rejects excess requests quickly and recovers when load drops is healthy. One that needs a restart afterward has a problem that average load will not reveal.

Choose an open load model
------
In a closed model, a fixed number of virtual users send a request, wait for the response, and send another. When the system slows down, the test sends fewer requests, which hides the very problem it should expose. This effect is known as coordinated omission.

Public traffic does not slow down politely. An open model sends requests at a fixed arrival rate regardless of response time. In k6, that is an arrival-rate executor:

```javascript
import http from "k6/http";
import { check } from "k6";

export const options = {
  scenarios: {
    browse: {
      executor: "constant-arrival-rate",
      rate: 300,
      timeUnit: "1s",
      duration: "5m",
      preAllocatedVUs: 100,
      maxVUs: 500,
    },
  },
  thresholds: {
    http_req_duration: ["p(95)<150", "p(99)<400"],
    http_req_failed: ["rate<0.001"],
    dropped_iterations: ["count==0"],
  },
};

export default function () {
  const id = Math.floor(Math.random() * 50000) + 1;
  const response = http.get(`${__ENV.BASE_URL}/products/${id}`, {
    tags: { name: "GET /products/{id}" },
  });

  check(response, { "status is 200": (r) => r.status === 200 });
}
```

The thresholds make the run fail when the budget is missed. The `dropped_iterations` threshold catches a different problem: the generator ran out of virtual users and did not send the intended load. Either the generator is undersized or the system became too slow, and the run should not pass in either case.

Make the test realistic
------
A test against an empty database with one repeated identifier measures the cache. Match production in the ways that matter:

- data volume and distribution, including the few customers with very large accounts
- a varied set of keys, so that cache hit rates are believable
- the production mix of reads and writes
- production container limits, replica counts, and connection pool sizes
- a Release build, with production logging levels

Use synthetic or properly anonymized data. Replace third-party services with stubs that reproduce realistic delay and failure, and never load test a provider without its permission.

Allow a warm-up period and exclude it from results. Tiered compilation, connection pools, and caches all make the first seconds unrepresentative. Measure cold start separately if it matters to users.

Benchmark critical code in isolation
------
Load tests show that something is slow. Microbenchmarks show whether a particular method changed. Keep a small set for code that is known to be hot:

```csharp
[MemoryDiagnoser]
public class PricingBenchmarks
{
    private readonly PricingEngine engine = new();
    private Cart cart = null!;

    [Params(1, 50)]
    public int LineCount { get; set; }

    [GlobalSetup]
    public void Setup() => cart = CartFactory.Create(LineCount);

    [Benchmark]
    public decimal CalculateTotal() => engine.CalculateTotal(cart);
}
```

Return the result so the compiler cannot remove the work, and use `[Params]` to expose how cost grows with input size.

Gate changes at the right level
------
Shared CI runners are noisy, and timing can vary widely between runs. A strict timing gate on every pull request produces false failures, and people learn to ignore it. Layer the checks instead:

- **Every pull request:** low-noise checks, such as allocated bytes and the number of SQL commands per request.
- **Every merge:** a short load test in a dedicated environment, compared with the budget.
- **Nightly or before release:** the full load, stress, and soak suite.

Allocation and query counts vary far less between machines than timing does, so they make excellent gates. An ordinary integration test can catch an N+1 query before it reaches review:

```csharp
[Fact]
public async Task Listing_orders_uses_a_bounded_number_of_queries()
{
    commandCounter.Reset();

    var response = await client.GetAsync("/orders?pageSize=50");

    response.EnsureSuccessStatusCode();
    Assert.InRange(commandCounter.Count, 1, 3);
}
```

The counter can be an EF Core `DbCommandInterceptor` registered only in the test host.

Compare against a baseline
------
A budget catches crossing the line. A baseline catches drifting toward it. Store the results of each run with the commit, environment, and data version, then compare like with like. Run a candidate several times and compare the spread, not a single number. If normal variation is 8 percent, a single run that is 5 percent slower is not evidence of a regression.

When a regression is confirmed, capture a trace during the test. The load is reproducible and the environment is under your control, which makes this the cheapest moment to investigate.

Learn from production
------
Test environments never match production completely. Record the same journeys and percentiles in production, compare them with test predictions, and correct the load model when they disagree. Combine this with progressive delivery, so a regression that escapes testing reaches a small share of users and is rolled back on latency as well as errors.

Common mistakes to avoid
------
Watch for these issues:

- testing without a written budget
- reporting average latency
- using a closed model to represent public traffic
- running the load generator on the same machine as the service
- testing against a small or uniform dataset
- blocking pull requests on noisy timing measurements
- treating one run as proof of a regression

Performance stays good when it is checked as routinely as correctness. A clear budget, an honest load model, and a few stable gates turn speed from a launch-week project into a property the system keeps.

------------------------------------------------------------------------

**Series Complete:** These five articles cover high-performance .NET from the thread pool to the release gate: async that scales, bounded pipelines, low-allocation code, evidence-based production diagnostics, and performance tests that can fail.
