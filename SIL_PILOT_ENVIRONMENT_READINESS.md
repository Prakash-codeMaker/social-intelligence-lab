# SIL pilot environment readiness

Last reviewed: 2026-12-27 04:29 UTC  
Status: **latest feature PR unit/synthetic checks pass; real Neon job skipped on PR; release is NO-GO pending red-line reconciliation**

This is the current release-gate record for Social Intelligence Lab (SIL). For product strategy and the execution decision, see [PROJECT_STATE.md](./PROJECT_STATE.md). Older readiness statements in historical sections are superseded by this current record.

## Branch and merge state

- Production `main`: `1a42e458a5cea9995d3ae0414c69469e5484bdff` (unchanged).
- PR #12 merged the Data Engine V1 changes into `pilot/sil-agency-desk-isolated` as `564b956d9378aa7e83aba9050e85c7ba3415ccac`.
- PR #11 merged the integrated pilot into `feature/sil-v1-intelligence-engine` as `dc682fd8769db989e43ebd59e5a92b7d36491e25`.
- PR #1 remains a draft to `main`; do not merge or deploy it to Production as part of the pilot work.

The selected customer-validation path remains a single invitation-only agency pilot using one brand, at most three competitors, one reporting window and a customer-authorized aggregate export. Native platform collectors, broad monitoring, billing and public self-serve access remain outside this first pilot.

## Neon isolation and database verification

Neon project: `social-intelligence-lab-staging` (`curly-cherry-67942393`).

Two isolated non-default branches were checked directly:

| Branch | Branch ID | Purpose |
|---|---|---|
| `sil-agency-desk-pilot` | `br-wandering-voice-bievjy4l` | Authenticated Agency Desk pilot |
| `sil-data-engine-v1` | `br-still-waterfall-biv3fw02` | Feed/data-engine staging |

Verified on both branches:

- All 14 `sil` application tables have row-level security enabled and forced.
- `sil.current_user_id()` calls Neon `auth.user_id()` through a narrow `SECURITY DEFINER` wrapper owned by `sil_staging_owner`, with `search_path=pg_catalog`.
- Authenticated can execute the wrapper; it has no direct USAGE on the managed `auth` schema.
- `sil.complete_dataset_import(uuid, jsonb)` is `SECURITY INVOKER`, executable by `authenticated`, not `anonymous`.
- The import state-transition and queued-owner-only observation-write triggers are installed.
- Organizations, workspaces, clients, datasets, imports, dataset records, saved reports and audit events all returned zero rows. No customer data is present.

Neon Auth requires email verification. The trusted origin and Data API CORS origin remain restricted to `https://sil-agency-ui-preview.vercel.app`. Do not add the public Render static preview as an authentication origin.

These checks establish catalog, grants, triggers and row-count state. They do not prove a real browser-issued JWT can complete a tenant workflow.

## Stable Vercel staging aliases — verified

Vercel SSO protection remains enabled on the preview deployments. The stable aliases were explicitly reassigned to the intended READY deployments, replacing stale alias targets.

### Agency Desk UI

- Stable URL: https://sil-agency-ui-preview.vercel.app
- Deployment: `dpl_9c2sbq9PfuWMKvo1gPSkG8j1tTaU`
- Deployment URL: `sil-agency-ui-preview-qmnvuqi7c-im-prakashs-projects.vercel.app`
- Git branch/commit: `feature/sil-data-engine-v1` / `9bc6a7118d7f84f69aa22f1a660598e64b9831a8`
- Verified the deployed `agency.js` contains `AUTHORIZED_AGENCY_ORIGIN = "https://sil-agency-ui-preview.vercel.app"` and uses Neon endpoint host `ep-old-waterfall-bilhkvhk`, the isolated `sil-data-engine-v1` branch.
- The deployed JS source matches the current merged feature branch's `src/agency.js` and `agency-preview/agency.js` exactly.

### Research/staging API

- Stable URL: https://social-intelligence-lab-staging-api.vercel.app
- Deployment: `dpl_ADfioFZTgxpUvEBMgQDyQtMr74NZ`
- Deployment URL: `social-intelligence-lab-staging-id834l605-im-prakashs-projects.vercel.app`
- Git branch/commit: `feature/sil-data-engine-v1` / `4d4fb2f5bbf63c6b77292179dd37fcb81aff3714`
- Although the API deployment commit differs from the UI deployment commit, comparison of the current merged branch against that API commit found **no changed files under `research-api/`**. The deployed API handlers and Vercel routing configuration are byte-for-byte identical to the current merged branch.
- Live checks: `GET /api/feeds-status` = HTTP 200; `GET /api/decision-brief` = HTTP 200.

The live API currently reports 3 configured sources, 1 acknowledged source, 0 enabled sources, and 0 observations in the last 14 days. The decision brief returns `building_baseline` and zero observations. Bluesky and Mastodon remain disabled/held; the mock fixture is disabled and its short-retention observation is no longer in the live window. No native live collection is enabled.

The monitoring runner is a separate release gate and is not required for the manual-first pilot. Vercel deployment attempts for the API/runner reported the daily deployment API rate limit; do not evade it by switching projects, teams or billing. The currently assigned API deployment is operational and the relevant API source tree is unchanged.

## Public static preview

- Render service: `sil-product-preview-v1` (`srv-dcn6lcdckfvc73cvcphg`).
- URL: https://sil-product-preview-v1.onrender.com
- Static-only, root directory `agency-preview`, no database credentials or private API secrets.
- The public Agency Desk preview is read-only off the exact Neon-trusted origin. Its account and OTP forms are removed at runtime outside the protected UI host; the public preview does not instantiate Neon or contact the Data API.
- CI's headless browser regression verifies that guard, source/preview parity and the browser-local growth prototype.

This Render site is for product walkthrough only. Do not upload customer data or use it as an authenticated workspace.

## CI verification

Merged feature-branch head: `dc682fd8769db989e43ebd59e5a92b7d36491e25`.

GitHub Actions runs [#51820933142](https://github.com/Prakash-codeMaker/social-intelligence-lab/actions/runs/51820933142) (push) and [#51820923261](https://github.com/Prakash-codeMaker/social-intelligence-lab/actions/runs/51820923261) (pull request) completed successfully:

- 266/266 intelligence-engine tests passed.
- 27/27 standalone monitoring-runner integration tests passed.
- Secret-free public-preview Playwright regression passed.
- Application/API JavaScript syntax checks passed.
- Synthetic demo passed.

Vercel status contexts for the attempted API and monitoring-runner rebuilds remain rate-limited. The UI deployment check succeeded. This does not invalidate the passing GitHub code tests or the already-verified stable API deployment; it does mean the separate runner has not been deployed from the latest merged commit.

## Remaining acceptance gates

1. Use the stable protected Agency Desk origin and a dedicated non-production mailbox. Keep email verification enabled; do not put passwords or OTPs into chat, code or CI logs.
2. Complete a real browser sign-up, email verification and sign-in.
3. Create an organization/workspace, add a client and dataset, import a controlled aggregate CSV and read it back.
4. Create a report brief, complete analyst review, generate a report and verify the Evidence Passport and version receipt bind to the same evidence snapshot.
5. Use a second controlled test identity to verify cross-tenant reads/writes are denied; clean up test data through the approved lifecycle.
6. Only after Gate 1 passes, use one customer-approved aggregate report to independently reconcile counts and calculations, measure the existing and SIL-assisted workflow, and record the buyer's actual willingness to continue.

**Pass condition:** browser-issued Neon JWTs create/read tenant-scoped data, cross-tenant access is denied, the report/review/Passport/receipt agree, and one buyer confirms a concrete decision benefit. CI, empty-database checks and API GET responses alone are insufficient.

## Explicit safety boundaries

- Do not deploy to Production or modify `main`.
- Do not relax SSO, Neon Auth trusted origins, Data API CORS, email verification or RLS to make testing easier.
- Do not upload raw posts, comments, private messages, handles, credentials or unnecessary personal data.
- Do not enable the Mastodon or Bluesky source, scheduled feed collection or monitoring bridge during the first manual-first pilot.
- Do not claim source authenticity, causal impact, ROI, compliance certification or complete erasure without independent evidence.
- Automatic purge and backup/object-storage erasure are not implemented; deletion remains operator-reviewed.


## Auth and Data API configuration audit — 2026-12-25 17:28 UTC

Read-only inspection of the deployed UI's target Neon branch `sil-data-engine-v1` confirmed:

- Neon Auth is enabled; email/password sign-up is enabled and sign-up verification is required.
- Email verification uses OTP; automatic sign-in after successful verification is configured.
- A shared email provider is configured. Actual delivery has not been tested because no test-recipient address was supplied.
- The sole trusted origin is `https://sil-agency-ui-preview.vercel.app`; localhost is not trusted.
- Neon Data API is active for database `social_intelligence`. It exposes only schema `sil`, with `anonymous` as the anonymous role, a 500-row maximum, OpenAPI disabled and CORS restricted to the protected Agency Desk origin.
- Exact-schema catalog inspection confirms **14/14** application tables have RLS enabled and forced, with 44 policies across 13 tables. The `sil.api_keys` table currently has no RLS policies and no SELECT/INSERT/UPDATE/DELETE grants for either `authenticated` or `anonymous`; API-key issuance therefore remains unavailable, consistent with the first-pilot scope.
- The `authenticated` role has schema USAGE; `anonymous` does not.
- Application data remains empty: zero organizations, workspaces, clients, datasets, imports, records, reports or audit events.

This is configuration/catalog evidence, not authenticated acceptance. No browser-issued user JWT has yet created a tenant, imported data or generated a report. The real sign-up, OTP delivery/verification, session, tenant write/read, cross-tenant denial and report/Passport workflow remain **pending**.


## Direct SQL RLS simulation — 2026-12-25 17:42 UTC

To avoid the metered third-party browser runner, a direct SQL policy-execution check was performed against the isolated Neon branch `sil-data-engine-v1` (`br-still-waterfall-biv3fw02`) using the PostgreSQL `authenticated` role:

- The test connection set a synthetic `request.jwt.claims` subject and then executed `SET LOCAL ROLE authenticated`; `sil.current_user_id()` resolved the expected test subject through the existing identity wrapper.
- Synthetic identity A successfully created and read one organization, workspace and client in the empty staging branch.
- Synthetic identity B, with no membership in A's tenant, saw **zero** organizations, workspaces and clients from A.
- A cross-tenant client INSERT by B was rejected by RLS with `insufficient_privilege`; the test asserted that the denial occurred.
- The exact synthetic organization fixture was removed using the isolated staging database operator. Follow-up checks confirmed zero remaining organizations, workspaces, clients and unauthorized rows; the full application-table row-count check also returned zero for all inspected tenant/data/report/audit tables.
- Catalog check after the test: **14/14** application tables still had RLS enabled and forced. No customer data was involved.

**Interpretation and limitations:** this proves that the deployed PostgreSQL policies execute correctly for two distinct synthetic subjects when evaluated under the non-owner `authenticated` role. It is **not** a real Neon Auth sign-up, OTP, browser session or cryptographically verified JWT test. The SQL simulation supplies PostgREST-compatible claims directly; Neon documents that this fallback is not signature-verified and must not be exposed as an untrusted application path. The Neon Data API's configured JWT/JWKS validation and real browser-issued session are not validated by this exercise. See [Neon's pg_session_jwt documentation](https://neon.com/docs/extensions/pg_session_jwt).

This is supplemental database authorization evidence only. Gate 1 remains **pending** until a real verified Neon Auth identity completes the application workflow, including tenant creation, dataset import, report review, Evidence Passport/version receipt and two-user isolation through the deployed application.


## Repository-native authenticated CI acceptance — 2026-12-25

A replacement for the metered third-party browser runner is implemented on the feature branch:

- Browser runner: `scripts/sil-authenticated-staging-acceptance.cjs` (current runner includes explicit Neon Data API schema profile headers).
- Integrated CI workflow: `.github/workflows/sil-v1-intelligence-engine.yml`, push and pull-request path filters include the runner so future edits are tested.
- Setup/runbook: `docs/sil-authenticated-staging-acceptance.md`.

The acceptance is embedded in the existing SIL CI job, reuses its Playwright/Chromium installation, and is gated to push events on `feature/sil-v1-intelligence-engine`. It is skipped on pull requests and does not modify `main`. The Vercel automation bypass value is sent only to the protected Agency Desk UI origin; Vercel SSO protection remains enabled. Neon email verification, trusted origins, Data API CORS and RLS remain unchanged.

**Latest pipeline check:** push run [#51825798439](https://github.com/Prakash-codeMaker/social-intelligence-lab/actions/runs/51825798439) and PR run [#51825805549](https://github.com/Prakash-codeMaker/social-intelligence-lab/actions/runs/51825805549) both completed successfully. Each passed **266/266** engine tests, **27/27** standalone monitoring-runner integration tests, Chromium installation, the secret-free public-preview Playwright regression, JavaScript syntax checks, the synthetic demo and the unconditional syntax check for the authenticated acceptance runner. The push run also executed the credential gate; all five required Actions secrets were absent, so the real browser acceptance steps were skipped.

Required secret names:

- `VERCEL_AUTOMATION_BYPASS_SECRET`
- `SIL_STAGING_TEST_USER_A_EMAIL`
- `SIL_STAGING_TEST_USER_A_PASSWORD`
- `SIL_STAGING_TEST_USER_B_EMAIL`
- `SIL_STAGING_TEST_USER_B_PASSWORD`

Two separate, dedicated, email-verified non-production Neon Auth accounts are required. Identity A must begin without an organization/workspace; Identity B is used only to test cross-tenant denial. Never add secrets to source files, chat, issues or logs.

**Important product-integrity boundary:** the browser runner imports one row explicitly marked `synthetic_demo_only` and `SYNTHETIC-DEMO-NOT-REAL`. It verifies authenticated persistence, blocks synthetic evidence approval and client report generation, and expects no Evidence Passport/version receipt for this fixture. This is a negative-path delivery-safety test; successful Passport generation is intentionally not claimed for synthetic data.

No real Neon Auth session or two-user browser test has passed yet. After all five secrets are stored, the next push to the feature branch that matches the SIL CI path filters will perform the real browser test. A positive client-report/Passport/version-receipt acceptance still requires a customer-authorized aggregate export and documented client-sharing authority; no such customer export is currently present.


## Direct Neon RLS transaction probe — 2026-12-25

The user requested an alternative to the credential-gated browser-agent route. A direct, rollback-only SQL probe was run against the non-production `sil-data-engine-v1` branch through the connected Neon SQL runner and saved as `scripts/sil-neon-rls-transaction-probe.sql`.

**Passed:** Identity A, under PostgreSQL role `authenticated` with a controlled test subject, inserted and read a client in its own workspace. Identity B could not read A's client or organization. Identity B's cross-tenant client insert was rejected by row-level security. The transaction rolled back and post-rollback verification found zero probe organizations and zero probe clients.

This is direct database RLS evidence; it is not an actual Neon Auth login. Test subjects were supplied through transaction-local `request.jwt.claims`, so the probe does not validate JWT signatures, password or OTP verification, browser-issued sessions, or the application's organization-creation screen. The separate five-secret Playwright route remains available for those gates. Do not mark authenticated browser acceptance or customer readiness complete.


**Scope note:** the exact committed SQL probe file was executed successfully through Neon on 2026-12-25; all 12 statements completed and final persisted probe counts were zero. The probe seeded the organization/workspace fixture as the staging owner, then evaluated client-level insert/read and tenant-isolation policies under the authenticated role. A separate organization-insert attempt using the manually injected subject was rejected; because that subject was not a signed Neon Auth session, the application’s real organization-creation path remains unverified rather than marked failed or passed.


## Local interactive authenticated acceptance runner — 2026-12-25

A credential-free local route has been added on branch `feature/sil-local-auth-acceptance`:

- `scripts/sil-local-authenticated-acceptance.cjs` reuses the established synthetic Agency Desk workflow, but runs Chromium in headed mode so the operator enters Vercel SSO, Neon credentials and email OTP directly in the browser.
- The runner sends no Vercel bypass header and reads no password or OTP from environment variables. It is hard-bound to the approved non-production Agency Desk origin.
- `scripts/neon-jwt-verifier.cjs` verifies the captured bearer JWT signature against the configured Neon Auth JWKS, requires a matching key ID and signing use, checks issuer origin and time claims, and returns only non-secret identity metadata.
- `scripts/neon-jwt-verifier.test.cjs` contains offline cryptographic tests for valid RS256 and ES256 tokens, tampering, expiry, wrong issuer and unknown key ID.
- The runner then exercises Identity A's organization/workspace, client, dataset, synthetic CSV import and report review; it confirms synthetic-only evidence cannot be approved or delivered and no Passport/version receipt is written. Identity B must be unable to read A's organization/client/dataset or insert a cross-tenant client.
- The workflow no longer depends on the five stored GitHub Actions secrets for the authenticated browser run. CI runs the offline JWT verifier tests and syntax-checks the local runner. The actual headed browser journey remains an operator-run local acceptance step.

**Current status (2026-12-26):** the no-browser real Neon Auth/Data API acceptance has now passed in GitHub Actions; see the verified execution record below. The protected Agency Desk's interactive headed SSO/browser journey remains a separate optional UI check and is not claimed as completed. The staging branch was used; production/main were not modified.


## Automated real Neon Auth/Data API acceptance — 2026-12-25

A no-browser alternative has been added in scripts/sil-neon-authenticated-api-acceptance.cjs and wired into the SIL CI workflow:

- It signs up two disposable staging users through the actual Neon Managed Better Auth endpoint, receives their real email-verification OTPs in randomly generated Mail.tm mailboxes, submits those OTPs, and signs in with test passwords generated in memory.
- It obtains the session JWT through Managed Better Auth /get-session and validates the signature and time/issuer claims against the isolated branch's Neon JWKS.
- It uses those JWTs against the live Data API to create independent tenants, complete an atomic one-row synthetic import, read back the import/record/report state, and assert that user B cannot read or write user A's tenant.
- It does not turn off email verification, add trusted origins, require a Vercel SSO bypass, or use GitHub/Neon secrets. The request Origin is the already trusted Agency Desk origin.
- Tenant records and temporary mailboxes are deleted in a finally cleanup path. The two generated Neon Auth user accounts remain for explicit cleanup via Neon user management; their subject IDs are included in the short-lived private Actions artifact.
- Existing public-preview Playwright regression remains separate. This API test does not claim the Agency Desk browser UI was exercised.

**Status — PASS (2026-12-26):** GitHub Actions run [51895107191](https://github.com/Prakash-codeMaker/social-intelligence-lab/actions/runs/51895107191) completed successfully. Both the authenticated API acceptance job and the main unit/integration, public-preview browser regression, synthetic demo, JWT verifier and syntax suite passed. This is a genuine Auth/Data API integration path using two Neon-verified email OTP identities and signed JWTs, not a synthetic JWT-claims simulation. The import is labelled synthetic_demo_only and is not client-deliverable evidence.

The run verified: Identity A and B email verification/sign-in; JWT signature/key/issuer/expiry and database-role validation; organization/workspace/client/dataset setup; one atomic synthetic CSV import with database-generated retention expiry; report brief persistence; denial of B's cross-tenant read and write; and A's policy-compliant dataset deletion request using the real signed session. The final run's dataset/import/record, two organizations and two disposable Neon Auth users were subsequently removed through the staging operator deletion protocol.

**Legacy staging fixtures:** earlier debugging runs predated the authenticated deletion-request step. The staging branch still contains 16 synthetic acceptance organizations, 7 synthetic datasets with 7 records and 7 import rows, and 24 disposable Neon Auth test users as of this inventory. No customer data is involved. Those older datasets do not yet have valid authenticated deletion-request events; their existing deletion guards were left intact rather than bypassed. Do not interpret the successful final run as proof that these older fixtures were also removed.


## Fresh red-line recheck — 2026-12-27 04:05 UTC

This section supersedes older status snapshots above where they conflict. The complete execution sequence is in [SIL_RED_LINE_EXECUTION_PLAN.md](./SIL_RED_LINE_EXECUTION_PLAN.md).

- Active feature PR #30 is open/draft, head `ed1f456f8ca2a628f3b58c4e49c3eb56984679c9`, base `feature/sil-evidence-navigation-v1`. It is part of a multi-PR stack, not a main-branch release candidate.
- Production/main remained at `1a42e458a5cea9995d3ae0414c69469e5484bdff` during this check. No production deployment or main-branch change was performed.
- Latest feature CI run [#52053950751](https://github.com/Prakash-codeMaker/social-intelligence-lab/actions/runs/52053950751) passed its unit/synthetic/browser job. The real Neon Auth/Data API job was skipped because the event was a pull request; this is not live Neon end-to-end acceptance.
- Four Vercel config locations exist in the feature tree: root, src/, research-api/ and research-api/src/. They do not yet constitute a proven project/root-directory map. The two Research API configs use different function path conventions. Confirm Vercel project settings and active config before any deployment.
- A 2026-12-26 read-only staging inventory found older synthetic fixtures and pending dataset-deletion requests that conflict with earlier prose stating all staging branches were empty. Use the operator deletion lifecycle only; do not bypass guards.
- The positive customer path remains pending: customer-authorized aggregate import, analyst approval, Passport/version receipt, report delivery, client feedback and first-party outcome.

**Release status: NO-GO.** A passing PR CI run, an earlier synthetic authenticated API run, or the existence of a stable preview alias does not individually satisfy production or customer-pilot readiness.


## Vercel project verification — 2026-12-27 04:29 UTC

Read-only Vercel inspection confirmed the live deployment separation documented in [SIL_RED_LINE_EXECUTION_PLAN.md](./SIL_RED_LINE_EXECUTION_PLAN.md): `social-intelligence-lab` is the public production project, while `sil-agency-ui-preview`, `social-intelligence-lab-staging-api` and `sil-monitoring-staging-runner` deploy separately from the feature branch. The production deployment commit is four commits behind the current `main` SHA, but both resolve to the same Git tree hash; no production source-tree drift was found. The current UI/API/runner previews were READY on the feature branch. Staging UI and API have Vercel SSO protection enabled; the runner uses a private scheduled handler and a separate JWT/workspace-membership-checked bridge, but project-level SSO is off and route-level protections must remain covered by tests.

The Vercel project read response did not expose active root directory/build/install/output settings, so those remain unverified rather than assumed. Vercel Node versions reported 26.x for the production/API/runner projects and 22.x for the UI, while CI uses Node 20; add actual runtime coverage or standardise deliberately. Vercel Web Analytics was disabled on all four projects. No settings, environment variables, domains or deployments were changed.

**Release status remains NO-GO** pending root-directory verification, runtime compatibility proof, clean database bootstrap, guarded staging fixture reconciliation and the complete positive customer workflow.


## Feature preview freshness — 2026-12-27

The Customer Value Ledger code and tests are committed on `feature/sil-evidence-impact-v1`; CI run [#52057096350](https://github.com/Prakash-codeMaker/social-intelligence-lab/actions/runs/52057096350) passed the unit, runner, browser, syntax and synthetic/security suite. The real Neon acceptance job was skipped by PR policy. The latest observed Vercel Agency UI preview is still built from `19a832327406b21b4ffc06a703e680407539fbe1`, not the tested feature head. A new preview-only deployment attempt was rejected with HTTP 402 because the Vercel daily deployment API cap (`api-deployments-free-per-day`) was exceeded. The documented CLI fallback could not be used because no Vercel CLI binary or local repository checkout is available in this runtime. No project settings, environment variables, domains, API/runner projects or production deployments were changed.

**Status:** feature code is CI-verified but has not yet been redeployed to the protected Agency UI preview. Clear the Vercel quota / use an authorized CLI workspace, then deploy the exact tested SHA to preview and run browser smoke tests. This remains a release blocker.


## Customer Value Ledger integration verification — 2026-12-27

The corrected customer-journey integration test on feature head `3d8c61d20eba6668dd4bd1e3f3abf0323d618eec` completed successfully in Actions run [#52057676169](https://github.com/Prakash-codeMaker/social-intelligence-lab/actions/runs/52057676169). The run includes the unit suite, new Customer Value Ledger validation cases, exact report-outcome tenant-scope assertions, source/preview code-parity checks, browser regression and synthetic security checks. The real Neon Auth/Data API acceptance job was skipped because the run was triggered by a pull request. This does not verify live customer data or the complete positive real-Neon browser journey.
