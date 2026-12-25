export const DATASET_RETENTION_SCHEMA = "sil/dataset-retention/v1";
export const DATASET_DELETION_REQUEST_SCHEMA = "sil/dataset-deletion-request/v1";
export const MIN_RETENTION_DAYS = 30;
export const MAX_RETENTION_DAYS = 3650;
export const DEFAULT_RETENTION_DAYS = 365;

export function validateRetentionDays(value) {
  const normalized = typeof value === "number" ? value : String(value ?? "").trim();
  if ((typeof normalized === "string" && !/^[0-9]+$/.test(normalized)) ||
      !Number.isSafeInteger(Number(normalized))) {
    throw new TypeError("Retention must be a whole number of days.");
  }
  const days = Number(normalized);
  if (days < MIN_RETENTION_DAYS || days > MAX_RETENTION_DAYS) {
    throw new RangeError("Retention must be between 30 and 3,650 days.");
  }
  return days;
}

export function buildDatasetRetentionPolicy({
  retentionDays,
  configuredAt = new Date().toISOString(),
  configuredBy = null,
  scope = "future_imports_only"
} = {}) {
  const days = validateRetentionDays(retentionDays);
  const timestamp = new Date(configuredAt);
  if (!Number.isFinite(timestamp.getTime())) {
    throw new TypeError("A valid retention policy configuration timestamp is required.");
  }
  if (scope !== "future_imports_only") {
    throw new TypeError("Only future-import retention can be configured by this workflow.");
  }
  return {
    schema: DATASET_RETENTION_SCHEMA,
    retention_days: days,
    effective_scope: scope,
    configured_at: timestamp.toISOString(),
    configured_by: configuredBy ? String(configuredBy).slice(0, 180) : null
  };
}

export function datasetRetentionDays(dataset) {
  const policy = dataset?.methodology?.retention_policy;
  if (!policy || policy.schema !== DATASET_RETENTION_SCHEMA ||
      policy.effective_scope !== "future_imports_only") return null;
  try {
    return validateRetentionDays(policy.retention_days);
  } catch {
    return null;
  }
}

export function calculateRetentionExpiry(importedAt, retentionDays) {
  const days = validateRetentionDays(retentionDays);
  const date = new Date(importedAt);
  if (!Number.isFinite(date.getTime())) {
    throw new TypeError("A valid import timestamp is required to calculate record expiry.");
  }
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString();
}

export function applyRetentionExpiry(rows, expiryTimestamp) {
  if (!Array.isArray(rows)) throw new TypeError("Rows must be an array.");
  const expiry = new Date(expiryTimestamp);
  if (!Number.isFinite(expiry.getTime())) throw new TypeError("A valid retention expiry is required.");
  const normalizedExpiry = expiry.toISOString();
  return rows.map(row => {
    if (!row || typeof row !== "object" || Array.isArray(row)) {
      throw new TypeError("Every retained observation must be an object.");
    }
    return { ...row, expires_at: normalizedExpiry };
  });
}

const DELETION_ACTIONS = new Set([
  "data.deletion.requested",
  "data.deletion.cancelled",
  "data.deletion.completed",
  "data.deletion.rejected"
]);

export function latestDatasetDeletionRequest(events = [], datasetId = "") {
  if (!Array.isArray(events)) throw new TypeError("Deletion events must be an array.");
  const matching = events
    .filter(event => event?.target_type === "dataset" &&
      String(event?.target_id ?? "") === String(datasetId) &&
      DELETION_ACTIONS.has(event?.action))
    .sort((a, b) => String(b?.occurred_at ?? "").localeCompare(String(a?.occurred_at ?? "")));
  const event = matching[0] || null;
  if (!event) return { status: "none", event: null };
  const states = {
    "data.deletion.requested": "pending_operator_review",
    "data.deletion.cancelled": "cancelled",
    "data.deletion.completed": "completed",
    "data.deletion.rejected": "rejected"
  };
  return { status: states[event.action], event };
}

export function buildDatasetDeletionRequestMetadata({
  dataset,
  requestedAt = new Date().toISOString()
} = {}) {
  if (!dataset?.dataset_id) throw new TypeError("A saved dataset is required.");
  const timestamp = new Date(requestedAt);
  if (!Number.isFinite(timestamp.getTime())) throw new TypeError("A valid deletion request timestamp is required.");
  return {
    schema: DATASET_DELETION_REQUEST_SCHEMA,
    requested_at: timestamp.toISOString(),
    requested_scope: "dataset_records_and_linked_import_metadata",
    status: "pending_operator_review",
    execution_mode: "manual_operator_required",
    customer_data_copied_into_request: false,
    note: "This request records intent only. It does not delete records, reports, imports, audit history or backups."
  };
}

export function excludeExpiredObservations(rows, now = new Date().toISOString()) {
  if (!Array.isArray(rows)) throw new TypeError("Rows must be an array.");
  const reference = new Date(now);
  if (!Number.isFinite(reference.getTime())) throw new TypeError("A valid reference timestamp is required.");
  const cutoff = reference.getTime();
  const active = [];
  let expiredCount = 0;
  for (const row of rows) {
    if (!row || typeof row !== "object" || Array.isArray(row)) {
      throw new TypeError("Every observation must be an object.");
    }
    if (row.expires_at) {
      const expiry = new Date(row.expires_at);
      if (Number.isFinite(expiry.getTime()) && expiry.getTime() <= cutoff) {
        expiredCount++;
        continue;
      }
    }
    active.push(row);
  }
  return { rows: active, expiredRowsExcluded: expiredCount };
}

export function buildDatasetDeletionCancellationMetadata({
  dataset,
  priorRequestEventId,
  cancelledAt = new Date().toISOString()
} = {}) {
  if (!dataset?.dataset_id) throw new TypeError("A saved dataset is required.");
  if (typeof priorRequestEventId !== "string" || !priorRequestEventId.trim()) {
    throw new TypeError("The prior deletion request event ID is required.");
  }
  const timestamp = new Date(cancelledAt);
  if (!Number.isFinite(timestamp.getTime())) throw new TypeError("A valid cancellation timestamp is required.");
  return {
    schema: DATASET_DELETION_REQUEST_SCHEMA,
    prior_request_event_id: priorRequestEventId.trim(),
    cancelled_at: timestamp.toISOString(),
    status: "cancelled",
    execution_mode: "manual_operator_required",
    note: "This cancellation records intent only. It does not reverse any deletion already performed by an operator."
  };
}

/**
 * Keeps only observations whose source import batch is fully committed.
 * Partially written queued/failed batches remain available for deduplication
 * and audit, but they must not become report evidence.
 */
export function excludeUncompletedImportObservations(rows, imports = []) {
  if (!Array.isArray(rows)) throw new TypeError("Rows must be an array.");
  if (!Array.isArray(imports)) throw new TypeError("Import batches must be an array.");

  const statuses = new Map();
  for (const batch of imports) {
    if (!batch || typeof batch !== "object" || Array.isArray(batch)) {
      throw new TypeError("Every import batch must be an object.");
    }
    const id = String(batch.import_id ?? "").trim();
    if (!id) continue;
    statuses.set(id, String(batch.import_status ?? "").trim().toLowerCase() || "unknown");
  }

  const included = [];
  const excludedRowsByStatus = {};
  let orphanRecordsExcluded = 0;
  for (const row of rows) {
    if (!row || typeof row !== "object" || Array.isArray(row)) {
      throw new TypeError("Every observation must be an object.");
    }
    const importId = String(row.import_id ?? "").trim();
    const status = importId ? (statuses.get(importId) || "missing") : "missing_import_id";
    if (status === "completed") {
      included.push(row);
    } else {
      excludedRowsByStatus[status] = (excludedRowsByStatus[status] || 0) + 1;
      if (status === "missing" || status === "missing_import_id") orphanRecordsExcluded++;
    }
  }

  let completedImportBatches = 0;
  let failedImportBatches = 0;
  let pendingImportBatches = 0;
  let unknownImportBatches = 0;
  for (const batch of imports) {
    const status = String(batch?.import_status ?? "").trim().toLowerCase();
    if (status === "completed") completedImportBatches++;
    else if (status === "failed") failedImportBatches++;
    else if (["queued", "processing", "validating", "pending"].includes(status)) pendingImportBatches++;
    else unknownImportBatches++;
  }

  const excludedRows = rows.length - included.length;
  return {
    rows: included,
    excludedRows,
    excludedRowsByStatus,
    orphanRecordsExcluded,
    completedImportBatches,
    failedImportBatches,
    pendingImportBatches,
    unknownImportBatches,
    unresolvedImportBatches: pendingImportBatches + unknownImportBatches
  };
}
