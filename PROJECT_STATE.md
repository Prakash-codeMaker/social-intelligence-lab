# SIL Project State and Execution Decision

**Updated:** 27 December 2026, 04:05 UTC  
**Repository:** `Prakash-codeMaker/social-intelligence-lab`  
**Working branch:** `feature/sil-evidence-impact-v1` (active stacked feature review)  
**Feature head reviewed before doc-only operational updates:** `f7da602c89eefb683cfaa6be5787ce67ff2dece7`  
**Production/main HEAD checked:** `1a42e458a5cea9995d3ae0414c69469e5484bdff`

This file is the current execution guide. Historical product assessments remain useful, but deployment and release facts in older documents must not be treated as current without rechecking them.

## 1. Product goal

Social Intelligence Lab (SIL) turns customer-authorized marketing and social measurements into comparable evidence, analyst-reviewed intelligence and a client-ready decision brief.

SIL is an evidence-quality and reporting-assurance workflow. It is not yet a general-purpose, always-on social listening suite, a market-research panel, or an autonomous marketing strategist.

The product's trust contract is central:

- Preserve the source, platform, metric, unit, entity, scope, period, collection method, sample information, usage context and quality limitations.
- Compare measurements only when their relevant definitions match.
- Represent missing evidence as missing; never silently convert it to zero, interpolate it or borrow a measure from another source.
- Separate observations, derived signals, analyst interpretation and customer-reported outcomes.
- Bind review and client report generation to the exact evidence snapshot reviewed.
- Use aggregate, authorized data; do not turn raw post text, private messages, credentials or personal data into the reporting dataset.
- Describe before/after movement as descriptive unless a suitable causal design supports more.

## 2. The first customer and workflow

**Initial buyer:** a digital marketing or social-media agency that repeatedly produces reports for consumer brands.

**Initial pilot scope:** one consumer category, one brand and no more than three competitors, using one recurring client report that is currently assembled from separate exports.

The workflow to prove is:

1. Define the client's business question and reporting window.
2. Import one customer-authorized aggregate export (or the client's already-approved aggregate source extracts).
3. Run preflight and inspect accepted, duplicate, rejected and warning rows.
4. Confirm evidence coverage, definitions, provenance context, sample fields and comparison eligibility.
5. Build one brief and inspect evidence-linked findings.
6. Have an analyst review and approve the exact snapshot, or request changes.
7. Generate the report with its Evidence Passport and version receipt.
8. Record a client-reported first-party KPI outcome and relevant confounders.
9. Compare SIL with the customer's existing workflow for total time, errors, rework and decision usefulness.

The public preflight and portable Evidence Review Pack are a handoff mechanism, not a shortcut around the authenticated workspace's own import preflight, tenant boundary, analyst review or delivery gate.

## 3. Pathways considered

| Path | Near-term value | Cost / risk | Decision |
|---|---|---|---|
| Manual-first agency pilot with customer-authorized aggregate CSV | Tests the core report, comparison, review and trust workflow with a real buyer | Lowest integration burden; needs a real authorized export and working authenticated tenant | **Chosen now** |
| Activate public aggregate collectors and scheduled monitoring | Can test freshness and narrow public trend signals | Source-policy review, correct branch secrets, schedule deployment, quality/representativeness limits, and reliable operations are still unresolved | Defer until the report workflow is proven |
| Build broad native social/platform connectors | Could expand coverage later | High API, permission, quota, legal, data-normalization and maintenance burden; does not establish willingness to pay | Do not build now |
| Improve the synthetic public demo | Helps explain navigation and calculations | Synthetic data cannot prove source quality, persistence, customer workflow or ROI | Keep as a demo only |
| Release current feature work directly to production | Makes more code publicly available | Repository recovery gaps, unaligned deployments and unverified real-user acceptance make this premature | Do not do this now |

**Selected route:** the narrow manual-first pilot. It exercises the distinctive value proposition without making platform integrations, automated collection or AI claims prerequisites.

## 4. What is already in the feature implementation

The feature package includes:

- Aggregate CSV preflight and bounded import validation.
- Workspace-scoped clients, datasets, normalized observations and source metadata.
- Exact-dimension comparison logic and evidence coverage checks.
- Deterministic insight generation with explicit sample and period requirements.
- Analyst review, stale-approval invalidation and snapshot-bound report generation.
- Evidence Passport / report version receipts.
- Customer-reported KPI outcome and growth-plan records.
- Dataset export and checksummed Evidence Review Pack handoff.
- Retention metadata, manual deletion-request lifecycle and database enforcement hardening.
- A manual monitoring evaluator and collector/scheduler code behind separate activation gates.

These are implementation capabilities, not proof that every path is live in a customer environment. Synthetic fixtures and CI tests do not count as a customer pilot.

## 5. Current verified engineering state

### Git and CI

- PR #17 (Neon JWT identity helper) merged into `feature/sil-data-engine-v1` as `75379e4ce5b8a42d829294a5693fbbdcec23f53f`.
- PR #16 (Agency Desk feature-branch endpoint routing) merged into `feature/sil-data-engine-v1` as `90079d9235bd1d99faa0c2f479e2744614fd2f12`.
- The two code merges left the branch at `90079d9235bd1d99faa0c2f479e2744614fd2f12`. Subsequent commits added this execution-state document and a README link; those follow-up commits are documentation-only and do not change runtime code.
- `src/agency.js` and `agency-preview/agency.js` were verified byte-for-byte identical and use the isolated feature-branch Neon Auth and Data API endpoints.
- Post-merge GitHub Actions runs #51810903705 and #51810898814 completed successfully, including unit/integration tests, secret-free Playwright preview regression, syntax checks and the synthetic demo.
- Protected staging browser run #51810898874 completed with a successful workflow result, but its credential-dependent Playwright steps were **skipped** because `STAGING_USER` and `STAGING_PASSWORD` were not configured. This is not an authenticated staging acceptance pass.

### Import completeness and atomic evidence update — 25 December 2026

The latest evidence-integrity work is on this feature branch and is also synchronized to the Agency Desk static-preview copies:

- Report and monitoring row retrieval now reads the dataset's bounded import registry and includes only observation rows whose `import_id` resolves to an import batch with `import_status = 'completed'`.
- Rows attached to queued, failed, unknown or missing imports are excluded from report evidence. Pending/unknown imports, orphan records or a truncated import registry make the snapshot incomplete and block analyst approval and client report delivery.
- Failed-batch rows remain available for audit and duplicate detection. If a new import collides with records attached to a failed/incomplete batch, the importer stops and tells the operator to use a clean dataset or arrange explicit reconciliation; it does not silently count those rows as valid completed imports.
- New observations and their import's `completed` transition now use `sil.complete_dataset_import(uuid, jsonb)` in one PostgreSQL transaction. The RPC is `SECURITY INVOKER`, locks and validates the queued import, checks the authenticated creator and workspace edit permission, inserts the normalized observations and updates the import state atomically.
- A second database trigger guard, defined in `packages/sil-v1-intelligence-engine/migrations/20261225_import_state_transition_guard.sql`, permits only `queued → completed` or `queued → failed`. Before a batch can become completed, the database reconciles the reviewed `new_rows` and `imported_rows` against the actual count of observations stored under that `import_id`. Completed and failed import manifests are immutable to ordinary authenticated users.
- The observation-write trigger, defined in `packages/sil-v1-intelligence-engine/migrations/20261225_import_record_write_guard.sql`, additionally requires the batch to remain `queued` and the current authenticated subject to equal `dataset_imports.created_by`. Once the batch moves to `completed` or `failed`, further observation inserts are rejected.
- The atomic RPC is executable by `authenticated` and not `anonymous`. It preserves RLS and the existing database import-retention enforcement. The browser importer no longer inserts dataset records in separate 100-row calls.
- Review snapshots use `sil/report-review-snapshot/v2` and include a SHA-256 digest of the sorted import-ID/status registry. Analyst review metadata, Evidence Passport and private report-version receipts preserve the import diagnostics. A batch status or registry change therefore invalidates the prior approval digest.
- Migration sources: `packages/sil-v1-intelligence-engine/migrations/20261225_atomic_dataset_import.sql`, `packages/sil-v1-intelligence-engine/migrations/20261225_import_state_transition_guard.sql` and `packages/sil-v1-intelligence-engine/migrations/20261225_import_record_write_guard.sql`.
- All three migrations are applied to the isolated Neon staging branches `sil-agency-desk-pilot` and `sil-data-engine-v1`. Read-only checks confirm the atomic RPC uses invoker security and is executable by `authenticated` but not `anonymous`; the import-state trigger guards the queued-to-terminal transition, reviewed row count and terminal manifest; and the observation-write trigger requires a queued batch owned by the current authenticated user. All 14 application tables retain RLS enabled and forced. Both staging databases contain zero customer/test organizations, workspaces, clients, datasets, imports, observations, saved reports and audit events.
- CI run [#51818650625](https://github.com/Prakash-codeMaker/social-intelligence-lab/actions/runs/51818650625) passed on code/test commit `1cf76a9e3ee6241dee336a3baab3caa3b8fdfbb8`: **266/266 engine tests**, **27/27 standalone runner tests**, secret-free public-preview browser regression across seven routes, syntax checks and the synthetic demo. Later commits are documentation-only.
- PR #12 was merged into `pilot/sil-agency-desk-isolated` as `564b956d9378aa7e83aba9050e85c7ba3415ccac`; PR #11 then merged the integrated pilot into `feature/sil-v1-intelligence-engine` as `dc682fd8769db989e43ebd59e5a92b7d36491e25`. PR #1 remains a draft pull request to `main`; neither integration changed Production.

These checks prove the code and database migration paths using isolated schema inspection and synthetic tests. They do not prove that a real authenticated Neon browser session can perform the full workflow. The live sign-up/verify/sign-in, tenant-scoped write/read, cross-tenant denial and real report acceptance gates remain **not passed**. Do not invite a customer or claim the pilot is live until those browser checks pass on an aligned protected deployment.

### Isolated Neon feature branch

The reviewed database is the `sil-data-engine-v1` branch in the `social-intelligence-lab-staging` Neon project. It is separate from production.

Verified facts:

- Neon Auth still requires email verification at sign-up; the configured trusted UI origin is `https://sil-agency-ui-preview.vercel.app`.
- Neon Data API is active and exposes only the `sil` schema to the application API.
- `sil.current_user_id()` uses Neon `auth.user_id()` through a narrow `SECURITY DEFINER` wrapper owned by `sil_staging_owner`, with `search_path=pg_catalog`.
- The application `authenticated` role can execute the wrapper but does not have USAGE on the managed `auth` schema.
- All 14 tables in `sil` have RLS enabled and forced.
- The feature-branch database was empty at the last read-only check (no organizations, workspaces, clients, datasets, dataset records, reports or audit events).

### Current Render UI preview inspected — 25 December 2026

A separate static Render preview provides a lower-cost way to inspect the merged UI without using a Vercel build:

- Service: `sil-product-preview-v1` (`srv-dcn6lcdckfvc73cvcphg`), public static site at `https://sil-product-preview-v1.onrender.com`, repository branch `feature/sil-data-engine-v1`, root directory `agency-preview`.
- Its latest confirmed live deployment is commit `90079d9235bd1d99faa0c2f479e2744614fd2f12`, the code merge containing both PR #16 and PR #17.
- Read-only page extraction confirmed `/agency.html` and `/growth-workspace.html` are served with the expected product titles and content. The Growth Decision page explicitly identifies itself as a browser-local prototype, not the authenticated SIL workspace.
- This is a static UI preview, not the protected Node staging service; its `/healthz` returning 404 is expected and must not be interpreted as a health failure.
- The Render page is not a Neon-trusted browser origin. The isolated Neon Auth trusted-origin list and Data API CORS list currently contain only `https://sil-agency-ui-preview.vercel.app`. Anonymous `get-session` returns null and anonymous Data API access returns 401, as expected. No sign-up or write was attempted from the Render origin.
- Do not add the public static preview to Auth/CORS merely to make the test pass. Use a protected, aligned origin or an explicitly reviewed temporary staging origin with the required authentication boundary.

The hosted browser-automation attempt could not run because the available browser-service credits were insufficient. No top-up was made. The live authenticated browser write/read journey therefore remains unverified.

### What is not yet verified

- A real browser session has signed up and established a Neon Auth session before, but the first organization write failed RLS before the JWT helper correction.
- The corrected helper is applied on the isolated feature branch. Its post-fix real-browser create/read/write flow has **not** been confirmed.
- The Vercel UI, staging API and monitoring runner checks on the latest merge are blocked by the team's daily build rate limit (Vercel reports retry after 24 hours).
- No live collector or scheduled customer monitoring run has been verified.
- No real customer report, matched time study, paid conversion or ROI has been measured.

Never turn a successful mocked browser test, a skipped protected test, a schema inspection or an empty-database check into a claim that the end-to-end customer workflow passed.

## 6. Execution sequence

### Gate 1 — aligned staging release

When the Vercel build limit permits a deployment:

1. Deploy only the exact feature-branch commit to protected Preview.
2. Confirm that the Agency Desk UI, staging API and monitoring runner point to the same intended feature version and the isolated Neon feature branch.
3. Confirm the browser origin matches the trusted Neon Auth origin.
4. Keep email verification enabled and use a dedicated non-production mailbox/test identity; do not weaken sign-up security for a convenience test.
5. Run the real-browser authenticated journey: sign up / verify / sign in, create organization and workspace, add client, create dataset, import a controlled aggregate file, read it back, create a report brief, review, generate and verify the Passport / version receipt.
6. Verify cross-tenant reads and writes are denied with a second controlled test identity, then clean up test data through the approved test-data lifecycle.
7. Make the protected staging workflow's credential-dependent checks run rather than skip, if the Render protected-pilot route is still needed.

**Pass condition:** actual browser-issued Neon JWTs create and retrieve tenant-scoped data; RLS isolation is demonstrated; the report snapshot, review event, Passport and version receipt agree. CI alone is insufficient.

### Gate 2 — one real, authorized report

1. Obtain a single customer-approved aggregate export and confirm the permitted use, reporting window, retention rule and client-sharing basis.
2. Independently reconcile row counts, duplicates, rejected rows, metric arithmetic, period coverage, comparison eligibility and all exclusions.
3. Mutate one material record or brief field and verify that the prior approval becomes stale and report generation is blocked.
4. Compare the same analyst's complete existing workflow against SIL, including source export, cleanup, import, review, report and handoff time.
5. Ask the agency buyer whether the result solves a budgeted problem and what paid continuation would require.

**Pass condition:** 100% reconciliation for deterministic arithmetic and comparison eligibility, zero invalid comparisons in the tested scope, no tenant leakage, and a buyer-confirmed reason to continue. Record actual measurements; do not invent them.

### Gate 3 — expand only after evidence

Only after the first report is correct, usable and commercially relevant should SIL prioritize:

- repeatability across additional clients and reports;
- approved source adapters with documented terms, quotas, scope and retention;
- scheduled monitoring with a durable retry/queue strategy and operational alerts;
- broader integrations selected from actual customer demand.

Do not add a connector because it is technically interesting. Add it when a real pilot demonstrates that missing source coverage blocks a valuable decision.

## 7. Explicit non-goals for the current milestone

- No direct production deployment or changes to `main`.
- No billing or checkout activation.
- No enabling social feed ingestion or scheduled collection.
- No broad scraping, raw post/comment ingestion or unapproved source access.
- No native Instagram, Facebook, TikTok, YouTube, LinkedIn, X or Reddit connector promises.
- No claim that platform signals establish representative sentiment, purchase intent, market size or revenue attribution.
- No marketing claim about measured ROI, time saved, source authenticity or compliance certification before those results are independently demonstrated.

## 8. Working rule

For the next engineering cycle, prefer **one end-to-end proof over several new features**. Reuse the current Agency Desk, Data API, RLS, import preflight, review and reporting objects. Fix only defects that block Gate 1 or Gate 2. Keep production and customer data separate from staging, and update this file whenever the verified branch, test or deployment state changes.

## Public preview origin guard and refreshed CI — 2026-12-25

The public Render static Agency Desk now enters an explicit read-only mode on every origin except the exact Neon-trusted protected UI origin. The browser regression checks that the static origin hides sign-in and OTP forms and sends no requests to Neon Auth or the Data API. The source and static-preview JavaScript files remain byte-for-byte identical.

- Current code head: `10bc3f3cf29c73ae1cd37a3e840b50424e0451fa`.
- Latest runtime/test-validated code commit: `10bc3f3cf29c73ae1cd37a3e840b50424e0451fa`. GitHub Actions run [#51819173354](https://github.com/Prakash-codeMaker/social-intelligence-lab/actions/runs/51819173354) passed: 266/266 engine tests, 27/27 standalone runner integration tests, public-preview Playwright regression, syntax checks and synthetic demo. Subsequent branch commits update documentation only.
- Render static preview deployment `dep-dcna4qm1egvs73a7oepg` is live on UI asset commit `a7b45f6be44a843c75ac4b2d4c0b00f3f07f3d36`. This remains a public static walkthrough, not the authenticated staging application.

The stable Vercel staging aliases now point to verified UI/API deployments. The UI deploy (`dpl_9c2sbq9PfuWMKvo1gPSkG8j1tTaU`, code commit `9bc6a7118d7f84f69aa22f1a660598e64b9831a8`) serves the approved Neon origin guard and the isolated `sil-data-engine-v1` Neon branch. The API alias points to `dpl_ADfioFZTgxpUvEBMgQDyQtMr74NZ` (deployment commit `4d4fb2f5bbf63c6b77292179dd37fcb81aff3714`); all relevant `research-api/` files are byte-for-byte identical to the current merged feature branch, and both read-only API routes return HTTP 200. Vercel's attempted rebuild status checks for API/monitoring remain rate-limited; the monitoring runner is a separate gate and not needed for the manual-first pilot. Real browser-issued Neon JWT acceptance, cross-tenant browser tests and a customer pilot remain not passed.


## Current integration and staging status — 2026-12-25 17:21 UTC

### Branch and PR sequence

- PR #12, **SIL Data Engine V1**, merged into `pilot/sil-agency-desk-isolated` as `564b956d9378aa7e83aba9050e85c7ba3415ccac`.
- PR #11, **Premium AI-native Agency Desk — isolated pilot preview**, merged the integrated pilot into `feature/sil-v1-intelligence-engine` as `dc682fd8769db989e43ebd59e5a92b7d36491e25`.
- The merged head passed GitHub Actions push run [#51820933142](https://github.com/Prakash-codeMaker/social-intelligence-lab/actions/runs/51820933142) and PR run [#51820923261](https://github.com/Prakash-codeMaker/social-intelligence-lab/actions/runs/51820923261): 266/266 engine tests, 27/27 runner tests, secret-free Playwright regression, syntax checks and synthetic demo.
- PR #1 remains a draft from `feature/sil-v1-intelligence-engine` to `main`. Production `main` remains `1a42e458a5cea9995d3ae0414c69469e5484bdff`; no production deployment, database change or ingestion activation was performed.

### Stable protected-preview aliases

- `https://sil-agency-ui-preview.vercel.app` is now assigned to READY UI deployment `dpl_9c2sbq9PfuWMKvo1gPSkG8j1tTaU`. The deployed `agency.js` includes the exact allowed-origin guard and uses the isolated Neon Auth/Data API host. The current merged branch's `src/agency.js` and `agency-preview/agency.js` are byte-for-byte identical to the deployed UI asset commit.
- `https://social-intelligence-lab-staging-api.vercel.app` is now assigned to READY API deployment `dpl_ADfioFZTgxpUvEBMgQDyQtMr74NZ`. The deployed API commit is older, but every relevant `research-api/` file and Vercel config is byte-for-byte identical to the current merged branch. `GET /api/feeds-status` and `GET /api/decision-brief` both return HTTP 200.
- Live read-only status currently reports three configured sources, one acknowledged source, zero enabled sources and zero observations in the 14-day window. The decision brief state is `building_baseline` with zero observations. No live collection is enabled or claimed.
- The separate monitoring runner has not passed its deployment gate. Vercel reported the daily deployment API limit for attempted API/runner redeploys. The existing API deployment remains usable and source-equivalent; the runner is not required for the manual-first customer pilot.

### Remaining acceptance gate

A real browser user must still complete Neon email verification and sign in, then verify organization/workspace creation, a controlled aggregate import, report generation, Evidence Passport consistency and two-user tenant isolation. The database branches are empty and RLS remains enabled/forced; synthetic tests and static preview checks do not substitute for that real JWT-backed workflow. Do not accept customer data or call SIL customer-ready until the browser checks pass.


## Repository-native authenticated staging acceptance implemented — 2026-12-25

To avoid dependence on the paid browser-agent wallet, the repository now contains a Playwright acceptance runner integrated into the existing SIL GitHub Actions job:

- `scripts/sil-authenticated-staging-acceptance.cjs`
- Existing workflow: `.github/workflows/sil-v1-intelligence-engine.yml`
- Setup/runbook: `docs/sil-authenticated-staging-acceptance.md`

The acceptance step reuses the Playwright and Chromium installation already performed by SIL CI. It runs only for pushes to `feature/sil-v1-intelligence-engine`, not on pull requests or `main`. The runner preserves the configured Neon Data API schema profile on its direct verification requests. It uses a dedicated Vercel Protection Bypass for Automation secret only for the protected Agency Desk UI host, and signs in as two separate pre-verified non-production Neon Auth accounts. It does not weaken Vercel SSO, Neon email verification, trusted origins, Data API CORS or RLS, and it does not require a database-owner connection string.

The controlled CI fixture is explicitly labelled `synthetic_demo_only` / `SYNTHETIC-DEMO-NOT-REAL`. The test proves that the product identifies synthetic evidence, disables analyst approval, blocks report generation and writes no Evidence Passport/version receipt for that fixture. It also verifies authenticated import persistence and that the second signed-in identity cannot read or write into the first identity's tenant. This is a safety/negative-path acceptance test, not a successful client-report test.

**Pipeline verification:** push run [#51825798439](https://github.com/Prakash-codeMaker/social-intelligence-lab/actions/runs/51825798439) and PR run [#51825805549](https://github.com/Prakash-codeMaker/social-intelligence-lab/actions/runs/51825805549) both passed. Each passed 266/266 engine tests, 27/27 runner tests, public-preview Playwright regression, syntax checks and the synthetic demo. The push run executed the required-secret check and the new acceptance-script syntax check; the real authenticated browser steps were skipped because all five required secrets were absent.

Required secrets: `VERCEL_AUTOMATION_BYPASS_SECRET`, `SIL_STAGING_TEST_USER_A_EMAIL`, `SIL_STAGING_TEST_USER_A_PASSWORD`, `SIL_STAGING_TEST_USER_B_EMAIL`, and `SIL_STAGING_TEST_USER_B_PASSWORD`. Two dedicated identities must be manually email-verified first; CI does not bypass OTP.

The successful Passport/version-receipt path remains a separate gate requiring an actual customer-authorized aggregate export and verified client-sharing authority. Do not mark the pilot customer-ready based on synthetic fixture tests, SQL claim simulations or CI results alone.


## Alternative database-level tenant isolation validation — 2026-12-25

A direct rollback-only Neon SQL probe is now in `scripts/sil-neon-rls-transaction-probe.sql`. It was run against the non-production `sil-data-engine-v1` branch using the connected Neon SQL runner and passed its actual `authenticated` PostgreSQL role policy assertions:

- Identity A's own-workspace client insert/read succeeded.
- Identity B could not read A's organization or client.
- Identity B's cross-tenant client insert was denied by RLS.
- The test transaction rolled back; final probe organization/client counts were both zero.

This is a useful alternative for database tenant-isolation assurance without Vercel bypass values, GitHub secrets, TinyFish credits or persistent test users. It uses transaction-local test JWT claim settings, not real signed Neon Auth sessions. It does not validate email verification, password login, browser sessions or app-driven organization creation. The full browser Auth workflow is still pending its five GitHub Actions secrets.


**Scope note:** the exact committed SQL probe was executed through Neon; all 12 statements succeeded and the test organization/client counts were zero after rollback. It validates client-level authenticated RLS and cross-tenant denial. An organization insert attempted with a manually injected subject was rejected, so actual organization creation remains unverified pending a browser-issued Neon Auth session.


**Current operational status:** the latest red-line release and customer-value decisions are maintained in [SIL_RED_LINE_EXECUTION_PLAN.md](./SIL_RED_LINE_EXECUTION_PLAN.md). It is the authoritative current addendum for release topology, deployment roots, staging fixture hygiene, current PR/CI state, and promotion analytics. Do not rely on earlier historical readiness statements where they conflict with that addendum.
