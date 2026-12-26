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

const VALID_RIGHTS_STATUSES = new Set([
  "authorized", "restricted", "research_only", "customer_owned", "expired"
]);

function isValidRightsStatus(value) {
  return typeof value === "string" && VALID_RIGHTS_STATUSES.has(value.trim().toLowerCase());
}

function isValidPermittedUses(value) {
  if (!Array.isArray(value) || value.length === 0) return false;
  const seen = new Set();
  for (const item of value) {
    if (typeof item !== "string") return false;
    const normalized = item.trim().toLowerCase();
    if (!normalized || normalized.length > 120 || seen.has(normalized)) return false;
    seen.add(normalized);
  }
  return true;
}

function ratio(count, total) {
  return total ? Math.round(count / total * 1000) / 10 : 0;
}

function normalizeAssessmentWindow(value, readCounts) {
  if (value === null || value === undefined) return null;
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new TypeError("assessmentWindow must be an object when provided.");
  }
  if (typeof value.startedAt !== "string" || !value.startedAt.trim()
    || typeof value.completedAt !== "string" || !value.completedAt.trim()) {
    throw new TypeError("assessmentWindow requires startedAt and completedAt timestamps.");
  }
  const startedAtMs = Date.parse(value.startedAt);
  const completedAtMs = Date.parse(value.completedAt);
  if (!Number.isFinite(startedAtMs) || !Number.isFinite(completedAtMs)) {
    throw new TypeError("assessmentWindow timestamps must be valid dates.");
  }
  if (completedAtMs < startedAtMs) {
    throw new RangeError("assessmentWindow.completedAt cannot precede startedAt.");
  }
  return {
    started_at: new Date(startedAtMs).toISOString(),
    completed_at: new Date(completedAtMs).toISOString(),
    duration_ms: completedAtMs - startedAtMs,
    consistency: "best_effort_non_atomic",
    atomic_snapshot: false,
    change_detection: "not_available",
    read_counts: { ...readCounts }
  };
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
  sourceConnections = [],
  metricDefinitions = [],
  registryComplete = true,
  assessmentWindow = null,
  assessedAt = new Date().toISOString()
} = {}) {
  if (!Array.isArray(rows)) throw new TypeError("Dataset evidence rows must be an array.");
  if (!Array.isArray(importBatches)) throw new TypeError("Dataset import batches must be an array.");
  if (!Array.isArray(sourceConnections)) throw new TypeError("Dataset source connections must be an array.");
  if (!Array.isArray(metricDefinitions)) throw new TypeError("Metric definitions must be an array.");
  if (typeof registryComplete !== "boolean") throw new TypeError("registryComplete must be a boolean.");

  const total = rows.length;
  const normalizedAssessmentWindow = normalizeAssessmentWindow(assessmentWindow, {
    records: rows.length,
    import_batches: importBatches.length,
    source_connections: sourceConnections.length
  });
  const metricKeys = new Set(metricDefinitions.map(item => String(item?.metric_key || "")).filter(Boolean));
  const checks = {
    source_reference: row => isPresent(row?.source_reference),
    collection_method: hasExplicitCollectionMethod,
    measurement_window: hasValidMeasurementWindow,
    metric_definition: row => metricKeys.has(String(row?.metric_key || "")),
    sample_size: row => isValidSampleSize(row?.sample_size),
    rights_and_permitted_uses: row => isValidRightsStatus(row?.rights_status)
      && isValidPermittedUses(row?.permitted_uses)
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
        : field.key === "rights_and_permitted_uses"
          ? rows.filter(row => {
            const hasInvalidStatus = isPresent(row?.rights_status) && !isValidRightsStatus(row.rights_status);
            const uses = row?.permitted_uses;
            const hasMalformedUses = Array.isArray(uses) && uses.length > 0 && !isValidPermittedUses(uses);
            return hasInvalidStatus || hasMalformedUses;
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
  const importStatusCounts = { completed: 0, pending: 0, failed: 0, cancelled: 0, unknown: 0 };
  const registryIntegrity = { missing_import_id_batches: 0, duplicate_import_id_groups: 0 };
  const importStatusBucket = status => {
    if (status === "completed") return "completed";
    if (status === "failed") return "failed";
    if (status === "cancelled") return "cancelled";
    if (["queued", "validating", "ready", "pending", "processing"].includes(status)) return "pending";
    return "unknown";
  };
  for (const batch of importBatches) {
    const id = String(batch?.import_id || "").trim();
    const status = String(batch?.import_status || "").trim().toLowerCase();
    if (!id) {
      registryIntegrity.missing_import_id_batches++;
      importStatusCounts.unknown++;
      continue;
    }
    if (importStatusById.has(id)) {
      if (importStatusById.get(id) !== "__duplicate__") {
        importStatusCounts[importStatusBucket(importStatusById.get(id))]--;
        importStatusCounts.unknown += 2;
        registryIntegrity.duplicate_import_id_groups++;
        importStatusById.set(id, "__duplicate__");
      } else {
        importStatusCounts.unknown++;
      }
      continue;
    }
    importStatusById.set(id, status);
    importStatusCounts[importStatusBucket(status)]++;
  }

  const importRecordCounts = {
    linked_to_completed: 0,
    linked_to_pending: 0,
    linked_to_failed: 0,
    linked_to_cancelled: 0,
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
    if (status === "__duplicate__") importRecordCounts.linked_to_unknown++;
    else if (status === "completed") importRecordCounts.linked_to_completed++;
    else if (status === "failed") importRecordCounts.linked_to_failed++;
    else if (status === "cancelled") importRecordCounts.linked_to_cancelled++;
    else if (["queued", "validating", "ready", "pending", "processing"].includes(status)) importRecordCounts.linked_to_pending++;
    else importRecordCounts.linked_to_unknown++;
  }
  const unresolvedImportRecords = importRecordCounts.missing_import_id
    + importRecordCounts.missing_import_batch
    + importRecordCounts.linked_to_pending
    + importRecordCounts.linked_to_failed
    + importRecordCounts.linked_to_cancelled
    + importRecordCounts.linked_to_unknown;
  const unresolvedImportBatches = importStatusCounts.pending + importStatusCounts.failed
    + importStatusCounts.cancelled + importStatusCounts.unknown;
  const sourceConnectionById = new Map();
  const sourceConnectionIntegrity = { missing_source_connection_id: 0, duplicate_source_connection_id_groups: 0 };
  const sourceConnectionStatuses = { pending: 0, connected: 0, syncing: 0, paused: 0, error: 0, revoked: 0, unknown: 0 };
  const sourcePermissionStatuses = { pending_review: 0, authorized: 0, restricted: 0, revoked: 0, expired: 0, unknown: 0, missing: 0 };
  const sourceConnectionPermissionAttestationInvalid = new Set();
  for (const source of sourceConnections) {
    const id = String(source?.source_connection_id || "").trim();
    const connectionStatus = String(source?.connection_status || "").trim().toLowerCase();
    const permissionStatus = String(source?.permission_status || "").trim().toLowerCase();
    if (!id) {
      sourceConnectionIntegrity.missing_source_connection_id++;
      sourceConnectionStatuses.unknown++;
      sourcePermissionStatuses.missing++;
      continue;
    }
    if (sourceConnectionById.has(id)) {
      if (sourceConnectionById.get(id) !== "__duplicate__") {
        const first = sourceConnectionById.get(id);
        const firstStatus = String(first?.connection_status || "").trim().toLowerCase();
        const firstPermission = String(first?.permission_status || "").trim().toLowerCase();
        sourceConnectionStatuses[Object.prototype.hasOwnProperty.call(sourceConnectionStatuses, firstStatus) ? firstStatus : "unknown"]--;
        sourcePermissionStatuses[Object.prototype.hasOwnProperty.call(sourcePermissionStatuses, firstPermission)
          ? firstPermission : firstPermission ? "unknown" : "missing"]--;
        sourceConnectionStatuses.unknown += 2;
        sourcePermissionStatuses.unknown += 2;
        sourceConnectionIntegrity.duplicate_source_connection_id_groups++;
        sourceConnectionById.set(id, "__duplicate__");
      } else {
        sourceConnectionStatuses.unknown++;
        sourcePermissionStatuses.unknown++;
      }
      continue;
    }
    sourceConnectionById.set(id, source);
    sourceConnectionStatuses[Object.prototype.hasOwnProperty.call(sourceConnectionStatuses, connectionStatus) ? connectionStatus : "unknown"]++;
    sourcePermissionStatuses[Object.prototype.hasOwnProperty.call(sourcePermissionStatuses, permissionStatus)
      ? permissionStatus : permissionStatus ? "unknown" : "missing"]++;
    if (permissionStatus === "authorized") {
      const reviewedAt = Date.parse(source?.permission_reviewed_at || "");
      if (!Number.isFinite(reviewedAt) || !isValidPermittedUses(source?.permitted_uses)) {
        sourceConnectionPermissionAttestationInvalid.add(id);
      }
    }
  }
  const sourceRecordLinkage = {
    records_with_source_connection: 0,
    records_missing_source_connection: 0,
    records_linked_to_non_authorized_permission: 0,
    records_linked_to_revoked_connection: 0,
    records_linked_to_error_connection: 0,
    records_linked_to_unknown_connection_status: 0,
    records_linked_to_invalid_permission_attestation: 0,
    records_with_use_scope_exceeding_source_connection: 0
  };
  for (const row of rows) {
    const id = String(row?.source_connection_id || "").trim();
    if (!id) continue;
    sourceRecordLinkage.records_with_source_connection++;
    const source = sourceConnectionById.get(id);
    if (!source || source === "__duplicate__") {
      sourceRecordLinkage.records_missing_source_connection++;
      sourceRecordLinkage.records_linked_to_non_authorized_permission++;
      continue;
    }
    const connectionStatus = String(source.connection_status || "").trim().toLowerCase();
    const permissionStatus = String(source.permission_status || "").trim().toLowerCase();
    if (permissionStatus !== "authorized") sourceRecordLinkage.records_linked_to_non_authorized_permission++;
    if (connectionStatus === "revoked") sourceRecordLinkage.records_linked_to_revoked_connection++;
    if (connectionStatus === "error") sourceRecordLinkage.records_linked_to_error_connection++;
    if (!Object.prototype.hasOwnProperty.call(sourceConnectionStatuses, connectionStatus)) {
      sourceRecordLinkage.records_linked_to_unknown_connection_status++;
    }
    if (sourceConnectionPermissionAttestationInvalid.has(id)) {
      sourceRecordLinkage.records_linked_to_invalid_permission_attestation++;
    }
    if (isValidPermittedUses(row?.permitted_uses) && isValidPermittedUses(source.permitted_uses)) {
      const sourceUses = new Set(source.permitted_uses.map(use => use.trim().toLowerCase()));
      if (row.permitted_uses.some(use => !sourceUses.has(use.trim().toLowerCase()))) {
        sourceRecordLinkage.records_with_use_scope_exceeding_source_connection++;
      }
    }
  }
  const sourceConnectionSummary = {
    source_connection_count: sourceConnections.length,
    connection_statuses: sourceConnectionStatuses,
    permission_statuses: sourcePermissionStatuses,
    registry_integrity: sourceConnectionIntegrity,
    record_linkage: sourceRecordLinkage,
    complete: sourceConnectionIntegrity.missing_source_connection_id === 0
      && sourceConnectionIntegrity.duplicate_source_connection_id_groups === 0
      && sourceRecordLinkage.records_missing_source_connection === 0
      && sourceRecordLinkage.records_linked_to_invalid_permission_attestation === 0
  };
  const importReconciliation = {
    import_batch_count: importBatches.length,
    statuses: importStatusCounts,
    records: importRecordCounts,
    registry_integrity: registryIntegrity,
    unresolved_records: unresolvedImportRecords,
    unresolved_batches: unresolvedImportBatches,
    registry_complete: registryComplete,
    reconciled: registryComplete
      && registryIntegrity.missing_import_id_batches === 0
      && registryIntegrity.duplicate_import_id_groups === 0
      && unresolvedImportRecords === 0
      && unresolvedImportBatches === 0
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

  const rightsStatusCounts = {
    authorized: 0,
    customer_owned: 0,
    restricted: 0,
    research_only: 0,
    expired: 0,
    unknown: 0,
    missing: 0
  };
  let missingPermittedUseRows = 0;
  let invalidPermittedUseRows = 0;
  let missingRightsStatusRows = 0;
  const permittedUseCounts = new Map();
  for (const row of rows) {
    const status = String(row?.rights_status || "").trim().toLowerCase();
    if (!status) {
      rightsStatusCounts.missing++;
      missingRightsStatusRows++;
    } else if (Object.prototype.hasOwnProperty.call(rightsStatusCounts, status)
        && status !== "unknown" && status !== "missing") rightsStatusCounts[status]++;
    else rightsStatusCounts.unknown++;
    const uses = row?.permitted_uses;
    if (!Array.isArray(uses) || uses.length === 0) missingPermittedUseRows++;
    else if (!isValidPermittedUses(uses)) invalidPermittedUseRows++;
    else {
      const uniqueRowUses = new Set(uses.map(use => use.trim().toLowerCase()));
      for (const normalized of uniqueRowUses) {
        const existing = permittedUseCounts.get(normalized);
        permittedUseCounts.set(normalized, {
          label: existing?.label || uses.find(use => use.trim().toLowerCase() === normalized).trim(),
          record_count: (existing?.record_count || 0) + 1
        });
      }
    }
  }
  const restrictedRightsRows = rightsStatusCounts.restricted;
  const researchOnlyRightsRows = rightsStatusCounts.research_only;
  const expiredRightsRows = rightsStatusCounts.expired;
  const unknownRightsStatusRows = rightsStatusCounts.unknown;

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
    || restrictedRightsRows > 0
    || researchOnlyRightsRows > 0
    || expiredRightsRows > 0
    || unknownRightsStatusRows > 0
    || missingRightsStatusRows > 0
    || missingPermittedUseRows > 0
    || invalidPermittedUseRows > 0
    || !sourceConnectionSummary.complete
    || sourceRecordLinkage.records_linked_to_non_authorized_permission > 0
    || sourceRecordLinkage.records_linked_to_revoked_connection > 0
    || sourceRecordLinkage.records_linked_to_error_connection > 0
    || sourceRecordLinkage.records_linked_to_unknown_connection_status > 0
    || sourceRecordLinkage.records_with_use_scope_exceeding_source_connection > 0
    || duplicateRecordIds > 0
    || duplicateFingerprints > 0
  ));

  return {
    schema_version: DATASET_EVIDENCE_PROFILE_VERSION,
    assessed_at: assessedAt,
    assessment_window: normalizedAssessmentWindow,
    records_assessed: total,
    metadata_coverage_score: metadataCoverageScore,
    score_definition: "Weighted completeness of six declared metadata dimensions. Not a measure of source authenticity, accuracy, representativeness or legal permission.",
    score_weights: WEIGHTED_FIELDS.map(({ key, label, weight }) => ({ key, label, weight })),
    coverage,
    fully_described_records: fullyDescribedRecords,
    import_reconciliation: importReconciliation,
    source_connection_summary: sourceConnectionSummary,
    rights_summary: {
      status_counts: { ...rightsStatusCounts },
      permitted_use_labels: Array.from(permittedUseCounts.values())
        .sort((a, b) => a.label.localeCompare(b.label)),
      missing_rights_status_rows: missingRightsStatusRows,
      missing_permitted_use_rows: missingPermittedUseRows,
      invalid_permitted_use_rows: invalidPermittedUseRows
    },
    quality_signals: {
      failed_import_batches: importStatusCounts.failed,
      cancelled_import_batches: importStatusCounts.cancelled,
      missing_import_id_batches: registryIntegrity.missing_import_id_batches,
      duplicate_import_id_groups: registryIntegrity.duplicate_import_id_groups,
      restricted_rights_rows: restrictedRightsRows,
      research_only_rights_rows: researchOnlyRightsRows,
      expired_rights_rows: expiredRightsRows,
      unknown_rights_status_rows: unknownRightsStatusRows,
      missing_rights_status_rows: missingRightsStatusRows,
      missing_permitted_use_rows: missingPermittedUseRows,
      invalid_permitted_use_rows: invalidPermittedUseRows,
      records_with_source_connection: sourceRecordLinkage.records_with_source_connection,
      records_missing_source_connection: sourceRecordLinkage.records_missing_source_connection,
      records_linked_to_non_authorized_permission: sourceRecordLinkage.records_linked_to_non_authorized_permission,
      records_linked_to_revoked_connection: sourceRecordLinkage.records_linked_to_revoked_connection,
      records_linked_to_error_connection: sourceRecordLinkage.records_linked_to_error_connection,
      records_linked_to_unknown_connection_status: sourceRecordLinkage.records_linked_to_unknown_connection_status,
      records_linked_to_invalid_permission_attestation: sourceRecordLinkage.records_linked_to_invalid_permission_attestation,
      records_with_use_scope_exceeding_source_connection: sourceRecordLinkage.records_with_use_scope_exceeding_source_connection,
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
