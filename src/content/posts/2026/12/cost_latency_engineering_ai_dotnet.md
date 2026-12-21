---
title: "Cost and Latency Engineering for .NET AI: Model Routing, Prompt Caching, Semantic Caching, and Batching"
pubDatetime: 2026-12-19T12:00:00Z
description: "The cheapest and fastest model call is the one you avoid, and the next best is the one sent to the smallest model that meets the quality bar."
series: ai-agents-production-dotnet
tags:
  - dotnet
  - dotnet10
  - ai
  - microsoft-extensions-ai
  - performance
  - cloud
  - advanced
---

The cheapest and fastest model call is the one you avoid, and the next best is the one sent to the smallest model that meets the quality bar. AI features often launch on the most capable model with generous context and then meet production traffic. Cost grows with every token, latency grows with every sequential call, and agents multiply both. Engineering these properties deliberately keeps a successful feature affordable.

Measure cost per outcome
------
Cost per request hides the real picture. Measure cost and latency per completed user outcome: a resolved support case, a generated report, an answered question. An agent that uses three cheap calls and succeeds is better than one expensive call that fails and is retried by the user.

Record for every model call:

- capability and stage name
- model and deployment
- input, cached input, and output tokens
- time to first token and total duration
- cache hit or miss
- whether the outcome succeeded

With this data, the most expensive stage is usually obvious, and it is often not the one the team expected.

Route by capability, not by habit
------
Not every step needs the most capable model. Classification, extraction, routing, and short summaries frequently work well on smaller, faster models. Reserve large models for reasoning-heavy steps.

```csharp
public sealed class ModelRouter(
    IReadOnlyDictionary<string, IChatClient> clientsByTier,
    IOptionsMonitor<RoutingOptions> options)
{
    public IChatClient For(string capability)
    {
        var tier = options.CurrentValue.Capabilities
            .GetValueOrDefault(capability, "standard");

        return clientsByTier[tier];
    }
}
```

Keep the capability-to-tier mapping in configuration, and change it only after the evaluation suite confirms that the smaller tier meets the quality bar for that capability. Routing without evaluation is a quality regression waiting to be discovered by users.

Cascade when difficulty varies
------
When most requests are easy and a few are hard, try a small model first and escalate only when needed. Escalation must be triggered by an objective signal: failed schema validation, a low-confidence field in structured output, or a missing citation. Asking the small model whether it is confident is not a reliable signal.

```text
small model -> validate -> pass: return
                        -> fail: large model -> validate -> return or abstain
```

Track the escalation rate. If most requests escalate, the cascade adds latency and cost compared with calling the large model directly.

Shape prompts for provider prompt caching
------
Several providers cache the processed form of a repeated prompt prefix and bill cached input tokens at a lower rate, with faster time to first token. Caching usually requires the prefix to be byte-for-byte identical and above a minimum length.

Order every prompt from most stable to least stable:

```text
1. system instructions and policies      (stable for days)
2. tool definitions                      (stable per release)
3. reference documents for the session   (stable per session)
4. conversation history                  (grows per turn)
5. current user message                  (changes every call)
```

Avoid putting timestamps, request identifiers, or per-user values in the system prompt, because they break the shared prefix for everyone. Check provider-reported cached-token counts to confirm that the cache is actually being hit.

Cache complete responses where answers repeat
------
For deterministic, non-personalized requests, cache the whole response. Microsoft.Extensions.AI includes a caching chat client that stores responses in an `IDistributedCache`, keyed on the messages and options.

```csharp
builder.Services
    .AddChatClient(sp => CreateProviderClient(sp))
    .UseDistributedCache()
    .UseOpenTelemetry();
```

Exact-match caching is safe only when the prompt contains no user-specific or tenant-specific data, or when the cache key includes the tenant and the content is identical for everyone in it. Set expiry to match how often the underlying data changes.

Use semantic caching carefully
------
A semantic cache returns a stored answer when a new question is similar to an earlier one, based on embedding distance. It can save substantial cost for frequently asked questions, but it carries real risks:

- two questions can be similar in wording yet require different answers
- a cached answer may have been generated from data the new caller cannot see
- stale answers persist after source documents change

Restrict semantic caching to public or tenant-wide content, partition the cache by tenant and permission scope, use a strict similarity threshold, and invalidate entries when their source documents are reindexed. Evaluate cached answers with the same suite as fresh ones.

Reduce output tokens
------
Output tokens are usually more expensive and always slower than input tokens, because they are generated sequentially. Set a maximum output length for every capability, ask for structured output instead of prose when code consumes the result, and avoid requesting explanations that nobody reads.

```csharp
var options = new ChatOptions
{
    MaxOutputTokens = 300,
    ResponseFormat = ChatResponseFormat.Json
};
```

A shorter answer that meets the requirement improves both cost and perceived latency.

Parallelize independent work
------
Agent latency often comes from sequential calls that do not depend on each other. Run independent retrieval, classification, and tool calls concurrently, with a shared cancellation token and bounded parallelism. Stream the final answer so users see progress while the response is generated.

Batch work that can wait
------
Overnight enrichment, evaluation runs, and bulk classification do not need interactive latency. Many providers offer discounted batch endpoints that process large sets of requests asynchronously within hours. Move eligible workloads to a batch path with its own queue, idempotent writes, and reconciliation of failed items.

Protect budgets at runtime
------
Optimization lowers the average, but budgets protect against the outliers. Enforce per-tenant and per-feature limits at the gateway, cap agent loops by tokens and cost, and alert when cost per outcome rises. A prompt change that doubles average input size should be caught by a release gate, not by the monthly invoice.

Common mistakes to avoid
------
Watch for these issues:

- measuring cost per call instead of cost per successful outcome
- moving capabilities to smaller models without evaluation
- escalating on the model's self-reported confidence
- placing volatile values at the start of prompts and defeating prefix caching
- sharing semantic cache entries across tenants or permission levels
- leaving output length unbounded
- running independent steps sequentially

Cost and latency are product qualities, not afterthoughts. With per-outcome measurement, evaluated routing, deliberate caching, and firm budgets, AI features can grow in usage without growing out of control.

------------------------------------------------------------------------

**Series Complete:** These five articles take .NET AI agents further into production: bounded multi-agent orchestration, deliberate memory, prompt-injection defense, least-privilege authorization, and cost and latency engineering.

**Next Article:** Async in Depth for .NET: Thread Pool Starvation, Cancellation, ValueTask, and Bounded Concurrency
