---
title: "Low-Allocation C#: Span, ArrayPool, Source-Generated JSON, and Knowing When to Stop"
pubDatetime: 2026-12-19T12:00:00Z
description: "Allocation in .NET is cheap, but it is not free. The cost arrives later, when the garbage collector has to deal with what hot paths left behind."
series: high-performance-dotnet
tags:
  - dotnet
  - dotnet10
  - csharp
  - memory
  - performance
  - benchmarkdotnet
  - advanced
---

Allocation in .NET is cheap, but it is not free. The cost arrives later, when the garbage collector has to deal with what hot paths left behind. Modern C# offers excellent tools for reducing allocations without unsafe code. They also make code harder to read, so the skill is not only knowing how to use them but knowing where they pay off.

Find the hot path first
------
Most code in a business application should be written for clarity. Low-allocation techniques belong in code that runs very often: serializers, parsers, middleware, protocol handlers, and tight loops.

Look for evidence before changing anything:

- the allocation rate in production is high and time spent in GC is significant
- an allocation profile points to a specific method
- that method runs thousands of times per second, or per request over many items

If a method allocates 200 bytes and runs ten times a second, leave it alone.

Slice with spans instead of substrings
------
`Substring` and `Split` create new strings. `ReadOnlySpan<char>` is a view over existing memory, so slicing it allocates nothing:

```csharp
// Parses "SKU-1042:17" into a product number and a quantity.
public static bool TryParseLine(
    ReadOnlySpan<char> line,
    out int product,
    out int quantity)
{
    product = 0;
    quantity = 0;

    var separator = line.IndexOf(':');
    if (separator < 0 || !line.StartsWith("SKU-"))
    {
        return false;
    }

    return int.TryParse(line[4..separator], out product)
        && int.TryParse(line[(separator + 1)..], out quantity);
}
```

A string converts implicitly to `ReadOnlySpan<char>`, so callers do not need to change. Most parsing and formatting methods in the base class library accept spans.

Understand the limits of span
------
`Span<T>` is a `ref struct`, so it can live only on the stack. It cannot be a field in a class, be captured by a lambda, or be used across an `await`. The compiler enforces these rules because a span may point at memory that disappears when the method returns.

Use `Memory<T>` when a buffer must be stored or cross an async boundary, and get a span from it inside the synchronous code that does the work.

Rent large temporary buffers
------
Arrays of 85,000 bytes or more go to the large object heap, which is collected only with generation 2. Allocating them per request is a reliable way to cause expensive collections. Rent them instead:

```csharp
public static async Task<string> HashAsync(
    Stream source,
    CancellationToken cancellationToken)
{
    var buffer = ArrayPool<byte>.Shared.Rent(128 * 1024);
    try
    {
        using var hash = IncrementalHash.CreateHash(HashAlgorithmName.SHA256);
        int read;

        while ((read = await source.ReadAsync(buffer, cancellationToken)) > 0)
        {
            hash.AppendData(buffer, 0, read);
        }

        return Convert.ToHexString(hash.GetHashAndReset());
    }
    finally
    {
        ArrayPool<byte>.Shared.Return(buffer);
    }
}
```

Pooling requires discipline:

- the rented array may be larger than requested, so track the length actually used
- its contents are not cleared, so never read beyond what was written
- return it exactly once and never touch it afterward
- pass `clearArray: true` when it held sensitive data

A buffer used after being returned can corrupt another request's data. That failure is far worse than the allocation it avoided.

Use the stack for small buffers
------
For small, fixed-size work, `stackalloc` with a span avoids a temporary array:

```csharp
public static string CreateToken()
{
    Span<byte> bytes = stackalloc byte[32];
    RandomNumberGenerator.Fill(bytes);
    return Convert.ToHexString(bytes);
}
```

Only the returned string is allocated. Keep these buffers to a few hundred bytes, use a constant size, and never put `stackalloc` in a loop. A stack overflow cannot be caught and ends the process.

Generate JSON serializers at compile time
------
`System.Text.Json` source generation moves metadata work from runtime to build time. It reduces startup cost and supports trimming and Native AOT:

```csharp
[JsonSourceGenerationOptions(JsonSerializerDefaults.Web)]
[JsonSerializable(typeof(OrderSummary))]
[JsonSerializable(typeof(List<OrderSummary>))]
public partial class ApiJsonContext : JsonSerializerContext;
```

Serialize to the destination rather than through a string. An intermediate string holds the entire payload in memory as UTF-16, only to be encoded to UTF-8 afterward:

```csharp
await JsonSerializer.SerializeAsync(
    response.Body,
    summary,
    ApiJsonContext.Default.OrderSummary,
    cancellationToken);
```

Prefer built-in optimized types
------
The runtime already contains carefully tuned building blocks, and using them is usually clearer than writing custom code:

- `SearchValues<T>` for repeated searches over a fixed set of characters or strings
- `FrozenDictionary` and `FrozenSet` for collections built once and read constantly
- `string.Create` and interpolated strings instead of repeated concatenation
- `GetAlternateLookup` to query a string-keyed dictionary with a span

```csharp
private static readonly SearchValues<char> Reserved =
    SearchValues.Create("<>:\"/\\|?*");

public static bool HasReservedCharacter(ReadOnlySpan<char> name) =>
    name.ContainsAny(Reserved);
```

Upgrading the runtime can deliver more than hand-tuning, because each release improves these types and the compiler underneath them.

Watch for hidden allocations
------
Some allocations are not visible in the source:

- lambdas that capture local variables create a closure object
- passing a struct as an interface or `object` boxes it
- calling a method with a `params` array usually allocates that array
- enumerating through `IEnumerable<T>` can allocate an enumerator
- log calls with interpolated strings build the string even when the level is disabled

Mark lambdas `static` to make accidental capture a compile error, and use logging source generation on hot paths.

Prove the improvement
------
Measure both versions with BenchmarkDotNet and the memory diagnoser:

```csharp
[MemoryDiagnoser]
public class LineParsingBenchmarks
{
    private const string Line = "SKU-1042:17";

    [Benchmark(Baseline = true)]
    public int WithSplit()
    {
        var parts = Line.Split(':');
        return int.Parse(parts[0].Substring(4)) + int.Parse(parts[1]);
    }

    [Benchmark]
    public int WithSpan()
    {
        LineParser.TryParseLine(Line, out var product, out var quantity);
        return product + quantity;
    }
}
```

Read the `Allocated` column as well as the time. Then confirm the change in a load test, because a method that becomes five times faster may account for only one percent of a request.

Common mistakes to avoid
------
Watch for these issues:

- optimizing allocations without a profile
- returning a pooled array twice, or using it after return
- assuming a rented array is cleared or exactly the requested size
- using `stackalloc` with a size taken from user input
- serializing to a string before writing to a stream
- spreading span-heavy code through business logic
- claiming a system-wide gain from a microbenchmark

The best low-allocation code is a small, well-tested core behind an ordinary API. Callers see a simple method, the profiler sees a flat line, and the rest of the codebase stays easy to change.

------------------------------------------------------------------------

**Next Article:** Diagnosing .NET Memory and CPU Problems in Production: Counters, Traces, GC Dumps, and Containers
