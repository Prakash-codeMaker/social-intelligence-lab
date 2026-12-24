# SIL Frontend Design Research and Direction

Updated: 2026-12-24

## Purpose

This is a curated design benchmark for Social Intelligence Lab (SIL), focused on the Agency Desk and its public product entry experience. It is not a ranking of the 30 most-clicked sites. There is no reliable, comparable public dataset that ranks SaaS interfaces by click-through rate across products, audiences, traffic sources, and conversion goals. Traffic, design awards, usability, and conversion are different measures.

The references below are chosen for design maturity, product relevance, recognisable interaction patterns, and useful public product documentation. We should borrow patterns, not imitate brands.

## The 30 reference products

### A. SaaS marketing and product-entry experiences

| # | Reference | Pattern worth studying | SIL application |
|---|---|---|---|
| 1 | [Stripe](https://stripe.com/) | Outcome-led product storytelling, restrained layout, strong product UI examples, precise technical copy | Lead with the customer outcome, then show the evidence workflow rather than vague "intelligence" language |
| 2 | [Linear](https://linear.app/) | Editorial typography, sharp hierarchy, real product screens, low-noise interactions | Use strong typography and a believable product preview; remove ornamental UI that does not explain the workflow |
| 3 | [Vercel](https://vercel.com/) | Developer-first explanation, product surfaces, clear ecosystem/navigation structure | Make technical trust and operational boundaries easy to discover |
| 4 | [Ramp](https://ramp.com/) | Business-value framing, clear feature hierarchy, proof close to the call to action | Explain time, risk, and operational value before describing feature lists |
| 5 | [Mercury](https://mercury.com/) | Calm financial-product presentation, precise content, uncluttered visual rhythm | Use a quiet visual system appropriate for a product handling important business evidence |
| 6 | [Notion](https://www.notion.com/) | Audience/use-case entry points, templates, clear paths into the product | Show workflows for agency owners, analysts, and client-service teams |
| 7 | [Intercom](https://www.intercom.com/) | Product demonstrations, concrete use cases, visible next steps | Make the interactive demo a first-class conversion path |
| 8 | [Webflow](https://webflow.com/) | Product-led visual explanation, learning content, interaction examples | Demonstrate the workflow instead of relying only on descriptive text |
| 9 | [Framer](https://www.framer.com/) | Immediate visual product feedback, concise feature storytelling | Show the evidence-review output and report experience early |
| 10 | [Clerk](https://clerk.com/) | Developer-oriented clarity, docs alongside product claims, explicit implementation context | Explain what is supported now and what is not, especially data rights and provenance |
| 11 | [Figma](https://www.figma.com/) | Collaborative-workflow storytelling and clear product affordances | Show how analyst review and team handoffs fit into the workflow |
| 12 | [Slack](https://slack.com/) | Role-based use cases and plain-language value propositions | Describe benefits in language an agency owner or analyst would use |
| 13 | [Airtable](https://www.airtable.com/) | Configurable interfaces for different roles, workflow-first examples | Keep each workspace view focused on the user's task and permissions |
| 14 | [HubSpot](https://www.hubspot.com/) | Education-led navigation, strong resource architecture, clear product categories | Make onboarding, guidance, and evidence definitions discoverable |
| 15 | [Shopify](https://www.shopify.com/) | Merchant outcomes, operational metrics, strong use-case segmentation | Frame the end benefit in terms of marketing decisions and business outcomes |

### B. Analytics, reporting, and observability workspaces

| # | Reference | Pattern worth studying | SIL application |
|---|---|---|---|
| 16 | [Datadog](https://www.datadoghq.com/) | Modular monitoring dashboards, grouped metrics, drill-down | Separate a high-level evidence overview from detailed issue diagnosis |
| 17 | [Mixpanel](https://mixpanel.com/) | Trends, funnels, flows, retention, and report-specific analysis | Treat each report view as an answer to a defined question; avoid chart collections without purpose |
| 18 | [Amplitude](https://amplitude.com/) | Segmentation and behavioral analysis workflows | Keep filters and comparison context visible when interpreting performance |
| 19 | [PostHog](https://posthog.com/) | Trends, funnels, retention, paths, dashboards, and experiment linkage | Measure the SIL user journey from demo to a completed evidence review, not signups alone |
| 20 | [Metabase](https://www.metabase.com/) | Filter and parameter widgets that let users explore without duplicating dashboards | Use consistent date, client, platform, metric, and source filters |
| 21 | [Tableau](https://www.tableau.com/) | Data storytelling and analytical drill-down | Use charts only when they help explain change, uncertainty, or comparison |
| 22 | [Looker Studio](https://lookerstudio.google.com/) | Familiar report composition and shareable reporting surfaces | Keep report structure readable for clients who are not analysts |
| 23 | [AgencyAnalytics](https://agencyanalytics.com/) | Agency/client model, report scheduling, templates, roll-up dashboards | Treat agency workflows and client context as first-class, but do not compete on generic report generation |
| 24 | [Whatagraph](https://whatagraph.com/) | Marketing data hub, governed sources, client-ready reports | Be explicit about source provenance, definitions, and limitations |
| 25 | [Funnel](https://funnel.io/) | Marketing data consolidation and transformations | Make normalization and metric mapping understandable to a non-technical analyst |
| 26 | [Databox](https://databox.com/) | Goal/KPI overview and concise scorecards | Prioritize a few decision-relevant status indicators over many decorative charts |
| 27 | [Plausible](https://plausible.io/) | Minimal, privacy-focused analytics with a quick read | Use concise summaries and avoid unnecessary tracking or intrusive data capture |
| 28 | [Fathom](https://usefathom.com/) | Simple analytics presentation and privacy-forward positioning | Keep the default overview calm and comprehensible, with deeper details on demand |

### C. Workflow and operational interfaces

| # | Reference | Pattern worth studying | SIL application |
|---|---|---|---|
| 29 | [Retool](https://retool.com/) | Task-specific internal tools, dense operational controls, tables and forms | Make import, correction, review, and audit actions efficient for analysts |
| 30 | [Sentry](https://sentry.io/) | From overview to issue details, clear severity and diagnostic context | Show what needs attention, why it matters, and the next action without relying on color alone |

## Evidence and what it does—and does not—prove

1. Nielsen Norman Group's visual-design guidance describes hierarchy as directing attention through scale, contrast, spacing, placement, and grouping. SIL should have one dominant action per screen and a clear distinction between primary, secondary, and supporting information.
   - https://www.nngroup.com/articles/principles-visual-design/
   - https://www.nngroup.com/articles/visual-hierarchy-ux-definition/

2. Nielsen Norman Group's dashboard guidance describes dashboards as at-a-glance surfaces for information users need to absorb and act on quickly. Detailed analysis belongs behind deliberate drill-down, not all on the first screen.
   - https://www.nngroup.com/articles/dashboards-preattentive/

3. WCAG 2.2 provides testable accessibility requirements. SIL should preserve keyboard operation, visible focus, sufficient contrast, meaningful labels, and responsive layouts.
   - https://www.w3.org/TR/WCAG22/

4. PostHog's product analytics documentation distinguishes trends, funnels, retention, paths, and stickiness. This is a useful model for measuring SIL itself: visitor-to-demo, demo completion, account creation, first evidence import, first reviewed snapshot, and repeat use.
   - https://posthog.com/docs/product-analytics/insights
   - https://posthog.com/docs/product-analytics/dashboards

5. Public conversion case studies show that redesigns can materially change measured outcomes, but results are context-specific:
   - Hubstaff's landing-page experiment reported a 59% conversion lift after a clearer hero, product imagery, a prominent signup action, and social proof near the CTA: https://www.marketingsherpa.com/article/case-study/conversion-optimization-B2B
   - RunMyProcess's redesign case study reported a 53% increase in paid-search conversion rate and 525% improvement in lead quality: https://www.wheelhousedmg.com/case-studies/runmyprocess-website-redesign/
   - PlanBeyond reported visitor-to-lead conversion moving from 2.9% to 3.6% after redesign and A/B tests: https://planbeyond.com/blog/ourcasestudies/improve-website-visitor-lead-conversion-rates/

These figures are not benchmarks SIL can assume it will achieve. They support a test-and-measure approach.

## SIL-specific design direction

### Brand and visual system

- Warm, editorial off-white canvas; deep forest/ink text; restrained sage and lime accent.
- Use a distinctive serif for large marketing headlines and a highly legible sans-serif for product UI.
- Use color to communicate semantic states, not as decoration. Status must also have text/icon labels.
- Prefer clear borders and moderate elevation over stacked shadows, glass effects, or gratuitous gradients.
- Use consistent spacing, border radii, control heights, and table density.
- Use motion only to clarify state changes; respect reduced-motion preferences.

### Information architecture

- Public entry: value proposition, interactive demo, use cases, data-rights statement, and a concise path to private workspace creation.
- Overview: current workspace context, work that needs attention, data/evidence status, and the next useful action.
- Clients: client context and ownership.
- Data Studio: authorized import, preflight checks, corrections, source metadata, and comparability.
- Reports: report status, exact snapshot, analyst readiness, and delivery state.
- Monitoring: only explain enabled capabilities and their actual current status.
- Platform: account, access, and billing status; never imply disabled capabilities are available.

### Evidence-first interface patterns

- Every metric shown in a comparison should have visible period, unit, definition, source, and scope when relevant.
- Warnings must explain why a record needs attention and what the analyst can do next.
- A review/approval state must be bound to the exact evidence snapshot.
- Empty states should explain the next action and provide a safe sample or template where appropriate.
- Tables should support scanning: sticky header, readable labels, consistent right alignment for quantities, visible row states, and mobile horizontal scrolling or a card alternative.
- Never use synthetic demonstration data without an explicit sample/fictional label.
- Do not visually imply source authenticity, legal rights, representativeness, causality, or live platform connection when SIL has not established them.

## Measurement plan: optimize for outcomes, not raw clicks

Instrument only privacy-safe product events; do not capture raw CSV cells, credentials, sensitive client information, or report contents in analytics.

### Acquisition funnel
- Unique landing visitors
- Click-through to interactive demo
- Demo starts and demo completions
- Click-through from demo to workspace creation
- Signup starts and successful signups

### Activation funnel
- First organization/workspace created
- First client created
- First authorized dataset import attempted
- First evidence preflight completed
- First review-ready snapshot created
- First report generated after analyst readiness requirements are satisfied

### Quality and retention
- Completion rate for the core evidence-review workflow
- Time from first import to completed review
- Repeated use by workspace and account cohort
- Error and abandonment rates by workflow step
- Support requests and user-reported confusion

A high click count is not success if users do not understand the product, complete the workflow, trust the result, or return. The north-star candidate should be **workspaces that complete a valid evidence-review workflow and repeat it in a later reporting cycle**, once the event definitions and data are validated.

## Immediate design backlog

1. Make the first screen demonstrate the evidence-review workflow and lead with an interactive demo.
2. Standardize hierarchy, spacing, control states, and status language across workspace views.
3. Make overview cards explain the next action, not just display counts.
4. Improve import/preflight tables and review states for analyst speed and accessibility.
5. Improve demo-to-workspace handoff and first-run onboarding.
6. Add privacy-safe funnel measurement before making conversion claims.
7. Run small usability sessions and A/B tests only after the target audience and baseline metrics are established.

## Guardrails

- Do not claim "most-clicked," "highest-converting," or "best-performing" design without comparable measurement data.
- Do not add customer logos, testimonials, usage counts, or conversion claims until verified and authorized.
- Keep production, staging, and demo data boundaries separate.
- Test mobile, keyboard, focus, color contrast, empty, loading, error, and populated states—not only the default desktop view.


## Applied homepage refresh — December 24, 2026

The public homepage now applies the evidence-first and product-led principles above:

- Replaces the decorative stock-photo / 3D hero composition with an Agency Desk preview, so visitors can see the actual workflow before creating an account.
- Uses the existing fictional Northstar demo figures and labels the entire preview as fictional sample data. It does not imply a live platform connection, real customer results or verified market outcomes.
- Makes the no-sign-up interactive demo the primary action and private workspace creation the secondary action.
- Shows source references, metric definitions, comparability review and snapshot-bound report readiness as the product's current evidence workflow.
- Corrects malformed Open Graph and Twitter image URLs and removes the now-unneeded hero-image preload.

The preview reuses the existing demo's declared values (03 clients, 04 datasets, 126 illustrative observations, 05 reports and the 1,250 → 1,410 post-view example). These remain illustrative, not proof of customer performance.

### Measurement hypothesis

The design hypothesis is that a concrete product preview and a low-friction demo entry will help qualified agency visitors understand SIL faster than an abstract visual hero. This is not a conversion claim. Validate it using privacy-safe counts for landing visits, demo starts/completions, workspace creation starts, first imports and completed evidence reviews. Do not collect CSV contents or customer report data in analytics.

### Release boundary

This change is isolated to the public homepage source and its new stylesheet on the staging branch. It does not change authentication, customer data, report generation, evidence approval, production routing or billing. Desktop/mobile visual QA remains a release gate; do not promote or describe this as deployed until the protected staging preview is built and inspected.
