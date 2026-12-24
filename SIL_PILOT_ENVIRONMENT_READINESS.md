# SIL pilot environment readiness

Last reviewed: 2026-12-24  
Status: **prepared, deployment blocked; not customer-ready**

This record tracks the isolated technical environment for the invitation-only, manual-first Agency Desk pilot. It supersedes older assumptions that the existing Agency Desk Preview was already connected to staging.

## Application source

- Pilot source branch: `pilot/sil-agency-desk-isolated`
- Pull request: [#11 — Isolated Agency Desk pilot preview](https://github.com/Prakash-codeMaker/social-intelligence-lab/pull/11)
- Scope: pilot-only Auth/Data API endpoints; controlled-pilot presentation; explicit report-window dates; report-scoped observation queries; entity-specific monthly evidence coverage; report/Evidence Passport period metadata; customer-controlled dataset portability; dataset retention policy capture for future imports; expiry metadata on new observations/import batches; expired-observation exclusion from report snapshots; and metadata-only deletion requests for manual operator review. The source and static preview application, portability/lifecycle helpers and verifier copies are kept in parity.
- The monitoring bridge remains disabled. No live social connectors, scheduler, notifications, billing or production rewrites were enabled.
- The existing `feature/sil-v1-intelligence-engine` UI deployment must not be used for the customer pilot: its deployed `agency.js` still points to the separate Neon branch named `production`.

## Database isolation

Dedicated staging Neon project: `curly-cherry-67942393`  
Pilot branch: `br-wandering-voice-bievjy4l` (`sil-agency-desk-pilot`)  
Parent branch: `br-gentle-pine-bics561y` (`staging`)

Verified on 2026-12-24:

- Branch is ready and is a non-default child branch, separate from the production project.
- Core tables were empty: organizations, workspaces, clients, datasets, dataset records, imports, saved reports, source connections, audit events and Neon Auth users all returned zero rows.
- All tables in the `sil` schema had row-level security enabled.
- Workspace-scoped policies require authenticated users and call the workspace/org access predicates. Dataset records are restricted to customer-owned uploads, workspace-analysis use, no raw-content retention and no source connection.
- Neon Auth (Better Auth) is enabled and requires email verification for signup.
- Neon Data API is active; only schema `sil` is exposed, OpenAPI is disabled, row limit is 500 and JWT role claim is `$.role`.
- Auth trusted origin and Data API CORS origin are now restricted to `https://sil-agency-ui-preview.vercel.app`. The stale OnRender origin was removed.

The above are configuration/catalog checks, not a live authentication or customer workflow test.

## Database lifecycle hardening status — 2026-12-25

- The long-lived `sil-agency-desk-pilot` branch still contains the first-generation retention/deletion-request triggers. Its `datasets`, `dataset_records`, `dataset_imports` tables and deletion-event count were verified at zero during this review.
- The authenticated role currently has no UPDATE privilege on `datasets.methodology` or the Agency Desk import-status columns. The new second-stage migration adds narrowly scoped column grants and stronger database triggers; do not treat those changes as active on the long-lived pilot yet.
- The second-stage migration was applied to a disposable child branch, `sil-lifecycle-test-20261225`, and tested with synthetic organizations, workspace members, datasets, imports, records and deletion events. The branch passed checks for database-generated expiry, retention-policy authorization, immutable import expiry, pending-request write blocking, anti-spoofing of deletion completion, operator-only deletion and correct completion sequencing.
- GitHub Actions for the current PR head passed **227/227 engine tests** and **27/27 standalone runner tests**, plus application/API JavaScript syntax checks and the synthetic demo.
- Source and preview Agency Desk bundles now use the exact database-returned import expiry for observation inserts, preserving PostgreSQL timestamp precision.
- The second-stage migration is committed to the pilot source branch, but has **not** been applied to the long-lived pilot Neon branch. Apply it there only after the disposable test evidence is reviewed and through the authorized database path. Re-run the same live checks before any agency session.
- The second-stage migration does not implement automatic purge or automated backup/log/object-storage erasure. Operator completion records a manual copy-review attestation; it is not a certification of erasure.

## Preview deployment blocker

The existing Vercel UI Preview deployment is READY on commit `f5b78bb73ed6fb4edfdde786f760de4f6106f0b5`, but its shipped JavaScript still references the production-named Neon branch. It is not suitable for this pilot.

A Preview deployment from the isolated pilot branch has not been created. The Vercel deployment API returned HTTP 402 with resource `api-deployments-free-per-day` and `retryAfter=86400` (daily API deployment allowance exceeded). The mapped local Vercel CLI fallback is unavailable in the current execution environment. Do not switch projects, use another team's quota, alter billing, or otherwise bypass the limit. Resolve it through the team owner/Vercel account or retry after the provider's stated reset window.

Until a Preview is deployed from the pilot source branch and the deployed JavaScript is verified to use the isolated Neon branch, do not invite agencies to sign in or upload data.

## Required before first customer session

1. Create the Preview deployment through the authorized Vercel path after the deployment quota resets or the account owner resolves the limit.
2. Verify the deployed `agency.js` contains the pilot Auth and Data API hosts, the controlled-pilot badge is visible, and no link leads into the production research workspace.
3. Verify signup, OTP email verification, sign-in and sign-out.
4. Create a pilot organization/workspace, then test tenant isolation and viewer/analyst permissions using separate users.
5. Test client and dataset creation, aggregate CSV preflight/import, import reconciliation, complete dataset CSV/JSON export, offline archive verification, workspace isolation during export, report brief with an explicit date window, exclusion of boundary-spanning/out-of-window observations, missing-month checks, analyst review, versioned report, Evidence Passport and stale-approval behavior.
6. Confirm that any customer data supplied is authorized, aggregate, non-sensitive and limited to the agreed purpose; keep it out of GitHub.
7. Complete the private scorecard and decision record after a real customer workflow.

The runner project remains a separate release gate and is not required for this manual-first pilot. The pilot is not customer-ready until the UI deployment and live workflow checks above pass.
