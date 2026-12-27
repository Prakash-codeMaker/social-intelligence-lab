# SIL authenticated staging acceptance

Updated: 2026-12-25 · implementation integrated into the validated SIL CI workflow

This workflow replaces the paid browser-agent requirement with repository-native GitHub Actions and Playwright. It targets only the protected non-production Agency Desk URL:

- `https://sil-agency-ui-preview.vercel.app/agency.html`
- Neon branch: `sil-data-engine-v1`
- Repository branch: `feature/sil-v1-intelligence-engine`

It does not change Vercel protection, modify Neon Auth configuration, or use a database-owner credential. The acceptance steps are embedded at the end of the existing `.github/workflows/sil-v1-intelligence-engine.yml` test job, reusing the Playwright/Chromium installation already performed by that workflow. The accepted path is gated to a `push` event on `feature/sil-v1-intelligence-engine`; it is skipped on pull requests and does not run on `main`. The shared workflow serializes runs per Git ref and has a 30-minute job timeout so concurrent pushes cannot race on the same persistent CI tenant.

## One-time account setup

Create two dedicated, non-production Neon Auth accounts at the protected Agency Desk sign-in page:

1. Sign up with test identity A and complete the email OTP verification delivered by Neon.
2. Sign up with a different test identity B and complete its email OTP verification.
3. Do not create an organization or workspace for either identity before the first CI run. The workflow creates the dedicated organization/workspace for identity A; identity B is used only to test denied cross-tenant access.
4. Do not use customer accounts, customer mailboxes, or identities that already have real workspace data.

Email verification remains enabled. The workflow signs in to already verified users; it does not automate, bypass or weaken the OTP process. Passwords and OTPs must never be placed in source code, issues, pull-request comments, artifacts or chat.

## One-time Vercel access for CI

The Agency Desk deployment is protected by Vercel Authentication. In the Vercel project settings for the Agency Desk UI preview, create a dedicated **Protection Bypass for Automation** secret for GitHub Actions. Add the generated value to this repository as the Actions secret:

- `VERCEL_AUTOMATION_BYPASS_SECRET`

The workflow sends this value only as the Vercel protection header to the exact Agency Desk UI origin, and asks Vercel to set the bypass cookie for subsequent browser navigations. It does not send the bypass secret to Neon Auth or the Data API. Keep the bypass secret private and revoke it in Vercel when this CI integration is no longer needed. Vercel documents this mechanism at https://vercel.com/docs/deployment-protection/methods-to-bypass-deployment-protection/protection-bypass-automation.

## GitHub Actions secrets

In GitHub, open **Settings → Secrets and variables → Actions → New repository secret**, and add these exact names:

| Secret | Value |
|---|---|
| `VERCEL_AUTOMATION_BYPASS_SECRET` | Dedicated Vercel automation bypass value for the Agency Desk UI project |
| `SIL_STAGING_TEST_USER_A_EMAIL` | Email of the dedicated, email-verified identity A |
| `SIL_STAGING_TEST_USER_A_PASSWORD` | Password for identity A |
| `SIL_STAGING_TEST_USER_B_EMAIL` | Email of the different, email-verified identity B |
| `SIL_STAGING_TEST_USER_B_PASSWORD` | Password for identity B |

The existing SIL CI workflow runs on the feature branch and pull requests. The authenticated acceptance step is gated to feature-branch pushes only. Adding GitHub secrets alone does not create a workflow event. After the secrets are configured, a new push that matches the existing SIL workflow's path filters will run the acceptance step. When any required secret is absent, the credential-check step lists only the missing secret names in the Actions job summary, records `configured=false`, and skips browser sign-in; the rest of CI continues. The acceptance script syntax check runs on every CI job even when credentials are absent. No separate authenticated-workflow YAML file is used.

## Result artifact and interpretation

The job writes `test-results/sil-authenticated-staging-acceptance.json` and adds a scope statement to the GitHub Actions step summary.

- Successful execution uses status `PASS_SYNTHETIC_NEGATIVE_PATH_ONLY` and scope `synthetic_negative_path_only`.
- Failed execution uses status `FAILED`; results recorded before the failure remain useful diagnostics but do not make the overall run pass.
- The artifact explicitly records that customer data was not used, positive customer report delivery was not verified, and production release is not authorized.
- Failure messages are redacted for configured secrets and bearer tokens before being written to the artifact or job summary. The report helper has an unconditional Node test in CI covering pass/failure labels, non-readiness flags, and credential/JWT redaction.

A green run is therefore evidence that the **synthetic-data negative path** worked. It must not be interpreted as proof of a successful customer-authorized report, an Evidence Passport delivery, a customer pilot, or production readiness.

## What the Playwright job verifies

- The protected Agency Desk page is reached with the project-scoped Vercel automation bypass; Vercel protection remains enabled for everyone else.
- Identity A signs in through the real Neon Auth UI with its pre-verified email/password account. The browser then uses the session issued by Neon.
- A creates or reuses only the explicitly named CI organization/workspace, client, dataset and report brief. If the account is attached to a different organization/workspace, the test stops instead of writing into it.
- A imports a one-row, explicitly marked synthetic CSV, reviews its local preflight and confirms the import. The job reads back the normalized record and completed import manifest through the Neon Data API with A's session token.
- The report review must identify the synthetic-evidence blocker, disable the approval option, and allow only a changes-requested review. The job then checks that report generation is blocked and that no Evidence Passport/version receipt event is written for synthetic data.
- Identity B signs in with a different Neon Auth identity. Its JWT is used to verify that B cannot read A's client or dataset and cannot insert a client into A's workspace. The job also verifies the rejected write left no row.
- The script checks for uncaught browser JavaScript errors and writes a short, sanitized result artifact. It does not print email addresses, passwords, JWTs or the Vercel bypass value.

## Why Passport generation is intentionally not claimed as passed

The product deliberately blocks client-report generation when a dataset contains synthetic demonstration observations. The CI fixture is explicitly marked `synthetic_demo_only` and its source reference begins `SYNTHETIC-DEMO-NOT-REAL`. This workflow therefore tests the correct negative path: synthetic data cannot be approved or delivered, and no Passport/version receipt is recorded.

A successful Passport/version-receipt acceptance test requires an actual customer-authorized aggregate export with documented client-sharing permission. Do not relabel synthetic CI values as real evidence merely to make the positive path pass. The existing engine tests continue to exercise the deterministic successful report-delivery path with test adapters; the live staging acceptance of a real authorized report remains a separate gate.

## Test data lifecycle

The A identity is a dedicated CI tenant, not a customer tenant. Its organization, workspace, client, dataset, one explicitly synthetic normalized record, report brief, import manifests and review audit events are persistent staging test fixtures. Stable names are reused on later runs; repeated CSV imports are deduplicated by the import pipeline. This keeps the test repeatable without granting CI database-owner credentials or adding destructive cleanup privileges.

Do not invite customers to this test tenant, use its report output as marketing evidence, or treat its synthetic metric as a product result.


## Latest pipeline verification — 2026-12-25

GitHub Actions run [#51825143538](https://github.com/Prakash-codeMaker/social-intelligence-lab/actions/runs/51825143538) completed successfully on the integrated feature-branch workflow:

- 266/266 engine tests passed.
- 27/27 standalone monitoring-runner integration tests passed.
- Chromium installation and the secret-free public-preview Playwright regression passed.
- Application/API syntax checks and the synthetic demo passed.
- The authenticated-staging credential check executed; all five required repository secrets were absent, so the real account browser test was intentionally skipped.

The next code push on the feature branch will run the script syntax check unconditionally, then execute the real sign-in, import, safety-block and two-user tenant-isolation journey only after the five secrets are present. This successful CI result validates the pipeline and its skip behavior; it does not mean real Neon Auth sign-in or two-user browser acceptance has passed.

A further runner correction preserves the PostgREST schema negotiation on direct verification reads and writes: the captured Neon request profile is propagated as `Accept-Profile: sil` and `Content-Profile: sil`. The repository CI workflow now watches this acceptance script path in both push and pull-request filters, so future runner changes execute the syntax and regression checks.

## Latest pipeline verification — 2026-12-25

Both runs for the schema-profile correction commit completed successfully:

- [Push run #51825798439](https://github.com/Prakash-codeMaker/social-intelligence-lab/actions/runs/51825798439)
- [Pull-request run #51825805549](https://github.com/Prakash-codeMaker/social-intelligence-lab/actions/runs/51825805549)

Each passed 266/266 engine tests, 27/27 standalone monitoring-runner tests, Playwright public-preview regression, Chromium installation, application/API syntax checks, synthetic demo, and the acceptance runner's unconditional `node --check`. The push run also executed the credential gate; all five Actions secrets were absent, so the real browser journey was correctly skipped.

This validates the runner's syntax and CI integration, not a real Neon Auth session. No staging login, data import or two-user browser isolation result is claimed yet.


## Alternative: direct, rollback-only Neon RLS validation

A database-level alternative is available when browser automation credentials are unavailable:

- Probe script: [`scripts/sil-neon-rls-transaction-probe.sql`](../blob/feature/sil-v1-intelligence-engine/scripts/sil-neon-rls-transaction-probe.sql)
- Target branch: `sil-data-engine-v1` only.
- It requires a staging database role that can seed the temporary fixture and assume the `authenticated` role. The existing `sil_staging_owner` database role satisfies the role membership and fixture privileges on this branch.

The script creates a temporary organization, workspace, membership and client under an explicit savepoint, then switches to the actual PostgreSQL `authenticated` role. It sets controlled `request.jwt.claims` subjects for two test identities and verifies:

1. Identity A can insert and read a client inside its own workspace.
2. Identity B cannot read A's organization or client.
3. Identity B's cross-tenant client insert is rejected by RLS.
4. The denied insert leaves no row.
5. All test fixtures are rolled back, and the final persisted-row checks return zero.

**Observed result on 2026-12-25:** the transaction probe passed all assertions through the connected Neon SQL runner; persisted organization and client fixture counts were both zero after rollback.

This validates PostgreSQL RLS policy enforcement under the authenticated role. It is not a replacement for Neon Auth: the JWT claim values are set directly for the SQL test and are not cryptographically minted or verified by Neon Auth. It does not test email OTP, password sign-in, browser sessions, or application-driven organization creation. Do not describe it as end-to-end Auth acceptance.


**Checked-in script execution:** the exact committed SQL file was executed through the connected Neon transaction runner on 2026-12-25. All 12 statements succeeded, including the RLS assertion block; the final persisted-organization and persisted-client counts were both zero.

**Remaining caveat:** an additional attempt to create the initial organization row directly under the simulated authenticated subject was rejected by the organization-insert policy. Because the subject was injected for this SQL simulation rather than issued by a real Neon Auth sign-in, this does not establish whether the application’s real sign-up flow is broken. Organization creation under a browser-issued Neon Auth session remains unverified and is a specific item for the future credentialed browser acceptance.
