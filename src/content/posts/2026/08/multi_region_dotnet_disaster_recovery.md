---
title: "Multi-Region .NET Architecture: Failover, Data Replication, and Disaster Recovery Drills"
pubDatetime: 2026-08-23T12:00:00Z
description: "Zones protect a service from a data-center failure. Regions protect it from larger events: a regional outage, a broken platform update, or a networking failure that affects a whole geography."
series: cloud-native-dotnet10
tags:
  - dotnet
  - dotnet10
  - cloud
  - architecture
  - distributed-systems
  - resilience
  - disaster-recovery
  - advanced
---

Zones protect a service from a data-center failure. Regions protect it from larger events: a regional outage, a broken platform update, or a networking failure that affects a whole geography. Multi-region architecture is expensive and complex, so it should be chosen from explicit recovery objectives, built around the data layer, and proven through regular drills.

Start from recovery objectives
------
Two numbers drive the design:

```text
RTO (recovery time objective)  -> how long the service may be unavailable
RPO (recovery point objective) -> how much recent data may be lost
```

An internal reporting tool might accept hours of downtime and a day of data loss. A payment service may require minutes and near-zero loss. Set objectives per capability, not per company, because a single target for everything overspends on some services and underprotects others.

Choose a topology
------
```text
backup and restore     -> lowest cost, longest recovery
warm standby           -> secondary runs at reduced scale, scales up on failover
active-passive         -> secondary fully provisioned, receives traffic only on failover
active-active          -> both regions serve traffic continuously
```

Active-active offers the fastest recovery and best latency for global users, but it forces difficult data decisions. Many systems run active-active for stateless and read-heavy paths and active-passive for write-critical data.

Design the data layer first
------
Compute is easy to duplicate. Data determines what is possible.

- **Asynchronous replication** keeps writes fast but can lose the last seconds of data on failover. That lag is the effective RPO.
- **Synchronous replication** across regions avoids loss but adds latency to every write.
- **Multi-region writes** remove the single primary but require conflict resolution and idempotent, commutative updates where possible.

Azure SQL failover groups provide a stable listener endpoint that follows the primary, so applications do not change connection strings during failover:

```text
Server=tcp:fog-orders.database.windows.net;Database=orders;...
```

A read-only listener can route reporting queries to the secondary. Cosmos DB offers multi-region writes with configurable consistency and conflict policies. Pick the store and consistency level based on the RPO, not on habit.

Make the application region-aware
------
The .NET service should be deployable unchanged to any region, with region-specific values supplied by configuration:

```csharp
builder.Services.AddOptions<RegionOptions>()
    .BindConfiguration("Region")
    .ValidateDataAnnotations()
    .ValidateOnStart();

builder.Services.AddOpenTelemetry()
    .ConfigureResource(resource => resource
        .AddService("orders-api")
        .AddAttributes([new("cloud.region", builder.Configuration["Region:Name"]!)]));
```

Tag telemetry with the region so dashboards can show each region separately. Avoid hidden single-region dependencies: a shared cache, Key Vault, container registry, or identity endpoint in one region can stop the secondary from starting during the very outage it exists for.

Route global traffic
------
A global load balancer such as Azure Front Door or Traffic Manager directs users to healthy regions.

- health probes should hit a readiness endpoint that reflects whether the region can serve requests
- probe paths must not depend on the other region
- DNS-based routing is affected by client caching, so failover time includes TTL

Do not make failover fully automatic for stateful primaries unless data loss on false positives is acceptable. A common pattern is automatic traffic failover for stateless reads and an operator-confirmed data failover for writes.

Handle messages and background work
------
Queues and topics are also regional state. Options include geo-replicated namespaces, independent namespaces per region with idempotent consumers, or publishing through an outbox that can replay after failover.

Background schedulers need a single owner. When both regions can run the same job, use a distributed lease in the primary data store so failover moves ownership instead of duplicating work.

Keep regions consistent
------
Drift between regions is the most common reason failover fails. Deploy infrastructure for both regions from the same infrastructure-as-code modules, roll out applications to both in the same pipeline, and compare versions and configuration continuously. A secondary running last month's build is not a recovery plan.

Write the failover runbook
------
A useful runbook covers:

1. how to declare a regional incident and who decides
2. how to fail over data and confirm the new primary
3. how to shift traffic and confirm health in the secondary
4. how to scale the secondary to full capacity
5. how to communicate status to users and stakeholders
6. how to fail back after the primary recovers, including resynchronizing data

Fail-back is often harder than failover because the original region has stale or divergent data. Plan it explicitly.

Practice with drills
------
An untested recovery plan is a hypothesis. Schedule drills at increasing levels of realism:

- tabletop walkthroughs of the runbook
- restoring backups into an isolated environment and verifying data
- failing over a non-production environment end to end
- injecting faults with chaos tooling, such as blocking a dependency or a zone
- planned production failovers during low-traffic windows

Measure actual RTO and RPO in every drill, then fix the gaps. Teams that drill regularly discover expired credentials, missing quotas, and hard-coded region names before an incident does.

Check capacity and quotas
------
During a regional outage, many customers fail over to the same paired regions at once. Reserve capacity or keep a warm baseline in the secondary, and verify subscription quotas for cores, IP addresses, and database tiers there in advance.

Common mistakes to avoid
------
Watch for these issues:

- choosing active-active without a data conflict strategy
- leaving a single-region dependency in the failover path
- assuming asynchronous replication means zero data loss
- automating write failover on noisy health signals
- letting the secondary region drift in version or configuration
- planning failover but not fail-back
- never measuring RTO and RPO in a real drill

Multi-region architecture is a promise about recovery time and data loss. It holds only when the data strategy matches the objectives, both regions stay identical, and the team has practiced the failover often enough that the real event feels routine.

------------------------------------------------------------------------

**Series Complete:** These ten articles move production .NET services onto a cloud-native platform: hardened containers, Kubernetes operations, infrastructure as code, secretless identity, reliable messaging, zero-downtime data changes, an API gateway, progressive delivery, cost awareness, and multi-region recovery.

**Next Article:** Multi-Agent Orchestration in .NET: Sequential, Concurrent, Handoff, and Supervisor Patterns
