import test from "node:test";
import assert from "node:assert/strict";
import { createMonitoringBridgeHandler } from "../lib/monitoring-bridge.js";

const ORG = "11111111-1111-4111-8111-111111111111";
const WORKSPACE = "22222222-2222-4222-8222-222222222222";
const USER = "33333333-3333-4333-8333-333333333333";
const IDEMPOTENCY = "44444444-4444-4444-8444-444444444444";
const ORIGIN = "https://sil-agency-ui-preview.vercel.app";
const STAGING_ORG = "a1111111-1111-4111-8111-111111111111";
const STAGING_WORKSPACE = "b2222222-2222-4222-8222-222222222222";
const DATASET = "c3333333-3333-4333-8333-333333333333";

function makeToken(overrides = {}) {
  const payload = {
    sub: USER,
    role: "authenticated",
    exp: 4102444800,
    ...overrides
  };
  return "eyJhbGciOiJub25lIn0." + Buffer.from(JSON.stringify(payload)).toString("base64url") + ".sig";
}

function makeResponse() {
  return {
    statusCode: 200,
    headers: {},
    body: null,
    setHeader(name, value) { this.headers[name.toLowerCase()] = value; return this; },
    status(value) { this.statusCode = value; return this; },
    json(value) { this.body = value; return this; },
    end() { this.ended = true; return this; }
  };
}

function makeFakePoolClass(state) {
  return class FakePool {
    constructor(options) {
      state.poolCount += 1;
      state.options = options;
    }

    async query(sql, params = []) {
      state.queries.push({ sql, params });
      if (sql.includes("SELECT current_user AS current_user")) {
        return { rows: [{ current_user: "sil_monitor_bridge", current_database: "social_intelligence" }], rowCount: 1 };
      }
      if (sql === "BEGIN" || sql === "COMMIT" || sql === "ROLLBACK") return { rows: [], rowCount: 0 };
      if (sql.includes("pg_advisory_xact_lock")) return { rows: [{ pg_advisory_xact_lock: null }], rowCount: 1 };
      if (sql.includes("SELECT count(*)::int AS request_count")) {
        return { rows: [{ request_count: state.reports.length }], rowCount: 1 };
      }
      if (sql.includes("INSERT INTO sil_monitoring_staging.saved_reports")) {
        const [reportId, orgId, workspaceId, name, configText, schedule] = params;
        const config = JSON.parse(configText);
        const existing = state.reports.find(item =>
          item.config.requester_subject === config.requester_subject
          && item.config.idempotency_key === config.idempotency_key
        );
        if (existing) return { rows: [], rowCount: 0 };
        const saved = {
          report_id: reportId, org_id: orgId, workspace_id: workspaceId,
          report_name: name, report_status: "scheduled", schedule_spec: schedule,
          report_config: config, config, created_at: "2026-12-23T04:45:00.000Z"
        };
        state.reports.push(saved);
        return { rows: [{
          report_id: reportId, report_name: name, report_status: "scheduled",
          schedule_spec: schedule, created_at: saved.created_at
        }], rowCount: 1 };
      }
      if (sql.includes("SELECT report_id, report_name, report_status, schedule_spec, created_at")) {
        const [orgId, workspaceId, requester, idempotency] = params;
        const saved = state.reports.find(item =>
          item.org_id === orgId && item.workspace_id === workspaceId
          && item.config.requester_subject === requester
          && item.config.idempotency_key === idempotency
        );
        return { rows: saved ? [{
          report_id: saved.report_id, report_name: saved.report_name,
          report_status: saved.report_status, schedule_spec: saved.schedule_spec,
          created_at: saved.created_at
        }] : [], rowCount: saved ? 1 : 0 };
      }
      if (sql.includes("INSERT INTO sil_monitoring_staging.audit_events")) {
        const [eventId, orgId, workspaceId, actor, action, targetType, targetId, metadataText] = params.length === 8
          ? params
          : [params[0], params[1], params[2], params[3], "monitoring.bridge.rule.created", "monitoring_rule", params[4], params[5]];
        const metadata = JSON.parse(metadataText);
        if (!state.events.some(event => event.audit_event_id === eventId)) {
          state.events.push({
            audit_event_id: eventId, org_id: orgId, workspace_id: workspaceId,
            actor_subject: actor, action: action || "monitoring.bridge.rule.created",
            target_type: targetType || "monitoring_rule", target_id: targetId, metadata
          });
          return { rows: [{ audit_event_id: eventId }], rowCount: 1 };
        }
        return { rows: [], rowCount: 0 };
      }
      if (sql.includes("SELECT report_id, report_name, report_status, schedule_spec, report_config, created_at")) {
        const [orgId, workspaceId, reportId] = params;
        const saved = state.reports.find(item =>
          item.org_id === orgId && item.workspace_id === workspaceId && item.report_id === reportId
        );
        return { rows: saved ? [{
          report_id: saved.report_id, report_name: saved.report_name,
          report_status: saved.report_status, schedule_spec: saved.schedule_spec,
          report_config: saved.config, created_at: saved.created_at
        }] : [], rowCount: saved ? 1 : 0 };
      }
      if (sql.includes("target_type = 'monitoring_alert'")) return { rows: [], rowCount: 0 };
      if (sql.includes("target_type = 'monitoring_rule'")) return { rows: [], rowCount: 0 };
      throw new Error("Unexpected bridge SQL: " + sql.slice(0, 160));
    }

    async end() { state.endCount += 1; }
  };
}

function makeEnv(overrides = {}) {
  return {
    SIL_MONITORING_STAGING_MODE: "true",
    SIL_MONITORING_BRIDGE_DATABASE_URL: "postgresql://sil_monitor_bridge:fake@staging-neon.example.test/social_intelligence?sslmode=require",
    SIL_MONITORING_BRIDGE_DB_HOST: "staging-neon.example.test",
    SIL_MONITORING_BRIDGE_DB_NAME: "social_intelligence",
    SIL_SOURCE_DATA_API_URL: "https://data.example.test/neondb/rest/v1",
    ...overrides
  };
}

function makeFetch(role = "workspace_admin") {
  return async (url, options) => {
    const parsed = new URL(url);
    assert.equal(parsed.pathname, "/neondb/rest/v1/workspace_members");
    assert.equal(parsed.searchParams.get("org_id"), "eq." + ORG);
    assert.equal(parsed.searchParams.get("workspace_id"), "eq." + WORKSPACE);
    assert.equal(parsed.searchParams.get("user_subject"), "eq." + USER);
    assert.equal(options.headers.Authorization, "Bearer " + makeToken());
    return {
      ok: true,
      status: 200,
      async json() {
        return role ? [{
          user_subject: USER, member_role: role, org_id: ORG, workspace_id: WORKSPACE
        }] : [];
      }
    };
  };
}

function makeRequest(method = "POST", body = {}, query = {}) {
  return {
    method,
    body,
    query,
    headers: {
      origin: ORIGIN,
      authorization: "Bearer " + makeToken()
    }
  };
}

test("authenticated workspace admin can queue only a synthetic staging rule", async () => {
  const state = { reports: [], events: [], queries: [], poolCount: 0, endCount: 0 };
  const handler = createMonitoringBridgeHandler({
    env: makeEnv(), PoolClass: makeFakePoolClass(state), fetchImpl: makeFetch(),
    now: () => new Date("2026-12-23T04:45:00.000Z")
  });
  const res = makeResponse();
  await handler(makeRequest("POST", {
    org_id: ORG, workspace_id: WORKSPACE, idempotency_key: IDEMPOTENCY,
    rule_name: "Synthetic trend watch", threshold_percent: 20,
    direction: "either", baseline_periods: 3, minimum_sample_size: 30,
    cadence: "daily", dataset_id: "caller-cannot-select-this"
  }), res);

  assert.equal(res.statusCode, 202);
  assert.equal(res.body.status, "scheduled");
  assert.equal(res.body.schedule, "daily@09:00 Asia/Kolkata");
  assert.equal(res.body.dataset, "synthetic staging observations only");
  assert.equal(state.reports.length, 1);
  assert.equal(state.reports[0].config.monitoring_rule.dataset_id, DATASET);
  assert.equal(state.reports[0].config.monitoring_rule.metric_key, "post_views");
  assert.equal(state.reports[0].config.requester_subject, USER);
  assert.equal(state.reports[0].org_id, STAGING_ORG);
  assert.equal(state.reports[0].workspace_id, STAGING_WORKSPACE);
  assert.equal(state.events.length, 1);
  assert.equal(state.endCount, 1);
  assert.equal(state.options.max, 1);
  assert.equal(state.options.ssl.rejectUnauthorized, true);
  assert.equal(res.headers["access-control-allow-origin"], ORIGIN);
});

test("same authenticated idempotency key replays the same staging request without another audit event", async () => {
  const state = { reports: [], events: [], queries: [], poolCount: 0, endCount: 0 };
  const handler = createMonitoringBridgeHandler({
    env: makeEnv(), PoolClass: makeFakePoolClass(state), fetchImpl: makeFetch(),
    now: () => new Date("2026-12-23T04:45:00.000Z")
  });
  const body = {
    org_id: ORG, workspace_id: WORKSPACE, idempotency_key: IDEMPOTENCY,
    rule_name: "Synthetic trend watch", threshold_percent: 20,
    direction: "either", baseline_periods: 3, minimum_sample_size: 30, cadence: "daily"
  };
  const first = makeResponse();
  const second = makeResponse();
  await handler(makeRequest("POST", body), first);
  await handler(makeRequest("POST", body), second);
  assert.equal(first.body.request_id, second.body.request_id);
  assert.equal(second.body.idempotent_replay, true);
  assert.equal(state.reports.length, 1);
  assert.equal(state.events.length, 1);
});

test("a workspace viewer cannot submit monitoring rules to the staging bridge", async () => {
  const state = { reports: [], events: [], queries: [], poolCount: 0, endCount: 0 };
  const handler = createMonitoringBridgeHandler({
    env: makeEnv(), PoolClass: makeFakePoolClass(state), fetchImpl: makeFetch("client_viewer")
  });
  const res = makeResponse();
  await handler(makeRequest("POST", {
    org_id: ORG, workspace_id: WORKSPACE, idempotency_key: IDEMPOTENCY,
    rule_name: "Synthetic trend watch", threshold_percent: 20,
    direction: "either", baseline_periods: 3, minimum_sample_size: 30, cadence: "daily"
  }), res);
  assert.equal(res.statusCode, 403);
  assert.equal(state.poolCount, 0);
});

test("a JWT with the wrong role is rejected before any database access", async () => {
  const state = { reports: [], events: [], queries: [], poolCount: 0, endCount: 0 };
  const handler = createMonitoringBridgeHandler({
    env: makeEnv(), PoolClass: makeFakePoolClass(state), fetchImpl: makeFetch()
  });
  const res = makeResponse();
  const req = makeRequest("POST", {});
  req.headers.authorization = "Bearer " + makeToken({ role: "anonymous" });
  await handler(req, res);
  assert.equal(res.statusCode, 503);
  assert.equal(state.poolCount, 0);
});

test("CORS rejects origins other than the protected Agency Desk preview", async () => {
  const state = { reports: [], events: [], queries: [], poolCount: 0, endCount: 0 };
  const handler = createMonitoringBridgeHandler({
    env: makeEnv(), PoolClass: makeFakePoolClass(state), fetchImpl: makeFetch()
  });
  const req = makeRequest("OPTIONS");
  req.headers.origin = "https://attacker.example";
  const res = makeResponse();
  await handler(req, res);
  assert.equal(res.statusCode, 403);
  assert.equal(state.poolCount, 0);
});

test("bridge request IDs can only be read by the originating authenticated user", async () => {
  const state = { reports: [], events: [], queries: [], poolCount: 0, endCount: 0 };
  const handler = createMonitoringBridgeHandler({
    env: makeEnv(), PoolClass: makeFakePoolClass(state), fetchImpl: makeFetch()
  });
  const post = makeResponse();
  const body = {
    org_id: ORG, workspace_id: WORKSPACE, idempotency_key: IDEMPOTENCY,
    rule_name: "Synthetic trend watch", threshold_percent: 20,
    direction: "either", baseline_periods: 3, minimum_sample_size: 30, cadence: "daily"
  };
  await handler(makeRequest("POST", body), post);

  const get = makeResponse();
  await handler(makeRequest("GET", {}, {
    org_id: ORG, workspace_id: WORKSPACE, request_id: post.body.request_id
  }), get);
  assert.equal(get.statusCode, 200);
  assert.equal(get.body.request_id, post.body.request_id);
  assert.equal(get.body.dataset, "synthetic staging observations only");
});
