const normalizeName = value => String(value ?? "").trim().toLocaleLowerCase("en");

function isValidReportDate(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value + "T00:00:00.000Z");
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

export function validateReportPeriod(start, end) {
  const normalizedStart = String(start ?? "").trim();
  const normalizedEnd = String(end ?? "").trim();
  if (!isValidReportDate(normalizedStart) || !isValidReportDate(normalizedEnd)) {
    throw new TypeError("Choose a valid reporting start date and end date.");
  }
  if (normalizedStart > normalizedEnd) {
    throw new RangeError("The reporting window end date cannot precede its start date.");
  }
  return { start: normalizedStart, end: normalizedEnd };
}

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


const COMPARABILITY_DIMENSIONS = Object.freeze([
  { key: "platform", code: "PLATFORM", label: "Platform", get: row => row?.platform },
  { key: "metric", code: "METRIC", label: "Metric key", get: row => row?.metric_key },
  { key: "unit", code: "UNIT", label: "Unit", get: row => row?.metric_unit },
  { key: "data_scope", code: "DATA_SCOPE", label: "Data scope", get: row => row?.data_scope },
  { key: "collection_method", code: "COLLECTION_METHOD", label: "Collection method", get: row => row?.collection_method },
  {
    key: "reporting_period",
    code: "REPORTING_PERIOD",
    label: "Observation period",
    get: row => {
      const start = String(row?.period_start ?? "").trim();
      const end = String(row?.period_end ?? "").trim();
      return start && end ? start + " → " + end : "";
    }
  }
]);

function comparabilityValues(values) {
  return [...new Set(values.map(value => String(value ?? "").trim()).filter(Boolean))]
    .sort((a, b) => a.localeCompare(b));
}

function rowsForComparabilityEntity(rows, entityName) {
  const entityKey = normalizeName(entityName);
  if (!entityKey) return [];
  return rows.filter(row => {
    if (!row || row.data_scope === "synthetic_demo_only" ||
        String(row.source_reference || "").startsWith("SYNTHETIC-DEMO-NOT-REAL")) return false;
    if (normalizeName(row.entity_name || row.entity_key) !== entityKey) return false;
    return validMetric(row.metric_value) !== null;
  });
}

function denominatorDimension(rows, metricDefinitions, registryLoaded) {
  if (!registryLoaded) {
    return {
      key: "denominator",
      code: "DENOMINATOR",
      label: "Metric denominator",
      primaryValues: [],
      comparatorValues: [],
      primaryMissingCount: 0,
      comparatorMissingCount: 0,
      status: "not_assessed",
      basis: "The metric dictionary was not supplied to this assessment; no denominator is inferred."
    };
  }

  const definitions = Array.isArray(metricDefinitions) ? metricDefinitions : [];
  const valuesFor = entityRows => {
    const keys = comparabilityValues(entityRows.map(row => row?.metric_key));
    const values = [];
    const missingKeys = [];
    for (const key of keys) {
      const matching = definitions.filter(item => String(item?.metric_key ?? "").trim() === key);
      const denominators = comparabilityValues(matching.map(item => item?.denominator));
      if (!denominators.length) missingKeys.push(key);
      values.push(...denominators);
    }
    return { values: comparabilityValues(values), missingKeys };
  };

  const primary = valuesFor(rows.primary);
  const comparator = valuesFor(rows.comparator);
  const status = !primary.values.length || !comparator.values.length ||
      primary.missingKeys.length > 0 || comparator.missingKeys.length > 0
    ? "missing"
    : JSON.stringify(primary.values) === JSON.stringify(comparator.values)
      ? "match" : "mismatch";

  return {
    key: "denominator",
    code: "DENOMINATOR",
    label: "Metric denominator",
    primaryValues: primary.values,
    comparatorValues: comparator.values,
    primaryMissingCount: primary.missingKeys.length,
    comparatorMissingCount: comparator.missingKeys.length,
    status,
    basis: "Exact denominator text from the workspace metric dictionary; no denominator is inferred from values or units.",
    primaryMissingMetricKeys: primary.missingKeys,
    comparatorMissingMetricKeys: comparator.missingKeys
  };
}

function assessComparabilityDimension(spec, primaryRows, comparatorRows) {
  const valuesFor = (sourceRows, getter) => {
    const values = [];
    let missingCount = 0;
    for (const row of sourceRows) {
      const value = String(getter(row) ?? "").trim();
      if (!value) missingCount++;
      else values.push(value);
    }
    return { values: comparabilityValues(values), missingCount };
  };
  const primary = valuesFor(primaryRows, spec.get);
  const comparator = valuesFor(comparatorRows, spec.get);
  const status = !primary.values.length || !comparator.values.length ||
      primary.missingCount > 0 || comparator.missingCount > 0
    ? "missing"
    : JSON.stringify(primary.values) === JSON.stringify(comparator.values)
      ? "match" : "mismatch";
  return {
    key: spec.key,
    code: spec.code,
    label: spec.label,
    primaryValues: primary.values,
    comparatorValues: comparator.values,
    primaryMissingCount: primary.missingCount,
    comparatorMissingCount: comparator.missingCount,
    status,
    basis: "Exact normalized observation fields; values are not coerced or cross-walked."
  };
}

/**
 * Explains the existing exact-match comparison engine without changing its
 * eligibility rules. buildCompetitorComparisons remains the sole authority for
 * matched series; this matrix surfaces field-level reasons around its results.
 */
export function buildComparabilityMatrix({
  rows = [],
  primaryEntityName = "",
  competitors = [],
  metricDefinitions,
  requestedPeriod = null
} = {}) {
  if (!Array.isArray(rows)) throw new TypeError("rows must be an array.");
  if (!Array.isArray(metricDefinitions) && metricDefinitions !== undefined) {
    throw new TypeError("metricDefinitions must be an array when supplied.");
  }

  const primaryName = String(primaryEntityName ?? "").trim();
  const competitorNames = parseCompetitorNames(
    Array.isArray(competitors) ? competitors.join("\n") : String(competitors ?? "")
  );
  const requestedWindow = {
    start: String(requestedPeriod?.start ?? "").trim() || null,
    end: String(requestedPeriod?.end ?? "").trim() || null
  };

  if (!primaryName || !competitorNames.length) {
    return {
      schema: "sil/comparability-matrix/v1",
      primary_entity: primaryName || null,
      requested_period: requestedWindow,
      pairs: [],
      message: !primaryName
        ? "Choose a primary entity that matches an entity in the dataset."
        : "Add at least one comparator to assess pairwise comparability."
    };
  }

  const exactMatches = buildCompetitorComparisons({
    rows, primaryEntityName: primaryName, competitors: competitorNames
  });
  const primaryRows = rowsForComparabilityEntity(rows, primaryName);
  const pairs = competitorNames.map(competitor => {
    const comparatorRows = rowsForComparabilityEntity(rows, competitor);
    const rowGroups = { primary: primaryRows, comparator: comparatorRows };
    const dimensions = COMPARABILITY_DIMENSIONS.map(spec =>
      assessComparabilityDimension(spec, primaryRows, comparatorRows)
    );
    dimensions.push(denominatorDimension(rowGroups, metricDefinitions, Array.isArray(metricDefinitions)));

    const matchedSeries = exactMatches
      .filter(item => normalizeName(item.competitor) === normalizeName(competitor))
      .map(item => ({
        platform: item.platform,
        metric_key: item.metricKey,
        unit: item.unit,
        data_scope: item.dataScope,
        collection_method: item.collectionMethod,
        period_start: item.periodStart,
        period_end: item.periodEnd,
        primary_record_count: item.primaryRecordCount,
        comparator_record_count: item.competitorRecordCount
      }));

    const reasonCodes = dimensions
      .filter(item => item.status !== "match")
      .map(item => "COMPARABILITY_" + item.code + "_" + item.status.toUpperCase());
    if (!matchedSeries.length) reasonCodes.push("NO_EXACT_MATCHING_SERIES");

    const matchedPrimary = matchedSeries.reduce((sum, item) => sum + item.primary_record_count, 0);
    const matchedComparator = matchedSeries.reduce((sum, item) => sum + item.comparator_record_count, 0);
    const unmatchedPrimary = Math.max(0, primaryRows.length - matchedPrimary);
    const unmatchedComparator = Math.max(0, comparatorRows.length - matchedComparator);
    const hasUnmatchedRows = unmatchedPrimary > 0 || unmatchedComparator > 0;
    if (matchedSeries.length && hasUnmatchedRows) {
      reasonCodes.push("COMPARABILITY_PARTIAL_SERIES_COVERAGE");
    }
    const status = !matchedSeries.length
      ? "blocked"
      : dimensions.every(item => item.status === "match") && !hasUnmatchedRows ? "match" : "partial";

    let nextStep;
    if (!primaryRows.length || !comparatorRows.length) {
      nextStep = "Add at least one valid, non-synthetic numeric observation for both entities. Do not create a substitute estimate.";
    } else if (dimensions.some(item => item.status === "missing")) {
      nextStep = "Complete the missing measurement fields or metric-dictionary denominator from the original source context. Do not infer or impute them.";
    } else if (dimensions.some(item => item.status === "mismatch")) {
      nextStep = "Keep incompatible series separate. Select a segment with identical dimensions or correct the source metadata; do not normalize unlike metrics to force a match.";
    } else if (!matchedSeries.length) {
      nextStep = "Inspect the combined measurement-dimension tuples and valid numeric values. Each eligible pair must match on every existing comparison key.";
    } else {
      nextStep = "Review only the listed exact-match series and their source limitations. Other rows remain outside the comparison.";
    }

    return {
      competitor,
      status,
      primary_record_count: primaryRows.length,
      comparator_record_count: comparatorRows.length,
      matched_series_count: matchedSeries.length,
      unmatched_primary_record_count: unmatchedPrimary,
      unmatched_comparator_record_count: unmatchedComparator,
      dimensions,
      reason_codes: [...new Set(reasonCodes)],
      matched_series: matchedSeries,
      next_step: nextStep
    };
  });

  return {
    schema: "sil/comparability-matrix/v1",
    primary_entity: primaryName,
    requested_period: requestedWindow,
    pairs
  };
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

const ANALYST_READINESS_SCHEMA = "sil/analyst-readiness/v1";

export function buildAnalystReadinessChecklist({ rows = [], truncated = false, insights = {} } = {}) {
  if (!Array.isArray(rows)) throw new TypeError("rows must be an array");
  const blockers = [];
  const addBlocker = (key, title, detail, nextStep, count = 1) =>
    blockers.push({ key, title, detail, nextStep, count });

  const syntheticRows = rows.filter(row =>
    row?.data_scope === "synthetic_demo_only" ||
    String(row?.source_reference || "").startsWith("SYNTHETIC-DEMO-NOT-REAL")
  ).length;
  const rawContentRows = rows.filter(row => row?.raw_content_retained === true).length;

  if (rows.length === 0) {
    addBlocker(
      "evidence_missing",
      "No observations are available",
      "The selected dataset returned no normalized observations for this report.",
      "Import and validate an authorized aggregate dataset, then reopen the review."
    );
  }
  if (truncated) {
    addBlocker(
      "snapshot_incomplete",
      "The evidence snapshot is incomplete",
      "The review query reached its retrieval limit; not every matching observation is represented.",
      "Reduce the reporting slice or split it into complete, clearly scoped datasets before reviewing."
    );
  }
  if (syntheticRows > 0) {
    addBlocker(
      "synthetic_data",
      "Synthetic demonstration observations are included",
      syntheticRows + " fabricated row(s) are present in this dataset.",
      "Remove every synthetic demonstration row, then rerun the review and approve the new snapshot.",
      syntheticRows
    );
  }
  if (rawContentRows > 0) {
    addBlocker(
      "raw_content_retained",
      "Rows marked as retaining raw content are included",
      rawContentRows + " observation(s) carry a raw-content-retained flag.",
      "Exclude or remediate those records and verify the permitted retention and sharing scope before client delivery.",
      rawContentRows
    );
  }

  const requiredAcknowledgements = [{
    key: "client_sharing_authority",
    title: "Verify client-facing sharing permission",
    priority: "permission",
    detail: "Customer-uploaded rows are limited to workspace_analysis in SIL. That label does not authorize external client-report sharing; source authenticity and upstream license terms are not independently verified.",
    nextStep: "Check the customer's written instruction or agreement and the applicable source terms for this exact client-facing use. Record where that authority was checked in reviewer notes."
  }];

  const actions = Array.isArray(insights?.actions) ? insights.actions : [];
  actions.forEach((action, index) => {
    if (!action || action.priority === "blocker" ||
        /raw content|synthetic demo|observation review limit/i.test(String(action.title || ""))) return;
    const slug = String(action.title || "evidence_follow_up")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "_")
      .replace(/^_+|_+$/g, "")
      .slice(0, 48) || "evidence_follow_up";
    requiredAcknowledgements.push({
      key: "evidence_" + slug + "_" + (index + 1),
      title: String(action.title || "Evidence follow-up"),
      priority: String(action.priority || "review"),
      detail: String(action.evidence || "An evidence follow-up was identified."),
      nextStep: String(action.nextStep || "Review the affected evidence and document its limitation or resolution.")
    });
  });

  return {
    schema: ANALYST_READINESS_SCHEMA,
    blockerCount: blockers.length,
    reviewCount: requiredAcknowledgements.length,
    canApprove: blockers.length === 0,
    blockers,
    requiredAcknowledgements
  };
}

export function validateAnalystReadinessAcknowledgements(checklist, acknowledgedKeys = [], snapshotSha256 = "") {
  if (!checklist || checklist.schema !== ANALYST_READINESS_SCHEMA ||
      !Array.isArray(checklist.blockers) || !Array.isArray(checklist.requiredAcknowledgements)) {
    throw new TypeError("A current analyst readiness checklist is required.");
  }
  if (checklist.blockers.length) {
    throw new Error("Approval is blocked: " + checklist.blockers.map(item => item.title + " — " + item.nextStep).join(" "));
  }
  if (!Array.isArray(acknowledgedKeys)) throw new TypeError("Analyst checklist acknowledgements must be an array.");
  if (typeof snapshotSha256 !== "string" || !snapshotSha256.trim()) {
    throw new TypeError("The reviewed evidence snapshot hash is required.");
  }
  const acknowledged = new Set(acknowledgedKeys.map(value => String(value)));
  const missing = checklist.requiredAcknowledgements.filter(item => !acknowledged.has(item.key));
  if (missing.length) {
    throw new Error("Review every required checklist item before approval: " +
      missing.map(item => item.title).join("; "));
  }
  const requiredItemKeys = checklist.requiredAcknowledgements.map(item => item.key);
  return {
    schema: ANALYST_READINESS_SCHEMA,
    snapshot_sha256: snapshotSha256,
    blocker_keys: [],
    required_item_keys: requiredItemKeys,
    acknowledged_item_keys: requiredItemKeys
  };
}

function hasCurrentReadinessChecklist(review, snapshotSha256, readiness = null) {
  const saved = review?.metadata?.readiness_checklist;
  if (!saved || saved.schema !== ANALYST_READINESS_SCHEMA ||
      saved.snapshot_sha256 !== snapshotSha256 ||
      !Array.isArray(saved.blocker_keys) || saved.blocker_keys.length > 0 ||
      !Array.isArray(saved.required_item_keys) ||
      !Array.isArray(saved.acknowledged_item_keys) ||
      !saved.required_item_keys.includes("client_sharing_authority")) return false;
  const savedRequired = new Set(saved.required_item_keys);
  if (savedRequired.size !== saved.required_item_keys.length) return false;
  const expected = readiness
    ? readiness.requiredAcknowledgements.map(item => item.key)
    : saved.required_item_keys;
  if (readiness?.blockers?.length) return false;
  if (expected.length !== savedRequired.size || expected.some(key => !savedRequired.has(key))) return false;
  const acknowledged = new Set(saved.acknowledged_item_keys);
  return acknowledged.size === saved.acknowledged_item_keys.length &&
    expected.every(key => acknowledged.has(key));
}

export function reviewStatusForSnapshot(events = [], snapshotSha256 = "", {
  truncated = false, syntheticDemoRows = 0, readiness = null
} = {}) {
  const review = latestWorkflowReview(events);
  if (Number(syntheticDemoRows) > 0) return { status: "synthetic_data", review };
  if (truncated || review?.metadata?.partial === true) {
    return { status: "incomplete_snapshot", review };
  }
  if (readiness?.blockers?.length) return { status: "evidence_blocked", review };
  if (!review) return { status: "pending_review", review: null };
  if (review.metadata.decision === "changes_requested") {
    return { status: "changes_requested", review };
  }
  const approvedHash = String(review.metadata.dataset_snapshot_sha256 || "");
  if (!snapshotSha256 || !approvedHash || approvedHash !== snapshotSha256) {
    return { status: "stale_review", review };
  }
  if (!hasCurrentReadinessChecklist(review, snapshotSha256, readiness)) {
    return { status: "review_checklist_incomplete", review };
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

  const expiredRowsExcluded = Number.isSafeInteger(result.expiredRowsExcluded) && result.expiredRowsExcluded > 0
    ? result.expiredRowsExcluded : 0;
  const importDiagnostics = result.importDiagnostics && typeof result.importDiagnostics === "object"
    ? result.importDiagnostics : {};
  if (Number(importDiagnostics.pending_import_batches) > 0 ||
      Number(importDiagnostics.unknown_import_batches) > 0 ||
      Number(importDiagnostics.orphan_records_excluded) > 0 ||
      importDiagnostics.registry_truncated === true) {
    throw new Error("Client report generation is paused until pending, unknown and unlinked import records are reconciled. Only completed import batches may become report evidence.");
  }
  const snapshotHash = await buildSnapshotHash(report, dataset, result.rows, importDiagnostics);
  checkpoint();

  const reportingPeriod = report.report_config?.report_period_start || report.report_config?.report_period_end
    ? validateReportPeriod(report.report_config.report_period_start, report.report_config.report_period_end)
    : null;
  const insights = buildInsights({
    rows: result.rows,
    metricDefinitions,
    truncated: result.truncated === true,
    expectedPeriodStart: reportingPeriod?.start || "",
    expectedPeriodEnd: reportingPeriod?.end || ""
  });
  const readiness = buildAnalystReadinessChecklist({
    rows: result.rows,
    truncated: result.truncated === true,
    insights
  });
  const reviewState = reviewStatusForSnapshot(reviewEvents, snapshotHash, {
    truncated: result.truncated === true,
    syntheticDemoRows: insights.syntheticDemoRows,
    readiness
  });
  if (reviewState.status !== "approved") {
    const messages = {
      pending_review: "Client delivery is locked until an analyst approves this report in Client workflow.",
      changes_requested: "The latest analyst review requested changes. Reopen Client workflow and complete a new review.",
      stale_review: "The dataset or report brief changed after approval. Reopen Client workflow and approve the current evidence snapshot.",
      incomplete_snapshot: "The current evidence set is incomplete or exceeds the retrieval limit. A complete snapshot is required before client delivery.",
      synthetic_data: "This dataset contains synthetic demonstration rows. Remove all synthetic rows and re-review the complete customer evidence before client delivery.",
      evidence_blocked: "This evidence set has an unresolved delivery blocker, such as missing observations or retained raw content. Resolve the blocker and review the new snapshot.",
      review_checklist_incomplete: "The approval does not contain a complete readiness checklist for this exact evidence snapshot. Reopen Client workflow and complete every required analyst check."
    };
    throw new Error(messages[reviewState.status] || "A current analyst approval is required before generating this report.");
  }

  const passport = await buildPassport(report, dataset, client, result.rows, result.truncated === true, expiredRowsExcluded, importDiagnostics);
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
    truncated: result.truncated === true, expiredRowsExcluded, importDiagnostics, passport
  });
  checkpoint();

  await deliverArtifact(artifact, { report, dataset, rows: result.rows, passport, context });
  checkpoint();

  return {
    reportId: report.report_id,
    datasetId: dataset.dataset_id,
    recordCount: result.rows.length,
    truncated: result.truncated === true,
    expiredRowsExcluded,
    importDiagnostics,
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
  if (!hasCurrentReadinessChecklist(review, approvedSnapshotSha256)) return "review_checklist_incomplete";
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
function isValidClientOutcomeEvent(event) {
  const metadata = event?.metadata;
  if (event?.action !== "report.outcome.recorded" ||
      event?.target_type !== "saved_report" ||
      metadata?.outcome_schema !== "sil/client-outcome/v1" ||
      metadata?.evidence_type !== "client_reported_first_party_kpi") {
    return false;
  }
  try {
    validateOutcomeRecord({
      outcome: metadata.outcome,
      metric: metadata.metric,
      baseline: metadata.baseline,
      current: metadata.current,
      measuredOn: metadata.measuredOn ?? metadata.measured_on,
      notes: metadata.notes
    });
    return true;
  } catch {
    return false;
  }
}

export function buildAgencyOnboardingProgress({
  clients = [], datasets = [], imports = [], reports = [], reportEvents = []
} = {}) {
  const clientReports = reports.filter(report =>
    report?.report_config?.schema !== "sil/monitoring-rule/v1"
  );
  const hasCurrentGeneratedReport = clientReports.some(report =>
    reportDeliveryStatus(report, reportEvents, imports, datasets) === "generated_current"
  );
  const hasRecordedClientOutcome = clientReports.some(report => {
    const eventsForReport = reportEvents.filter(event =>
      event?.target_type === "saved_report" &&
      String(event?.target_id ?? "") === String(report?.report_id ?? "")
    );
    if (reportDeliveryStatus(report, eventsForReport, imports, datasets) !== "generated_current") {
      return false;
    }
    const passports = eventsForReport
      .filter(event => event?.action === "report.passport.generated")
      .sort((a, b) => String(a?.occurred_at ?? "").localeCompare(String(b?.occurred_at ?? "")));
    const latestPassportAt = Date.parse(passports[passports.length - 1]?.occurred_at ?? "");
    if (!Number.isFinite(latestPassportAt)) return false;
    return eventsForReport.some(event => {
      const outcomeAt = Date.parse(event?.occurred_at ?? "");
      return isValidClientOutcomeEvent(event) &&
        Number.isFinite(outcomeAt) && outcomeAt >= latestPassportAt;
    });
  });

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
    },
    {
      key: "outcome",
      title: "Measure the client outcome",
      copy: "Record the client's first-party KPI after delivery and note other changes during the measurement period.",
      done: hasRecordedClientOutcome,
      action: "go-reports"
    }
  ];

  const completedCount = steps.filter(step => step.done).length;
  return {
    steps,
    completedCount,
    total: steps.length,
    percent: Math.round(completedCount / steps.length * 100),
    hasCurrentGeneratedReport,
    hasRecordedClientOutcome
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


const GROWTH_OBJECTIVES = new Set([
  "increase_qualified_leads", "improve_conversion", "increase_orders",
  "reduce_acquisition_cost", "improve_retention", "improve_discovery", "other"
]);
const GROWTH_UNITS = new Set(["count", "percent", "currency"]);
const GROWTH_DIRECTIONS = new Set(["increase", "decrease", "monitor"]);
const GROWTH_ACTION_STATUSES = new Set(["proposed", "in_progress", "completed", "not_run"]);

function optionalGrowthDate(value, label) {
  const normalized = String(value ?? "").trim();
  if (!normalized) return "";
  if (!isValidReportDate(normalized)) throw new TypeError("Enter a valid " + label + " date.");
  return normalized;
}

/**
 * Validates the structured growth objective/action record attached to one report brief.
 * This does not certify the supporting evidence, permissions, or expected business impact.
 */

const CUSTOMER_VALUE_TIME_METHODS = new Set(["stopwatch", "time_log", "retrospective_estimate"]);
const CUSTOMER_VALUE_USEFULNESS = new Set(["not_collected", "useful", "partly_useful", "not_useful"]);
const CUSTOMER_VALUE_DECISIONS = new Set(["not_recorded", "decision_made", "experiment_planned", "no_action"]);
const CUSTOMER_VALUE_REPEAT_INTENTS = new Set(["not_asked", "wants_repeat", "unsure", "declines"]);

function optionalCustomerValueNumber(value, label, { max = 1440, integer = false } = {}) {
  if (value === null || value === undefined || String(value).trim() === "") return null;
  const number = Number(value);
  if (!Number.isFinite(number) || number < 0 || number > max || (integer && !Number.isSafeInteger(number))) {
    throw new TypeError(label + (integer
      ? " must be a whole number between 0 and " + max + "."
      : " must be between 0 and " + max + "."));
  }
  return number;
}

/**
 * Validates optional workflow-value evidence for one delivered report.
 * Times and counts are recorded as reported process measurements, not guaranteed savings or ROI.
 * Direct client usefulness is kept distinct from analyst-observed workflow feedback.
 */
export function validateCustomerValueRecord(input = {}) {
  const baselineInput = input.baselineActiveMinutes ?? input.baseline_active_minutes;
  const silInput = input.silActiveMinutes ?? input.sil_active_minutes;
  const reviewInput = input.silReviewMinutes ?? input.sil_review_minutes;
  const method = String(input.measurementMethod ?? input.measurement_method ?? "").trim();
  const timeProvided = [baselineInput, silInput, reviewInput].some(value =>
    value !== null && value !== undefined && String(value).trim() !== ""
  );
  let time = null;

  if (timeProvided) {
    const baseline = optionalCustomerValueNumber(baselineInput, "Baseline active minutes");
    const sil = optionalCustomerValueNumber(silInput, "SIL active minutes");
    const review = optionalCustomerValueNumber(reviewInput, "SIL review minutes");
    if (baseline === null || sil === null) {
      throw new TypeError("Record both baseline and SIL active minutes when measuring workflow time.");
    }
    if (!CUSTOMER_VALUE_TIME_METHODS.has(method)) {
      throw new TypeError("Choose how workflow time was measured.");
    }
    if (review !== null && review > sil) {
      throw new RangeError("SIL review minutes cannot exceed total SIL active minutes.");
    }
    time = {
      baselineActiveMinutes: baseline,
      silActiveMinutes: sil,
      silReviewMinutes: review,
      measurementMethod: method,
      minutesSaved: Number((baseline - sil).toFixed(2)),
      interpretation: baseline >= sil ? "less_or_equal_time" : "more_time_with_sil"
    };
  } else if (method) {
    throw new TypeError("Enter baseline and SIL active minutes before selecting a timing method.");
  }

  const revisionCycles = optionalCustomerValueNumber(
    input.revisionCycles ?? input.revision_cycles, "Revision cycles", { max: 1000, integer: true }
  );
  const reconciliationCorrections = optionalCustomerValueNumber(
    input.reconciliationCorrections ?? input.reconciliation_corrections,
    "Reconciliation corrections", { max: 10000, integer: true }
  );

  const feedbackSource = String(input.clientUsefulnessSource ?? input.client_usefulness_source ?? "not_collected").trim();
  const usefulness = String(input.clientUsefulness ?? input.client_usefulness ?? "not_collected").trim();
  if (!["not_collected", "client_direct"].includes(feedbackSource)) {
    throw new TypeError("Choose whether usefulness feedback came directly from the client.");
  }
  if (!CUSTOMER_VALUE_USEFULNESS.has(usefulness)) {
    throw new TypeError("Choose a valid client usefulness response.");
  }
  if (feedbackSource !== "client_direct" && usefulness !== "not_collected") {
    throw new TypeError("Only direct client feedback can be recorded as client usefulness.");
  }

  const decisionStatus = String(input.decisionStatus ?? input.decision_status ?? "not_recorded").trim();
  const repeatIntent = String(input.repeatIntent ?? input.repeat_intent ?? "not_asked").trim();
  if (!CUSTOMER_VALUE_DECISIONS.has(decisionStatus)) {
    throw new TypeError("Choose a valid follow-up decision status.");
  }
  if (!CUSTOMER_VALUE_REPEAT_INTENTS.has(repeatIntent)) {
    throw new TypeError("Choose a valid repeat-use response.");
  }

  const notes = String(input.notes ?? "").trim();
  if (notes.length > 500) throw new TypeError("Customer value notes must be 500 characters or fewer.");

  const hasData = Boolean(time || revisionCycles !== null || reconciliationCorrections !== null
    || feedbackSource === "client_direct" || decisionStatus !== "not_recorded"
    || repeatIntent !== "not_asked" || notes);
  if (!hasData) return null;

  return {
    schema: "sil/customer-value-ledger/v1",
    time,
    revisionCycles,
    reconciliationCorrections,
    clientFeedback: { source: feedbackSource, usefulness },
    decisionStatus,
    repeatIntent,
    notes
  };
}

export function validateGrowthPlan(input = {}) {
  const objective = String(input.objective ?? "").trim();
  const metric = String(input.metric ?? "").trim();
  const unit = String(input.unit ?? "count").trim();
  const direction = String(input.direction ?? "increase").trim();
  const baseline = validMetric(input.baseline);
  const targetInput = String(input.target ?? "").trim();
  const target = targetInput ? validMetric(targetInput) : null;
  const action = String(input.action ?? "").trim();
  const hypothesis = String(input.hypothesis ?? "").trim();
  const owner = String(input.owner ?? "").trim();
  const status = String(input.status ?? "proposed").trim();
  const evidenceObservation = String(input.evidenceObservation ?? "").trim();
  const evidenceInterpretation = String(input.evidenceInterpretation ?? "").trim();
  const evidenceLimitations = String(input.evidenceLimitations ?? "").trim();

  if (!GROWTH_OBJECTIVES.has(objective)) throw new TypeError("Choose a valid business objective.");
  if (!metric || metric.length > 120) throw new TypeError("Enter a primary KPI name (up to 120 characters).");
  if (!GROWTH_UNITS.has(unit)) throw new TypeError("Choose a valid KPI unit.");
  if (!GROWTH_DIRECTIONS.has(direction)) throw new TypeError("Choose whether the KPI should increase, decrease or be monitored.");
  if (baseline === null) throw new TypeError("Baseline must be a non-negative number.");
  if (targetInput && target === null) throw new TypeError("Target must be a non-negative number.");
  if (action.length < 10 || action.length > 1200) throw new TypeError("Describe the recommended action in 10 to 1,200 characters.");
  if (hypothesis.length < 10 || hypothesis.length > 1000) throw new TypeError("Describe the hypothesis in 10 to 1,000 characters.");
  if (!owner || owner.length > 120) throw new TypeError("Enter an owner role or team (up to 120 characters).");
  if (!GROWTH_ACTION_STATUSES.has(status)) throw new TypeError("Choose a valid action status.");
  if (evidenceObservation.length < 10 || evidenceInterpretation.length < 10 || evidenceLimitations.length < 10) {
    throw new TypeError("Record the evidence observation, interpretation and limitations (at least 10 characters each).");
  }
  if (evidenceObservation.length > 1600 || evidenceInterpretation.length > 1200 || evidenceLimitations.length > 1200) {
    throw new TypeError("Evidence notes exceed the allowed length.");
  }

  const periodStart = String(input.periodStart ?? "").trim();
  const periodEnd = String(input.periodEnd ?? "").trim();
  let period = { start: "", end: "" };
  if (periodStart || periodEnd) period = validateReportPeriod(periodStart, periodEnd);
  const dueDate = optionalGrowthDate(input.dueDate, "action due");
  const reviewDate = optionalGrowthDate(input.reviewDate, "outcome review");
  if (dueDate && reviewDate && reviewDate < dueDate) {
    throw new RangeError("The outcome review date cannot precede the action due date.");
  }

  return {
    schema: "sil/growth-plan/v1",
    objective, metric, unit, direction, baseline, target,
    baselinePeriodStart: period.start, baselinePeriodEnd: period.end,
    evidenceObservation, evidenceInterpretation, evidenceLimitations,
    action, hypothesis, owner, status, dueDate, reviewDate
  };
}

/**
 * Descriptive outcome comparison against the plan's baseline and optional target.
 * It deliberately does not estimate causal contribution or incremental revenue.
 */
export function assessGrowthOutcome(plan = {}, currentInput) {
  const baseline = validMetric(plan.baseline);
  const current = validMetric(currentInput);
  if (baseline === null || current === null) {
    throw new TypeError("Growth outcome baseline and current result must be non-negative numbers.");
  }
  const direction = GROWTH_DIRECTIONS.has(String(plan.direction)) ? String(plan.direction) : "monitor";
  const difference = Number((current - baseline).toFixed(4));
  const relativeChange = baseline > 0
    ? Number((difference / baseline * 100).toFixed(2))
    : null;
  const target = plan.target === null || plan.target === undefined || plan.target === ""
    ? null
    : validMetric(plan.target);
  if (plan.target !== null && plan.target !== undefined && plan.target !== "" && target === null) {
    throw new TypeError("Growth outcome target must be a non-negative number.");
  }
  const targetReached = target === null ? null
    : direction === "increase" ? current >= target
      : direction === "decrease" ? current <= target
        : current === target;
  const movement = difference === 0 ? "unchanged"
    : direction === "monitor" ? "changed"
      : direction === "increase" ? (difference > 0 ? "desired" : "undesired")
        : (difference < 0 ? "desired" : "undesired");
  return { baseline, current, difference, relativeChange, target, targetReached, direction, movement };
}
