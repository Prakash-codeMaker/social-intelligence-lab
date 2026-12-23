# SIL isolated monitoring runner — release gate

Last verified: 2026-12-23  
Branch: `feature/sil-v1-intelligence-engine`  
Runner project: `sil-monitoring-staging-runner`  
Vercel project ID: `prj_9lgcMf4so7Q9p6F6PXWmmNuWHF4s`

## Current state

- The runner is a separate Vercel project linked to this repository.
- The project currently has no deployments, no assigned domains and no latest deployment.
- This is a monorepo. The Vercel project must use `monitoring-runner` as its Root Directory so Vercel discovers the runner package manifest, `api/` functions and package-local `vercel.json`. An update request was sent, but the project read-back did not confirm the setting; treat it as an unresolved pre-deploy gate.
- The `feature/sil-v1-intelligence-engine` Preview environment has branch-scoped runner and bridge variables configured. The required names were inspected without decrypting values.
- The runner's database variables are described in Vercel as a restricted read-only monitoring role with audit INSERT only. The bridge uses a separate restricted role for staging saved rules and audit events.
- The runner is locked in code to `sil_monitoring_staging`, the `sil_monitor_runner` database identity, the configured staging host and database, TLS certificate verification, and a 10,000-row evaluation cap.
- Monitoring writes audit events only. The run metadata explicitly records `live_collection_performed: false`; this project has no feed-ingestion route.
- The Vercel team API rejected a deployment attempt with `api-deployments-free-per-day` after more than 100 deployments in the 24-hour allowance. The 24-hour window had not elapsed at the latest check on 2026-12-23; no repeat attempt, quota bypass or billing change was made.

## Deployment boundary

For the next verification, deploy only the exact reviewed feature-branch commit to the **Preview** environment of `sil-monitoring-staging-runner`. The branch-scoped Preview variables already exist.

Do not deploy this work to the customer-facing `social-intelligence-lab` production project. Do not switch the runner to live collection, change database roles, alter production routing, or promote a preview as part of this gate.

Vercel Schedules supports branch-specific Preview schedules. Static schedules are applied at deployment time. The scheduled function uses a private `schedule/v1beta` function target with `handleSchedule`, so it has no public function URL and does not need `CRON_SECRET`. Keep the existing unused `CRON_SECRET` out of the runner code.

## Environment variable names

The branch-scoped Preview environment was inspected with values hidden. Confirm these names remain present before deployment:

**Monitoring runner**
- `DATABASE_URL`
- `SIL_STAGING_DB_HOST`
- `SIL_STAGING_DB_NAME`
- `SIL_STAGING_ORG_ID`
- `SIL_STAGING_WORKSPACE_ID`
- `SIL_MONITORING_ALLOWED_TIMEZONE`
- `SIL_MONITORING_STAGING_MODE`
- `SIL_MONITORING_ALLOW_STAGING_FIXTURES`
- `SIL_MONITORING_FORCE_BOOTSTRAP_ONCE`

**Authenticated staging bridge**
- `SIL_MONITORING_BRIDGE_DATABASE_URL`
- `SIL_MONITORING_BRIDGE_DB_HOST`
- `SIL_MONITORING_BRIDGE_DB_NAME`
- `SIL_SOURCE_DATA_API_URL`

Never copy values, connection strings or tokens into this public repository or CI logs.

The current Preview configuration has staging mode enabled, staging fixtures explicitly permitted, and forced one-time bootstrap disabled. Keep those values unchanged for an ordinary scheduled preview. If a one-time forced smoke test is required, treat it as a separate, approved staging operation and restore the flag immediately afterward.

## Ordered release checks

1. Confirm the project ID and branch above. Confirm the deployment commit is the reviewed PR head, not an older preview commit.
2. Confirm Vercel project Root Directory is exactly `monitoring-runner`. Verify the setting by reading the project back; do not proceed if Vercel does not confirm it.
3. Confirm the 24-hour deployment quota window has cleared. Do not repeatedly retry a `api-deployments-free-per-day` rejection.
4. Deploy a Preview for the branch only. Verify the build is READY and that deployment metadata identifies `feature/sil-v1-intelligence-engine`.
5. Inspect the Schedules view for exactly one schedule named `sil-daily-monitoring`, targeting the private function `api/monitoring-runner`, with `0 10 * * *` in `Asia/Kolkata`.
6. Trigger one controlled staging schedule run from the Vercel Schedules interface when the preview exists. Verify the execution ID, schedule name, scheduled time and function result in execution history and logs.
7. Verify runtime identity checks report only the configured staging host, database and `sil_monitor_runner` role. Stop immediately if any identity differs.
8. Verify a staging run evaluates only records in the selected staging dataset, respects the fixture-only flag, and writes only to the isolated staging audit table.
9. Verify each alert has evidence dimensions, baseline and latest periods, sample-size eligibility and deduplication key. Confirm `live_collection_performed: false`.
10. Verify a repeated delivery or manual replay does not create duplicate alert or run events. The runner uses deterministic event IDs and conflict-safe inserts.
11. Exercise the bridge separately: valid signed-in workspace admin/analyst accepted; viewer denied; foreign origin denied; same idempotency key returns the same request; daily per-user cap enforced; status restricted to the requester and source workspace.
12. Leave the customer-facing app, production database and live social ingestion untouched.

## Failure and replay policy

A private function schedule does not automatically retry failed executions. A thrown handler error appears as a failed execution; Vercel's current Schedules documentation says function targets do not retry. The runner is designed for safe manual replay: alert and run event IDs are deterministic and inserts use `ON CONFLICT DO NOTHING`.

Before replaying a failure:
- Inspect the failed execution and database audit events.
- Confirm whether alert inserts or the completed-run event were already committed.
- Re-run only after confirming the same schedule key and deterministic IDs will be reused.
- Do not reset or delete audit events to force a replay.

If automatic retries become a requirement, evaluate moving the task to a Vercel Queue target rather than assuming private function schedules retry.

## Schedule timing notes

The platform schedule is daily at 10:00 Asia/Kolkata. It checks each saved rule against the rule's own daily or weekly 09:00 Asia/Kolkata due time. On the Hobby plan, Schedules uses a 15-minute jitter window; execution is not guaranteed at the exact minute. This delay is acceptable for the current daily monitoring workflow.

## CI evidence

Latest code-validated branch head: `8604800c44a950279c6f95147431abf2e7550e16` (2026-12-23).

- Push workflow run [#51258210589](https://github.com/Prakash-codeMaker/social-intelligence-lab/actions/runs/51258210589) passed.
- Pull-request workflow run [#51258217397](https://github.com/Prakash-codeMaker/social-intelligence-lab/actions/runs/51258217397) passed.
- Standalone runner integration tests: **25 passed, 0 failed**.
- Intelligence engine and workflow tests: **139 passed, 0 failed**.
- Agency Desk JavaScript syntax checks and the synthetic demo passed.
- The Agency Desk onboarding now uses five milestones. It does not reach 100% when a report brief is merely saved; it requires a current analyst approval linked to a generated Evidence Passport. Later reviews, imports and report/dataset edits invalidate that milestone until the current evidence is reviewed and regenerated.
- Regression tests cover stale approvals, changed evidence, incomplete report generations and ensuring monitoring rules do not count as customer report briefs.
- Source and protected-preview copies of `agency.js` and `client-workflow.js` are synchronized and checked by CI.

These checks validate code paths and synthetic fixtures. They do **not** constitute an authenticated customer journey, manual browser QA, a live Vercel schedule execution, or a deployed staging verification.

## Preview alignment and remaining gates

The last Vercel deployment-history audit on 2026-12-23 found:
- Agency Desk UI Preview `sil-agency-ui-preview`: READY at commit `e79fa16d6b0f9d1a13cfa29fece40e5c92c50fd6`.
- Staging API Preview `social-intelligence-lab-staging-api`: READY at commit `0cfc4f65c58745fa49b42c17acbf2ae39cf86f6f`.
- Current reviewed branch head: `8604800c44a950279c6f95147431abf2e7550e16`.
- The UI and API previews are therefore not commit-aligned with each other or the current branch head.
- Dedicated runner project `sil-monitoring-staging-runner`: zero deployments, no latest deployment and no assigned domain.

The Vercel free-deploys-per-day rejection window and unconfirmed runner Root Directory remain separate pre-deploy blockers. Do not claim the staging scheduler or end-to-end customer pilot is live until a reviewed branch Preview is deployed, the UI/API commits match, authenticated workflow tests pass, and the runner's separate gate is completed.

## References

- Vercel handling scheduled runs: https://vercel.com/docs/schedules/handle-runs
- Vercel schedule configuration: https://vercel.com/docs/schedules/configuration
