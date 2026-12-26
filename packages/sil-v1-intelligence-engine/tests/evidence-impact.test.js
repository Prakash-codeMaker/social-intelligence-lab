import test from "node:test";
import assert from "node:assert/strict";
import { buildEvidenceImpactAnalysis } from "../../../src/evidence-impact.js";

function makeGraph(overrides = {}) {
  const nodes = [
    { id: "import:1", anchor: "a-import", type: "import_batch", label: "Import batch 1", status: "recorded" },
    { id: "observation:1", anchor: "a-observation", type: "observation_group", label: "Observation group 1", status: "recorded" },
    { id: "series:reach", anchor: "a-reach", type: "metric_series", label: "Reach · Instagram", status: "recorded",
      metric_key: "reach", metric_unit: "accounts", platform: "Instagram", data_scope: "organic",
      collection_method: "native_export", period_start: "2026-12-01", period_end: "2026-12-31" },
    { id: "finding:1", anchor: "a-finding", type: "report_finding", label: "Reach movement finding", status: "recorded" },
    { id: "review:1", anchor: "a-review", type: "analyst_review", label: "Analyst review", status: "stale" },
    { id: "version:1", anchor: "a-version", type: "report_version", label: "Report version v1", status: "stale" },
    { id: "growth:1", anchor: "a-growth", type: "growth_action", label: "Growth action", status: "stale" },
    { id: "outcome:1", anchor: "a-outcome", type: "measured_outcome", label: "Measured outcome", status: "stale" },
    { id: "series:impressions", anchor: "a-impressions", type: "metric_series", label: "Impressions · Instagram", status: "recorded",
      metric_key: "impressions", metric_unit: "views", platform: "Instagram", data_scope: "organic",
      collection_method: "native_export", period_start: "2026-12-01", period_end: "2026-12-31" },
    { id: "missing:import", anchor: "a-missing", type: "missing_import", label: "Import link missing", status: "missing" },
    { id: "aggregated:series", anchor: "a-aggregated", type: "aggregated_metric_series", label: "Additional series", status: "aggregated" }
  ];
  const edges = [
    { from: "import:1", to: "observation:1", type: "contains_observations", status: "linked" },
    { from: "observation:1", to: "series:reach", type: "aggregates_into", status: "linked" },
    { from: "series:reach", to: "finding:1", type: "supports_finding", status: "linked" },
    { from: "finding:1", to: "review:1", type: "reviewed_under_snapshot", status: "stale" },
    { from: "review:1", to: "version:1", type: "review_receipt_for", status: "stale" },
    { from: "version:1", to: "growth:1", type: "snapshot_supports_growth_action", status: "stale" },
    { from: "growth:1", to: "outcome:1", type: "measured_by_outcome", status: "linked" }
  ];
  return {
    schema: "sil/report-evidence-graph/v1",
    report_id: "report-1",
    status: "connected",
    alerts: [],
    summary: { omitted_nodes: 0, omitted_edges: 0, partial_reasons: [] },
    nodes,
    edges,
    ...overrides
  };
}

test("traces an import change through observations, a finding, review and downstream decisions", () => {
  const analysis = buildEvidenceImpactAnalysis({
    graph: makeGraph(),
    diff: { available: true, changed: true, changes: [
      { key: "imports", label: "Import registry", severity: "review" }
    ] }
  });
  const ids = new Set(analysis.items.map(item => item.node_id));
  for (const id of ["import:1", "observation:1", "series:reach", "finding:1", "review:1",
    "version:1", "growth:1", "outcome:1"]) {
    assert.equal(ids.has(id), true, id + " should appear in the impact path");
  }
  assert.equal(analysis.status, "action_required");
  assert.ok(analysis.items.some(item => item.node_id === "finding:1" && item.priority === "P0"));
});

test("dimension changes only seed exact matching current metric series", () => {
  const analysis = buildEvidenceImpactAnalysis({
    graph: makeGraph(),
    diff: { available: true, changed: true, changes: [
      { key: "metric_keys", label: "Metric definitions", detail: "Added: reach · Removed: impressions",
        graph_values: ["reach"] }
    ] }
  });
  const ids = new Set(analysis.items.map(item => item.node_id));
  assert.equal(ids.has("series:reach"), true);
  assert.equal(ids.has("series:impressions"), false);
  assert.ok(analysis.items.some(item => item.id === "unknown:removed-dimension:metric_keys"));
});

test("a reporting-window change only links to series with the exact current date range", () => {
  const graph = makeGraph();
  graph.nodes.push({
    id: "series:other-period", anchor: "a-other-period", type: "metric_series", label: "Other period",
    status: "recorded", period_start: "2026-11-01", period_end: "2026-11-30"
  });
  const analysis = buildEvidenceImpactAnalysis({
    graph,
    diff: { available: true, changed: true, changes: [
      { key: "reporting_window", label: "Evidence reporting window",
        before: "2026-11-01 → 2026-11-30", after: "2026-12-01 → 2026-12-31" }
    ] }
  });
  const ids = new Set(analysis.items.map(item => item.node_id));
  assert.equal(ids.has("series:reach"), true);
  assert.equal(ids.has("series:other-period"), false);
});

test("stale approvals are reported even without a prior version diff", () => {
  const analysis = buildEvidenceImpactAnalysis({ graph: makeGraph() });
  assert.ok(analysis.items.some(item => item.node_id === "review:1" && item.certainty === "stale_binding"));
  assert.ok(analysis.items.some(item => item.node_id === "version:1" && item.status === "stale"));
});

test("partial graphs and missing lineage are explicitly unknown, never unaffected", () => {
  const graph = makeGraph({
    status: "partial",
    alerts: ["IMPORT_REGISTRY_TRUNCATED"],
    summary: { omitted_nodes: 2, omitted_edges: 1, partial_reasons: ["IMPORT_REGISTRY_TRUNCATED"] }
  });
  const analysis = buildEvidenceImpactAnalysis({
    graph,
    diff: { available: true, changed: true, changes: [
      { key: "imports", label: "Import registry", severity: "review" }
    ] }
  });
  assert.ok(analysis.items.some(item => item.id === "unknown:graph-completeness"));
  assert.ok(analysis.items.some(item => item.node_id === "missing:import" && item.status === "unknown"));
  assert.ok(analysis.items.some(item => item.node_id === "aggregated:series" && item.status === "unknown"));
});

test("does not traverse or include graph nodes explicitly marked for another tenant", () => {
  const graph = makeGraph();
  graph.nodes.push({
    id: "series:foreign", anchor: "a-foreign", type: "metric_series", label: "Foreign series",
    status: "recorded", org_id: "org-2", workspace_id: "workspace-2", metric_key: "reach"
  });
  graph.edges.push({ from: "observation:1", to: "series:foreign", type: "aggregates_into", status: "linked" });
  const analysis = buildEvidenceImpactAnalysis({
    graph,
    tenantContext: { orgId: "org-1", workspaceId: "workspace-1" },
    diff: { available: true, changed: true, changes: [
      { key: "imports", label: "Import registry" }
    ] }
  });
  assert.equal(analysis.items.some(item => item.node_id === "series:foreign"), false);
});

test("an explicitly selected graph node is an exact seed and descendants are indirect", () => {
  const analysis = buildEvidenceImpactAnalysis({
    graph: makeGraph(),
    selectedNodeId: "series:reach"
  });
  assert.equal(analysis.items.find(item => item.node_id === "series:reach").certainty, "exact");
  assert.equal(analysis.items.find(item => item.node_id === "finding:1").certainty, "indirect");
});

test("unavailable legacy diffs create an explicit unknown item", () => {
  const analysis = buildEvidenceImpactAnalysis({
    graph: makeGraph(),
    diff: { available: false, reason: "A version predates the evidence summary." }
  });
  assert.ok(analysis.items.some(item => item.id === "unknown:historical-diff"));
});

test("impact output is bounded and deterministically ordered", () => {
  const graph = makeGraph();
  const first = buildEvidenceImpactAnalysis({ graph, maxItems: 4 });
  const second = buildEvidenceImpactAnalysis({ graph, maxItems: 4 });
  assert.equal(first.items.length, 4);
  assert.deepEqual(first.items, second.items);
  assert.ok(first.summary.omitted_items > 0);
});

test("rejects malformed graphs instead of manufacturing impact links", () => {
  assert.throws(() => buildEvidenceImpactAnalysis({ graph: null }), /valid report-scoped Evidence Graph/);
});


test("removed-only dimension changes do not seed unrelated current series", () => {
  const analysis = buildEvidenceImpactAnalysis({
    graph: makeGraph(),
    diff: { available: true, changed: true, changes: [
      { key: "metric_keys", label: "Metric definitions", detail: "Removed: impressions",
        graph_values: ["reach"] }
    ] }
  });
  assert.equal(analysis.items.some(item => item.node_id === "series:reach"), false);
  assert.equal(analysis.items.some(item => item.node_id === "series:impressions"), false);
  assert.ok(analysis.items.some(item => item.id === "unknown:removed-dimension:metric_keys"));
});


test("unknown lineage propagates to every downstream dependent node", () => {
  const graph = makeGraph();
  graph.nodes.find(node => node.id === "observation:1").status = "partial";
  const analysis = buildEvidenceImpactAnalysis({
    graph,
    diff: { available: true, changed: true, changes: [
      { key: "imports", label: "Import registry" }
    ] }
  });
  assert.equal(analysis.items.find(item => item.node_id === "series:reach").certainty, "unknown");
  assert.equal(analysis.items.find(item => item.node_id === "finding:1").certainty, "unknown");
});

test("selecting a finding traces both supporting evidence and downstream decisions", () => {
  const analysis = buildEvidenceImpactAnalysis({ graph: makeGraph(), selectedNodeId: "finding:1" });
  const byId = new Map(analysis.items.map(item => [item.node_id, item]));
  assert.equal(byId.get("finding:1").certainty, "exact");
  assert.equal(byId.get("series:reach").trace_direction, "upstream");
  assert.equal(byId.get("observation:1").trace_direction, "upstream");
  assert.equal(byId.get("review:1").trace_direction, "downstream");
  assert.equal(byId.get("version:1").trace_direction, "downstream");
  assert.equal(byId.get("growth:1").trace_direction, "downstream");
  assert.equal(analysis.mode, "selected_node");
  assert.ok(analysis.related_node_ids.includes("series:reach"));
  assert.ok(analysis.related_node_ids.includes("review:1"));
});

test("selecting an import traces downstream evidence without inventing inbound links", () => {
  const analysis = buildEvidenceImpactAnalysis({ graph: makeGraph(), selectedNodeId: "import:1" });
  const byId = new Map(analysis.items.map(item => [item.node_id, item]));
  assert.equal(byId.get("import:1").certainty, "exact");
  assert.equal(byId.get("observation:1").trace_direction, "downstream");
  assert.equal(byId.get("finding:1").trace_direction, "downstream");
  assert.equal(byId.get("series:reach").trace_direction, "downstream");
  assert.equal(byId.get("review:1").trace_direction, "downstream");
  assert.equal(byId.has("series:impressions"), false);
});

test("bidirectional investigation terminates safely when the graph contains a cycle", () => {
  const graph = makeGraph();
  graph.edges.push({ from: "finding:1", to: "series:reach", type: "test_cycle", status: "linked" });
  const analysis = buildEvidenceImpactAnalysis({ graph, selectedNodeId: "finding:1" });
  assert.ok(analysis.items.length < 20);
  assert.equal(analysis.items.find(item => item.node_id === "finding:1").certainty, "exact");
});

test("an isolated selected node is not mislabeled as an affected dependency", () => {
  const graph = makeGraph({
    nodes: [{ id: "source:solo", anchor: "a-solo", type: "source_context", label: "Unconnected source", status: "recorded" }],
    edges: []
  });
  const analysis = buildEvidenceImpactAnalysis({ graph, selectedNodeId: "source:solo" });
  assert.equal(analysis.status, "selected");
  assert.equal(analysis.items.length, 1);
  assert.equal(analysis.items[0].status, "selected");
  assert.equal(analysis.items[0].trace_direction, "selected");
  assert.equal(analysis.summary.affected_items, 0);
});
