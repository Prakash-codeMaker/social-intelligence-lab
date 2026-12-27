# SIL Red-Line Execution and Customer Value Plan

**Last rechecked:** 2026-12-27 (latest CI and Metricool checks)  
**Repository:** Prakash-codeMaker/social-intelligence-lab  
**Working branch:** feature/sil-evidence-impact-v1  
**Feature PR:** [#30 — Evidence Impact and Guided Investigation](https://github.com/Prakash-codeMaker/social-intelligence-lab/pull/30)  
**Feature head at audit:** f7da602c89eefb683cfaa6be5787ce67ff2dece7  
**Production/main HEAD at audit:** 1a42e458a5cea9995d3ae0414c69469e5484bdff

This document is the current operational addendum. It supersedes older status snapshots where they conflict with the rechecks below. It is not a production-readiness declaration.

## Executive decision

SIL should become the most trustworthy way for a marketing agency to turn imperfect social/marketing exports into an explainable, reviewable, client-ready decision—not another broad social-listening dashboard.

The core customer promise should be:

> **Produce a defensible client report faster, with fewer reconciliation errors, clearer limitations and a measurable next action.**

The product should be judged by that customer outcome, not by the number of modules, graph nodes, integrations, automated collectors or AI features shipped.

**Current release decision: NO-GO for production release and NO-GO for autonomous public promotion.** Continue on the feature branch, clear the red lines in order, prove one complete real-customer workflow, then distribute accurate product demonstrations using the connected social channels.

## 1. Red lines — release blockers

| ID | Severity | Red line | Current evidence | Required exit condition |
|---|---|---|---|---|
| RL-01 | P0 | Git/release topology is not consolidated | PR #30 is open/draft and targets PR #28's feature branch. The stack includes #30 → #28 → #27 → #26 → #23 → #22 → #21 → #20 → #19 → #18 → feature base, with PR #1 as the large feature-to-main integration. A prior compare measured the feature history as substantially ahead of and behind main. | Produce a reviewed commit graph, merge-base and diff/range-diff report; identify the canonical integration point; create a clean release candidate from current main; replay or merge only after file-level ownership and tests are reconciled. Never merge the entire stack blindly. |
| RL-02 | P0 | Deployment roots and routing are ambiguous | Four Vercel configuration locations are present: root vercel.json, src/vercel.json, research-api/vercel.json, and research-api/src/vercel.json. Root config sets outputDirectory to agency-preview/. The nested source config contains API rewrites and a cron. The two research API configs use different function path conventions (src/api/... versus api/...). | Inventory each Vercel project's actual Root Directory, framework, build command, output directory, Git branch/commit, rewrite target, environment scope and cron registration. Select one canonical config per deployed project. Add smoke checks against the exact deployed aliases. |
| RL-03 | P0 | Production recovery is incomplete | recovery/RECOVERY_STATUS.md still identifies deployment-only production billing source files, opaque/binary assets and the old deployed ingestion handler as not fully recovered. The new ingestion handler is reconstructed and has not been deployed to replace the old production handler. | Recover complete production source or retain the existing deployment unchanged. Diff every recovered file against its deployed artifact. Do not change routing, billing or ingestion until parity and rollback are demonstrated. |
| RL-04 | P0 | Database bootstrap is not proven from zero | The repository has incremental SQL migrations, but a clean, empty-database bootstrap has not been demonstrated as a reproducible release procedure. | Build a versioned baseline/ordered migration path, provision a fresh isolated database, apply every migration from zero, run schema/grant/RLS/trigger checks, then run the authenticated acceptance suite. |
| RL-05 | P0 | Staging fixture hygiene is unresolved | A read-only recheck of the non-production sil-data-engine-v1 branch on 2026-12-26 found legacy synthetic acceptance residue and pending dataset-deletion requests. The rows were marked synthetic; no customer data was identified. Older readiness prose claiming the branch was empty is therefore stale. | Re-run an inventory, reconcile every fixture to its authenticated deletion request, execute only the documented staging-owner/operator deletion procedure, and verify rows, imports, observations and audit evidence after cleanup. Never bypass the deletion guard or directly cascade-delete fixtures. |
| RL-06 | P0 | Full positive customer journey is not proven | Latest PR run [#52053950751](https://github.com/Prakash-codeMaker/social-intelligence-lab/actions/runs/52053950751) passed the unit/synthetic/browser suite, but the real Neon Auth/Data API job was skipped because the workflow intentionally skips it on pull requests. Earlier real Neon API acceptance passed for authenticated tenant isolation and a synthetic import, but that did not prove a customer-authorized dataset can progress through analyst approval, Passport, client report delivery and outcome capture. | Run a controlled real browser journey on the protected staging origin, then independently reconcile one customer-authorized aggregate export from import through approved report, Passport/version receipt, delivery and outcome. |
| RL-07 | P1 | Retention is not complete physical erasure | Retention metadata, deletion requests and database guards exist; automatic purge and backup/object-storage erasure verification are not established. | Implement an operator-reviewed deletion worker with idempotent tombstones, dependency ordering, backup/object-store inventory, retry/error states and a signed deletion verification record. Do not describe expired filtering as physical deletion. |
| RL-08 | P1 | Dependency builds are not locked | CI currently runs npm install in the engine, monitoring runner and Research API projects. The paths reviewed did not show committed lockfiles for the deployed src/ and research-api/src/ package roots. | Add committed package lockfiles for each independently installed package root; switch CI to npm ci; pin Node and browser tooling; add dependency review/audit and reproducible build artifacts. |
| RL-09 | P1 | Security and operations proof is incomplete | RLS and tenant-isolation tests are substantial, but production-ready rate limits, upload fuzzing, backup/restore drills, incident response, observability, role matrix and a formal control mapping are not evidenced end-to-end. | Map release controls to OWASP ASVS and NIST SSDF; test abuse/rate limits, CSRF/XSS/upload edge cases, least-privilege roles, backup restoration, alerting and incident playbooks. |

### Important CI interpretation

The latest current-head run had a successful unit/synthetic job; all test steps in that job completed successfully, including public-preview browser regression, guided-finding mocked browser acceptance, JavaScript syntax, JWT verifier, deletion safeguards and owner-recovery preflight. The separate real Neon acceptance job was **skipped** on the pull request by workflow design. Do not report this as live Neon acceptance or end-to-end customer approval.

Earlier real Neon API acceptance is useful evidence for email-verified identities, signed JWTs, tenant isolation, atomic synthetic import and report-brief persistence. It remains separate from the positive customer-delivery path.



| RL-10 | P0 | Feature-branch preview is not current | Vercel's Agency UI, staging API and monitoring runner latest observed deployments still point to commit `19a832327406b21b4ffc06a703e680407539fbe1`, while the Customer Value Ledger is on feature head `2b0d52d0be693103ae28e0f1bca9d236025e398f`. A preview-only deployment request for the exact feature head was rejected with HTTP 402 `api-deployments-free-per-day` (Vercel reported more than 100 deployment API calls in the 24-hour window). The mapped local CLI fallback is unavailable in the runtime (`vercel` binary not installed; repository not checked out locally). | After Vercel's daily quota resets or an authorized CLI workspace is available, deploy the exact tested feature SHA to the existing protected Agency UI preview using inherited project settings; confirm READY state, source SHA, SSO protection, API origin and browser smoke tests. Do not change the project root, domains, env vars or production target as a workaround. |

## 2. Deployment directory map — required before any deployment

Treat the repository as multiple deployable products until Vercel configuration proves otherwise:

| Repository path | Observed purpose/configuration | Required verification |
|---|---|---|
| / | Root vercel.json directs output to agency-preview/. No root package manifest was present in the root listing. | Is the Vercel project intentionally a static preview? Confirm its project Root Directory, branch and domain. |
| src/ | Recovered production front-end files, src/package.json, and src/vercel.json with headers, API rewrites and a daily ingest cron. | Confirm whether this is the actual production UI project root. Confirm all rewrite hosts, function execution and cron ownership. |
| research-api/ | Separate Research API source tree and a Vercel config whose functions refer to src/api/.... | Confirm project root is research-api/ if this config is intended to be active. |
| research-api/src/ | Contains another package.json and another Vercel config whose functions refer to api/.... | Resolve whether this directory is the actual API project root; retire duplicate config only after deployment evidence confirms it is unused. |
| agency-preview/ | Static Agency Desk preview copies that are currently byte-identical to selected src/ modules. | Keep parity automated; do not hand-edit mirrored files independently. |
| monitoring-runner/ | Separate runner package and API bridge. | Keep disabled until a controlled pilot establishes a need and its job ownership, schedule, credentials and failure handling are tested. |

Create a deployment manifest containing, for every Vercel project: project name/ID, root directory, config file, build/install command, output directory, deployment branch, production/preview domains, rewrites, serverless function paths, scheduled jobs, environment-variable names and scopes (never values), data branch, and rollback deployment.

**Deployment acceptance:** an isolated preview from the intended branch must serve the correct static assets, authenticate only on the protected origin, call only the intended staging API, pass health checks and expose no production credentials. A config file existing in the repository does not prove that Vercel is using it.

## 3. Product focus — increase real customer value

### The one use case to perfect

One agency, one client brand, up to three competitors, one reporting window, one recurring report, and one customer-authorized aggregate export.

Keep the workflow linear:

1. **Import** — customer-authorized export and source context.
2. **Validate** — duplicates, missing values, invalid rows, dates and provenance.
3. **Compare** — metric definitions and dimensions must match; blocked comparisons must explain why.
4. **Investigate** — each finding shows exact evidence, coverage, sample limits, source lineage and what cannot be concluded.
5. **Approve / publish** — reviewer approves the exact snapshot; client gets a readable brief and verifiable Passport/version receipt.
6. **Measure** — capture what the client actually did and which first-party KPI moved, with confounders and limitations.

### Customer Value Ledger — implemented on the active feature branch

**Latest cross-layer verification:** customer-journey integration assertions were added to verify the in-product form, validator wiring, tenant-scoped `report.outcome.recorded` metadata and source/preview parity. The corrected run [#52057676169](https://github.com/Prakash-codeMaker/social-intelligence-lab/actions/runs/52057676169) completed successfully. The refreshed readiness/documentation update also passed CI in [#52057819185](https://github.com/Prakash-codeMaker/social-intelligence-lab/actions/runs/52057819185). The real Neon acceptance job was skipped on PR events. This closes the new CI/test-code red line only; it does not prove live Neon acceptance, preview freshness or pilot value.



A privacy-minimised optional ledger has now been added to the report outcome workflow on `feature/sil-evidence-impact-v1`, reusing the existing append-only `report.outcome.recorded` audit event rather than adding a second persistence system or database table. It includes pure validation, bounded fields, five new test cases, an Agency Desk form, outcome-history rendering and byte-identical mirroring into `agency-preview/`. The pilot measurement protocol now describes its boundaries.

The implementation records:

- Baseline report-preparation time in the customer's existing process.
- SIL-assisted preparation time, analyst review time and number of revision cycles.
- Count of duplicate/rejected rows, blocked non-comparable metrics and reconciliation corrections.
- Whether the client understood the report and which finding drove a decision.
- Which action/experiment was taken, the first-party KPI and measurement window, and known confounders.
- Client feedback: useful / partly useful / not useful, with optional written comments and a request-changes path.
- Whether the buyer wants to repeat the workflow and the actual commercial next step.


**Verification:** the unit-test step and the subsequent browser/syntax/synthetic/JWT/deletion/recovery checks passed in CI run [#52057096350](https://github.com/Prakash-codeMaker/social-intelligence-lab/actions/runs/52057096350) on the code-bearing commit `ec044ba6c3b483886c0dce616dd1d61f7aafc3b0`. That run's separate real Neon Auth/Data API acceptance job was skipped by pull-request policy. A later docs-only protocol update is queued in run [#52057177731](https://github.com/Prakash-codeMaker/social-intelligence-lab/actions/runs/52057177731). This is feature-branch implementation evidence, not a verified customer pilot.

**Remaining customer-value work:** the ledger records direct client feedback when a team member has actually obtained it; it does not yet automatically email/invite a client or collect feedback through an externally accessible client portal. Do not treat analyst entry as direct customer feedback. Add a neutral feedback-request flow only after approved client-contact channels, consent, identity/access scope and data handling are designed and tested. The complete private pilot scorecard remains required.

Do not invent numerical success thresholds before measuring the baseline. The pilot succeeds only when the agency can compare before/after workflow time and errors, confirm at least one useful client decision, and state whether it will repeat or pay for the workflow.

### Report quality improvements

Every client-facing finding should answer: **What changed? Compared with what? How much evidence supports it? What is missing? What cannot be concluded? What should the client test next? Which first-party KPI will determine whether the action helped?**

Keep AI limited to a controlled drafting layer over validated outputs. It may explain a finding, summarise limitations or help draft a test plan; it must not invent metrics, override comparability blocks, fill missing values or claim causality. Deterministic calculations, lineage and analyst approval remain authoritative.

## 4. Legitimate promotion, analytics and customer feedback

### Connected distribution account found

Metricool currently exposes one brand, prak_ashcoder, in the Asia/Calcutta timezone, with these connected accounts:

- Instagram: prak_ashcoder
- YouTube: channel ID UCFMveEAewgpmu111mWaiQgA

Read-only 30-day analytics for 2026-11-27 through 2026-12-27 returned:

- Brand Summary content: zero post rows in the returned period.
- YouTube: 2 subscribers and 50 summed daily video views across 17 days with non-null view values.
- Instagram: reach/engagement fields were mostly zero while views and several content fields were missing/null. Treat this as insufficient analytics instrumentation, not proof of a zero audience.
- No Google Business Profile, LinkedIn, X or other public-review destination appeared in this Metricool brand response.

The current analytics baseline is too small/incomplete to claim meaningful reach or product traction. First validate each connected account's insights in the native platform, then compare again through Metricool.

### Current publishing window — checked 2026-12-27 (Asia/Calcutta)

Metricool's planner returned **no scheduled posts** for 2026-12-27 through 2027-01-03. Its best-time model returned these candidate slots in the next 48 hours:

- Instagram: Monday, 2026-12-28 at 10:00 IST.
- YouTube: Monday, 2026-12-28 at 16:00 IST.

Treat these as Metricool's suggested slots, not guaranteed reach. The account is currently too small for confident performance inference. Instagram requires an image or carousel for a feed post; YouTube requires a video and an audience setting/title. No usable campaign image/video was yet created, and no post has been scheduled. Any first post still needs final text, asset, destination and schedule shown to the user, followed by explicit approval.

### Promotion engine

Use Metricool for an honest, repeatable publishing and measurement loop:

1. Publish useful, original product education: evidence quality, why social metrics become incomparable, a short SIL walkthrough, how a report finding is verified, and what a client can decide with it.
2. Every item should lead to one measurable next step: open the product walkthrough, request a pilot, or book a report review. Use campaign-specific UTM links and a first-party conversion event.
3. Reuse the core story carefully across Instagram and YouTube, but make the creative native to each format. Instagram needs an image/video for feed/reel formats; YouTube publishing needs a video asset, title and audience setting. A text-only plan is not a publishable video.
4. Review reach/views, watch time where available, profile/link actions, qualified site visits, pilot requests and real conversions weekly. Distinguish views from unique reach and from qualified demand.
5. Turn real pilot feedback into case studies only with permission; label synthetic demo data clearly and never present it as customer evidence.

The initial connected account has no demonstrated content archive in the current 30-day Metricool summary. Build a small, consistent publishing baseline before spending on ads or buying distribution.

### Review and feedback integrity

Automate **requests for honest feedback**, not positive reviews or artificial activity. After a real user completes a meaningful workflow, send one neutral request with optional structured feedback. Ask all eligible users consistently; do not gate negative feedback, pay for ratings, script testimonials, use multiple accounts, buy views or generate comments.

Google Maps policy requires reviews to reflect genuine experiences and prohibits paid/incentivised reviews and selective solicitation of positive reviews. Instagram prohibits fake or misleading reviews and artificial engagement. YouTube prohibits automatically inflated views, likes or comments. See the official policies linked below.

A first-party SIL feedback form should record the report/version, role, optional rating, usefulness, action taken, issue category and optional comments, with consent and a clear privacy notice. Public testimonials or case studies require the customer's explicit permission and must preserve the original meaning.

### Publishing approval boundary

The connected Metricool capability can prepare/schedule social posts and read performance, but it does not justify blind or repeated public publishing. Every initial post must have verified product claims, the correct media and link, platform-specific copy and an explicit final approval before scheduling. After a reliable, approved content calendar exists, automate recurring measurement and draft preparation; do not automate fake engagement or testimonials.

## 5. Execution sequence

### Gate A — Stabilise and reconcile (P0)

- Freeze new feature stacking until commit ancestry, PR bases and main integration strategy are documented.
- Reconcile the four Vercel config locations and actual project Root Directory settings.
- Recover production-only files and create a deployment-to-source parity inventory.
- Reconcile staging synthetic residue via the guarded operator lifecycle.
- Create and test clean database bootstrap migrations.
- Add per-package lockfiles and deterministic CI installs.

### Gate B — Prove the whole journey (P0)

- Verify the protected preview points to the intended staging API and database branch.
- Complete a real two-identity browser sign-up/sign-in and workspace/data workflow.
- Import one customer-authorized aggregate export.
- Independently reconcile row counts, metric definitions, derived results and evidence lineage.
- Complete analyst review, Passport/version receipt, report delivery and cross-tenant denial.
- Verify cleanup and audit records.

### Gate C — Prove customer value (P1)

- Run one agency pilot with a measured baseline.
- Measure preparation time, reconciliation corrections, revision cycles and decision usefulness.
- Capture client feedback and first-party KPI outcomes with confounders.
- Obtain a repeat-use decision and a real willingness-to-pay signal.

### Gate D — Earn distribution (P1/P2)

- Validate Metricool insights against native Instagram and YouTube analytics.
- Produce original walkthrough assets and schedule a controlled first campaign.
- Instrument UTM visits and pilot conversion.
- Add neutral feedback collection after real product use.
- Scale cadence or paid promotion only when content and landing-page conversion evidence supports it.

## 6. Hard stop conditions

Do not merge the feature stack into main, change production routing, enable ingestion/billing, delete staging records outside the operator guard, collect raw/private social content, accept customer exports into a public repository, claim causal ROI, or publish customer testimonials without documented permission.

A passing CI run is necessary but not sufficient. A clean staging database is necessary but not sufficient. A polished demo is necessary but not sufficient. **The release gate is a reproducible deployment plus a complete, reconciled, customer-valued workflow.**

## 7. External policy references

- [Google Maps — Prohibited and restricted content](https://support.google.com/contributionpolicy/answer/7400114)
- [Instagram — Community Guidelines](https://help.instagram.com/477434105621119/)
- [YouTube — Fake engagement policy](https://support.google.com/youtube/answer/3399767)
- [OWASP Application Security Verification Standard](https://owasp.org/www-project-application-security-verification-standard/)
- [NIST Secure Software Development Framework](https://csrc.nist.gov/Projects/ssdf)




## 8. Verified public social footprint — 2026-12-27

The connected Instagram handle was matched to its public profile, and the YouTube channel was matched by the exact channel ID. These are current snapshots, not guarantees of persistent platform data.

| Channel | Verified public result | Interpretation |
|---|---|---|
| [Instagram @prak_ashcoder](https://www.instagram.com/prak_ashcoder/) | Public profile title identifies Prakash Chand Jain; profile snapshot displayed 0 followers, 6 following and 2 posts. One first-party post we could identify was dated 2026-11-21 and displayed 0 likes / 1 comment. The comment body was not visible while signed out. | Very early account footprint. No meaningful audience baseline or accessible review/comment corpus yet. |
| [YouTube channel](https://www.youtube.com/channel/UCFMveEAewgpmu111mWaiQgA) | Exact channel ID resolves to “Prakash Chand Jain”. Metricool reported 2 subscribers and 50 daily video views summed across 17 days with non-null view values in the 30-day window. Public channel-page extraction did not expose the video list or comment corpus. | Small early footprint. Use Metricool as the current view/subscriber source, and verify native Studio metrics before calculating unique reach, watch time or conversions. |

The Instagram search also returned posts by other creators that merely mentioned or tagged the connected handle. They were excluded from this account's content and engagement counts. The profile showed two posts but only one first-party post's public engagement summary could be corroborated from the accessible sample; coverage is therefore incomplete.

Metricool currently provides post publishing and analytics for the connected Instagram and YouTube networks. Its available workflow does **not** retrieve comments or messages in this chat, and no Google Business Profile or public review destination was present in the connected-brand inventory. A public-page sample is not complete comment access. Do not promise automatic review scraping or a comment reply bot where the permissioned capability does not exist.

**Growth implication:** do not pay for promotion or chase generic views yet. Publish a small series of credible SIL walkthroughs and problem explainers with a pilot-request CTA, then track qualified visits, actual agency conversations and report-pilot completion. Views are a distribution diagnostic, not a customer-value outcome.

## 9. Live Vercel topology verification — 2026-12-27 04:29 UTC

### Preview freshness and quota — 2026-12-27

The Customer Value Ledger source and test changes are committed to the feature branch and the code-bearing CI run passed. GitHub Actions run [#52057096350](https://github.com/Prakash-codeMaker/social-intelligence-lab/actions/runs/52057096350) completed with its unit-test, standalone runner, public-preview browser, guided-investigation browser, syntax, synthetic demo, JWT verifier, deletion-safeguard and recovery-preflight steps all successful. The real Neon Auth/Data API job was skipped by PR policy. The refreshed readiness/documentation commit also passed CI in run [#52057819185](https://github.com/Prakash-codeMaker/social-intelligence-lab/actions/runs/52057819185). The real Neon acceptance job was skipped for the pull-request event.

Read-only Vercel deployment listings still show the latest Agency UI preview at commit `19a832327406b21b4ffc06a703e680407539fbe1`, not the new feature head. Attempting a preview-only deployment for the exact current feature commit was refused by Vercel with HTTP 402 `api-deployments-free-per-day`. The error stated the daily deployment API allowance had been exceeded and requested a 24-hour retry window. The runtime has no Vercel CLI executable for the suggested fallback and no local source checkout. No manual build/deployment workaround was taken, no project settings were changed, no API/runner deployment was created, and production aliases were untouched.

**Result:** feature code is tested on the branch, but not yet running in the protected Agency UI preview. Treat this as a separate P0 release blocker until the exact commit is deployed and smoke-tested.


A read-only Vercel connector inspection now confirms four distinct projects linked to this repository. No Vercel project settings, domains, protection policies, environment variables, deployments or production aliases were changed.

| Project | Domain / purpose | Latest inspected deployment | Protection / measurement |
|---|---|---|---|
| `social-intelligence-lab` | Public production site: `social-intelligence-lab.vercel.app` | READY, target `production`, branch `main`, deployment commit `0141cbdea76182ee78645c369d835716f82dd519` | SSO/password protection off (public site); Vercel Web Analytics not enabled |
| `sil-agency-ui-preview` | Protected Agency Desk staging UI: `sil-agency-ui-preview.vercel.app` | READY, feature branch `feature/sil-evidence-impact-v1`, deployment commit `19a832327406b21b4ffc06a703e680407539fbe1` | SSO protection enabled; Web Analytics not enabled |
| `social-intelligence-lab-staging-api` | Staging API: `social-intelligence-lab-staging-api.vercel.app` | READY, feature branch `feature/sil-evidence-impact-v1`, deployment commit `19a832327406b21b4ffc06a703e680407539fbe1` | SSO protection enabled; Web Analytics not enabled |
| `sil-monitoring-staging-runner` | Isolated staging monitoring runner | READY, feature branch `feature/sil-evidence-impact-v1`, deployment commit `19a832327406b21b4ffc06a703e680407539fbe1` | Project SSO protection is off; scheduled handler uses Vercel's private schedule handler, while the separate bridge source checks signed Neon JWT, workspace membership/role, staging mode, request size and allowed origins. Keep it staging-only and retain application-level authorization tests. Web Analytics not enabled |

### Production code-tree parity

The Vercel production deployment is built from commit `0141cbdea76182ee78645c369d835716f82dd519`; current GitHub `main` is `1a42e458a5cea9995d3ae0414c69469e5484bdff`. GitHub compare reports `main` ahead by four commits, no commits behind, and no changed files. Direct commit metadata shows both commits resolve to the same tree hash (`cb410f6ae37ea522ce44ff19700452eb8d8188c4`). Therefore this check found **no source-tree drift** between the current production deployment and current `main`, despite the older deployment commit ID. Do not force a production redeploy merely to refresh the SHA; that would add risk without a demonstrated code change.

### Remaining configuration and runtime gaps

- The Vercel read endpoint used here returned project names, domains, deployments, Node version and protection state, but did not expose the active `rootDirectory`, `buildCommand`, `installCommand` or `outputDirectory`. Therefore those project settings remain **unverified**. Do not infer them solely from repository config files or deployment aliases. Confirm the Vercel dashboard/project settings and record an export/screenshot or machine-readable readback before changing anything.
- Current Vercel project Node versions are heterogeneous: the production/API/runner projects report Node 26.x and the Agency UI project reports Node 22.x, whereas GitHub Actions tests on Node 20. The source package declares `engines.node >=20`. Add CI matrix coverage for the actual deployed runtime versions or deliberately standardize all projects on a version supported and tested by the repo. Do not assume passing Node 20 CI covers Node 26 production execution.
- Vercel Web Analytics is disabled on all four inspected projects. Product-site views and conversions are therefore not being measured through Vercel Web Analytics at these projects. Add campaign UTM capture and a first-party pilot-request conversion event; enable an analytics collector only after reviewing the privacy notice, consent requirements and data minimisation.
- The staging runner's Vercel project SSO protection is off. The schedule handler is implemented with Vercel's private schedule wrapper, and the separate bridge code requires a signed authenticated Neon JWT and verifies workspace membership and role. Keep route-level negative tests and do not expose runner database credentials or broaden the runner's database role.
- The latest staging UI/API/runner deployment inspected was commit `19a832327406b21b4ffc06a703e680407539fbe1`; subsequent feature-branch commits in this run were documentation/status updates. Their Vercel redeployment was not yet confirmed at this verification point.

**Deployment decision remains NO-GO for production feature rollout.** The live Vercel project separation and production tree parity are useful positive findings, but root-directory settings, runtime alignment, fresh-database bootstrap, fixture cleanup and positive customer acceptance still block release.
