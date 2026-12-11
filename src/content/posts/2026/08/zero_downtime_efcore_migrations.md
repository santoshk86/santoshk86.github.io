---
title: "Zero-Downtime Database Changes with EF Core: Expand and Contract, Migration Bundles, and Rollback"
pubDatetime: 2026-08-19T12:00:00Z
description: "Rolling deployments run the old and new versions of a service at the same time. Containers make that easy for code, but the database is shared by both versions."
series: cloud-native-dotnet10
tags:
  - dotnet
  - dotnet10
  - efcore
  - database
  - deployment
  - cicd
  - advanced
---

Rolling deployments run the old and new versions of a service at the same time. Containers make that easy for code, but the database is shared by both versions. A migration that renames a column or adds a required field can break the old version the moment it runs. Zero-downtime delivery depends on schema changes that are compatible with at least two application versions.

Apply the compatibility rule
------
Every schema change must work with:

```text
version N   (currently running)
version N+1 (being deployed)
```

During a rollback, version N runs against the schema created for N+1. If that breaks, rollback is not available. The rule therefore applies in both directions until the old version is fully retired.

Split breaking changes into expand and contract
------
Consider renaming `Customers.Name` to `Customers.DisplayName`. A single migration would break every running replica. Split it into phases, each shipped as a separate release:

1. **Expand:** add the nullable `DisplayName` column. The application writes both columns and reads the old one.
2. **Migrate:** backfill `DisplayName` in batches. The application now reads the new column, falling back to the old.
3. **Switch:** the application reads and writes only `DisplayName`.
4. **Contract:** after no running version uses `Name`, drop it and add constraints.

Each phase is backward-compatible with the previous one. The process takes longer, but every step is reversible and observable.

Keep migrations small and reviewable
------
```csharp
public partial class AddCustomerDisplayName : Migration
{
    protected override void Up(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.AddColumn<string>(
            name: "DisplayName",
            table: "Customers",
            maxLength: 200,
            nullable: true);
    }

    protected override void Down(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.DropColumn(name: "DisplayName", table: "Customers");
    }
}
```

Read the generated SQL for every migration before merging:

```bash
dotnet ef migrations script --idempotent \
  --project src/Orders.Infrastructure \
  --startup-project src/Orders.Api \
  --output artifacts/migrate.sql
```

EF Core sometimes expresses a rename as drop-and-add, which loses data. Reviewing the script catches this before production does.

Separate backfills from schema changes
------
Large data updates inside a migration hold locks and can exceed deployment timeouts. Run backfills as a resumable job:

```csharp
while (!ct.IsCancellationRequested)
{
    var updated = await db.Customers
        .Where(c => c.DisplayName == null)
        .OrderBy(c => c.Id)
        .Take(1_000)
        .ExecuteUpdateAsync(s => s.SetProperty(c => c.DisplayName, c => c.Name), ct);

    if (updated == 0) break;
    await Task.Delay(TimeSpan.FromMilliseconds(200), ct);
}
```

Small batches keep transactions short, the delay leaves capacity for production traffic, and the query condition makes the job safe to restart.

Do not migrate from application startup
------
Calling `Database.Migrate()` in `Program.cs` couples schema changes to process start. Several replicas may race, startup probes can time out, and the runtime identity needs schema-change permissions.

Run migrations as an explicit pipeline step before the new version rolls out. EF Core migration bundles produce a self-contained executable for this purpose:

```bash
dotnet ef migrations bundle \
  --project src/Orders.Infrastructure \
  --startup-project src/Orders.Api \
  --self-contained -r linux-x64 \
  --output artifacts/efbundle
```

```bash
./efbundle --connection "$MIGRATION_CONNECTION_STRING"
```

The bundle is built once with the application artifact and runs in the deployment job or a Kubernetes Job using a dedicated migration identity. It does not need the SDK or source code at deployment time.

Order the deployment pipeline
------
```text
build        -> application image + migration bundle
pre-deploy   -> backup check, run bundle against target database
deploy       -> rolling update of application
verify       -> smoke tests, error rate, latency
post-deploy  -> later release performs contract phase
```

Because the schema is already expanded, a failed application rollout can roll back without touching the database.

Mind locking and online operations
------
Some operations are cheap metadata changes; others rewrite tables or take exclusive locks. Before production:

- test migrations against a production-sized copy of data
- create indexes online where the database supports it
- add `NOT NULL` constraints only after backfill completes
- avoid changing column types on large tables in one step
- set a lock timeout so a blocked migration fails fast instead of stalling traffic

Add raw SQL to a migration with `migrationBuilder.Sql(...)` when EF Core cannot express an online operation.

Plan rollback realistically
------
`Down` methods are useful in development, but production rollback of destructive changes is rarely safe after new data has been written. Prefer forward fixes and design each release so that rolling back the application does not require rolling back the schema.

Before contract steps that delete data, take a verified backup or point-in-time restore marker, and confirm through telemetry that no code path still reads the old column.

Coordinate with other consumers
------
Reports, data pipelines, and other services may read the same tables. Treat the schema as a contract: announce deprecations, track readers through database audit or query statistics, and keep the old shape available until consumers move. Views can preserve an old shape temporarily during a transition.

Common mistakes to avoid
------
Watch for these issues:

- renaming or dropping columns in the same release that stops using them
- calling `Database.Migrate()` from every replica at startup
- running large backfills inside a migration transaction
- merging migrations without reading the generated SQL
- granting schema-change rights to the runtime identity
- relying on `Down` migrations as the production rollback plan
- forgetting reports and pipelines that read the same tables

Zero-downtime database delivery is a sequencing discipline. When every migration supports two application versions, runs as its own pipeline step, and leaves destructive changes for later, database changes stop being the riskiest part of a release.

------------------------------------------------------------------------

**Next Article:** Building an API Gateway with YARP: Routing, Authentication, Rate Limiting, and Service Discovery
