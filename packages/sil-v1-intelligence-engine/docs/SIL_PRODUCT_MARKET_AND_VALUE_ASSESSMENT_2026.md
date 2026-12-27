# SIL product-market fit, industry use cases and value assessment

**Assessment date:** 24 December 2026  
**Repository:** `Prakash-codeMaker/social-intelligence-lab`  
**Code reviewed:** `feature/sil-v1-intelligence-engine`, `staging/sil-agency-desk-pilot`, `design/sil-ux-system-2026`, and current `main`  
**Purpose:** distinguish implemented capabilities from demos, deployed functionality and unverified commercial value.

---

## 1. Executive assessment

Social Intelligence Lab (SIL) is best understood as an **evidence-first reporting and review workflow for authorized aggregate social/marketing measurements**. It is not yet a broad, always-on social listening platform.

Its strongest product idea is not another dashboard or automated PDF. It is a workflow that makes reported numbers easier to inspect, compare only when their definitions match, review against the exact dataset snapshot, and trace later.

### Current assessment

| Dimension | Assessment | Evidence / boundary |
|---|---|---|
| Problem importance | Real | Agency and brand teams need credible, explainable reporting. Industry survey data supports the importance of accurate reporting, but it does not prove SIL demand. |
| Functional completeness in feature code | Substantial V1 workflow | CSV preflight, evidence summaries, exact-dimension comparison, review, snapshot hash, Passport, version/audit events, manual monitoring evaluator. |
| Data coverage | Narrow | The feature branch contains two public aggregate collectors (one Mastodon instance's tag trends and Bluesky public-search samples) plus customer-uploaded aggregate CSV. |
| Live automation | Not customer-ready | Daily/weekly rule cadence is stored as intent; the Agency Desk bridge is disabled; the runner must pass its own live staging gate. |
| Public demo | Demonstration only | Fictional, client-side sample data; no real source collection, account connection, import persistence or customer workspace. |
| Production availability of V1 | Not verified / not released | Core V1 implementation is on open, unmerged PR #1. It is absent from current `main`. |
| Technical correctness | Promising, partly verified | CI and deterministic tests pass. These prove code behavior against fixtures and mocks, not customer data quality or end-to-end production behavior. |
| Customer benefit / ROI | Unknown | No real customer pilot, matched time study, error-rate baseline, paid conversion or customer-reported business outcome has been measured. |

**Decision:** pursue a narrow agency / consumer-brand pilot after preview alignment and operational gates. Do not position SIL as a replacement for Sprout, Brandwatch, Talkwalker or a mature cross-platform analytics connector. Do not claim measured time savings, retention, revenue uplift or source authenticity.

## 2. What the product actually does

### 2.1 Authenticated Agency Desk workflow in the V1 feature code

The intended end-to-end flow is:

1. Create an organization and workspace boundary.
2. Add a client / brand.
3. Create a dataset with source, scope, reporting period and metric definitions.
4. Import a customer-authorized aggregate CSV and inspect preflight.
5. Save a report brief around a real business question.
6. Inspect evidence coverage, movement and exact-dimension comparisons.
7. Record an analyst decision against the current dataset/report snapshot.
8. Generate a report with an Evidence Passport and append-only version receipt.
9. Record a client-reported first-party KPI outcome for later discussion.

This is a useful operating process for agency work where analysts combine exports from separate platforms or clients need to understand why a conclusion is supported.

### 2.2 What is implemented in source

| Capability | What the code does | Important limit |
|---|---|---|
| CSV preflight | Parses CSV; validates schema, metric keys, dates, units, row count, duplicates, sample-size format, unknown columns and potential outliers. Import limits include 5 MB, 64 columns and 2,000 rows. | It checks the supplied file; it does not independently establish that the data is authentic or complete. |
| Privacy-aware handling | Recognizes columns that look like captions, comments, post text, messages, passwords, access tokens or email; warns and ignores unknown columns rather than importing them. | Customers still need to remove sensitive content and provide a permitted aggregate export. |
| Evidence metadata | Surfaces source references, sample sizes, timestamps, rights labels, permitted-use labels and metric-dictionary matches. | A completeness score is not proof that a source, license or number is valid. |
| Competitor comparisons | Compares only the same platform, metric key, unit, data scope, collection method and period. Uses descriptive, unweighted means. | Not market share, ranking, representative population estimate or causal performance. |
| Intelligence engine | Groups exact measurement series; uses a median baseline; defaults include at least four periods, 20% movement threshold and a 30-sample floor for moderate confidence. | Confidence is rule-based, not a calibrated probability. A movement is not proof of demand, positive sentiment or revenue. |
| Analyst review | Records approve / changes-requested decisions, required notes and readiness acknowledgements. | An internal attestation is not independent verification or legal certification. |
| Snapshot / Passport | Computes a SHA-256 snapshot digest and carries the review event and dataset/report snapshot into a report Passport and version history. Changes can make approval stale. | Hash integrity detects changes; it does not authenticate the original data source, sign the file externally or establish a license. |
| Outcomes | Stores customer-reported baseline/current first-party KPI values and notes. | Before/after movement is not attribution; SIL cannot claim it caused the outcome. |
| Monitoring evaluator | Runs threshold comparisons over eligible aggregate rows, partitions by entity/platform/metric/unit/scope/method/dimensions and excludes synthetic, restricted, expired, raw-content and policy-held rows. | Alerts are candidates for analyst investigation, not predictive anomalies or assessed financial impact. |

### 2.3 Data-source coverage is deliberately limited

The feature branch's feed engine has two fixed public API collectors:

- **Mastodon trends:** queries the trending-tag endpoint on `mastodon.social`, limited to at most 20 tags, and records tag-use/account counts with the instance's supplied history. Mastodon's own documentation describes this endpoint as tags used more frequently during the preceding week, with a maximum of 20. It is one instance's view, not the whole Fediverse or the market.
- **Bluesky public search:** searches the public search endpoint using up to 10 configured queries, a bounded page budget (maximum five pages per run) and a one-day UTC search window. It records counts for indexed hits and distinct authors counted in memory; it does not retain post text or author IDs. The measure is a search-index sample, not total platform activity.

The implementation does **not** currently provide native account connectors for Instagram, Facebook, TikTok, YouTube, LinkedIn, X, Reddit or Google Analytics. The aggregate CSV workflow can accept documented metrics from customer-owned or licensed exports, but that is manual import, not a native live integration. Do not market CSV support as a platform connector.

### 2.4 What is demo-only

The public interactive demo uses fabricated sample observations. It is suitable for demonstrating navigation, preflight messaging, calculations and evidence explanations. It does not establish that a real customer can connect an account, import into a real workspace, run source collection, get live alerts or produce a verified client report.

The demo's own code and product documentation mark its data as synthetic. The application blocks synthetic data from client delivery. Do not use its sample results as a case study or evidence of market intelligence quality.

## 3. Release and production verification

Repository and deployment state checked on 24 December 2026:

- PR #1, **Add SIL V1 evidence-first intelligence engine**, is open and unmerged. It contains the majority of the V1 product implementation.
- PR #10, **Design: make SIL easier to read, navigate and trust**, is open and unmerged. It improves UI quality and adds automated browser journeys.
- Current GitHub `main` is `1a42e458a5cea9995d3ae0414c69469e5484bdff`. Its tree does not contain the V1 package's intelligence-engine module or the Agency Desk monitoring-engine module. Those live on the feature/staging work, not current `main`.
- The latest repo-linked production deployment inspected for the public site was on `main` commit `0141cbdea76182ee78645c369d835716f82dd519`, not current `main` HEAD. The deployment was READY; that status is not proof of the newest source being live.
- The Vercel preview for `sil-monitoring-staging-runner` is READY on PR #10's exact commit `6277f5f2919860e5b9b005fcfdba7c19ad4b22a1`. However, the Agency UI preview and staging API do not have a deployment on that exact commit. The latest READY versions inspected were older SHAs. This is not an aligned, end-to-end customer environment.
- PR #10 GitHub Actions run #865 passed its automated job, including responsive Playwright tests at 1440 / 768 / 390 px. The browser uses a local test server and an in-memory/mock Neon client. It does not test a real customer login or a live DB.
- PR #1 workflow runs #836 and #837 passed their CI steps, including runner integration tests, engine tests, syntax checks and the synthetic demo. Tests are against controlled fixtures; they are not evidence of real customer benefit.

**Release conclusion:** the V1 feature has meaningful source-code and automated-test evidence, but it is not a verified production release. A READY runner by itself does not activate the disabled Agency Desk bridge or prove live scheduled monitoring. The customer-pilot runbook's requirements for matching protected UI/API commits and live acceptance checks remain in force.

## 4. Which industries should use SIL?

The most sensible first market is not every industry. Start where recurring reporting, multiple client/brand datasets and the need to defend comparisons create repeated work.

| Priority | Industry / customer type | Main use case | Why SIL may help | Present fit |
|---:|---|---|---|---|
| 1 | Digital marketing and social-media agencies serving several consumer brands | Monthly/biweekly client evidence packs, quality review, comparable competitor snapshots, analyst sign-off | Repeated client reporting and multiple datasets create a repeatable workflow; an agency can reuse it across accounts. | **Best initial wedge**, if customers have a real evidence/provenance problem beyond routine dashboarding. |
| 2 | D2C, e-commerce and consumer brands (beauty, fashion, food, personal care, electronics, CPG) | Campaign/category comparisons, brand and competitor reporting, trend investigation using authorized exports | They combine platform exports and need a disciplined narrative that does not mix incomparable metrics. | **Strong adjacent buyer**, usually reached through an agency first. |
| 3 | Retail, hospitality, restaurants, education, automotive and multi-location businesses | Location / campaign / category performance reporting from authorized aggregate data | Repeated local or category reporting may benefit from consistent metric definitions and snapshots. | **Conditional**: useful only where suitable aggregate exports exist; SIL does not collect reviews or social data natively across these services. |
| 4 | Market research and consumer-insight consultancies | Reproducible evidence packs, source metadata, reviewer trail and comparison constraints | Research operations value method transparency and traceability. | **Potential specialist use**; not a replacement for panels, surveys, sampling design or qualitative research. |
| 5 | PR and corporate communications consultancies | Evidence-backed campaign reporting and source-context documentation | Review trails can help client handoffs. | **Weak until coverage expands**: no broad news/forum/review coverage, real-time mention monitoring or sentiment suite. |
| 6 | Financial services, healthcare, pharma, public sector and government | Auditable reporting and controlled analytics | There may be a need for governed evidence handling. | **Defer**: do not imply sector compliance, certifications, production security controls or suitability for sensitive data without separate review. |

India has a meaningful digital-advertising tailwind: FICCI-EY reports digital advertising revenue of ₹947 billion in 2025, up 26%; e-commerce and point-of-sale ads grew 50% to ₹220 billion. That supports the importance of measurable digital marketing, but it is **not** SIL's addressable market or proof that these advertisers will buy SIL. [FICCI-EY 2025 sector figures](https://www.ey.com/en_in/newsroom/2026/03/india-s-media-and-entertainment-sector-grew-9-percent-to-inr-2-point-78-trillion-in-2025-driven-by-digital-and-live-experiences-ficci-ey-report).

## 5. Who benefits inside each customer

### Agency (first target)

| Person / role | Role in purchase | Benefit they could receive | Proof to collect |
|---|---|---|---|
| Founder, CEO, agency owner | Economic buyer | Repeatable reporting method across accounts; potentially less review rework and stronger evidence in client conversations. | Willingness to pay, renewal intent, report margin and client feedback. |
| COO / Head of Operations | Operational sponsor | Standardized intake, approval, version history and predictable handoffs. | Time to onboard a client, rework rate, exception count. |
| Head of Strategy / Insights / Analytics | Champion / functional buyer | More defensible comparisons and explicit evidence limitations. | Reduction in incorrect or unsupported comparisons; review time. |
| Account Director / Client Services Director | Workflow owner | More consistent explanation of what the report shows and does not show. | Fewer client clarification loops and approval delays. |
| Social / Performance Analyst | Daily user | Preflight checks, duplicate handling, metric definitions and traceable report snapshots. | Total hands-on time, errors caught, corrections required. |
| Client CMO / Marketing Director / Brand Manager | External beneficiary | More transparent evidence and a clearer discussion of performance. | Comprehension, usefulness, decisions taken. |
| Client Data Owner / Marketing Ops | Data gatekeeper | A scoped aggregate-data workflow with a visible source/rights context. | Permission verification, data minimization and import reconciliation. |
| Legal / Privacy / Security / IT | Risk gatekeeper | Clearer boundaries on what is imported, retained and shared. | Review approval, security requirements, retention evidence. |

### Consumer brand / e-commerce company

- **Economic buyer:** CMO, VP Marketing, Head of Brand, Head of Growth or Head of Consumer Insights.
- **Champion:** Head of Marketing Analytics, Marketing Operations, Consumer Insights Director or Social Strategy Lead.
- **Daily user:** Marketing Analyst, Brand Analyst, Performance Marketing Analyst, Social Media Manager, E-commerce Growth Manager, Category Manager.
- **Beneficiaries:** Product/innovation, category, sales, customer experience and leadership teams.
- **Gatekeepers:** Data owner, marketing operations, privacy/legal, security/IT and procurement.

### Market-research consultancy

- **Economic buyer:** Managing Director, Research Director or Head of Insights.
- **Champion:** Research Operations Lead, Quantitative Research Lead or Data Quality Lead.
- **Daily user:** Research Analyst, Data Analyst, Research Associate.
- **Beneficiary:** Client research sponsor and strategy team.
- **Gatekeepers:** Research ethics, client data owner, privacy/legal and information security.

### PR / communications consultancy

- **Economic buyer:** PR agency owner or Corporate Communications Director.
- **Champion:** Head of Media Intelligence or Measurement & Evaluation.
- **Daily user:** PR Account Director, Media Analyst, Communications Measurement Lead.
- **Beneficiary:** CCO, Communications VP, Brand Reputation Lead.
- **Current gap:** the buyer may expect full media monitoring and crisis alerts. SIL should not imply that it has those capabilities.

## 6. How much benefit could it create?

### What is proven today

No real-customer economic benefit has been measured. There is no verified before/after time study, error-rate comparison, renewal outcome, revenue uplift or willingness-to-pay evidence.

An industry benchmark helps set the bar. AgencyAnalytics' 2026 survey of 494 agency professionals reports:
- 46% create a client report in under 30 minutes and 73% in under an hour.
- 97% say accurate reporting is important or extremely important for retention.
- Clients value clear visuals (84%), easy access to performance data (48%) and reliable/actionable metrics (42%).

This is a vendor-sponsored survey, not a neutral census. The respondents were primarily in the US (64%); 49% worked at agencies with 1–10 full-time employees. It is useful directional context, not an India-specific forecast or proof of SIL value. [Survey and methodology](https://agencyanalytics.com/agency-benchmarks-2026).

**Implication:** “SIL saves hours creating routine reports” is not a strong enough claim. Many agencies already produce routine reports quickly. SIL has to prove it saves effort or prevents mistakes in the more complex work: collecting separate exports, resolving inconsistent dimensions, checking evidence quality, documenting approval and responding to client questions.

### Illustrative time-capacity model — not observed results

Formula:

`Monthly capacity value = reports per month × minutes saved per report ÷ 60 × fully loaded analyst cost per hour`

| Scenario | Reports / month | Minutes saved / report | Hours released / month | Assumed loaded cost | Indicative capacity value |
|---|---:|---:|---:|---:|---:|
| Low | 10 | 5 | 0.83 | ₹500/hour | ~₹417/month |
| Base | 20 | 15 | 5 | ₹800/hour | ₹4,000/month |
| High | 50 | 30 | 25 | ₹1,000/hour | ₹25,000/month |

These figures are arithmetic illustrations only. The report counts, time saved and hourly costs are assumptions, not measured SIL performance. “Capacity value” is not cash saved unless the time is removed from cost or redeployed productively.

A proper net-value calculation must subtract:
- time required to export and prepare customer data;
- extra import/preflight and analyst review time;
- setup, training and workflow migration;
- subscription and support cost;
- errors or rework introduced by a new process.

### Benefit level by workflow

| Workflow | Expected value before pilot | Reason |
|---|---|---|
| One platform, a few standard metrics, existing automated dashboard | **Minimal** | Incumbent tools already automate connectors and report delivery. |
| Several manual exports, recurring duplicate/schema/metadata cleanup | **Moderate potential** | Preflight and consistent normalization may reduce checking/rework. Needs a time study. |
| Cross-brand or competitor report with mismatched metrics, periods or scopes | **Moderate–high potential** | Exact-dimension matching and explicit “not comparable” outcomes can prevent misleading comparisons. Must test on real exports. |
| Client report needs review, approval, snapshot history and defensible evidence | **Moderate–high potential** | Passport and append-only review trail may make disputes and handoffs easier. Needs user and client validation. |
| Live crisis monitoring, always-on sentiment, customer care, publishing or full market listening | **Poor current fit** | These capabilities are not currently live in SIL. |

The likely value is **quality and decision confidence**, not raw report-generation speed. Even that is still a hypothesis until a customer completes the workflow and says it changed or improved a real decision.

## 7. Competitor comparison

Public plan prices below are current public website listings checked on 24 December 2026. They use different billing units and are not an apples-to-apples cost benchmark. Feature claims are vendors' own descriptions.

| Product | Public price shown | Main strengths | What this means for SIL |
|---|---:|---|---|
| AgencyAnalytics | $20 USD per client/month, billed annually | 90+ integrations, unlimited reports/dashboards/staff, automated client reporting, white-label portal, alerts, AI insights, benchmarks/forecasting. | Direct agency-reporting competitor. SIL cannot win on dashboards, integrations or routine reporting automation today. |
| Socialinsider | Adapt $99/mo; Optimize $149/mo; Predict $239/mo | Social-account analytics and competitor benchmarking across mainstream networks, automated exports/reporting, add-on API. | More ready-to-use social analytics coverage; a manual CSV workflow is not a substitute. |
| Rival IQ | Drive $239/mo; Engage $349/mo; Engage Pro $559/mo | Competitor tracking, social benchmarking, alerts and scheduled reports; higher plans add listening and private data analysis. | Strong direct competitor on competitor comparisons and social reporting. |
| Sprout Social | Standard $199/seat/mo; Professional $299/seat/mo; Advanced $399/seat/mo (annual billing shown) | Inbox, collaboration, keyword/location monitoring, competitor/tag/paid insights, sentiment, API/helpdesk integrations and message-spike alerts. | Much broader social operations product; not a like-for-like SIL comparison. |
| Talkwalker | Custom/demo-led public pricing | Vendor claims 30+ social networks, 150M websites, 300+ review sites, multi-language listening, sentiment and real-time alerts. | Much stronger for PR, corporate communications, brand monitoring and broad listening. |
| Brandwatch Consumer Research | Enterprise / sales-led | Vendor describes broad public conversation, news and customer-data analysis, including data uploads and extensive historical research archive. | Far beyond SIL's current source coverage and operational readiness. |

Sources:
- [AgencyAnalytics pricing](https://agencyanalytics.com/pricing)
- [Socialinsider pricing](https://www.socialinsider.io/pricing)
- [Rival IQ pricing](https://www.rivaliq.com/pricing/)
- [Sprout Social pricing](https://sproutsocial.com/pricing/)
- [Talkwalker data coverage](https://www.talkwalker.com/data-coverage)
- [Brandwatch Consumer Research](https://www.brandwatch.com/products/consumer-research/features/)

### Pricing-unit caution

AgencyAnalytics prices per client; Sprout Social prices per seat; Socialinsider's limits are based on accounts/seats and Rival IQ on tracked companies/users/history. Do not compare those numbers as equivalent feature bundles. SIL has no validated commercial price or proven cost-to-serve yet.

### Competitive position

SIL's best possible differentiation is:

> **An evidence-control and review layer for customer-authorized aggregate marketing data: validate the import, preserve the source context, refuse incompatible comparisons, approve the exact snapshot and keep a traceable report receipt.**

That is a plausible wedge, not yet defensible market differentiation. AgencyAnalytics already lists approvals, version history, integrations and reporting features; Rival IQ and Socialinsider already benchmark competitors. SIL must prove that its stricter comparability and evidence lineage solve a costly customer problem those tools do not solve well.

## 8. What to test with a real customer

The first commercial workflow documented in the repository sensibly narrows the pilot to one consumer category, one brand and up to three competitors. Keep the first live test this narrow.

### Gate A — technical truth / numerical reconciliation

Use one real, customer-authorized aggregate export in a protected, isolated environment. Do not use real customer rows until the UI and API previews point at the exact reviewed commit and a live operator acceptance test is complete.

For the same file, independently recalculate outside SIL:

1. Source row count, accepted unique rows, exact duplicates and rejected rows.
2. Metric values, units, dates, reporting periods and sample-size rules.
3. Baseline medians, latest values, percentage change and threshold direction.
4. Comparison eligibility for every pair. A mismatch in platform, metric, unit, scope, method or period must produce no comparison.
5. Synthetic / invalid / expired / restricted / policy-held row exclusions.
6. Snapshot digest before and after changing a metric, source field or report brief.
7. Whether any change makes the old approval stale and blocks report generation.
8. Whether the report Passport, review event and version receipt agree on the same snapshot.

**Acceptance:** 100% reconciliation for deterministic counts, arithmetic and comparison eligibility. Any mismatch blocks customer delivery until resolved.

### Gate B — matched workflow comparison

Have the same analyst prepare comparable reports through the existing process and through SIL. Measure the whole task, not just clicks inside SIL:

- time to locate/export sources;
- spreadsheet cleanup;
- import and preflight;
- correcting errors;
- evidence and comparison review;
- report creation and approval;
- client handoff and clarification loops.

Track error counts and rework as well as minutes. Record where SIL adds time as well as where it removes time.

### Gate C — user / buyer value

Run at least five real sessions across agency owner, reporting analyst, account director, brand/marketing lead and client-side decision maker. Ask each person to use their own normal work context, but only authorized aggregate data.

Record:
- independent task completion;
- time and number of interventions;
- errors found before versus after review;
- whether the user understands why a comparison is or is not valid;
- whether the Passport makes a client question easier to answer;
- whether a specific decision changes, becomes more certain or is deferred;
- whether the budget owner would pay, what budget it replaces and why.

Do not fabricate session feedback or turn five participants into a market-size statistic.

### Gate D — ROI and commercial proof

Use actual observed inputs:

- hours saved = baseline total workflow time − SIL total workflow time;
- value of capacity = hours saved × the customer's loaded labor cost;
- avoided rework value = measured rework hours avoided × loaded cost;
- net monthly value = capacity value + avoided rework value − software and operating cost.

Measure customer outcomes separately. A change in reach, clicks, leads or sales after a recommendation is not causal proof that SIL caused it; use an appropriate comparison design and first-party evidence.

## 9. Suggested pilot scorecard

| Metric | Baseline | SIL result | Pass condition |
|---|---:|---:|---|
| Accepted / duplicate / rejected row reconciliation | Existing process | SIL preflight | Exact count reconciliation |
| Invalid comparison rate | Independently audited baseline | SIL output | Zero invalid comparisons in the tested scope |
| Missing source / sample metadata | Existing export | SIL warnings | All material gaps identified and understood |
| End-to-end analyst time | Timed baseline | Timed SIL workflow | Net reduction after export, setup and review |
| Rework / correction count | Previous reports | SIL reports | Lower without missing evidence or adding hidden work |
| Approval freshness | Existing process | Snapshot change tests | Stale approval always blocks delivery |
| Client comprehension | Short post-report interview | Same questions after SIL | Client can explain scope, limits and a supported conclusion |
| Commercial value | None | Buyer interview / offer | Named budget owner, price objection and paid pilot or clear purchase path |
| Product reliability | Existing baseline | Protected preview | No data leakage, tenant boundary failure or incorrect evidence lineage |

No pass score should be declared until a real run has been performed and evidence saved.

## 10. Product strategy recommendation

### Focus now

1. **Sell to multi-client digital agencies first**, especially agencies serving consumer, e-commerce, beauty, fashion, food and CPG brands.
2. **Position it as evidence quality / reporting assurance**, not another social analytics dashboard.
3. **Start with one high-friction report:** a recurring client report that currently combines multiple exported datasets and requires manual checks.
4. **Make “not comparable” a feature.** Preserve dimension definitions and show why a pair cannot be compared.
5. **Measure every claim.** Baseline time, reconciliation errors, rework, approval delays and customer willingness to pay.

### Do not promise yet

- live Instagram / Facebook / TikTok / YouTube / LinkedIn / X connectors;
- comprehensive market listening, sentiment or representative consumer demand;
- automatic daily/weekly monitoring or real-time alerts for customers;
- API access, email/Slack notifications, social publishing or inbox management;
- independently verified sources, legal rights, digital signatures or compliance certification;
- proven reduction in churn, uplift in revenue or marketing ROI.

### Overall verdict

SIL has a credible V1 workflow concept and meaningful implementation behind its feature branch. Its current value is most likely **minimal** for an agency that already uses connected reporting tools for simple dashboards; it could be **moderate to high** for a team that regularly handles messy exports, non-aligned metrics and evidence-sensitive client handoffs. That higher value is not established yet.

The correct next milestone is not another broad feature build. It is one fully reconciled, authorized real-customer report, followed by a matched workflow-time and error study, then a paid-pilot conversation with the budget owner.

---

## Source links and caveats

- AgencyAnalytics, [2026 Marketing Agency Benchmarks](https://agencyanalytics.com/agency-benchmarks-2026): 494 survey responses; report-time, reporting-importance and preference statistics; survey conducted by a reporting-software vendor, predominantly US respondents.
- FICCI-EY, [India media & entertainment sector report](https://www.ey.com/en_in/newsroom/2026/03/india-s-media-and-entertainment-sector-grew-9-percent-to-inr-2-point-78-trillion-in-2025-driven-by-digital-and-live-experiences-ficci-ey-report): India digital-advertising sector context; not SIL TAM.
- [AgencyAnalytics pricing](https://agencyanalytics.com/pricing), [Socialinsider pricing](https://www.socialinsider.io/pricing), [Rival IQ pricing](https://www.rivaliq.com/pricing/), [Sprout Social pricing](https://sproutsocial.com/pricing/): public vendor pricing at assessment date; not normalized across billing units.
- [Talkwalker data coverage](https://www.talkwalker.com/data-coverage), [Brandwatch Consumer Research](https://www.brandwatch.com/products/consumer-research/features/): vendor-described coverage; treat numbers as vendor claims.
- [Mastodon trends API documentation](https://docs.joinmastodon.org/methods/trends/): public trending-tag endpoint scope and limits.

All financial benefit scenarios in this document are explicitly illustrative assumptions. No real-user interviews, customer-data pilot, commercial transaction or realized ROI is represented as completed.
