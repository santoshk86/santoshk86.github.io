import type { CollectionEntry } from "astro:content";

export type Series = {
  id: string;
  title: string;
  level: string;
  description: string;
};

/** Ordered from the first series published to the latest. */
export const SERIES: Series[] = [
  {
    id: "aspnetcore-foundations",
    title: "ASP.NET Core Foundations on .NET 8",
    level: "Beginner to intermediate",
    description:
      "Web API fundamentals, tooling, C#, configuration, logging, dependency injection, data access, security, testing, caching, and resilience.",
  },
  {
    id: "advanced-dotnet-architecture",
    title: "Advanced .NET Architecture",
    level: "Advanced",
    description:
      "Architecture styles, domain modeling, messaging, the outbox pattern, observability, performance, security, gRPC, delivery, and production readiness.",
  },
  {
    id: "dotnet10-modernization",
    title: ".NET 10 Modernization",
    level: "Advanced",
    description:
      "Upgrading to .NET 10 LTS with modern APIs, EF Core 10, HybridCache, resilience pipelines, Native AOT, and Aspire.",
  },
  {
    id: "ai-engineering-dotnet",
    title: "AI Engineering on .NET",
    level: "Advanced",
    description:
      "Microsoft.Extensions.AI, agents, gateways, ingestion, RAG, structured outputs, evaluation, durable workflows, MCP, observability, and A2A.",
  },
  {
    id: "cloud-native-dotnet10",
    title: "Cloud-Native .NET 10",
    level: "Advanced",
    description:
      "Containers, Kubernetes, infrastructure as code, secretless identity, Service Bus, zero-downtime migrations, YARP, progressive delivery, cost, and multi-region recovery.",
  },
  {
    id: "ai-agents-production-dotnet",
    title: "Production AI Agents on .NET",
    level: "Advanced",
    description:
      "Multi-agent orchestration, agent memory, prompt-injection defense, least-privilege authorization, and cost and latency engineering.",
  },
  {
    id: "high-performance-dotnet",
    title: "High-Performance .NET",
    level: "Advanced",
    description:
      "Async and the thread pool, channels and backpressure, low-allocation C#, production diagnostics, performance testing, lock contention, outbound HTTP, database throughput, and overload protection.",
  },
];

export function getSeries(id: string | undefined): Series | undefined {
  return SERIES.find(series => series.id === id);
}

/** Posts in a series, oldest first, so part numbers follow reading order. */
export function getSeriesPosts(
  posts: CollectionEntry<"posts">[],
  id: string
): CollectionEntry<"posts">[] {
  return posts
    .filter(post => post.data.series === id)
    .sort(
      (a, b) => a.data.pubDatetime.valueOf() - b.data.pubDatetime.valueOf()
    );
}
