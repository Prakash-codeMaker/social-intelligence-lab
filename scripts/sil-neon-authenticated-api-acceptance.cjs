#!/usr/bin/env node
"use strict";

// Real Neon Auth + Data API acceptance using ephemeral mailbox accounts.
// No passwords, mailbox tokens, OTPs, JWTs or customer data are logged.

const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { verifyNeonJwt } = require("./neon-jwt-verifier.cjs");
const {
  buildDatasetDeletionRequest,
  canDeleteMailboxForUser,
  summarizeAcceptanceCleanup
} = require("./sil-dataset-deletion-request.cjs");

const AUTH_URL = "https://ep-old-waterfall-bilhkvhk.neonauth.c-5.ap-southeast-1.aws.neon.tech/social_intelligence/auth";
const JWKS_URL = AUTH_URL + "/.well-known/jwks.json";
const DATA_API_URL = "https://ep-old-waterfall-bilhkvhk.apirest.c-5.ap-southeast-1.aws.neon.tech/social_intelligence/rest/v1";
const MAIL_PROVIDERS = [
  { name: "tempmailkey", baseUrl: "https://tempmailkey.com/api/v1" },
  { name: "anonibox", baseUrl: "https://www.anonibox.com/api" }
];
const APP_ORIGIN = "https://sil-agency-ui-preview.vercel.app";
const RUN_TAG = String(process.env.GITHUB_RUN_ID || Date.now()).replace(/[^0-9a-z]/gi, "").toLowerCase().slice(-18);
const TEST_MARKER = "SIL-API-ACCEPTANCE-" + RUN_TAG;
const SOURCE_MARKER = "SYNTHETIC-DEMO-NOT-REAL-" + RUN_TAG;

const results = [];
const mailboxes = [];
const users = [];
const tenants = [];
const startedAt = Date.now();

function logPass(name, detail) {
  results.push({ name, detail: detail || "passed" });
  console.log("PASS: " + name + (detail ? " — " + detail : ""));
}
function safeErrorLabel(error) {
  const status = error && error.status ? " (HTTP " + error.status + ")" : "";
  return String(error && error.message || "unknown error").split(/[\r\n]/)[0].slice(0, 420) + status;
}
function randomPassword() {
  return crypto.randomBytes(32).toString("base64url") + "A9!";
}
function sha256(value) {
  return crypto.createHash("sha256").update(value).digest("hex");
}
function slug(value) {
  return value.toLowerCase().replace(/[^a-z0-9-]/g, "-").replace(/-+/g, "-").replace(/^-|-$/g, "").slice(0, 62);
}
function delay(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}
async function requestJson(url, options = {}, expectedStatuses = [200]) {
  const response = await fetch(url, {
    ...options,
    signal: options.signal || AbortSignal.timeout(20000)
  });
  const text = await response.text();
  let body = null;
  if (text) {
    try { body = JSON.parse(text); } catch { body = { text }; }
  }
  if (!expectedStatuses.includes(response.status)) {
    const safe = value => typeof value === "string" ? value.replace(/[\\r\\n]+/g, " ").slice(0, 240) : "";
    const diagnostic = body && typeof body === "object"
      ? [safe(body.code), safe(body.message || body.error), safe(body.details), safe(body.hint)].filter(Boolean).join(" | ")
      : "";
    const error = new Error("Request to " + new URL(url).host + new URL(url).pathname + " failed" +
      (diagnostic ? ": " + diagnostic : ""));
    error.status = response.status;
    error.responseBody = body;
    throw error;
  }
  return { response, body };
}

function cookieHeader(jar) {
  return Array.from(jar.entries()).map(([name, value]) => name + "=" + value).join("; ");
}
function absorbCookies(response, jar) {
  let values = [];
  if (typeof response.headers.getSetCookie === "function") {
    values = response.headers.getSetCookie();
  } else {
    const combined = response.headers.get("set-cookie");
    if (combined) values = combined.split(/, (?=[^;,=]+=[^;,]*)/g);
  }
  for (const item of values) {
    const first = item.split(";")[0];
    const i = first.indexOf("=");
    if (i > 0) jar.set(first.slice(0, i).trim(), first.slice(i + 1).trim());
  }
}

class NeonAuthClient {
  constructor() {
    this.cookies = new Map();
  }
  async call(method, route, body) {
    const headers = {
      Accept: "application/json",
      Origin: APP_ORIGIN,
      Referer: APP_ORIGIN + "/agency.html"
    };
    if (body !== undefined) headers["Content-Type"] = "application/json";
    const cookie = cookieHeader(this.cookies);
    if (cookie) headers.Cookie = cookie;
    const { response, body: data } = await requestJson(AUTH_URL + route, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body)
    });
    absorbCookies(response, this.cookies);
    return { response, body: data };
  }
  async signUp(email, password, name) {
    const result = await this.call("POST", "/sign-up/email", {
      email, password, name, callbackURL: APP_ORIGIN + "/agency.html"
    });
    assert.ok(result.body && (result.body.user || result.body.token || result.body.session || result.body.id),
      "Neon sign-up did not return an account response.");
    const user = result.body.user || result.body;
    return { id: String(user.id || ""), email: String(user.email || email) };
  }
  async verifyEmail(email, otp) {
    const result = await this.call("POST", "/email-otp/verify-email", { email, otp });
    assert.ok(result.body && !result.body.error, "Neon rejected the email verification OTP.");
    return result.body;
  }
  async signIn(email, password) {
    const result = await this.call("POST", "/sign-in/email", {
      email, password, rememberMe: true, callbackURL: APP_ORIGIN + "/agency.html"
    });
    assert.ok(result.body && (result.body.user || result.body.session || result.body.token),
      "Neon sign-in did not return a session.");
  }
  async getJwt() {
    const { response, body } = await this.call("GET", "/get-session");
    assert.equal(response.status, 200, "Neon get-session did not succeed.");
    const jwt = response.headers.get("set-auth-jwt")
      || response.headers.get("x-neon-auth-jwt")
      || body?.session?.token
      || body?.token
      || "";
    assert.ok(jwt && jwt.split(".").length === 3, "Neon get-session did not return the signed Data API JWT.");
    return jwt;
  }
}

async function createMailbox() {
  const failures = [];
  for (const provider of MAIL_PROVIDERS) {
    try {
      const isTempMailKey = provider.name === "tempmailkey";
      const created = await requestJson(provider.baseUrl + "/inbox", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: isTempMailKey ? undefined : JSON.stringify({ mode: "24h" })
      }, isTempMailKey ? [201] : [200, 201]);
      const address = created.body && (created.body.address || created.body.email);
      const token = created.body && (created.body.key || created.body.token);
      assert.ok(address && token, provider.name + " did not return a private address and inbox token.");
      const mailbox = {
        provider: provider.name,
        address: String(address),
        token: String(token),
        expiresAt: created.body.expires_at || created.body.expiresAt || null,
        baseUrl: provider.baseUrl
      };
      mailboxes.push(mailbox);
      console.log("Disposable OTP inbox created via " + provider.name + ".");
      return mailbox;
    } catch (error) {
      failures.push(provider.name + " (" + (error.status || "network") + ")");
    }
  }
  throw new Error("Disposable inbox providers unavailable: " + failures.join(", ") + ".");
}
function findOtp(text) {
  const normalized = String(text || "").replace(/<[^>]+>/g, " ").replace(/&nbsp;/gi, " ");
  const preferred = normalized.match(/(?:verification\s*code|one[- ]time\s*password|otp|code)\D{0,24}(\d{6})/i);
  if (preferred) return preferred[1];
  const matches = normalized.match(/\b\d{6}\b/g) || [];
  return matches.length === 1 ? matches[0] : "";
}

async function waitForOtp(mailbox, afterMs) {
  const deadline = Date.now() + 120000;
  while (Date.now() < deadline) {
    if (mailbox.provider === "tempmailkey") {
      const { response, body } = await requestJson(mailbox.baseUrl + "/inbox/wait", {
        headers: { Authorization: "Bearer " + mailbox.token, Accept: "application/json" },
        signal: AbortSignal.timeout(35000)
      }, [200, 204]);
      if (response.status === 204 || !body) continue;
      const messages = Array.isArray(body.messages) ? body.messages : [];
      const item = messages.find(message => typeof message.code === "string" && /^[0-9]{4,10}$/.test(message.code));
      if (item) return item.code;
      const fallback = body.messages && body.messages.find(message => message.verify_link);
      if (fallback) throw new Error("Neon sent a verification link rather than an OTP; this acceptance flow expects the configured email OTP mode.");
      continue;
    }
    const url = mailbox.baseUrl + "/inbox/" + encodeURIComponent(mailbox.address) + "/otp?wait=30";
    const { response, body } = await requestJson(url, {
      headers: { Authorization: "Bearer " + mailbox.token, Accept: "application/json" },
      signal: AbortSignal.timeout(35000)
    }, [200, 408]);
    if (response.status === 408) continue;
    if (body && typeof body.code === "string" && /^[0-9]{4,10}$/.test(body.code)) return body.code;
    if (body && typeof body.otp === "string" && /^[0-9]{4,10}$/.test(body.otp)) return body.otp;
    if (body && body.verifyLink) {
      throw new Error("Neon sent a verification link rather than an OTP; this acceptance flow expects the configured email OTP mode.");
    }
  }
  throw new Error("Timed out waiting for the Neon verification OTP in the private disposable test inbox.");
}
async function provisionVerifiedUser(label) {
  const mailbox = await createMailbox();
  const password = randomPassword();
  const auth = new NeonAuthClient();
  const sentAt = Date.now();
  const account = await auth.signUp(mailbox.address, password, "SIL Automated " + label);
  const otp = await waitForOtp(mailbox, sentAt);
  await auth.verifyEmail(mailbox.address, otp);
  await auth.signIn(mailbox.address, password);
  const jwt = await auth.getJwt();
  const verified = await verifyNeonJwt(jwt, { jwksUrl: JWKS_URL });
  const jwtPayload = JSON.parse(Buffer.from(jwt.split(".")[1], "base64url").toString("utf8"));
  assert.ok(verified.subject, "Verified Neon JWT has no subject.");
  logPass(label + " JWT Data API role claim", "role=" + String(jwtPayload.role || "<missing>") +
    "; subject matches cryptographically verified token");
  assert.equal(String(jwtPayload.role || ""), "authenticated",
    "Neon Data API JWT must carry the authenticated role claim because the Data API is configured with jwt_role_claim_key=$.role.");
  if (account.id) assert.equal(account.id, verified.subject, "JWT subject does not match the newly registered Neon user.");
  mailbox.userSubject = verified.subject;
  const user = { label, email: mailbox.address, password, subject: verified.subject, jwt, auth, mailbox, accountId: account.id || verified.subject };
  users.push(user);
  logPass(label + " Neon email verification and sign-in", "real OTP delivery, verification, password sign-in and Neon-issued JWT");
  logPass(label + " cryptographic JWT validation", "signature, key ID, issuer origin and expiry validated against Neon JWKS");

  // Confirm the database's own identity resolver sees the exact verified
  // Better Auth subject before testing any RLS-protected writes. Retry briefly
  // because Neon Auth session/JWT propagation can be transient immediately
  // after the first sign-in response.
  let resolvedSubject = null;
  let identityDiagnostic = "no response";
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      const identityRead = await dataApi(user, "POST", "rpc/current_user_id", {}, {}, [200]);
      const body = identityRead.body;
      resolvedSubject = typeof body === "string"
        ? body
        : body && typeof body === "object" && !Array.isArray(body)
          ? (body.current_user_id || body.result || null)
          : Array.isArray(body) && body.length === 1
            ? (typeof body[0] === "string"
              ? body[0]
              : body[0] && (body[0].current_user_id || body[0].result) || null)
            : null;

      const bodyShape = body === null ? "null"
        : Array.isArray(body) ? "array(" + body.length + ")"
          : typeof body === "object" ? "object(" + Object.keys(body).sort().join(",") + ")"
            : typeof body + "(" + String(body).length + ")";
      identityDiagnostic = "HTTP " + identityRead.response.status + "; response shape " + bodyShape;

      if (typeof resolvedSubject === "string"
          && resolvedSubject.toLowerCase() === user.subject.toLowerCase()) {
        break;
      }
    } catch (error) {
      identityDiagnostic = safeErrorLabel(error);
    }

    if (attempt < 3) await delay(250 * attempt);
  }

  assert.ok(
    typeof resolvedSubject === "string"
      && resolvedSubject.toLowerCase() === user.subject.toLowerCase(),
    "sil.current_user_id() did not resolve to the verified Neon Auth subject after three attempts (" +
      identityDiagnostic + ")."
  );
  logPass(label + " database identity resolution",
    "sil.current_user_id() matches the cryptographically verified JWT subject");
  return user;
}

async function dataApi(user, method, tableOrRpc, query = {}, body = undefined, expected = [200, 201, 204]) {
  const url = new URL(DATA_API_URL + "/" + tableOrRpc);
  for (const [key, value] of Object.entries(query)) url.searchParams.set(key, String(value));
  const headers = {
    Authorization: "Bearer " + user.jwt,
    Accept: "application/json",
    "Accept-Profile": "sil",
    "Content-Profile": "sil"
  };
  if (body !== undefined) headers["Content-Type"] = "application/json";
  if (method === "POST") headers.Prefer = "return=representation";
  if (method === "DELETE") headers.Prefer = "return=representation";
  const { response, body: payload } = await requestJson(url.href, {
    method, headers,
    body: body === undefined ? undefined : JSON.stringify(body)
  }, expected);
  return { response, body: payload };
}
async function insert(user, table, record, select) {
  const result = await dataApi(user, "POST", table, { select }, record, [201]);
  const rows = Array.isArray(result.body) ? result.body : result.body ? [result.body] : [];
  assert.equal(rows.length, 1, "Expected one row to be inserted into " + table + ".");
  return rows[0];
}
async function readRows(user, table, query) {
  const result = await dataApi(user, "GET", table, query, undefined, [200]);
  assert.ok(Array.isArray(result.body), "Data API read from " + table + " did not return a row array.");
  return result.body;
}

async function ensureDatasetDeletionRequest(tenant) {
  if (!tenant || !tenant.datasetId) return null;
  const user = tenant.user;
  const expected = {
    datasetId: tenant.datasetId,
    orgId: tenant.orgId,
    workspaceId: tenant.workspaceId,
    clientId: tenant.clientId
  };
  const datasetRows = await readRows(user, "datasets", {
    select: "dataset_id,org_id,workspace_id,client_id",
    dataset_id: "eq." + tenant.datasetId
  });
  assert.equal(datasetRows.length, 1,
    "Expected one owner-visible dataset before recording its deletion request; found " + datasetRows.length + ".");
  const request = buildDatasetDeletionRequest(
    datasetRows[0],
    expected,
    user.subject,
    new Date().toISOString()
  );

  const stateQuery = {
    select: "audit_event_id,action,target_id,occurred_at",
    org_id: "eq." + tenant.orgId,
    workspace_id: "eq." + tenant.workspaceId,
    target_type: "eq.dataset",
    target_id: "eq." + tenant.datasetId,
    action: "in.(data.deletion.requested,data.deletion.cancelled,data.deletion.completed,data.deletion.rejected)",
    order: "occurred_at.desc,audit_event_id.desc",
    limit: "1"
  };
  const latestState = await readRows(user, "audit_events", stateQuery);
  if (latestState.length && latestState[0].action === "data.deletion.requested") {
    tenant.deletionRequestRecorded = true;
    tenant.deletionRequestError = null;
    return latestState[0];
  }

  try {
    const saved = await insert(user, "audit_events", request, "audit_event_id,action,target_id");
    assert.equal(saved.action, "data.deletion.requested");
    assert.equal(saved.target_id, tenant.datasetId);
    tenant.deletionRequestRecorded = true;
    tenant.deletionRequestError = null;
    logPass("A requested governed cleanup",
      "workspace administrator recorded the request using a verified signed identity and re-read dataset linkage");
    return saved;
  } catch (error) {
    // A lost HTTP response must not make the job duplicate an already-committed request.
    const afterState = await readRows(user, "audit_events", stateQuery);
    if (afterState.length && afterState[0].action === "data.deletion.requested") {
      tenant.deletionRequestRecorded = true;
      tenant.deletionRequestError = null;
      logPass("A requested governed cleanup",
        "request was confirmed by read-back after the write response failed");
      return afterState[0];
    }

    const diagnostic = [
      "dataset_id=" + request.target_id,
      "org_id=" + request.org_id,
      "workspace_id=" + request.workspace_id,
      "client_id=" + expected.clientId
    ].join("; ");
    error.message = safeErrorLabel(error) + "; verified pre-write linkage: " + diagnostic;
    tenant.deletionRequestError = {
      code: error && error.responseBody && error.responseBody.code || error.code || null,
      message: safeErrorLabel(error),
      dataset_id: request.target_id,
      org_id: request.org_id,
      workspace_id: request.workspace_id,
      client_id: expected.clientId
    };
    throw error;
  }
}

async function createTenant(user, label) {
  const orgId = crypto.randomUUID();
  const tenantState = {
    user,
    orgId,
    workspaceId: null,
    clientId: null,
    datasetId: null,
    organizationDeleted: false,
    organizationWriteSucceeded: null,
    organizationWriteStatus: null,
    deletionRequestRecorded: false,
    deletionRequestError: null,
    label
  };
  // Keep the generated org ID in the final manifest even when the POST
  // response is lost after the server has committed the insert.
  tenants.push(tenantState);

  const orgPayload = {
    org_id: orgId,
    name: "SIL API Acceptance " + label + " " + RUN_TAG,
    slug: slug("sil-api-" + label + "-" + RUN_TAG),
    owner_subject: user.subject,
    plan_key: "free"
  };
  const orgUrl = new URL(DATA_API_URL + "/organizations");
  const orgWrite = await fetch(orgUrl.href, {
    method: "POST",
    headers: {
      Authorization: "Bearer " + user.jwt,
      Accept: "application/json",
      "Content-Type": "application/json",
      "Content-Profile": "sil",
      Prefer: "return=minimal"
    },
    body: JSON.stringify(orgPayload),
    signal: AbortSignal.timeout(20000)
  });
  const orgWriteBody = await orgWrite.text();
  tenantState.organizationWriteStatus = orgWrite.status;
  if (![201, 204].includes(orgWrite.status)) {
    tenantState.organizationWriteSucceeded = false;
    const error = new Error("Organization insert without RETURNING failed: HTTP " + orgWrite.status +
      " " + orgWriteBody.replace(/[\\r\\n]+/g, " ").slice(0, 300));
    error.status = orgWrite.status;
    throw error;
  }
  tenantState.organizationWriteSucceeded = true;
  const [org] = await readRows(user, "organizations", {
    select: "org_id,name,owner_subject",
    org_id: "eq." + orgId
  });
  assert.ok(org, "Organization INSERT succeeded without RETURNING but owner could not read it back.");
  assert.equal(org.owner_subject, user.subject);
  logPass(label + " organization insert/readback", "minimal insert succeeded and owner SELECT policy returned the row");
  await insert(user, "organization_members", {
    org_id: org.org_id,
    user_subject: user.subject,
    member_role: "owner",
    joined_at: new Date().toISOString()
  }, "org_id,user_subject,member_role");

  const workspaceId = crypto.randomUUID();
  tenantState.workspaceId = workspaceId;
  const workspacePayload = {
    workspace_id: workspaceId,
    org_id: org.org_id,
    name: "SIL API Test Workspace " + label,
    slug: slug("workspace-" + RUN_TAG + "-" + label),
    timezone: "Asia/Kolkata",
    created_by: user.subject
  };
  const workspaceWrite = await fetch(DATA_API_URL + "/workspaces", {
    method: "POST",
    headers: {
      Authorization: "Bearer " + user.jwt,
      Accept: "application/json",
      "Content-Type": "application/json",
      "Content-Profile": "sil",
      Prefer: "return=minimal"
    },
    body: JSON.stringify(workspacePayload),
    signal: AbortSignal.timeout(20000)
  });
  const workspaceWriteBody = await workspaceWrite.text();
  if (![201, 204].includes(workspaceWrite.status)) {
    const error = new Error("Workspace insert without RETURNING failed: HTTP " + workspaceWrite.status +
      " " + workspaceWriteBody.replace(/[\\r\\n]+/g, " ").slice(0, 300));
    error.status = workspaceWrite.status;
    throw error;
  }
  await insert(user, "workspace_members", {
    org_id: org.org_id,
    workspace_id: workspaceId,
    user_subject: user.subject,
    member_role: "workspace_admin",
    added_by: user.subject
  }, "workspace_id,user_subject,member_role");
  const [workspace] = await readRows(user, "workspaces", {
    select: "workspace_id,org_id,name",
    workspace_id: "eq." + workspaceId
  });
  assert.ok(workspace, "Creator could not read back the workspace after membership was added.");
  tenantState.workspaceId = workspace.workspace_id;
  logPass(label + " created organization and workspace", "workspace inserted minimally, membership added, then row read back");
  return { org, workspace, tenantState };
}
async function runDataApiJourney(userA, userB) {
  const { org, workspace, tenantState: tenantA } = await createTenant(userA, "A");
  const clientId = crypto.randomUUID();
  tenantA.clientId = clientId;
  const client = await insert(userA, "clients", {
    client_id: clientId,
    org_id: org.org_id,
    workspace_id: workspace.workspace_id,
    name: "SIL Synthetic Test Brand " + RUN_TAG,
    industry: "Internal acceptance fixture",
    market_region: "Non-customer test",
    created_by: userA.subject
  }, "client_id,org_id,workspace_id,name,created_by");
  assert.equal(client.created_by, userA.subject);
  tenantA.clientId = client.client_id;
  logPass("A created a client", "creator claim reconciles to the verified JWT subject");

  const configuredAt = new Date().toISOString();
  const datasetId = crypto.randomUUID();
  tenantA.datasetId = datasetId;
  const dataset = await insert(userA, "datasets", {
    dataset_id: datasetId,
    org_id: org.org_id,
    workspace_id: workspace.workspace_id,
    client_id: client.client_id,
    name: "SIL Synthetic Dataset " + RUN_TAG,
    description: "Explicitly synthetic CI fixture. Not customer evidence.",
    dataset_kind: "customer_owned",
    access_scope: "workspace",
    status: "active",
    methodology: {
      origin: "customer_upload",
      created_in: "automated_api_acceptance",
      raw_content_stored: false,
      retention_policy: {
        schema: "sil/dataset-retention/v1",
        retention_days: 30,
        effective_scope: "future_imports_only",
        configured_at: configuredAt,
        configured_by: userA.subject
      }
    },
    created_by: userA.subject
  }, "dataset_id,client_id,org_id,workspace_id,methodology");
  assert.equal(dataset.dataset_id, datasetId);
  tenantA.datasetId = dataset.dataset_id;
  logPass("A created a retention-controlled dataset", "30-day future-import policy persisted with a pre-registered ID");

  const csv = [
    "platform,entity_type,entity_name,entity_key,topic_key,metric_key,metric_value,metric_unit,period_start,period_end,observed_at,sample_size,data_scope,source_reference",
    "instagram,brand,SIL Synthetic Test Brand,sil-ci-brand,brand-awareness,post_views,123,views,2026-12-01,2026-12-07,2026-12-07T23:59:59Z,25,synthetic_demo_only," + SOURCE_MARKER
  ].join("\n") + "\n";
  const now = Date.now();
  const fileHash = sha256(csv);
  const importRow = await insert(userA, "dataset_imports", {
    org_id: org.org_id,
    workspace_id: workspace.workspace_id,
    client_id: client.client_id,
    dataset_id: dataset.dataset_id,
    created_by: userA.subject,
    file_name: "sil-synthetic-" + RUN_TAG + ".csv",
    file_sha256: fileHash,
    file_format: "csv",
    import_status: "queued",
    total_rows: 1,
    imported_rows: 0,
    rejected_rows: 0,
    validation_report: {
      new_rows: 1,
      duplicate_rows_in_file: 0,
      duplicate_rows_already_in_dataset: 0,
      duplicate_rows_skipped: 0,
      rejected_rows: 0,
      raw_csv_not_stored: true,
      synthetic_demo_rows: 1
    }
  }, "import_id,retention_expires_at,import_status,file_name");
  assert.ok(importRow.retention_expires_at, "Database did not generate the import retention expiry.");

  const normalized = {
    record_fingerprint: sha256("SIL-API-ACCEPTANCE|" + RUN_TAG + "|" + userA.subject),
    platform: "instagram",
    entity_type: "brand",
    entity_key: "sil-ci-brand",
    entity_name: "SIL Synthetic Test Brand",
    topic_key: "brand-awareness",
    metric_key: "post_views",
    metric_value: 123,
    metric_unit: "views",
    period_start: "2026-12-01",
    period_end: "2026-12-07",
    observed_at: "2026-12-07T23:59:59Z",
    sample_size: 25,
    data_scope: "synthetic_demo_only",
    collection_method: "customer_upload",
    coverage_note: "Synthetic CI fixture; source not independently verified.",
    quality_score: null,
    rights_status: "customer_owned",
    permitted_uses: ["workspace_analysis"],
    license_reference: null,
    source_reference: SOURCE_MARKER,
    raw_content_retained: false,
    expires_at: importRow.retention_expires_at,
    dimensions: {},
    quality_flags: { origin: "ci_synthetic", source_claims_unverified: true }
  };
  const rpc = await dataApi(userA, "POST", "rpc/complete_dataset_import", {}, {
    p_import_id: importRow.import_id,
    p_records: [normalized]
  }, [200]);
  assert.equal(Number(rpc.body), 1, "Atomic import RPC did not confirm exactly one inserted row.");
  const [storedImport] = await readRows(userA, "dataset_imports", {
    select: "import_id,import_status,imported_rows,completed_at,retention_expires_at",
    import_id: "eq." + importRow.import_id
  });
  assert.equal(storedImport.import_status, "completed");
  assert.equal(Number(storedImport.imported_rows), 1);
  const records = await readRows(userA, "dataset_records", {
    select: "record_id,import_id,data_scope,source_reference,expires_at",
    dataset_id: "eq." + dataset.dataset_id
  });
  assert.equal(records.length, 1);
  assert.equal(records[0].import_id, importRow.import_id);
  assert.equal(records[0].data_scope, "synthetic_demo_only");
  assert.equal(records[0].source_reference, SOURCE_MARKER);
  assert.equal(records[0].expires_at, importRow.retention_expires_at);
  logPass("Atomic CSV import persistence", "completed manifest, exact row count, synthetic marker and DB-generated expiry reconciled");

  const report = await insert(userA, "saved_reports", {
    org_id: org.org_id,
    workspace_id: workspace.workspace_id,
    client_id: client.client_id,
    report_name: "SIL Synthetic Delivery Guard " + RUN_TAG,
    report_type: "brand_performance",
    report_config: {
      dataset_id: dataset.dataset_id,
      report_period_start: "2026-12-01",
      report_period_end: "2026-12-07",
      business_question: "Confirm a synthetic-only snapshot cannot be approved or delivered.",
      primary_entity: "SIL Synthetic Test Brand",
      ci_fixture: true
    },
    report_status: "draft",
    created_by: userA.subject
  }, "report_id,org_id,workspace_id,client_id,report_name,report_config,report_status,created_by");
  const reportRead = await readRows(userA, "saved_reports", { select: "report_id,report_config", report_id: "eq." + report.report_id });
  assert.equal(reportRead.length, 1);
  assert.equal(reportRead[0].report_config.dataset_id, dataset.dataset_id);
  logPass("A created and retrieved a report brief", "report remains draft and is linked to the test dataset");

  const bOwn = await createTenant(userB, "B");
  const crossOrg = await readRows(userB, "organizations", { select: "org_id", org_id: "eq." + org.org_id });
  const crossClient = await readRows(userB, "clients", { select: "client_id", client_id: "eq." + client.client_id });
  const crossDataset = await readRows(userB, "datasets", { select: "dataset_id", dataset_id: "eq." + dataset.dataset_id });
  assert.deepEqual(crossOrg, []);
  assert.deepEqual(crossClient, []);
  assert.deepEqual(crossDataset, []);
  logPass("B cannot read A's organization, client or dataset", "actual signed B token returns RLS-filtered empty results");

  const forbidden = await dataApi(userB, "POST", "clients", {}, {
    org_id: org.org_id,
    workspace_id: workspace.workspace_id,
    name: "SIL unauthorized write " + RUN_TAG,
    industry: "Should be denied",
    market_region: "Cross-tenant",
    created_by: userB.subject
  }, [401, 403]);
  assert.ok([401, 403].includes(forbidden.response.status), "Cross-tenant insert unexpectedly succeeded.");
  const leaked = await readRows(userA, "clients", {
    select: "client_id,name",
    name: "eq.SIL unauthorized write " + RUN_TAG
  });
  assert.deepEqual(leaked, []);
  logPass("B's cross-tenant client write is denied", "PostgREST rejected the insert and A verified no row was created");

  await ensureDatasetDeletionRequest(tenantA);

  return {
    aOrgId: org.org_id,
    aWorkspaceId: workspace.workspace_id,
    aDatasetId: dataset.dataset_id,
    bOrgId: bOwn.org.org_id,
    subjects: [userA.subject, userB.subject]
  };
}

async function cleanupMailbox(mailbox) {
  if (!mailbox) return;
  try {
    const endpoint = mailbox.provider === "tempmailkey"
      ? mailbox.baseUrl + "/inbox"
      : mailbox.baseUrl + "/inbox/" + encodeURIComponent(mailbox.address);
    const result = await fetch(endpoint, {
      method: "DELETE",
      headers: { Authorization: "Bearer " + mailbox.token },
      signal: AbortSignal.timeout(10000)
    });
    mailbox.cleanupHttpStatus = result.status;
    if (result.ok) {
      mailbox.cleanupStatus = "deleted";
      mailbox.cleanupError = null;
      logPass("Disposable OTP mailbox cleanup", mailbox.provider + " inbox and messages deleted");
    } else {
      mailbox.cleanupStatus = "delete_rejected";
      mailbox.cleanupError = "Mailbox provider returned HTTP " + result.status + ".";
      console.error("CLEANUP_WARNING mailbox deletion returned HTTP " + result.status);
    }
  } catch (error) {
    mailbox.cleanupStatus = "delete_failed";
    mailbox.cleanupError = safeErrorLabel(error);
    console.error("CLEANUP_WARNING mailbox deletion: " + safeErrorLabel(error));
  }
}
async function cleanupTenant(tenant) {
  if (!tenant) return;
  tenant.cleanupDisposition = "state_unconfirmed";

  // Empty CI tenants contain no governed dataset and may be removed by their
  // own verified owner session. Never use this path when a dataset exists.
  const organizations = await readRows(tenant.user, "organizations", {
    select: "org_id,owner_subject",
    org_id: "eq." + tenant.orgId
  });

  if (organizations.length === 0) {
    // A definite 4xx rejection means the initial organization write did not
    // create a row. For network/5xx ambiguity, keep the mailbox recoverable.
    if (tenant.organizationWriteSucceeded === false
        && tenant.organizationWriteStatus >= 400
        && tenant.organizationWriteStatus < 500) {
      tenant.organizationDeleted = true;
      tenant.cleanupDisposition = "not_created";
      logPass(tenant.label + " empty organization cleanup",
        "organization insert was rejected before a row was created");
    } else {
      console.error("CLEANUP_BLOCKED organization state could not be confirmed for " +
        tenant.label + " org_id=" + tenant.orgId +
        "; preserving its OTP inbox and Auth identity.");
    }
    return;
  }

  assert.equal(organizations.length, 1, "Expected one owner-visible CI organization during cleanup.");
  assert.equal(organizations[0].owner_subject, tenant.user.subject,
    "Refusing empty-tenant cleanup because the organization owner does not match the verified user.");

  const datasets = await readRows(tenant.user, "datasets", {
    select: "dataset_id",
    org_id: "eq." + tenant.orgId
  });

  if (datasets.length === 0) {
    // The Data API role has no organization DELETE grant. Record that the
    // verified owner sees an empty, synthetic-only tenant, then leave final
    // organization/Auth-user removal to the isolated staging operator.
    tenant.emptyTenantVerified = true;
    tenant.cleanupDisposition = "operator_action_required_empty_tenant";
    logPass(tenant.label + " empty organization verification",
      "verified owner read-back confirms no datasets exist; no data-deletion bypass attempted");
    console.log("CLEANUP_REQUIRED_EMPTY " + tenant.label +
      " org_id=" + tenant.orgId +
      " auth_subject=" + tenant.user.subject +
      " — remove the empty organization and Auth identity through the isolated staging operator.");
    return;
  }

  // Dataset deletion is intentionally operator-only in SIL. Never try to bypass
  // that control with direct DELETE grants or a client-privileged RPC.
  tenant.cleanupDisposition = tenant.deletionRequestRecorded
    ? "operator_action_required_dataset_deletion"
    : "blocked_missing_deletion_request";
  console.log("CLEANUP_REQUIRED " + tenant.label +
    " org_id=" + tenant.orgId +
    " workspace_id=" + (tenant.workspaceId || "<not-created>") +
    " dataset_id=" + (tenant.datasetId || "<not-created>") +
    " deletion_request_recorded=" + String(tenant.deletionRequestRecorded) +
    " auth_subject=" + tenant.user.subject +
    " — remove through the staging operator deletion workflow after acceptance.");
}

function writeAcceptanceArtifact(status, error) {
  const cleanupTenants = tenants.map(tenant => ({
    label: tenant.label,
    org_id: tenant.orgId,
    workspace_id: tenant.workspaceId,
    client_id: tenant.clientId,
    dataset_id: tenant.datasetId,
    auth_subject: tenant.user.subject,
    auth_email: tenant.user.email,
    mailbox_provider: tenant.user.mailbox.provider,
    organization_deleted: tenant.organizationDeleted,
    empty_tenant_verified: tenant.emptyTenantVerified === true,
    organization_write_status: tenant.organizationWriteStatus,
    organization_cleanup_error: tenant.organizationCleanupError || null,
    cleanup_disposition: tenant.cleanupDisposition || "state_unconfirmed",
    deletion_request_recorded: tenant.deletionRequestRecorded,
    deletion_request_error: tenant.deletionRequestError
  }));
  const cleanupSummary = summarizeAcceptanceCleanup(tenants, mailboxes);
  const result = {
    status,
    acceptance_status: status,
    cleanup_status: cleanupSummary.cleanup_status,
    cleanup_summary: cleanupSummary,
    mailbox_cleanups: mailboxes.map(mailbox => ({
      provider: mailbox.provider,
      cleanup_status: mailbox.cleanupStatus || "not_attempted",
      http_status: mailbox.cleanupHttpStatus || null,
      error: mailbox.cleanupError || null
    })),
    completed_at: new Date().toISOString(),
    elapsed_seconds: Math.round((Date.now() - startedAt) / 1000),
    results,
    test_auth_subjects: users.map(user => user.subject),
    test_tenants: cleanupTenants.map(item => item.org_id),
    test_datasets: cleanupTenants.filter(item => item.dataset_id).map(item => ({
      org_id: item.org_id,
      workspace_id: item.workspace_id,
      dataset_id: item.dataset_id,
      deletion_request_recorded: item.deletion_request_recorded
    })),
    cleanup_tenants: cleanupTenants,
    failure: error ? safeErrorLabel(error) : null,
    cleanup: "Owner-verified empty organizations and data-bearing datasets are listed for the isolated staging operator; only datasets with deletion_request_recorded=true are eligible for guarded completion."
  };
  fs.mkdirSync(path.join(process.cwd(), "test-results"), { recursive: true });
  fs.writeFileSync(
    path.join(process.cwd(), "test-results/sil-neon-authenticated-api-acceptance.json"),
    JSON.stringify(result, null, 2)
  );
  console.log("ACCEPTANCE_RESULT " + JSON.stringify(result));
}
async function main() {
  assert.equal(new URL(APP_ORIGIN).origin, "https://sil-agency-ui-preview.vercel.app");
  console.log("SIL authenticated API acceptance — staging branch only; disposable email identities and synthetic records.");
  let runError = null;
  try {
    const userA = await provisionVerifiedUser("Identity A");
    const userB = await provisionVerifiedUser("Identity B");
    await runDataApiJourney(userA, userB);
    logPass("Full signed-identity RLS acceptance", "two independent Neon Auth users exercised the real Data API");
  } catch (error) {
    runError = error;
    throw error;
  } finally {
    // If a test failed after creating a dataset, use the still-live signed user
    // session to record its guarded deletion request before any OTP inbox is removed.
    for (const tenant of tenants.slice().reverse()) {
      if (tenant.datasetId && !tenant.deletionRequestRecorded) {
        try {
          await ensureDatasetDeletionRequest(tenant);
        } catch (error) {
          tenant.deletionRequestError = {
            code: error && error.responseBody && error.responseBody.code || error.code || null,
            message: safeErrorLabel(error)
          };
          console.error("CLEANUP_BLOCKED deletion request could not be recorded for " +
            tenant.label + " org_id=" + tenant.orgId + " dataset_id=" + tenant.datasetId +
            ": " + safeErrorLabel(error));
        }
      }
      try {
        await cleanupTenant(tenant);
      } catch (error) {
        tenant.organizationCleanupError = safeErrorLabel(error);
        tenant.cleanupDisposition = "state_unconfirmed";
        console.error("CLEANUP_BLOCKED owner-scoped tenant cleanup failed for " +
          tenant.label + " org_id=" + tenant.orgId +
          ": " + safeErrorLabel(error));
      }
    }

    for (const mailbox of mailboxes) {
      if (!canDeleteMailboxForUser(mailbox.userSubject, tenants)) {
        mailbox.cleanupStatus = "retained_for_identity_safety";
        mailbox.cleanupError = "A tenant owned by this identity was not proven safe for mailbox removal.";
        console.error("CLEANUP_BLOCKED OTP inbox retained because a data-bearing tenant owned by " +
          String(mailbox.userSubject || "<unknown>") +
          " has no confirmed deletion request. The Auth identity must not be removed.");
        continue;
      }
      await cleanupMailbox(mailbox);
    }
    writeAcceptanceArtifact(runError ? "failed" : "passed", runError);
  }
}

main().catch(error => {
  console.error("SIL authenticated API acceptance failed: " + safeErrorLabel(error));
  process.exitCode = 1;
});
