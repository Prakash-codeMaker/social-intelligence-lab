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
