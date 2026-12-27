import test from "node:test";
import assert from "node:assert/strict";
import { createFeedbackHandler, validateFeedbackPayload } from "../api/feedback.js";

function response() {
  return {
    statusCode: 200,
    headers: {},
    payload: null,
    ended: false,
    setHeader(name, value) { this.headers[name] = value; },
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.payload = payload; return this; },
    end() { this.ended = true; return this; },
  };
}

function validPayload(overrides = {}) {
  return {
    feedback_type: "bug",
    respondent_role: "analyst",
    issue_category: "usability",
    message: "The report filter stops responding after I switch workspaces.",
    consent: true,
    source_path: "/agency.html",
    ...overrides,
  };
}

function sqlMock({ rateCount = 1 } = {}) {
  const calls = [];
  const sql = async (strings, ...values) => {
    const query = strings.join("?");
    calls.push({ query, values });
    if (query.includes("INSERT INTO sil_feedback.rate_limits")) return [{ request_count: rateCount }];
    if (query.includes("INSERT INTO sil_feedback.submissions")) return [{
      submission_id: "79b4a596-4e4c-4c38-9b76-1a26c41dd702",
      created_at: "2026-12-27T00:00:00.000Z",
    }];
    return [];
  };
  return { calls, neonClient: () => sql };
}

async function invoke(payload, overrides = {}) {
  const mock = sqlMock(overrides);
  const handler = createFeedbackHandler({
    neonClient: mock.neonClient,
    env: {
      VERCEL_ENV: "preview",
      SIL_FEEDBACK_DATABASE_URL: "postgresql://preview.invalid/db",
      SIL_FEEDBACK_RATE_LIMIT_SECRET: "test-only-secret",
    },
    getAddress: () => "203.0.113.8",
  });
  const res = response();
  await handler({
    method: "POST",
    headers: { "content-type": "application/json" },
    body: payload,
  }, res);
  return { res, ...mock };
}

test("valid feedback stores a submission and only a keyed IP digest", async () => {
  const { res, calls } = await invoke(validPayload());
  assert.equal(res.statusCode, 201);
  assert.equal(res.payload.ok, true);
  const rate = calls.find((call) => call.query.includes("INSERT INTO sil_feedback.rate_limits"));
  assert.equal(rate.values[0].length, 64);
  assert.notEqual(rate.values[0], "203.0.113.8");
  assert.ok(calls.some((call) => call.query.includes("INSERT INTO sil_feedback.submissions")));
});

test("report feedback requires a reference, version, usefulness and action", () => {
  const missing = validateFeedbackPayload(validPayload({
    feedback_type: "report_feedback",
    message: "",
  }));
  assert.equal(missing.ok, false);

  const valid = validateFeedbackPayload(validPayload({
    feedback_type: "report_feedback",
    message: "",
    report_reference: "report-123",
    report_version: "4",
    usefulness: "partly_useful",
    action_taken: "investigated",
  }));
  assert.equal(valid.ok, true);
  assert.equal(valid.value.message, null);
});

test("pilot requests require a reply address", () => {
  const result = validateFeedbackPayload(validPayload({
    feedback_type: "pilot_request",
    contact_email: "",
    issue_category: "pilot_interest",
  }));
  assert.equal(result.ok, false);
});

test("honeypot submissions are accepted without database writes", async () => {
  const { res, calls } = await invoke(validPayload({ website: "spam.example" }));
  assert.equal(res.statusCode, 202);
  assert.equal(calls.length, 0);
});

test("rate limit stops the sixth hourly submission", async () => {
  const { res, calls } = await invoke(validPayload(), { rateCount: 6 });
  assert.equal(res.statusCode, 429);
  assert.equal(calls.filter((call) => call.query.includes("INSERT INTO sil_feedback.submissions")).length, 0);
});

test("production environment fails closed", async () => {
  const mock = sqlMock();
  const handler = createFeedbackHandler({
    neonClient: mock.neonClient,
    env: { VERCEL_ENV: "production", SIL_FEEDBACK_DATABASE_URL: "set", SIL_FEEDBACK_RATE_LIMIT_SECRET: "set" },
  });
  const res = response();
  await handler({
    method: "POST",
    headers: { "content-type": "application/json" },
    body: validPayload(),
  }, res);
  assert.equal(res.statusCode, 404);
  assert.equal(mock.calls.length, 0);
});

test("consent is required", () => {
  const result = validateFeedbackPayload(validPayload({ consent: false }));
  assert.equal(result.ok, false);
});

test("oversized JSON is rejected even when Content-Length is absent", async () => {
  const mock = sqlMock();
  const handler = createFeedbackHandler({
    neonClient: mock.neonClient,
    env: {
      VERCEL_ENV: "preview",
      SIL_FEEDBACK_DATABASE_URL: "postgresql://preview.invalid/db",
      SIL_FEEDBACK_RATE_LIMIT_SECRET: "test-only-secret",
    },
    getAddress: () => "203.0.113.8",
  });
  const res = response();
  await handler({
    method: "POST",
    headers: { "content-type": "application/json" },
    body: { ...validPayload(), unexpected: "x".repeat(9_000) },
  }, res);
  assert.equal(res.statusCode, 413);
  assert.equal(mock.calls.length, 0);
});
