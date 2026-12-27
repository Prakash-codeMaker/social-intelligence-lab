const SUMMARY_SCHEMA = "sil/report-version-evidence-summary/v1";

const DIMENSIONS = Object.freeze([
  ["platforms", "Platforms"],
  ["metric_keys", "Metrics"],
  ["units", "Units"],
  ["data_scopes", "Data scopes"],
  ["collection_methods", "Collection methods"]
]);

const COVERAGE_FIELDS = Object.freeze([
  "source_reference",
  "source_connection",
  "sample_size",
  "observed_at",
  "collected_at",
  "rights_status",
  "permitted_uses",
  "license_reference"
]);

function asText(value) {
  return value === null || value === undefined ? "" : String(value).trim();
}

function uniqueSorted(values) {
  return [...new Set(values.map(asText).filter(Boolean))].sort((a, b) => a.localeCompare(b));
}

function coverageFor(rows, field) {
  const present = rows.filter(row => {
    const value = row?.[field];
    if (field === "permitted_uses") return Array.isArray(value) && value.length > 0;
    return value !== null && value !== undefined && value !== "";
  }).length;
  return {
    present,
    total: rows.length,
    percent: rows.length ? Number((present / rows.length * 100).toFixed(1)) : 0
  };
}

function seriesKey(row) {
  return JSON.stringify([
    asText(row?.platform),
    asText(row?.entity_type),
    asText(row?.entity_key || row?.entity_name),
    asText(row?.metric_key),
    asText(row?.metric_unit),
    asText(row?.data_scope),
    asText(row?.collection_method)
  ]);
}

function numberOrZero(value) {
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 ? number : 0;
}

/**
 * Builds a compact, metadata-only snapshot summary for a report-version event.
 * It deliberately excludes row values, entity names, source URLs and raw records.
 * The manifest digest remains the exact record-level integrity reference.
 */
export function buildReportVersionEvidenceSummary({
  rows = [],
  truncated = false,
  importDiagnostics = {},
  manifestSha256 = "",
  reportingWindow = null
} = {}) {
  if (!Array.isArray(rows)) throw new TypeError("Evidence summary rows must be an array.");
  if (!importDiagnostics || typeof importDiagnostics !== "object" || Array.isArray(importDiagnostics)) {
    throw new TypeError("Import diagnostics must be an object.");
  }

  const starts = rows.map(row => asText(row?.period_start)).filter(Boolean).sort();
  const ends = rows.map(row => asText(row?.period_end)).filter(Boolean).sort();
  const dimensions = {
    platforms: uniqueSorted(rows.map(row => row?.platform)),
    metric_keys: uniqueSorted(rows.map(row => row?.metric_key)),
    units: uniqueSorted(rows.map(row => row?.metric_unit)),
    data_scopes: uniqueSorted(rows.map(row => row?.data_scope)),
    collection_methods: uniqueSorted(rows.map(row => row?.collection_method))
  };

  const importCounts = {
    total: numberOrZero(importDiagnostics.total_import_batches),
    completed: numberOrZero(importDiagnostics.completed_import_batches),
    failed: numberOrZero(importDiagnostics.failed_import_batches),
    pending: numberOrZero(importDiagnostics.pending_import_batches),
    unknown: numberOrZero(importDiagnostics.unknown_import_batches),
    excluded_rows: numberOrZero(importDiagnostics.uncompleted_import_rows_excluded),
    orphan_rows: numberOrZero(importDiagnostics.orphan_records_excluded),
    registry_truncated: importDiagnostics.registry_truncated === true
  };

  const coverage = {};
  const rowCoverageFields = {
    source_reference: "source_reference",
    source_connection: "source_connection_id",
    sample_size: "sample_size",
    observed_at: "observed_at",
    collected_at: "collected_at",
    rights_status: "rights_status",
    permitted_uses: "permitted_uses",
    license_reference: "license_reference"
  };
  for (const [field, rowField] of Object.entries(rowCoverageFields)) coverage[field] = coverageFor(rows, rowField);

  return {
    schema: SUMMARY_SCHEMA,
    record_count: rows.length,
    partial: truncated === true,
    reporting_window: {
      start: asText(reportingWindow?.start) || starts[0] || null,
      end: asText(reportingWindow?.end) || ends[ends.length - 1] || null,
      observed_start: starts[0] || null,
      observed_end: ends[ends.length - 1] || null
    },
    dimensions,
    series_count: new Set(rows.map(seriesKey)).size,
    import_count: importCounts.total,
    import_counts: importCounts,
    import_registry_sha256: asText(importDiagnostics.import_registry_sha256) || null,
    coverage,
    manifest_sha256: asText(manifestSha256) || null
  };
}

function sameArray(left = [], right = []) {
  return JSON.stringify(uniqueSorted(Array.isArray(left) ? left : [])) ===
    JSON.stringify(uniqueSorted(Array.isArray(right) ? right : []));
}

function valueLabel(value) {
  if (value === null || value === undefined || value === "") return "Not recorded";
  if (typeof value === "boolean") return value ? "Yes" : "No";
  return String(value);
}

function addChange(changes, key, label, before, after, detail = "", severity = "info", graphValues = null) {
  changes.push({
    key,
    label,
    before: valueLabel(before),
    after: valueLabel(after),
    detail,
    severity,
    ...(Array.isArray(graphValues) ? { graph_values: uniqueSorted(graphValues) } : {})
  });
}


function evidenceSummaryProblem(summary) {
  if (!summary || typeof summary !== "object" || Array.isArray(summary)) return "missing";
  if (summary.schema !== SUMMARY_SCHEMA) return "unsupported";
  const own = (object, key) => Object.prototype.hasOwnProperty.call(object, key);
  const nonNegativeInteger = value => Number.isInteger(value) && value >= 0;
  const nullableText = value => value === null || typeof value === "string";

  if (!nonNegativeInteger(summary.record_count) || typeof summary.partial !== "boolean" ||
      !nonNegativeInteger(summary.series_count) || !nonNegativeInteger(summary.import_count)) {
    return "incomplete";
  }
  if (!summary.reporting_window || typeof summary.reporting_window !== "object" ||
      Array.isArray(summary.reporting_window) ||
      !["start", "end", "observed_start", "observed_end"].every(key =>
        own(summary.reporting_window, key) && nullableText(summary.reporting_window[key]))) {
    return "incomplete";
  }
  if (!summary.dimensions || typeof summary.dimensions !== "object" || Array.isArray(summary.dimensions) ||
      !DIMENSIONS.every(([key]) => Array.isArray(summary.dimensions[key]) &&
        summary.dimensions[key].every(value => typeof value === "string" && value.trim()))) {
    return "incomplete";
  }
  if (!summary.import_counts || typeof summary.import_counts !== "object" ||
      Array.isArray(summary.import_counts)) {
    return "incomplete";
  }
  const importCountFields = ["total", "completed", "failed", "pending", "unknown", "excluded_rows", "orphan_rows"];
  if (!importCountFields.every(key => nonNegativeInteger(summary.import_counts[key])) ||
      typeof summary.import_counts.registry_truncated !== "boolean") {
    return "incomplete";
  }
  if (!own(summary, "import_registry_sha256") || !nullableText(summary.import_registry_sha256) ||
      !own(summary, "manifest_sha256") || !nullableText(summary.manifest_sha256)) {
    return "incomplete";
  }
  if (!summary.coverage || typeof summary.coverage !== "object" || Array.isArray(summary.coverage)) {
    return "incomplete";
  }
  for (const field of COVERAGE_FIELDS) {
    const item = summary.coverage[field];
    if (!item || typeof item !== "object" || Array.isArray(item) ||
        !nonNegativeInteger(item.present) || !nonNegativeInteger(item.total) ||
        item.total !== summary.record_count || item.present > item.total ||
        typeof item.percent !== "number" || !Number.isFinite(item.percent) ||
        item.percent < 0 || item.percent > 100) {
      return "incomplete";
    }
  }
  return "";
}

/**
 * Compares two persisted version metadata objects. Legacy and incomplete summaries
 * remain readable, but a detailed diff is shown only when both v1 summaries contain
 * the complete metadata shape written by this version of the engine.
 */
export function buildEvidenceVersionDiff(previousMetadata, currentMetadata) {
  const previous = previousMetadata && typeof previousMetadata === "object" ? previousMetadata : {};
  const current = currentMetadata && typeof currentMetadata === "object" ? currentMetadata : {};
  const before = previous.evidence_summary;
  const after = current.evidence_summary;
  const beforeProblem = evidenceSummaryProblem(before);
  const afterProblem = evidenceSummaryProblem(after);

  if (beforeProblem || afterProblem) {
    const hasLegacySummary = beforeProblem === "missing" || beforeProblem === "unsupported" ||
      afterProblem === "missing" || afterProblem === "unsupported";
    return {
      available: false,
      reason: hasLegacySummary
        ? "A previous or current version predates the evidence-summary format. Existing hashes and version receipts remain available, but a detailed field-level diff cannot be reconstructed."
        : "A previous or current version contains an incomplete evidence summary. Existing hashes and version receipts remain available, but a detailed field-level diff cannot be reconstructed safely.",
      previous_version: previous.version_number ?? null,
      current_version: current.version_number ?? null,
      changes: []
    };
  }

  const changes = [];
  const previousCount = numberOrZero(before.record_count);
  const currentCount = numberOrZero(after.record_count);
  if (previousCount !== currentCount) {
    const delta = currentCount - previousCount;
    addChange(changes, "record_count", "Included observations", previousCount, currentCount,
      (delta > 0 ? "+" : "") + delta.toLocaleString("en-IN") + " record(s)", "review");
  }

  const previousWindow = before.reporting_window || {};
  const currentWindow = after.reporting_window || {};
  if (previousWindow.start !== currentWindow.start || previousWindow.end !== currentWindow.end) {
    addChange(changes, "reporting_window", "Evidence reporting window",
      [previousWindow.start, previousWindow.end].filter(Boolean).join(" → ") || "Not recorded",
      [currentWindow.start, currentWindow.end].filter(Boolean).join(" → ") || "Not recorded",
      "A changed window can alter which observations qualify for the report.", "review");
  }

  for (const [field, label] of DIMENSIONS) {
    const previousValues = Array.isArray(before.dimensions?.[field]) ? before.dimensions[field] : [];
    const currentValues = Array.isArray(after.dimensions?.[field]) ? after.dimensions[field] : [];
    if (!sameArray(previousValues, currentValues)) {
      const previousSet = new Set(uniqueSorted(previousValues));
      const currentSet = new Set(uniqueSorted(currentValues));
      const added = [...currentSet].filter(value => !previousSet.has(value));
      const removed = [...previousSet].filter(value => !currentSet.has(value));
      const detail = [
        added.length ? "Added: " + added.join(", ") : "",
        removed.length ? "Removed: " + removed.join(", ") : ""
      ].filter(Boolean).join(" · ");
      addChange(changes, field, label, uniqueSorted(previousValues).join(", ") || "None",
        uniqueSorted(currentValues).join(", ") || "None", detail, "review", uniqueSorted(currentValues));
    }
  }

  const previousSeries = numberOrZero(before.series_count);
  const currentSeries = numberOrZero(after.series_count);
  if (previousSeries !== currentSeries) {
    const delta = currentSeries - previousSeries;
    addChange(changes, "series_count", "Comparable measurement series",
      previousSeries, currentSeries, (delta > 0 ? "+" : "") + delta + " series", "review");
  }

  if (before.import_registry_sha256 !== after.import_registry_sha256 ||
      JSON.stringify(before.import_counts || {}) !== JSON.stringify(after.import_counts || {})) {
    addChange(changes, "imports", "Import registry",
      numberOrZero(before.import_count), numberOrZero(after.import_count),
      "Import status or registry contents changed. Review batch-level diagnostics before relying on the new report.", "review");
  }

  const previousCoverage = before.coverage || {};
  const currentCoverage = after.coverage || {};
  for (const field of COVERAGE_FIELDS) {
    const left = previousCoverage[field];
    const right = currentCoverage[field];
    if (!left || !right || left.percent === right.percent) continue;
    const delta = Number(right.percent) - Number(left.percent);
    addChange(changes, "coverage_" + field, field.replaceAll("_", " ") + " coverage",
      Number(left.percent).toFixed(1) + "%",
      Number(right.percent).toFixed(1) + "%",
      (delta > 0 ? "+" : "") + delta.toFixed(1) + " percentage points. This is metadata coverage, not source verification.", "info");
  }

  if (before.partial !== after.partial) {
    addChange(changes, "partial", "Snapshot completeness",
      before.partial ? "Partial" : "Complete within retrieval limit",
      after.partial ? "Partial" : "Complete within retrieval limit",
      after.partial ? "The current report evidence is partial and must not be treated as complete." : "The current summary is not marked partial; normal review gates still apply.",
      after.partial ? "blocker" : "review");
  }

  const previousManifest = asText(previous.manifest_sha256 || before.manifest_sha256);
  const currentManifest = asText(current.manifest_sha256 || after.manifest_sha256);
  if (previousManifest !== currentManifest) {
    addChange(changes, "manifest", "Record-level evidence manifest",
      previousManifest ? previousManifest.slice(0, 16) + "…" : "Not recorded",
      currentManifest ? currentManifest.slice(0, 16) + "…" : "Not recorded",
      "The normalized observation manifest changed. This does not establish whether the change improved the evidence.", "review");
  }

  if (asText(previous.review_snapshot_sha256) !== asText(current.review_snapshot_sha256) ||
      asText(previous.review_event_id) !== asText(current.review_event_id)) {
    addChange(changes, "review_binding", "Analyst review binding",
      previous.review_event_id ? "Review event recorded" : "No review event linked",
      current.review_event_id ? "Review event recorded" : "No review event linked",
      "The current version references a different review snapshot or review event. Check the latest approval status in the report workflow.", "review");
  }

  return {
    available: true,
    previous_version: previous.version_number ?? null,
    current_version: current.version_number ?? null,
    changed: changes.length > 0,
    changes
  };
}

export { SUMMARY_SCHEMA as REPORT_VERSION_EVIDENCE_SUMMARY_SCHEMA };


const EVIDENCE_DIFF_GRAPH_STAGES = Object.freeze({
  record_count: ["observations"],
  reporting_window: ["observations", "series", "findings"],
  platforms: ["series"],
  metric_keys: ["series"],
  units: ["series"],
  data_scopes: ["series"],
  collection_methods: ["series"],
  series_count: ["series"],
  imports: ["imports", "observations"],
  coverage_source_reference: ["sources", "observations"],
  coverage_source_connection: ["sources", "observations"],
  coverage_sample_size: ["observations"],
  coverage_observed_at: ["observations"],
  coverage_collected_at: ["observations"],
  coverage_rights_status: ["sources", "observations"],
  coverage_permitted_uses: ["sources", "observations"],
  coverage_license_reference: ["sources", "observations"],
  partial: ["observations", "imports"],
  manifest: ["observations", "series"],
  review_binding: ["reviews"]
});

/** Returns stable Evidence Graph stage keys for a persisted Evidence Diff field. */
export function evidenceGraphStagesForDiff(changeKey) {
  return [...(EVIDENCE_DIFF_GRAPH_STAGES[String(changeKey ?? "").trim()] || [])];
}
