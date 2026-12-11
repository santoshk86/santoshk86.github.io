---
title: "Containerizing .NET 10 Services: SDK Container Publish, Chiseled Images, and Supply-Chain Hardening"
pubDatetime: 2026-08-14T12:00:00Z
description: "The previous series added AI capabilities to production .NET systems."
series: cloud-native-dotnet10
tags:
  - dotnet
  - dotnet10
  - cloud
  - containers
  - security
  - supply-chain
  - advanced
---

The previous series added AI capabilities to production .NET systems. This series turns to the platform those systems run on: containers, Kubernetes, infrastructure as code, identity, messaging, delivery, cost, and multi-region recovery. It starts with the unit every cloud platform deploys: a container image. A good image is small, reproducible, non-root, traceable to its source, and boring to operate.

Know what the image must contain
------
A framework-dependent ASP.NET Core service needs three things at runtime:

- the ASP.NET Core runtime matching the target framework
- the published application output
- operating-system libraries the runtime and application depend on

It does not need the SDK, a package manager, compilers, source code, test projects, or a shell. Every extra binary increases image size, scan noise, and the tools available to an attacker after a compromise.

Publish containers directly from the SDK
------
The .NET SDK can build an OCI image without a Dockerfile. This is a good default for ordinary services because the SDK already knows the runtime, entry point, and target architecture.

```xml
<PropertyGroup>
  <TargetFramework>net10.0</TargetFramework>
  <ContainerRepository>orders-api</ContainerRepository>
  <ContainerFamily>noble-chiseled</ContainerFamily>
</PropertyGroup>

<ItemGroup>
  <ContainerLabel Include="org.opencontainers.image.source" Value="https://github.com/contoso/orders" />
</ItemGroup>
```

```bash
dotnet publish src/Orders.Api -c Release \
  --os linux --arch x64 \
  -t:PublishContainer \
  -p:ContainerImageTags='"1.8.0;sha-3f2c9e1"'
```

Set `ContainerRegistry` to push directly to a registry from CI. Tag images with an immutable identifier such as the commit SHA; a moving tag like `latest` is useful for humans but should never be what production deploys.

Prefer chiseled or distroless runtime images
------
Chiseled Ubuntu images include only the packages the .NET runtime needs. They have no shell and no package manager, and they run as a non-root user by default.

That has operational consequences:

- `kubectl exec -- sh` will not work; use ephemeral debug containers
- health probes must be HTTP or gRPC, not shell commands
- native dependencies such as ICU or image libraries must be selected deliberately

If the application needs globalization data, use the `-extra` chiseled variant or enable invariant globalization when the application truly does not need culture-specific behavior.

```xml
<InvariantGlobalization>true</InvariantGlobalization>
```

Do not enable invariant mode just to make an image smaller if users depend on culture-aware sorting, formatting, or casing.

Use a Dockerfile when the build needs it
------
A multi-stage Dockerfile is still appropriate for native dependencies, custom certificates, or monorepo builds that the SDK target cannot express cleanly.

```dockerfile
FROM mcr.microsoft.com/dotnet/sdk:10.0 AS build
WORKDIR /src
COPY Directory.Packages.props Directory.Build.props ./
COPY src/Orders.Api/Orders.Api.csproj src/Orders.Api/
RUN dotnet restore src/Orders.Api/Orders.Api.csproj
COPY src/ src/
RUN dotnet publish src/Orders.Api/Orders.Api.csproj -c Release -o /app --no-restore

FROM mcr.microsoft.com/dotnet/aspnet:10.0-noble-chiseled AS runtime
WORKDIR /app
COPY --from=build /app .
USER $APP_UID
EXPOSE 8080
ENTRYPOINT ["dotnet", "Orders.Api.dll"]
```

Copy project files before source files so the restore layer is cached until dependencies change. Add a `.dockerignore` that excludes `bin/`, `obj/`, `.git/`, local settings, and secrets.

Respect the container runtime contract
------
.NET container images listen on port 8080 by default and run as the non-root `app` user. Keep that convention unless there is a reason to change it, and configure the orchestrator to route to the same port.

The runtime reads cgroup limits, so garbage collection and thread-pool sizing adapt to the container's CPU and memory limits. Set limits intentionally rather than tuning GC settings first. When memory pressure appears, measure heap size, allocation rate, and working set before changing `DOTNET_GCHeapHardLimitPercent` or switching GC modes.

Pin base images and rebuild often
------
Base images receive security patches independently of the application. Two practices work together:

1. pin the base image by digest in release builds so a build is reproducible
2. automatically rebuild and redeploy when a patched base image is published

Dependency update tools can raise pull requests for both NuGet packages and base image digests. A pinned image that is never refreshed is reproducible but slowly becomes vulnerable.

Generate an SBOM and provenance
------
A software bill of materials records what the image contains. Provenance records how and where it was built. Both help answer "are we affected?" during the next vulnerability disclosure.

```bash
docker buildx build \
  --sbom=true \
  --provenance=mode=max \
  --tag myregistry.azurecr.io/orders-api:sha-3f2c9e1 \
  --push .
```

Store SBOMs with the image in the registry rather than as loose CI artifacts. Then scanning, admission, and incident response can work from the same source of truth.

Sign images and verify at deployment
------
Signing proves an image came from the trusted pipeline. Verification at admission prevents an unsigned or tampered image from running.

```bash
cosign sign --yes myregistry.azurecr.io/orders-api@sha256:4be1...
```

Sign the digest, not the tag. Use keyless signing with the CI workload identity, or a key held in a managed key store. Enforce verification with an admission policy in the cluster so the control applies even when someone deploys by hand.

Scan with a policy, not a wall of findings
------
Image scanners report vulnerabilities in operating-system packages and application dependencies. A useful policy distinguishes:

- critical and high findings with a fixed version available
- findings in packages that are not reachable from the application
- findings without a fix that require compensating controls

Fail builds on fixable critical issues. Track accepted exceptions with an owner and expiry date. A scanner that blocks every build on unfixable noise trains teams to bypass it.

A container-readiness checklist
------
Before an image reaches production, verify:

- it is built from a pinned, supported base image
- it runs as a non-root user with no shell where possible
- it is tagged with an immutable identifier and deployed by digest
- it contains no secrets, source code, or development settings
- it has an SBOM, provenance, and a signature
- the scan policy has passed or exceptions are recorded
- the listening port and health endpoints match the deployment manifest

Common mistakes to avoid
------
Watch for these issues:

- shipping the SDK image to production
- deploying `latest` or other mutable tags
- copying the entire repository before `dotnet restore`
- baking connection strings or certificates into an image layer
- relying on a shell for health checks or debugging
- pinning base images forever without automated refresh
- treating vulnerability scanning as a report nobody owns

A container image is the release artifact for a cloud-native service. When it is minimal, signed, described, and rebuilt continuously, every later platform control has a trustworthy foundation.

------------------------------------------------------------------------

**Next Article:** Running ASP.NET Core on Kubernetes: Probes, Graceful Shutdown, Resource Limits, and Autoscaling
