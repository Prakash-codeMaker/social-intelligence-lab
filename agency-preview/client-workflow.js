export function findMissingIds(requestedIds, resolvedIds) {
  if (!Array.isArray(requestedIds) || !Array.isArray(resolvedIds)) {
    throw new TypeError("requestedIds and resolvedIds must be arrays");
  }
  const normalize = value => String(value ?? "").trim();
  const requested = Array.from(new Set(requestedIds.map(normalize).filter(Boolean))).sort();
  const resolved = new Set(resolvedIds.map(normalize).filter(Boolean));
  return requested.filter(id => !resolved.has(id));
}

export function chunkUniqueIds(values, chunkSize = 100) {
  if (!Array.isArray(values)) throw new TypeError("values must be an array");
  if (!Number.isInteger(chunkSize) || chunkSize < 1 || chunkSize > 100) {
    throw new TypeError("chunkSize must be an integer between 1 and 100");
  }
  const unique = Array.from(new Set(values
    .map(value => String(value ?? "").trim())
    .filter(Boolean))).sort();
  const chunks = [];
  for (let index = 0; index < unique.length; index += chunkSize) {
    chunks.push(unique.slice(index, index + chunkSize));
  }
  return chunks;
}

const normalizeName = value => String(value ?? "").trim().toLocaleLowerCase("en");


/**
 * Guards asynchronous workspace actions against a tenant/workspace/user switch.
 * Requiring all three identifiers prevents an incomplete context from matching.
 */
export function assertWorkspaceContextMatches(expected, current) {
  const fields = ["orgId", "workspaceId", "userId"];
  const matches = expected && current && fields.every(field =>
    String(expected[field] ?? "").trim() !== "" &&
    String(expected[field]) === String(current[field] ?? "")
  );
  if (!matches) {
    throw new Error("This action was interrupted because the active workspace changed. Reopen the item in the current workspace and try again.");
  }
  return true;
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

export function parseStrictExpiryTimestamp(value) {
  const raw = String(value ?? "").trim();
  const match = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?(Z|[+-]\d{2}:\d{2}))?$/i.exec(raw);
  if (!match) return null;
  const [, yearText, monthText, dayText, hourText, minuteText, secondText, , zone] = match;
  const year = Number(yearText), month = Number(monthText), day = Number(dayText);
  if (year < 1 || month < 1 || month > 12) return null;
  const leapYear = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const daysInMonth = [31, leapYear ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1];
  if (day < 1 || day > daysInMonth) return null;
  if (hourText !== undefined) {
    const hour = Number(hourText), minute = Number(minuteText), second = Number(secondText || 0);
    if (hour > 23 || minute > 59 || second > 59) return null;
    if (zone !== "Z" && zone !== "z") {
      const offsetHour = Number(zone.slice(1, 3)), offsetMinute = Number(zone.slice(4, 6));
      if (offsetHour > 14 || offsetMinute > 59 || (offsetHour === 14 && offsetMinute !== 0)) return null;
    }
  }
  const timestamp = Date.parse(raw.length === 10 ? raw + "T00:00:00.000Z" : raw);
  return Number.isFinite(timestamp) ? timestamp : null;
}

const RECORD_RIGHTS_STATUSES = new Set([
  "authorized", "restricted", "research_only", "customer_owned", "expired"
]);

function useEvaluationTimestamp(value) {
  const timestamp = value instanceof Date ? value.getTime()
    : typeof value === "number" ? value
      : Date.parse(String(value ?? ""));
  if (!Number.isFinite(timestamp)) throw new TypeError("Record-use asOf must be a valid date");
  return timestamp;
}

/**
 * Fail-closed record-use gate shared by workspace analysis, maps and client delivery.
 * Geography has its own independent permission; this gate evaluates the record's
 * rights, retention and permitted_uses metadata only.
 */
export function assessRecordUseEligibility(row, { purpose = "workspace_analysis", asOf = new Date() } = {}) {
  if (!["workspace_analysis", "client_reporting"].includes(purpose)) {
    throw new TypeError("Record-use purpose must be workspace_analysis or client_reporting");
  }
  const asOfTimestamp = useEvaluationTimestamp(asOf);
  const result = reason => ({ eligible: false, reason });
  if (!row || typeof row !== "object" || Array.isArray(row)) return result("invalid_record");

  const scope = String(row.data_scope || "").trim().toLowerCase();
  const sourceReference = String(row.source_reference || "").trim().toUpperCase();
  if (scope === "synthetic_demo_only" || sourceReference.startsWith("SYNTHETIC-DEMO-NOT-REAL")) {
    return result("synthetic_demo");
  }

  const rightsStatus = String(row.rights_status || "").trim().toLowerCase();
  if (rightsStatus === "restricted") return result("restricted");
  if (rightsStatus === "expired") return result("expired");
  if (!RECORD_RIGHTS_STATUSES.has(rightsStatus)) return result("rights_status_unknown");
  if (purpose === "client_reporting" && rightsStatus === "research_only") {
    return result("research_only");
  }
  if (row.raw_content_retained !== false) {
    return result(row.raw_content_retained === true ? "raw_content_retained" : "raw_content_status_unknown");
  }

  const expiresAtValue = row.expires_at;
  const hasExpiry = expiresAtValue !== null && expiresAtValue !== undefined &&
    String(expiresAtValue).trim() !== "";
  if (hasExpiry) {
    const expiryTimestamp = parseStrictExpiryTimestamp(expiresAtValue);
    if (expiryTimestamp === null) return result("invalid_expiry");
    if (expiryTimestamp <= asOfTimestamp) return result("expired");
  }

  const permittedUses = Array.isArray(row.permitted_uses)
    ? row.permitted_uses.map(value => String(value).trim().toLowerCase())
    : [];
  if (!permittedUses.includes(purpose)) return result("permitted_use_missing");
  return { eligible: true, reason: null };
}

export function summarizeRecordUseEligibility(rows = [], options = {}) {
  if (!Array.isArray(rows)) throw new TypeError("rows must be an array");
  const purpose = options.purpose || "workspace_analysis";
  if (!["workspace_analysis", "client_reporting"].includes(purpose)) {
    throw new TypeError("Record-use purpose must be workspace_analysis or client_reporting");
  }
  const asOf = options.asOf ?? new Date();
  const asOfTimestamp = useEvaluationTimestamp(asOf);
  const evaluatedAt = new Date(asOfTimestamp).toISOString();
  const eligibleRows = [];
  const reasons = Object.create(null);
  for (const row of rows) {
    const eligibility = assessRecordUseEligibility(row, { purpose, asOf: asOfTimestamp });
    if (eligibility.eligible) eligibleRows.push(row);
    else reasons[eligibility.reason] = (reasons[eligibility.reason] || 0) + 1;
  }
  return {
    purpose,
    evaluated_at: evaluatedAt,
    total_rows: rows.length,
    eligible_rows: eligibleRows.length,
    withheld_rows: rows.length - eligibleRows.length,
    reasons: Object.fromEntries(Object.entries(reasons).sort(([a], [b]) => a.localeCompare(b))),
    eligibleRecords: eligibleRows
  };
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
export function buildCompetitorComparisons({
  rows = [], primaryEntityName = "", competitors = [],
  purpose = "workspace_analysis", asOf = new Date()
} = {}) {
  if (!Array.isArray(rows)) throw new TypeError("rows must be an array");
  if (!["workspace_analysis", "client_reporting"].includes(purpose)) {
    throw new TypeError("Comparison purpose must be workspace_analysis or client_reporting");
  }
  useEvaluationTimestamp(asOf);
  const primaryName = String(primaryEntityName ?? "").trim();
  const primaryKey = normalizeName(primaryName);
  const competitorInput = Array.isArray(competitors) ? competitors.join("\n") : String(competitors ?? "");
  const competitorNames = parseCompetitorNames(competitorInput);
  if (!primaryKey || !competitorNames.length) return [];

  const requested = new Map(competitorNames.map(name => [normalizeName(name), name]));
  const groups = new Map();
  for (const row of rows) {
    if (!assessRecordUseEligibility(row, { purpose, asOf }).eligible) continue;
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

function canonicalWorkflowValue(value) {
  if (Array.isArray(value)) return value.map(canonicalWorkflowValue);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonicalWorkflowValue(value[key])]));
  }
  return value ?? null;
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
    "raw_content_retained", "expires_at", "dimensions", "created_at"
  ];
  return rows.map(row => {
    const manifest = {};
    for (const field of fields) {
      const value = row?.[field];
      manifest[field] = field === "permitted_uses" && Array.isArray(value)
        ? [...value].map(String).sort()
        : field === "dimensions" && value && typeof value === "object"
          ? canonicalWorkflowValue(value)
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

  const deliveryEligibility = summarizeRecordUseEligibility(result.rows, {
    purpose: "client_reporting",
    asOf: new Date()
  });
  const deliveryRows = deliveryEligibility.eligibleRecords;
  const deliverySummary = {
    purpose: deliveryEligibility.purpose,
    evaluated_at: deliveryEligibility.evaluated_at,
    total_rows: deliveryEligibility.total_rows,
    eligible_rows: deliveryEligibility.eligible_rows,
    withheld_rows: deliveryEligibility.withheld_rows,
    reasons: deliveryEligibility.reasons
  };
  if (!deliveryRows.length) {
    throw new Error(
      "Client delivery is blocked because no observations explicitly pass client_reporting rights, permitted-use and retention checks. Confirm each source record's authorization and permitted_uses; geography permission alone is not sufficient."
    );
  }

  const passport = await buildPassport(
    report, dataset, client, deliveryRows, result.truncated === true, deliverySummary, context
  );
  checkpoint();
  passport.delivery_eligibility = deliverySummary;
  if (!Array.isArray(passport.limitations)) passport.limitations = [];
  if (deliverySummary.withheld_rows > 0) {
    passport.limitations.push(
      deliverySummary.withheld_rows + " source record(s) were withheld from the client deliverable by record-level rights, permitted-use or retention checks. The source snapshot approved by the analyst still covers all " +
      deliverySummary.total_rows + " retrieved records."
    );
  }
  passport.analyst_review = {
    review_event_id: reviewState.review.audit_event_id || null,
    decision: reviewState.review.metadata.decision,
    reviewer_label: reviewState.review.metadata.reviewer_label || "Workspace analyst",
    reviewed_at: reviewState.review.occurred_at || null,
    dataset_snapshot_sha256: snapshotHash,
    snapshot_record_count: result.rows.length,
    snapshot_eligible_record_count: deliveryRows.length,
    approval_scope: "exact_report_configuration_and_normalized_dataset_snapshot",
    approval_is_current: true
  };

  try {
    await persistPassport(report, passport, deliveryRows, result.truncated === true, context);
  } catch (error) {
    throw new Error(
      "Report generation was stopped because its Evidence Passport could not be saved to the private workspace history. No report was downloaded. Check workspace access and try again.",
      { cause: error }
    );
  }
  checkpoint();

  const artifact = await renderArtifact({
    report, dataset, client, rows: deliveryRows,
    truncated: result.truncated === true, passport
  });
  checkpoint();

  await deliverArtifact(artifact, {
    report, dataset, rows: deliveryRows,
    deliveryEligibility: deliverySummary, passport, context
  });
  checkpoint();

  return {
    reportId: report.report_id,
    datasetId: dataset.dataset_id,
    recordCount: deliveryRows.length,
    sourceRecordCount: result.rows.length,
    withheldRecordCount: deliverySummary.withheld_rows,
    deliveryEligibility: deliverySummary,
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
  maxPlatforms = 6,
  purpose = "workspace_analysis",
  asOf = new Date()
} = {}) {
  if (!Array.isArray(rows)) throw new TypeError("rows must be an array");
  if (!["workspace_analysis", "client_reporting"].includes(purpose)) {
    throw new TypeError("Evidence-network purpose must be workspace_analysis or client_reporting");
  }
  useEvaluationTimestamp(asOf);
  for (const [name, value] of Object.entries({ maxEntities, maxMetricGroups, maxPlatforms })) {
    if (!Number.isInteger(value) || value < 1 || value > 50) {
      throw new TypeError(name + " must be an integer between 1 and 50");
    }
  }

  const triples = new Map();
  let syntheticRowsExcluded = 0;
  let policyExcludedRows = 0;
  const policyExclusionReasons = Object.create(null);
  let incompleteRowsExcluded = 0;
  let invalidMetricRowsExcluded = 0;
  let eligibleRows = 0;

  for (const row of rows) {
    if (!row || typeof row !== "object" || Array.isArray(row)) {
      incompleteRowsExcluded += 1;
      continue;
    }
    const eligibility = assessRecordUseEligibility(row, { purpose, asOf });
    if (!eligibility.eligible) {
      if (eligibility.reason === "synthetic_demo") syntheticRowsExcluded += 1;
      else {
        policyExcludedRows += 1;
        policyExclusionReasons[eligibility.reason] = (policyExclusionReasons[eligibility.reason] || 0) + 1;
      }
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
    policyExcludedRows,
    policyExclusionReasons: Object.fromEntries(Object.entries(policyExclusionReasons).sort(([a], [b]) => a.localeCompare(b))),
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


/**
 * Build monthly trend aggregates only from records eligible for the requested use.
 * Metadata coverage can still be computed across all rows separately; restricted or
 * expired values never contribute to descriptive movement.
 */
export function buildEligibleMonthlyBuckets(rows = [], { purpose = "workspace_analysis", asOf = new Date() } = {}) {
  if (!Array.isArray(rows)) throw new TypeError("rows must be an array");
  if (!["workspace_analysis", "client_reporting"].includes(purpose)) {
    throw new TypeError("Monthly-bucket purpose must be workspace_analysis or client_reporting");
  }
  useEvaluationTimestamp(asOf);
  const buckets = new Map();
  for (const row of rows) {
    if (!assessRecordUseEligibility(row, { purpose, asOf }).eligible) continue;
    const month = String(row.period_start || "").slice(0, 7);
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) continue;
    const value = validMetric(row.metric_value);
    if (value === null) continue;
    const platform = String(row.platform || "").trim();
    const metric = String(row.metric_key || "").trim();
    const unit = String(row.metric_unit || "").trim();
    const scope = String(row.data_scope || "").trim();
    const method = String(row.collection_method || "").trim();
    if (!platform || !metric || !unit || !scope || !method) continue;
    const key = [platform, metric, unit, scope, method, month].join("\u001f");
    if (!buckets.has(key)) {
      buckets.set(key, { platform, metric, unit, scope, method, month, count: 0, sum: 0 });
    }
    const bucket = buckets.get(key);
    bucket.count += 1;
    bucket.sum += value;
  }
  return Array.from(buckets.values()).sort((a, b) =>
    a.month.localeCompare(b.month) ||
    a.platform.localeCompare(b.platform) ||
    a.metric.localeCompare(b.metric) ||
    a.scope.localeCompare(b.scope) ||
    a.method.localeCompare(b.method)
  );
}

const GEOGRAPHY_SOURCE_TYPES = new Set(["customer_export", "platform_export", "licensed_dataset"]);
const GEOGRAPHY_PERMISSIONS = new Set(["none", "workspace_analysis", "client_reporting"]);
const GEOGRAPHY_PRECISIONS = new Set(["country_centroid", "region_centroid", "locality_centroid"]);
const GEOGRAPHY_FIELD_KEYS = [
  "geo_country_code", "geo_country_name", "geo_admin1_name", "geo_admin1_code",
  "geo_locality_name", "geo_latitude", "geo_longitude", "geo_precision",
  "geo_source_type", "geo_source_reference", "geo_observed_at", "geo_usage_permission"
];

function geographyText(value) {
  return String(value ?? "").trim();
}

function geographyTimestamp(value) {
  const raw = geographyText(value);
  if (!raw) return null;
  const timestamp = Date.parse(raw);
  return Number.isFinite(timestamp) ? new Date(timestamp).toISOString() : null;
}

/**
 * Normalize optional source-provided geographic metadata from CSV fields.
 * Coordinates must be declared centroids (WGS84) with no more than 3 decimals.
 * No geocoding or inference is performed.
 */
export function normalizeSourceGeography(row = {}) {
  if (!row || typeof row !== "object" || Array.isArray(row)) {
    throw new TypeError("A CSV row object is required for geography normalization");
  }
  const raw = Object.fromEntries(GEOGRAPHY_FIELD_KEYS.map(key => [key, geographyText(row[key])]));
  const hasGeography = GEOGRAPHY_FIELD_KEYS.some(key => raw[key] !== "") &&
    !(Object.entries(raw).every(([key, value]) => key === "geo_usage_permission" && value === "none" || !value));
  if (!hasGeography) return { geography: null, problems: [], fields: [] };

  const problems = [];
  const fields = [];
  const issue = (field, message) => { problems.push(message); fields.push(field); };

  const countryCode = raw.geo_country_code.toUpperCase();
  const countryName = raw.geo_country_name;
  const admin1Name = raw.geo_admin1_name;
  const admin1Code = raw.geo_admin1_code.toUpperCase();
  const localityName = raw.geo_locality_name;
  const sourceType = raw.geo_source_type;
  const sourceReference = raw.geo_source_reference;
  const observedAt = geographyTimestamp(raw.geo_observed_at);
  const permission = raw.geo_usage_permission || "none";
  const hasLatitude = raw.geo_latitude !== "";
  const hasLongitude = raw.geo_longitude !== "";

  if (!/^[A-Z]{2}$/.test(countryCode)) issue("geo_country_code", "geo_country_code must use a two-letter uppercase country-code format");
  if (countryName.length > 120) issue("geo_country_name", "geo_country_name must be 120 characters or fewer");
  if (admin1Name.length > 120) issue("geo_admin1_name", "geo_admin1_name must be 120 characters or fewer");
  if (admin1Code.length > 16 || (admin1Code && !/^[A-Z0-9-]+$/.test(admin1Code))) {
    issue("geo_admin1_code", "geo_admin1_code must be 16 characters or fewer and use letters, numbers or hyphens");
  }
  if (localityName.length > 180) issue("geo_locality_name", "geo_locality_name must be 180 characters or fewer");
  if (!GEOGRAPHY_SOURCE_TYPES.has(sourceType)) {
    issue("geo_source_type", "geo_source_type must be customer_export, platform_export or licensed_dataset");
  }
  if (!sourceReference) issue("geo_source_reference", "geo_source_reference is required when geographic metadata is supplied");
  if (sourceReference.length > 500) issue("geo_source_reference", "geo_source_reference must be 500 characters or fewer");
  if (!observedAt) issue("geo_observed_at", "geo_observed_at must be a valid source observation date or date-time");
  if (!GEOGRAPHY_PERMISSIONS.has(permission)) {
    issue("geo_usage_permission", "geo_usage_permission must be none, workspace_analysis or client_reporting");
  }
  if (hasLatitude !== hasLongitude) {
    issue(hasLatitude ? "geo_longitude" : "geo_latitude", "geo_latitude and geo_longitude must be supplied together");
  }

  let latitude = null, longitude = null, precision = raw.geo_precision || null;
  if (hasLatitude && hasLongitude) {
    latitude = Number(raw.geo_latitude);
    longitude = Number(raw.geo_longitude);
    if (!Number.isFinite(latitude) || latitude < -90 || latitude > 90) {
      issue("geo_latitude", "geo_latitude must be between -90 and 90");
    }
    if (!Number.isFinite(longitude) || longitude < -180 || longitude > 180) {
      issue("geo_longitude", "geo_longitude must be between -180 and 180");
    }
    if (/\.\d{4,}/.test(raw.geo_latitude)) {
      issue("geo_latitude", "Centroid coordinates may contain no more than 3 decimal places");
    }
    if (/\.\d{4,}/.test(raw.geo_longitude)) {
      issue("geo_longitude", "Centroid coordinates may contain no more than 3 decimal places");
    }
    if (!GEOGRAPHY_PRECISIONS.has(precision)) {
      issue("geo_precision", "coordinates require country_centroid, region_centroid or locality_centroid precision");
    }
    if (precision === "region_centroid" && !admin1Name) {
      issue("geo_admin1_name", "geo_admin1_name is required for region_centroid coordinates");
    }
    if (precision === "locality_centroid" && !localityName) {
      issue("geo_locality_name", "geo_locality_name is required for locality_centroid coordinates");
    }
  } else {
    if (precision && !GEOGRAPHY_PRECISIONS.has(precision)) {
      issue("geo_precision", "geo_precision must be country_centroid, region_centroid or locality_centroid");
    }
  }

  if (problems.length) return { geography: null, problems, fields: Array.from(new Set(fields)) };
  return {
    geography: {
      schema: "sil/geography/v1",
      country_code: countryCode,
      country_name: countryName || null,
      admin1_name: admin1Name || null,
      admin1_code: admin1Code || null,
      locality_name: localityName || null,
      latitude,
      longitude,
      precision,
      coordinate_reference_system: latitude === null ? null : "WGS84",
      source_type: sourceType,
      source_reference: sourceReference,
      observed_at: observedAt,
      usage_permission: permission,
      source_assertion: "customer_declared",
      independently_verified: false
    },
    problems: [],
    fields: []
  };
}

function persistedGeographyIsValid(geography) {
  if (!geography || typeof geography !== "object" || geography.schema !== "sil/geography/v1") return false;
  if (!/^[A-Z]{2}$/.test(String(geography.country_code || ""))) return false;
  if (!GEOGRAPHY_SOURCE_TYPES.has(String(geography.source_type || ""))) return false;
  if (!geographyText(geography.source_reference) || geographyText(geography.source_reference).length > 500) return false;
  if (!geographyTimestamp(geography.observed_at)) return false;
  if (!GEOGRAPHY_PERMISSIONS.has(String(geography.usage_permission || ""))) return false;
  const hasLatitude = geography.latitude !== null && geography.latitude !== undefined;
  const hasLongitude = geography.longitude !== null && geography.longitude !== undefined;
  if (hasLatitude !== hasLongitude) return false;
  if (hasLatitude) {
    const latitude = Number(geography.latitude), longitude = Number(geography.longitude);
    if (!Number.isFinite(latitude) || latitude < -90 || latitude > 90 ||
        !Number.isFinite(longitude) || longitude < -180 || longitude > 180) return false;
    if (!GEOGRAPHY_PRECISIONS.has(String(geography.precision || ""))) return false;
    if (geography.coordinate_reference_system !== "WGS84") return false;
    if (geography.precision === "region_centroid" && !geographyText(geography.admin1_name)) return false;
    if (geography.precision === "locality_centroid" && !geographyText(geography.locality_name)) return false;
    if (Math.abs(latitude * 1000 - Math.round(latitude * 1000)) > 1e-7 ||
        Math.abs(longitude * 1000 - Math.round(longitude * 1000)) > 1e-7) return false;
  }
  return true;
}

/**
 * Aggregate geographic coverage without geocoding. A map point is emitted only
 * when source provenance, centroid precision, rights status and requested use pass.
 */
export function buildGeographicCoverage(rows = [], { purpose = "workspace_analysis", asOf = new Date() } = {}) {
  if (!Array.isArray(rows)) throw new TypeError("rows must be an array");
  if (!["workspace_analysis", "client_reporting"].includes(purpose)) {
    throw new TypeError("Geographic purpose must be workspace_analysis or client_reporting");
  }
  let rowsWithGeography = 0;
  let rowsWithCoordinates = 0;
  let rowsWithoutCoordinates = 0;
  let invalidGeographyRows = 0;
  let syntheticRowsExcluded = 0;
  let permissionDeniedRows = 0;
  let expiredRowsExcluded = 0;
  const asOfTimestamp = asOf instanceof Date
    ? asOf.getTime()
    : Date.parse(String(asOf ?? ""));
  if (!Number.isFinite(asOfTimestamp)) {
    throw new TypeError("Geographic asOf must be a valid date");
  }
  const points = new Map();
  const countryCounts = new Map();

  for (const row of rows) {
    if (!row || typeof row !== "object" || Array.isArray(row)) continue;
    const scope = String(row.data_scope || "").trim().toLowerCase();
    const sourceReference = String(row.source_reference || "").trim().toUpperCase();
    if (scope === "synthetic_demo_only" || sourceReference.startsWith("SYNTHETIC-DEMO-NOT-REAL")) {
      syntheticRowsExcluded += 1;
      continue;
    }
    const geography = row.dimensions?.geography;
    if (!geography) continue;
    rowsWithGeography += 1;
    if (!persistedGeographyIsValid(geography)) {
      invalidGeographyRows += 1;
      continue;
    }
    const hasCoordinates = geography.latitude !== null && geography.longitude !== null;
    if (hasCoordinates) rowsWithCoordinates += 1;
    const recordEligibility = assessRecordUseEligibility(row, { purpose, asOf: asOfTimestamp });
    if (!recordEligibility.eligible) {
      if (recordEligibility.reason === "expired" || recordEligibility.reason === "invalid_expiry") {
        expiredRowsExcluded += 1;
      }
      permissionDeniedRows += 1;
      continue;
    }
    if (geography.usage_permission !== purpose) {
      permissionDeniedRows += 1;
      continue;
    }

    const countryLabel = geography.country_name || geography.country_code;
    countryCounts.set(geography.country_code, {
      country_code: geography.country_code,
      country_name: countryLabel,
      record_count: (countryCounts.get(geography.country_code)?.record_count || 0) + 1
    });
    if (!hasCoordinates) {
      rowsWithoutCoordinates += 1;
      continue;
    }

    const key = [
      geography.country_code, geography.admin1_code || "", geography.admin1_name || "",
      geography.locality_name || "", geography.latitude, geography.longitude, geography.precision
    ].join("|");
    if (!points.has(key)) {
      points.set(key, {
        key,
        country_code: geography.country_code,
        country_name: geography.country_name,
        admin1_code: geography.admin1_code,
        admin1_name: geography.admin1_name,
        locality_name: geography.locality_name,
        latitude: Number(geography.latitude),
        longitude: Number(geography.longitude),
        precision: geography.precision,
        record_count: 0,
        entity_keys: new Set(),
        source_types: new Set(),
        source_reference_count: 0,
        observed_from: geography.observed_at,
        observed_to: geography.observed_at
      });
    }
    const point = points.get(key);
    point.record_count += 1;
    const entityKey = String(row.entity_key || row.entity_name || "").trim();
    if (entityKey) point.entity_keys.add(entityKey);
    point.source_types.add(geography.source_type);
    point.source_reference_count += 1;
    if (String(geography.observed_at) < point.observed_from) point.observed_from = geography.observed_at;
    if (String(geography.observed_at) > point.observed_to) point.observed_to = geography.observed_at;
  }

  const mappedPoints = Array.from(points.values()).map(point => ({
    ...point,
    entity_count: point.entity_keys.size,
    entity_keys: undefined,
    source_types: Array.from(point.source_types).sort()
  })).sort((a, b) => b.record_count - a.record_count ||
    a.country_code.localeCompare(b.country_code) ||
    (a.locality_name || a.admin1_name || "").localeCompare(b.locality_name || b.admin1_name || ""));
  const countries = Array.from(countryCounts.values()).sort((a, b) =>
    b.record_count - a.record_count || a.country_code.localeCompare(b.country_code));
  const mapEligibleRows = mappedPoints.reduce((sum, point) => sum + point.record_count, 0);
  return {
    purpose,
    rows_total: rows.length,
    rows_with_geography: rowsWithGeography,
    rows_with_coordinates: rowsWithCoordinates,
    rows_without_coordinates: rowsWithoutCoordinates,
    invalid_geography_rows: invalidGeographyRows,
    synthetic_rows_excluded: syntheticRowsExcluded,
    permission_denied_rows: permissionDeniedRows,
    expired_rows_excluded: expiredRowsExcluded,
    map_eligible_rows: mapEligibleRows,
    unique_points: mappedPoints.length,
    unique_countries: countries.length,
    countries,
    points: mappedPoints,
    map_available: mappedPoints.length > 0
  };
}


const REPORT_HISTORY_V2_SCHEMA = "social-intelligence-lab/report-version/v2";
const REPORT_HISTORY_SHA256 = /^[0-9a-f]{64}$/;

function reportHistoryDigest(value) {
  return REPORT_HISTORY_SHA256.test(String(value ?? ""));
}

/**
 * Checks stored predecessor pointers in a report-version history.
 * This validates chain-link consistency, not the receipt digest calculation
 * or the authenticity of the actor that created a receipt.
 */
export function buildReportHistoryCursorFilter(cursor) {
  if (cursor == null) return null;
  const occurredAt = String(cursor.occurred_at ?? "");
  const auditEventId = String(cursor.audit_event_id ?? "");
  const timestampPattern = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/i;
  const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  if (!timestampPattern.test(occurredAt) || !uuidPattern.test(auditEventId)) {
    throw new TypeError("report history cursor must contain a database timestamp and UUID event ID");
  }
  return "occurred_at.lt." + occurredAt +
    ",and(occurred_at.eq." + occurredAt + ",audit_event_id.lt." + auditEventId + ")";
}

export function evaluateReportHistoryLinks(events, { hasMore = false } = {}) {
  if (!Array.isArray(events)) throw new TypeError("report history events must be an array");
  if (typeof hasMore !== "boolean") throw new TypeError("hasMore must be a boolean");
  if (!events.length) {
    return {
      status: "empty",
      version_count: 0,
      checked_versions: [],
      reason_codes: [],
      message: "No report-version receipts are available to check."
    };
  }

  const rows = events.map(event => {
    const metadata = event?.metadata && typeof event.metadata === "object" ? event.metadata : {};
    const version = Number(metadata.version_number);
    return { event, metadata, version, schema: String(metadata.history_schema || "") };
  });

  if (rows.some(row => !Number.isSafeInteger(row.version) || row.version < 1)) {
    return {
      status: "broken",
      version_count: rows.length,
      checked_versions: rows.map(row => row.version),
      reason_codes: ["invalid-version-number"],
      message: "At least one receipt has an invalid version number. Treat this report history as needing review."
    };
  }

  const seen = new Set();
  for (const row of rows) {
    if (seen.has(row.version)) {
      return {
        status: "broken",
        version_count: rows.length,
        checked_versions: rows.map(item => item.version).sort((a, b) => b - a),
        reason_codes: ["duplicate-version-number"],
        message: "More than one receipt claims the same version number. Treat this report history as needing review."
      };
    }
    seen.add(row.version);
  }

  rows.sort((a, b) => b.version - a.version);
  const reasons = new Set();
  const breaks = [];

  for (const row of rows) {
    if (row.schema === REPORT_HISTORY_V2_SCHEMA) {
      const m = row.metadata;
      if (!reportHistoryDigest(m.manifest_sha256) ||
          !reportHistoryDigest(m.chain_sha256) ||
          !String(m.research_dossier_id || "").trim() ||
          !reportHistoryDigest(m.research_dossier_sha256) ||
          m.chain_hash_canonicalization !== "PostgreSQL jsonb::text UTF-8 SHA-256" ||
          m.version_lock_strategy !== "database_advisory_xact_lock") {
        breaks.push("malformed-v2-receipt");
      }
      if (m.previous_manifest_sha256 != null && !reportHistoryDigest(m.previous_manifest_sha256)) {
        breaks.push("malformed-previous-manifest-digest");
      }
      if (m.previous_chain_sha256 != null && !reportHistoryDigest(m.previous_chain_sha256)) {
        breaks.push("malformed-previous-chain-digest");
      }
    } else {
      reasons.add(row.schema ? "legacy-or-unsupported-schema" : "legacy-receipt");
    }
  }

  for (let index = 0; index < rows.length - 1; index++) {
    const newer = rows[index];
    const older = rows[index + 1];
    if (newer.version !== older.version + 1) {
      reasons.add("missing-intermediate-version");
      continue;
    }

    const current = newer.metadata;
    const previous = older.metadata;
    if (reportHistoryDigest(previous.manifest_sha256)) {
      if (current.previous_manifest_sha256 !== previous.manifest_sha256) {
        breaks.push("previous-manifest-link-mismatch");
      }
    } else {
      reasons.add("predecessor-manifest-unavailable");
    }

    if (newer.schema === REPORT_HISTORY_V2_SCHEMA) {
      if (older.schema === REPORT_HISTORY_V2_SCHEMA) {
        if (current.previous_chain_sha256 !== previous.chain_sha256) {
          breaks.push("previous-chain-link-mismatch");
        }
      } else {
        reasons.add("legacy-chain-boundary");
      }
    }
  }

  const oldest = rows[rows.length - 1];
  if (oldest.version === 1 && oldest.schema === REPORT_HISTORY_V2_SCHEMA) {
    if (oldest.metadata.previous_manifest_sha256 != null ||
        oldest.metadata.previous_chain_sha256 != null) {
      breaks.push("genesis-has-predecessor");
    }
  } else if (oldest.version > 1) {
    reasons.add("older-history-not-loaded");
  }

  if (hasMore) reasons.add("older-history-not-loaded");

  const checkedVersions = rows.map(row => row.version);
  if (breaks.length) {
    return {
      status: "broken",
      version_count: rows.length,
      checked_versions: checkedVersions,
      reason_codes: Array.from(new Set(breaks)),
      message: "One or more stored predecessor links do not match, or a v2 receipt is malformed. Review this audit history before relying on it."
    };
  }
  if (reasons.size) {
    return {
      status: "incomplete",
      version_count: rows.length,
      checked_versions: checkedVersions,
      reason_codes: Array.from(reasons),
      message: "Some predecessor receipts are missing, use the earlier schema, or have not been loaded yet. The available links are not a complete chain."
    };
  }
  return {
    status: "linked",
    version_count: rows.length,
    checked_versions: checkedVersions,
    reason_codes: [],
    message: "Adjacent version and digest links match back to version 1. This checks stored link consistency only; it does not recalculate receipt hashes or establish a digital signature."
  };
}


/**
 * Reconstruct the exact flat JSONB receipt object hashed by
 * sil.append_report_passport_version. PostgreSQL jsonb::text orders object
 * keys by UTF-8 byte length, then bytewise order, and emits comma/colon spaces.
 * Only printable ASCII strings are accepted because allocator receipt fields
 * are IDs, ISO timestamps and hex digests; unsupported values fail closed.
 */
export function buildReportReceiptCanonicalText(metadata) {
  if (!metadata || typeof metadata !== "object") return null;
  const version = Number(metadata.version_number);
  if (!Number.isSafeInteger(version) || version < 1) return null;

  const fields = {
    report_id: metadata.report_id,
    version_number: version,
    passport_id: metadata.passport_id,
    manifest_sha256: metadata.manifest_sha256,
    research_dossier_id: metadata.research_dossier_id,
    research_dossier_sha256: metadata.research_dossier_sha256,
    previous_manifest_sha256: metadata.previous_manifest_sha256 ?? null,
    previous_chain_sha256: metadata.previous_chain_sha256 ?? null,
    review_snapshot_sha256: metadata.review_snapshot_sha256 ?? null,
    review_event_id: metadata.review_event_id ?? null,
    generated_at: metadata.generated_at
  };

  const requiredText = ["report_id", "passport_id", "research_dossier_id", "generated_at"];
  for (const key of requiredText) {
    const value = fields[key];
    if (typeof value !== "string" || !value.length || /[^\x20-\x7e]/.test(value)) return null;
  }
  for (const key of ["manifest_sha256", "research_dossier_sha256"]) {
    if (!reportHistoryDigest(fields[key])) return null;
  }
  for (const key of ["previous_manifest_sha256", "previous_chain_sha256", "review_snapshot_sha256"]) {
    if (fields[key] !== null && !reportHistoryDigest(fields[key])) return null;
  }
  if (fields.review_event_id !== null &&
      (typeof fields.review_event_id !== "string" || !fields.review_event_id.length ||
       /[^\x20-\x7e]/.test(fields.review_event_id))) return null;

  const entries = Object.entries(fields).sort(([left], [right]) =>
    left.length - right.length || (left < right ? -1 : left > right ? 1 : 0)
  );
  const scalar = value => value === null ? "null" :
    typeof value === "number" ? String(value) : JSON.stringify(value);
  return "{" + entries.map(([key, value]) =>
    JSON.stringify(key) + ": " + scalar(value)
  ).join(", ") + "}";
}

export async function verifyReportHistoryReceiptDigests(events, hashText) {
  if (!Array.isArray(events)) throw new TypeError("report history events must be an array");
  if (typeof hashText !== "function") throw new TypeError("hashText must be a function");
  return Promise.all(events.map(async event => {
    const metadata = event?.metadata && typeof event.metadata === "object" ? event.metadata : {};
    const stored = String(metadata.chain_sha256 || "");
    if (String(metadata.history_schema || "") !== REPORT_HISTORY_V2_SCHEMA) {
      return { audit_event_id: event?.audit_event_id ?? null, status: "unverifiable", stored_chain_sha256: stored };
    }
    const canonicalText = buildReportReceiptCanonicalText(metadata);
    if (!canonicalText || !reportHistoryDigest(stored)) {
      return { audit_event_id: event?.audit_event_id ?? null, status: "unverifiable", stored_chain_sha256: stored };
    }
    const computed = String(await hashText(canonicalText) || "").toLowerCase();
    if (!reportHistoryDigest(computed)) {
      return { audit_event_id: event?.audit_event_id ?? null, status: "unverifiable", stored_chain_sha256: stored };
    }
    return {
      audit_event_id: event?.audit_event_id ?? null,
      status: computed === stored ? "match" : "mismatch",
      stored_chain_sha256: stored,
      computed_chain_sha256: computed
    };
  }));
}
