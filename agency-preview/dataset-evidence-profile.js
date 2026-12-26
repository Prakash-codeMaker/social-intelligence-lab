export const DATASET_EVIDENCE_PROFILE_VERSION = "sil/dataset-evidence-profile/1.0";

const WEIGHTED_FIELDS = Object.freeze([
  { key: "source_reference", label: "Source references", weight: 20 },
  { key: "collection_method", label: "Explicit collection method", weight: 15 },
  { key: "measurement_window", label: "Valid measurement window", weight: 20 },
  { key: "metric_definition", label: "Metric dictionary match", weight: 15 },
  { key: "sample_size", label: "Valid sample size", weight: 10 },
  { key: "rights_and_permitted_uses", label: "Rights and permitted-use labels", weight: 20 }
]);

const isPresent = value => value !== null && value !== undefined && String(value).trim() !== "";

function isCalendarDate(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value + "T00:00:00.000Z");
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function isValidSampleSize(value) {
  if (typeof value !== "number" && typeof value !== "string") return false;
  if (typeof value === "string" && !value.trim()) return false;
  const number = Number(value);
  return Number.isSafeInteger(number) && number > 0;
}

function hasExplicitCollectionMethod(row) {
  if (!isPresent(row?.collection_method)) return false;
  if (row?.quality_flags?.source_collection_method_user_supplied === true) return true;
  if (isPresent(row?.source_connection_id)) return true;
  return String(row.collection_method).trim().toLowerCase() !== "customer_upload";
}

function hasValidMeasurementWindow(row) {
  const start = String(row?.period_start || "");
  const end = String(row?.period_end || "");
  const observedAt = row?.observed_at;
  if (!isCalendarDate(start) || !isCalendarDate(end) || start > end || !isPresent(observedAt)) return false;
  const observed = new Date(observedAt);
  if (!Number.isFinite(observed.getTime())) return false;
  const observedDay = observed.toISOString().slice(0, 10);
  return observedDay >= start && observedDay <= end;
}

function ratio(count, total) {
  return total ? Math.round(count / total * 1000) / 10 : 0;
}

/**
 * Build a complete-dataset evidence profile. The score measures metadata
 * completeness only; it is deliberately not a source-authenticity or legal
 * rights score. Callers must pass every dataset row and the complete import
 * registry, or mark the result incomplete.
 */
export function buildDatasetEvidenceProfile({
  rows = [],
  importBatches = [],
  metricDefinitions = [],
  registryComplete = true,
  assessedAt = new Date().toISOString()
} = {}) {
  if (!Array.isArray(rows)) throw new TypeError("Dataset evidence rows must be an array.");
  if (!Array.isArray(importBatches)) throw new TypeError("Dataset import batches must be an array.");
  if (!Array.isArray(metricDefinitions)) throw new TypeError("Metric definitions must be an array.");
  if (typeof registryComplete !== "boolean") throw new TypeError("registryComplete must be a boolean.");

  const total = rows.length;
  const metricKeys = new Set(metricDefinitions.map(item => String(item?.metric_key || "")).filter(Boolean));
  const checks = {
    source_reference: row => isPresent(row?.source_reference),
    collection_method: hasExplicitCollectionMethod,
    measurement_window: hasValidMeasurementWindow,
    metric_definition: row => metricKeys.has(String(row?.metric_key || "")),
    sample_size: row => isValidSampleSize(row?.sample_size),
    rights_and_permitted_uses: row => isPresent(row?.rights_status)
      && Array.isArray(row?.permitted_uses) && row.permitted_uses.some(isPresent)
  };

  const coverage = WEIGHTED_FIELDS.map(field => {
    const present = rows.filter(checks[field.key]).length;
    const invalid = field.key === "sample_size"
      ? rows.filter(row => isPresent(row?.sample_size) && !isValidSampleSize(row.sample_size)).length
      : field.key === "measurement_window"
        ? rows.filter(row => {
          const hasAnyWindow = isPresent(row?.period_start) || isPresent(row?.period_end) || isPresent(row?.observed_at);
          return hasAnyWindow && !hasValidMeasurementWindow(row);
        }).length
        : 0;
    return {
      key: field.key,
      label: field.label,
      weight: field.weight,
      records_present: present,
      missing: Math.max(0, total - present - invalid),
      invalid,
      coverage_percent: ratio(present, total)
    };
  });

  const metadataCoverageScore = total
    ? Math.round(coverage.reduce((sum, field) => sum + field.weight * field.coverage_percent / 100, 0))
    : 0;

  const importStatusById = new Map();
  const importStatusCounts = { completed: 0, pending: 0, failed: 0, unknown: 0 };
  for (const batch of importBatches) {
    const id = String(batch?.import_id || "");
    const status = String(batch?.import_status || "").trim().toLowerCase();
    if (!id) continue;
    importStatusById.set(id, status);
    if (status === "completed") importStatusCounts.completed++;
    else if (status === "failed") importStatusCounts.failed++;
    else if (status === "queued" || status === "pending" || status === "processing") importStatusCounts.pending++;
    else importStatusCounts.unknown++;
  }

  const importRecordCounts = {
    linked_to_completed: 0,
    linked_to_pending: 0,
    linked_to_failed: 0,
    linked_to_unknown: 0,
    missing_import_id: 0,
    missing_import_batch: 0
  };
  for (const row of rows) {
    const importId = String(row?.import_id || "");
    if (!importId) {
      importRecordCounts.missing_import_id++;
      continue;
    }
    if (!importStatusById.has(importId)) {
      importRecordCounts.missing_import_batch++;
      continue;
    }
    const status = importStatusById.get(importId);
    if (status === "completed") importRecordCounts.linked_to_completed++;
    else if (status === "failed") importRecordCounts.linked_to_failed++;
    else if (status === "queued" || status === "pending" || status === "processing") importRecordCounts.linked_to_pending++;
    else importRecordCounts.linked_to_unknown++;
  }
  const unresolvedImportRecords = importRecordCounts.missing_import_id
    + importRecordCounts.missing_import_batch
    + importRecordCounts.linked_to_pending
    + importRecordCounts.linked_to_failed
    + importRecordCounts.linked_to_unknown;
  const unresolvedImportBatches = importStatusCounts.pending + importStatusCounts.unknown;
  const importReconciliation = {
    import_batch_count: importBatches.length,
    statuses: importStatusCounts,
    records: importRecordCounts,
    unresolved_records: unresolvedImportRecords,
    unresolved_batches: unresolvedImportBatches,
    registry_complete: registryComplete,
    reconciled: registryComplete && unresolvedImportRecords === 0 && unresolvedImportBatches === 0
  };

  const syntheticRows = rows.filter(row =>
    String(row?.data_scope || "").toLowerCase() === "synthetic_demo_only"
    || /^SYNTHETIC-DEMO-NOT-REAL/i.test(String(row?.source_reference || ""))).length;
  const rawContentRetainedRows = rows.filter(row => row?.raw_content_retained === true).length;
  const invalidSampleSizeRows = coverage.find(field => field.key === "sample_size")?.invalid || 0;
  const invalidMeasurementWindowRows = coverage.find(field => field.key === "measurement_window")?.invalid || 0;
  const missingMetricDefinitionRows = coverage.find(field => field.key === "metric_definition")?.missing || 0;
  const expiredRows = rows.filter(row => {
    if (!isPresent(row?.expires_at)) return false;
    const expiry = new Date(row.expires_at);
    const reference = new Date(assessedAt);
    return Number.isFinite(expiry.getTime()) && Number.isFinite(reference.getTime()) && expiry.getTime() <= reference.getTime();
  }).length;

  const recordIds = rows.map(row => String(row?.record_id || "")).filter(Boolean);
  const fingerprints = rows.map(row => String(row?.record_fingerprint || "")).filter(Boolean);
  const duplicateRecordIds = recordIds.length - new Set(recordIds).size;
  const duplicateFingerprints = fingerprints.length - new Set(fingerprints).size;

  const fullyDescribedRecords = rows.filter(row => WEIGHTED_FIELDS.every(field => checks[field.key](row))).length;
  const coverageGaps = coverage.filter(field => field.coverage_percent < 100).length;
  const reviewRequired = !importReconciliation.reconciled || importStatusCounts.failed > 0 || (total > 0 && (
    coverageGaps > 0
    || syntheticRows > 0
    || rawContentRetainedRows > 0
    || expiredRows > 0
    || duplicateRecordIds > 0
    || duplicateFingerprints > 0
  ));

  return {
    schema_version: DATASET_EVIDENCE_PROFILE_VERSION,
    assessed_at: assessedAt,
    records_assessed: total,
    metadata_coverage_score: metadataCoverageScore,
    score_definition: "Weighted completeness of six declared metadata dimensions. Not a measure of source authenticity, accuracy, representativeness or legal permission.",
    score_weights: WEIGHTED_FIELDS.map(({ key, label, weight }) => ({ key, label, weight })),
    coverage,
    fully_described_records: fullyDescribedRecords,
    import_reconciliation: importReconciliation,
    quality_signals: {
      failed_import_batches: importStatusCounts.failed,
      synthetic_demo_rows: syntheticRows,
      raw_content_retained_rows: rawContentRetainedRows,
      invalid_sample_size_rows: invalidSampleSizeRows,
      invalid_measurement_window_rows: invalidMeasurementWindowRows,
      missing_metric_definition_rows: missingMetricDefinitionRows,
      expired_rows: expiredRows,
      duplicate_record_ids: duplicateRecordIds,
      duplicate_fingerprints: duplicateFingerprints
    },
    independent_source_verification: "not_performed",
    review_required: reviewRequired,
    status: total === 0 && !reviewRequired ? "empty" : reviewRequired ? "review_required" : "no_profile_flags"
  };
}
