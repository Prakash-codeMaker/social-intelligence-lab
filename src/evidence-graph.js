const MAX_ROWS = 10000;
const LIMITS = Object.freeze({
  sources: 40,
  imports: 75,
  observationGroups: 150,
  series: 100,
  findings: 20,
  reviews: 20,
  versions: 20,
  growthPlans: 20,
  outcomes: 20,
  nodes: 600,
  edges: 1200
});

const text = value => value === null || value === undefined ? "" : String(value).trim();
const normalize = value => text(value).toLocaleLowerCase("en");
const shortId = value => {
  const valueText = text(value);
  return valueText ? valueText.slice(0, 8) : "unlinked";
};
const validArray = value => Array.isArray(value) ? value : [];
const eventTime = event => text(event?.occurred_at);

function belongsToTenant(item, tenantContext = {}) {
  if (!item || typeof item !== "object") return false;
  const orgId = text(tenantContext.orgId || tenantContext.org_id);
  const workspaceId = text(tenantContext.workspaceId || tenantContext.workspace_id);
  const itemOrg = text(item.org_id || item.organization_id);
  const itemWorkspace = text(item.workspace_id);
  if (orgId && itemOrg && itemOrg !== orgId) return false;
  if (workspaceId && itemWorkspace && itemWorkspace !== workspaceId) return false;
  return true;
}

function eventBelongsToReport(event, reportId, tenantContext) {
  if (!belongsToTenant(event, tenantContext)) return false;
  const targetId = text(event?.target_id);
  return !targetId || targetId === text(reportId);
}

function stableSeriesKey(row) {
  return JSON.stringify([
    text(row?.platform),
    text(row?.entity_type),
    text(row?.entity_key || row?.entity_name),
    text(row?.entity_name || row?.entity_key),
    text(row?.metric_key),
    text(row?.metric_unit),
    text(row?.data_scope),
    text(row?.collection_method),
    text(row?.period_start),
    text(row?.period_end)
  ]);
}

function seriesDescription(row) {
  return [
    text(row?.entity_name || row?.entity_key) || "Entity not recorded",
    text(row?.platform) || "Platform not recorded",
    text(row?.metric_key) || "Metric not recorded",
    text(row?.metric_unit) || "Unit not recorded",
    text(row?.data_scope) || "Scope not recorded",
    text(row?.collection_method) || "Method not recorded",
    text(row?.period_start) + " → " + text(row?.period_end)
  ].filter(Boolean).join(" · ");
}

function orderedByCount(map) {
  return [...map.entries()].sort((left, right) =>
    right[1].record_count - left[1].record_count ||
    left[0].localeCompare(right[0])
  );
}

function limitedEvents(events, action, reportId, tenantContext, limit) {
  return validArray(events)
    .filter(event => event?.action === action &&
      eventBelongsToReport(event, reportId, tenantContext))
    .sort((a, b) => eventTime(b).localeCompare(eventTime(a)))
    .slice(0, limit);
}

/**
 * Builds a bounded, report-scoped lineage graph from data already fetched by the
 * authenticated Agency Desk. This is an explanatory projection, not a new source
 * of authority: tenant isolation remains enforced by Neon RLS and the caller's
 * organization/workspace-scoped reads.
 *
 * The graph intentionally excludes observation values, raw source references,
 * source URLs, CSV contents, reviewer notes, emails and connector credentials.
 */
export function buildReportEvidenceGraph({
  report = {},
  dataset = {},
  rows = [],
  truncated = false,
  importDiagnostics = {},
  importBatches = [],
  sourceConnections = [],
  reviewEvents = [],
  versionEvents = [],
  growthPlanEvents = [],
  outcomeEvents = [],
  movements = [],
  warnings = [],
  snapshotSha256 = "",
  tenantContext = {}
} = {}) {
  if (!Array.isArray(rows)) throw new TypeError("Evidence graph rows must be an array.");
  if (!Array.isArray(importBatches) || !Array.isArray(sourceConnections)) {
    throw new TypeError("Evidence graph import batches and source connections must be arrays.");
  }
  if (!importDiagnostics || typeof importDiagnostics !== "object" || Array.isArray(importDiagnostics)) {
    throw new TypeError("Evidence graph import diagnostics must be an object.");
  }
  if (!text(report?.report_id) || !text(dataset?.dataset_id)) {
    throw new TypeError("A saved report and its dataset are required to build an evidence graph.");
  }

  const reportId = text(report.report_id);
  const datasetId = text(dataset.dataset_id);
  const sourceRows = rows.filter(row => belongsToTenant(row, tenantContext) &&
    (!text(row?.dataset_id) || text(row.dataset_id) === datasetId));
  const includedRows = sourceRows.slice(0, MAX_ROWS);
  const rowLimitReached = sourceRows.length > MAX_ROWS;
  const partial = truncated === true || rowLimitReached ||
    importDiagnostics.registry_truncated === true ||
    Number(importDiagnostics.pending_import_batches || 0) > 0 ||
    Number(importDiagnostics.unknown_import_batches || 0) > 0 ||
    Number(importDiagnostics.orphan_records_excluded || 0) > 0;

  const scopedImports = importBatches.filter(batch =>
    belongsToTenant(batch, tenantContext) &&
    (!text(batch?.dataset_id) || text(batch.dataset_id) === datasetId)
  );
  const scopedSources = sourceConnections.filter(source => belongsToTenant(source, tenantContext));
  const scopedReviews = validArray(reviewEvents).filter(event =>
    eventBelongsToReport(event, reportId, tenantContext) &&
    event?.action === "report.analyst.reviewed"
  ).sort((a, b) => eventTime(b).localeCompare(eventTime(a)));
  const scopedVersions = validArray(versionEvents).filter(event =>
    eventBelongsToReport(event, reportId, tenantContext) &&
    event?.action === "report.passport.generated"
  ).sort((a, b) => eventTime(b).localeCompare(eventTime(a)));
  const scopedGrowthPlans = validArray(growthPlanEvents).filter(event =>
    eventBelongsToReport(event, reportId, tenantContext) &&
    event?.action === "report.growth.plan_saved" &&
    event?.metadata?.plan?.schema === "sil/growth-plan/v1"
  ).sort((a, b) => eventTime(b).localeCompare(eventTime(a)));
  const scopedOutcomes = validArray(outcomeEvents).filter(event =>
    eventBelongsToReport(event, reportId, tenantContext) &&
    event?.action === "report.outcome.recorded"
  ).sort((a, b) => eventTime(b).localeCompare(eventTime(a)));

  const nodes = [];
  const edges = [];
  const nodeById = new Map();
  const edgeKeys = new Set();
  let omittedEdges = 0;

  const addNode = node => {
    if (nodeById.has(node.id)) return nodeById.get(node.id);
    if (nodes.length >= LIMITS.nodes) return null;
    const item = {
      anchor: "sil-eg-node-" + (nodes.length + 1),
      record_count: 0,
      status: "recorded",
      ...node
    };
    nodes.push(item);
    nodeById.set(item.id, item);
    return item;
  };

  const addEdge = (from, to, type, status = "linked", detail = "") => {
    if (!from || !to || !nodeById.has(from) || !nodeById.has(to)) {
      omittedEdges++;
      return;
    }
    const key = JSON.stringify([from, to, type]);
    if (edgeKeys.has(key)) return;
    if (edges.length >= LIMITS.edges) {
      omittedEdges++;
      return;
    }
    edgeKeys.add(key);
    edges.push({ from, to, type, status, detail });
  };

  const reportNode = addNode({
    id: "report:" + reportId,
    type: "report",
    object_id: reportId,
    label: text(report.report_name) || "Saved report",
    detail: "Report-scoped evidence graph · dataset " + (text(dataset.name) || shortId(datasetId)),
    status: partial ? "partial" : "recorded",
    record_count: includedRows.length
  });
  const datasetNode = addNode({
    id: "dataset:" + datasetId,
    type: "dataset",
    object_id: datasetId,
    label: text(dataset.name) || "Customer dataset",
    detail: text(dataset.description) || "Workspace dataset selected by this report.",
    status: "recorded",
    record_count: includedRows.length
  });
  addEdge(reportNode?.id, datasetNode?.id, "uses_dataset");

  const sourceCounts = new Map();
  const importCounts = new Map();
  const seriesGroups = new Map();
  const observationGroups = new Map();
  let rowsWithoutSourceId = 0;
  let rowsWithSourceReferenceOnly = 0;
  let rowsWithoutImportId = 0;

  for (const row of includedRows) {
    const sourceId = text(row?.source_connection_id);
    const importId = text(row?.import_id);
    const seriesKey = stableSeriesKey(row);

    if (sourceId) sourceCounts.set(sourceId, (sourceCounts.get(sourceId) || 0) + 1);
    else {
      rowsWithoutSourceId++;
      if (text(row?.source_reference)) rowsWithSourceReferenceOnly++;
    }
    if (importId) importCounts.set(importId, (importCounts.get(importId) || 0) + 1);
    else rowsWithoutImportId++;

    if (!seriesGroups.has(seriesKey)) {
      seriesGroups.set(seriesKey, {
        key: seriesKey,
        sample: row,
        record_count: 0
      });
    }
    seriesGroups.get(seriesKey).record_count++;

    const groupKey = JSON.stringify([importId, sourceId, seriesKey]);
    if (!observationGroups.has(groupKey)) {
      observationGroups.set(groupKey, {
        key: groupKey,
        import_id: importId,
        source_connection_id: sourceId,
        series_key: seriesKey,
        record_count: 0,
        source_reference_count: 0
      });
    }
    const group = observationGroups.get(groupKey);
    group.record_count++;
    if (text(row?.source_reference)) group.source_reference_count++;
  }

  const sourceRecords = new Map(scopedSources
    .filter(source => text(source?.source_connection_id))
    .map(source => [text(source.source_connection_id), source]));
  const importRecords = new Map(scopedImports
    .filter(batch => text(batch?.import_id))
    .map(batch => [text(batch.import_id), batch]));

  const selectedSourceIds = [...sourceCounts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  const selectedImportIds = [...importCounts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  const omittedSourceCount = Math.max(0, selectedSourceIds.length - LIMITS.sources);
  const omittedImportCount = Math.max(0, selectedImportIds.length - LIMITS.imports);
  const sourceNodeIds = new Map();
  const importNodeIds = new Map();

  for (const [sourceId, count] of selectedSourceIds.slice(0, LIMITS.sources)) {
    const source = sourceRecords.get(sourceId);
    const node = addNode(source ? {
      id: "source:" + sourceId,
      type: "source_context",
      object_id: sourceId,
      label: [text(source.platform) || "Source", text(source.connector_key || source.source_mode)].filter(Boolean).join(" · "),
      detail: "Connection record loaded · connection status: " +
        (text(source.connection_status) || "not recorded") + " · permission status: " +
        (text(source.permission_status) || "not recorded") +
        ". These are workspace-supplied status fields, not independent verification.",
      status: "recorded",
      record_count: count
    } : {
      id: "source:unresolved:" + sourceId,
      type: "missing_source",
      object_id: sourceId,
      label: "Source connection " + shortId(sourceId) + " not found",
      detail: "Included observations reference this connection ID, but no matching connection record was available in the loaded workspace state.",
      status: "missing",
      reason_code: "SOURCE_CONNECTION_RECORD_MISSING",
      record_count: count
    });
    if (node) sourceNodeIds.set(sourceId, node.id);
  }

  if (omittedSourceCount > 0) {
    const node = addNode({
      id: "source:aggregated",
      type: "aggregated_source_context",
      label: "Additional source connections",
      detail: "Additional referenced connection IDs were grouped because the graph's source-node limit was reached.",
      status: "aggregated",
      record_count: selectedSourceIds.slice(LIMITS.sources).reduce((sum, item) => sum + item[1], 0),
      omitted_count: omittedSourceCount
    });
    if (node) addEdge(reportNode?.id, node.id, "source_context_aggregated", "partial");
  }

  for (const [importId, count] of selectedImportIds.slice(0, LIMITS.imports)) {
    const batch = importRecords.get(importId);
    const node = addNode(batch ? {
      id: "import:" + importId,
      type: "import_batch",
      object_id: importId,
      label: "Import batch " + shortId(importId),
      detail: "Batch status: " + (text(batch.import_status) || "not recorded") +
        ". Included observations linked to this batch: " + count + ".",
      status: text(batch.import_status) === "completed" ? "recorded" : "review",
      record_count: count
    } : {
      id: "import:unresolved:" + importId,
      type: "missing_import",
      object_id: importId,
      label: "Import batch " + shortId(importId) + " not found",
      detail: "Included observations reference this import ID, but it was not present in the loaded dataset import registry.",
      status: "missing",
      reason_code: "IMPORT_BATCH_RECORD_MISSING",
      record_count: count
    });
    if (node) importNodeIds.set(importId, node.id);
  }

  if (omittedImportCount > 0) {
    const node = addNode({
      id: "import:aggregated",
      type: "aggregated_import_batches",
      label: "Additional import batches",
      detail: "Additional referenced import IDs were grouped because the graph's import-node limit was reached.",
      status: "aggregated",
      record_count: selectedImportIds.slice(LIMITS.imports).reduce((sum, item) => sum + item[1], 0),
      omitted_count: omittedImportCount
    });
    if (node) addEdge(reportNode?.id, node.id, "import_batches_aggregated", "partial");
  }

  const selectedSeries = orderedByCount(seriesGroups);
  const omittedSeriesCount = Math.max(0, selectedSeries.length - LIMITS.series);
  const seriesNodeIds = new Map();
  for (const [key, group] of selectedSeries.slice(0, LIMITS.series)) {
    const row = group.sample;
    const node = addNode({
      id: "series:" + (seriesNodeIds.size + 1),
      type: "metric_series",
      object_id: null,
      series_key: key,
      entity_name: text(row.entity_name || row.entity_key) || null,
      entity_key: text(row.entity_key) || null,
      platform: text(row.platform) || null,
      metric_key: text(row.metric_key) || null,
      metric_unit: text(row.metric_unit) || null,
      data_scope: text(row.data_scope) || null,
      collection_method: text(row.collection_method) || null,
      period_start: text(row.period_start) || null,
      period_end: text(row.period_end) || null,
      label: (text(row.metric_key) || "Unspecified metric") + " · " + (text(row.platform) || "Unspecified platform"),
      detail: seriesDescription(row),
      status: partial ? "partial" : "recorded",
      record_count: group.record_count
    });
    if (node) seriesNodeIds.set(key, node.id);
  }
  let aggregatedSeriesId = null;
  if (omittedSeriesCount > 0) {
    const node = addNode({
      id: "series:aggregated",
      type: "aggregated_metric_series",
      label: "Additional metric series",
      detail: "Lower-volume series were grouped to keep the graph navigable. They remain in the underlying report dataset.",
      status: "aggregated",
      record_count: selectedSeries.slice(LIMITS.series).reduce((sum, item) => sum + item[1].record_count, 0),
      omitted_count: omittedSeriesCount
    });
    aggregatedSeriesId = node?.id || null;
    if (node) addEdge(reportNode?.id, node.id, "metric_series_aggregated", "partial");
  }

  const selectedGroups = orderedByCount(observationGroups);
  const omittedGroupCount = Math.max(0, selectedGroups.length - LIMITS.observationGroups);
  let aggregatedGroupsId = null;
  if (omittedGroupCount > 0) {
    const node = addNode({
      id: "evidence_group:aggregated",
      type: "aggregated_observation_groups",
      label: "Additional observation groups",
      detail: "Lower-volume import/source combinations were grouped to keep the graph bounded. No row-level metric values are displayed.",
      status: "aggregated",
      record_count: selectedGroups.slice(LIMITS.observationGroups).reduce((sum, item) => sum + item[1].record_count, 0),
      omitted_count: omittedGroupCount
    });
    aggregatedGroupsId = node?.id || null;
    if (node) addEdge(reportNode?.id, node.id, "observation_groups_aggregated", "partial");
  }

  const missingSourceCount = rowsWithoutSourceId;
  const missingImportCount = rowsWithoutImportId;

  let missingSourceNodeId = null;
  if (rowsWithoutSourceId > 0) {
    const node = addNode({
      id: "source:unlinked",
      type: "missing_source",
      label: "Source connection not linked",
      detail: rowsWithSourceReferenceOnly + " of " + rowsWithoutSourceId +
        " affected observations carry a source reference, but no source-connection ID. Reference contents are intentionally not copied into the graph.",
      status: "missing",
      reason_code: "SOURCE_CONNECTION_ID_MISSING",
      record_count: rowsWithoutSourceId
    });
    missingSourceNodeId = node?.id || null;
  }

  let missingImportNodeId = null;
  if (rowsWithoutImportId > 0) {
    const node = addNode({
      id: "import:unlinked",
      type: "missing_import",
      label: "Import batch not linked",
      detail: "Some included observations do not contain an import batch ID.",
      status: "missing",
      reason_code: "IMPORT_ID_MISSING",
      record_count: rowsWithoutImportId
    });
    missingImportNodeId = node?.id || null;
  }

  let observationSequence = 0;
  for (const [groupKey, group] of selectedGroups.slice(0, LIMITS.observationGroups)) {
    const seriesId = seriesNodeIds.get(group.series_key) || aggregatedSeriesId;
    const sourceId = group.source_connection_id;
    const importId = group.import_id;
    let sourceNodeId = sourceId ? sourceNodeIds.get(sourceId) : missingSourceNodeId;
    let importNodeId = importId ? importNodeIds.get(importId) : missingImportNodeId;

    if (sourceId && !sourceNodeId) sourceNodeId = "source:aggregated";
    if (importId && !importNodeId) importNodeId = "import:aggregated";

    const node = addNode({
      id: "evidence_group:" + (++observationSequence),
      type: "observation_group",
      object_id: null,
      label: group.record_count + " normalized observation(s)",
      detail: "Aggregate group for one import/source context and one exact measurement-series definition. Individual values and raw source references are omitted.",
      status: partial ? "partial" : "recorded",
      record_count: group.record_count,
      source_reference_count: group.source_reference_count
    });
    if (!node) continue;

    if (sourceNodeId) {
      const sourceNode = nodeById.get(sourceNodeId);
      addEdge(sourceNodeId, node.id, "source_context_for",
        sourceNode?.status === "missing" ? "missing" : partial ? "partial" : "linked");
    } else {
      addEdge(reportNode?.id, node.id, "source_context_unavailable", "missing");
    }
    if (importNodeId) {
      const importNode = nodeById.get(importNodeId);
      addEdge(importNodeId, node.id, "contains_observations",
        importNode?.status === "missing" ? "missing" : partial ? "partial" : "linked");
    } else {
      addEdge(reportNode?.id, node.id, "import_lineage_unavailable", "missing");
    }
    if (seriesId) addEdge(node.id, seriesId, "aggregates_into", partial ? "partial" : "linked");
  }

  const findings = validArray(movements).slice(0, LIMITS.findings);
  const findingNodeIds = [];
  for (let index = 0; index < findings.length; index++) {
    const movement = findings[index] || {};
    const findingId = "finding:movement:" + (index + 1);
    const finding = addNode({
      id: findingId,
      type: "report_finding",
      label: text(movement.metricKey) + " movement · " + text(movement.platform),
      detail: text(movement.entityName) + " · " + text(movement.firstMonth) +
        " to " + text(movement.latestMonth) +
        ". This is descriptive movement in supplied records, not a causal or performance conclusion.",
      status: partial ? "partial" : "recorded",
      record_count: Number(movement.startCount || 0) + Number(movement.latestCount || 0)
    });
    if (!finding) continue;
    findingNodeIds.push(finding.id);
    addEdge(reportNode?.id, finding.id, "contains_finding", partial ? "partial" : "linked");

    const matches = selectedSeries.filter(([, series]) => {
      const row = series.sample;
      const sameEntity = normalize(row.entity_name || row.entity_key) ===
        normalize(movement.entityName || movement.entityKey);
      const dimensionsMatch =
        text(row.platform) === text(movement.platform) &&
        text(row.metric_key) === text(movement.metricKey) &&
        text(row.metric_unit) === text(movement.unit) &&
        text(row.data_scope) === text(movement.scope) &&
        text(row.collection_method) === text(movement.method);
      const firstMonth = text(movement.firstMonth);
      const lastMonth = text(movement.latestMonth);
      const rowStart = text(row.period_start);
      const rowEnd = text(row.period_end);
      const inWindow = Boolean(firstMonth && lastMonth && rowStart && rowEnd &&
        rowStart <= lastMonth + "-31" && rowEnd >= firstMonth + "-01");
      return sameEntity && dimensionsMatch && inWindow;
    });

    for (const [seriesKey, series] of matches.slice(0, 30)) {
      const seriesId = seriesNodeIds.get(seriesKey) || aggregatedSeriesId;
      if (seriesId) addEdge(seriesId, finding.id, "supports_finding", partial ? "partial" : "linked");
    }
    if (!matches.length) {
      const missing = addNode({
        id: "finding:evidence-unavailable:" + (index + 1),
        type: "missing_finding_evidence",
        label: "Supporting series not available in graph",
        detail: "The movement summary could not be connected to a visible exact measurement series. No substitute evidence link was inferred.",
        status: "missing",
        reason_code: "FINDING_SERIES_NOT_FOUND",
        record_count: 0
      });
      if (missing) addEdge(missing.id, finding.id, "missing_support_for", "missing");
    }
  }

  const qualityGateIds = [];
  for (const [index, warning] of validArray(warnings).slice(0, 12).entries()) {
    const node = addNode({
      id: "quality_gate:" + (index + 1),
      type: "quality_gate",
      label: text(warning?.title) || "Evidence quality check",
      detail: text(warning?.detail) || "A report-level evidence warning was recorded.",
      status: text(warning?.severity) === "hold" ? "partial" : "review",
      reason_code: text(warning?.severity) ? "REPORT_WARNING_" + text(warning.severity).toUpperCase() : "REPORT_WARNING",
      record_count: 0
    });
    if (!node) continue;
    qualityGateIds.push(node.id);
    addEdge(reportNode?.id, node.id, "has_quality_gate", node.status === "partial" ? "partial" : "linked");
  }

  const latestReview = scopedReviews[0] || null;
  const latestReviewId = text(latestReview?.audit_event_id);
  const latestReviewSnapshot = text(latestReview?.metadata?.dataset_snapshot_sha256);
  const currentSnapshot = text(snapshotSha256);
  const latestReviewDecision = text(latestReview?.metadata?.decision);
  const reviewStatus = !latestReview ? "pending" :
    latestReviewDecision !== "approved" ? "changes_requested" :
      !currentSnapshot || !latestReviewSnapshot ? "unbound" :
        latestReviewSnapshot === currentSnapshot ? "approved_current" : "stale";

  const reviewNodeIds = new Map();
  for (const [index, event] of scopedReviews.slice(0, LIMITS.reviews).entries()) {
    const eventId = text(event.audit_event_id) || "review-" + index;
    const decision = text(event?.metadata?.decision) || "review";
    const eventSnapshot = text(event?.metadata?.dataset_snapshot_sha256);
    const status = !eventSnapshot ? "unbound" :
      !currentSnapshot ? "unbound" :
        eventSnapshot === currentSnapshot ? "current" : "stale";
    const node = addNode({
      id: "review:" + eventId,
      type: "analyst_review",
      object_id: eventId,
      label: "Analyst review · " + decision.replaceAll("_", " "),
      detail: "Review event " + shortId(eventId) + " · " +
        (eventTime(event) ? "recorded " + eventTime(event) : "time not recorded") +
        " · snapshot binding: " + status + ". Reviewer notes are not copied into the graph.",
      status,
      decision,
      snapshot_sha256: eventSnapshot || null,
      record_count: Number(event?.metadata?.snapshot_record_count || event?.metadata?.record_count || 0)
    });
    if (node) reviewNodeIds.set(eventId, node.id);
  }

  const currentReviewNodeId = latestReviewId ? reviewNodeIds.get(latestReviewId) : null;
  for (const findingId of [...findingNodeIds, ...qualityGateIds]) {
    if (currentReviewNodeId) {
      addEdge(findingId, currentReviewNodeId, "reviewed_under_snapshot",
        reviewStatus === "approved_current" ? "linked" : reviewStatus === "stale" ? "stale" : "review");
    } else if (latestReview) {
      addEdge(reportNode?.id, findingId, "review_binding_unavailable", "missing");
    }
  }

  let missingReviewNodeId = null;
  const versions = scopedVersions.slice(0, LIMITS.versions);
  for (const [index, event] of versions.entries()) {
    const metadata = event?.metadata || {};
    const eventId = text(event.audit_event_id) || "version-" + index;
    const versionNumber = Number(metadata.version_number) || (versions.length - index);
    const reviewEventId = text(metadata.review_event_id);
    const reviewSnapshot = text(metadata.review_snapshot_sha256);
    const boundReviewId = reviewEventId ? reviewNodeIds.get(reviewEventId) : null;
    const status = metadata.partial === true ? "partial" :
      !reviewEventId || !reviewSnapshot ? "unbound" :
        currentSnapshot && reviewSnapshot === currentSnapshot ? "current" : "stale";
    const version = addNode({
      id: "version:" + eventId,
      type: "report_version",
      object_id: eventId,
      label: "Report version v" + versionNumber,
      detail: "Evidence Passport " + (text(metadata.passport_id) || "not recorded") +
        " · manifest " + shortId(metadata.manifest_sha256) +
        " · " + (metadata.partial === true ? "partial snapshot" : "snapshot " + status) + ".",
      status,
      version_number: versionNumber,
      manifest_sha256: text(metadata.manifest_sha256) || null,
      review_event_id: reviewEventId || null,
      record_count: Number(metadata.record_count || 0)
    });
    if (!version) continue;
    if (boundReviewId) {
      addEdge(boundReviewId, version.id, "review_receipt_for",
        status === "current" ? "linked" : status === "stale" ? "stale" : "partial");
    } else {
      if (!missingReviewNodeId) {
        const missing = addNode({
          id: "review:binding-unavailable",
          type: "missing_review_binding",
          label: "Analyst review binding unavailable",
          detail: "At least one report version does not reference a review event available in this graph.",
          status: "missing",
          reason_code: "REPORT_VERSION_REVIEW_BINDING_MISSING"
        });
        missingReviewNodeId = missing?.id || null;
      }
      if (missingReviewNodeId) addEdge(missingReviewNodeId, version.id, "review_receipt_missing", "missing");
      else addEdge(reportNode?.id, version.id, "review_receipt_missing", "missing");
    }
  }

  const growthNodeIds = new Map();
  for (const [index, event] of scopedGrowthPlans.slice(0, LIMITS.growthPlans).entries()) {
    const metadata = event?.metadata || {};
    const plan = metadata.plan || {};
    const eventId = text(event.audit_event_id) || "growth-plan-" + index;
    const planSnapshot = text(metadata.dataset_snapshot_sha256);
    const isCurrent = text(metadata.dataset_id) === datasetId &&
      Boolean(currentSnapshot) && planSnapshot === currentSnapshot;
    const node = addNode({
      id: "growth:" + eventId,
      type: "growth_action",
      object_id: eventId,
      label: "Growth action · " + (text(plan.metric) || "KPI not named"),
      detail: (text(plan.objective).replaceAll("_", " ") || "Objective not recorded") +
        " · status " + (text(plan.status) || "not recorded") +
        " · evidence snapshot " + (isCurrent ? "matches current dataset" : "does not match current dataset") +
        ". The analyst-authored action and hypothesis are not evidence of causal impact.",
      status: isCurrent ? "current" : "stale",
      snapshot_sha256: planSnapshot || null,
      record_count: Number(metadata.snapshot_record_count || 0)
    });
    if (!node) continue;
    growthNodeIds.set(eventId, node.id);
    const linkedVersions = versions.filter(versionEvent =>
      text(versionEvent?.metadata?.review_snapshot_sha256) === planSnapshot &&
      Boolean(planSnapshot)
    );
    const linkedVersion = linkedVersions[0];
    const linkedVersionId = linkedVersion
      ? "version:" + (text(linkedVersion.audit_event_id) || "version-" + versions.indexOf(linkedVersion))
      : null;
    if (linkedVersionId && nodeById.has(linkedVersionId)) {
      addEdge(linkedVersionId, node.id, "snapshot_supports_growth_action", isCurrent ? "linked" : "stale");
    } else {
      addEdge(reportNode?.id, node.id, "growth_action_snapshot_binding",
        isCurrent ? "review" : "stale",
        "No report-version receipt with the exact plan snapshot hash was available.");
    }
  }

  for (const [index, event] of scopedOutcomes.slice(0, LIMITS.outcomes).entries()) {
    const metadata = event?.metadata || {};
    const planEventId = text(metadata.growth_plan_event_id);
    const planNodeId = planEventId ? growthNodeIds.get(planEventId) : null;
    const isPlanSnapshotCurrent = Boolean(planNodeId) &&
      nodeById.get(planNodeId)?.status === "current" &&
      text(metadata.growth_plan_snapshot_sha256) === text(nodeById.get(planNodeId)?.snapshot_sha256);
    const outcomeNode = addNode({
      id: "outcome:" + (text(event.audit_event_id) || index),
      type: planNodeId ? "measured_outcome" : "unlinked_outcome",
      object_id: text(event.audit_event_id) || null,
      label: "Measured outcome · " + (text(metadata.metric) || "KPI not named"),
      detail: (text(metadata.outcome).replaceAll("_", " ") || "Outcome not recorded") +
        " · measured " + (text(metadata.measured_on) || "date not recorded") +
        " · " + (text(metadata.evidence_type) || "client-reported measurement") +
        ". Before/after movement does not establish that the report or action caused the change.",
      status: planNodeId ? (isPlanSnapshotCurrent ? "linked" : "stale") : "unlinked",
      record_count: 0
    });
    if (!outcomeNode) continue;
    if (planNodeId) {
      addEdge(planNodeId, outcomeNode.id, "measured_by_outcome",
        isPlanSnapshotCurrent ? "linked" : "stale");
    } else {
      addEdge(reportNode?.id, outcomeNode.id, "unlinked_outcome", "missing",
        "No matching growth-plan event ID was recorded for this outcome.");
    }
  }

  const missingSourcesFromRegistry = selectedSourceIds
    .slice(0, LIMITS.sources)
    .filter(([sourceId]) => !sourceRecords.has(sourceId)).length;
  const missingImportsFromRegistry = selectedImportIds
    .slice(0, LIMITS.imports)
    .filter(([importId]) => !importRecords.has(importId)).length;
  const lineageGapCount = missingSourceCount + missingImportCount +
    missingSourcesFromRegistry + missingImportsFromRegistry;
  const reviewBindingGapCount = versions.filter(event => {
    const reviewId = text(event?.metadata?.review_event_id);
    return !reviewId || !reviewNodeIds.has(reviewId);
  }).length;
  const staleNodeCount = nodes.filter(node => node.status === "stale").length;
  const missingNodeCount = nodes.filter(node => node.status === "missing" || node.status === "unlinked").length;

  const partialReasons = [];
  if (truncated === true || rowLimitReached) partialReasons.push("OBSERVATION_SNAPSHOT_TRUNCATED");
  if (importDiagnostics.registry_truncated === true) partialReasons.push("IMPORT_REGISTRY_TRUNCATED");
  if (Number(importDiagnostics.pending_import_batches || 0) > 0) partialReasons.push("PENDING_IMPORT_BATCHES");
  if (Number(importDiagnostics.unknown_import_batches || 0) > 0) partialReasons.push("UNKNOWN_IMPORT_BATCHES");
  if (Number(importDiagnostics.orphan_records_excluded || 0) > 0) partialReasons.push("ORPHAN_OBSERVATIONS_EXCLUDED");
  if (omittedSourceCount || omittedImportCount || omittedSeriesCount || omittedGroupCount) {
    partialReasons.push("GRAPH_NODE_LIMIT_REACHED");
  }
  if (omittedEdges > 0) partialReasons.push("GRAPH_EDGE_LIMIT_REACHED");
  if (rowsWithoutSourceId > 0) partialReasons.push("SOURCE_CONNECTION_ID_MISSING");
  if (rowsWithoutImportId > 0) partialReasons.push("IMPORT_ID_MISSING");
  if (missingSourcesFromRegistry > 0) partialReasons.push("SOURCE_CONNECTION_RECORD_MISSING");
  if (missingImportsFromRegistry > 0) partialReasons.push("IMPORT_BATCH_RECORD_MISSING");
  if (reviewBindingGapCount > 0) partialReasons.push("REPORT_VERSION_REVIEW_BINDING_MISSING");

  const graphStatus = partial ? "partial" :
    lineageGapCount > 0 || reviewBindingGapCount > 0 || missingNodeCount > 0 ? "lineage_gaps" :
      staleNodeCount > 0 || reviewStatus === "stale" ? "stale" : "connected";

  const nodesByType = {};
  for (const node of nodes) nodesByType[node.type] = (nodesByType[node.type] || 0) + 1;

  return {
    schema: "sil/report-evidence-graph/v1",
    report_id: reportId,
    dataset_id: datasetId,
    status: graphStatus,
    review_status: reviewStatus,
    nodes,
    edges,
    alerts: [...new Set(partialReasons)],
    summary: {
      observations_included: includedRows.length,
      observation_snapshot_partial: partial,
      import_batches_referenced: importCounts.size,
      source_connections_referenced: sourceCounts.size,
      metric_series: seriesGroups.size,
      observation_groups: observationGroups.size,
      findings: findingNodeIds.length,
      analyst_reviews: scopedReviews.length,
      report_versions: scopedVersions.length,
      growth_actions: scopedGrowthPlans.length,
      measured_outcomes: scopedOutcomes.length,
      missing_source_observations: rowsWithoutSourceId,
      source_reference_only_observations: rowsWithSourceReferenceOnly,
      missing_import_observations: rowsWithoutImportId,
      missing_source_records: missingSourcesFromRegistry,
      missing_import_records: missingImportsFromRegistry,
      missing_review_bindings: reviewBindingGapCount,
      stale_nodes: staleNodeCount,
      missing_nodes: missingNodeCount,
      omitted_nodes: omittedSourceCount + omittedImportCount + omittedSeriesCount + omittedGroupCount,
      omitted_edges: omittedEdges,
      nodes_by_type: nodesByType,
      partial_reasons: [...new Set(partialReasons)]
    }
  };
}


/**
 * Resolve an exact series or a dimension-specific mismatch to rendered graph
 * anchors. No fuzzy/nearest match is performed and an omitted graph series is
 * never represented as an exact node.
 */
export function findEvidenceGraphSeriesTargets(graph, {
  entityName = "",
  dimensions = {},
  limit = 5
} = {}) {
  if (!graph || graph.schema !== "sil/report-evidence-graph/v1" || !Array.isArray(graph.nodes)) {
    return [];
  }
  const max = Number.isInteger(limit) && limit > 0 ? Math.min(limit, 10) : 5;
  const entityKey = normalize(entityName);
  const entries = Object.entries(dimensions || {}).filter(([, value]) =>
    value !== undefined && value !== null && value !== ""
  );
  const matches = graph.nodes.filter(node => {
    if (node.type !== "metric_series") return false;
    if (entityKey && normalize(node.entity_name || node.entity_key) !== entityKey) return false;
    return entries.every(([key, expected]) => {
      let actual;
      if (key === "reporting_period") {
        actual = text(node.period_start) + " → " + text(node.period_end);
      } else {
        actual = text(node[key]);
      }
      return Array.isArray(expected)
        ? expected.map(text).includes(actual)
        : actual === text(expected);
    });
  });
  return matches.slice(0, max).map(node => ({
    anchor: node.anchor,
    node_id: node.id,
    label: node.label,
    status: node.status
  }));
}
