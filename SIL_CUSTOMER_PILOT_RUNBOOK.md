# SIL customer pilot runbook

Last reviewed: 2026-12-25  
Scope: invitation-only, manual-first pilot using customer-owned aggregate exports.

## Pilot objective

Prove that a small agency or brand team can independently complete one useful customer workflow:

1. Create a private organization and workspace.
2. Add a client or brand.
3. Create a dataset and import an authorized aggregate CSV.
4. Review row-level preflight results, provenance and metric definitions.
5. Save a report brief around a real customer question.
6. Review the evidence, record an analyst decision and generate a versioned report with an Evidence Passport.
7. Explain what the evidence does and does not support.
8. Record a client-reported first-party KPI outcome after delivery, including the measurement date and other changes that may have influenced the result.
9. Review what the result supports, what remains uncertain and what the next reporting period should test.

The pilot succeeds when a customer can complete this workflow with limited assistance, understands the limitations, and can use the result in a real decision discussion.

## Evidence integrity update — 25 December 2026

The import and report evidence path now has an additional completeness gate:

- The report/monitoring row loader uses only observations linked to an import batch whose database status is exactly `completed`. Rows linked to `queued`, `failed`, unknown or missing batches remain stored for audit and duplicate-detection purposes but are excluded from evidence.
- Pending or unknown batches, orphaned records and an import registry that exceeds the bounded inspection limit make the snapshot incomplete. Analyst approval and client report generation remain blocked until that state is reconciled.
- A failed batch is a terminal, visible exclusion. If older failed/unlinked rows overlap a re-import, the importer stops instead of silently treating them as valid duplicates. The operator must use a clean dataset or perform an explicitly authorized reconciliation.
- New observation insertion and the transition to `completed` use the `sil.complete_dataset_import` RPC in a single PostgreSQL transaction. An insert or completion failure rolls back the entire observation batch; the UI then marks the batch failed when that state update is available.
- A database trigger permits only `queued → completed` or `queued → failed`, checks the stored observation count against the reviewed `new_rows` and `imported_rows` values before completion, and freezes completed/failed import manifests against ordinary authenticated edits. This prevents a direct status update from falsely presenting an incomplete batch as complete.
- The observation-write trigger also requires the import batch to remain `queued` and the authenticated writer to be the same user who created that import. Further inserts are rejected after the batch becomes completed or failed.
- The atomic RPC runs as `SECURITY INVOKER`, checks the authenticated import creator and workspace edit permission, and is executable by `authenticated` but not `anonymous`. It preserves the database's RLS and import-retention triggers.
- The analyst snapshot is now schema v2 and includes a sorted import-ID/status registry digest. The review event, Evidence Passport and private report-version receipt retain the same import diagnostics, so an import-state change invalidates an earlier approval.

The additive migrations `packages/sil-v1-intelligence-engine/migrations/20261225_atomic_dataset_import.sql`, `packages/sil-v1-intelligence-engine/migrations/20261225_import_state_transition_guard.sql` and `packages/sil-v1-intelligence-engine/migrations/20261225_import_record_write_guard.sql` have been applied to both isolated Neon staging branches: `sil-agency-desk-pilot` and `sil-data-engine-v1`. Read-only verification confirms the atomic RPC is invoker-security, executable by `authenticated` but not `anonymous`, and that status/count/immutability and queued-owner-only insert guards are installed. Both branches retain RLS on all 14 application tables. The database readback showed zero pilot organizations, workspaces, clients, datasets, imports, records, reports and audit events; no customer data was added.

GitHub Actions run [#51818650625](https://github.com/Prakash-codeMaker/social-intelligence-lab/actions/runs/51818650625) passed on commit `1cf76a9e3ee6241dee336a3baab3caa3b8fdfbb8`: 266/266 engine tests, 27/27 standalone runner tests, secret-free public-preview browser checks across seven routes, syntax checks and the synthetic demo. These checks do not replace the protected, authenticated Neon browser acceptance journey.

The no-browser real Neon Auth and Data API acceptance has since passed in GitHub Actions (run [#51895107191](https://github.com/Prakash-codeMaker/social-intelligence-lab/actions/runs/51895107191)): two verified users, cryptographically checked JWTs, real Data API writes, atomic import, report read-back and cross-tenant read/write denial. This does not replace a protected headed browser journey through the deployed Agency Desk UI. Keep the customer pilot invitation-only and do not upload customer data until the reviewed UI/API builds are aligned on the isolated pilot branch and that final browser workflow is verified.

## What is in scope

- Invitation-only access to the authenticated Agency Desk.
- Customer-owned or properly licensed aggregate analytics exports.
- Manual CSV import and validation.
- Client/workspace separation.
- Metric- and platform-specific comparisons only where evidence dimensions match.
- Internal analyst review, approval, changes requested, Evidence Passport generation and private version history.
- Manual report export and customer feedback.
- Customer-controlled export of all normalized records as CSV plus a checksummed JSON archive, with local offline integrity verification.
- Explicit dataset retention policies for future imports, expiry metadata on observations/import batches, expired-evidence exclusion from new reports, and metadata-only dataset deletion requests for manual operator review.

## Explicitly out of scope

- Live social-platform scraping or connector activation.
- Automatic daily or weekly monitoring. Cadence preferences are not the same as a running scheduler.
- Enabling the authenticated monitoring bridge in the Agency Desk. Keep `MONITORING_BRIDGE_ENABLED=false` until the dedicated service and live authorization paths pass their own smoke tests.
- Email, Slack or push notifications.
- Public API-key issuance or a developer portal.
- Paid checkout, subscriptions or customer billing. The billing UI is not a live commercial offer and checkout remains disabled.
- Public self-serve signup at scale. Shared email verification may be rate-limited; use a small, controlled invitation cohort.

The public demo at `https://sil-public-demo-preview.onrender.com` is fictional, client-side-only sample data. It is suitable for product explanation, not for proving real customer-data workflows or real-world intelligence quality.

## Environment and release gates

- Current pilot source branch: `pilot/sil-agency-desk-isolated`.
- Pilot integration PRs #12 and #11 are merged into the isolated feature branches. PR #1 remains a draft to `main`; Production is unchanged.
- Target Agency Desk UI Preview project: `sil-agency-ui-preview`.
- Dedicated pilot Neon branch: `sil-agency-desk-pilot` in the isolated staging project.
- Dedicated monitoring runner: `sil-monitoring-staging-runner` (a separate gate; not required for the manual-first pilot).

The source branch and its static preview copy must remain byte-for-byte aligned for the Agency Desk application, portability helper and offline verifier. A passing CI build is necessary, but it does not establish that a deployment is live or that the authentication/data workflow has passed.

Before inviting a pilot customer, deploy the reviewed PR branch through the authorized Vercel project after the daily deployment quota is confirmed clear. Verify the deployed Auth and Data API hosts against the isolated pilot Neon branch. Do not use the existing production-linked UI Preview for customer data.

The monitoring runner is a separate release gate. Its Root Directory must be confirmed as `monitoring-runner`, all branch-scoped Preview variables must be verified without exposing values, and the Vercel deployment quota must be clear before any deployment attempt. Do not switch projects, teams or billing to bypass a quota restriction.

Do not deploy this feature branch to the customer-facing production project. Do not modify production rewrites, live ingestion, production database roles or payment settings as part of the pilot.


## Current readiness update — 2026-12-25

The dedicated pilot Neon branch has now received the Neon Managed Auth identity correction:

- Neon project: `social-intelligence-lab-staging`.
- Neon branch: `sil-agency-desk-pilot` (`br-wandering-voice-bievjy4l`).
- `sil.current_user_id()` now calls Neon `auth.user_id()` through a narrow `SECURITY DEFINER` wrapper owned by `sil_staging_owner`, with a fixed `search_path=pg_catalog`.
- The `authenticated` role can execute only the wrapper; it still has no USAGE on the managed `auth` schema.
- All 14 `sil` application tables have RLS enabled and forced.
- The database contains zero organizations, workspaces, clients, datasets, imports, dataset records, saved reports and audit events after the correction. No test/customer data was added.
- The matching migration source is committed on this branch in `packages/sil-v1-intelligence-engine/migrations/20261225_data_api_auth_user_identity.sql` (commit `789c179ac29e177515f7d32a5934c6ba6407392e`).
- Neon Auth still requires email verification. Do not disable verification or create repeated synthetic accounts to avoid that gate.

A read-only deployment-history check also found an existing aligned QA pair:

- Agency Desk UI: deployment `dpl_3RaZ7hv45b5RvckBPzx2kdNJ6xDc`, READY.
- Staging API: deployment `dpl_AXdLNf941T9XkPqE8o2k2n5mZQSh`, READY.
- Both were built from commit `9beafc0599191c8452356caec9106e7077b5154d` on `fix/sil-growth-workflow-render-guard`, and that code points to the dedicated pilot Neon branch.
- These deployments are an aligned QA candidate, not a deployment of the current `pilot/sil-agency-desk-isolated` branch head. The current pilot branch head is `789c179ac29e177515f7d32a5934c6ba6407392e`.
- Vercel SSO protection remains enabled. No share link was created and no unauthenticated access was opened.
- The pilot branch CI workflow completed successfully on commit `789c179ac29e177515f7d32a5934c6ba6407392e` (run [#51813906153](https://github.com/Prakash-codeMaker/social-intelligence-lab/actions/runs/51813906153)). The protected browser workflow still does not test Neon sign-in or database mutations.

**Remaining hard gate:** a human must complete Vercel SSO access and Neon Auth email verification in a browser session before the real authenticated organization/workspace/import/report journey can be exercised. Do not ask for passwords or OTPs in chat. Until that browser journey passes, authenticated persistence and tenant isolation remain unverified.


## Historical readiness update — 2026-12-24

The pilot documentation package was added on the feature branch in commit [7f2582c](https://github.com/Prakash-codeMaker/social-intelligence-lab/commit/7f2582cea002c30e813603fc39af8b225517a678). This update changes documentation and templates only; it does not change application code, database configuration or deployment settings.

The latest commit's Vercel status contexts report `build-rate-limit` failures for the Agency Desk UI Preview, staging API Preview and monitoring runner. No refreshed READY deployments were verified for this commit. Treat the customer environment gate as **not passed** until UI and API previews are successfully rebuilt from the same reviewed commit, protected access is checked, and the live acceptance checks below pass. Do not work around a quota restriction by switching projects or billing.

The documentation package being available does not mean a customer pilot has run. The latest verified customer-pilot status remains: **no real customer pilot has been completed**.

## Current code and release status — 2026-12-24

- PR #12 merged Data Engine V1 into `pilot/sil-agency-desk-isolated` as `564b956d9378aa7e83aba9050e85c7ba3415ccac`.
- PR #11 merged the integrated pilot into `feature/sil-v1-intelligence-engine` as `dc682fd8769db989e43ebd59e5a92b7d36491e25`.
- Latest merged-head CI runs #51820933142 and #51820923261 passed: 266/266 engine tests, 27/27 runner tests, public-preview Playwright regression, syntax checks and synthetic demo.
- GitHub Actions run [#51644429383](https://github.com/Prakash-codeMaker/social-intelligence-lab/actions/runs/51644429383) passed: **209/209 engine and workflow tests**, **27/27 standalone runner integration tests**, application/API JavaScript syntax checks and synthetic demo.
- The source Agency Desk, static preview Agency Desk, dataset portability helper and offline verifier are byte-for-byte aligned.
- Data Studio now exports all normalized observations as CSV plus a checksummed JSON archive (maximum 50,000 records and 100 MB). The archive includes safe dataset/workspace, import-batch, source-connection and metric-definition metadata. The offline verifier checks the archive locally.
- CSV text values that could be interpreted as spreadsheet formulas are prefixed with an apostrophe; the JSON archive preserves the original normalized values.
- No deployment from the isolated pilot branch has been verified. The existing UI Preview remains tied to the older production-linked Neon branch and must not be used for customer uploads.
- The Vercel daily API deployment quota was exceeded on 2026-12-24. Do not attempt another deployment until the authorized project confirms the quota has cleared.
- No live signup, tenant-isolation, import/export, report or customer workflow has been completed in the isolated deployed environment. **The pilot remains not customer-ready.**


## Current readiness snapshot

As of 2026-12-23:
- Latest code-tested branch head: `3875536c6cb7eea5096c3c6e75a56e5623c00734`.
- Push workflow [#51258651352](https://github.com/Prakash-codeMaker/social-intelligence-lab/actions/runs/51258651352) and PR workflow [#51258655091](https://github.com/Prakash-codeMaker/social-intelligence-lab/actions/runs/51258655091) passed.
- Runner tests: **25/25**. Engine/workflow tests: **140/140**. Agency Desk syntax checks and synthetic demo passed.
- The onboarding is five real milestones and now requires a complete Passport linked to the latest approval, generated after the approval and not invalidated by later data changes.
- The Agency Desk source and protected-preview copy are synchronized and covered by static source tests.
- The latest READY Agency Desk UI Preview is still on `e79fa16d`; the latest READY staging API Preview is still on `0cfc4f65`. Neither matches the current tested branch head, and they do not match each other.
- The dedicated monitoring runner still has zero deployments. Its Root Directory and Vercel quota gate remain unresolved.
- The public fictional demo was inspected live. It explicitly labels its sample data synthetic, states that review state is session-only, and states that it does not poll platforms or persist workspace data.

Consequently, the manual-first workflow is implemented and automated-tested, but **no real customer pilot has been run**. Do not invite customers to rely on the authenticated Preview until the UI/API deployments are aligned to the same reviewed commit and an operator completes the acceptance checks below in a protected session.


## Pilot execution package

Use these companion artefacts as one controlled kit:

- [Customer brief](./SIL_PILOT_CUSTOMER_BRIEF.md) — what the agency is agreeing to test, scope, deliverables and data boundaries.
- [Session playbook](./SIL_PILOT_SESSION_PLAYBOOK.md) — no-data discovery, readiness gates, paired workflow, independent verification and debrief.
- [Measurement protocol](./SIL_PILOT_MEASUREMENT_PROTOCOL.md) — measurement definitions, independent calculation checks and decision rules.
- [Scorecard template](./SIL_PILOT_SCORECARD_TEMPLATE.csv) — one row per task/workflow; keep completed customer records private.
- [Decision record template](./SIL_PILOT_DECISION_RECORD_TEMPLATE.md) — hard-gate evidence, deviations, value review and final stop/continue/expand decision.

The first discovery conversation is no-data. Do not ask an agency to email a client export. Agree the exact reporting question, participants, permitted aggregate fields, transfer method, retention instruction and primary success threshold in writing before any upload.

The operator must use the current CSV template in the running application; the companion scorecard CSV is a measurement log, not an import file. Never substitute it for the in-product dataset template.

## Isolated pilot environment status

See [SIL_PILOT_ENVIRONMENT_READINESS.md](./SIL_PILOT_ENVIRONMENT_READINESS.md) for current Neon isolation, stable Vercel alias mappings and the remaining authenticated browser gates. The stable staging UI/API aliases now serve the intended preview deployments. The pilot remains **not customer-ready** until a real Neon-authenticated browser journey and two-user tenant-isolation check pass.

## Customer journey and acceptance checks

### 1. Access and workspace

- Invite the pilot user directly; do not advertise broad public signup.
- Confirm email verification and sign-in work in the protected Preview.
- Create one organization and one workspace.
- Confirm the signed-in user is listed in the workspace and the role chip reflects a verified membership.
- Switch between organizations/workspaces if the account has more than one. Confirm data from the previous workspace disappears while the next workspace loads.
- Test a second user with viewer access and confirm they cannot perform analyst-only review or approval actions.

### 2. Client and dataset setup

- Add one real client/brand record with a website, industry and market region.
- Create a dataset with a clear scope, source and reporting period.
- Use the built-in CSV template and only authorized, aggregate, non-sensitive measurements.
- Do not upload raw post text, captions, comments, private messages, passwords, access tokens or unnecessary personal data.

### 3. Import, evidence preflight and portability

- Select the target dataset and CSV.
- Review the local preflight before confirming the import.
- Record the source row count, accepted rows, duplicate rows, rejected rows and reasons.
- Confirm a repeated import does not create duplicate normalized records.
- Confirm invalid rows are visible and the import history records the result.
- Verify the source file itself is not retained by the import workflow and raw content fields are not populated.
- Confirm the workspace Data Studio shows the expected record count and metric definitions.
- Export the dataset as the complete CSV and checksummed JSON archive. Reconcile the exported record count against the dataset count and verify the JSON locally at `/verify.html`.
- Confirm the JSON archive keeps the exact normalized values, linked import hashes and source metadata, and excludes credentials and access tokens.
- Confirm formula-like text values are neutralized in the spreadsheet CSV, while the JSON archive preserves the original normalized values.
- Confirm an export at the 50,000-record or 100 MB boundary fails closed rather than silently producing a partial archive. Do not use customer data for cap-boundary tests.
- Confirm the export action is restricted to the active organization, workspace and selected dataset; verify that switching workspace during export stops the action.
- Create a dataset with a retention period agreed in the pilot terms. Confirm only a verified workspace administrator can change the policy for future imports.
- Import a small authorized CSV and verify that the same calculated expiry timestamp is recorded on every inserted observation and its import batch.
- Confirm the import history displays the retention deadline and labels a passed deadline as review due, not auto-deleted.
- Confirm an expired observation is excluded from a new report snapshot and the analyst review screen displays the number excluded. The row remains stored pending the separate deletion process.
- Confirm the Evidence Passport records the dataset retention policy and expired-observation exclusion count.
- Submit a dataset deletion request as a workspace administrator. Confirm the audit event is metadata-only and the dataset and its rows remain present. A request is not proof of deletion.
- Confirm pending deletion blocks new imports, report briefs, report review and report generation, while allowing the agency to export a copy of the dataset.
- Cancel the pending request as a workspace administrator and confirm a distinct cancellation event is recorded. Cancellation must not claim to restore data already deleted by an operator.
- Switch organization/workspace after a request and confirm its status is not visible in the new tenant context.
- Do not use customer data to test destructive deletion. One-click deletion and backup/log erasure are not enabled.

### 4. Report brief and evidence review

- Save one report brief with a specific business question, an explicit inclusive start/end reporting window, primary entity and (where appropriate) named competitors.
- Open Client workflow and check observation count, source and rights coverage, monthly movement, comparable dimensions and evidence gaps.
- Confirm comparison rows are restricted to the same platform, metric, unit, scope, collection method and exact period.
- Confirm only observations whose complete measurement periods fall inside the report window are included; boundary-spanning observations are excluded rather than prorated.
- Confirm the generated report and Evidence Passport show both the requested reporting window and the observed record span.
- Confirm missing months are flagged per entity across the requested window, including leading and trailing gaps, and are never treated as zero activity.
- Confirm no causal or market-share conclusion is invented.
- Record an analyst decision with substantive notes. Approval requires acknowledgement of source context, usage rights, limitations and comparison eligibility.

### 5. Report generation and handoff

- Generate a report only after approval of the current complete dataset snapshot.
- Confirm the downloaded HTML report includes the Evidence Passport, snapshot digest, requested reporting window, observed record span, scope and limitations.
- Confirm a private `report.passport.generated` audit event records the linked review event, dataset snapshot hash, version number and history-chain digest.
- Import additional data or edit the brief, then confirm that the previous approval is treated as stale and a new review is required.
- Do not describe the report as externally verified, digitally signed, causal or independently authenticated unless a separate process establishes that.

### 6. Customer value review

At the end of each pilot session, ask the customer to explain:

- What decision were they trying to make?
- Which evidence changed or clarified their understanding?
- Which finding was most useful?
- What was confusing or too slow?
- What evidence was missing?
- Would they repeat the workflow without help?

Capture feedback separately from measured business outcomes. Before/after metrics supplied by a customer are reported feedback, not proof that SIL caused a change.

## Pilot success criteria

A pilot is ready to graduate to a wider controlled cohort only when all of the following are true:

- A customer completes sign-in, workspace setup, client creation, dataset creation and CSV import without an operator writing SQL or editing the database.
- Preflight counts reconcile with imported, duplicate and rejected row totals.
- Tenant/workspace isolation and viewer-versus-analyst boundaries pass a live protected-Preview test.
- A report cannot be generated without a current approval linked to the exact evidence snapshot.
- A later import or report edit invalidates the previous generated-report milestone until the current evidence is reviewed again.
- The downloadable report and private version history are retrievable and internally consistent.
- The customer can explain the measurement scope and limitations and identifies a concrete decision benefit.
- No unsupported connector, schedule, notification, API or billing capability is implied in customer-facing copy.
- The baseline and SIL-assisted task use the same frozen input version and scope; the primary success threshold was agreed before SIL results were reviewed.
- The customer decision-maker confirms a concrete next step toward continued use or a paid continuation; hypothetical interest alone is not purchase evidence.

Automated tests are necessary but do not replace these live acceptance checks.

## Operator checklist

Before each session:

- [ ] Confirm UI and API Preview commits match the reviewed branch head.
- [ ] Confirm Preview protection is enabled and access is limited to invited pilot users.
- [ ] Confirm production deployments and production ingestion configuration are untouched.
- [ ] Confirm the user has permission to provide the selected aggregate export.
- [ ] Confirm no tokens, credentials or raw social content are in the CSV.

After each session:

- [ ] Record the dataset/import IDs and accepted/duplicate/rejected counts in the private pilot log, not in this public repository.
- [ ] Record any report version and feedback.
- [ ] Log product defects without copying customer rows or secrets into GitHub issues.
- [ ] Ask the customer to remove their own local export from any shared workstation.
- [ ] Follow the published retention and deletion process; do not promise deletion until it has been verified for the relevant data store and backups.

## Data deletion operator boundary

A deletion request remains pending until an authorized operator follows the documented manual process in [the data lifecycle contract](./packages/sil-v1-intelligence-engine/docs/data-lifecycle.md). Before calling a request complete, the operator must inspect dataset records, import metadata, linked reports, Evidence Passport/version events, source references, local report downloads, backups and any external copies within SIL's control. Keep only the audit evidence that the agreed retention schedule and applicable requirements permit. Do not use an unverified UI status or a database cascade alone as proof of complete erasure.

## Database lifecycle acceptance gates

Before the first customer dataset is created in the isolated pilot:

- [ ] Apply `20261225_database_lifecycle_enforcement_hardening.sql` to the isolated `sil-agency-desk-pilot` Neon branch only, through the authorized database path. Do not apply it to production.
- [ ] Verify the expected lifecycle triggers, function ownership, role grants and row-level security policies on that exact branch.
- [ ] Run the acceptance checks as the `authenticated` role with real test-user JWT claims—not only as the database owner.
- [ ] Verify that a workspace admin can configure retention and an editor/viewer cannot change or remove the policy.
- [ ] Verify that an import gets its creation time and expiry from PostgreSQL, and that each imported observation stores the exact returned expiry timestamp.
- [ ] Verify that authenticated users cannot alter import expiry/linkage fields or create imports without a valid retention policy.
- [ ] Create a deletion request as a workspace admin; verify that imports and record writes fail closed while it is pending.
- [ ] Verify that non-admin users cannot request/cancel deletion, authenticated users cannot mark deletion completed/rejected, and authenticated direct DELETE requests are rejected.
- [ ] Verify that an operator cannot delete a dataset without a pending request, must remove observations and import metadata before the dataset row, and can record completion only after the database confirms those rows are absent.
- [ ] Verify a valid cancellation references the current pending request and returns the dataset to the normal workflow.
- [ ] Confirm that the normal Agency Desk import-status updates still work with the narrow column-level grants.
- [ ] Remove the disposable test branch and retain only synthetic test evidence; no customer data is to be used for destructive lifecycle tests.

The database lifecycle and atomic-import migrations have now been applied and directly verified on both isolated Neon branches (`sil-agency-desk-pilot` and `sil-data-engine-v1`). Both retain RLS on all 14 application tables. Read-only verification confirmed the invoker-security atomic import RPC, the queued-to-terminal import-state guard, the queued-owner-only observation-write guard and zero customer/test organizations, workspaces, clients, datasets, imports, records, reports and audit events. These catalog checks do not replace acceptance through real browser-issued user JWTs.

## Known blockers before a wider launch

- The stable staging UI/API aliases are now mapped to verified deployments; current Agency Desk and API route assets/configs match the reviewed merged feature branch. Real authenticated browser acceptance has not yet passed.
- Workspace signup/email verification still needs a controlled, dedicated non-production mailbox for the pilot; broad self-serve email delivery is not ready.
- Bluesky and Mastodon collectors remain disabled or policy-held; no live source collection is claimed.
- The dedicated monitoring runner has not completed its Preview deployment and scheduler smoke test; it is not required for the manual-first pilot.
- Notifications, public API keys, billing lifecycle, support operations and customer legal documents are not launch-ready.

A limited manual-first pilot can validate the reporting workflow without pretending those capabilities are already available.
