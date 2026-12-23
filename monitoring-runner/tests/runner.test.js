import test from "node:test";
import assert from "node:assert/strict";
import { runStagingMonitoring } from "../lib/runner.js";

const ORG = "a1111111-1111-4111-8111-111111111111";
const WORKSPACE = "b2222222-2222-4222-8222-222222222222";
const DATASET = "c3333333-3333-4333-8333-333333333333";
const REPORT = "d4444444-4444-4444-8444-444444444444";
const HOST = "staging-neon.example.test";

const report = {
  report_id: REPORT,
  org_id: ORG,
  workspace_id: WORKSPACE,
  report_name: "staging fixture watch",
  report_status: "scheduled",
  schedule_spec: "daily@09:00 Asia/Kolkata",
  report_config: {
    schema: "sil/monitoring-rule/v1",
    monitoring_rule: {
      dataset_id: DATASET,
      metric_key: "post_views",
      threshold_percent: 20,
      direction: "either",
      baseline_periods: 3,
      minimum_sample_size: 30,
      entity_filter: "",
      enabled: true,
      cadence: "daily",
      timezone: "Asia/Kolkata"
    }
  }
};

const observations = [
  ["2026-12-01", 100],
  ["2026-12-08", 105],
  ["2026-12-15", 95],
  ["2026-12-22", 130]
].map(([day, value]) => ({
  dataset_id: DATASET,
  entity_type: "brand",
  entity_key: "fixture-brand",
  entity_name: "Synthetic Staging Brand",
  platform: "instagram",
  metric_key: "post_views",
  metric_value: value,
  metric_unit: "views",
  period_start: day,
  period_end: day,
  sample_size: 100,
  data_scope: "complete_aggregate",
  collection_method: "customer_upload",
  dimensions: {},
  rights_status: "customer_owned",
  permitted_uses: ["internal_analysis"],
  quality_flags: [],
  raw_content_retained: false,
  expires_at: null,
  source_reference: "SIL-STAGING-FIXTURE-NOT-REAL:" + day
}));

function readJsonParameter(value, label, params) {
  if (typeof value !== "string") {
    throw new Error(label + " metadata parameter missing; params=" + JSON.stringify(params));
  }
  return JSON.parse(value);
}

function makeFakePoolClass(state) {
  return class FakePool {
    constructor(options) {
      this.options = options;
      this.ended = false;
      state.poolCount += 1;
      state.lastPoolOptions = options;
    }

    async query(sql, params = []) {
      state.queries.push(sql);
      if (sql.includes("SELECT current_user AS current_user")) {
        return { rows: [{ current_user: "sil_monitor_runner", current_database: "social_intelligence" }], rowCount: 1 };
      }
      if (sql.includes("FROM sil_monitoring_staging.saved_reports")) {
        return { rows: [report], rowCount: 1 };
      }
      if (sql.includes("target_type = 'monitoring_runner'")) {
        const rows = state.events.filter(event => event.action === "monitoring.runner.bootstrap.completed");
        return { rows, rowCount: rows.length };
      }
      if (sql.includes("metadata->>'schedule_key'")) {
        const rows = state.events.filter(event =>
          event.action === "monitoring.run.completed" &&
          event.metadata.schedule_key === params[3]
        );
        return { rows, rowCount: rows.length };
      }
      if (sql.includes("FROM sil_monitoring_staging.dataset_records")) {
        return { rows: observations, rowCount: observations.length };
      }
      if (sql.includes("monitoring.alert.detected")) {
        const [eventId, orgId, workspaceId, actor, targetId, metadata] = params;
        if (state.events.some(event => event.audit_event_id === eventId)) return { rows: [], rowCount: 0 };
        state.events.push({
          audit_event_id: eventId, org_id: orgId, workspace_id: workspaceId, actor_subject: actor,
          action: "monitoring.alert.detected", target_type: "monitoring_alert",
          target_id: targetId, metadata: readJsonParameter(metadata, "alert", params)
        });
        return { rows: [{ audit_event_id: eventId }], rowCount: 1 };
      }
      if (sql.includes("monitoring.run.completed")) {
        const [eventId, orgId, workspaceId, actor, targetId, metadata] = params;
        if (state.events.some(event => event.audit_event_id === eventId)) return { rows: [], rowCount: 0 };
        state.events.push({
          audit_event_id: eventId, org_id: orgId, workspace_id: workspaceId, actor_subject: actor,
          action: "monitoring.run.completed", target_type: "monitoring_rule",
          target_id: targetId, metadata: readJsonParameter(metadata, "run", params)
        });
        return { rows: [{ audit_event_id: eventId }], rowCount: 1 };
      }
      if (sql.includes("monitoring.runner.bootstrap.completed")) {
        const [eventId, orgId, workspaceId, actor, metadata] = params;
        if (state.events.some(event => event.audit_event_id === eventId)) return { rows: [], rowCount: 0 };
        state.events.push({
          audit_event_id: eventId, org_id: orgId, workspace_id: workspaceId, actor_subject: actor,
          action: "monitoring.runner.bootstrap.completed", target_type: "monitoring_runner",
          target_id: "sil-monitor-runner-bootstrap", metadata: readJsonParameter(metadata, "bootstrap", params)
        });
        return { rows: [], rowCount: 1 };
      }
      throw new Error("Unexpected SQL query in runner integration test: " + sql.slice(0, 100));
    }

    async end() {
      this.ended = true;
      state.endCount += 1;
    }
  };
}

function testEnvironment(overrides = {}) {
  return {
    DATABASE_URL: "postgresql://sil_monitor_runner:fake@"+HOST+"/social_intelligence?sslmode=require",
    SIL_STAGING_DB_HOST: HOST,
    SIL_STAGING_DB_NAME: "social_intelligence",
    SIL_STAGING_ORG_ID: ORG,
    SIL_STAGING_WORKSPACE_ID: WORKSPACE,
    SIL_MONITORING_ALLOWED_TIMEZONE: "Asia/Kolkata",
    SIL_MONITORING_STAGING_MODE: "true",
    SIL_MONITORING_ALLOW_STAGING_FIXTURES: "true",
    SIL_MONITORING_FORCE_BOOTSTRAP_ONCE: "true",
    ...overrides
  };
}

test("staging runner executes an authorized fixture rule and writes idempotent alert, run and bootstrap events", async () => {
  const state = { events: [], queries: [], poolCount: 0, endCount: 0 };
  const PoolClass = makeFakePoolClass(state);
  const logger = { log() {} };
  const first = await runStagingMonitoring({
    env: testEnvironment(),
    PoolClass,
    now: new Date("2026-12-23T04:45:00.000Z"),
    logger
  });

  assert.equal(first.environment, "isolated-staging");
  assert.equal(first.rulesFound, 1);
  assert.equal(first.rulesDue, 1);
  assert.equal(first.fixtureRowsEvaluated, 4);
  assert.equal(first.alertsWritten, 1);
  assert.equal(first.runsWritten, 1);
  assert.equal(state.events.filter(event => event.action === "monitoring.alert.detected").length, 1);
  assert.equal(state.events.filter(event => event.action === "monitoring.run.completed").length, 1);
  assert.equal(state.events.filter(event => event.action === "monitoring.runner.bootstrap.completed").length, 1);
  assert.equal(state.events[0].metadata.alert.change_percent, 30);
  assert.equal(state.lastPoolOptions.max, 1);
  assert.equal(state.lastPoolOptions.ssl.rejectUnauthorized, true);

  const second = await runStagingMonitoring({
    env: testEnvironment(),
    PoolClass,
    now: new Date("2026-12-23T05:01:00.000Z"),
    logger
  });

  assert.equal(second.rulesDue, 0);
  assert.equal(second.rulesSkipped, 1);
  assert.equal(state.events.filter(event => event.action === "monitoring.alert.detected").length, 1);
  assert.equal(state.events.filter(event => event.action === "monitoring.run.completed").length, 1);
  assert.equal(state.events.filter(event => event.action === "monitoring.runner.bootstrap.completed").length, 1);
  assert.equal(state.poolCount, 2);
  assert.equal(state.endCount, 2);
});

test("staging runner refuses an unexpected database hostname and still closes the pool", async () => {
  const state = { events: [], queries: [], poolCount: 0, endCount: 0 };
  const PoolClass = makeFakePoolClass(state);
  await assert.rejects(
    runStagingMonitoring({
      env: testEnvironment({ SIL_STAGING_DB_HOST: "wrong-host.example.test" }),
      PoolClass,
      now: new Date("2026-12-23T04:45:00.000Z"),
      logger: { log() {} }
    }),
    /Database host does not match/
  );
  assert.equal(state.queries.length, 0);
  assert.equal(state.endCount, 1);
});
