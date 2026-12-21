---
title: "Diagnosing .NET Memory and CPU Problems in Production: Counters, Traces, GC Dumps, and Containers"
pubDatetime: 2026-12-20T12:00:00Z
description: "Production performance problems are solved by narrowing, not guessing. Start with cheap signals and collect heavier evidence only when it can settle a hypothesis."
series: high-performance-dotnet
tags:
  - dotnet
  - dotnet10
  - diagnostics
  - memory
  - performance
  - observability
  - containers
  - advanced
---

Production performance problems are solved by narrowing, not guessing. Start with cheap signals and collect heavier evidence only when it can settle a hypothesis. .NET has excellent diagnostic tools, but each answers a different question and carries a different cost. Choosing the wrong one wastes the short time a failing process remains available.

Match the tool to the question
------

```text
Question                              Tool              Impact on the process
What kind of problem is this?         dotnet-counters   very low
Where is CPU time going?              dotnet-trace      low to moderate
Which types fill the heap?            dotnet-gcdump     forces a full GC
What exactly is this process doing?   dotnet-dump       pauses while writing
```

Move down the list only as needed. A full dump of a 6 GB process is slow to write, slow to copy, and unnecessary if counters already show that the thread pool is starved.

Read the counters as a pattern
------
Single numbers mislead. Combinations point to a cause:

- **High CPU, low GC time:** application code is busy. Capture a CPU trace.
- **High CPU, high GC time:** the allocation rate is the likely problem. Capture an allocation profile.
- **Low CPU, growing thread count and queue:** threads are blocked. Look for sync-over-async or lock contention.
- **Low CPU, stable threads, high latency:** the process is probably waiting on a dependency. Check distributed traces.
- **Heap size rising after every generation 2 collection:** objects are being retained. Investigate a leak.

The last pattern deserves care. A heap that grows and then levels off is normal, because the runtime keeps memory it expects to reuse. A leak is a baseline that keeps rising under steady load.

Capture a short CPU trace
------
Take a trace while the problem is happening, and keep it brief:

```bash
dotnet-trace collect --process-id 1 \
  --duration 00:00:00:30 \
  --format speedscope
```

Open the result as a flame graph and look for wide frames. Width is time, while depth is only call structure. Compare with a trace from a healthy instance when possible, because the difference is often more revealing than either trace alone.

Find a managed memory leak
------
A managed leak is an object that is still reachable but no longer useful. The collector cannot remove it, because something still refers to it. Take two GC dumps under steady load, some minutes apart:

```bash
dotnet-gcdump collect --process-id 1 --output before.gcdump
# wait while the process handles normal traffic
dotnet-gcdump collect --process-id 1 --output after.gcdump
```

Compare them and look for types whose count keeps growing. Then ask what holds them. The usual owners are:

- static collections and caches without a size limit or expiry
- event handlers that were subscribed and never unsubscribed
- singletons that captured scoped or per-request objects
- timers and cancellation registrations that were never disposed

This cache is a leak with good intentions:

```csharp
public sealed class PriceCache
{
    private readonly ConcurrentDictionary<string, Price> prices = new();

    // The key includes a timestamp, so entries are rarely reused and never removed.
    public Price Get(string sku, DateTimeOffset at) =>
        prices.GetOrAdd($"{sku}:{at:O}", _ => LoadPrice(sku, at));
}
```

Replace it with a cache that enforces a limit, and give every entry a size and an expiry:

```csharp
builder.Services.AddMemoryCache(options => options.SizeLimit = 10_000);
```

Follow references in a full dump
------
When a GC dump is not enough, a full dump lets you inspect individual objects and threads:

```bash
dotnet-dump collect --process-id 1 --output app.dmp
dotnet-dump analyze app.dmp
```

A few commands answer most questions:

```text
dumpheap -stat          count and size of objects by type
dumpheap -mt <table>    instances of one type
gcroot <address>        the chain keeping an object alive
clrthreads              managed threads and their exceptions
syncblk                 locks and the threads that own them
clrstack -all           managed stacks for every thread
```

`gcroot` is the decisive one for leaks. It turns "there are two million of these" into "this static dictionary is holding them."

A dump contains the process's memory, including tokens, connection strings, and customer data. Store it encrypted, restrict access, and delete it when the investigation ends.

Separate managed from native memory
------
When the container's memory grows but the managed heap does not, a heap dump will not show the cause. Consider native libraries, large numbers of threads, memory-mapped files, or unmanaged buffers whose owners were not disposed.

Compare the process working set with the managed heap size first. That one comparison decides which half of the toolset to use.

Understand GC behavior in containers
------
The runtime reads the container's memory limit and sizes its heap accordingly. By default, the heap hard limit is 75 percent of the container limit, leaving the rest for native memory, thread stacks, and code.

Several settings matter:

- **Server GC** favors throughput and uses more memory. **Workstation GC** favors a smaller footprint. The runtime uses workstation GC when only one processor is available, even if server GC is configured.
- **Dynamic adaptation** lets server GC grow and shrink the heap with the live data size. It has been enabled by default for server GC since .NET 9.
- **`System.GC.HeapHardLimitPercent`** changes the share of container memory available to the heap.

Two failures look similar but differ in cause. An `OutOfMemoryException` usually means the managed heap reached its limit. A container killed by the kernel means the whole process exceeded the container limit, and the application leaves no exception behind. Check the container's last termination reason before opening a dump.

Collect evidence automatically
------
Problems rarely wait for an engineer. Run `dotnet-monitor` as a sidecar with collection rules that capture a trace or dump when a threshold is crossed. Limit how many artifacts a rule may produce, write them to protected storage outside the pod, and keep its endpoints off the public network.

Prepare before the incident:

- test the diagnostic tools against the production container image, since minimal images have no shell
- confirm that the diagnostic tool runs as the same user as the application
- give the pod enough ephemeral storage to hold a dump
- write down who may collect dumps and where they go

An orchestrator that restarts an unhealthy pod also destroys the evidence. When capacity allows, remove one failing instance from the load balancer and keep it running for investigation.

Close the loop
------
A fix is complete when the original signal returns to normal under the original load. Record the counters before and after, add an alert on the pattern that revealed the problem, and write a regression test where the cause permits it. Calling `GC.Collect()` or scheduling nightly restarts hides the signal without removing the cause.

Common mistakes to avoid
------
Watch for these issues:

- collecting a full dump before looking at counters
- treating normal heap growth as a leak
- restarting every instance before capturing evidence
- setting the heap limit equal to the container limit
- storing dumps in shared folders without access control
- reading deep frames in a flame graph instead of wide ones
- calling `GC.Collect()` as a fix

Good diagnosis feels slow at the start and fast at the end. Each step removes possible causes, so by the time you change code, you already know which line to change.

------------------------------------------------------------------------

**Next Article:** Performance Testing for .NET APIs: Load Models, Latency Percentiles, Budgets, and CI Gates
