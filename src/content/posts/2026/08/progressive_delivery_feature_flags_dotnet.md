---
title: "Progressive Delivery for .NET: Feature Flags, Canary Releases, and Automated Rollback"
pubDatetime: 2026-08-21T12:00:00Z
description: "A pipeline that builds, tests, and deploys automatically still exposes every user to a new version at once. Progressive delivery reduces that blast radius."
series: cloud-native-dotnet10
tags:
  - dotnet
  - dotnet10
  - aspnetcore
  - cloud
  - deployment
  - feature-flags
  - cicd
  - advanced
---

A pipeline that builds, tests, and deploys automatically still exposes every user to a new version at once. Progressive delivery reduces that blast radius. New code reaches a small slice of traffic first, the system compares its behavior against the current version, and promotion or rollback follows the evidence. Two tools do most of the work: canary deployments for code, and feature flags for behavior.

Separate deployment from release
------
```text
deployment -> new code is running in production
release    -> users experience the new behavior
```

Canaries control deployment risk: does the new build start, perform, and stay healthy under real traffic? Feature flags control release risk: is the new behavior correct and valuable for users? Keeping them separate lets teams deploy often while releasing deliberately.

Add feature management to ASP.NET Core
------
```csharp
builder.Services.AddFeatureManagement()
    .WithTargeting<HttpContextTargetingContextAccessor>();
```

```json
{
  "FeatureManagement": {
    "NewCheckout": {
      "EnabledFor": [
        {
          "Name": "Microsoft.Targeting",
          "Parameters": {
            "Audience": {
              "Groups": [ { "Name": "beta-testers", "RolloutPercentage": 100 } ],
              "DefaultRolloutPercentage": 5
            }
          }
        }
      ]
    }
  }
}
```

```csharp
app.MapPost("/checkout", async (CheckoutRequest request, IFeatureManager features, CheckoutService service) =>
{
    return await features.IsEnabledAsync("NewCheckout")
        ? await service.CheckoutV2Async(request)
        : await service.CheckoutAsync(request);
});
```

`HttpContextTargetingContextAccessor` is an application class implementing `ITargetingContextAccessor`; it supplies the user ID and groups from the current request. Targeting is sticky: the same user stays in or out of the rollout as the percentage grows, which avoids users flipping between experiences on each request.

Centralize flag configuration
------
Flags stored in `appsettings.json` require a deployment to change. Store production flags in a managed configuration service so they change without redeploying, and use a refresh interval or push notification so all replicas converge quickly.

Flag changes are production changes. Restrict who can change them, record an audit trail, and show recent flag changes on the same dashboard as deployments, because both explain sudden behavior changes.

Design flags for removal
------
Every flag adds a code path that must be tested. Give each flag:

- an owner
- a type: release, experiment, operational kill switch, or permission
- an expected removal date

Release flags should disappear within weeks of full rollout. Operational kill switches, such as disabling an expensive recommendation call during an incident, may live longer but must be tested regularly. Track flags in code with a single constants class so unused ones are easy to find.

Run canary deployments
------
A canary runs the new version alongside the stable one with a small share of traffic. On Azure Container Apps, revisions support weighted traffic directly:

```bash
az containerapp ingress traffic set \
  --name orders-api \
  --resource-group rg-orders-prod \
  --revision-weight orders-api--v42=90 orders-api--v43=10
```

On Kubernetes, tools such as Argo Rollouts or Flagger manage weights through the ingress or service mesh and automate the analysis steps. Typical stages are 5%, 25%, 50%, and 100%, with a fixed observation time at each step.

Define promotion criteria before deploying
------
Automated analysis needs objective signals that compare canary and baseline:

- HTTP 5xx rate and failed dependency calls
- p95 and p99 latency
- business metrics such as checkout completion
- saturation signals such as CPU throttling and queue age
- error logs with a new exception type

Tag all telemetry with the service version so canary and stable can be compared in one query.

```csharp
builder.Services.AddOpenTelemetry()
    .ConfigureResource(resource => resource
        .AddService("orders-api", serviceVersion: builder.Configuration["Build:Version"]));
```

Compare rates rather than counts, require a minimum sample size, and treat missing data as a failure rather than a pass.

Roll back automatically
------
When analysis fails, shift traffic back to the stable version without waiting for a human. Rollback should be a routing change, not a rebuild. That is only possible when:

- the previous version is still deployed and warm
- database changes are backward-compatible
- message contracts remain readable by the old version
- configuration for the old version is still available

After automatic rollback, alert the owning team with the failing signal and the comparison query. The goal is fast containment; diagnosis can follow.

Handle state and side effects carefully
------
Canaries share databases, queues, and caches with stable versions. A canary that writes a new data shape or publishes a new event version can affect the whole system even at 1% traffic. Use the expand-and-contract approach for data, version events, and keep cache keys compatible or versioned.

Background workers need special attention. A canary worker processes a share of messages, not a share of users. Gate new consumer behavior with a flag, or roll out consumers by partition.

Test both paths
------
While a flag exists, both code paths are production code. Run integration tests with the flag on and off, and include flag configuration in end-to-end test environments. After removal, delete the old path and its tests in the same change.

Common mistakes to avoid
------
Watch for these issues:

- releasing behavior to 100% of users on deployment
- using random percentage evaluation where sticky targeting is needed
- leaving release flags in code for months
- changing production flags without audit or visibility
- judging canaries on raw counts or small samples
- rolling back code that depends on a schema the old version cannot read
- forgetting that canary workers process shared queues

Progressive delivery replaces a single high-stakes release with a series of small, observable decisions. Canaries limit what a bad build can break, feature flags limit what a bad idea can affect, and automated rollback limits how long either lasts.

------------------------------------------------------------------------

**Next Article:** Cost-Aware Cloud .NET: Right-Sizing, Event-Driven Autoscaling, and FinOps Telemetry
