"use strict";

function redactSensitiveMessage(error, secrets = []) {
  let message = error && error.message ? error.message : String(error);
  for (const secret of secrets) {
    if (secret) message = message.split(String(secret)).join("[redacted]");
  }
  message = message.replace(/Bearer\\s+[A-Za-z0-9._~-]+/g, "Bearer [redacted]");
  message = message.replace(/\\beyJ[A-Za-z0-9_-]{10,}\\.[A-Za-z0-9_-]{10,}\\.[A-Za-z0-9_-]{10,}\\b/g, "[JWT redacted]");
  return message.slice(0, 1000);
}

function buildAcceptanceReport(results, options = {}) {
  const report = {
    completed_at: options.completedAt || new Date().toISOString(),
    status: options.status || "PASS_SYNTHETIC_NEGATIVE_PATH_ONLY",
    scope: "synthetic_negative_path_only",
    customer_data_used: false,
    positive_customer_report_delivery_verified: false,
    production_release_authorized: false,
    results: Array.isArray(results) ? results : []
  };

  if (options.failureMessage) {
    report.failure = redactSensitiveMessage(options.failureMessage, options.secrets || []);
  }

  return report;
}

function renderAcceptanceSummary(report) {
  const resultLabel = report.status === "FAILED"
    ? "FAILED"
    : "PASS — synthetic negative-path only";
  const lines = [
    "## SIL authenticated staging acceptance",
    "",
    "**Overall result: " + resultLabel + "**",
    "",
    "**Scope:** synthetic fixture only. This run checks that synthetic evidence is blocked from approval and client delivery, and that tenant isolation holds.",
    "",
    "**Not established:** successful customer-authorized report generation, Evidence Passport delivery, a customer pilot, or production readiness.",
    "",
    ...report.results.map(item => "- **PASS** " + item.name + (item.detail ? " — " + item.detail : ""))
  ];

  if (report.failure) lines.push("", "**Failure:** " + report.failure);
  return lines.join("\\n") + "\\n";
}

module.exports = {
  buildAcceptanceReport,
  redactSensitiveMessage,
  renderAcceptanceSummary
};
