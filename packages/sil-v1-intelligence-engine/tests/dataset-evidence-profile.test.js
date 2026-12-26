import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { buildDatasetEvidenceProfile } from "../../../src/dataset-evidence-profile.js";

const root = new URL("../../../", import.meta.url);
const read = path => readFile(new URL(path, root), "utf8");

const metricDefinitions = [{ metric_key: "post_views" }];
const completeRow = {
  record_id: "record-1",
  record_fingerprint: "fingerprint-1",
  import_id: "import-complete",
  source_reference: "customer-export-2026-01",
  collection_method: "native_analytics_export",
  quality_flags: { source_collection_method_user_supplied: true },
  period_start: "2026-01-01",
  period_end: "2026-01-31",
  observed_at: "2026-01-31T18:00:00.000Z",
  metric_key: "post_views",
  sample_size: 120,
  rights_status: "customer_owned",
  permitted_uses: ["workspace_analysis"],
  data_scope: "customer_export"
};
const completedImports = [{ import_id: "import-complete", import_status: "completed" }];

test("scores a fully described dataset without claiming independent source verification", () => {
  const profile = buildDatasetEvidenceProfile({
    rows: [completeRow],
    importBatches: completedImports,
    metricDefinitions,
    assessedAt: "2026-02-01T00:00:00.000Z"
  });

  assert.equal(profile.records_assessed, 1);
  assert.equal(profile.metadata_coverage_score, 100);
  assert.equal(profile.fully_described_records, 1);
  assert.equal(profile.import_reconciliation.reconciled, true);
  assert.equal(profile.import_reconciliation.records.linked_to_completed, 1);
  assert.equal(profile.review_required, false);
  assert.equal(profile.status, "no_profile_flags");
  assert.equal(profile.independent_source_verification, "not_performed");
  assert.match(profile.score_definition, /not a measure of source authenticity/i);
  assert.deepEqual(profile.score_weights.map(item => item.weight), [20, 15, 20, 15, 10, 20]);
});

test("reports per-dimension missing and invalid metadata without hiding the gaps", () => {
  const incomplete = {
    ...completeRow,
    record_id: "record-2",
    record_fingerprint: "fingerprint-2",
    source_reference: "",
    collection_method: "customer_upload",
    quality_flags: { origin: "customer_upload" },
    period_end: "2025-12-31",
    observed_at: "2026-01-02T12:00:00.000Z",
    metric_key: "unknown_metric",
    sample_size: "2.5",
    rights_status: "",
    permitted_uses: []
  };
  const profile = buildDatasetEvidenceProfile({
    rows: [completeRow, incomplete],
    importBatches: completedImports,
    metricDefinitions
  });

  assert.equal(profile.metadata_coverage_score, 50);
  assert.equal(profile.fully_described_records, 1);
  const sample = profile.coverage.find(item => item.key === "sample_size");
  assert.equal(sample.records_present, 1);
  assert.equal(sample.invalid, 1);
  assert.equal(sample.missing, 0);
  const window = profile.coverage.find(item => item.key === "measurement_window");
  assert.equal(window.records_present, 1);
  assert.equal(window.invalid, 1);
  assert.equal(profile.quality_signals.invalid_sample_size_rows, 1);
  assert.equal(profile.quality_signals.invalid_measurement_window_rows, 1);
  assert.equal(profile.quality_signals.missing_metric_definition_rows, 1);
  assert.equal(profile.review_required, true);
});

test("customer_upload fallback does not count as an explicitly disclosed collection method", () => {
  const row = {
    ...completeRow,
    collection_method: "customer_upload",
    quality_flags: { origin: "customer_upload" }
  };
  const profile = buildDatasetEvidenceProfile({
    rows: [row],
    importBatches: completedImports,
    metricDefinitions
  });
  const method = profile.coverage.find(item => item.key === "collection_method");
  assert.equal(method.records_present, 0);
  assert.equal(method.missing, 1);
  assert.equal(profile.metadata_coverage_score, 85);
  assert.equal(profile.review_required, true);
});

test("reconciles completed, queued, failed, unknown and orphaned import references", () => {
  const statuses = [
    { import_id: "complete", import_status: "completed" },
    { import_id: "queued", import_status: "queued" },
    { import_id: "failed", import_status: "failed" },
    { import_id: "strange", import_status: "unexpected-state" }
  ];
  const rows = [
    { ...completeRow, record_id: "a", import_id: "complete" },
    { ...completeRow, record_id: "b", import_id: "queued" },
    { ...completeRow, record_id: "c", import_id: "failed" },
    { ...completeRow, record_id: "d", import_id: "strange" },
    { ...completeRow, record_id: "e", import_id: "not-in-registry" },
    { ...completeRow, record_id: "f", import_id: null }
  ];
  const profile = buildDatasetEvidenceProfile({ rows, importBatches: statuses, metricDefinitions });

  assert.equal(profile.import_reconciliation.statuses.completed, 1);
  assert.equal(profile.import_reconciliation.statuses.pending, 1);
  assert.equal(profile.import_reconciliation.statuses.failed, 1);
  assert.equal(profile.import_reconciliation.statuses.unknown, 1);
  assert.deepEqual(profile.import_reconciliation.records, {
    linked_to_completed: 1,
    linked_to_pending: 1,
    linked_to_failed: 1,
    linked_to_unknown: 1,
    missing_import_id: 1,
    missing_import_batch: 1
  });
  assert.equal(profile.import_reconciliation.unresolved_records, 5);
  assert.equal(profile.import_reconciliation.reconciled, false);
  assert.equal(profile.review_required, true);
});

test("an incomplete import registry is never described as reconciled", () => {
  const profile = buildDatasetEvidenceProfile({
    rows: [completeRow],
    importBatches: completedImports,
    metricDefinitions,
    registryComplete: false
  });
  assert.equal(profile.import_reconciliation.registry_complete, false);
  assert.equal(profile.import_reconciliation.reconciled, false);
  assert.equal(profile.review_required, true);
});

test("flags synthetic data, retained raw content, expired rows and duplicate identities", () => {
  const duplicate = {
    ...completeRow,
    data_scope: "synthetic_demo_only",
    source_reference: "SYNTHETIC-DEMO-NOT-REAL-fixture",
    raw_content_retained: true,
    expires_at: "2026-01-01T00:00:00.000Z"
  };
  const profile = buildDatasetEvidenceProfile({
    rows: [duplicate, { ...duplicate }],
    importBatches: completedImports,
    metricDefinitions,
    assessedAt: "2026-02-01T00:00:00.000Z"
  });

  assert.equal(profile.quality_signals.synthetic_demo_rows, 2);
  assert.equal(profile.quality_signals.raw_content_retained_rows, 2);
  assert.equal(profile.quality_signals.expired_rows, 2);
  assert.equal(profile.quality_signals.duplicate_record_ids, 1);
  assert.equal(profile.quality_signals.duplicate_fingerprints, 1);
  assert.equal(profile.review_required, true);
});

test("accepts observations exactly on the measurement window boundaries", () => {
  const rows = [
    { ...completeRow, record_id: "start", observed_at: "2026-01-01T00:00:00.000Z" },
    { ...completeRow, record_id: "end", observed_at: "2026-01-31T23:59:59.999Z" }
  ];
  const profile = buildDatasetEvidenceProfile({
    rows,
    importBatches: completedImports,
    metricDefinitions
  });
  const window = profile.coverage.find(item => item.key === "measurement_window");
  assert.equal(window.records_present, 2);
  assert.equal(window.invalid, 0);
});

test("an empty dataset is clearly marked empty rather than receiving a passing score", () => {
  const profile = buildDatasetEvidenceProfile({ rows: [], importBatches: [], metricDefinitions });
  assert.equal(profile.records_assessed, 0);
  assert.equal(profile.metadata_coverage_score, 0);
  assert.equal(profile.status, "empty");
  assert.equal(profile.review_required, false);
});

test("pending and failed import batches stay visible when no observations were inserted", () => {
  const pending = buildDatasetEvidenceProfile({
    rows: [],
    importBatches: [{ import_id: "import-pending", import_status: "queued" }],
    metricDefinitions
  });
  assert.equal(pending.status, "review_required");
  assert.equal(pending.review_required, true);
  assert.equal(pending.import_reconciliation.unresolved_batches, 1);
  assert.equal(pending.import_reconciliation.reconciled, false);

  const failed = buildDatasetEvidenceProfile({
    rows: [],
    importBatches: [{ import_id: "import-failed", import_status: "failed" }],
    metricDefinitions
  });
  assert.equal(failed.status, "review_required");
  assert.equal(failed.review_required, true);
  assert.equal(failed.quality_signals.failed_import_batches, undefined);
  assert.equal(failed.import_reconciliation.statuses.failed, 1);
});

test("rejects malformed inputs rather than silently treating them as empty datasets", () => {
  assert.throws(() => buildDatasetEvidenceProfile({ rows: {} }), /rows must be an array/i);
  assert.throws(() => buildDatasetEvidenceProfile({ importBatches: {} }), /import batches must be an array/i);
  assert.throws(() => buildDatasetEvidenceProfile({ metricDefinitions: {} }), /metric definitions must be an array/i);
  assert.throws(() => buildDatasetEvidenceProfile({ registryComplete: "yes" }), /registryComplete must be a boolean/i);
});

test("source and public preview use the same evidence-profile engine and UI integration", async () => {
  const [sourceHelper, previewHelper, sourceAgency, previewAgency] = await Promise.all([
    read("src/dataset-evidence-profile.js"),
    read("agency-preview/dataset-evidence-profile.js"),
    read("src/agency.js"),
    read("agency-preview/agency.js")
  ]);
  assert.equal(sourceHelper, previewHelper);
  assert.equal(sourceAgency, previewAgency);
  assert.match(sourceAgency, /loadAllDatasetRows\(\{/);
  assert.match(sourceAgency, /\.eq\("org_id",context\.orgId\)/);
  assert.match(sourceAgency, /\.eq\("workspace_id",context\.workspaceId\)/);
  assert.match(sourceAgency, /registryComplete,assessedAt/);
  assert.match(sourceAgency, /No partial score has been calculated/);
});
