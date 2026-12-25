import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { validateMonitoringRule } from "./monitoring-engine.js";

const STAGING_ORG_ID = "a1111111-1111-4111-8111-111111111111";
const STAGING_WORKSPACE_ID = "b2222222-2222-4222-8222-222222222222";
const STAGING_DATASET_ID = "c3333333-3333-4333-8333-333333333333";
const STAGING_DATABASE = "social_intelligence";
const BRIDGE_ROLE = "sil_monitor_bridge";
const ALLOWED_MEMBER_ROLES = new Set(["workspace_admin", "analyst"]);
const ALLOWED_CADENCES = new Set(["daily", "weekly"]);
const MAX_REQUESTS_PER_DAY = 10;

function send(res, status, body) {
  return res.status(status).json(body);
}

function isAllowedOrigin(origin) {
  if (typeof origin !== "string") return false;
  try {
    const url = new URL(origin);
    if (url.protocol !== "https:") return false;
    const host = url.hostname.toLowerCase();
    return host === "sil-agency-ui-preview.vercel.app"
      || host === "sil-agency-ui-preview-im-prakashs-projects.vercel.app"
      || /^sil-agency-ui-preview-[a-z0-9-]+-im-prakashs-projects\.vercel\.app$/.test(host);
  } catch {
    return false;
  }
}

function isUuid(value) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(String(value ?? ""));
}

function parseBearerJwt(value) {
  const match = String(value ?? "").match(/^Bearer\s+([A-Za-z0-9._~-]+)$/i);
  if (!match) {
    const error = new Error("A signed-in Neon JWT is required.");
    error.statusCode = 401;
    throw error;
  }
  const token = match[1];
  const parts = token.split(".");
  if (parts.length !== 3) {
    const error = new Error("A signed-in Neon JWT is required.");
    error.statusCode = 401;
    throw error;
  }
  let payload;
  try {
    payload = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
  } catch {
    const error = new Error("The sign-in token is malformed.");
    error.statusCode = 401;
    throw error;
  }
  if (typeof payload.sub !== "string" || !payload.sub.trim()
      || payload.role !== "authenticated"
      || !Number.isFinite(payload.exp) || payload.exp <= Math.floor(Date.now() / 1000)) {
    const error = new Error("A current authenticated user token is required.");
    error.statusCode = 401;
    throw error;
  }
  return { token, subject: payload.sub };
}

function required(env, key) {
  const value = String(env[key] ?? "").trim();
  if (!value) throw new Error("Bridge is not configured: " + key);
  return value;
}

function parseRequestBody(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new TypeError("A JSON request body is required.");
  }
  const idempotencyKey = String(body.idempotency_key ?? "").trim();
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(idempotencyKey)) {
    throw new TypeError("A valid idempotency key is required.");
  }
  const sourceOrgId = String(body.org_id ?? "").trim();
  const sourceWorkspaceId = String(body.workspace_id ?? "").trim();
  if (!isUuid(sourceOrgId) || !isUuid(sourceWorkspaceId)) {
    throw new TypeError("Select a valid organization and workspace.");
  }
  const name = String(body.rule_name ?? "").trim();
  if (name.length < 3 || name.length > 100) {
    throw new TypeError("Rule name must be between 3 and 100 characters.");
  }
  const cadence = String(body.cadence ?? "");
  if (!ALLOWED_CADENCES.has(cadence)) {
    throw new TypeError("Choose a daily or weekly staging schedule.");
  }
  const timezone = "Asia/Kolkata";
  const rule = validateMonitoringRule({
    dataset_id: STAGING_DATASET_ID,
    metric_key: "post_views",
    threshold_percent: body.threshold_percent,
    direction: body.direction,
    baseline_periods: body.baseline_periods,
    minimum_sample_size: body.minimum_sample_size,
    entity_filter: "",
    cadence,
    enabled: true
  });
  return {
    idempotencyKey,
    sourceOrgId,
    sourceWorkspaceId,
    name,
    timezone,
    rule: { ...rule, timezone, version: 1 }
  };
}

async function verifyWorkspaceMembership({ token, subject, orgId, workspaceId, env, fetchImpl }) {
  const base = required(env, "SIL_SOURCE_DATA_API_URL");
  const url = new URL("workspace_members", base.endsWith("/") ? base : base + "/");
  url.searchParams.set("select", "user_subject,member_role,org_id,workspace_id");
  url.searchParams.set("org_id", "eq." + orgId);
  url.searchParams.set("workspace_id", "eq." + workspaceId);
  url.searchParams.set("user_subject", "eq." + subject);
  url.searchParams.set("limit", "1");

  const response = await fetchImpl(url, {
    method: "GET",
    headers: {
      Authorization: "Bearer " + token,
      Accept: "application/json",
      "Accept-Profile": "sil",
      "Cache-Control": "no-store"
    },
    signal: AbortSignal.timeout(7000)
  });
  if (!response.ok) {
    const error = new Error("Workspace authorization could not be verified.");
    error.statusCode = response.status === 401 ? 401 : 503;
    throw error;
  }
  const members = await response.json();
  const member = Array.isArray(members) ? members.find(row =>
    row.user_subject === subject && row.org_id === orgId && row.workspace_id === workspaceId
  ) : null;
  if (!member || !ALLOWED_MEMBER_ROLES.has(String(member.member_role))) {
    const error = new Error("Only workspace administrators and analysts can submit staging monitoring rules.");
    error.statusCode = 403;
    throw error;
  }
  return member;
}

async function verifyBridgeDb(pool, env) {
  const connection = new URL(required(env, "SIL_MONITORING_BRIDGE_DATABASE_URL"));
  if (connection.hostname !== required(env, "SIL_MONITORING_BRIDGE_DB_HOST")) {
    throw new Error("Bridge database host does not match the staging allowlist.");
  }
  const identity = await pool.query("SELECT current_user AS current_user, current_database() AS current_database");
  const row = identity.rows[0];
  if (row?.current_user !== BRIDGE_ROLE || row?.current_database !== required(env, "SIL_MONITORING_BRIDGE_DB_NAME")) {
    throw new Error("Bridge database identity check failed.");
  }
  return row;
}

export function createMonitoringBridgeHandler({
  env = process.env,
  PoolClass = Pool,
  fetchImpl = fetch,
  now = () => new Date()
} = {}) {
  return async function handler(req, res) {
    const origin = String(req.headers?.origin || "");
    if (!origin || !isAllowedOrigin(origin)) return send(res, 403, { error: "Origin not allowed." });
    if (origin) {
      res.setHeader("Access-Control-Allow-Origin", origin);
      res.setHeader("Vary", "Origin");
    }
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Authorization, Content-Type");
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "no-referrer");

    if (req.method === "OPTIONS") return res.status(204).end();
    if (req.method !== "POST" && req.method !== "GET") {
      res.setHeader("Allow", "GET, POST, OPTIONS");
      return send(res, 405, { error: "Method not allowed." });
    }
    if (String(env.SIL_MONITORING_STAGING_MODE) !== "true") {
      return send(res, 503, { error: "Staging bridge is disabled." });
    }
    if (req.method === "POST") {
      const contentLength = Number(req.headers?.["content-length"] || 0);
      let bodyLength = 0;
      try { bodyLength = Buffer.byteLength(JSON.stringify(req.body ?? {})); } catch {}
      if ((Number.isFinite(contentLength) && contentLength > 8192) || bodyLength > 8192) {
        return send(res, 413, { error: "Request body is too large." });
      }
      const contentType = String(req.headers?.["content-type"] || "");
      if (!contentType.toLowerCase().startsWith("application/json")) {
        return send(res, 415, { error: "Content-Type must be application/json." });
      }
    }

    let identity;
    try {
      const auth = parseBearerJwt(req.headers?.authorization);
      const request = req.method === "POST" ? parseRequestBody(req.body) : {
        sourceOrgId: String(req.query?.org_id ?? ""),
        sourceWorkspaceId: String(req.query?.workspace_id ?? "")
      };
      if (!isUuid(request.sourceOrgId) || !isUuid(request.sourceWorkspaceId)) {
        return send(res, 400, { error: "Select a valid organization and workspace." });
      }
      await verifyWorkspaceMembership({
        token: auth.token,
        subject: auth.subject,
        orgId: request.sourceOrgId,
        workspaceId: request.sourceWorkspaceId,
        env,
        fetchImpl
      });

      const pool = new PoolClass({
        connectionString: required(env, "SIL_MONITORING_BRIDGE_DATABASE_URL"),
        max: 1,
        connectionTimeoutMillis: 10000,
        idleTimeoutMillis: 5000,
        query_timeout: 8000,
        statement_timeout: 7000,
        ssl: { rejectUnauthorized: true }
      });
      try {
        identity = await verifyBridgeDb(pool, env);
        if (req.method === "POST") {
          if (String(env.SIL_MONITORING_STAGING_MODE) !== "true") {
            return send(res, 503, { error: "Staging bridge is disabled." });
          }
          const payload = parseRequestBody(req.body);
          await pool.query("BEGIN");
          try {
            await pool.query("SELECT pg_advisory_xact_lock(hashtext($1))", [auth.subject]);
            const previous = await pool.query(
              `SELECT report_id, report_name, report_status, schedule_spec, created_at
               FROM sil_monitoring_staging.saved_reports
               WHERE org_id = $1::uuid AND workspace_id = $2::uuid
                 AND report_config->>'requester_subject' = $3
                 AND report_config->>'idempotency_key' = $4
               LIMIT 1`,
              [STAGING_ORG_ID, STAGING_WORKSPACE_ID, auth.subject, payload.idempotencyKey]
            );
            if (previous.rows[0]) {
              await pool.query("COMMIT");
              const saved = previous.rows[0];
              return send(res, 202, {
                request_id: saved.report_id,
                rule_name: saved.report_name,
                status: saved.report_status,
                schedule: saved.schedule_spec,
                dataset: "synthetic staging observations only",
                idempotent_replay: true
              });
            }
            const rate = await pool.query(
              `SELECT count(*)::int AS request_count
               FROM sil_monitoring_staging.saved_reports
               WHERE org_id = $1::uuid AND workspace_id = $2::uuid
                 AND report_config->>'requester_subject' = $3
                 AND created_at >= $4::timestamptz - interval '24 hours'`,
              [STAGING_ORG_ID, STAGING_WORKSPACE_ID, auth.subject, now().toISOString()]
            );
            if (Number(rate.rows[0]?.request_count || 0) >= MAX_REQUESTS_PER_DAY) {
              await pool.query("ROLLBACK");
              return send(res, 429, { error: "Daily staging request limit reached." });
            }
            const scheduleSpec = payload.rule.cadence === "daily"
              ? "daily@09:00 Asia/Kolkata"
              : "weekly@Mon-09:00 Asia/Kolkata";
            const reportId = randomUUID();
            const reportConfig = {
              schema: "sil/monitoring-rule/v1",
              dataset_id: STAGING_DATASET_ID,
              dataset_name: "Synthetic staging fixture set",
              created_from: "authenticated_staging_bridge",
              requester_subject: auth.subject,
              source_org_id: payload.sourceOrgId,
              source_workspace_id: payload.sourceWorkspaceId,
              idempotency_key: payload.idempotencyKey,
              monitoring_rule: payload.rule
            };
            const inserted = await pool.query(
              `INSERT INTO sil_monitoring_staging.saved_reports
                (report_id, org_id, workspace_id, report_name, report_type, report_config, report_status, schedule_spec)
               VALUES ($1::uuid, $2::uuid, $3::uuid, $4, 'custom_research', $5::jsonb, 'scheduled', $6)
               ON CONFLICT DO NOTHING
               RETURNING report_id, report_name, report_status, schedule_spec, created_at`,
              [reportId, STAGING_ORG_ID, STAGING_WORKSPACE_ID, payload.name, JSON.stringify(reportConfig), scheduleSpec]
            );

            let saved = inserted.rows[0];
            if (!saved) {
              throw new Error("Staging request could not be inserted.");
            } else {
              await pool.query(
                `INSERT INTO sil_monitoring_staging.audit_events
                  (audit_event_id, org_id, workspace_id, actor_subject, action, target_type, target_id, metadata)
                 VALUES ($1::uuid, $2::uuid, $3::uuid, $4, 'monitoring.bridge.rule.created', 'monitoring_rule', $5, $6::jsonb)
                 ON CONFLICT (audit_event_id) DO NOTHING`,
                [randomUUID(), STAGING_ORG_ID, STAGING_WORKSPACE_ID, BRIDGE_ROLE, saved.report_id, JSON.stringify({
                  schema: "sil/monitoring-bridge-event/v1",
                  requester_subject: auth.subject,
                  source_org_id: payload.sourceOrgId,
                  source_workspace_id: payload.sourceWorkspaceId,
                  schedule_spec: scheduleSpec,
                  dataset_id: STAGING_DATASET_ID,
                  created_at: now().toISOString()
                })]
              );
            }
            await pool.query("COMMIT");
          return send(res, 202, {
            request_id: saved.report_id,
            rule_name: saved.report_name,
            status: saved.report_status,
            schedule: saved.schedule_spec,
            dataset: "synthetic staging observations only",
            idempotent_replay: inserted.rowCount === 0
          });
          } catch (error) {
            await pool.query("ROLLBACK").catch(() => {});
            throw error;
          }
        }

        const requestId = String(req.query?.request_id || "");
        if (!isUuid(requestId)) {
          return send(res, 400, { error: "A valid request_id is required." });
        }
        const report = await pool.query(
          `SELECT report_id, report_name, report_status, schedule_spec, report_config, created_at
           FROM sil_monitoring_staging.saved_reports
           WHERE org_id = $1::uuid AND workspace_id = $2::uuid AND report_id = $3::uuid
           LIMIT 1`,
          [STAGING_ORG_ID, STAGING_WORKSPACE_ID, requestId]
        );
        const saved = report.rows[0];
        if (!saved || saved.report_config?.requester_subject !== auth.subject
            || saved.report_config?.source_org_id !== request.sourceOrgId
            || saved.report_config?.source_workspace_id !== request.sourceWorkspaceId) {
          return send(res, 404, { error: "Staging request not found." });
        }
        const events = await pool.query(
          `SELECT action, metadata, occurred_at
           FROM sil_monitoring_staging.audit_events
           WHERE org_id = $1::uuid AND workspace_id = $2::uuid
             AND target_type = 'monitoring_alert' AND metadata->'alert'->>'rule_id' = $3
           ORDER BY occurred_at DESC LIMIT 100`,
          [STAGING_ORG_ID, STAGING_WORKSPACE_ID, requestId]
        );
        const runs = await pool.query(
          `SELECT action, metadata, occurred_at
           FROM sil_monitoring_staging.audit_events
           WHERE org_id = $1::uuid AND workspace_id = $2::uuid
             AND target_type = 'monitoring_rule' AND target_id = $3
             AND action = 'monitoring.run.completed'
           ORDER BY occurred_at DESC LIMIT 20`,
          [STAGING_ORG_ID, STAGING_WORKSPACE_ID, requestId]
        );
        return send(res, 200, {
          request_id: saved.report_id,
          rule_name: saved.report_name,
          status: saved.report_status,
          schedule: saved.schedule_spec,
          created_at: saved.created_at,
          runs: runs.rows,
          alerts: events.rows,
          dataset: "synthetic staging observations only"
        });
      } finally {
        await pool.end();
      }
    } catch (error) {
      const status = Number.isInteger(error?.statusCode) ? error.statusCode
        : error instanceof TypeError || error instanceof RangeError ? 400 : 503;
      if (status >= 500) console.error("sil_monitoring_bridge_failed", error?.message || "unknown");
      return send(res, status, { error: status >= 500 ? "Staging bridge temporarily unavailable." : error.message });
    }
  };
}
