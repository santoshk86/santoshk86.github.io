---
title: "Lock Contention in .NET: Short Critical Sections, Atomics, Immutable Snapshots, and Striped Locks"
pubDatetime: 2026-12-25T12:00:00Z
description: "A lock is cheap when nobody is waiting for it. Contention is what costs, and the best fix is usually to share less state rather than to find a faster lock."
series: high-performance-dotnet
tags:
  - dotnet
  - dotnet10
  - csharp
  - concurrency
  - locking
  - performance
  - advanced
---

A lock is cheap when nobody is waiting for it. Contention is what costs, and the best fix is usually to share less state rather than to find a faster lock. A service with one busy lock stops scaling at the speed of that lock, no matter how many cores or threads it has. The code is correct, the CPU is not full, and adding load only makes the queue longer.

Work out what the lock allows
------
A critical section has a hard throughput limit. If every request holds the same lock for 1 ms, the process cannot exceed 1,000 requests per second. Eight cores do not change that number, and neither do eight hundred threads.

Two values matter:

- **hold time:** how long each caller keeps the lock
- **arrival rate:** how often callers ask for it

Multiply them to estimate how busy the lock is. A lock held for 50 microseconds and taken 10,000 times per second is busy half the time, so callers will often wait. The same lock taken 100 times per second is busy 0.5 percent of the time and needs no attention.

Confirm contention before changing code
------
Contention looks like many other problems: latency rises while CPU stays moderate. Start with the runtime counters:

```bash
dotnet-counters monitor --process-id 12345 --counters System.Runtime
```

On .NET 9 and later, watch `dotnet.monitor.lock_contentions` alongside the thread pool queue length. A contention count that climbs with traffic is a reason to look further. To find the code responsible, capture the contention events during a slow period:

```bash
dotnet-trace collect --process-id 12345 --clrevents contention --duration 00:00:30
```

The call stacks on those events lead to the lock. A high count alone does not prove harm, because a short wait may cost almost nothing. Compare the time spent waiting with the latency you are trying to explain.

Keep the critical section small
------
The most effective change is often moving work out of the lock. Only access to the shared state needs protection. Formatting, serialization, logging, and I/O do not:

```csharp
public sealed class RecentOrders
{
    private readonly Lock gate = new();
    private readonly Queue<OrderSummary> items = new();

    public void Add(Order order)
    {
        // Built before entering, so other threads do not wait for it.
        var summary = OrderSummary.From(order);

        lock (gate)
        {
            items.Enqueue(summary);
            if (items.Count > 100)
            {
                items.Dequeue();
            }
        }
    }

    public string ToJson()
    {
        OrderSummary[] copy;
        lock (gate)
        {
            copy = items.ToArray();
        }

        return JsonSerializer.Serialize(copy);
    }
}
```

`System.Threading.Lock` arrived in .NET 9 with C# 13. The `lock` statement recognizes the type and uses its dedicated API. Declare the field as `Lock`, not `object`, because converting it to another type makes the compiler fall back to monitor-based locking and issue a warning.

Never call unknown code while holding a lock. An event handler or callback may be slow, or may try to take another lock and deadlock.

Use atomics for single values
------
A counter or a flag does not need a lock. `Interlocked` performs the read, change, and write as one operation:

```csharp
public sealed class ImportProgress
{
    private long processed;
    private int completed;

    public void RecordItem() => Interlocked.Increment(ref processed);

    public long Processed => Interlocked.Read(ref processed);

    // Returns true for exactly one caller.
    public bool TryComplete() => Interlocked.Exchange(ref completed, 1) == 0;
}
```

Atomics protect one variable at a time. Two atomic updates in a row are not atomic together, so another thread can observe the first without the second. If two values must agree, use a lock or put both in one immutable object.

An atomic is also not free under pressure. When many cores update the same variable, they compete for the same cache line. In a tight parallel loop, count locally and combine once per worker:

```csharp
long total = 0;

Parallel.For(
    0,
    readings.Length,
    () => 0L,
    (index, _, subtotal) => subtotal + readings[index],
    subtotal => Interlocked.Add(ref total, subtotal));
```

Publish immutable snapshots for reads
------
Configuration, price lists, and routing tables are read constantly and changed rarely. Readers do not need a lock if the data they see never changes. Build a complete replacement, then swap the reference:

```csharp
public sealed class PriceList
{
    private volatile FrozenDictionary<string, decimal> prices =
        FrozenDictionary<string, decimal>.Empty;

    public bool TryGetPrice(string sku, out decimal price) =>
        prices.TryGetValue(sku, out price);

    public void Replace(IEnumerable<KeyValuePair<string, decimal>> updated) =>
        prices = updated.ToFrozenDictionary();
}
```

Reference assignment is atomic, and `volatile` ensures that readers see a fully built dictionary. Each reader gets the old list or the new one, never a mixture. An operation that performs several lookups should copy the reference to a local variable first, so that all of them use the same version.

This pattern assumes that each replacement is built from a complete source. If two writers each read the current snapshot and modify it, one update can be lost. Serialize the writers with a lock and leave the readers lock-free.

Understand what ConcurrentDictionary guarantees
------
`ConcurrentDictionary` makes each individual operation safe. It does not make a sequence of operations safe. Checking `ContainsKey` and then calling `TryAdd` is still a race, which is why combined methods such as `GetOrAdd` and `AddOrUpdate` exist.

Those methods have a detail that surprises people: the value factory runs outside the lock, so several threads can run it for the same key. Only one result is stored. When the factory is expensive, wrap it in `Lazy<T>`:

```csharp
private readonly ConcurrentDictionary<string, Lazy<Template>> templates = new();

public Template Get(string name) =>
    templates.GetOrAdd(
        name,
        static key => new Lazy<Template>(() => Template.Compile(key))).Value;
```

Threads may create several `Lazy<T>` objects, but only the stored one is evaluated. By default it also caches an exception, so a failed compilation keeps failing until the entry is removed. This dictionary never evicts anything either. Use it for a known, limited set of keys, and use `HybridCache` for data that is unbounded or loaded asynchronously.

`Count`, `Keys`, and `Values` acquire every internal lock. Avoid calling them on a hot path.

Split one lock into many
------
Updates to unrelated customers do not need to wait for each other. One lock per key is ideal but raises the question of when to remove unused locks. A fixed set of striped locks avoids that problem:

```csharp
public sealed class StripedLocks
{
    private readonly Lock[] stripes;

    public StripedLocks(int count = 64)
    {
        stripes = new Lock[count];
        for (var i = 0; i < count; i++)
        {
            stripes[i] = new Lock();
        }
    }

    public Lock For(string key) =>
        stripes[(uint)key.GetHashCode() % (uint)stripes.Length];
}
```

The caller then locks only the stripe for its key:

```csharp
lock (stripes.For(customerId))
{
    balances[customerId].Apply(adjustment);
}
```

Two keys can share a stripe, which costs an occasional unnecessary wait but never correctness. The collection that holds the per-key state must itself be safe for concurrent access, because different stripes reach it at the same time. Avoid holding two stripes at once. If an operation must, always acquire them in the same order.

Striping does not help when one key receives most of the traffic. That needs a different design, such as sending the work for that key through a channel with a single consumer.

Be skeptical of reader-writer locks
------
`ReaderWriterLockSlim` lets readers proceed together, which sounds ideal for read-heavy data. However, every reader still updates shared state to enter and leave, and that costs more than taking a simple lock. For short sections, a plain lock is often faster.

It pays off when reads are long, frequent, and rarely interrupted by writes. An immutable snapshot often fits the same situation with less to get wrong. Benchmark the alternatives with your own read and write mix before choosing.

Move shared invariants to the database
------
Every technique so far protects one process. With four replicas there are four locks, and none of them knows about the others. A rule such as "never sell more stock than we have" belongs where the data lives:

```csharp
var updated = await db.Products
    .Where(product => product.Id == productId && product.Stock >= quantity)
    .ExecuteUpdateAsync(
        setters => setters.SetProperty(
            product => product.Stock,
            product => product.Stock - quantity),
        cancellationToken);

return updated == 1;
```

The check and the change happen in one statement, so two replicas cannot both take the last item. The same reasoning about hold time applies here. A transaction that keeps row locks while calling a payment provider is a critical section with a network call inside it.

Prove the change under concurrency
------
A single-threaded benchmark measures the uncontended cost, which is rarely the problem. Test with the number of threads production uses, and raise it step by step. If throughput stops growing or falls as threads are added, the shared state is still the limit.

Then test correctness separately. Run many concurrent operations and assert on the final state:

```csharp
[Fact]
public void Completion_is_reported_to_exactly_one_caller()
{
    var progress = new ImportProgress();
    var winners = 0;

    Parallel.For(0, 1_000, _ =>
    {
        if (progress.TryComplete())
        {
            Interlocked.Increment(ref winners);
        }
    });

    Assert.Equal(1, winners);
}
```

A passing test does not prove the absence of a race. It catches obvious mistakes, while a small and simple critical section makes the rest easier to rule out in review.

Common mistakes to avoid
------
Watch for these issues:

- replacing locks without evidence that contention is the problem
- performing I/O, logging, or callbacks while holding a lock
- locking on `this`, a `Type`, or a string that other code can also lock
- treating two atomic operations as one
- running an expensive factory in `GetOrAdd` and assuming it executes once
- acquiring several locks in an inconsistent order
- relying on an in-process lock when the service has more than one replica

Start by asking whether the state needs to be shared at all. If it does, hold the lock briefly, let readers work from snapshots, and split what remains by key. What is left is usually an ordinary lock that nobody waits for.

------------------------------------------------------------------------

**Series Complete:** These six articles cover high-performance .NET from the thread pool to shared state: async that scales, bounded pipelines, low-allocation code, evidence-based production diagnostics, performance tests that can fail, and locks that nobody waits for.
