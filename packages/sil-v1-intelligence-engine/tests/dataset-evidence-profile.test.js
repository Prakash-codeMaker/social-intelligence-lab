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

test("reconciles completed, in-progress, cancelled, failed, unknown and orphaned import references", () => {
  const statuses = [
    { import_id: "complete", import_status: "completed" },
    { import_id: "queued", import_status: "queued" },
    { import_id: "validating", import_status: "validating" },
    { import_id: "ready", import_status: "ready" },
    { import_id: "failed", import_status: "failed" },
    { import_id: "cancelled", import_status: "cancelled" },
    { import_id: "strange", import_status: "unexpected-state" }
  ];
  const rows = [
    { ...completeRow, record_id: "a", import_id: "complete" },
    { ...completeRow, record_id: "b", import_id: "queued" },
    { ...completeRow, record_id: "c", import_id: "validating" },
    { ...completeRow, record_id: "d", import_id: "ready" },
    { ...completeRow, record_id: "e", import_id: "failed" },
    { ...completeRow, record_id: "f", import_id: "cancelled" },
    { ...completeRow, record_id: "g", import_id: "strange" },
    { ...completeRow, record_id: "h", import_id: "not-in-registry" },
    { ...completeRow, record_id: "i", import_id: null }
  ];
  const profile = buildDatasetEvidenceProfile({ rows, importBatches: statuses, metricDefinitions });

  assert.equal(profile.import_reconciliation.statuses.completed, 1);
  assert.equal(profile.import_reconciliation.statuses.pending, 3);
  assert.equal(profile.import_reconciliation.statuses.failed, 1);
  assert.equal(profile.import_reconciliation.statuses.cancelled, 1);
  assert.equal(profile.import_reconciliation.statuses.unknown, 1);
  assert.deepEqual(profile.import_reconciliation.records, {
    linked_to_completed: 1,
    linked_to_pending: 3,
    linked_to_failed: 1,
    linked_to_cancelled: 1,
    linked_to_unknown: 1,
    missing_import_id: 1,
    missing_import_batch: 1
  });
  assert.equal(profile.import_reconciliation.unresolved_records, 8);
  assert.equal(profile.import_reconciliation.unresolved_batches, 6);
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
  assert.equal(failed.quality_signals.failed_import_batches, 1);
  assert.equal(failed.import_reconciliation.statuses.failed, 1);
});

test("rejects malformed inputs rather than silently treating them as empty datasets", () => {
  assert.throws(() => buildDatasetEvidenceProfile({ rows: {} }), /rows must be an array/i);
  assert.throws(() => buildDatasetEvidenceProfile({ importBatches: {} }), /import batches must be an array/i);
  assert.throws(() => buildDatasetEvidenceProfile({ metricDefinitions: {} }), /metric definitions must be an array/i);
  assert.throws(() => buildDatasetEvidenceProfile({ registryComplete: "yes" }), /registryComplete must be a boolean/i);
});

test("returns no remediation actions for a clean, fully described dataset", () => {
  const profile = buildDatasetEvidenceProfile({
    rows: [completeRow],
    importBatches: completedImports,
    metricDefinitions
  });
  assert.equal(profile.remediation_plan.status, "no_open_flags");
  assert.equal(profile.remediation_plan.total_actions, 0);
  assert.deepEqual(profile.remediation_plan.priority_counts, { P0: 0, P1: 0, P2: 0 });
});

test("prioritizes rights, synthetic data and retention before reconciliation and metadata fixes", () => {
  const rows = [
    {
      ...completeRow,
      record_id: "priority-1",
      record_fingerprint: "priority-fp-1",
      data_scope: "synthetic_demo_only",
      raw_content_retained: true,
      expires_at: "2026-01-01T00:00:00.000Z",
      rights_status: "restricted",
      source_connection_id: "source-1",
      permitted_uses: ["workspace_analysis", "client_report_review"]
    },
    {
      ...completeRow,
      record_id: "priority-2",
      record_fingerprint: "priority-fp-2",
      source_connection_id: "missing-source",
      source_reference: "",
      collection_method: "customer_upload",
      quality_flags: { origin: "customer_upload" },
      period_start: "2026-02-01",
      period_end: "2026-01-01",
      observed_at: "2026-01-15T00:00:00.000Z",
      metric_key: "not-in-dictionary",
      sample_size: 0
    }
  ];
  const profile = buildDatasetEvidenceProfile({
    rows,
    importBatches: [
      ...completedImports,
      { import_id: "failed-import", import_status: "failed" }
    ],
    sourceConnections: [{
      source_connection_id: "source-1",
      connection_status: "connected",
      permission_status: "restricted",
      permitted_uses: ["workspace_analysis"]
    }],
    metricDefinitions,
    registryComplete: false,
    assessedAt: "2026-12-26T10:00:00.000Z"
  });
  const items = profile.remediation_plan.items;
  assert.equal(profile.remediation_plan.status, "action_required");
  assert.deepEqual(items.map(item => item.priority), ["P0", "P0", "P0", "P0", "P1", "P1", "P2"]);
  assert.deepEqual(items.map(item => item.id), [
    "rights_and_use_review",
    "synthetic_data_isolation",
    "raw_content_retention",
    "expired_evidence_review",
    "import_registry_reconciliation",
    "source_connection_reconciliation",
    "metadata_completion"
  ]);
  assert.equal(items[0].flag_counts.restricted_rights_rows, 1);
  assert.equal(items[0].flag_counts.records_with_use_scope_exceeding_source_connection, 1);
  assert.match(items[0].next_step, /qualified reviewer/i);
  assert.match(items[0].next_step, /provider terms/i);
  assert.match(items[4].next_step, /do not manually delete/i);
  assert.equal(items[6].flag_counts.missing_or_invalid_source_references, 1);
  assert.equal(profile.remediation_plan.interpretation_boundary.includes("not legal advice"), true);
});

test("reports duplicate record identities as a dedicated P1 remediation action", () => {
  const rows = [
    completeRow,
    { ...completeRow, record_fingerprint: "another-fingerprint" }
  ];
  const profile = buildDatasetEvidenceProfile({
    rows,
    importBatches: completedImports,
    metricDefinitions
  });
  const item = profile.remediation_plan.items.find(entry => entry.id === "duplicate_record_identity");
  assert.ok(item);
  assert.equal(item.priority, "P1");
  assert.equal(item.flag_counts.duplicate_record_ids, 1);
});

test("records the complete read interval and explicitly labels the assessment non-atomic", () => {
  const profile = buildDatasetEvidenceProfile({
    rows: [completeRow],
    importBatches: completedImports,
    metricDefinitions,
    sourceConnections: [{ source_connection_id: "source-1" }],
    assessmentWindow: {
      startedAt: "2026-12-26T10:00:00.000Z",
      completedAt: "2026-12-26T10:00:02.500Z"
    }
  });
  assert.deepEqual(profile.assessment_window, {
    started_at: "2026-12-26T10:00:00.000Z",
    completed_at: "2026-12-26T10:00:02.500Z",
    duration_ms: 2500,
    consistency: "best_effort_non_atomic",
    atomic_snapshot: false,
    change_detection: "not_available",
    read_counts: { records: 1, import_batches: 1, source_connections: 1 }
  });
});

test("rejects missing, malformed and reversed assessment-window timestamps", () => {
  assert.throws(() => buildDatasetEvidenceProfile({
    assessmentWindow: { startedAt: "not-a-date", completedAt: "2026-12-26T10:00:02.500Z" }
  }), /valid dates/i);
  assert.throws(() => buildDatasetEvidenceProfile({
    assessmentWindow: { startedAt: "2026-12-26T10:00:02.500Z", completedAt: "2026-12-26T10:00:00.000Z" }
  }), /cannot precede/i);
  assert.throws(() => buildDatasetEvidenceProfile({ assessmentWindow: [] }), /must be an object/i);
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
  assert.match(sourceAgency, /assessmentWindow:\{startedAt:assessmentStartedAt,completedAt:assessmentCompletedAt\}/);
  assert.match(sourceAgency, /assessedAt:assessmentCompletedAt/);
  assert.match(sourceAgency, /No partial score has been calculated/);
});


test("expired rights remain a review blocker even when every metadata field is present", () => {
  const row = { ...completeRow, rights_status: "expired" };
  const profile = buildDatasetEvidenceProfile({
    rows: [row],
    importBatches: completedImports,
    metricDefinitions,
    assessedAt: "2026-02-01T00:00:00.000Z"
  });
  assert.equal(profile.metadata_coverage_score, 100);
  assert.equal(profile.quality_signals.expired_rights_rows, 1);
  assert.equal(profile.review_required, true);
  assert.equal(profile.status, "review_required");
});

test("restricted, research-only, unknown rights and missing permitted-use labels are explicit review signals", () => {
  const rows = [
    { ...completeRow, record_id: "rights-1", record_fingerprint: "fp-1", rights_status: "restricted" },
    { ...completeRow, record_id: "rights-2", record_fingerprint: "fp-2", rights_status: "research_only" },
    { ...completeRow, record_id: "rights-3", record_fingerprint: "fp-3", rights_status: "future-value" },
    { ...completeRow, record_id: "rights-4", record_fingerprint: "fp-4", rights_status: "customer_owned", permitted_uses: [] }
  ];
  const profile = buildDatasetEvidenceProfile({ rows, importBatches: completedImports, metricDefinitions });
  assert.equal(profile.quality_signals.restricted_rights_rows, 1);
  assert.equal(profile.quality_signals.research_only_rights_rows, 1);
  assert.equal(profile.quality_signals.unknown_rights_status_rows, 1);
  assert.equal(profile.quality_signals.missing_permitted_use_rows, 1);
  assert.equal(profile.review_required, true);
});

test("maps every Neon in-progress import state to pending and cancelled to a terminal warning", () => {
  const profile = buildDatasetEvidenceProfile({
    rows: [],
    importBatches: [
      { import_id: "queued", import_status: "queued" },
      { import_id: "validating", import_status: "validating" },
      { import_id: "ready", import_status: "ready" },
      { import_id: "processing", import_status: "processing" },
      { import_id: "cancelled", import_status: "cancelled" }
    ],
    metricDefinitions
  });
  assert.equal(profile.import_reconciliation.statuses.pending, 4);
  assert.equal(profile.import_reconciliation.statuses.cancelled, 1);
  assert.equal(profile.import_reconciliation.statuses.unknown, 0);
  assert.equal(profile.quality_signals.cancelled_import_batches, 1);
  assert.equal(profile.import_reconciliation.unresolved_batches, 5);
  assert.equal(profile.review_required, true);
});

test("flags malformed and duplicate import registry identifiers rather than overwriting a mapping", () => {
  const profile = buildDatasetEvidenceProfile({
    rows: [{ ...completeRow, import_id: "duplicate-import" }],
    importBatches: [
      { import_id: null, import_status: "completed" },
      { import_id: "duplicate-import", import_status: "completed" },
      { import_id: "duplicate-import", import_status: "failed" }
    ],
    metricDefinitions
  });
  assert.equal(profile.import_reconciliation.registry_integrity.missing_import_id_batches, 1);
  assert.equal(profile.import_reconciliation.registry_integrity.duplicate_import_id_groups, 1);
  assert.equal(profile.import_reconciliation.records.linked_to_unknown, 1);
  assert.equal(profile.import_reconciliation.reconciled, false);
  assert.equal(profile.review_required, true);
});

test("rejects unknown rights enums from metadata coverage while preserving the review signal", () => {
  const row = { ...completeRow, rights_status: "unreviewed_future_status" };
  const profile = buildDatasetEvidenceProfile({
    rows: [row],
    importBatches: completedImports,
    metricDefinitions
  });
  const rights = profile.coverage.find(item => item.key === "rights_and_permitted_uses");
  assert.equal(rights.records_present, 0);
  assert.equal(rights.invalid, 1);
  assert.equal(profile.metadata_coverage_score, 80);
  assert.equal(profile.quality_signals.unknown_rights_status_rows, 1);
  assert.equal(profile.review_required, true);
});

test("rejects malformed permitted-use arrays without guessing their legal meaning", () => {
  const rows = [
    { ...completeRow, record_id: "uses-1", record_fingerprint: "use-fp-1", permitted_uses: ["workspace_analysis", ""] },
    { ...completeRow, record_id: "uses-2", record_fingerprint: "use-fp-2", permitted_uses: ["workspace_analysis", "WORKSPACE_ANALYSIS"] },
    { ...completeRow, record_id: "uses-3", record_fingerprint: "use-fp-3", permitted_uses: ["workspace_analysis", 42] },
    { ...completeRow, record_id: "uses-4", record_fingerprint: "use-fp-4", permitted_uses: ["x".repeat(121)] }
  ];
  const profile = buildDatasetEvidenceProfile({ rows, importBatches: completedImports, metricDefinitions });
  const rights = profile.coverage.find(item => item.key === "rights_and_permitted_uses");
  assert.equal(rights.records_present, 0);
  assert.equal(rights.invalid, 4);
  assert.equal(profile.quality_signals.invalid_permitted_use_rows, 4);
  assert.equal(profile.review_required, true);
  assert.equal(profile.independent_source_verification, "not_performed");
});

test("treats missing rights status and empty permitted-use arrays as missing metadata", () => {
  const row = { ...completeRow, rights_status: "", permitted_uses: [] };
  const profile = buildDatasetEvidenceProfile({ rows: [row], importBatches: completedImports, metricDefinitions });
  const rights = profile.coverage.find(item => item.key === "rights_and_permitted_uses");
  assert.equal(rights.records_present, 0);
  assert.equal(rights.missing, 1);
  assert.equal(rights.invalid, 0);
  assert.equal(profile.quality_signals.missing_rights_status_rows, 1);
  assert.equal(profile.quality_signals.missing_permitted_use_rows, 1);
  assert.equal(profile.review_required, true);
});


test("summarizes declared rights statuses and permitted-use labels without implying permission verification", () => {
  const rows = [
    { ...completeRow, record_id: "summary-1", record_fingerprint: "summary-fp-1", permitted_uses: ["workspace_analysis", "client_report_review"] },
    { ...completeRow, record_id: "summary-2", record_fingerprint: "summary-fp-2", rights_status: "restricted", permitted_uses: ["workspace_analysis"] },
    { ...completeRow, record_id: "summary-3", record_fingerprint: "summary-fp-3", permitted_uses: ["workspace_analysis", " "] }
  ];
  const profile = buildDatasetEvidenceProfile({ rows, importBatches: completedImports, metricDefinitions });
  assert.deepEqual(profile.rights_summary.status_counts, {
    authorized: 0,
    customer_owned: 2,
    restricted: 1,
    research_only: 0,
    expired: 0,
    unknown: 0,
    missing: 0
  });
  assert.deepEqual(profile.rights_summary.permitted_use_labels, [
    { label: "client_report_review", record_count: 1 },
    { label: "workspace_analysis", record_count: 2 }
  ]);
  assert.equal(profile.rights_summary.invalid_permitted_use_rows, 1);
  assert.equal(profile.independent_source_verification, "not_performed");
});


test("reconciles a linked source connection with an authorized and reviewed permission declaration", () => {
  const row = { ...completeRow, source_connection_id: "source-1" };
  const profile = buildDatasetEvidenceProfile({
    rows: [row],
    importBatches: completedImports,
    sourceConnections: [{
      source_connection_id: "source-1",
      connection_status: "connected",
      permission_status: "authorized",
      permitted_uses: ["workspace_analysis"],
      permission_reviewed_at: "2026-01-15T10:00:00.000Z"
    }],
    metricDefinitions
  });
  assert.equal(profile.source_connection_summary.complete, true);
  assert.equal(profile.source_connection_summary.connection_statuses.connected, 1);
  assert.equal(profile.source_connection_summary.permission_statuses.authorized, 1);
  assert.equal(profile.source_connection_summary.record_linkage.records_with_source_connection, 1);
  assert.equal(profile.source_connection_summary.record_linkage.records_missing_source_connection, 0);
  assert.equal(profile.review_required, false);
});

test("keeps revoked connections and restricted or expired source permissions as review blockers", () => {
  const rows = [
    { ...completeRow, record_id: "source-a", record_fingerprint: "source-fp-a", source_connection_id: "source-revoked" },
    { ...completeRow, record_id: "source-b", record_fingerprint: "source-fp-b", source_connection_id: "source-expired" }
  ];
  const sourceConnections = [
    { source_connection_id: "source-revoked", connection_status: "revoked", permission_status: "revoked", permitted_uses: ["workspace_analysis"] },
    { source_connection_id: "source-expired", connection_status: "connected", permission_status: "expired", permitted_uses: ["workspace_analysis"] }
  ];
  const profile = buildDatasetEvidenceProfile({ rows, importBatches: completedImports, sourceConnections, metricDefinitions });
  assert.equal(profile.source_connection_summary.record_linkage.records_linked_to_non_authorized_permission, 2);
  assert.equal(profile.source_connection_summary.record_linkage.records_linked_to_revoked_connection, 1);
  assert.equal(profile.source_connection_summary.permission_statuses.revoked, 1);
  assert.equal(profile.source_connection_summary.permission_statuses.expired, 1);
  assert.equal(profile.review_required, true);
});

test("fails closed when an observation references a missing source connection", () => {
  const row = { ...completeRow, source_connection_id: "missing-source" };
  const profile = buildDatasetEvidenceProfile({ rows: [row], importBatches: completedImports, sourceConnections: [], metricDefinitions });
  assert.equal(profile.source_connection_summary.complete, false);
  assert.equal(profile.source_connection_summary.record_linkage.records_missing_source_connection, 1);
  assert.equal(profile.source_connection_summary.record_linkage.records_linked_to_non_authorized_permission, 1);
  assert.equal(profile.review_required, true);
});

test("rejects duplicate source connection IDs rather than overwriting permission state", () => {
  const row = { ...completeRow, source_connection_id: "duplicate-source" };
  const profile = buildDatasetEvidenceProfile({
    rows: [row],
    importBatches: completedImports,
    sourceConnections: [
      { source_connection_id: "duplicate-source", connection_status: "connected", permission_status: "authorized", permission_reviewed_at: "2026-01-15T10:00:00.000Z" },
      { source_connection_id: "duplicate-source", connection_status: "revoked", permission_status: "revoked" }
    ],
    metricDefinitions
  });
  assert.equal(profile.source_connection_summary.registry_integrity.duplicate_source_connection_id_groups, 1);
  assert.equal(profile.source_connection_summary.record_linkage.records_missing_source_connection, 1);
  assert.equal(profile.source_connection_summary.complete, false);
  assert.equal(profile.review_required, true);
});

test("requires an authorization review timestamp for a source connection marked authorized", () => {
  const row = { ...completeRow, source_connection_id: "unreviewed-source" };
  const profile = buildDatasetEvidenceProfile({
    rows: [row],
    importBatches: completedImports,
    sourceConnections: [{
      source_connection_id: "unreviewed-source",
      connection_status: "connected",
      permission_status: "authorized",
      permitted_uses: ["workspace_analysis"],
      permission_reviewed_at: null
    }],
    metricDefinitions
  });
  assert.equal(profile.source_connection_summary.complete, false);
  assert.equal(profile.source_connection_summary.record_linkage.records_linked_to_invalid_permission_attestation, 1);
  assert.equal(profile.review_required, true);
});


test("requires a permission review date and non-empty structured permitted uses for authorized source connections", () => {
  const row = { ...completeRow, source_connection_id: "source-authorized" };
  const profile = buildDatasetEvidenceProfile({
    rows: [row],
    importBatches: completedImports,
    sourceConnections: [{
      source_connection_id: "source-authorized",
      connection_status: "connected",
      permission_status: "authorized",
      permitted_uses: [],
      permission_reviewed_at: null
    }],
    metricDefinitions
  });
  assert.equal(profile.source_connection_summary.complete, false);
  assert.equal(profile.source_connection_summary.record_linkage.records_linked_to_invalid_permission_attestation, 1);
  assert.equal(profile.review_required, true);
});

test("flags a record's declared uses when they exceed the linked source connection's declared use labels", () => {
  const row = {
    ...completeRow,
    source_connection_id: "source-narrow",
    permitted_uses: ["workspace_analysis", "client_report_review"]
  };
  const profile = buildDatasetEvidenceProfile({
    rows: [row],
    importBatches: completedImports,
    sourceConnections: [{
      source_connection_id: "source-narrow",
      connection_status: "connected",
      permission_status: "authorized",
      permitted_uses: ["workspace_analysis"],
      permission_reviewed_at: "2026-01-15T10:00:00.000Z"
    }],
    metricDefinitions
  });
  assert.equal(profile.source_connection_summary.record_linkage.records_with_use_scope_exceeding_source_connection, 1);
  assert.equal(profile.quality_signals.records_with_use_scope_exceeding_source_connection, 1);
  assert.equal(profile.review_required, true);
  assert.equal(profile.independent_source_verification, "not_performed");
});

test("unknown source connection lifecycle states are not silently accepted", () => {
  const row = { ...completeRow, source_connection_id: "source-unknown-state" };
  const profile = buildDatasetEvidenceProfile({
    rows: [row],
    importBatches: completedImports,
    sourceConnections: [{
      source_connection_id: "source-unknown-state",
      connection_status: "future_connection_state",
      permission_status: "authorized",
      permitted_uses: ["workspace_analysis"],
      permission_reviewed_at: "2026-01-15T10:00:00.000Z"
    }],
    metricDefinitions
  });
  assert.equal(profile.source_connection_summary.connection_statuses.unknown, 1);
  assert.equal(profile.source_connection_summary.record_linkage.records_linked_to_unknown_connection_status, 1);
  assert.equal(profile.review_required, true);
});
