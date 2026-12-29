---
title: "Database Throughput in .NET: Connection Pools, Keyset Pagination, Short Transactions, and Bulk Writes"
pubDatetime: 2026-12-28T12:00:00Z
description: "Every query can be fast and the database layer can still be the bottleneck. Throughput depends on how long each operation holds a connection and a lock."
series: high-performance-dotnet
tags:
  - dotnet
  - dotnet10
  - csharp
  - efcore10
  - database
  - performance
  - advanced
---

Every query can be fast and the database layer can still be the bottleneck. Throughput depends on how long each operation holds a connection and a lock, not only on how long its SQL takes to run. A service with 5 ms queries can time out under load because each request keeps a transaction open for half a second.

The basics still come first: project only the columns you need, avoid N+1 queries, and index the common paths. This article covers what limits you after that. The examples use EF Core 10 and SQL Server.

Do the pool arithmetic
------
Opening a `SqlConnection` normally borrows a physical connection from a pool, and disposing it returns the connection. The pool holds 100 connections by default, for each distinct connection string in each process.

Divide the pool size by the hold time to get the ceiling:

- 100 connections held for 20 ms each allow about 5,000 operations per second.
- The same 100 held for 500 ms allow about 200.

When every connection is busy, callers wait. After 15 seconds by default, they fail with a message that is easy to misread:

```text
Timeout expired. The timeout period elapsed prior to obtaining a
connection from the pool.
```

No SQL was sent, so the database may look idle while the application is failing. The limit is also per process: 20 replicas with 100 connections each can open 2,000. Raising `Max Pool Size` is sometimes right, but it often moves the queue from your process to the database, where it affects everyone.

Watch the pool while the service is under load:

```bash
dotnet-counters monitor --process-id 12345 --counters Microsoft.Data.SqlClient.EventSource
```

Compare active connections with the pool limit. If they stay close to it, find out what holds them before you raise it.

Hold connections for less time
------
EF Core opens a connection for each query and closes it afterwards. A `DbContext` that lives for the whole request does not hold a connection for the whole request. An explicit transaction does, from the moment it begins until it ends:

```csharp
// Avoid: the connection and the row locks are held during the HTTP call.
await using var transaction = await db.Database
    .BeginTransactionAsync(cancellationToken);

order.Status = OrderStatus.Paying;
await db.SaveChangesAsync(cancellationToken);
await payments.ChargeAsync(order.Id, order.Total, cancellationToken);
order.Status = OrderStatus.Paid;

await db.SaveChangesAsync(cancellationToken);
await transaction.CommitAsync(cancellationToken);
```

If the payment provider slows to two seconds, so does every connection and lock behind it. Split the work into two short writes with the call between them:

```csharp
order.Status = OrderStatus.Paying;
await db.SaveChangesAsync(cancellationToken);

await payments.ChargeAsync(order.Id, order.Total, cancellationToken);

order.Status = OrderStatus.Paid;
await db.SaveChangesAsync(cancellationToken);
```

This version can stop halfway, so it needs an idempotent payment call and a job that resumes orders left in `Paying`. The long transaction had the same weakness, because rolling back the database never refunds a card. It only hid the problem.

A single `SaveChangesAsync` is already atomic. You need an explicit transaction only when several commands must succeed together.

Do not confuse context pooling with connection pooling
------
`AddDbContextPool` reuses `DbContext` objects. It saves allocations and setup work, and has no effect on the number of database connections:

```csharp
builder.Services.AddDbContextPool<StoreDbContext>(options =>
    options.UseSqlServer(connectionString));
```

It helps when small queries run at very high rates. Keep request-specific state, such as a tenant id, out of private fields on a pooled context. EF Core resets its own state between uses, but it does not know about yours.

Replace deep offsets with keyset pagination
------
`Skip` and `Take` are fine for the first few pages. The database still has to read every skipped row, so the cost grows with the page number. Keyset pagination remembers the last row and continues from there:

```csharp
public sealed record OrderListItem(long Id, DateTime CreatedAt, decimal Total);

public static IQueryable<OrderListItem> NextPage(
    StoreDbContext db,
    int customerId,
    OrderListItem last,
    int pageSize) =>
    db.Orders
        .AsNoTracking()
        .Where(order => order.CustomerId == customerId)
        .Where(order => order.CreatedAt < last.CreatedAt
            || (order.CreatedAt == last.CreatedAt && order.Id < last.Id))
        .OrderByDescending(order => order.CreatedAt)
        .ThenByDescending(order => order.Id)
        .Take(pageSize)
        .Select(order => new OrderListItem(order.Id, order.CreatedAt, order.Total));
```

The `Id` breaks ties. Without it, rows that share a timestamp can be skipped at a page boundary. The index must match the filter and the order:

```csharp
modelBuilder.Entity<Order>()
    .HasIndex(order => new { order.CustomerId, order.CreatedAt, order.Id })
    .IsDescending(false, true, true)
    .IncludeProperties(order => order.Total);
```

I compared the two on a local SQL Server with 500,000 orders, reading 50 rows for a customer with about 100,000:

| Query | Logical reads | Time |
| --- | --- | --- |
| First page | 3 | about 1 ms |
| `Skip(80_000)` | 493 | about 26 ms |
| Keyset, same position | 7 | about 2 ms |

Your numbers will differ, but the shape will not: offset cost grows with depth, and keyset cost stays nearly flat. The offset query even had a covering index here. Without one, it does far more work.

The trade-off is that users can move to the next page but cannot jump to page 1,600. Few people need to. If they do, a date filter usually serves them better.

Stop readers from waiting for writers
------
With SQL Server's traditional read committed behaviour, a reader waits when it reaches a row that another transaction has changed but not committed. One slow writer can then stall many simple reads.

Read committed snapshot isolation (RCSI) lets the reader see the last committed version instead. Check whether it is on:

```sql
SELECT name, is_read_committed_snapshot_on
FROM sys.databases;
```

It is on by default in Azure SQL Database, and EF Core enables it for databases that it creates. A database created another way on SQL Server usually has it off. That difference explains some blocking that appears in production and never in a test database.

Turning it on changes behaviour, so treat it as a planned change. Row versions use extra storage, and code that relied on readers being blocked may read a value that is about to change. Writers still block writers. If a decision depends on a value that you read earlier, protect it with a concurrency token or a conditional update.

Reduce round trips for large writes
------
`SaveChangesAsync` groups statements into batches, 42 per command by default on SQL Server. That suits normal requests. In my test, inserting 20,000 rows took 477 commands, and each one is a network round trip in production.

For imports, stream the rows into a temporary table and apply them with one statement:

```csharp
await using var connection = new SqlConnection(connectionString);
await connection.OpenAsync(cancellationToken);

await using (var create = new SqlCommand(
    """
    CREATE TABLE #PriceUpdates (
        Sku nvarchar(64) NOT NULL PRIMARY KEY,
        Amount decimal(18, 2) NOT NULL);
    """,
    connection))
{
    await create.ExecuteNonQueryAsync(cancellationToken);
}

using (var bulkCopy = new SqlBulkCopy(connection)
{
    DestinationTableName = "#PriceUpdates",
    BulkCopyTimeout = 60
})
{
    await bulkCopy.WriteToServerAsync(rows, cancellationToken);
}

await using var update = new SqlCommand(
    """
    UPDATE p
    SET p.Amount = u.Amount
    FROM dbo.Prices AS p
    JOIN #PriceUpdates AS u ON u.Sku = p.Sku
    WHERE p.Amount <> u.Amount;
    """,
    connection);

var changed = await update.ExecuteNonQueryAsync(cancellationToken);
```

Here `rows` is a `DataTable`, which is simple but holds everything in memory. Pass a `DbDataReader` for large files. The temporary table belongs to the connection, so all three steps must share it.

The final `WHERE` skips unchanged rows, which also makes the import safe to repeat. Avoid copying straight into a live table without checking the options: by default, `SqlBulkCopy` does not check foreign key and check constraints or fire triggers. A very large update also holds many locks at once, so apply it in ranges.

Retry the whole transaction
------
Cloud databases drop connections occasionally, and `EnableRetryOnFailure` handles that for single operations. It refuses to run inside a transaction that you started yourself, because it cannot replay your code. Give it the complete unit of work:

```csharp
var strategy = db.Database.CreateExecutionStrategy();

await strategy.ExecuteAsync(async () =>
{
    db.ChangeTracker.Clear();

    await using var transaction = await db.Database
        .BeginTransactionAsync(cancellationToken);

    await db.Orders
        .Where(order => order.Id == orderId)
        .ExecuteUpdateAsync(
            setters => setters.SetProperty(
                order => order.Status,
                OrderStatus.Cancelled),
            cancellationToken);

    db.OrderEvents.Add(new OrderEvent(orderId, "cancelled"));
    await db.SaveChangesAsync(cancellationToken);

    await transaction.CommitAsync(cancellationToken);
});
```

The block may run more than once, so it must load or create everything it needs and must not send emails or call other services. If the connection drops during the commit, the outcome is unknown. A unique key on the operation prevents a retry from applying it twice.

Test the number of commands
------
An N+1 query passes every functional test. An interceptor can make it fail:

```csharp
public sealed class CommandCounter : DbCommandInterceptor
{
    private int count;

    public int Count => Volatile.Read(ref count);

    public override ValueTask<InterceptionResult<DbDataReader>> ReaderExecutingAsync(
        DbCommand command,
        CommandEventData eventData,
        InterceptionResult<DbDataReader> result,
        CancellationToken cancellationToken = default)
    {
        Interlocked.Increment(ref count);
        return ValueTask.FromResult(result);
    }
}
```

Register it with `AddInterceptors` in the test's context options, call the code, and assert on the count:

```csharp
var page = await OrderQueries
    .NextPage(db, customerId, last, pageSize: 50)
    .ToListAsync(cancellationToken);

Assert.Equal(1, counter.Count);
```

This version counts asynchronous queries that return rows. Override the synchronous and non-query methods too if your code uses them.

Run these tests against the real database engine. Blocking, isolation, and query plans are exactly what an in-memory substitute leaves out.

Common mistakes to avoid
------
Watch for these issues:

- raising the pool size before finding out what holds the connections
- calling another service inside a database transaction
- expecting `AddDbContextPool` to reduce database connections
- paging deeply with `Skip`, or using a keyset without a unique tie-breaker
- assuming production uses the same isolation settings as the test database
- importing thousands of rows through tracked entities
- putting side effects inside a block that can be retried

Start with the hold time. Keep transactions short, read pages from where the last one ended, and send large writes in bulk. When a connection is returned in milliseconds, the default pool goes a long way.

------------------------------------------------------------------------

**Series Complete:** These eight articles cover high-performance .NET from the thread pool to the database: async that scales, bounded pipelines, low-allocation code, evidence-based production diagnostics, performance tests that can fail, locks that nobody waits for, outbound calls that do not queue, and connections that are returned quickly.
