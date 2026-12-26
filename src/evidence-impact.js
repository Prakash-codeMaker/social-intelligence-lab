import { evidenceGraphStagesForDiff } from "./evidence-diff.js";

const STAGE_NODE_TYPES = Object.freeze({
  sources: ["source_context", "missing_source", "aggregated_source_context"],
  imports: ["import_batch", "missing_import", "aggregated_import_batches"],
  observations: ["observation_group", "aggregated_observation_groups"],
  series: ["metric_series", "aggregated_metric_series"],
  findings: ["report_finding", "quality_gate", "missing_finding_evidence"],
  reviews: ["analyst_review", "report_version", "missing_review_binding"],
  outcomes: ["growth_action", "measured_outcome", "unlinked_outcome"]
});

const DIMENSION_FIELDS = Object.freeze({
  platforms: "platform",
  metric_keys: "metric_key",
  units: "metric_unit",
  data_scopes: "data_scope",
  collection_methods: "collection_method"
});

const MAX_ITEMS = 80;
const MAX_VISITS = 8000;
const CERTAINTY_RANK = Object.freeze({
  exact: 0,
  indirect: 1,
  stale_binding: 2,
  unknown: 3
});

const asText = value => value === null || value === undefined ? "" : String(value).trim();
const unique = values => [...new Set(values.map(asText).filter(Boolean))].sort((a, b) => a.localeCompare(b));

function belongsToTenant(node, tenantContext) {
  const orgId = asText(tenantContext?.orgId || tenantContext?.org_id);
  const workspaceId = asText(tenantContext?.workspaceId || tenantContext?.workspace_id);
  const nodeOrg = asText(node?.org_id || node?.organization_id);
  const nodeWorkspace = asText(node?.workspace_id);
  if (orgId && nodeOrg && nodeOrg !== orgId) return false;
  if (workspaceId && nodeWorkspace && nodeWorkspace !== workspaceId) return false;
  return true;
}

function nodeIsUnknown(node) {
  const type = asText(node?.type);
  return type.startsWith("missing_") ||
    type.startsWith("aggregated_") ||
    type === "unlinked_outcome" ||
    ["missing", "unlinked", "aggregated", "partial", "unbound"].includes(asText(node?.status));
}

function priorityFor(node, certainty, blocker = false) {
  if (node?.type === "report_finding") return "P0";
  if (certainty === "stale_binding" &&
      ["analyst_review", "report_version", "growth_action", "measured_outcome"].includes(node?.type)) return "P0";
  if (blocker && ["quality_gate", "missing_finding_evidence"].includes(node?.type)) return "P0";
  if (["source_context", "import_batch", "observation_group", "metric_series",
    "analyst_review", "report_version", "growth_action", "measured_outcome", "quality_gate"].includes(node?.type)) return "P1";
  return "P2";
}

function makeUnknown(id, label, reason, nextStep, changeKeys = []) {
  return {
    id,
    node_id: null,
    anchor: null,
    node_type: "unknown_dependency",
    label,
    status: "unknown",
    certainty: "unknown",
    priority: "P1",
    reason,
    next_step: nextStep,
    close_condition: "A source-backed exact relationship is available, or the limitation is explicitly accepted by the analyst.",
    path: [],
    source_change_keys: unique(changeKeys)
  };
}

function parseDimensionDelta(change) {
  const detail = asText(change?.detail);
  const addedMatch = detail.match(/(?:^|\s·\s)Added:\s*([^·]*?)(?=\s·\sRemoved:|$)/);
  const removedMatch = detail.match(/(?:^|\s·\s)Removed:\s*([^·]*?)(?=\s·\sAdded:|$)/);
  const split = value => asText(value).split(",").map(item => item.trim()).filter(Boolean);
  const added = addedMatch ? split(addedMatch[1]) : [];
  const removed = removedMatch ? split(removedMatch[1]) : [];
  const hasExplicitDelta = Boolean(addedMatch || removedMatch);
  const fallback = !hasExplicitDelta && Array.isArray(change?.graph_values)
    ? unique(change.graph_values) : [];
  return {
    added: unique(added.length ? added : fallback),
    removed: unique(removed)
  };
}

function exactPeriod(change) {
  const parts = asText(change?.after).split(" → ");
  if (parts.length !== 2) return null;
  const start = asText(parts[0]);
  const end = asText(parts[1]);
  return start && end && start !== "Not recorded" && end !== "Not recorded" ? { start, end } : null;
}

function stageTypes(stages) {
  return new Set(stages.flatMap(stage => STAGE_NODE_TYPES[stage] || []));
}

function sortItems(items) {
  const certaintyOrder = { exact: 0, stale_binding: 1, indirect: 2, unknown: 3 };
  return items.sort((a, b) =>
    a.priority.localeCompare(b.priority) ||
    (certaintyOrder[a.certainty] ?? 9) - (certaintyOrder[b.certainty] ?? 9) ||
    a.label.localeCompare(b.label) ||
    a.id.localeCompare(b.id)
  );
}

/**
 * Builds a deterministic, bounded and read-only impact projection from the
 * report-scoped Evidence Graph and an optional version-to-version Evidence Diff.
 * It never reconstructs historical observations or infers missing dependencies.
 */
export function buildEvidenceImpactAnalysis({
  graph,
  diff = null,
  selectedNodeId = "",
  tenantContext = {},
  maxItems = 60
} = {}) {
  if (!graph || graph.schema !== "sil/report-evidence-graph/v1" ||
      !Array.isArray(graph.nodes) || !Array.isArray(graph.edges)) {
    throw new TypeError("A valid report-scoped Evidence Graph is required.");
  }
  const itemLimit = Number.isInteger(maxItems) && maxItems > 0 ? Math.min(maxItems, MAX_ITEMS) : 60;
  const nodes = graph.nodes.filter(node => node && typeof node.id === "string" && belongsToTenant(node, tenantContext));
  const nodeMap = new Map(nodes.map(node => [node.id, node]));
  const edges = graph.edges.filter(edge => nodeMap.has(edge?.from) && nodeMap.has(edge?.to))
    .slice(0, MAX_VISITS);
  const outbound = new Map();
  const inbound = new Map();
  for (const edge of edges) {
    if (!outbound.has(edge.from)) outbound.set(edge.from, []);
    if (!inbound.has(edge.to)) inbound.set(edge.to, []);
    outbound.get(edge.from).push(edge);
    inbound.get(edge.to).push(edge);
  }
  const edgeOrder = (a, b) =>
    a.from.localeCompare(b.from) || a.to.localeCompare(b.to) ||
    asText(a.type).localeCompare(asText(b.type));
  for (const linked of outbound.values()) linked.sort(edgeOrder);
  for (const linked of inbound.values()) linked.sort(edgeOrder);

  const items = new Map();
  const unknownItems = [];
  const seedQueue = [];
  const addUnknown = item => unknownItems.push(item);
  const addSeed = (node, certainty, reason, changeKey = "", blocker = false, directions = ["out"]) => {
    if (!node || !nodeMap.has(node.id)) return;
    for (const direction of directions) {
      if (direction !== "in" && direction !== "out") continue;
      seedQueue.push({
        nodeId: node.id,
        certainty,
        reason,
        changeKeys: changeKey ? [changeKey] : [],
        blocker,
        direction,
        path: [node.id],
        pathDirections: [],
        edgeTypes: []
      });
    }
  };

  if (asText(selectedNodeId)) {
    const selected = nodeMap.get(asText(selectedNodeId));
    if (selected) {
      addSeed(selected, "exact", "The analyst selected this exact Evidence Graph node. Supporting evidence and downstream decisions are traced through recorded edges only.", "", false, ["in", "out"]);
    } else {
      addUnknown(makeUnknown(
        "unknown:selected-node",
        "Selected graph item is unavailable",
        "The selected node is not present in the current bounded, tenant-scoped graph. No substitute node was chosen.",
        "Reload the current report graph and select an available node."
      ));
    }
  }

  if (!asText(selectedNodeId) && diff && diff.available === false) {
    addUnknown(makeUnknown(
      "unknown:historical-diff",
      "Historical impact cannot be reconstructed",
      asText(diff.reason) || "The version diff is unavailable for this report history.",
      "Use the recorded hashes and current graph for review; do not infer missing historical observations."
    ));
  } else if (!asText(selectedNodeId) && diff?.available === true && Array.isArray(diff.changes)) {
    for (const change of diff.changes) {
      const key = asText(change?.key);
      if (!key) continue;
      const dimension = DIMENSION_FIELDS[key];
      const isBlocker = change.severity === "blocker";

      if (dimension) {
        const delta = parseDimensionDelta(change);
        const matching = nodes.filter(node => node.type === "metric_series" &&
          delta.added.includes(asText(node[dimension])));
        for (const node of matching) {
          addSeed(node, "indirect",
            "The Evidence Diff changed " + asText(change.label || key) +
            "; this series matches the changed dimension exactly.",
            key, isBlocker);
        }
        if (!matching.length) {
          addUnknown(makeUnknown(
            "unknown:dimension:" + key,
            asText(change.label || key) + " has no exact current series match",
            "No visible metric-series node matches the changed dimension values. The engine will not select a nearest or similarly named series.",
            "Inspect the source-backed series and import lineage for this dimension.",
            [key]
          ));
        }
        if (delta.removed.length) {
          addUnknown(makeUnknown(
            "unknown:removed-dimension:" + key,
            "Removed " + asText(change.label || key) + " value is not reconstructable",
            "The previous value (" + delta.removed.join(", ") + ") is absent from the current graph. Historical observation rows are not reconstructed.",
            "Use the prior report receipt or retained source export to review the removed value.",
            [key]
          ));
        }
        continue;
      }

      if (key === "reporting_window") {
        const period = exactPeriod(change);
        const matching = period ? nodes.filter(node => node.type === "metric_series" &&
          asText(node.period_start) === period.start && asText(node.period_end) === period.end) : [];
        for (const node of matching) {
          addSeed(node, "indirect",
            "The reporting window changed; this series has the exact current start and end dates.",
            key, isBlocker);
        }
        if (!matching.length) {
          addUnknown(makeUnknown(
            "unknown:period:" + key,
            "Changed reporting window has no exact series match",
            "No current metric-series node matches the complete reporting-period start and end dates.",
            "Inspect the report window and source observations; do not substitute a partial or overlapping period.",
            [key]
          ));
        }
        continue;
      }

      const stages = evidenceGraphStagesForDiff(key);
      const types = stageTypes(stages);
      const matching = nodes.filter(node => types.has(node.type));
      for (const node of matching) {
        addSeed(node, "indirect",
          "The Evidence Diff changed " + asText(change.label || key) +
          "; this node belongs to the mapped " + stages.join(" / ") + " stage(s).",
          key, isBlocker);
      }
      if (!matching.length) {
        addUnknown(makeUnknown(
          "unknown:change:" + key,
          asText(change.label || key) + " has no visible graph dependency",
          "The changed field maps to " + (stages.length ? stages.join(", ") : "no known graph stage") +
          ", but the current bounded graph contains no exact node for that stage.",
          "Inspect the report's evidence snapshot and lineage limitations before treating this change as unaffected.",
          [key]
        ));
      }
    }
  }

  // Global current-state review signals belong to the overview mode. A selected-node
  // investigation stays focused on that node and only follows its recorded neighbors.
  if (!asText(selectedNodeId)) {
    for (const node of nodes) {
      if (node.status === "stale") {
        addSeed(node, "stale_binding",
          "The Evidence Graph marks this object stale against the current dataset snapshot.");
      } else if (nodeIsUnknown(node)) {
        addSeed(node, "unknown",
          "The Evidence Graph records missing, unlinked, aggregated or incomplete lineage for this object.");
      }
    }
  }

  const queue = seedQueue;
  const visited = new Set();
  let visits = 0;
  while (queue.length && visits < MAX_VISITS) {
    const current = queue.shift();
    const node = nodeMap.get(current.nodeId);
    if (!node) continue;
    const visitKey = [current.nodeId, current.direction, current.certainty].join("|");
    if (visited.has(visitKey)) continue;
    visited.add(visitKey);
    visits += 1;
    const nodeCertainty = nodeIsUnknown(node) ? "unknown" :
      node.status === "stale" ? "stale_binding" : current.certainty;
    const status = nodeCertainty === "unknown" ? "unknown" :
      nodeCertainty === "stale_binding" ? "stale" :
        current.certainty === "exact" ? "selected" : "affected";
    const reason = current.reason || "This object is reachable through recorded evidence lineage.";
    const item = {
      id: node.id,
      node_id: node.id,
      anchor: asText(node.anchor) || null,
      node_type: asText(node.type) || "unknown",
      label: asText(node.label) || "Evidence item",
      status,
      certainty: nodeCertainty,
      priority: priorityFor(node, nodeCertainty, current.blocker),
      reason,
      next_step: nodeCertainty === "stale_binding"
        ? "Re-review this object against the current evidence snapshot."
        : nodeCertainty === "unknown"
          ? "Inspect the missing or incomplete lineage; do not assume this dependency is unaffected."
          : node.type === "report_finding"
            ? "Inspect the supporting series and reconsider the finding before using it in a client report."
            : "Inspect the linked evidence and confirm whether this downstream object needs re-review.",
      close_condition: nodeCertainty === "stale_binding"
        ? "A new authorized analyst review is recorded against the current exact snapshot."
        : nodeCertainty === "unknown"
          ? "The missing relationship is resolved with exact source-backed lineage, or the limitation is explicitly documented."
          : "The analyst records that the current evidence still supports this object, or updates it through the normal workflow.",
      path: current.path.map(id => asText(nodeMap.get(id)?.label) || id),
      path_directions: current.pathDirections.slice(0, 8),
      path_display: current.path.map((id, index) => {
        const label = asText(nodeMap.get(id)?.label) || id;
        if (index === 0) return label;
        return (current.pathDirections[index - 1] === "in" ? " ← " : " → ") + label;
      }).join(""),
      trace_direction: current.certainty === "exact" ? "selected" : current.direction === "in" ? "upstream" : "downstream",
      source_change_keys: unique(current.changeKeys),
      edge_path: current.edgeTypes.slice(0, 8),
      has_uncertain_path: nodeCertainty === "unknown"
    };
    const existing = items.get(node.id);
    if (!existing || CERTAINTY_RANK[item.certainty] < CERTAINTY_RANK[existing.certainty] ||
        (CERTAINTY_RANK[item.certainty] === CERTAINTY_RANK[existing.certainty] &&
         item.path.length < existing.path.length)) {
      items.set(node.id, item);
    } else if (existing) {
      existing.source_change_keys = unique([...existing.source_change_keys, ...item.source_change_keys]);
      existing.has_uncertain_path = existing.has_uncertain_path || item.has_uncertain_path;
    }

    const adjacent = current.direction === "in"
      ? inbound.get(node.id) || []
      : outbound.get(node.id) || [];
    for (const edge of adjacent) {
      const nextNodeId = current.direction === "in" ? edge.from : edge.to;
      const edgeStatus = asText(edge.status);
      const nextCertainty = nodeCertainty === "unknown" || ["missing", "partial"].includes(edgeStatus)
        ? "unknown"
        : nodeCertainty === "stale_binding" || edgeStatus === "stale"
          ? "stale_binding" : "indirect";
      queue.push({
        nodeId: nextNodeId,
        certainty: nextCertainty,
        reason: current.reason || "Reached through recorded edge: " + asText(edge.type),
        changeKeys: current.changeKeys,
        blocker: current.blocker,
        direction: current.direction,
        path: [...current.path, nextNodeId].slice(-8),
        pathDirections: [...current.pathDirections, current.direction].slice(-8),
        edgeTypes: [...current.edgeTypes, asText(edge.type)].slice(-8)
      });
    }
  }

  if (graph.status === "partial" || graph.status === "lineage_gaps" ||
      Number(graph.summary?.omitted_nodes || 0) > 0 ||
      Number(graph.summary?.omitted_edges || 0) > 0 ||
      graph.alerts?.length) {
    const reasons = unique([
      ...(Array.isArray(graph.alerts) ? graph.alerts : []),
      ...(Array.isArray(graph.summary?.partial_reasons) ? graph.summary.partial_reasons : [])
    ]);
    addUnknown(makeUnknown(
      "unknown:graph-completeness",
      "Some evidence dependencies may be missing",
      "The current graph reports incomplete lineage" +
        (reasons.length ? " (" + reasons.join(", ") + ")" : "") +
        ". Missing or truncated portions are not treated as unaffected.",
      "Resolve the graph's import/source gaps or rerun the bounded assessment after records settle."
    ));
  }

  const sorted = sortItems([...items.values(), ...unknownItems]);
  const visible = sorted.slice(0, itemLimit);
  const priorityCounts = { P0: 0, P1: 0, P2: 0 };
  for (const item of sorted) priorityCounts[item.priority] += 1;
  const summary = {
    total_items: sorted.length,
    visible_items: visible.length,
    affected_items: sorted.filter(item => item.status === "affected").length,
    stale_items: sorted.filter(item => item.status === "stale").length,
    unknown_items: sorted.filter(item => item.status === "unknown").length,
    exact_relationships: sorted.filter(item => item.certainty === "exact").length,
    indirect_relationships: sorted.filter(item => item.certainty === "indirect").length,
    stale_bindings: sorted.filter(item => item.certainty === "stale_binding").length,
    priority_counts: priorityCounts,
    omitted_items: Math.max(0, sorted.length - visible.length),
    traversal_truncated: visits >= MAX_VISITS
  };
  const hasAction = summary.affected_items > 0 || summary.stale_items > 0;
  const hasUnknown = summary.unknown_items > 0 || summary.traversal_truncated || summary.omitted_items > 0;
  const status = hasAction ? "action_required" :
    hasUnknown ? "unknown" :
      asText(selectedNodeId) ? "selected" :
        diff?.available === true ? (diff.changed ? "unknown" : "clear") : "not_assessed";

  return {
    schema: "sil/evidence-impact/v1",
    report_id: asText(graph.report_id),
    mode: asText(selectedNodeId) ? "selected_node" : "report_overview",
    selected_node_id: asText(selectedNodeId) || null,
    status,
    items: visible,
    related_node_ids: sorted.map(item => item.node_id).filter(Boolean),
    summary
  };
}


function evidenceSeriesKey(row) {
  return JSON.stringify([
    asText(row?.platform),
    asText(row?.entity_type),
    asText(row?.entity_key || row?.entity_name),
    asText(row?.entity_name || row?.entity_key),
    asText(row?.metric_key),
    asText(row?.metric_unit),
    asText(row?.data_scope),
    asText(row?.collection_method),
    asText(row?.period_start),
    asText(row?.period_end)
  ]);
}

function shortEvidenceRef(value) {
  const candidate = asText(value);
  return candidate ? candidate.slice(0, 8) : null;
}

/**
 * Produces an authenticated, finding-scoped evidence detail from exact graph
 * lineage and the already-loaded report rows. Raw source references, license
 * references, and connector details are deliberately excluded.
 */
export function buildFindingEvidenceDetail({
  graph,
  rows = [],
  selectedNodeId = "",
  truncated = false,
  tenantContext = {},
  maxRows = 120
} = {}) {
  if (!graph || graph.schema !== "sil/report-evidence-graph/v1" ||
      !Array.isArray(graph.nodes) || !Array.isArray(graph.edges)) {
    throw new TypeError("A valid report-scoped Evidence Graph is required.");
  }
  if (!Array.isArray(rows)) throw new TypeError("Finding evidence rows must be an array.");
  const nodes = graph.nodes.filter(node =>
    node && typeof node.id === "string" && belongsToTenant(node, tenantContext));
  const nodeMap = new Map(nodes.map(node => [node.id, node]));
  const finding = nodeMap.get(asText(selectedNodeId));
  if (!finding || finding.type !== "report_finding") {
    throw new TypeError("Select an available report finding to inspect its supporting observations.");
  }
  const inbound = new Map();
  const edges = graph.edges.filter(edge =>
    nodeMap.has(edge?.from) && nodeMap.has(edge?.to)).slice(0, MAX_VISITS);
  for (const edge of edges) {
    if (!inbound.has(edge.to)) inbound.set(edge.to, []);
    inbound.get(edge.to).push(edge);
  }
  for (const list of inbound.values()) {
    list.sort((a, b) =>
      a.from.localeCompare(b.from) || asText(a.type).localeCompare(asText(b.type)));
  }

  const visited = new Set();
  const queue = [finding.id];
  const supportingSeries = new Map();
  const observationGroups = new Map();
  const lineageNodes = new Map();
  const limitations = new Set();
  let visits = 0;
  const uncertainStatuses = new Set(["missing", "unlinked", "partial", "aggregated", "unbound"]);
  while (queue.length && visits < MAX_VISITS) {
    const nodeId = queue.shift();
    if (visited.has(nodeId)) continue;
    visited.add(nodeId);
    visits++;
    const node = nodeMap.get(nodeId);
    if (!node) continue;
    if (node.id !== finding.id) lineageNodes.set(node.id, node);
    if (node.type === "metric_series" && node.series_key) supportingSeries.set(node.id, node);
    if (node.type === "observation_group") observationGroups.set(node.id, node);
    if (node.type === "aggregated_metric_series" || node.type === "aggregated_observation_groups" ||
        node.type === "missing_finding_evidence" || node.type === "missing_import" ||
        node.type === "missing_source" || node.type === "missing_review_binding") {
      limitations.add(asText(node.detail || node.label || "A supporting evidence link is incomplete."));
    }
    if (uncertainStatuses.has(asText(node.status))) {
      limitations.add("Lineage node "" + asText(node.label || node.id) +
        "" has status "" + asText(node.status) + "".");
    } else if (node.status === "stale") {
      limitations.add("Lineage node "" + asText(node.label || node.id) + "" is stale.");
    }
    for (const edge of inbound.get(nodeId) || []) {
      if (edge.status && !["linked", "current"].includes(asText(edge.status))) {
        limitations.add("Supporting edge "" + asText(edge.type) +
          "" is marked "" + asText(edge.status) + "".");
      }
      queue.push(edge.from);
    }
  }
  if (queue.length) limitations.add("The bounded lineage traversal reached its visit limit.");
  if (graph.status === "partial" || graph.status === "lineage_gaps" ||
      Number(graph.summary?.omitted_nodes || 0) > 0 ||
      Number(graph.summary?.omitted_edges || 0) > 0 ||
      graph.alerts?.length) {
    limitations.add("The report Evidence Graph reports partial or omitted lineage; displayed observations may not represent every dependency.");
  }

  const datasetNode = nodes.find(node => node.type === "dataset");
  const datasetId = asText(datasetNode?.object_id);
  const seriesKeys = new Set([...supportingSeries.values()].map(node => asText(node.series_key)));
  const matchingRows = rows.filter(row => {
    if (!row || typeof row !== "object") return false;
    const tenantOrg = asText(tenantContext.orgId || tenantContext.org_id);
    const tenantWorkspace = asText(tenantContext.workspaceId || tenantContext.workspace_id);
    if (tenantOrg && row.org_id && asText(row.org_id) !== tenantOrg) return false;
    if (tenantWorkspace && row.workspace_id && asText(row.workspace_id) !== tenantWorkspace) return false;
    if (datasetId && row.dataset_id && asText(row.dataset_id) !== datasetId) return false;
    return seriesKeys.has(evidenceSeriesKey(row));
  }).sort((a, b) =>
    asText(a.period_start).localeCompare(asText(b.period_start)) ||
    asText(a.observed_at || a.collected_at).localeCompare(asText(b.observed_at || b.collected_at)) ||
    asText(a.record_id).localeCompare(asText(b.record_id)));

  const expectedObservations = [...supportingSeries.values()]
    .reduce((sum, node) => sum + Math.max(0, Number(node.record_count || 0)), 0);
  const graphGroupObservations = [...observationGroups.values()]
    .reduce((sum, node) => sum + Math.max(0, Number(node.record_count || 0)), 0);
  if (!supportingSeries.size) {
    limitations.add("No exact metric-series node is linked to this finding in the current graph.");
  }
  if (supportingSeries.size && graphGroupObservations < expectedObservations) {
    limitations.add("Some supporting observation groups are omitted from the graph; exact series matches are shown from the loaded dataset only.");
  }
  if (matchingRows.length < expectedObservations) {
    limitations.add("The loaded observation rows do not cover the full record count attached to the supporting series.");
  }
  if (truncated) limitations.add("The report dataset retrieval was truncated. This panel shows only the rows loaded for the current report review.");
  const rowLimit = Number.isInteger(maxRows) && maxRows > 0 ? Math.min(maxRows, 500) : 120;
  const observations = matchingRows.slice(0, rowLimit).map(row => ({
    record_ref: shortEvidenceRef(row.record_id),
    entity: asText(row.entity_name || row.entity_key) || "Entity not recorded",
    platform: asText(row.platform) || "Platform not recorded",
    metric: asText(row.metric_key) || "Metric not recorded",
    value: row.metric_value ?? null,
    unit: asText(row.metric_unit),
    period_start: asText(row.period_start),
    period_end: asText(row.period_end),
    observed_at: asText(row.observed_at || row.collected_at),
    sample_size: row.sample_size ?? null,
    data_scope: asText(row.data_scope),
    collection_method: asText(row.collection_method),
    quality_score: row.quality_score ?? null,
    quality_flags: Array.isArray(row.quality_flags) ? row.quality_flags.map(asText).filter(Boolean).slice(0, 8) : [],
    rights_status: asText(row.rights_status),
    permitted_uses: asText(row.permitted_uses),
    source_reference_present: Boolean(asText(row.source_reference)),
    import_ref: shortEvidenceRef(row.import_id),
    source_ref: shortEvidenceRef(row.source_connection_id)
  }));
  const orderedLimitations = [...limitations].sort((a, b) => a.localeCompare(b));
  return {
    schema: "sil/finding-evidence-detail/v1",
    report_id: asText(graph.report_id),
    finding: {
      node_id: finding.id,
      label: asText(finding.label) || "Report finding",
      detail: asText(finding.detail),
      status: asText(finding.status)
    },
    status: !supportingSeries.size ? "unknown" :
      orderedLimitations.length ? "partial" : "exact",
    supporting_series: [...supportingSeries.values()].map(node => ({
      node_id: node.id,
      label: asText(node.label),
      detail: asText(node.detail),
      status: asText(node.status),
      record_count: Number(node.record_count || 0)
    })).sort((a, b) => a.label.localeCompare(b.label) || a.node_id.localeCompare(b.node_id)),
    observation_group_count: observationGroups.size,
    lineage_nodes: [...lineageNodes.values()].map(node => ({
      node_id: node.id,
      type: asText(node.type),
      label: asText(node.label),
      status: asText(node.status)
    })).sort((a, b) => a.type.localeCompare(b.type) || a.label.localeCompare(b.label)),
    observations,
    limitations: orderedLimitations,
    summary: {
      supporting_series_count: supportingSeries.size,
      observation_group_count: observationGroups.size,
      expected_observation_count: expectedObservations,
      matched_observation_count: matchingRows.length,
      displayed_observation_count: observations.length,
      omitted_observation_count: Math.max(0, matchingRows.length - observations.length),
      retrieval_truncated: truncated === true,
      lineage_truncated: queue.length > 0
    }
  };
}
