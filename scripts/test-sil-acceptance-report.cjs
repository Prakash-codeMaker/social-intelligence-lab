"use strict";

const assert = require("node:assert/strict");
const {
  buildAcceptanceReport,
  redactSensitiveMessage,
  renderAcceptanceSummary
} = require("./sil-acceptance-report.cjs");

const results = [{ name: "JWT tenant isolation", detail: "cross-tenant access denied" }];
const completedAt = "2026-12-27T13:30:00.000Z";

const passed = buildAcceptanceReport(results, { completedAt });
assert.equal(passed.status, "PASS_SYNTHETIC_NEGATIVE_PATH_ONLY");
assert.equal(passed.scope, "synthetic_negative_path_only");
assert.equal(passed.completed_at, completedAt);
assert.equal(passed.customer_data_used, false);
assert.equal(passed.positive_customer_report_delivery_verified, false);
assert.equal(passed.production_release_authorized, false);
assert.match(renderAcceptanceSummary(passed), /PASS — synthetic negative-path only/);
assert.match(renderAcceptanceSummary(passed), /Not established/);

const bypass = "vercel-bypass-secret-value";
const email = "staging-user@example.test";
const password = "synthetic-password-value";
const bearer = "Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJzYW1wbGUifQ.signaturevalue";
const rawFailure = new Error("Failure for " + email + " password " + password + " bypass " + bypass + " " + bearer);
const failed = buildAcceptanceReport(results, {
  status: "FAILED",
  failureMessage: rawFailure,
  secrets: [bypass, email, password],
  completedAt
});
assert.equal(failed.status, "FAILED");
assert.ok(failed.failure.includes("[redacted]"));
assert.ok(!failed.failure.includes(bypass));
assert.ok(!failed.failure.includes(email));
assert.ok(!failed.failure.includes(password));
assert.ok(!failed.failure.includes("eyJhbGciOiJIUzI1NiJ9"));
assert.match(renderAcceptanceSummary(failed), /Overall result: FAILED/);
assert.match(renderAcceptanceSummary(failed), /Failure:/);

const shortMessage = redactSensitiveMessage(new Error("safe diagnostic"), []);
assert.equal(shortMessage, "safe diagnostic");

console.log("PASS: acceptance reporting distinguishes pass/failure and redacts credentials and bearer tokens");
