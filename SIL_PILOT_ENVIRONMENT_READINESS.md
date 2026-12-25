# SIL pilot environment readiness

Last reviewed: 2026-12-25  
Status: **engineering-prepared; protected deployment and authenticated browser acceptance pending**

This is the current release-gate record for Social Intelligence Lab (SIL). For product strategy and the broader execution decision, see [PROJECT_STATE.md](./PROJECT_STATE.md). Older status snapshots in historical project notes must not override the facts below.

## Scope and branch boundaries

- Production `main` remains unchanged at `1a42e458a5cea9995d3ae0414c69469e5484bdff`.
- Current data-engine source branch: `feature/sil-data-engine-v1`.
- Latest runtime/test-validated data-engine code commit: `10bc3f3cf29c73ae1cd37a3e840b50424e0451fa` (the current branch tip has subsequent documentation-only commits).
- PR #12 remains open from `feature/sil-data-engine-v1` into `pilot/sil-agency-desk-isolated`; it has not been merged into that base or Production.
- GitHub currently reports PR #12 as `mergeable=false` / `mergeable_state=dirty`. Do not merge it until the repository's mergeability state becomes clean and any conflicts are reconciled.
- The separate pilot branch is `pilot/sil-agency-desk-isolated`. Its dedicated Neon branch is `sil-agency-desk-pilot`.
- The current data-engine frontend source points to the separate `sil-data-engine-v1` Neon branch. Do not assume that the two branches or their deployments are interchangeable.

The chosen customer-validation route remains one invitation-only agency pilot using one brand, at most three competitors, one reporting window and a customer-authorized aggregate export. Native connectors, automatic monitoring, billing and public self-serve access remain outside this first pilot.

## Neon isolation and database verification

Neon project: `social-intelligence-lab-staging` (`curly-cherry-67942393`).

Two isolated non-default branches were checked directly on 2026-12-25:

| Branch | Branch ID | Purpose |
|---|---|---|
| `sil-agency-desk-pilot` | `br-wandering-voice-bievjy4l` | Earlier isolated Agency Desk pilot environment |
| `sil-data-engine-v1` | `br-still-waterfall-biv3fw02` | Current data-engine staging environment |

On both branches, read-only SQL verification found:

- All 14 `sil` application tables have row-level security enabled and forced.
- `sil.current_user_id()` is a narrow `SECURITY DEFINER` wrapper owned by `sil_staging_owner`, with a pinned `search_path=pg_catalog`. The authenticated role can execute the wrapper; it does not receive direct access to the managed `auth` schema.
- `sil.complete_dataset_import(uuid, jsonb)` exists as `SECURITY INVOKER`, is executable by `authenticated`, and is not executable by `anonymous`.
- The dataset-import state-transition and dataset-record write-guard triggers are installed on the expected tables.
- The organization, workspace, client, dataset, import, dataset-record, saved-report and audit-event tables are empty. No customer pilot records are present.

The atomic import and lifecycle migrations are therefore present in both isolated databases. The earlier statements below older documents that these migrations had not yet reached the long-lived pilot branch are superseded by this review.

Neon Auth still requires email verification. The configured trusted UI origin and Data API CORS origin remain restricted to `https://sil-agency-ui-preview.vercel.app`. Do not add the public Render static preview to either allowlist.

These are database catalog, grants, trigger and row-count checks. They do **not** prove that a real browser-issued Neon JWT can complete an authenticated tenant workflow.

## Application and preview state

### Public static preview

- Render service: `sil-product-preview-v1` (`srv-dcn6lcdckfvc73cvcphg`).
- URL: https://sil-product-preview-v1.onrender.com
- Branch: `feature/sil-data-engine-v1`.
- Root directory: `agency-preview`; static site only; no database credentials or private API secrets.
- Auto-deploy is enabled for new commits.
- Latest confirmed live deployment: `dep-dcna4qm1egvs73a7oepg`, commit `a7b45f6be44a843c75ac4b2d4c0b00f3f07f3d36`.

The public static Agency Desk previously displayed account creation and sign-in controls even though its host is not an approved Neon Auth/Data API origin. That has been corrected in the current source and preview copy:

- Only the exact protected origin `https://sil-agency-ui-preview.vercel.app` instantiates the Neon client.
- Other origins render a read-only public-preview notice instead of account creation or OTP forms.
- The public static preview does not attempt Neon Auth or Data API session requests.
- CI verifies this guard in a headless browser against the static preview server and checks that sign-in/OTP forms are absent and no requests are sent to Neon Auth or the Data API.
- Source `src/agency.js` and static preview `agency-preview/agency.js` are byte-for-byte identical.

The public Render site is for product walkthrough only. It is not an authenticated staging origin and must not receive customer data.

### Protected Vercel preview

Vercel SSO protection remains enabled. The latest deployment-history check found the UI and API previews on different commits:

- UI project `sil-agency-ui-preview`: latest READY deployment record `dpl_3RaZ7hv45b5RvckBPzx2kdNJ6xDc`, branch `fix/sil-growth-workflow-render-guard`, commit `9beafc0599191c8452356caec9106e7077b5154d`.
- API project `social-intelligence-lab-staging-api`: latest READY deployment record `dpl_ADfioFZTgxpUvEBMgQDyQtMr74NZ`, branch `feature/sil-data-engine-v1`, commit `4d4fb2f5bbf63c6b77292179dd37fcb81aff3714`.

These are **not an aligned UI/API pair**. The current feature-branch tip has no matching Vercel UI/API deployment pair; its latest runtime/test-validated code commit is `10bc3f3cf29c73ae1cd37a3e840b50424e0451fa`. Vercel status contexts on the current branch report the team daily deployment API limit (`api-deployments-free-per-day`, retry in 24 hours). Do not retry repeatedly, switch projects/teams, or change billing to bypass this restriction.

## Automated verification

GitHub Actions run [#51819173354](https://github.com/Prakash-codeMaker/social-intelligence-lab/actions/runs/51819173354) passed on current head `10bc3f3cf29c73ae1cd37a3e840b50424e0451fa`:

- 266/266 intelligence-engine tests passed.
- 27/27 standalone monitoring-runner integration tests passed.
- Secret-free Playwright public-preview browser regression passed, including the public Agency Desk origin guard.
- JavaScript syntax checks and the synthetic demo passed.

This validates code and synthetic/browser-local test paths. It does not establish a successful sign-in to Neon Auth, tenant-scoped database writes, cross-tenant isolation through real JWTs, or a customer pilot.

The protected staging browser workflow still skips credential-dependent checks when its dedicated staging secrets are absent. A skipped workflow is not an authenticated acceptance pass.

## Remaining release gates

1. After Vercel's quota permits a deployment, deploy the current reviewed feature-branch tip to the protected UI and API Preview projects. Run/confirm CI for that tip, then verify both deployments resolve to the same commit, the UI origin is the configured trusted origin, and the frontend points to the `sil-data-engine-v1` Neon branch.
2. Verify protected access in the browser. Keep email verification enabled and use a dedicated non-production mailbox/test identity. Do not put passwords or OTPs in chat, source code or CI logs.
3. Complete the real browser workflow: sign up, verify email, sign in, create organization/workspace, add a client, create a dataset, import a controlled aggregate CSV, read it back, create a report brief, review it, generate the report and verify the Evidence Passport and version receipt.
4. Use a second controlled test identity to verify cross-tenant reads and writes are denied. Clean up test data through the approved lifecycle.
5. Run one customer-approved aggregate report pilot only after Gate 1 passes. Reconcile row counts and every calculation independently, verify zero invalid comparisons, time the complete existing and SIL-assisted workflows, and record the buyer's actual willingness to continue.

## Explicit safety boundaries

- Do not deploy this feature branch to Production or modify `main`.
- Do not relax Neon Auth trusted origins, Data API CORS, SSO protection, RLS or email verification to make a test easier.
- Do not upload raw posts, comments, private messages, handles, credentials or unnecessary personal data.
- Do not enable the Mastodon source, scheduled collection or the monitoring bridge as part of this manual-first gate.
- Do not claim source authenticity, causal business impact, ROI, compliance certification or complete erasure without separate evidence.
- No automatic purge or backup/object-storage erasure is implemented by the lifecycle migrations; deletion remains an operator-reviewed process.
