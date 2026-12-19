---
title: "AI in Casino Gaming in 2026: What the Data Shows and the Guardrails Engineers Should Build"
pubDatetime: 2026-12-22T12:00:00Z
description: "Casinos are adopting AI carefully, mostly behind the scenes. The same models that protect players can also exploit them, so the engineering guardrails matter as much as the models."
tags:
  - ai
  - gaming
  - responsible-ai
  - security
  - privacy
  - architecture
  - dotnet
---

In 2025 most writing about AI in casino gaming came from vendor blogs, and it came with large, unsourced numbers: detection rates near 100%, chatbots answering most player questions, false positives cut by 90%. Having spent many years building casino loyalty and player-tracking systems, I read those numbers with some skepticism. A year later the industry has better evidence. It shows careful, uneven adoption, weak governance, and regulators starting to write rules that land directly on the engineering teams who build these systems.

This article looks at where AI is actually used today, why the same capability can protect or harm a player, what changed in regulation during 2026, and the guardrails I would build into any gaming AI system.

Start with what the benchmark says
------
In April 2026 the UNLV International Gaming Institute's AI Research Hub and KPMG published *The State of AI in Gaming 2026*, the first benchmark of its kind. It surveyed 83 gambling companies and 113 regulators. The headline results are sobering:

- The industry's average AI maturity score is 45 out of 100.
- Governance is the weakest area, at 30 out of 100, and only 1 in 5 companies has a dedicated AI governance role.
- More than 80% of companies use generative AI, mostly for content and insights. Agentic AI adoption is much lower.
- Online operators score higher than land-based operators, 54 against 39.
- 70% of companies report some responsible AI practices, but fewer than 5% say those practices are embedded across the organization.
- 58% of regulators believe the industry cannot regulate its own use of AI, and only 13% know of operators with internal responsible AI policies.

At G2E in September 2026, panelists pointed to the study's finding that most deployments are back-of-house and security work rather than player-facing features. The projects that reach production first are the ones with a clear owner, measurable outcomes, and a human already in the loop.

Where AI is earning its place
------
**Table game surveillance.** This is the most concrete progress of the past year. At a G2E 2026 panel, surveillance leaders described systems that match camera card recognition to individual RFID chip bets, flag dealer payout errors, notice repeated departures from basic strategy, and alert staff when a roulette ball lands in one section of the wheel more often than chance predicts. One vendor put its accuracy at close to 88%. The operators were not worried about false positives, because a human checks the video and decides in seconds. That is the right design: the model narrows attention, and a person makes the call.

**Responsible gambling detection.** Behavioral models that look for chasing losses, rising deposits, long sessions, and unusual hours are widely offered to online operators. Independent testing helps separate claims from evidence. In 2020, GLI tested Mindway AI's GameScanner and confirmed that it classified at least 88.5% of the subjects that human assessors had identified as potential problem gamblers. That is a useful, narrowly defined claim, and it is the kind every vendor should be able to show.

**Operations and service.** Floor analytics, demand forecasting, predictive maintenance, and AI-assisted phone and chat support are steady wins. They rarely make headlines because they work like any other analytics workload: good data, a clear metric, and a team that acts on the output.

**Fraud and AML.** Transaction monitoring is a natural fit for anomaly detection, and it already sits inside a regulated process with case review and reporting. AI improves the triage. It does not replace the investigator.

Recognize the dual-use problem
------
The capability that makes AI valuable in gaming is also what makes it dangerous. A model that predicts when a player is about to stop can be used to offer a break or to offer a bonus that keeps them playing. The data, features, and serving infrastructure are identical. Only the objective and the policy around it differ.

Researchers Nasim Binesh and Kasra Ghaharian made this point in 2025: systems built to optimize profit could identify and target the players most susceptible to addiction. Their recommendations are practical for engineers: independent audits of AI systems, developer training on working with at-risk populations, decisions that players can understand, and clear disclosure of how player data is used.

Agent builders should note a related finding. In a 2025 study, *Can Large Language Models Develop Gambling Addiction?*, researchers found that letting models choose their own bet sizes, or asking them to set their own profit goals, increased risk-taking across several models, and goal-setting roughly doubled bankruptcy rates. Anyone building an agent that can place wagers or manage a player's funds should treat that as a reason for hard limits outside the model.

Track the regulation that arrived in 2026
------
Regulation is still behind the technology, but it moved this year.

- **EU AI Act.** Article 5 has prohibited AI that manipulates people or exploits their vulnerabilities to cause significant harm since February 2025. The Digital Omnibus, Regulation (EU) 2026/1744, moved the Annex III high-risk obligations to 2 December 2027. Annex III lists remote biometric identification and emotion recognition, which covers some casino surveillance uses.
- **Malta.** In September 2026 the Malta Gaming Authority and the Malta Digital Innovation Authority published a voluntary AI Gaming Charter. It asks licensees to govern AI by risk, explain its role to users, document fairness objectives, build in data protection, and keep humans accountable for outcomes.
- **Gibraltar.** In December 2026 the Gambling Commissioner opened a consultation, running until 19 January 2027, on draft AI rules in the Remote Technical and Operating Standards. The draft requires a named senior person accountable for AI, human review for decisions that materially affect customers, disclosure when customers deal with AI, a route to a human for funds, safety, and account issues, and monitoring for manipulative or fabricated output. It also states that "use of a third-party system does not transfer the licence holder's responsibility."
- **Industry standards.** In July 2025 the International Gaming Standards Association released *Ethical Use of Artificial Intelligence*, nine best practices written mainly to help regulators oversee AI.

I am not aware of a US gaming regulator that has adopted AI-specific rules yet. The direction from Europe is clear, though, and vendors who sell into several jurisdictions will build to the strictest one.

Build guardrails into the architecture
------
Most of these requirements are architecture decisions, not policy documents. These are the controls I would put in place from the first release.

**Separate harm signals from marketing decisions.** A responsible gambling risk score should be an input that marketing systems must respect, never a feature they can optimize against. Enforce this in one place, in code, with an audit record.

```csharp
public enum RiskBand { Low, Elevated, High }

public sealed record PlayerRiskSnapshot(
    RiskBand Band,
    DateTimeOffset ScoredAt,
    string ModelVersion,
    bool IsSelfExcluded,
    bool HasActiveCoolingOff);

public sealed record ProposedOffer(string OfferId, bool IsWageringIncentive);

public sealed record OfferDecision(bool Allowed, string Reason);

public sealed class PromotionPolicy(TimeProvider clock)
{
    private static readonly TimeSpan MaxScoreAge = TimeSpan.FromHours(24);

    public OfferDecision Evaluate(PlayerRiskSnapshot risk, ProposedOffer offer)
    {
        if (risk.IsSelfExcluded || risk.HasActiveCoolingOff)
            return new(false, "Player has an active exclusion or cooling-off period");

        // An old score is treated as unknown, and unknown means no offer.
        if (clock.GetUtcNow() - risk.ScoredAt > MaxScoreAge)
            return new(false, "Risk score is stale");

        if (risk.Band is RiskBand.High)
            return new(false, "Player is in the high-risk band");

        if (risk.Band is RiskBand.Elevated && offer.IsWageringIncentive)
            return new(false, "No wagering incentives in the elevated band");

        return new(true, "Within policy");
    }
}
```

The policy fails closed, explains every decision, and can be tested without a model. Log each decision with the model version and score that produced it, so an auditor can reconstruct why a player saw an offer.

**Keep a human on material decisions.** Account restrictions, affordability outcomes, and surveillance alerts that lead to action should go through a review queue with the evidence attached. Measure how often reviewers overturn the model. A low overturn rate with fast reviews is a sign the model is helping, not a reason to remove the reviewer.

**Treat vendor models as your responsibility.** Gibraltar's draft says it plainly, and it applies everywhere. Keep an inventory of every AI system, including third-party ones, with its owner, purpose, data sources, and last evaluation. Ask vendors for independent test results with defined claims, the way GLI tested GameScanner.

**Minimize and protect player data.** Personalization encourages collecting everything. Collect what each use case needs, keep identifiers out of analytics where possible, apply retention limits, and treat biometric data as the highest-risk category you hold.

**Bound any agent that touches money.** If an agent can place bets, move funds, or change limits, enforce limits outside the model: per-action caps, per-session budgets, allowlisted tools, and explicit player confirmation. The LLM gambling research is a good reminder that a model with a goal will push against soft limits.

**Disclose AI to players.** Tell players when they are talking to an assistant, give them a direct route to a person, and explain in plain language how their data shapes what they see.

Common mistakes to avoid
------
Watch for these issues:

- trusting vendor accuracy claims that do not say what was measured or against what
- letting marketing models use responsible gambling features as optimization signals
- removing human review because the model is usually right
- treating a third-party model as the vendor's compliance problem
- collecting biometric or behavioral data without a defined purpose and retention period
- letting an agent enforce its own spending or betting limits

AI in casino gaming is moving from big promises to measured, supervised systems. The operators who do well will be the ones who treat governance as part of the architecture: clear objectives, enforced policies, human review where it matters, and evidence for every claim.

------------------------------------------------------------------------

**Sources:**

- [UNLV: inaugural State of AI in Gaming report](https://www.unlv.edu/news/release/inaugural-state-ai-gaming-report-establishes-benchmark-ai-practice-and-policy-across)
- [KPMG: AI in Gaming 2026](https://kpmg.com/us/en/articles/2026/ai-in-gaming-2026.html)
- [CDC Gaming: G2E panel on responsible AI](https://cdcgaming.com/g2e-gaming-industry-should-take-lead-in-responsible-use-of-ai-panel-says/)
- [CDC Gaming: G2E panel on AI table game surveillance](https://cdcgaming.com/g2e-panel-sees-possibilities-challenges-in-ai-powered-table-game-surveillance/)
- [iGaming Future: GLI tests GameScanner claims](https://igamingfuture.com/gli-tests-mindways-claims-on-gamescanner-performance-to-detect-problem-gambling-igaming/)
- [University of Florida: ethical risks of AI in gambling](https://news.ufl.edu/2025/05/ai-is-transforming-gambling/)
- [arXiv: Can Large Language Models Develop Gambling Addiction?](https://arxiv.org/abs/2509.22818)
- [Digital Omnibus on AI](https://artificialintelligenceact.eu/ai-act-explorer/digital-omnibus/)
- [EU AI Act Annex III](https://ai-act-service-desk.ec.europa.eu/en/ai-act/annex-3)
- [SBC News: Malta AI Gaming Charter](https://sbcnews.co.uk/europe/2026/09/21/malta-eu-ai-gambling/)
- [iGaming Business: Gibraltar draft AI rules](https://igamingbusiness.com/legal-compliance/gibraltar-draft-rules-would-make-operators-answer-for-ai-decisions-even-from-third-party-tools/)
- [AGB: IGSA releases AI ethics guidelines](https://agbrief.com/news/usa/29/07/2025/igsa-releases-ai-ethics-guidelines-for-the-gaming-industry/)
