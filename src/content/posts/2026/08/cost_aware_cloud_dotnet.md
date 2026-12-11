---
title: "Cost-Aware Cloud .NET: Right-Sizing, Event-Driven Autoscaling, and FinOps Telemetry"
pubDatetime: 2026-08-22T12:00:00Z
description: "Cloud cost is an engineering property, like latency or availability."
series: cloud-native-dotnet10
tags:
  - dotnet
  - dotnet10
  - cloud
  - performance
  - kubernetes
  - finops
  - observability
  - advanced
---

Cloud cost is an engineering property, like latency or availability. It is shaped by allocation patterns, instance sizes, replica counts, data movement, retention settings, and architectural choices made long before the invoice arrives. Teams that treat cost as a finance report react months late. Teams that treat it as a runtime signal can make trade-offs while the code is still easy to change.

Know where the money goes
------
For a typical .NET service platform, spend concentrates in a few places:

- compute reserved for containers or app plans
- managed databases and their provisioned throughput
- log and trace ingestion and retention
- network egress and cross-region traffic
- idle non-production environments
- AI model tokens, when the service uses them

Start with tagging so every resource maps to a service, environment, and owner. Without allocation, cost conversations become arguments about whose bill it is.

Right-size from measurements
------
Requests in Kubernetes reserve capacity whether or not it is used. A pod requesting one CPU but averaging 0.1 wastes most of its reservation across every replica.

Compare requested versus used CPU and memory over representative weeks, including peak periods. Set requests near sustained usage at peak with headroom, and let autoscaling handle bursts. Revisit after significant releases; a performance improvement saves money only if the requests are lowered afterward.

.NET adapts well to smaller containers. With dynamic GC adaptation, Server GC heap size follows actual load instead of assuming the whole node. Measure working set and GC pause time after reducing memory requests rather than assuming the old size was required.

Make the application cheaper per request
------
Performance work is cost work. The highest-value changes are usually:

- removing N+1 queries and over-fetching
- caching expensive reads with clear invalidation
- streaming large responses instead of buffering them
- reducing allocations on hot paths
- compressing responses where CPU is cheaper than egress
- batching calls to remote services

Measure cost per unit of business work, such as cost per thousand orders. That number stays meaningful as traffic grows, while total spend alone hides efficiency changes.

Scale on real demand with KEDA
------
CPU-based autoscaling suits APIs. Event-driven workers should scale on the work waiting for them. KEDA scales Kubernetes workloads from external signals, including scaling to zero.

```yaml
apiVersion: keda.sh/v1alpha1
kind: ScaledObject
metadata:
  name: payments-worker
spec:
  scaleTargetRef:
    name: payments-worker
  minReplicaCount: 0
  maxReplicaCount: 30
  cooldownPeriod: 300
  triggers:
    - type: azure-servicebus
      metadata:
        queueName: payments
        namespace: sb-orders-prod
        messageCount: "50"
      authenticationRef:
        name: keda-workload-identity
```

Scaling to zero saves money for bursty or overnight workloads, but adds start latency for the first message. Use it where message age targets allow, and keep a minimum replica for latency-sensitive queues. Fast-starting images, including Native AOT where it fits, make scale-from-zero more practical.

Use cheaper capacity where interruption is acceptable
------
Spot or preemptible nodes cost much less but can be reclaimed with short notice. They suit:

- stateless queue workers with idempotent handlers
- batch jobs and reindexing
- build agents and test environments

Keep APIs that need availability on regular nodes, or mix node pools with pod disruption budgets and topology spread so a reclaim event never removes all replicas. Graceful shutdown handling from earlier articles is what makes interruptions harmless.

Commit to steady baseline usage with reservations or savings plans, and leave variable demand on on-demand or spot capacity.

Control telemetry cost
------
Observability is essential and can quietly become one of the largest bills. Reduce cost without losing signal:

- sample traces, keeping all errors and slow requests through tail-based sampling
- prefer metrics over logs for high-volume counts
- set log levels per category, and avoid logging full payloads
- choose retention by purpose: short for debug logs, longer for audit events
- drop high-cardinality attributes that nobody queries

```json
{
  "Logging": {
    "LogLevel": {
      "Default": "Information",
      "Microsoft.AspNetCore": "Warning",
      "Microsoft.EntityFrameworkCore.Database.Command": "Warning"
    }
  }
}
```

Review the top log categories by volume monthly. A single chatty dependency logger often accounts for a large share of ingestion.

Watch data and network charges
------
Cross-region and internet egress, cross-zone traffic in some clouds, and NAT gateway processing can rival compute cost. Keep chatty services and their databases in the same region, use private endpoints, cache static content at the edge, and avoid exporting telemetry across regions without a reason.

For databases, right-size provisioned throughput or vCores, use autoscale tiers where load varies, and archive cold data to cheaper storage instead of keeping everything in the primary store.

Turn off what nobody uses
------
Non-production environments often run 24 hours a day for teams working eight. Schedule scale-down for development and test clusters, delete preview environments when their pull request closes, and set expiry tags on experimental resources. Infrastructure as code makes recreation cheap, which makes deletion safe.

Put cost in the engineering loop
------
Make cost visible where engineers already look:

- budgets and anomaly alerts per service and environment
- a cost panel on the service dashboard next to latency and errors
- cost per business unit tracked over time
- estimated cost impact in infrastructure pull requests

The goal is not the lowest possible bill. It is spending deliberately: paying for availability where users need it and removing waste where they do not.

Common mistakes to avoid
------
Watch for these issues:

- leaving resource requests at initial guesses
- scaling queue workers on CPU instead of backlog
- running every workload on on-demand capacity
- logging full request bodies at information level
- retaining debug logs as long as audit logs
- keeping preview environments after their branch merges
- reviewing cost only when the monthly invoice arrives

Cost-aware engineering uses the same tools as reliability work: measurement, ownership, and feedback loops. When cost is a visible service metric, efficiency improvements become part of normal development instead of an emergency project.

------------------------------------------------------------------------

**Next Article:** Multi-Region .NET Architecture: Failover, Data Replication, and Disaster Recovery Drills
