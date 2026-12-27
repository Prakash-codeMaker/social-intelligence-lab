import test from "node:test";
import assert from "node:assert/strict";
import {
  buildReportVersionEvidenceSummary,
  buildEvidenceVersionDiff,
  REPORT_VERSION_EVIDENCE_SUMMARY_SCHEMA,
  evidenceGraphStagesForDiff
} from "../../../src/evidence-diff.js";

const base = {
  platform: "Instagram",
  entity_type: "brand",
  entity_key: "brand-a",
  entity_name: "Client Brand",
  metric_key: "reach",
  metric_unit: "accounts",
  data_scope: "customer_export",
  collection_method: "platform_export",
  period_start: "2026-10-01",
  period_end: "2026-10-31",
  source_reference: "https://example.test/export",
  sample_size: 100,
  observed_at: "2026-10-31T12:00:00Z",
  collected_at: "2026-11-01T12:00:00Z",
  source_connection_id: "connection-1",
  rights_status: "customer_owned",
  permitted_uses: ["workspace_analysis"],
  license_reference: "customer-instruction",
  import_id: "import-1"
};

function summary(rows, overrides = {}) {
  return buildReportVersionEvidenceSummary({
    rows,
    truncated: false,
    importDiagnostics: {
      total_import_batches: 1,
      completed_import_batches: 1,
      failed_import_batches: 0,
      pending_import_batches: 0,
      unknown_import_batches: 0,
      import_registry_sha256: "registry-a",
      ...overrides.importDiagnostics
    },
    manifestSha256: overrides.manifestSha256 || "manifest-a"
  });
}

test("builds a compact evidence summary without copying entity names or metric values", () => {
  const result = summary([base, { ...base, period_start: "2026-10-15", period_end: "2026-10-31", metric_value: 999 }]);
  assert.equal(result.schema, REPORT_VERSION_EVIDENCE_SUMMARY_SCHEMA);
  assert.equal(result.record_count, 2);
  assert.equal(result.reporting_window.start, "2026-10-01");
  assert.equal(result.reporting_window.end, "2026-10-31");
  assert.equal(result.series_count, 1);
  assert.deepEqual(result.dimensions.metric_keys, ["reach"]);
  assert.equal(result.coverage.source_reference.percent, 100);
  assert.equal(JSON.stringify(result).includes("Client Brand"), false);
  assert.equal(JSON.stringify(result).includes("999"), false);
});

test("compares observation counts, reporting windows, dimensions and series without guessing", () => {
  const oldSummary = summary([base]);
  const newSummary = summary([
    { ...base, platform: "TikTok", metric_key: "video_views", metric_unit: "views", period_start: "2026-11-01", period_end: "2026-11-30" },
    { ...base, platform: "TikTok", entity_key: "brand-b", entity_name: "Second Brand", metric_key: "video_views", metric_unit: "views", period_start: "2026-11-01", period_end: "2026-11-30" }
  ], { manifestSha256: "manifest-b", importDiagnostics: { import_registry_sha256: "registry-b", total_import_batches: 2, completed_import_batches: 2 } });
  const diff = buildEvidenceVersionDiff({
    version_number: 1, manifest_sha256: "manifest-a", review_snapshot_sha256: "review-a", review_event_id: "event-a", evidence_summary: oldSummary
  }, {
    version_number: 2, manifest_sha256: "manifest-b", review_snapshot_sha256: "review-b", review_event_id: "event-b", evidence_summary: newSummary
  });
  assert.equal(diff.available, true);
  assert.equal(diff.changed, true);
  assert.equal(diff.previous_version, 1);
  assert.equal(diff.current_version, 2);
  const keys = new Set(diff.changes.map(change => change.key));
  for (const key of ["reporting_window", "platforms", "metric_keys", "units", "series_count", "imports", "manifest", "review_binding"]) {
    assert.equal(keys.has(key), true, key + " should be detected");
  }
});

test("reports metadata coverage changes as percentage points, not as source truth", () => {
  const oldSummary = summary([{ ...base, source_reference: "" }]);
  const newSummary = summary([base], { manifestSha256: "manifest-b" });
  const diff = buildEvidenceVersionDiff(
    { manifest_sha256: "manifest-a", evidence_summary: oldSummary },
    { manifest_sha256: "manifest-b", evidence_summary: newSummary }
  );
  const change = diff.changes.find(item => item.key === "coverage_source_reference");
  assert.ok(change);
  assert.match(change.detail, /not source verification/i);
});

test("marks snapshot completeness transitions as a blocker when the current version is partial", () => {
  const oldSummary = summary([base]);
  const newSummary = buildReportVersionEvidenceSummary({ rows: [base], truncated: true, manifestSha256: "manifest-b" });
  const diff = buildEvidenceVersionDiff(
    { manifest_sha256: "manifest-a", evidence_summary: oldSummary },
    { manifest_sha256: "manifest-b", evidence_summary: newSummary }
  );
  assert.equal(diff.changes.find(item => item.key === "partial").severity, "blocker");
});

test("returns an explicit unavailable result for versions created before summaries existed", () => {
  const diff = buildEvidenceVersionDiff(
    { version_number: 1, manifest_sha256: "legacy" },
    { version_number: 2, manifest_sha256: "current", evidence_summary: summary([base]) }
  );
  assert.equal(diff.available, false);
  assert.match(diff.reason, /predates/i);
});

test("rejects malformed input rather than manufacturing a summary", () => {
  assert.throws(() => buildReportVersionEvidenceSummary({ rows: {} }), /array/);
  assert.throws(() => buildReportVersionEvidenceSummary({ rows: [], importDiagnostics: [] }), /object/);
});

test("identical summaries and review bindings produce an unchanged result", () => {
  const s = summary([base]);
  const metadata = { version_number: 3, manifest_sha256: "manifest-a", review_snapshot_sha256: "review-a", review_event_id: "review-event", evidence_summary: s };
  const diff = buildEvidenceVersionDiff(metadata, { ...metadata, version_number: 4 });
  assert.equal(diff.available, true);
  assert.equal(diff.changed, false);
  assert.deepEqual(diff.changes, []);
});

test("uses the requested report window and maps source-connection coverage correctly", () => {
  const result = buildReportVersionEvidenceSummary({
    rows: [base],
    reportingWindow: { start: "2026-10-01", end: "2026-10-31" },
    importDiagnostics: {}
  });
  assert.equal(result.reporting_window.start, "2026-10-01");
  assert.equal(result.reporting_window.end, "2026-10-31");
  assert.equal(result.coverage.source_connection.percent, 100);
});


test("maps Evidence Diff fields to relevant Evidence Graph stages", () => {
  assert.deepEqual(evidenceGraphStagesForDiff("imports"), ["imports", "observations"]);
  assert.deepEqual(evidenceGraphStagesForDiff("coverage_source_connection"), ["sources", "observations"]);
  assert.deepEqual(evidenceGraphStagesForDiff("coverage_license_reference"), ["sources", "observations"]);
  assert.deepEqual(evidenceGraphStagesForDiff("reporting_window"), ["observations", "series", "findings"]);
  assert.deepEqual(evidenceGraphStagesForDiff("review_binding"), ["reviews"]);
  assert.deepEqual(evidenceGraphStagesForDiff(" imports "), ["imports", "observations"]);
  assert.deepEqual(evidenceGraphStagesForDiff("unknown-field"), []);
});


test("dimension diffs preserve exact current values for deterministic graph navigation", () => {
  const previous = {
    version_number: 1,
    evidence_summary: summary([
      base,
      { ...base, platform: "Facebook" }
    ])
  };
  const current = {
    version_number: 2,
    evidence_summary: summary([
      base,
      { ...base, platform: "TikTok", metric_key: "video_views" }
    ])
  };
  const diff = buildEvidenceVersionDiff(previous, current);
  const platformChange = diff.changes.find(change => change.key === "platforms");
  const metricChange = diff.changes.find(change => change.key === "metric_keys");
  assert.deepEqual(platformChange.graph_values, ["Instagram", "TikTok"]);
  assert.deepEqual(metricChange.graph_values, ["reach", "video_views"]);
  assert.equal(platformChange.graph_values.includes("Facebook"), false,
    "Removed historical values must not be represented as current graph targets.");
});

test("does not reconstruct a field-level diff from an incomplete v1 evidence summary", () => {
  const complete = summary([base]);
  const incomplete = structuredClone(complete);
  delete incomplete.dimensions.platforms;
  delete incomplete.coverage.source_reference;
  const diff = buildEvidenceVersionDiff(
    { version_number: 7, evidence_summary: complete },
    { version_number: 8, evidence_summary: incomplete }
  );
  assert.equal(diff.available, false);
  assert.match(diff.reason, /incomplete evidence summary/i);
  assert.deepEqual(diff.changes, []);
});

test("does not treat missing summary fields as removed values or unchanged coverage", () => {
  const complete = summary([base]);
  const incomplete = structuredClone(complete);
  delete incomplete.reporting_window;
  delete incomplete.import_counts;
  const diff = buildEvidenceVersionDiff(
    { version_number: 9, evidence_summary: incomplete },
    { version_number: 10, evidence_summary: complete }
  );
  assert.equal(diff.available, false);
  assert.match(diff.reason, /cannot be reconstructed safely/i);
  assert.deepEqual(diff.changes, []);
});
