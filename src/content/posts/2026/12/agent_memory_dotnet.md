---
title: "Agent Memory in .NET: Conversation State, Long-Term Memory, Summarization, and Retention"
pubDatetime: 2026-12-16T12:00:00Z
description: "Models are stateless. Everything an agent appears to remember is data that the application chose to store, retrieve, and send again."
series: ai-agents-production-dotnet
tags:
  - dotnet
  - dotnet10
  - ai
  - agents
  - microsoft-extensions-ai
  - privacy
  - advanced
---

Models are stateless. Everything an agent appears to remember is data that the application chose to store, retrieve, and send again. That makes memory an ordinary data-management problem with unusual consequences: whatever is remembered can shape future answers, cost tokens on every call, and expose personal information to the next request that retrieves it.

Separate the kinds of memory
------
Treat memory as several stores with different lifetimes and rules:

- **Working state:** the current task's plan, tool results, and intermediate values. It lives for one execution.
- **Conversation history:** the messages in one session. It lives until the session ends or is summarized.
- **Long-term memory:** durable facts and preferences about a user or tenant. It lives until it is changed, expires, or is deleted.
- **Organizational knowledge:** documents and records retrieved through RAG. It belongs to its source systems, not to the agent.

Mixing these into one growing transcript is the most common design error. It makes cost unpredictable and makes deletion nearly impossible.

Own the conversation store
------
Persist conversation history in the application, keyed by an identifier that is bound to an authenticated user and tenant. Never accept a conversation identifier from the client without checking ownership.

```csharp
public sealed record ConversationTurn(
    Guid ConversationId,
    int Sequence,
    string Role,
    string Content,
    DateTimeOffset CreatedAt);

public interface IConversationStore
{
    Task<IReadOnlyList<ConversationTurn>> GetRecentAsync(
        Guid conversationId,
        string ownerId,
        int maxTurns,
        CancellationToken cancellationToken);

    Task AppendAsync(
        ConversationTurn turn,
        string ownerId,
        CancellationToken cancellationToken);
}
```

Keeping history in your own store also keeps provider choice open. Provider-hosted threads are convenient, but they place retention and deletion inside another system's rules.

Build the context window on purpose
------
Do not send the entire history by default. Assemble each request from a budget:

```text
system instructions        fixed
long-term memory facts     up to 500 tokens
conversation summary       up to 800 tokens
recent turns               up to 3,000 tokens
retrieved evidence         up to 4,000 tokens
current user message       as received
```

Count tokens with the tokenizer that matches the target model, and trim the oldest turns first. A predictable budget keeps latency and cost stable as conversations grow.

Summarize without losing commitments
------
When history exceeds its budget, replace older turns with a summary. A generic "summarize this conversation" prompt tends to drop the details that matter most. Ask for a structured summary instead:

```csharp
public sealed record ConversationSummary(
    string UserGoal,
    IReadOnlyList<string> Decisions,
    IReadOnlyList<string> OpenQuestions,
    IReadOnlyList<string> CommitmentsMade);

var response = await chatClient.GetResponseAsync<ConversationSummary>(
    BuildSummaryPrompt(olderTurns),
    cancellationToken: cancellationToken);
```

Store the summary with the range of turns it replaced and the model version that produced it. Keep the original turns according to the retention policy, so a poor summary can be regenerated rather than becoming permanent.

Decide what deserves long-term memory
------
Long-term memory should contain a small number of durable, useful facts, not a log of everything a user has said. A good candidate is stated by the user, stays true for weeks, and would change a future answer.

```csharp
public sealed record MemoryFact(
    Guid Id,
    string OwnerId,
    string Category,
    string Statement,
    string Source,
    DateTimeOffset CreatedAt,
    DateTimeOffset? ExpiresAt);
```

Record the source of each fact. "User said they prefer metric units" is evidence. "The model concluded the user is a beginner" is an inference that should not quietly shape every future answer. Prefer facts the user stated, and require confirmation before storing inferences.

Control writes to memory
------
Letting the model write memory freely creates a persistence channel for mistakes and for attacks. A malicious document can instruct the model to "remember" a false preference, and that instruction then survives into every later session.

Route memory writes through a validated tool with rules:

- allow only defined categories
- reject content copied from retrieved documents or tool output
- cap the number and size of facts per user
- block sensitive categories such as health or financial details unless policy permits them
- show users what was remembered and let them correct it

Retrieve memory by relevance, not volume
------
As long-term memory grows, retrieve only facts relevant to the current request. Embedding similarity works well here, combined with filters on owner, category, and expiry. Apply the owner filter inside the query, not after retrieval, so one user's memory can never appear in another user's context.

Treat retrieved memory as context, not instructions. A stored fact should be presented to the model as data about the user, clearly separated from system instructions.

Implement retention and deletion
------
Memory is personal data in most jurisdictions. Define retention for each store, and make deletion complete:

- delete conversation turns, summaries, and facts together
- remove embeddings and vector index entries, not only source rows
- purge caches that may hold assembled prompts
- exclude deleted content from telemetry and evaluation datasets

Test deletion like any other feature. A "forget me" request that leaves embeddings behind is a compliance defect.

Keep memory isolated in multi-agent systems
------
When several agents cooperate, each should receive only the memory relevant to its role. A billing specialist does not need the user's travel preferences. Pass memory explicitly through orchestration contracts rather than giving every agent read access to the full store.

Observe memory behavior
------
Track context size by component, summary frequency, memory facts written and retrieved per request, and the share of requests that hit the history budget. A rising trend in context tokens with flat answer quality usually means the assembly rules need tightening. Never log raw memory content by default; log identifiers and counts.

Common mistakes to avoid
------
Watch for these issues:

- sending the entire transcript on every request
- storing model inferences as if they were user statements
- letting the model write memory without validation
- filtering memory by owner after retrieval instead of inside the query
- deleting source rows but leaving embeddings and caches behind
- relying on provider-hosted threads without a retention plan
- giving every agent in an orchestration the same memory

Good agent memory feels like attentive service rather than surveillance. It comes from deliberate choices about what to keep, how long to keep it, who can see it, and how users can change it.

------------------------------------------------------------------------

**Next Article:** Defending .NET AI Apps Against Prompt Injection: Trust Boundaries, Tool Isolation, and Output Handling
