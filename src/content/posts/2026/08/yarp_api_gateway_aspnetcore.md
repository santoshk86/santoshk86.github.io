---
title: "Building an API Gateway with YARP: Routing, Authentication, Rate Limiting, and Service Discovery"
pubDatetime: 2026-08-20T12:00:00Z
description: "As a system grows into several services, clients should not need to know every internal address, authentication rule, and version. An API gateway gives them one entry point."
series: cloud-native-dotnet10
tags:
  - dotnet
  - dotnet10
  - aspnetcore
  - cloud
  - yarp
  - api-gateway
  - security
  - rate-limiting
  - advanced
---

As a system grows into several services, clients should not need to know every internal address, authentication rule, and version. An API gateway gives them one entry point. YARP (Yet Another Reverse Proxy) is a reverse-proxy toolkit built on ASP.NET Core, so the gateway uses the same middleware, authentication, rate limiting, and telemetry that .NET teams already operate.

Decide what the gateway owns
------
A gateway should handle cross-cutting edge concerns:

- routing external paths to internal services
- TLS termination and request size limits
- authentication and coarse authorization
- rate limiting and quota enforcement
- header normalization and correlation IDs
- version routing during migrations

It should not contain business logic or aggregate domain workflows. When the gateway starts calling three services to build a response, it has become a backend-for-frontend, which deserves its own design and ownership.

Configure routes and clusters
------
```csharp
builder.Services.AddReverseProxy()
    .LoadFromConfig(builder.Configuration.GetSection("ReverseProxy"));

var app = builder.Build();
app.MapReverseProxy();
app.Run();
```

```json
{
  "ReverseProxy": {
    "Routes": {
      "orders": {
        "ClusterId": "orders",
        "AuthorizationPolicy": "orders.read",
        "RateLimiterPolicy": "per-client",
        "Match": { "Path": "/api/orders/{**catch-all}" },
        "Transforms": [ { "PathRemovePrefix": "/api" } ]
      }
    },
    "Clusters": {
      "orders": {
        "Destinations": {
          "primary": { "Address": "http://orders-api:8080/" }
        },
        "HttpRequest": { "ActivityTimeout": "00:00:30" }
      }
    }
  }
}
```

Routes describe what the gateway accepts. Clusters describe where traffic goes. Keeping them in configuration lets platform teams review routing changes without reading code, and YARP reloads configuration changes without restarting.

Authenticate once at the edge
------
```csharp
builder.Services.AddAuthentication(JwtBearerDefaults.AuthenticationScheme)
    .AddJwtBearer(options =>
    {
        options.Authority = builder.Configuration["Auth:Authority"];
        options.Audience = "api://gateway";
    });

builder.Services.AddAuthorizationBuilder()
    .AddPolicy("orders.read", policy => policy.RequireClaim("scope", "orders.read"));

var app = builder.Build();
app.UseAuthentication();
app.UseAuthorization();
app.MapReverseProxy();
```

The gateway rejects unauthenticated and obviously unauthorized requests before they consume backend capacity. Backend services must still authorize resources: the gateway can check that a caller may read orders, but only the orders service knows whether this caller may read order 1234.

Prefer forwarding the original token or exchanging it for a narrowly scoped downstream token. Do not replace user identity with a gateway-wide service credential that backends trust blindly.

Rate limit by client, not globally
------
```csharp
builder.Services.AddRateLimiter(options =>
{
    options.RejectionStatusCode = StatusCodes.Status429TooManyRequests;

    options.AddPolicy("per-client", context =>
    {
        var clientId = context.User.FindFirst("azp")?.Value ?? "anonymous";
        return RateLimitPartition.GetTokenBucketLimiter(clientId, _ => new TokenBucketRateLimiterOptions
        {
            TokenLimit = 100,
            TokensPerPeriod = 50,
            ReplenishmentPeriod = TimeSpan.FromSeconds(1),
            QueueLimit = 0
        });
    });
});

app.UseRateLimiter();
```

Partition by authenticated client or tenant so one noisy consumer cannot exhaust capacity for everyone. ASP.NET Core rate limiting is per instance; for strict global quotas across replicas, back the limit with a distributed store or enforce it at a managed edge service.

Shape requests with transforms
------
Transforms adjust paths, headers, and query strings between client and backend:

- remove external prefixes such as `/api`
- add `X-Forwarded-*` headers so backends know the original scheme and host
- strip client-supplied headers the backend should only trust from the gateway
- add a correlation ID when the client did not send one

Backends that rely on forwarded headers must enable forwarded-headers middleware and restrict which proxies are trusted; otherwise a client can spoof its own address.

Discover backends dynamically
------
Hard-coded addresses work for a fixed set of services. In Aspire or Kubernetes environments, combine YARP with .NET service discovery so cluster addresses use logical names.

```csharp
builder.Services.AddServiceDiscovery();

builder.Services.AddReverseProxy()
    .LoadFromConfig(builder.Configuration.GetSection("ReverseProxy"))
    .AddServiceDiscoveryDestinationResolver();
```

```json
"Destinations": { "primary": { "Address": "https+http://orders-api" } }
```

The resolver maps the logical name to endpoints supplied by configuration, DNS, or the orchestrator.

Check backend health
------
YARP supports active health checks, which probe destinations on a schedule, and passive health checks, which mark destinations unhealthy after failed proxied requests.

```json
"HealthCheck": {
  "Active": {
    "Enabled": true,
    "Interval": "00:00:10",
    "Timeout": "00:00:02",
    "Path": "/health/ready"
  }
}
```

Combine health checks with load-balancing policies such as `PowerOfTwoChoices` so traffic avoids unhealthy or overloaded destinations. Avoid retrying non-idempotent requests through the proxy.

Route versions during migrations
------
A gateway is a natural place to move traffic gradually. Two clusters can represent the old and new implementations. Route matching on headers or path versions lets selected clients move first without changing their base URL, and a small piece of proxy-pipeline middleware can send a sticky percentage of callers to the new cluster. Keep version routing temporary and remove it once the migration completes.

Observe the edge
------
YARP emits ASP.NET Core and `HttpClient` telemetry, so traces flow from client through the gateway to backends with OpenTelemetry. Track per-route request rate, error rate, latency, rejected requests by reason, and destination health. The gateway is often the first place an incident becomes visible.

Run the gateway like critical infrastructure
------
Every request depends on it. Run several replicas across zones, keep its dependencies minimal, deploy it with canaries, and give it its own SLO. Keep route configuration in source control and validate it in CI so a typo does not take down every API.

Common mistakes to avoid
------
Watch for these issues:

- putting business logic and aggregation in the gateway
- skipping resource authorization in backend services
- using one global rate limit for all clients
- trusting forwarded headers from any source
- retrying non-idempotent requests automatically
- deploying the gateway as a single replica
- leaving temporary version routes in place indefinitely

YARP lets .NET teams build an edge that speaks the same language as their services. Keep it focused on routing, identity, limits, and observability, and it simplifies the system instead of becoming a second monolith.

------------------------------------------------------------------------

**Next Article:** Progressive Delivery for .NET: Feature Flags, Canary Releases, and Automated Rollback
