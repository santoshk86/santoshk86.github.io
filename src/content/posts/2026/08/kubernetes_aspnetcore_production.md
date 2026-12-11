---
title: "Running ASP.NET Core on Kubernetes: Probes, Graceful Shutdown, Resource Limits, and Autoscaling"
pubDatetime: 2026-08-15T12:00:00Z
description: "Kubernetes restarts failed containers, spreads replicas across nodes, and replaces pods during deployments."
series: cloud-native-dotnet10
tags:
  - dotnet
  - dotnet10
  - aspnetcore
  - cloud
  - kubernetes
  - containers
  - resilience
  - advanced
---

Kubernetes restarts failed containers, spreads replicas across nodes, and replaces pods during deployments. It can only do those things well when the application tells it the truth about startup, readiness, shutdown, and resource needs. Most production incidents on Kubernetes come from a mismatch between what the application does and what the manifest assumes.

Separate startup, readiness, and liveness
------
Each probe answers a different question:

```text
startup   -> has the process finished initializing?
readiness -> should this pod receive traffic right now?
liveness  -> is the process stuck beyond recovery?
```

Liveness should be cheap and local. It must not call the database, cache, or another service; otherwise a dependency outage causes Kubernetes to restart every healthy replica at once. Readiness may check critical dependencies, because removing a pod from load balancing is reversible.

```csharp
builder.Services.AddHealthChecks()
    .AddCheck("self", () => HealthCheckResult.Healthy(), tags: ["live"])
    .AddDbContextCheck<OrdersDbContext>("database", tags: ["ready"]);

var app = builder.Build();

app.MapHealthChecks("/health/live", new HealthCheckOptions
{
    Predicate = check => check.Tags.Contains("live")
});

app.MapHealthChecks("/health/ready", new HealthCheckOptions
{
    Predicate = check => check.Tags.Contains("ready")
});
```

Keep health endpoints unauthenticated on the internal port only, or restrict them at the ingress. They should not reveal dependency details to the internet.

Configure probes to match real behavior
------
```yaml
containers:
  - name: orders-api
    image: myregistry.azurecr.io/orders-api@sha256:4be1...
    ports:
      - containerPort: 8080
    startupProbe:
      httpGet: { path: /health/live, port: 8080 }
      periodSeconds: 5
      failureThreshold: 24
    readinessProbe:
      httpGet: { path: /health/ready, port: 8080 }
      periodSeconds: 10
      timeoutSeconds: 2
      failureThreshold: 3
    livenessProbe:
      httpGet: { path: /health/live, port: 8080 }
      periodSeconds: 20
      timeoutSeconds: 2
      failureThreshold: 3
```

The startup probe protects slow initialization, such as cache warm-up, from an aggressive liveness probe. Measure cold start in a realistic environment and leave margin rather than guessing.

Shut down without dropping requests
------
When Kubernetes terminates a pod, it sends `SIGTERM` while endpoint removal propagates to load balancers in parallel. For a short window, new requests may still arrive after shutdown starts.

A safe sequence is:

1. delay briefly so routing stops sending new traffic
2. stop accepting connections and finish in-flight requests
3. stop background services and flush telemetry
4. exit before the grace period expires

```yaml
spec:
  terminationGracePeriodSeconds: 45
  containers:
    - name: orders-api
      lifecycle:
        preStop:
          sleep:
            seconds: 5
```

The native `sleep` action avoids needing a shell, which chiseled images do not have. Then give the host enough time to drain:

```csharp
builder.Services.Configure<HostOptions>(options =>
{
    options.ShutdownTimeout = TimeSpan.FromSeconds(30);
});
```

The pre-stop delay plus the host shutdown timeout must be less than `terminationGracePeriodSeconds`. Background services must observe their `CancellationToken`; a worker that ignores it will be killed mid-operation.

Set requests and limits deliberately
------
Requests drive scheduling and autoscaling. Limits cap consumption.

```yaml
resources:
  requests:
    cpu: "250m"
    memory: "256Mi"
  limits:
    memory: "512Mi"
```

Memory limits protect the node; exceeding one results in an out-of-memory kill. CPU limits cause throttling, which often appears as unexplained latency spikes. Many teams set CPU requests but no CPU limit for latency-sensitive APIs, relying on requests for fair sharing.

.NET reads the container limits. With Server GC and dynamic adaptation, heap size scales with load rather than assuming the whole machine. Validate under load: watch working set, GC pause time, allocation rate, and CPU throttling metrics before changing GC configuration.

Scale on signals that reflect demand
------
A Horizontal Pod Autoscaler can scale on CPU, memory, or custom metrics.

```yaml
apiVersion: autoscaling/v2
kind: HorizontalPodAutoscaler
metadata:
  name: orders-api
spec:
  scaleTargetRef:
    apiVersion: apps/v1
    kind: Deployment
    name: orders-api
  minReplicas: 3
  maxReplicas: 20
  metrics:
    - type: Resource
      resource:
        name: cpu
        target:
          type: Utilization
          averageUtilization: 65
  behavior:
    scaleDown:
      stabilizationWindowSeconds: 300
```

CPU works for compute-bound APIs. For queue consumers, scale on backlog or message age instead. A worker waiting on a slow downstream service may show low CPU while its queue grows.

Set `minReplicas` for availability, not just cost. Three replicas spread across zones survive a node or zone failure; one replica does not.

Spread replicas and protect them from disruption
------
```yaml
topologySpreadConstraints:
  - maxSkew: 1
    topologyKey: topology.kubernetes.io/zone
    whenUnsatisfiable: ScheduleAnyway
    labelSelector:
      matchLabels:
        app: orders-api
---
apiVersion: policy/v1
kind: PodDisruptionBudget
metadata:
  name: orders-api
spec:
  minAvailable: 2
  selector:
    matchLabels:
      app: orders-api
```

A PodDisruptionBudget limits voluntary disruptions such as node upgrades. It does not protect against crashes, so it complements replicas rather than replacing them.

Roll out conservatively
------
```yaml
strategy:
  type: RollingUpdate
  rollingUpdate:
    maxUnavailable: 0
    maxSurge: 25%
```

With `maxUnavailable: 0`, capacity never drops below the desired replica count during a rollout. Readiness gates the rollout: a version that never becomes ready stops progressing instead of replacing healthy pods.

Harden the pod
------
```yaml
securityContext:
  runAsNonRoot: true
  allowPrivilegeEscalation: false
  readOnlyRootFilesystem: true
  capabilities:
    drop: ["ALL"]
```

With a read-only root filesystem, mount an `emptyDir` for any path the application must write, such as temporary files. Also disable automatic service account token mounting unless the pod calls the Kubernetes API or uses workload identity.

Common mistakes to avoid
------
Watch for these issues:

- checking the database from a liveness probe
- using the same endpoint and thresholds for all three probes
- ignoring `SIGTERM` or exceeding the termination grace period
- setting tight CPU limits on latency-sensitive APIs without measuring throttling
- scaling queue workers on CPU instead of backlog
- running a single replica for a service that needs availability
- writing to the container filesystem with a read-only root

Kubernetes is an agreement between the application and the platform. Honest probes, graceful shutdown, measured resources, and disruption-aware scaling let the platform do its job without surprising the people on call.

------------------------------------------------------------------------

**Next Article:** Infrastructure as Code for .NET Platforms: Bicep Modules, Environments, What-If, and Policy
