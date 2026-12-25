import { createHash } from "node:crypto";
import { Pool } from "pg";
import { evaluateMonitoringRule } from "./monitoring-engine.js";
import { monitoringScheduleKey, parseMonitoringSchedule } from "./monitoring-schedule.js";

const SCHEMA = "sil_monitoring_staging";
const ALERT_LIMIT = 10000;
const RUNNER_SUBJECT = "sil_monitor_runner";

function required(name, env) {
  const value = String(env[name] ?? "").trim();
  if (!value) throw new Error("Missing required environment variable: " + name);
  return value;
}

function assertUuid(value, name) {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)) {
    throw new Error(name + " must be a UUID.");
  }
}

function dateKeyForTimezone(timezone, now) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit"
  }).formatToParts(now);
  const values = Object.fromEntries(parts.map(part => [part.type, part.value]));
  return values.year + "-" + values.month + "-" + values.day;
}

function deterministicMonitoringEventId(digest) {
  const hex = String(digest).slice(0, 32).split("");
  if (hex.length !== 32 || hex.some(char => !/[0-9a-f]/i.test(char))) {
    throw new Error("Invalid alert fingerprint.");
  }
  hex[12] = "5";
  hex[16] = "89ab"[parseInt(hex[16], 16) & 3];
  const value = hex.join("").toLowerCase();
  return value.slice(0, 8) + "-" + value.slice(8, 12) + "-" + value.slice(12, 16)
    + "-" + value.slice(16, 20) + "-" + value.slice(20);
}

function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

function serializeAlert(alert, rule, report, datasetId) {
  return {
    alert_key: null,
    rule_id: report.report_id,
    rule_name: report.report_name,
    dataset_id: datasetId,
    entity_type: alert.entityType,
    entity_key: alert.entityKey,
    entity_name: alert.entityName,
    platform: alert.platform,
    metric_key: alert.metricKey,
    metric_unit: alert.metricUnit,
    data_scope: alert.dataScope,
    collection_method: alert.collectionMethod,
    baseline_value: alert.baselineValue,
    latest_value: alert.latestValue,
    change_absolute: alert.changeAbsolute,
    change_percent: alert.changePercent,
    threshold_percent: rule.threshold_percent,
    direction: rule.direction,
    signal_band: alert.signalBand,
    confidence: alert.confidence,
    severity: alert.severity,
    threshold_multiple: alert.thresholdMultiple,
    impact_assessment: alert.impactAssessment,
    dimensions: alert.dimensions,
    latest_period: alert.latestPeriod,
    baseline_periods: alert.baselinePeriods,
    reason: alert.reason
  };
}

function getRunOptions(argv, env) {
  const forceDue = argv.includes("--force-due");
  const forceDueOnce = argv.includes("--force-due-once") || env.SIL_MONITORING_FORCE_BOOTSTRAP_ONCE === "true";
  const dryRun = argv.includes("--dry-run");
  if ((forceDue || forceDueOnce) && env.SIL_MONITORING_STAGING_MODE !== "true") {
    throw new Error("Forced evaluation is only permitted in explicit staging mode.");
  }
  return { forceDue, forceDueOnce, dryRun };
}

async function verifyStagingConnection(pool, env) {
  if (env.SIL_MONITORING_STAGING_MODE !== "true") {
    throw new Error("Refusing to run without SIL_MONITORING_STAGING_MODE=true.");
  }
  const url = new URL(required("DATABASE_URL", env));
  const expectedHost = required("SIL_STAGING_DB_HOST", env);
  if (url.hostname !== expectedHost) throw new Error("Database host does not match the configured staging host.");
  const result = await pool.query("SELECT current_user AS current_user, current_database() AS current_database");
  const identity = result.rows[0];
  if (identity.current_user !== RUNNER_SUBJECT || identity.current_database !== required("SIL_STAGING_DB_NAME", env)) {
    throw new Error("Database identity check failed; staging runner role/database required.");
  }
  return { host: url.hostname, role: identity.current_user, database: identity.current_database };
}

export async function runStagingMonitoring({ argv = [], env = process.env, PoolClass = Pool, now = new Date(), logger = console } = {}) {
  const options = getRunOptions(argv, env);
  const databaseUrl = required("DATABASE_URL", env);
  const orgId = required("SIL_STAGING_ORG_ID", env);
  const workspaceId = required("SIL_STAGING_WORKSPACE_ID", env);
  const allowedTimezone = required("SIL_MONITORING_ALLOWED_TIMEZONE", env);
  assertUuid(orgId, "SIL_STAGING_ORG_ID");
  assertUuid(workspaceId, "SIL_STAGING_WORKSPACE_ID");

  const allowStagingFixtures = env.SIL_MONITORING_ALLOW_STAGING_FIXTURES === "true";
  const pool = new PoolClass({
    connectionString: databaseUrl,
    max: 1,
    connectionTimeoutMillis: 12000,
    idleTimeoutMillis: 5000,
    query_timeout: 30000,
    statement_timeout: 25000,
    ssl: { rejectUnauthorized: true }
  });

  try {
    const identity = await verifyStagingConnection(pool, env);
    const reports = await pool.query(
      `SELECT report_id, org_id, workspace_id, report_name, report_config, report_status, schedule_spec
       FROM ${SCHEMA}.saved_reports
       WHERE org_id = $1::uuid AND workspace_id = $2::uuid
         AND report_status = 'scheduled'
         AND report_config->>'schema' = 'sil/monitoring-rule/v1'
       ORDER BY report_id`,
      [orgId, workspaceId]
    );

    let bootstrapAlreadyRun = false;
    if (options.forceDueOnce) {
      const bootstrap = await pool.query(
        `SELECT audit_event_id FROM ${SCHEMA}.audit_events
         WHERE org_id = $1::uuid AND workspace_id = $2::uuid
           AND target_type = 'monitoring_runner'
           AND action = 'monitoring.runner.bootstrap.completed'
         LIMIT 1`,
        [orgId, workspaceId]
      );
      bootstrapAlreadyRun = bootstrap.rowCount > 0;
    }
    const forceDueNow = options.forceDue || (options.forceDueOnce && !bootstrapAlreadyRun);

    const summary = {
      environment: "isolated-staging",
      databaseHost: identity.host,
      databaseRole: identity.role,
      bootstrapForced: forceDueNow,
      rulesFound: reports.rowCount,
      rulesDue: 0,
      rulesSkipped: 0,
      runsWritten: 0,
      alertsWritten: 0,
      alertsWouldWrite: 0,
      alertsDeduplicated: 0,
      runsWouldWrite: 0,
      fixtureRowsEvaluated: 0,
      dryRun: options.dryRun,
      forceDue: options.forceDue
    };

    for (const report of reports.rows) {
      const config = report.report_config?.monitoring_rule;
      if (!config?.enabled || !config?.dataset_id) {
        summary.rulesSkipped += 1;
        continue;
      }

      const schedule = parseMonitoringSchedule(report.schedule_spec);
      if (schedule.timezone !== allowedTimezone || config.timezone !== allowedTimezone) {
        throw new Error("Rule " + report.report_id + " uses a timezone outside the staging allowlist.");
      }
      if (schedule.cadence !== config.cadence) {
        throw new Error("Rule " + report.report_id + " schedule cadence does not match its persisted rule.");
      }
      const scheduleKey = monitoringScheduleKey(report.schedule_spec, now)
        || (forceDueNow ? schedule.cadence + ":" + dateKeyForTimezone(schedule.timezone, now) : null);
      if (!scheduleKey) {
        summary.rulesSkipped += 1;
        continue;
      }

      const priorRun = await pool.query(
        `SELECT audit_event_id FROM ${SCHEMA}.audit_events
         WHERE org_id = $1::uuid AND workspace_id = $2::uuid
           AND target_type = 'monitoring_rule' AND target_id = $3
           AND action = 'monitoring.run.completed'
           AND metadata->>'schedule_key' = $4
         LIMIT 1`,
        [orgId, workspaceId, report.report_id, scheduleKey]
      );
      if (priorRun.rowCount) {
        summary.rulesSkipped += 1;
        continue;
      }

      const data = await pool.query(
        `SELECT dataset_id, entity_type, entity_key, entity_name, platform, metric_key, metric_value,
                metric_unit, period_start::text, period_end::text, sample_size, data_scope,
                collection_method, dimensions, rights_status, permitted_uses, quality_flags,
                raw_content_retained, expires_at, source_reference
         FROM ${SCHEMA}.dataset_records
         WHERE org_id = $1::uuid AND workspace_id = $2::uuid AND dataset_id = $3::uuid
         ORDER BY period_end DESC
         LIMIT $4`,
        [orgId, workspaceId, config.dataset_id, ALERT_LIMIT + 1]
      );
      if (data.rowCount > ALERT_LIMIT) {
        throw new Error("Dataset " + config.dataset_id + " exceeds the 10,000-row safety cap.");
      }

      const fixtureCount = data.rows.filter(row =>
        String(row.source_reference ?? "").startsWith("SIL-STAGING-FIXTURE-NOT-REAL")
      ).length;
      if (fixtureCount && !allowStagingFixtures) {
        throw new Error("Staging fixture rows detected but the explicit fixture-only evaluator flag is disabled.");
      }

      const evaluated = evaluateMonitoringRule({
        rule: config,
        rows: data.rows,
        now,
        allowStagingFixtures
      });
      summary.rulesDue += 1;
      summary.fixtureRowsEvaluated += fixtureCount;

      let newAlerts = 0;
      let deduplicatedAlerts = 0;
      for (const alert of evaluated.alerts) {
        const identityParts = [
          report.report_id, alert.entityType, alert.entityKey, alert.platform, alert.metricKey,
          alert.metricUnit, alert.dataScope, alert.collectionMethod, alert.dimensions,
          config.threshold_percent, config.direction, alert.latestPeriod.start, alert.latestPeriod.end
        ];
        const alertKey = sha256(identityParts.join("|"));
        const alertEventId = deterministicMonitoringEventId(alertKey);
        const payload = serializeAlert(alert, config, report, config.dataset_id);
        payload.alert_key = alertKey;

        if (options.dryRun) {
          newAlerts += 1;
          continue;
        }

        const inserted = await pool.query(
          `INSERT INTO ${SCHEMA}.audit_events
             (audit_event_id, org_id, workspace_id, actor_subject, action, target_type, target_id, metadata)
           VALUES ($1::uuid, $2::uuid, $3::uuid, $4, 'monitoring.alert.detected',
                   'monitoring_alert', $5, $6::jsonb)
           ON CONFLICT (audit_event_id) DO NOTHING
           RETURNING audit_event_id`,
          [alertEventId, orgId, workspaceId, RUNNER_SUBJECT, alertKey,
           JSON.stringify({
             schema: "sil/monitoring-alert/v1",
             runner_schema: "sil/staging-monitor-runner/v1",
             staging_fixture_evaluation: fixtureCount > 0,
             alert: payload
           })]
        );
        if (inserted.rowCount) newAlerts += 1;
        else deduplicatedAlerts += 1;
      }

      if (!options.dryRun) {
        const runFingerprint = sha256([
          "monitoring-run", orgId, workspaceId, report.report_id, scheduleKey
        ].join("|"));
        const runEventId = deterministicMonitoringEventId(runFingerprint);
        const runInsert = await pool.query(
          `INSERT INTO ${SCHEMA}.audit_events
             (audit_event_id, org_id, workspace_id, actor_subject, action, target_type, target_id, metadata)
           VALUES ($1::uuid, $2::uuid, $3::uuid, $4, 'monitoring.run.completed',
                   'monitoring_rule', $5, $6::jsonb)
           ON CONFLICT (audit_event_id) DO NOTHING
           RETURNING audit_event_id`,
          [runEventId, orgId, workspaceId, RUNNER_SUBJECT, report.report_id, JSON.stringify({
            schema: "sil/monitoring-run/v1",
            runner_schema: "sil/staging-monitor-runner/v1",
            rule_name: report.report_name,
            dataset_id: config.dataset_id,
            schedule_key: scheduleKey,
            evaluated_at: evaluated.evaluatedAt,
            series_evaluated: evaluated.totalSeries,
            candidate_alerts: evaluated.triggered,
            new_alerts: newAlerts,
            deduplicated_alerts: deduplicatedAlerts,
            insufficient_series: evaluated.insufficient,
            excluded_rows: evaluated.excludedRows,
            invalid_rows: evaluated.invalidRows,
            periods_required: config.baseline_periods + 1,
            fixture_rows_evaluated: fixtureCount,
            live_collection_performed: false
          })]
        );
        if (runInsert.rowCount) summary.runsWritten += 1;
        else summary.rulesSkipped += 1;
      } else {
        summary.runsWouldWrite += 1;
      }

      if (options.dryRun) summary.alertsWouldWrite += newAlerts;
      else summary.alertsWritten += newAlerts;
      summary.alertsDeduplicated += deduplicatedAlerts;
    }

    if (options.forceDueOnce && !bootstrapAlreadyRun && !options.dryRun) {
      const bootstrapId = deterministicMonitoringEventId(sha256([
        "monitoring-runner-bootstrap", orgId, workspaceId
      ].join("|")));
      await pool.query(
        `INSERT INTO ${SCHEMA}.audit_events
           (audit_event_id, org_id, workspace_id, actor_subject, action, target_type, target_id, metadata)
         VALUES ($1::uuid, $2::uuid, $3::uuid, $4, 'monitoring.runner.bootstrap.completed',
                 'monitoring_runner', 'sil-monitor-runner-bootstrap', $5::jsonb)
         ON CONFLICT (audit_event_id) DO NOTHING`,
        [bootstrapId, orgId, workspaceId, RUNNER_SUBJECT, JSON.stringify({
          schema: "sil/staging-runner-bootstrap/v1",
          completed_at: now.toISOString(),
          purpose: "one-time staging scheduler smoke test"
        })]
      );
    }

    logger.log(JSON.stringify(summary));
    return summary;
  } finally {
    await pool.end();
  }
}


