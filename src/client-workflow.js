const normalizeName = value => String(value ?? "").trim().toLocaleLowerCase("en");

export function parseCompetitorNames(value, limit = 8) {
  if (!Number.isInteger(limit) || limit < 1 || limit > 20) {
    throw new TypeError("competitor limit must be an integer between 1 and 20");
  }
  const seen = new Set();
  const result = [];
  for (const raw of String(value ?? "").split(/[\n,;]+/)) {
    const name = raw.trim().replace(/\s+/g, " ");
    const key = normalizeName(name);
    if (!name || seen.has(key)) continue;
    if (name.length > 100) throw new TypeError("Each competitor name must be 100 characters or fewer");
    if (result.length >= limit) throw new TypeError("A maximum of " + limit + " competitors is supported");
    seen.add(key);
    result.push(name);
  }
  return result;
}

function validMetric(value) {
  if (typeof value !== "number" && typeof value !== "string") return null;
  if (typeof value === "string" && !value.trim()) return null;
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 ? number : null;
}

function comparisonKey(row) {
  return [
    row.platform, row.metric_key, row.metric_unit, row.data_scope,
    row.collection_method, row.period_start, row.period_end
  ].map(value => String(value ?? "").trim()).join("\u001f");
}

/**
 * Compares entities only for exactly matching measurement dimensions and periods.
 * Means are descriptive unweighted means of supplied records, never market estimates.
 */
export function buildCompetitorComparisons({ rows = [], primaryEntityName = "", competitors = [] } = {}) {
  if (!Array.isArray(rows)) throw new TypeError("rows must be an array");
  const primaryName = String(primaryEntityName ?? "").trim();
  const primaryKey = normalizeName(primaryName);
  const competitorInput = Array.isArray(competitors) ? competitors.join("\n") : String(competitors ?? "");
  const competitorNames = parseCompetitorNames(competitorInput);
  if (!primaryKey || !competitorNames.length) return [];

  const requested = new Map(competitorNames.map(name => [normalizeName(name), name]));
  const groups = new Map();
  for (const row of rows) {
    if (row?.data_scope === "synthetic_demo_only" ||
        String(row?.source_reference || "").startsWith("SYNTHETIC-DEMO-NOT-REAL")) continue;
    const entity = normalizeName(row?.entity_name || row?.entity_key);
    if (entity !== primaryKey && !requested.has(entity)) continue;
    const value = validMetric(row?.metric_value);
    const key = comparisonKey(row);
    if (value === null || !key || key.includes("\u001fundefined\u001f")) continue;
    if (!row?.platform || !row?.metric_key || !row?.metric_unit || !row?.data_scope ||
        !row?.collection_method || !row?.period_start || !row?.period_end) continue;
    if (!groups.has(key)) groups.set(key, new Map());
    const bucket = groups.get(key);
    if (!bucket.has(entity)) bucket.set(entity, []);
    bucket.get(entity).push(value);
  }

  const output = [];
  for (const [key, entityBuckets] of groups) {
    const primaryValues = entityBuckets.get(primaryKey);
    if (!primaryValues?.length) continue;
    const [platform, metricKey, unit, scope, method, periodStart, periodEnd] = key.split("\u001f");
    const primaryMean = primaryValues.reduce((sum, value) => sum + value, 0) / primaryValues.length;
    for (const [competitorKey, competitorName] of requested) {
      const competitorValues = entityBuckets.get(competitorKey);
      if (!competitorValues?.length) continue;
      const competitorMean = competitorValues.reduce((sum, value) => sum + value, 0) / competitorValues.length;
      const difference = primaryMean - competitorMean;
      output.push({
        primaryEntity: primaryName,
        competitor: competitorName,
        platform, metricKey, unit, dataScope: scope, collectionMethod: method,
        periodStart, periodEnd,
        primaryMean: Number(primaryMean.toFixed(4)),
        competitorMean: Number(competitorMean.toFixed(4)),
        absoluteDifference: Number(difference.toFixed(4)),
        percentDifference: competitorMean > 0 ? Number((difference / competitorMean * 100).toFixed(2)) : null,
        primaryRecordCount: primaryValues.length,
        competitorRecordCount: competitorValues.length,
        interpretation: "Descriptive comparison of supplied records within an identical metric, platform, unit, scope, method and period. Not a market-share or performance conclusion."
      });
    }
  }
  return output.sort((a, b) =>
    b.periodEnd.localeCompare(a.periodEnd) ||
    a.metricKey.localeCompare(b.metricKey) ||
    a.competitor.localeCompare(b.competitor)
  );
}

export function latestWorkflowReview(events = []) {
  return events
    .filter(event => event?.action === "report.analyst.reviewed" &&
      ["approved", "changes_requested"].includes(event?.metadata?.decision))
    .sort((a, b) => String(b.occurred_at ?? "").localeCompare(String(a.occurred_at ?? "")))[0] || null;
}

export function buildReviewSnapshotManifest(rows = []) {
  if (!Array.isArray(rows)) throw new TypeError("rows must be an array");
  const fields = [
    "record_id", "record_fingerprint", "import_id", "source_connection_id",
    "platform", "entity_type", "entity_key", "entity_name", "topic_key",
    "metric_key", "metric_value", "metric_unit", "period_start", "period_end",
    "observed_at", "collected_at", "sample_size", "data_scope",
    "collection_method", "coverage_note", "quality_score", "quality_flags",
    "rights_status", "permitted_uses", "license_reference", "source_reference",
    "raw_content_retained", "expires_at", "created_at"
  ];
  return rows.map(row => {
    const manifest = {};
    for (const field of fields) {
      const value = row?.[field];
      manifest[field] = field === "permitted_uses" && Array.isArray(value)
        ? [...value].map(String).sort()
        : value ?? null;
    }
    return manifest;
  }).sort((a, b) => {
    const aKey = String(a.record_fingerprint || a.record_id || "");
    const bKey = String(b.record_fingerprint || b.record_id || "");
    return aKey.localeCompare(bKey) || JSON.stringify(a).localeCompare(JSON.stringify(b));
  });
}

export function reviewStatusForSnapshot(events = [], snapshotSha256 = "", { truncated = false, syntheticDemoRows = 0 } = {}) {
  const review = latestWorkflowReview(events);
  if (Number(syntheticDemoRows) > 0) return { status: "synthetic_data", review };
  if (!review) return { status: "pending_review", review: null };
  if (review.metadata.decision === "changes_requested") {
    return { status: "changes_requested", review };
  }
  if (truncated || review.metadata.partial === true) {
    return { status: "incomplete_snapshot", review };
  }
  const approvedHash = String(review.metadata.dataset_snapshot_sha256 || "");
  if (!snapshotSha256 || !approvedHash || approvedHash !== snapshotSha256) {
    return { status: "stale_review", review };
  }
  return { status: "approved", review };
}


/**
 * Coordinates the customer report-delivery boundary used by the Agency Desk.
 * Database, hashing, rendering and download adapters are injected so this exact
 * production sequence can be integration-tested without a live account or database.
 */
export async function runApprovedReportDelivery({
  context,
  report,
  dataset,
  client = null,
  metricDefinitions = [],
  assertWorkspaceContext,
  loadRows,
  loadReviewEvents,
  buildSnapshotHash,
  buildInsights,
  buildPassport,
  persistPassport,
  renderArtifact,
  deliverArtifact
} = {}) {
  const required = {
    assertWorkspaceContext, loadRows, loadReviewEvents, buildSnapshotHash,
    buildInsights, buildPassport, persistPassport, renderArtifact, deliverArtifact
  };
  for (const [name, fn] of Object.entries(required)) {
    if (typeof fn !== "function") throw new TypeError(name + " must be a function");
  }
  if (!context?.orgId || !context?.workspaceId || !context?.userId) {
    throw new Error("A signed-in workspace is required.");
  }
  if (!report?.report_id || !dataset?.dataset_id) {
    throw new Error("A saved report and its source dataset are required.");
  }

  const checkpoint = () => assertWorkspaceContext(context);
  checkpoint();

  const result = await loadRows(dataset.dataset_id);
  if (!result || !Array.isArray(result.rows)) {
    throw new TypeError("The source dataset query did not return normalized rows.");
  }
  checkpoint();

  const reviewEvents = await loadReviewEvents(report.report_id, context);
  checkpoint();

  const snapshotHash = await buildSnapshotHash(report, dataset, result.rows);
  checkpoint();

  const insights = buildInsights({
    rows: result.rows,
    metricDefinitions,
    truncated: result.truncated === true
  });
  const reviewState = reviewStatusForSnapshot(reviewEvents, snapshotHash, {
    truncated: result.truncated === true,
    syntheticDemoRows: insights.syntheticDemoRows
  });
  if (reviewState.status !== "approved") {
    const messages = {
      pending_review: "Client delivery is locked until an analyst approves this report in Client workflow.",
      changes_requested: "The latest analyst review requested changes. Reopen Client workflow and complete a new review.",
      stale_review: "The dataset or report brief changed after approval. Reopen Client workflow and approve the current evidence snapshot.",
      incomplete_snapshot: "The current evidence set is incomplete or exceeds the retrieval limit. A complete snapshot is required before client delivery.",
      synthetic_data: "This dataset contains synthetic demonstration rows. Remove all synthetic rows and re-review the complete customer evidence before client delivery."
    };
    throw new Error(messages[reviewState.status] || "A current analyst approval is required before generating this report.");
  }

  const passport = await buildPassport(report, dataset, client, result.rows, result.truncated === true);
  checkpoint();
  passport.analyst_review = {
    review_event_id: reviewState.review.audit_event_id || null,
    decision: reviewState.review.metadata.decision,
    reviewer_label: reviewState.review.metadata.reviewer_label || "Workspace analyst",
    reviewed_at: reviewState.review.occurred_at || null,
    dataset_snapshot_sha256: snapshotHash,
    snapshot_record_count: result.rows.length,
    approval_scope: "exact_report_configuration_and_normalized_dataset_snapshot",
    approval_is_current: true
  };

  try {
    await persistPassport(report, passport, result.rows, result.truncated === true, context);
  } catch (error) {
    throw new Error(
      "Report generation was stopped because its Evidence Passport could not be saved to the private workspace history. No report was downloaded. Check workspace access and try again.",
      { cause: error }
    );
  }
  checkpoint();

  const artifact = await renderArtifact({
    report, dataset, client, rows: result.rows,
    truncated: result.truncated === true, passport
  });
  checkpoint();

  await deliverArtifact(artifact, { report, dataset, rows: result.rows, passport, context });
  checkpoint();

  return {
    reportId: report.report_id,
    datasetId: dataset.dataset_id,
    recordCount: result.rows.length,
    truncated: result.truncated === true,
    snapshotHash,
    reviewEventId: reviewState.review.audit_event_id || null,
    passport
  };
}

function validTimestamp(value) {
  const timestamp = Date.parse(value ?? "");
  return Number.isFinite(timestamp) ? timestamp : null;
}

/**
 * Returns whether a saved report has a current, approved, generated Evidence Passport.
 * The generation event must reference the latest approval and no later data/report edit
 * may have invalidated the reviewed snapshot.
 */
export function reportDeliveryStatus(report, events = [], imports = [], datasets = []) {
  if (!report?.report_id) return "missing_report";

  const related = events.filter(event => event?.target_type === "saved_report" &&
    String(event?.target_id ?? "") === String(report.report_id));
  const review = latestWorkflowReview(related);
  if (!review) return "pending_review";
  if (review.metadata.decision !== "approved") return "changes_requested";

  const generated = related
    .filter(event => event?.action === "report.passport.generated")
    .sort((a, b) => String(b.occurred_at ?? "").localeCompare(String(a.occurred_at ?? "")))[0];
  if (!generated) return "awaiting_generation";
  if (String(generated.metadata?.review_event_id ?? "") !== String(review.audit_event_id ?? "")) {
    return "review_changed";
  }

  const approvedSnapshotSha256 = String(review.metadata?.dataset_snapshot_sha256 ?? "");
  const generatedSnapshotSha256 = String(generated.metadata?.review_snapshot_sha256 ?? "");
  if (!/^[a-f0-9]{64}$/i.test(approvedSnapshotSha256) ||
      !/^[a-f0-9]{64}$/i.test(generatedSnapshotSha256) ||
      generatedSnapshotSha256 !== approvedSnapshotSha256) {
    return "snapshot_mismatch";
  }
  if (generated.metadata?.partial === true || Number(generated.metadata?.record_count ?? 0) < 1) {
    return "incomplete";
  }

  const generatedAt = validTimestamp(generated.occurred_at);
  const reviewedAt = validTimestamp(review.occurred_at);
  if (generatedAt === null || reviewedAt === null || generatedAt <= reviewedAt) {
    return "invalid_generation_record";
  }

  const datasetId = String(report.report_config?.dataset_id ?? "");
  const dataset = datasets.find(item => String(item?.dataset_id ?? "") === datasetId);
  if (!dataset) return "source_dataset_missing";

  const changeTimestamps = [
    report.updated_at,
    dataset.updated_at,
    ...imports
      .filter(item => String(item?.dataset_id ?? "") === datasetId)
      .map(item => item.created_at)
  ].map(validTimestamp).filter(value => value !== null);

  if (changeTimestamps.some(timestamp => timestamp > generatedAt)) {
    return "evidence_changed";
  }
  return "generated_current";
}

/** Five-step onboarding only reaches 100% after a current reviewed report is generated. */
export function buildAgencyOnboardingProgress({
  clients = [], datasets = [], imports = [], reports = [], reportEvents = []
} = {}) {
  const clientReports = reports.filter(report =>
    report?.report_config?.schema !== "sil/monitoring-rule/v1"
  );
  const hasCurrentGeneratedReport = clientReports.some(report =>
    reportDeliveryStatus(report, reportEvents, imports, datasets) === "generated_current"
  );

  const steps = [
    {
      key: "client",
      title: "Add your first client",
      copy: "Create the client record that will own the reporting work.",
      done: clients.length > 0,
      action: "go-clients"
    },
    {
      key: "dataset",
      title: "Create a dataset",
      copy: "Give the authorized aggregate export a clear scope and reporting period.",
      done: datasets.length > 0,
      action: "go-data"
    },
    {
      key: "import",
      title: "Import and validate a CSV",
      copy: "Review accepted, duplicate and rejected rows before reporting.",
      done: imports.some(item => item?.import_status === "completed"),
      action: "go-data"
    },
    {
      key: "brief",
      title: "Save a report brief",
      copy: "Choose a dataset and define the client question you want to answer.",
      done: clientReports.length > 0,
      action: "go-reports"
    },
    {
      key: "delivery",
      title: "Approve and generate the report",
      copy: "Review the current evidence snapshot, record approval and generate its Evidence Passport.",
      done: hasCurrentGeneratedReport,
      action: "go-reports"
    }
  ];

  const completedCount = steps.filter(step => step.done).length;
  return {
    steps,
    completedCount,
    total: steps.length,
    percent: Math.round(completedCount / steps.length * 100),
    hasCurrentGeneratedReport
  };
}

export function validateOutcomeRecord(input = {}) {
  const outcome = String(input.outcome ?? "").trim();
  const metric = String(input.metric ?? "").trim();
  const measuredOn = String(input.measuredOn ?? "").trim();
  const notes = String(input.notes ?? "").trim();
  const baseline = validMetric(input.baseline);
  const current = validMetric(input.current);
  if (!["achieved", "partially_achieved", "not_achieved", "inconclusive"].includes(outcome)) {
    throw new TypeError("Select a valid outcome status");
  }
  if (!metric || metric.length > 120) throw new TypeError("Enter an outcome metric (up to 120 characters)");
  if (baseline === null || current === null) throw new TypeError("Baseline and current values must be non-negative numbers");
  const measuredDate = /^\d{4}-\d{2}-\d{2}$/.test(measuredOn)
    ? new Date(measuredOn + "T00:00:00.000Z")
    : null;
  if (!measuredDate || Number.isNaN(measuredDate.getTime()) ||
      measuredDate.toISOString().slice(0, 10) !== measuredOn) {
    throw new TypeError("Enter a valid measurement date");
  }
  if (notes.length > 2000) throw new TypeError("Outcome notes must be 2,000 characters or fewer");
  return { outcome, metric, baseline, current, measuredOn, notes };
}


/**
 * Builds a conservative evidence-coverage network from normalized aggregate rows.
 * A link means records were observed for an entity/metric/platform combination.
 * It does not imply a social relationship, influence, intent or causality.
 */
export function buildEvidenceNetwork({
  rows = [],
  maxEntities = 8,
  maxMetricGroups = 10,
  maxPlatforms = 6
} = {}) {
  if (!Array.isArray(rows)) throw new TypeError("rows must be an array");
  for (const [name, value] of Object.entries({ maxEntities, maxMetricGroups, maxPlatforms })) {
    if (!Number.isInteger(value) || value < 1 || value > 50) {
      throw new TypeError(name + " must be an integer between 1 and 50");
    }
  }

  const triples = new Map();
  let syntheticRowsExcluded = 0;
  let incompleteRowsExcluded = 0;
  let invalidMetricRowsExcluded = 0;
  let eligibleRows = 0;

  for (const row of rows) {
    if (!row || typeof row !== "object" || Array.isArray(row)) {
      incompleteRowsExcluded += 1;
      continue;
    }
    if (row.data_scope === "synthetic_demo_only" ||
        String(row.source_reference || "").startsWith("SYNTHETIC-DEMO-NOT-REAL")) {
      syntheticRowsExcluded += 1;
      continue;
    }

    const entityLabel = String(row.entity_name || row.entity_key || "").trim();
    const entityType = String(row.entity_type || "other").trim() || "other";
    const entityIdentity = normalizeName(row.entity_key || entityLabel);
    const platformLabel = String(row.platform || "").trim();
    const metricKey = String(row.metric_key || "").trim();
    const unit = String(row.metric_unit || "Unspecified unit").trim() || "Unspecified unit";
    const scope = String(row.data_scope || "Unspecified scope").trim() || "Unspecified scope";
    const method = String(row.collection_method || "Unspecified method").trim() || "Unspecified method";
    const metricValue = validMetric(row.metric_value);

    if (!entityLabel || !entityIdentity || !platformLabel || !metricKey) {
      incompleteRowsExcluded += 1;
      continue;
    }
    if (metricValue === null) {
      invalidMetricRowsExcluded += 1;
      continue;
    }

    const entityId = JSON.stringify([entityType.toLocaleLowerCase("en"), entityIdentity]);
    const metricId = JSON.stringify([metricKey, unit, scope, method, platformLabel.toLocaleLowerCase("en"), String(row.period_start || "Unspecified start"), String(row.period_end || "Unspecified end")]);
    const platformId = platformLabel.toLocaleLowerCase("en");
    const tripleId = JSON.stringify([entityId, metricId, platformId]);

    if (!triples.has(tripleId)) {
      triples.set(tripleId, {
        entityId, metricId, platformId,
        entityLabel, entityType, metricKey, unit, scope, method,
        platformLabel, count: 0
      });
    }
    triples.get(tripleId).count += 1;
    eligibleRows += 1;
  }

  const entityCounts = new Map();
  const metricCounts = new Map();
  const platformCounts = new Map();
  for (const item of triples.values()) {
    entityCounts.set(item.entityId, (entityCounts.get(item.entityId) || 0) + item.count);
    metricCounts.set(item.metricId, (metricCounts.get(item.metricId) || 0) + item.count);
    platformCounts.set(item.platformId, (platformCounts.get(item.platformId) || 0) + item.count);
  }

  const sorted = (counts, labels) => Array.from(counts, ([id, count]) => ({
    id, count, label: labels.get(id) || id
  })).sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));

  const entityLabels = new Map();
  const metricLabels = new Map();
  const platformLabels = new Map();
  for (const item of triples.values()) {
    if (!entityLabels.has(item.entityId)) entityLabels.set(item.entityId, item.entityLabel);
    if (!metricLabels.has(item.metricId)) metricLabels.set(item.metricId, item.metricKey + " · " + item.unit + " · " + item.platformLabel);
    if (!platformLabels.has(item.platformId)) platformLabels.set(item.platformId, item.platformLabel);
  }

  const entities = sorted(entityCounts, entityLabels).slice(0, maxEntities);
  const metricGroups = sorted(metricCounts, metricLabels).slice(0, maxMetricGroups);
  const platforms = sorted(platformCounts, platformLabels).slice(0, maxPlatforms);
  const entitySet = new Set(entities.map(item => item.id));
  const metricSet = new Set(metricGroups.map(item => item.id));
  const platformSet = new Set(platforms.map(item => item.id));

  const entityMetric = new Map();
  const metricPlatform = new Map();
  let representedRecords = 0;
  for (const item of triples.values()) {
    if (!entitySet.has(item.entityId) || !metricSet.has(item.metricId) || !platformSet.has(item.platformId)) continue;
    representedRecords += item.count;
    const entityMetricId = JSON.stringify([item.entityId, item.metricId]);
    const metricPlatformId = JSON.stringify([item.metricId, item.platformId]);
    entityMetric.set(entityMetricId, (entityMetric.get(entityMetricId) || 0) + item.count);
    metricPlatform.set(metricPlatformId, (metricPlatform.get(metricPlatformId) || 0) + item.count);
  }

  const decodePairs = (map, kind) => Array.from(map, ([key, count]) => {
    const pair = JSON.parse(key);
    return { source: pair[0], target: pair[1], count, kind };
  });

  return {
    eligibleRows,
    representedRecords,
    syntheticRowsExcluded,
    incompleteRowsExcluded,
    invalidMetricRowsExcluded,
    omittedRecords: Math.max(0, eligibleRows - representedRecords),
    entities,
    metricGroups,
    platforms,
    links: [
      ...decodePairs(entityMetric, "entity-metric"),
      ...decodePairs(metricPlatform, "metric-platform")
    ]
  };
}
