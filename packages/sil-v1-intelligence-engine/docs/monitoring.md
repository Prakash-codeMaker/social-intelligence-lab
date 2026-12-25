# Persistent Intelligence Monitoring

## What this branch adds

The authenticated Agency Desk now has a Monitoring workspace backed by the existing tenant-scoped SIL schema.

- Monitoring rules are stored as `sil.saved_reports` records with `report_config.schema = sil/monitoring-rule/v1`. They are filtered out of the client report-delivery list.
- Rule runs are recorded as `monitoring.run.completed` events in `sil.audit_events`.
- A threshold crossing is appended as `monitoring.alert.detected`; analyst review and resolution are separate append-only events.
- Every rule and event query is scoped by both `org_id` and `workspace_id`. The authenticated Neon session and existing row-level security remain the access boundary.
- A deterministic alert UUID is derived from the rule, exact series dimensions, threshold, direction and latest reporting period. The database primary key makes the detection insert idempotent under a retry or concurrent duplicate run.
- Pausing a rule archives its saved-report row; resuming restores its manual or scheduled-intent status.

No new table, role, production ingestion switch or schema migration is introduced.

## Evaluation method

Each rule selects a dataset, metric, optional exact entity filter, movement threshold, direction, baseline-period count, minimum sample-size floor and intended cadence.

The evaluator builds separate time series by:

- entity type and entity key/name;
- platform;
- metric key and unit;
- data scope;
- collection method; and
- canonicalized dimensions.

Within one exact series, values for the same period are averaged. The baseline is the median of the immediately preceding configured number of periods, compared with the latest period. A rule triggers only when the absolute percentage movement crosses its configured threshold and matches its direction.

A series is marked insufficient or not evaluable when it lacks enough periods, the baseline is zero, or any baseline/latest period misses the sample-size floor. Missing periods are never filled with zero.

## Evidence and policy exclusions

The evaluator excludes rows that:

- are marked `synthetic_demo_only` or use the reserved synthetic fixture reference;
- have rights status other than `authorized` or `customer_owned`;
- retain raw content;
- have an expired `expires_at` timestamp; or
- carry a blocking quality flag such as `policy_hold`, `unverified_source`, `source_unavailable`, `invalid_metric` or `incomplete_record`.

The UI displays threshold crossings as candidates for analyst investigation, not proven anomalies, causality or business impact. It does not infer market share, demand, sentiment or revenue.

## Scheduling status

`manual`, `daily` and `weekly` cadence preferences can be saved with a workspace rule. **Only manual Run check now is currently active.** Daily and weekly are stored as scheduling intent; no background scheduler, service credential or cron trigger is connected yet. The UI labels those rules "Cadence saved · runner pending" and explicitly avoids implying an automatic run.

This separation is intentional: enabling scheduled execution requires a dedicated staging runner with a least-privilege database role, a verified schedule/timezone implementation, replay/idempotency checks, and operational monitoring. Do not attach it to the production ingestion cron or turn on live connectors as part of this feature.

## Limits and follow-up

- Manual evaluation caps retrieval at 10,000 dataset rows and fails closed if the dataset is truncated.
- This V1 does not send email, Slack or push notifications.
- Analyst review/resolution notes, assignments and outcome measurements are append-only audit events. The latest status, assigned analyst and outcome are derived from the event stream.
- Assignments are accepted only for a subject present in the authenticated workspace-scoped `workspace_members` query; the assignee role and subject are retained in the event metadata.
- Outcome feedback uses the shared validated before/after measurement contract (`achieved`, `partially_achieved`, `not_achieved`, `inconclusive`). It stores the measured metric, baseline/current values, measurement date and analyst notes. The UI explicitly says this is reported feedback, not causal attribution.
- Alert severity is currently represented by movement bands (`threshold_crossed` / `large_movement`) relative to the configured threshold. It is not a prediction of financial or operational impact.
- Automatic evaluation and production rollout remain subsequent milestones. Analyst assignment and structured outcome feedback are implemented as append-only events, with membership validation and latest-state reconstruction covered by automated tests.

## Validation

Automated tests cover rule validation, baseline calculations, direction filters, insufficient periods, sample-size floors, exact series partitioning, dimension isolation, rights/synthetic/expiry/raw-content exclusions, malformed numeric values, tenant-scoped persistence contract, audit event types and idempotent alert identity.

## Authenticated workspace-to-staging bridge

The Agency Desk includes an explicit **Isolated staging handoff** form. It is a test harness only, not a customer-rule deployment workflow.

- The browser obtains the current Neon Auth session token and submits only the selected source `org_id`, `workspace_id`, an idempotency UUID, a human-entered test label, threshold settings and daily/weekly cadence. It never sends dataset IDs, client names, observation rows or saved production rule JSON.
- The API is `/api/monitoring-bridge` in the standalone `sil-monitoring-staging-runner` Vercel project. The browser switch `MONITORING_BRIDGE_ENABLED` remains false until the service is deployed and its authenticated smoke test succeeds.
- The bridge requires HTTPS requests from the approved Agency Desk preview origins, JSON POST bodies capped at 8 KiB, an unexpired authenticated Neon JWT and a workspace membership verified by querying the source Neon Data API with that exact bearer token and the `Accept-Profile: sil` header.
- Only `workspace_admin` and `analyst` workspace members can submit or view requests. The same JWT and membership check run on status reads; a request is visible only to its originating subject and exact source org/workspace pair.
- The backend ignores any caller-supplied dataset or metric and always binds the rule to the one synthetic fixture dataset and `post_views` metric. It forces `Asia/Kolkata` schedule expressions. The bridge enforces a maximum of 10 requests per user per 24 hours and uses a transaction-scoped advisory lock plus a unique requester/idempotency index to make retries safe.
- The dedicated `sil_monitor_bridge` PostgreSQL role is distinct from `sil_monitor_runner`. It can SELECT/INSERT only on `saved_reports` and `audit_events` in `sil_monitoring_staging`. RLS pins both tables to the fixed fixture workspace. Its report insert policy further pins the dataset, metric, cadence, schedule, threshold range, baseline-period range and minimum-sample-size range. It has no access to `dataset_records`, and no UPDATE/DELETE privileges.
- The source `sil.workspace_members.member_role` check constraint currently allows `workspace_admin`, `analyst`, `editor` and `viewer`; the bridge intentionally allows only the first two. The exact subject, organization and workspace are checked through the source Data API using the caller's token.
- A live database policy smoke test connected as `sil_monitor_bridge`, inserted a valid synthetic staging rule and matching bridge audit event, read both back under the restricted role, then rolled back to a savepoint. A follow-up owner query confirmed zero residual rows.
- Bridge audit events are append-only and record the requester subject, source workspace IDs, staging request ID and synthetic dataset marker. No actual source observation or client content crosses the boundary.
- The GET status endpoint returns only the request's schedule, run summaries and synthetic alerts after rechecking the same caller membership and request ownership.
- Both the runner and bridge database URLs are separate encrypted project environment variables. The bridge role's database password is never exposed to the browser.

**Deployment status:** the bridge code, database role, RLS policies and encrypted preview/production environment variables are configured on the separate Vercel project. The Agency Desk submit button remains disabled. The bridge has not been live-tested because the scheduler project still has no deployment; Vercel previously rejected deployment attempts after the team exceeded its daily deployment quota. Do not set `MONITORING_BRIDGE_ENABLED=true` until a deployment exists, the admin/analyst and viewer paths are verified against the live Neon Data API, and request creation/status is tested end-to-end.

## Isolated staging scheduler

The staging runner lives in `monitoring-runner/` as a standalone Vercel project and imports the same deterministic evaluator as the Agency Desk. The CLI version at `packages/sil-v1-intelligence-engine/scripts/monitoring-staging-runner.js` remains available for controlled local smoke tests.

- The runner reads only the dedicated `sil_monitoring_staging` schema on the separate `social-intelligence-lab-staging` Neon project.
- The database role is non-admin and schema-scoped. RLS restricts it to one staging organization/workspace; it can read saved rules and dataset rows, read prior monitoring event IDs, and insert monitoring events only.
- Startup fails closed unless staging mode is explicitly enabled, the connection host matches the pinned staging host, the database name matches the staging database, and the database role is exactly `sil_monitor_runner`.
- The Vercel function runs in Singapore (`sin1`) to stay close to the staging Neon region, with a 300-second function timeout.
- Vercel Schedules calls a **private function target** (not a public HTTP route). The function uses `@vercel/schedules` `handleSchedule`, so only Vercel's scheduler can invoke it; no public route or `CRON_SECRET` is required.
- The schedule is daily at 10:00 `Asia/Kolkata`. This is intentionally after the default 09:00 rule time so the 15-minute Hobby jitter window cannot run the check before a daily rule becomes due. A rule is evaluated only when its saved daily/weekly wall-clock schedule is due.
- Scheduled runs use a per-rule, per-local-date schedule key and deterministic audit-event IDs for alert detections, run summaries and one-time bootstrap, preventing duplicate events during concurrent/retried deliveries.
- Staging-only fixture rows carry the reserved `SIL-STAGING-FIXTURE-NOT-REAL` source marker. The normal evaluator excludes them. They are admitted only after the runner verifies the pinned staging host, restricted role and explicit fixture flag; the audit event records fixture evaluation.
- The runner never collects from social platforms and never connects to the production Neon project. It reads aggregate records only, caps each dataset at 10,000 rows, requires an explicit `internal_analysis`, `monitoring` or `trend_monitoring` permitted-use entry, verifies each row belongs to the rule's selected dataset, and writes append-only run/detection events.
- `--dry-run` validates connection and evaluation without writes. `--force-due` and the one-time bootstrap are allowed only in explicit staging mode.
- The Agency Desk UI includes a separate staging handoff panel designed to submit only an explicit synthetic test request through the authenticated bridge. Its submit control remains disabled until the separate Vercel runner project is deployed. Normal customer monitoring rules and datasets remain in their existing authenticated workspace and are not copied into staging.
- The authenticated staging bridge in `monitoring-runner/api/monitoring-bridge.js` and `lib/monitoring-bridge.js` performs workspace membership verification using the user's signed Neon JWT, accepts only fixed synthetic watch rules and exposes a user-scoped status endpoint. The Agency Desk panel is visible in source; its submit control remains disabled until the separate Vercel runner project has a successful deployment.
- The runner role `sil_monitor_runner` is non-admin and RLS-scoped to the staging workspace. It can SELECT the saved rule, aggregate fixture records and audit events, and INSERT only detections, run summaries and bootstrap events; it cannot UPDATE or DELETE.
- The bridge role `sil_monitor_bridge` is separately provisioned. It can SELECT/INSERT only the staging `saved_reports` and `audit_events` tables; it has **no privileges at all on `dataset_records`**, no UPDATE/DELETE, no role/database creation and no RLS bypass. RLS pins all reads/writes to the fixed staging organization/workspace and validates that inserts are authenticated-bridge synthetic rules or bridge audit events.
- The bridge verifies the caller's Neon JWT by querying the existing `sil.workspace_members` Data API endpoint with the supplied bearer JWT and `Accept-Profile: sil`; the Data API validates the token and applies the source workspace's RLS policies. Only `workspace_admin` and `analyst` roles can submit. It never accepts a customer dataset ID; the server fixes the target dataset and metric to the fabricated staging fixture set.
- Requests are bounded to 10 per user per 24 hours, use a requester/idempotency-key unique index plus a per-requester advisory transaction lock, and are stored with source org/workspace IDs and requester subject. No source records or customer dataset contents are copied.
- Actual bridge-role policy smoke test succeeded inside a transaction: it inserted a synthetic staging rule and bridge audit event, read the row back under RLS, then rolled the savepoint back. The final privilege check verified SELECT/INSERT only on saved rules and audit events and zero privileges on dataset records; no smoke rows remain.
- The restricted runner role and row-level policies are provisioned and verified: no superuser, database/role creation, RLS bypass or replication; SELECT on the three staging tables; INSERT only on the staging audit table; no UPDATE/DELETE. RLS returns zero rows for another workspace.
- A restricted-role database smoke test read the four fixture observations and inserted a synthetic detection plus a run-summary event. This verifies database access, not yet a complete scheduled execution.

The scheduler project `sil-monitoring-staging-runner` has been created separately from the Agency Desk and feed-ingestion projects, and its encrypted staging-only environment variables are configured. **It is not deployed and no schedule is active yet.** Vercel rejected a feature-branch preview deployment because the team's daily deployment quota (>100 deployments per 24 hours) has been exhausted. Once the quota resets, deploy the exact feature branch commit as a production deployment of this isolated scheduler project only; this is necessary because Vercel Schedules register on production deployments. The Vercel Hobby plan supports schedules with a 15-minute jitter window; function execution uses the project's normal Vercel resource limits. See Vercel's [Schedules configuration](https://vercel.com/docs/schedules/configuration) and [private function target documentation](https://vercel.com/docs/schedules/handle-runs).
