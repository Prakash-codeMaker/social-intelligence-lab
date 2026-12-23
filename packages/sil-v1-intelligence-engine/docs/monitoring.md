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

## Isolated staging scheduler

The staging runner lives at `scripts/monitoring-staging-runner.js` and imports the same deterministic evaluator used by the Agency Desk. It is intentionally separate from the public static demo and production feed ingestion.

- The runner reads only the dedicated `sil_monitoring_staging` schema on the separate `social-intelligence-lab-staging` Neon project.
- The database role is designed to have no superuser, role-management, database-creation, update or delete privileges. Row-level policies restrict it to one staging organization/workspace; it can read saved rules and dataset rows, read prior monitoring event IDs, and insert monitoring events only.
- Startup fails closed unless staging mode is explicitly enabled, the connection host matches the pinned staging host, the database is `neondb`, and the database role is exactly `sil_monitor_runner`.
- The runner supports one explicit timezone allowlist for the staging pilot (`Asia/Kolkata`). The Render cron trigger is scheduled at 03:30 UTC, corresponding to 09:00 Asia/Kolkata. A rule is evaluated only when its saved daily/weekly wall-clock schedule is due.
- Scheduled runs use a per-rule, per-local-date schedule key and a deterministic audit-event ID for run summaries, preventing duplicate completion entries during concurrent/retried executions. Alert IDs use the same deterministic identity contract as the authenticated manual evaluator.
- Staging-only fixture rows carry the reserved `SIL-STAGING-FIXTURE-NOT-REAL` source marker. The production/default evaluator excludes them. They are admitted only when the runner is connected to the pinned staging host using the restricted staging role and the explicit fixture flag is enabled; the audit event records the fixture-evaluation flag/count.
- The runner never collects from social platforms and never connects to the production Neon project. It reads aggregate records only, caps each dataset at 10,000 rows, requires an explicit `internal_analysis`, `monitoring` or `trend_monitoring` permitted-use entry, verifies each row's dataset ID matches the saved rule, and writes append-only run/detection events.
- `--dry-run` validates the connection and rule evaluation without writes. `--force-due` is allowed only in staging and is intended for a controlled manual smoke test, not for the scheduled command.
- The Agency Desk UI is not pointed at this staging schema; this runner validation is separate from the authenticated user-facing browser workflow.
- The staging role and row-level policies have been provisioned and verified: it is login-capable but not superuser, cannot create databases/roles, cannot bypass RLS or replicate, has SELECT on the three staging tables, INSERT only on the staging audit table, and has no UPDATE/DELETE privileges. RLS returns zero rows for a different workspace.
- A restricted-role database smoke test successfully read the four fixture observations and inserted one synthetic detection plus one run-summary event. This validates the database access path, not execution of the Node cron process.

The intended cron configuration is once daily at 09:00 Asia/Kolkata (03:30 UTC) in Render Singapore. **The Render cron service has not yet been created or deployed.** The service-creation request was rejected with HTTP 402 because Render requires billing details before creating cron services. No payment was made and no service or recurring execution is active. Once billing is enabled in Render, create the configured service using the repository, branch, commands and environment variables documented in the runner code. Render cron services have a $1/month minimum plus usage-based runtime charges. Keep this small staging service separate from any production scheduler decision.
