import test from "node:test";
import assert from "node:assert/strict";
import { runStagingMonitoring } from "../lib/runner.js";
import { createMonitoringBridgeHandler } from "../lib/monitoring-bridge.js";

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
  assert.equal(state.lastPoolOptions.query_timeout, 30000);
  assert.equal(state.lastPoolOptions.statement_timeout, 25000);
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

const BRIDGE_ORG = "11111111-1111-4111-8111-111111111111";
const BRIDGE_WORKSPACE = "22222222-2222-4222-8222-222222222222";
const BRIDGE_USER = "33333333-3333-4333-8333-333333333333";
const BRIDGE_KEY = "44444444-4444-4444-8444-444444444444";
const BRIDGE_ORIGIN = "https://sil-agency-ui-preview.vercel.app";
const BRIDGE_STAGING_ORG = "a1111111-1111-4111-8111-111111111111";
const BRIDGE_STAGING_WORKSPACE = "b2222222-2222-4222-8222-222222222222";
const BRIDGE_DATASET = "c3333333-3333-4333-8333-333333333333";

function bridgeToken({ sub = BRIDGE_USER, role = "authenticated", exp = 4102444800 } = {}) {
  return "eyJhbGciOiJub25lIn0." + Buffer.from(JSON.stringify({ sub, role, exp })).toString("base64url") + ".sig";
}

function bridgeResponse() {
  return {
    statusCode: 200, headers: {}, body: null,
    setHeader(name, value) { this.headers[name.toLowerCase()] = value; return this; },
    status(value) { this.statusCode = value; return this; },
    json(value) { this.body = value; return this; },
    end() { this.ended = true; return this; }
  };
}

function bridgeFetch(role = "workspace_admin", subject = BRIDGE_USER) {
  return async (url, options) => {
    const parsed = new URL(url);
    assert.equal(parsed.pathname, "/social_intelligence/rest/v1/workspace_members");
    assert.equal(parsed.searchParams.get("org_id"), "eq." + BRIDGE_ORG);
    assert.equal(parsed.searchParams.get("workspace_id"), "eq." + BRIDGE_WORKSPACE);
    assert.equal(parsed.searchParams.get("user_subject"), "eq." + subject);
    assert.equal(options.headers["Accept-Profile"], "sil");
    assert.match(options.headers.Authorization, /^Bearer /);
    assert.ok(options.signal instanceof AbortSignal);
    assert.equal(options.signal.aborted, false);
    return {
      ok: true, status: 200,
      async json() {
        return role ? [{ user_subject: subject, member_role: role, org_id: BRIDGE_ORG, workspace_id: BRIDGE_WORKSPACE }] : [];
      }
    };
  };
}

function bridgePool(state) {
  return class FakeBridgePool {
    constructor(options) { state.poolOptions = options; state.poolCount = (state.poolCount || 0) + 1; }
    async query(sql, params = []) {
      state.queries.push(sql);
      if (sql.includes("SELECT current_user AS current_user")) {
        return { rows: [{ current_user: "sil_monitor_bridge", current_database: "social_intelligence" }], rowCount: 1 };
      }
      if (sql === "BEGIN" || sql === "COMMIT" || sql === "ROLLBACK" || sql.includes("pg_advisory_xact_lock")) {
        return { rows: [], rowCount: 0 };
      }
      if (sql.includes("SELECT report_id, report_name, report_status, schedule_spec, created_at")) {
        const [, , requester, key] = params;
        const row = state.reports.find(item => item.config.requester_subject === requester && item.config.idempotency_key === key);
        return { rows: row ? [{ report_id: row.report_id, report_name: row.report_name, report_status: row.report_status, schedule_spec: row.schedule_spec, created_at: row.created_at }] : [], rowCount: row ? 1 : 0 };
      }
      if (sql.includes("SELECT count(*)::int AS request_count")) {
        return { rows: [{ request_count: state.reports.length }], rowCount: 1 };
      }
      if (sql.includes("INSERT INTO sil_monitoring_staging.saved_reports")) {
        const [reportId, orgId, workspaceId, name, configText, schedule] = params;
        const config = JSON.parse(configText);
        const row = { report_id: reportId, org_id: orgId, workspace_id: workspaceId, report_name: name,
          report_status: "scheduled", schedule_spec: schedule, config, created_at: "2026-12-23T04:45:00.000Z" };
        state.reports.push(row);
        return { rows: [{ report_id: reportId, report_name: name, report_status: "scheduled", schedule_spec: schedule, created_at: row.created_at }], rowCount: 1 };
      }
      if (sql.includes("INSERT INTO sil_monitoring_staging.audit_events")) {
        const [eventId, orgId, workspaceId, actor, targetId, metadataText] = params;
        state.events.push({ audit_event_id: eventId, org_id: orgId, workspace_id: workspaceId, actor_subject: actor,
          action: "monitoring.bridge.rule.created", target_type: "monitoring_rule", target_id: targetId, metadata: JSON.parse(metadataText) });
        return { rows: [{ audit_event_id: eventId }], rowCount: 1 };
      }
      if (sql.includes("SELECT report_id, report_name, report_status, schedule_spec, report_config, created_at")) {
        const [, , requestId] = params;
        const row = state.reports.find(item => item.report_id === requestId);
        return { rows: row ? [{ report_id: row.report_id, report_name: row.report_name, report_status: row.report_status,
          schedule_spec: row.schedule_spec, report_config: row.config, created_at: row.created_at }] : [], rowCount: row ? 1 : 0 };
      }
      if (sql.includes("target_type = 'monitoring_alert'") || sql.includes("target_type = 'monitoring_rule'")) {
        return { rows: [], rowCount: 0 };
      }
      throw new Error("Unexpected bridge test SQL: " + sql.slice(0, 150));
    }
    async end() { state.endCount = (state.endCount || 0) + 1; }
  };
}

function bridgeRequest(method = "POST", body = {}, query = {}, token = bridgeToken()) {
  return {
    method, body, query,
    headers: {
      origin: BRIDGE_ORIGIN,
      authorization: "Bearer " + token,
      "content-type": "application/json"
    }
  };
}

function bridgeEnvironment() {
  return {
    SIL_MONITORING_STAGING_MODE: "true",
    SIL_MONITORING_BRIDGE_DATABASE_URL: "postgresql://sil_monitor_bridge:fake@staging-neon.example.test/social_intelligence?sslmode=require",
    SIL_MONITORING_BRIDGE_DB_HOST: "staging-neon.example.test",
    SIL_MONITORING_BRIDGE_DB_NAME: "social_intelligence",
    SIL_SOURCE_DATA_API_URL: "https://data.example.test/social_intelligence/rest/v1"
  };
}

const bridgeBody = () => ({
  org_id: BRIDGE_ORG, workspace_id: BRIDGE_WORKSPACE, idempotency_key: BRIDGE_KEY,
  rule_name: "Synthetic trend watch", threshold_percent: 20, direction: "either",
  baseline_periods: 3, minimum_sample_size: 30, cadence: "daily",
  dataset_id: "caller-selected-dataset-is-ignored"
});

test("authenticated workspace admin can create only a synthetic staging request", async () => {
  const state = { reports: [], events: [], queries: [] };
  const handler = createMonitoringBridgeHandler({
    env: bridgeEnvironment(), PoolClass: bridgePool(state), fetchImpl: bridgeFetch(),
    now: () => new Date("2026-12-23T04:45:00.000Z")
  });
  const response = bridgeResponse();
  await handler(bridgeRequest("POST", bridgeBody()), response);
  assert.equal(response.statusCode, 202);
  assert.equal(response.body.dataset, "synthetic staging observations only");
  assert.equal(response.body.schedule, "daily@09:00 Asia/Kolkata");
  assert.equal(state.reports.length, 1);
  assert.equal(state.reports[0].org_id, BRIDGE_STAGING_ORG);
  assert.equal(state.reports[0].workspace_id, BRIDGE_STAGING_WORKSPACE);
  assert.equal(state.reports[0].config.monitoring_rule.dataset_id, BRIDGE_DATASET);
  assert.equal(state.reports[0].config.monitoring_rule.metric_key, "post_views");
  assert.equal(state.reports[0].config.requester_subject, BRIDGE_USER);
  assert.equal(state.events.length, 1);
  assert.equal(state.poolOptions.max, 1);
  assert.equal(state.poolOptions.query_timeout, 8000);
  assert.equal(state.poolOptions.statement_timeout, 7000);
  assert.equal(state.poolOptions.ssl.rejectUnauthorized, true);
  assert.equal(state.endCount, 1);
});

test("same idempotency key returns the same staging request without creating another report", async () => {
  const state = { reports: [], events: [], queries: [] };
  const handler = createMonitoringBridgeHandler({
    env: bridgeEnvironment(), PoolClass: bridgePool(state), fetchImpl: bridgeFetch()
  });
  const first = bridgeResponse();
  const second = bridgeResponse();
  await handler(bridgeRequest("POST", bridgeBody()), first);
  await handler(bridgeRequest("POST", bridgeBody()), second);
  assert.equal(first.body.request_id, second.body.request_id);
  assert.equal(second.body.idempotent_replay, true);
  assert.equal(state.reports.length, 1);
  assert.equal(state.events.length, 1);
});

test("workspace viewers cannot create staging monitoring rules", async () => {
  const state = { reports: [], events: [], queries: [] };
  const handler = createMonitoringBridgeHandler({
    env: bridgeEnvironment(), PoolClass: bridgePool(state), fetchImpl: bridgeFetch("client_viewer")
  });
  const response = bridgeResponse();
  await handler(bridgeRequest("POST", bridgeBody()), response);
  assert.equal(response.statusCode, 403);
  assert.equal(state.poolCount || 0, 0);
});

test("malformed or non-authenticated JWTs are rejected before database access", async () => {
  const state = { reports: [], events: [], queries: [] };
  const handler = createMonitoringBridgeHandler({
    env: bridgeEnvironment(), PoolClass: bridgePool(state), fetchImpl: bridgeFetch()
  });
  const response = bridgeResponse();
  await handler(bridgeRequest("POST", bridgeBody(), {}, bridgeToken({ role: "anonymous" })), response);
  assert.equal(response.statusCode, 401);
  assert.equal(state.poolCount || 0, 0);
});

test("the bridge rejects untrusted origins and non-JSON posts", async () => {
  const state = { reports: [], events: [], queries: [] };
  const handler = createMonitoringBridgeHandler({
    env: bridgeEnvironment(), PoolClass: bridgePool(state), fetchImpl: bridgeFetch()
  });
  const originFailure = bridgeResponse();
  const evil = bridgeRequest("OPTIONS");
  evil.headers.origin = "https://attacker.example";
  await handler(evil, originFailure);
  assert.equal(originFailure.statusCode, 403);
  const mediaFailure = bridgeResponse();
  const nonJson = bridgeRequest("POST", bridgeBody());
  nonJson.headers["content-type"] = "text/plain";
  await handler(nonJson, mediaFailure);
  assert.equal(mediaFailure.statusCode, 415);
  assert.equal(state.poolCount || 0, 0);
});

test("request status is visible only to the authenticated creator and source workspace", async () => {
  const state = { reports: [], events: [], queries: [] };
  const handler = createMonitoringBridgeHandler({
    env: bridgeEnvironment(), PoolClass: bridgePool(state), fetchImpl: bridgeFetch()
  });
  const created = bridgeResponse();
  await handler(bridgeRequest("POST", bridgeBody()), created);
  const status = bridgeResponse();
  await handler(bridgeRequest("GET", {}, {
    org_id: BRIDGE_ORG, workspace_id: BRIDGE_WORKSPACE, request_id: created.body.request_id
  }), status);
  assert.equal(status.statusCode, 200);
  assert.equal(status.body.request_id, created.body.request_id);
  assert.equal(status.body.dataset, "synthetic staging observations only");
});

const BRIDGE_OTHER_USER = "55555555-5555-4555-8555-555555555555";

test("daily request cap is enforced before a bridge insert", async () => {
  const state = {
    reports: Array.from({ length: 10 }, (_, index) => ({
      report_id: "66666666-6666-4666-8666-" + String(index).padStart(12, "0"),
      config: { requester_subject: BRIDGE_USER }
    })),
    events: [], queries: []
  };
  const handler = createMonitoringBridgeHandler({
    env: bridgeEnvironment(), PoolClass: bridgePool(state), fetchImpl: bridgeFetch()
  });
  const response = bridgeResponse();
  await handler(bridgeRequest("POST", bridgeBody()), response);
  assert.equal(response.statusCode, 429);
  assert.equal(state.reports.length, 10);
  assert.equal(state.events.length, 0);
  assert.ok(state.queries.includes("ROLLBACK"));
  assert.equal(state.endCount, 1);
});

test("an authorized colleague cannot read another user's staging request", async () => {
  const state = { reports: [], events: [], queries: [] };
  const handler = createMonitoringBridgeHandler({
    env: bridgeEnvironment(), PoolClass: bridgePool(state),
    fetchImpl: async (url, options) => {
      const parsed = new URL(url);
      const subject = parsed.searchParams.get("user_subject").slice(3);
      return {
        ok: true, status: 200,
        async json() {
          return [{ user_subject: subject, member_role: "analyst", org_id: BRIDGE_ORG, workspace_id: BRIDGE_WORKSPACE }];
        }
      };
    }
  });
  const created = bridgeResponse();
  await handler(bridgeRequest("POST", bridgeBody()), created);
  const otherToken = bridgeToken({ sub: BRIDGE_OTHER_USER });
  const status = bridgeResponse();
  await handler(bridgeRequest("GET", {}, {
    org_id: BRIDGE_ORG, workspace_id: BRIDGE_WORKSPACE, request_id: created.body.request_id
  }, otherToken), status);
  assert.equal(status.statusCode, 404);
  assert.equal(state.reports.length, 1);
});


test("dry-run reports planned alerts and runs without claiming writes or persisting audit events", async () => {
  const state = { events: [], queries: [], poolCount: 0, endCount: 0 };
  const summary = await runStagingMonitoring({
    env: testEnvironment(),
    argv: ["--dry-run"],
    PoolClass: makeFakePoolClass(state),
    now: new Date("2026-12-23T04:45:00.000Z"),
    logger: { log() {} }
  });

  assert.equal(summary.dryRun, true);
  assert.equal(summary.rulesDue, 1);
  assert.equal(summary.alertsWritten, 0);
  assert.equal(summary.alertsWouldWrite, 1);
  assert.equal(summary.runsWritten, 0);
  assert.equal(summary.runsWouldWrite, 1);
  assert.equal(summary.alertsDeduplicated, 0);
  assert.equal(state.events.length, 0);
  assert.equal(state.endCount, 1);
});

test("overlapping scheduled invocations produce one alert, one completed run and one bootstrap event", async () => {
  const state = { events: [], queries: [], poolCount: 0, endCount: 0 };
  const PoolClass = makeFakePoolClass(state);
  const options = {
    env: testEnvironment(),
    PoolClass,
    now: new Date("2026-12-23T04:45:00.000Z"),
    logger: { log() {} }
  };

  const [first, second] = await Promise.all([
    runStagingMonitoring(options),
    runStagingMonitoring(options)
  ]);

  assert.equal(state.events.filter(event => event.action === "monitoring.alert.detected").length, 1);
  assert.equal(state.events.filter(event => event.action === "monitoring.run.completed").length, 1);
  assert.equal(state.events.filter(event => event.action === "monitoring.runner.bootstrap.completed").length, 1);
  assert.equal(first.alertsWritten + second.alertsWritten, 1);
  assert.equal(first.runsWritten + second.runsWritten, 1);
  assert.equal(state.poolCount, 2);
  assert.equal(state.endCount, 2);
});

test("runner refuses to start when explicit staging mode is disabled", async () => {
  const state = { events: [], queries: [], poolCount: 0, endCount: 0 };
  const PoolClass = makeFakePoolClass(state);
  await assert.rejects(
    runStagingMonitoring({
      env: testEnvironment({
        SIL_MONITORING_STAGING_MODE: "false",
        SIL_MONITORING_FORCE_BOOTSTRAP_ONCE: "false"
      }),
      PoolClass,
      now: new Date("2026-12-23T04:45:00.000Z"),
      logger: { log() {} }
    }),
    /Refusing to run without SIL_MONITORING_STAGING_MODE=true/
  );
  assert.equal(state.queries.length, 0);
  assert.equal(state.events.length, 0);
  assert.equal(state.endCount, 1);
});

test("runner refuses a database identity that is not the restricted staging role", async () => {
  const state = { events: [], queries: [], poolCount: 0, endCount: 0 };
  const BasePool = makeFakePoolClass(state);
  class WrongIdentityPool extends BasePool {
    async query(sql, params = []) {
      if (sql.includes("SELECT current_user AS current_user")) {
        state.queries.push(sql);
        return {
          rows: [{ current_user: "postgres", current_database: "social_intelligence" }],
          rowCount: 1
        };
      }
      return super.query(sql, params);
    }
  }

  await assert.rejects(
    runStagingMonitoring({
      env: testEnvironment({ SIL_MONITORING_FORCE_BOOTSTRAP_ONCE: "false" }),
      PoolClass: WrongIdentityPool,
      now: new Date("2026-12-23T04:45:00.000Z"),
      logger: { log() {} }
    }),
    /Database identity check failed/
  );
  assert.equal(state.queries.length, 1);
  assert.equal(state.events.length, 0);
  assert.equal(state.endCount, 1);
});

test("runner refuses marked staging fixtures unless the explicit fixture-only flag is enabled", async () => {
  const state = { events: [], queries: [], poolCount: 0, endCount: 0 };
  await assert.rejects(
    runStagingMonitoring({
      env: testEnvironment({
        SIL_MONITORING_ALLOW_STAGING_FIXTURES: "false"
      }),
      PoolClass: makeFakePoolClass(state),
      now: new Date("2026-12-23T04:45:00.000Z"),
      logger: { log() {} }
    }),
    /explicit fixture-only evaluator flag is disabled/
  );
  assert.equal(state.events.length, 0);
  assert.equal(state.endCount, 1);
});

test("runner aborts before evaluation or writes when a staging dataset exceeds 10,000 rows", async () => {
  const state = { events: [], queries: [], poolCount: 0, endCount: 0 };
  const BasePool = makeFakePoolClass(state);
  class OversizedDatasetPool extends BasePool {
    async query(sql, params = []) {
      if (sql.includes("FROM sil_monitoring_staging.dataset_records")) {
        state.queries.push(sql);
        return {
          rows: Array.from({ length: 10001 }, () => observations[0]),
          rowCount: 10001
        };
      }
      return super.query(sql, params);
    }
  }

  await assert.rejects(
    runStagingMonitoring({
      env: testEnvironment(),
      PoolClass: OversizedDatasetPool,
      now: new Date("2026-12-23T04:45:00.000Z"),
      logger: { log() {} }
    }),
    /exceeds the 10,000-row safety cap/
  );
  assert.equal(state.events.length, 0);
  assert.equal(state.endCount, 1);
});

test("bridge fails closed when source workspace membership verification is unavailable", async () => {
  const state = { reports: [], events: [], queries: [] };
  const handler = createMonitoringBridgeHandler({
    env: bridgeEnvironment(),
    PoolClass: bridgePool(state),
    fetchImpl: async () => ({
      ok: false,
      status: 500,
      async json() { return []; }
    })
  });
  const response = bridgeResponse();

  await handler(bridgeRequest("POST", bridgeBody()), response);

  assert.equal(response.statusCode, 503);
  assert.equal(response.body.error, "Staging bridge temporarily unavailable.");
  assert.equal(state.poolCount || 0, 0);
  assert.equal(state.reports.length, 0);
  assert.equal(state.events.length, 0);
});

test("bridge refuses a database identity outside the restricted bridge role", async () => {
  const state = { reports: [], events: [], queries: [] };
  const BasePool = bridgePool(state);
  class WrongBridgeIdentityPool extends BasePool {
    async query(sql, params = []) {
      if (sql.includes("SELECT current_user AS current_user")) {
        state.queries.push(sql);
        return {
          rows: [{ current_user: "postgres", current_database: "social_intelligence" }],
          rowCount: 1
        };
      }
      return super.query(sql, params);
    }
  }
  const handler = createMonitoringBridgeHandler({
    env: bridgeEnvironment(),
    PoolClass: WrongBridgeIdentityPool,
    fetchImpl: bridgeFetch()
  });
  const response = bridgeResponse();

  await handler(bridgeRequest("POST", bridgeBody()), response);

  assert.equal(response.statusCode, 503);
  assert.equal(response.body.error, "Staging bridge temporarily unavailable.");
  assert.equal(state.reports.length, 0);
  assert.equal(state.events.length, 0);
  assert.equal(state.endCount, 1);
  assert.equal(state.queries.length, 1);
});

