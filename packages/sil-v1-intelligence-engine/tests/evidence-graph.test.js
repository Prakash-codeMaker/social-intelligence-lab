import test from "node:test";
import assert from "node:assert/strict";
import { buildReportEvidenceGraph } from "../../../src/evidence-graph.js";

const report = { report_id: "report-1", report_name: "Monthly brand report" };
const dataset = { dataset_id: "dataset-1", name: "Customer export" };
const snapshot = "a".repeat(64);
const baseRow = {
  dataset_id: "dataset-1",
  record_id: "row-1",
  record_fingerprint: "fingerprint-1",
  import_id: "import-1",
  source_connection_id: "source-1",
  platform: "Instagram",
  entity_type: "brand",
  entity_key: "client-brand",
  entity_name: "Client Brand",
  metric_key: "post_views",
  metric_value: 987654321098,
  metric_unit: "views",
  period_start: "2026-12-01",
  period_end: "2026-12-31",
  data_scope: "customer_export",
  collection_method: "native_analytics_export",
  source_reference: "https://sensitive.example/export.csv"
};
const review = {
  audit_event_id: "review-1",
  action: "report.analyst.reviewed",
  target_type: "saved_report",
  target_id: "report-1",
  org_id: "org-1",
  workspace_id: "workspace-1",
  occurred_at: "2026-12-20T10:00:00.000Z",
  metadata: {
    decision: "approved",
    dataset_snapshot_sha256: snapshot,
    snapshot_record_count: 1,
    reviewer_label: "analyst@example.com",
    notes: "Private reviewer notes"
  }
};
const version = {
  audit_event_id: "version-1",
  action: "report.passport.generated",
  target_type: "saved_report",
  target_id: "report-1",
  org_id: "org-1",
  workspace_id: "workspace-1",
  occurred_at: "2026-12-20T10:05:00.000Z",
  metadata: {
    version_number: 1,
    passport_id: "SIL-EP-123456",
    manifest_sha256: "b".repeat(64),
    review_snapshot_sha256: snapshot,
    review_event_id: "review-1",
    record_count: 1,
    partial: false
  }
};
const growthPlan = {
  audit_event_id: "growth-1",
  action: "report.growth.plan_saved",
  target_id: "report-1",
  org_id: "org-1",
  workspace_id: "workspace-1",
  occurred_at: "2026-12-21T10:00:00.000Z",
  metadata: {
    dataset_id: "dataset-1",
    dataset_snapshot_sha256: snapshot,
    snapshot_record_count: 1,
    plan: {
      schema: "sil/growth-plan/v1",
      metric: "Qualified enquiries",
      objective: "increase_qualified_leads",
      status: "proposed"
    }
  }
};
const outcome = {
  audit_event_id: "outcome-1",
  action: "report.outcome.recorded",
  target_id: "report-1",
  org_id: "org-1",
  workspace_id: "workspace-1",
  occurred_at: "2026-12-22T10:00:00.000Z",
  metadata: {
    metric: "Qualified enquiries",
    outcome: "inconclusive",
    measured_on: "2026-12-22",
    evidence_type: "client_reported_first_party_kpi",
    growth_plan_event_id: "growth-1",
    growth_plan_snapshot_sha256: snapshot,
    baseline: 10,
    current: 12
  }
};

function build(overrides = {}) {
  return buildReportEvidenceGraph({
    report, dataset,
    rows: [baseRow],
    importDiagnostics: {
      total_import_batches: 1,
      completed_import_batches: 1,
      registry_truncated: false
    },
    importBatches: [{ import_id: "import-1", dataset_id: "dataset-1", import_status: "completed", org_id: "org-1", workspace_id: "workspace-1" }],
    sourceConnections: [{
      source_connection_id: "source-1", platform: "Instagram",
      connector_key: "native_export", connection_status: "connected",
      permission_status: "reviewed", org_id: "org-1", workspace_id: "workspace-1"
    }],
    reviewEvents: [review],
    versionEvents: [version],
    growthPlanEvents: [growthPlan],
    outcomeEvents: [outcome],
    movements: [{
      platform: "Instagram", metricKey: "post_views", unit: "views",
      scope: "customer_export", method: "native_analytics_export",
      entityKey: "client-brand", entityName: "Client Brand",
      firstMonth: "2026-12", latestMonth: "2026-12",
      startCount: 1, latestCount: 1
    }],
    snapshotSha256: snapshot,
    tenantContext: { orgId: "org-1", workspaceId: "workspace-1" },
    ...overrides
  });
}

test("builds a bounded lineage from source through outcome with exact event bindings", () => {
  const graph = build();
  assert.equal(graph.schema, "sil/report-evidence-graph/v1");
  assert.equal(graph.status, "connected");
  assert.ok(graph.edges.some(edge => edge.from === "source:source-1" && edge.type === "source_context_for"));
  assert.ok(graph.edges.some(edge => edge.from === "import:import-1" && edge.type === "contains_observations"));
  assert.ok(graph.edges.some(edge => edge.type === "aggregates_into"));
  assert.ok(graph.edges.some(edge => edge.type === "supports_finding"));
  assert.ok(graph.edges.some(edge => edge.from === "review:review-1" && edge.to === "version:version-1"));
  assert.ok(graph.edges.some(edge => edge.from === "version:version-1" && edge.to === "growth:growth-1"));
  assert.ok(graph.edges.some(edge => edge.from === "growth:growth-1" && edge.to === "outcome:outcome-1"));
  assert.equal(graph.summary.observations_included, 1);
});

test("does not copy metric values, raw source references, reviewer notes or personal identifiers into graph nodes", () => {
  const graph = build();
  const serialized = JSON.stringify(graph);
  const metricValueIndex = serialized.indexOf("987654321098");
  assert.equal(metricValueIndex, -1, metricValueIndex >= 0 ? serialized.slice(Math.max(0, metricValueIndex - 50), metricValueIndex + 70) : "");
  assert.equal(serialized.includes("sensitive.example"), false);
  assert.equal(serialized.includes("Private reviewer notes"), false);
  assert.equal(serialized.includes("analyst@example.com"), false);
});

test("surfaces missing import and source lineage instead of silently omitting it", () => {
  const row = {
    ...baseRow,
    import_id: null,
    source_connection_id: null,
    source_reference: "private-customer-source-reference"
  };
  const graph = build({
    rows: [row],
    importBatches: [],
    sourceConnections: [],
    reviewEvents: [],
    versionEvents: [],
    growthPlanEvents: [],
    outcomeEvents: [],
    movements: [],
    warnings: []
  });
  assert.equal(graph.summary.missing_import_observations, 1);
  assert.equal(graph.summary.missing_source_observations, 1);
  assert.ok(graph.nodes.some(node => node.type === "missing_import" && node.status === "missing"));
  assert.ok(graph.nodes.some(node => node.type === "missing_source" && node.status === "missing"));
  assert.ok(graph.alerts.includes("IMPORT_ID_MISSING"));
  assert.ok(graph.alerts.includes("SOURCE_CONNECTION_ID_MISSING"));
});

test("marks a truncated observation or import registry snapshot partial", () => {
  const graph = build({
    truncated: true,
    importDiagnostics: { registry_truncated: true },
    reviewEvents: [],
    versionEvents: [],
    growthPlanEvents: [],
    outcomeEvents: [],
    movements: []
  });
  assert.equal(graph.status, "partial");
  assert.equal(graph.summary.observation_snapshot_partial, true);
  assert.ok(graph.alerts.includes("OBSERVATION_SNAPSHOT_TRUNCATED"));
  assert.ok(graph.alerts.includes("IMPORT_REGISTRY_TRUNCATED"));
});

test("marks reviews and versions stale when the current snapshot digest changes", () => {
  const graph = build({
    snapshotSha256: "c".repeat(64),
    movements: []
  });
  assert.equal(graph.review_status, "stale");
  assert.ok(graph.nodes.some(node => node.type === "analyst_review" && node.status === "stale"));
  assert.ok(graph.nodes.some(node => node.type === "report_version" && node.status === "stale"));
  assert.ok(graph.nodes.some(node => node.type === "growth_action" && node.status === "stale"));
  assert.ok(graph.nodes.some(node => node.type === "measured_outcome" && node.status === "stale"));
});

test("does not include events or source records from another organization or workspace", () => {
  const foreignReview = {
    ...review, audit_event_id: "review-foreign",
    org_id: "org-2", workspace_id: "workspace-2"
  };
  const foreignSource = {
    source_connection_id: "source-foreign", platform: "TikTok",
    org_id: "org-2", workspace_id: "workspace-2"
  };
  const graph = build({
    reviewEvents: [review, foreignReview],
    sourceConnections: [
      { source_connection_id: "source-1", platform: "Instagram", org_id: "org-1", workspace_id: "workspace-1" },
      foreignSource
    ]
  });
  assert.equal(graph.nodes.some(node => node.object_id === "review-foreign"), false);
  assert.equal(graph.nodes.some(node => node.object_id === "source-foreign"), false);
  assert.ok(graph.nodes.some(node => node.type === "missing_source" && node.object_id === "source-1") === false);
});

test("explains incomplete report-version review bindings", () => {
  const graph = build({
    versionEvents: [{
      ...version,
      audit_event_id: "version-unbound",
      metadata: { ...version.metadata, review_event_id: null, review_snapshot_sha256: null }
    }],
    reviewEvents: [],
    growthPlanEvents: [],
    outcomeEvents: [],
    movements: []
  });
  assert.equal(graph.summary.missing_review_bindings, 1);
  assert.ok(graph.nodes.some(node => node.type === "missing_review_binding"));
  assert.ok(graph.nodes.some(node => node.type === "report_version" && node.status === "unbound"));
});

test("keeps the graph bounded and records omitted nodes instead of dropping them silently", () => {
  const rows = Array.from({ length: 500 }, (_, index) => ({
    ...baseRow,
    record_id: "row-" + index,
    import_id: "import-" + index,
    source_connection_id: "source-" + index,
    metric_key: "metric-" + index
  }));
  const graph = build({
    rows,
    importBatches: rows.map(row => ({
      import_id: row.import_id, dataset_id: "dataset-1",
      import_status: "completed", org_id: "org-1", workspace_id: "workspace-1"
    })),
    sourceConnections: rows.map(row => ({
      source_connection_id: row.source_connection_id,
      org_id: "org-1", workspace_id: "workspace-1"
    })),
    reviewEvents: [],
    versionEvents: [],
    growthPlanEvents: [],
    outcomeEvents: [],
    movements: []
  });
  assert.ok(graph.nodes.length <= 600);
  assert.ok(graph.edges.length <= 1200);
  assert.ok(graph.summary.omitted_nodes > 0);
  assert.ok(graph.alerts.includes("GRAPH_NODE_LIMIT_REACHED"));
});

test("exposes exact-series dimensions for direct review-surface navigation", async () => {
  const graph = build();
  const { findEvidenceGraphSeriesTargets } = await import("../../../src/evidence-graph.js");
  const targets = findEvidenceGraphSeriesTargets(graph, {
    entityName: "Client Brand",
    dimensions: {
      platform: "Instagram",
      metric_key: "post_views",
      metric_unit: "views",
      data_scope: "customer_export",
      collection_method: "native_analytics_export",
      reporting_period: "2026-12-01 → 2026-12-31"
    }
  });
  assert.equal(targets.length, 1);
  assert.equal(targets[0].node_id, "series:1");
  assert.equal(graph.nodes.find(node => node.id === targets[0].node_id).entity_name, "Client Brand");
});

test("series navigation never fuzzily links a different entity or incompatible metric", async () => {
  const graph = build();
  const { findEvidenceGraphSeriesTargets } = await import("../../../src/evidence-graph.js");
  assert.deepEqual(findEvidenceGraphSeriesTargets(graph, {
    entityName: "Other Brand",
    dimensions: { platform: "Instagram", metric_key: "post_views" }
  }), []);
  assert.deepEqual(findEvidenceGraphSeriesTargets(graph, {
    entityName: "Client Brand",
    dimensions: { platform: "Instagram", metric_key: "link_clicks" }
  }), []);
});

test("series navigation leaves omitted series unresolved instead of guessing an aggregate match", async () => {
  const rows = Array.from({ length: 120 }, (_, index) => ({
    ...baseRow, record_id: "row-" + index, metric_key: "metric-" + String(index).padStart(3, "0")
  }));
  const graph = build({ rows, movements: [], reviewEvents: [], versionEvents: [], growthPlanEvents: [], outcomeEvents: [] });
  assert.ok(graph.nodes.some(node => node.type === "aggregated_metric_series"));
  const { findEvidenceGraphSeriesTargets } = await import("../../../src/evidence-graph.js");
  assert.deepEqual(findEvidenceGraphSeriesTargets(graph, {
    entityName: "Client Brand",
    dimensions: { platform: "Instagram", metric_key: "metric-119" }
  }), []);
});

test("rejects malformed graph inputs and requires a report plus dataset", () => {
  assert.throws(() => buildReportEvidenceGraph({ report, dataset, rows: {} }), /rows must be an array/);
  assert.throws(() => buildReportEvidenceGraph({ report, dataset, rows: [], importBatches: {} }), /arrays/);
  assert.throws(() => buildReportEvidenceGraph({ report: {}, dataset, rows: [] }), /saved report and its dataset/);
});
