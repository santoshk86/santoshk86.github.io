---
title: "Least-Privilege Authorization for AI Agents in .NET: Delegated Identity, Scoped Tool Grants, and Just-in-Time Consent"
pubDatetime: 2026-12-18T12:00:00Z
description: "An agent should hold only the permissions its current task needs, for only as long as the task runs, on behalf of an identifiable user."
series: ai-agents-production-dotnet
tags:
  - dotnet
  - dotnet10
  - aspnetcore
  - ai
  - agents
  - security
  - oauth
  - advanced
---

An agent should hold only the permissions its current task needs, for only as long as the task runs, on behalf of an identifiable user. Most early agent deployments do the opposite: the agent runs under a service account or a long-lived user token with every scope the product might ever need. That turns every prompt injection, model mistake, or orchestration bug into a problem the size of the broadest permission in the system.

Recognize the confused-deputy risk
------
An agent is a deputy. It acts with authority supplied by someone else, and it takes direction from text that may come from anyone. If a low-privilege user can phrase a request so that a high-privilege agent performs an action the user could not perform directly, authorization has failed even though every individual call was authenticated.

The rule that prevents this is simple to state: **an agent's effective permission is the intersection of what the agent is allowed to do and what the user it acts for is allowed to do, narrowed further to what the current task requires.**

Separate agent identity from user identity
------
Give each agent its own workload identity so that its actions are attributable and its maximum permissions are bounded. Then carry the user's identity alongside it for every action taken on the user's behalf.

```csharp
public sealed record ActingContext(
    string UserId,
    string TenantId,
    string AgentId,
    string AgentVersion,
    Guid TaskId,
    IReadOnlySet<string> GrantedScopes,
    DateTimeOffset ExpiresAt);
```

Downstream services should see both identities. Audit records then answer two questions: which user asked, and which agent acted.

Exchange tokens instead of forwarding them
------
Forwarding the user's original access token to every tool spreads a broad credential across many services. Exchange it for a narrower token aimed at a single downstream API. OAuth 2.0 Token Exchange (RFC 8693) defines this pattern, and Microsoft Entra ID implements a related on-behalf-of flow.

```text
user token (audience: agent API, scopes: broad)
  -> token exchange
  -> downstream token (audience: orders API, scopes: orders.read,
     actor: agent identity, lifetime: minutes)
```

The exchanged token should name one audience, carry only the scopes the tool needs, expire quickly, and, where the issuer supports it, record the agent as the actor. A leaked downstream token is then useful only for one narrow purpose for a short time.

Grant scopes per task, not per agent
------
Static agent configuration often lists every tool the agent could use. Instead, compute a grant when a task starts, based on the request and the user's entitlements.

```csharp
public sealed class TaskGrantService(IEntitlementStore entitlements)
{
    public async Task<ActingContext> CreateAsync(
        ClaimsPrincipal user,
        AgentDefinition agent,
        TaskIntent intent,
        CancellationToken cancellationToken)
    {
        var userScopes = await entitlements.GetScopesAsync(
            user, cancellationToken);

        var scopes = agent.AllowedScopes
            .Intersect(userScopes)
            .Intersect(intent.RequiredScopes)
            .ToHashSet();

        return new ActingContext(
            UserId: user.FindFirstValue("sub")!,
            TenantId: user.FindFirstValue("tenant_id")!,
            AgentId: agent.Id,
            AgentVersion: agent.Version,
            TaskId: Guid.NewGuid(),
            GrantedScopes: scopes,
            ExpiresAt: DateTimeOffset.UtcNow.AddMinutes(15));
    }
}
```

`TaskIntent` should come from deterministic classification or an explicit user action, not from the model deciding which permissions it would like. Register only tools whose required scopes are present, so the model never sees capabilities it cannot use.

Enforce at every tool, on every call
------
A grant computed at the start is necessary but not sufficient. Each tool must check the acting context itself, including resource ownership:

```csharp
public async Task<RefundResult> IssueRefundAsync(
    RefundArgs args,
    ActingContext context,
    CancellationToken cancellationToken)
{
    if (!context.GrantedScopes.Contains("refunds.write")
        || context.ExpiresAt <= DateTimeOffset.UtcNow)
    {
        return RefundResult.Forbidden();
    }

    var order = await orders.FindAsync(
        args.OrderId, context.TenantId, cancellationToken);

    if (order is null || !await policy.CanRefundAsync(
            context.UserId, order, args.Amount, cancellationToken))
    {
        return RefundResult.Forbidden();
    }

    return await refunds.IssueAsync(order, args, context, cancellationToken);
}
```

The model can supply an order identifier, but it cannot supply the tenant, the user, or the scopes. Those come from the server-side context.

Attenuate permissions on delegation
------
When one agent delegates to another, or calls a remote agent, the delegated grant must be equal to or narrower than the delegator's grant. Never let delegation widen authority.

```text
user grant:        orders.read, refunds.write (limit 100)
support agent:     orders.read, refunds.write (limit 100)
research sub-agent: orders.read
```

Pass the narrowed context explicitly. A sub-agent that needs nothing but read access should receive a token that cannot write, even if a prompt injection convinces it to try.

Ask for consent just in time
------
Some actions are rare, risky, or expensive. Rather than granting them up front, request them when needed:

1. the agent proposes an action that requires a scope outside the current grant
2. the application shows the user the exact action and its effect
3. the user approves, optionally with step-up authentication
4. the application issues a single-use grant bound to that action
5. the grant expires after use

Bind the approval to the validated arguments, not to the model's description of them. A refund approved for 40 should not authorize a refund of 400.

Plan revocation and expiry
------
Long-running tasks outlive short tokens. Refresh grants by re-evaluating entitlements, not by extending the original token indefinitely. Support revoking all grants for a user, an agent version, or a task immediately, and make tools check revocation for high-impact actions. When a user's role changes mid-task, the agent should lose the corresponding access on its next call.

Audit decisions, not only actions
------
Record every grant creation, scope intersection, denial, consent request, approval, and delegation. Include user, agent, agent version, task, scopes requested, scopes granted, and policy version. Denials are especially valuable: a pattern of an agent repeatedly requesting scopes it was not granted often reveals prompt injection or a design flaw before damage occurs.

Test authorization as a security boundary
------
Write tests for the paths attackers will try:

- a user asks the agent to act on another tenant's resource
- a sub-agent tries to use a scope its parent held but did not delegate
- an expired or revoked grant is replayed
- a tool receives a user or tenant identifier in model-supplied arguments
- an approval is reused for different arguments

These tests should not call a model. They exercise the policy and tool layers directly, which makes them fast, deterministic, and suitable for every pull request.

Common mistakes to avoid
------
Watch for these issues:

- running agents under a broad service account
- forwarding the user's original token to every tool
- letting the model choose or request its own scopes
- registering tools the current task cannot use
- allowing delegation to widen permissions
- approving actions from a natural-language summary
- auditing tool calls but not authorization decisions

Least privilege is what keeps an agent mistake from becoming an incident. When permissions follow the task, the user, and the action, the worst outcome of a confused model is a denied request in the audit log.

------------------------------------------------------------------------

**Next Article:** Cost and Latency Engineering for .NET AI: Model Routing, Prompt Caching, Semantic Caching, and Batching
