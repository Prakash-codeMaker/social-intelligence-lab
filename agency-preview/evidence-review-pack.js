const MAX_PACK_BYTES = 5 * 1024 * 1024;
const MAX_OBSERVATIONS = 2000;
const MAX_RECORD_DIAGNOSTICS = 5000;
const VALID_DIAGNOSTIC_STATUSES = new Set(["accepted_with_warnings", "duplicate", "conflicting_duplicate", "rejected"]);
const VALID_DIAGNOSTIC_SEVERITIES = new Set(["info", "warning", "error"]);
const DIGEST_SCOPE = "UTF-8 compact JSON of all package fields before the integrity object was appended";
const VALID_STATUSES = new Set(["accepted", "accepted_with_warnings"]);

function isObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function requiredText(value, field, maxLength) {
  if (typeof value !== "string" || !value.trim() || value.length > maxLength) {
    throw new TypeError(field + " must be a non-empty string of " + maxLength + " characters or fewer.");
  }
  return value.trim();
}

function validDate(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(value + "T00:00:00.000Z");
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

function csvCell(value) {
  return '"' + String(value ?? "").replace(/"/g, '""') + '"';
}

function validateObservation(row, index) {
  const label = "Observation " + (index + 1);
  if (!isObject(row)) throw new TypeError(label + " must be an object.");
  if (!Number.isSafeInteger(row.source_record_number) || row.source_record_number < 2) {
    throw new TypeError(label + " has an invalid source record number.");
  }
  if (!VALID_STATUSES.has(row.preflight_status)) {
    throw new TypeError(label + " is not marked as accepted by the public preflight.");
  }
  requiredText(row.entity, label + " entity", 180);
  requiredText(row.metric, label + " metric", 120);
  requiredText(row.unit, label + " unit", 48);
  requiredText(row.platform, label + " platform", 80);
  requiredText(row.data_scope, label + " data scope", 220);
  requiredText(row.collection_method, label + " collection method", 120);
  if (!Number.isFinite(row.value)) throw new TypeError(label + " metric value must be a finite number.");
  if (!validDate(row.period_start) || !validDate(row.period_end) || row.period_end < row.period_start) {
    throw new TypeError(label + " reporting period is invalid.");
  }
  if (row.sample_size !== null && row.sample_size !== undefined &&
      (!Number.isSafeInteger(row.sample_size) || row.sample_size < 1)) {
    throw new TypeError(label + " sample size must be a positive safe whole number or null.");
  }
  if (row.source_reference !== null && row.source_reference !== undefined &&
      (typeof row.source_reference !== "string" || row.source_reference.length > 500)) {
    throw new TypeError(label + " source reference is invalid.");
  }
  if (row.permitted_uses !== null && row.permitted_uses !== undefined &&
      (typeof row.permitted_uses !== "string" || row.permitted_uses.length > 500)) {
    throw new TypeError(label + " permitted-use note is invalid.");
  }
  if (row.data_scope.toLowerCase() === "synthetic_demo_only" ||
      /^SYNTHETIC-DEMO-NOT-REAL/i.test(String(row.source_reference ?? ""))) {
    throw new TypeError("Synthetic demonstration observations cannot be imported as customer evidence.");
  }
  if (row.warnings !== undefined && !Array.isArray(row.warnings)) {
    throw new TypeError(label + " metadata warnings must be an array.");
  }
  return row;
}


function validateRecordDiagnostic(entry, index) {
  const label = "Record diagnostic " + (index + 1);
  if (!isObject(entry)) throw new TypeError(label + " must be an object.");
  if (!Number.isSafeInteger(entry.source_record_number) || entry.source_record_number < 2) {
    throw new TypeError(label + " has an invalid source record number.");
  }
  if (!VALID_DIAGNOSTIC_STATUSES.has(entry.status)) {
    throw new TypeError(label + " has an unsupported preflight status.");
  }
  if (!Array.isArray(entry.issues) || !entry.issues.length || entry.issues.length > 20) {
    throw new TypeError(label + " must contain between 1 and 20 value-free issue descriptions.");
  }
  const issues = entry.issues.map((issue, issueIndex) => {
    const issueLabel = label + " issue " + (issueIndex + 1);
    if (!isObject(issue)) throw new TypeError(issueLabel + " must be an object.");
    if (typeof issue.code !== "string" || !/^[A-Z0-9_]{1,80}$/.test(issue.code)) {
      throw new TypeError(issueLabel + " has an invalid issue code.");
    }
    if (!VALID_DIAGNOSTIC_SEVERITIES.has(issue.severity)) {
      throw new TypeError(issueLabel + " has an invalid severity.");
    }
    return {
      code: issue.code,
      severity: issue.severity,
      issue: requiredText(issue.issue, issueLabel + " description", 240),
      recommended_action: requiredText(issue.recommended_action, issueLabel + " recommended action", 500)
    };
  });
  return { source_record_number: entry.source_record_number, status: entry.status, issues };
}

export async function verifyEvidenceReviewPack(input, cryptoProvider = globalThis.crypto) {
  if (typeof input !== "string") throw new TypeError("Select an SIL analyst handoff JSON file.");
  if (new TextEncoder().encode(input).byteLength > MAX_PACK_BYTES) {
    throw new RangeError("Analyst handoff files are limited to 5 MB.");
  }
  let pack;
  try {
    pack = JSON.parse(input);
  } catch {
    throw new TypeError("The analyst handoff is not valid JSON.");
  }
  if (!isObject(pack)) throw new TypeError("The analyst handoff must contain a JSON object.");
  if (pack.schema_version !== "sil.evidence-review-pack/1.0") {
    throw new TypeError("This file is not a supported SIL Evidence Review Pack.");
  }
  if (pack.workflow_status !== "awaiting_analyst_review") {
    throw new TypeError("Only handoffs awaiting analyst review can be imported.");
  }
  if (!isObject(pack.integrity) ||
      pack.integrity.algorithm !== "SHA-256" ||
      pack.integrity.digest_scope !== DIGEST_SCOPE ||
      typeof pack.integrity.digest !== "string" ||
      !/^[a-f0-9]{64}$/.test(pack.integrity.digest)) {
    throw new TypeError("The handoff is missing its supported SHA-256 integrity digest.");
  }
  if (!cryptoProvider?.subtle?.digest) {
    throw new Error("This browser does not support SHA-256 verification. Use a current browser and try again.");
  }

  const { integrity, ...body } = pack;
  const digestBuffer = await cryptoProvider.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(JSON.stringify(body))
  );
  const actualDigest = Array.from(
    new Uint8Array(digestBuffer),
    byte => byte.toString(16).padStart(2, "0")
  ).join("");
  if (actualDigest !== integrity.digest) {
    throw new Error("The analyst handoff checksum does not match. The file may have changed after export; download a fresh pack.");
  }

  if (!isObject(pack.decision) ||
      (pack.decision.question !== null && pack.decision.question !== undefined &&
        (typeof pack.decision.question !== "string" || pack.decision.question.length > 500))) {
    throw new TypeError("The handoff decision question is invalid.");
  }
  if (!isObject(pack.assessment) ||
      !Number.isSafeInteger(pack.assessment.accepted_unique_observations) ||
      !Array.isArray(pack.normalized_aggregate_observations)) {
    throw new TypeError("The handoff assessment is incomplete.");
  }
  const observations = pack.normalized_aggregate_observations;
  if (!observations.length || observations.length > MAX_OBSERVATIONS ||
      observations.length !== pack.assessment.accepted_unique_observations) {
    throw new RangeError("The handoff must contain between 1 and 2,000 accepted observations, matching its assessment count.");
  }
  if (!isObject(pack.delivery_gate) ||
      pack.delivery_gate.analyst_review !== "required" ||
      pack.delivery_gate.client_delivery !== "blocked_pending_analyst_review") {
    throw new TypeError("The handoff does not carry the required analyst-review and delivery blocks.");
  }

  const recordNumbers = new Set();
  observations.forEach((row, index) => {
    validateObservation(row, index);
    if (recordNumbers.has(row.source_record_number)) {
      throw new TypeError("The handoff repeats a source record number.");
    }
    recordNumbers.add(row.source_record_number);
  });
  const sourceDiagnostics = pack.record_diagnostics ?? [];
  if (!Array.isArray(sourceDiagnostics) || sourceDiagnostics.length > MAX_RECORD_DIAGNOSTICS) {
    throw new RangeError("The handoff may contain up to 5,000 value-free record diagnostics.");
  }
  const diagnosticNumbers = new Set();
  const recordDiagnostics = sourceDiagnostics.map((entry, index) => {
    const diagnostic = validateRecordDiagnostic(entry, index);
    if (diagnosticNumbers.has(diagnostic.source_record_number)) {
      throw new TypeError("The handoff repeats a diagnostic source record number.");
    }
    diagnosticNumbers.add(diagnostic.source_record_number);
    return diagnostic;
  });

  return {
    pack,
    digest: actualDigest,
    observations,
    decisionQuestion: pack.decision.question || "",
    recordDiagnostics
  };
}

export function evidenceReviewPackToCsv(verifiedPack) {
  if (!verifiedPack || !Array.isArray(verifiedPack.observations) || !verifiedPack.observations.length) {
    throw new TypeError("Verify an analyst handoff before converting it to the import schema.");
  }
  const headers = [
    "platform", "entity_type", "entity_name", "entity_key", "topic_key",
    "metric_key", "metric_value", "metric_unit", "period_start", "period_end",
    "observed_at", "sample_size", "data_scope", "source_reference",
    "collection_method", "source_record_number", "source_permitted_uses_note"
  ];
  const rows = verifiedPack.observations.map(row => [
    row.platform,
    "other",
    row.entity,
    "",
    "",
    row.metric,
    row.value,
    row.unit,
    row.period_start,
    row.period_end,
    row.period_end + "T23:59:59.000Z",
    row.sample_size ?? "",
    row.data_scope,
    row.source_reference ?? "",
    row.collection_method,
    row.source_record_number,
    row.permitted_uses ?? ""
  ]);
  return [headers, ...rows]
    .map(row => row.map(csvCell).join(","))
    .join("\r\n") + "\r\n";
}
