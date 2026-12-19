---
title: "Multi-Agent Orchestration in .NET: Sequential, Concurrent, Handoff, and Supervisor Patterns"
pubDatetime: 2026-12-15T12:00:00Z
description: "Splitting work across several agents can improve focus and quality, but only when code, not the models, owns the orchestration contract."
series: ai-agents-production-dotnet
tags:
  - dotnet
  - dotnet10
  - ai
  - agents
  - agent-framework
  - workflows
  - advanced
---

Splitting work across several agents can improve focus and quality, but only when code, not the models, owns the orchestration contract. Each additional agent adds latency, cost, failure modes, and another place where context can leak or drift. Multi-agent design is therefore an architecture decision with the same discipline as splitting a monolith into services: clear responsibilities, explicit contracts, and measurable benefit.

Start with one agent and earn the second
------
A single agent with a few well-designed tools solves more problems than most teams expect. Introduce another agent only when one of these is true:

- the task needs different instructions that conflict in one prompt
- the task needs different tool sets with different permissions
- independent sub-tasks can run in parallel and save meaningful time
- a separate reviewer improves quality enough to justify extra cost
- a different model is better or cheaper for a well-bounded step

If none apply, improve the tools, retrieval, or instructions of the existing agent instead. Two agents that share the same tools and instructions usually produce one agent's answer at twice the price.

Name the pattern before writing code
------
Most production orchestrations fall into a small set of patterns:

```text
Sequential:  intake -> research -> draft -> review
Concurrent:  fan out to N specialists -> aggregate results
Handoff:     triage agent transfers ownership to one specialist
Supervisor:  coordinator plans, delegates bounded tasks, verifies output
```

Sequential pipelines suit known stages. Concurrent fan-out suits independent analysis, such as checking a contract against legal, finance, and security rules at the same time. Handoff suits routing a conversation to the right specialist. A supervisor suits open-ended work, but it is also the hardest pattern to bound and test.

Keep the orchestrator deterministic
------
Let code decide which agent runs next whenever the path is known. A model can classify the request, but the transition table should be ordinary, testable code.

```csharp
public enum CaseRoute { Billing, Shipping, Escalate }

public sealed class SupportOrchestrator(
    ITriageAgent triage,
    IReadOnlyDictionary<CaseRoute, ISpecialistAgent> specialists)
{
    public async Task<CaseResult> HandleAsync(
        CaseRequest request,
        CancellationToken cancellationToken)
    {
        var route = await triage.ClassifyAsync(request, cancellationToken);

        if (!specialists.TryGetValue(route, out var specialist))
        {
            return CaseResult.Escalated("No specialist for route.");
        }

        return await specialist.HandleAsync(request, cancellationToken);
    }
}
```

The triage agent returns a typed value, not free text, so an unexpected answer fails validation instead of silently selecting the wrong path. The structured-output techniques from earlier in this blog apply directly here.

Define contracts between agents
------
Agents should exchange typed messages, not entire chat transcripts. A transcript carries every instruction, tool result, and user detail forward, which raises cost and widens the data each downstream agent can see.

```csharp
public sealed record ResearchFindings(
    string Question,
    IReadOnlyList<Evidence> Evidence,
    IReadOnlyList<string> OpenQuestions);

public sealed record Evidence(
    string SourceId,
    string Summary,
    double Confidence);
```

A contract also makes each stage independently testable. A reviewer agent can be evaluated with fixed `ResearchFindings` inputs without running the research stage at all.

Fan out with bounds
------
Concurrent execution is attractive, but unbounded fan-out multiplies cost and provider rate-limit pressure. Limit parallelism, share one cancellation token, and decide in advance what happens when one branch fails.

```csharp
using var timeout = CancellationTokenSource
    .CreateLinkedTokenSource(cancellationToken);
timeout.CancelAfter(TimeSpan.FromSeconds(45));

var reviews = await Task.WhenAll(
    reviewers.Select(reviewer =>
        reviewer.ReviewAsync(contract, timeout.Token)));
```

Decide whether the aggregate requires every branch, a quorum, or best effort. A missing security review should usually block the result, while a missing style review might only add a warning.

Handle handoff as a transfer of ownership
------
In a handoff, the receiving agent becomes responsible for the conversation. Transfer only what it needs: the user's goal, verified facts, and the reason for the handoff. Do not transfer tools. The receiving agent gets its own tool set based on its role and the caller's permissions.

Record every handoff as an event with the source agent, target agent, reason, and correlation identifier. Without that record, a user who was bounced between three specialists cannot be helped, and the team cannot see routing loops.

Prevent loops and runaway delegation
------
Supervisor patterns can delegate indefinitely: the coordinator asks a worker, dislikes the answer, and asks again. Enforce limits outside the model:

- maximum delegation depth
- maximum total agent invocations per request
- maximum repeated visits to the same agent
- total token and cost budget for the whole orchestration
- wall-clock deadline propagated to every agent

When a limit is reached, return the best verified partial result with a clear status rather than an invented completion.

Give each agent the smallest permission set
------
A research agent that reads documents does not need the tool that sends email. Register tools per agent, and resolve each tool's authorization from the original caller's identity, not from the agent that requested it. An orchestration must never let a low-privilege agent obtain a high-privilege result by asking a more privileged peer. The next articles in this series cover that boundary in depth.

Make the orchestration durable when it matters
------
Short orchestrations can run in memory. Anything that waits for a human, calls slow external systems, or performs side effects should persist progress after each completed stage so that a crash resumes instead of repeating paid work or duplicating actions. Use idempotency keys for every side effect, exactly as with single-agent workflows.

Evaluate the system and each stage
------
End-to-end evaluation shows whether the orchestration helps users. Stage-level evaluation shows where it fails. Measure routing accuracy for triage, evidence quality for research, and defect detection for review. Compare against a single-agent baseline on the same scenario set. If the multi-agent version is not clearly better on quality, cost, or latency, keep the simpler design.

Observe the whole graph
------
Use one distributed trace per user request with a span for every agent invocation, tool call, and handoff. Tag spans with agent name, agent version, model, and stage outcome. A dashboard showing invocations per request, average delegation depth, and cost per completed case quickly reveals an orchestration that is drifting toward more work for the same result.

Common mistakes to avoid
------
Watch for these issues:

- adding agents before proving a single agent cannot do the job
- passing full transcripts between agents instead of typed contracts
- letting a model choose the next agent when the path is known
- unbounded fan-out or delegation without depth and cost limits
- sharing one broad tool set across every agent
- treating a peer agent's output as trusted input
- evaluating only the final answer and never the individual stages

Multi-agent systems succeed when they look like well-designed distributed systems: small components, explicit contracts, bounded execution, and complete traces. The models supply judgment inside each stage, while the orchestrator supplies structure.

------------------------------------------------------------------------

**Next Article:** Agent Memory in .NET: Conversation State, Long-Term Memory, Summarization, and Retention
