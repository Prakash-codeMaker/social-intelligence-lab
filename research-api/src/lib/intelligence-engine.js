/**
 * Evidence-first business intelligence from normalized, authorized observations.
 * Aggregate signals only: no collection, scraping or market-wide inference.
 */
const DEFAULTS = Object.freeze({
  minPeriods: 4,
  baselinePeriods: 3,
  minChangePercent: 20,
  minSampleSizeForModerate: 30,
  maxEvidencePoints: 6,
});
const CONFIG_KEYS = new Set(Object.keys(DEFAULTS));
const BLOCKED = new Set([
  "policy_hold", "unverified_source", "source_unavailable",
  "invalid_period", "invalid_metric", "incomplete_record",
]);
const read = (row, camel, snake) => row?.[camel] ?? row?.[snake];

function finiteNumber(value) {
  if (typeof value !== "number" && typeof value !== "string") return null;
  if (typeof value === "string" && value.trim() === "") return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function validDate(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value + "T00:00:00.000Z");
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function normalizeFlags(value) {
  if (typeof value === "string") {
    try { value = JSON.parse(value); }
    catch { return [value.trim().toLowerCase()].filter(Boolean); }
  }
  if (Array.isArray(value)) return value.map((flag) => String(flag).trim().toLowerCase()).filter(Boolean);
  if (value && typeof value === "object") {
    return Object.entries(value).filter(([, enabled]) => Boolean(enabled)).map(([flag]) => flag.toLowerCase());
  }
  return [];
}

function normalize(row) {
  const metricValue = finiteNumber(read(row, "metricValue", "metric_value"));
  const periodStart = read(row, "periodStart", "period_start");
  const periodEnd = read(row, "periodEnd", "period_end") ?? periodStart;
  const metricKey = String(read(row, "metricKey", "metric_key") ?? "").trim();
  const sourceId = String(read(row, "sourceId", "source_id") ?? "").trim();
  const segmentKey = String(read(row, "segmentKey", "segment_key") ?? "").trim();
  const unit = String(row?.unit ?? "count").trim();
  if (!sourceId || !metricKey || !segmentKey || !unit || metricValue === null || metricValue < 0) return null;
  if (!validDate(periodStart) || !validDate(periodEnd) || periodEnd < periodStart) return null;

  const sampleValue = finiteNumber(read(row, "sampleSize", "sample_size"));
  const observedValue = read(row, "observedAt", "observed_at");
  const observedAt = observedValue && !Number.isNaN(Date.parse(observedValue))
    ? new Date(observedValue).toISOString()
    : null;

  return {
    observationId: String(read(row, "observationId", "observation_id") ?? ""),
    sourceId,
    sourceName: String(read(row, "sourceName", "source_name") ?? row?.platform ?? sourceId),
    platform: String(row?.platform ?? "unknown"),
    segmentKey,
    segmentLabel: String(read(row, "segmentLabel", "segment_label") ?? segmentKey),
    metricKey,
    metricValue,
    unit,
    periodStart,
    periodEnd,
    observedAt,
    sampleSize: sampleValue !== null && sampleValue >= 0 ? sampleValue : null,
    dataScope: String(read(row, "dataScope", "data_scope") ?? "unknown").trim().toLowerCase(),
    qualityFlags: [...new Set([
      ...normalizeFlags(row?.qualityFlags ?? row?.quality_flags),
      ...normalizeFlags(row?.quality_flags_json),
    ])],
    sourceEndpoint: String(read(row, "sourceEndpoint", "source_endpoint") ?? ""),
  };
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  if (!sorted.length) return null;
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

function metricProfile(metricKey) {
  const key = metricKey.toLowerCase();
  if (key.includes("search") || key.includes("indexed_hit")) {
    return {
      measure: "indexed search-result sample",
      objective: "demand_discovery",
      implication: "A larger indexed search-result sample may indicate increased activity around this query or topic. It does not establish purchase intent.",
      action: "Inspect query context, compare related and competitor terms, then validate the opportunity with customer research and first-party search or conversion data.",
      validation: "Compare with search-console trends, product-page visits, enquiries, qualified leads and conversions where authorized.",
    };
  }
  if (["tag", "mention", "post", "trend"].some((term) => key.includes(term))) {
    return {
      measure: "platform-specific topic activity",
      objective: "market_visibility",
      implication: "The topic is receiving more activity in this source. Activity alone does not establish positive sentiment, unmet demand or market-wide popularity.",
      action: "Review permitted examples, classify reasons behind the activity, compare category and competitor themes, and validate with customer feedback.",
      validation: "Track qualified visits, product enquiries, support themes, campaign response and structured customer feedback.",
    };
  }
  return {
    measure: metricKey.replaceAll("_", " "),
    objective: "market_intelligence",
    implication: "The measured value changed within this source and scope. Its business meaning depends on the metric definition and should be validated.",
    action: "Confirm the metric definition and source coverage, inspect the underlying permitted evidence, and identify which business decision may be affected.",
    validation: "Choose a first-party KPI tied to the intended decision and compare it over the same time window.",
  };
}

function groupKey(row) {
  return [row.sourceId, row.platform, row.segmentKey, row.metricKey, row.unit, row.dataScope].join("\u001f");
}

function deduplicatePeriods(rows) {
  const latestByPeriod = new Map();
  for (const row of rows) {
    const previous = latestByPeriod.get(row.periodStart);
    if (!previous || String(row.observedAt ?? "") > String(previous.observedAt ?? "")) {
      latestByPeriod.set(row.periodStart, row);
    }
  }
  return [...latestByPeriod.values()].sort((a, b) => a.periodStart.localeCompare(b.periodStart));
}

function buildEvidence(row) {
  return {
    periodStart: row.periodStart,
    periodEnd: row.periodEnd,
    value: row.metricValue,
    unit: row.unit,
    sampleSize: row.sampleSize,
    platform: row.platform,
    sourceName: row.sourceName,
    sourceEndpoint: row.sourceEndpoint || null,
    observedAt: row.observedAt,
    qualityFlags: row.qualityFlags,
  };
}

function createInsight(rows, options, generatedAt) {
  const latest = rows.at(-1);
  const history = rows.slice(0, -1).slice(-options.baselinePeriods);
  const baseline = median(history.map((row) => row.metricValue));
  if (baseline === null) return null;

  let change = "stable";
  if (baseline === 0) {
    if (latest.metricValue > 0) change = "new_activity";
  } else if (latest.metricValue > baseline * (1 + options.minChangePercent / 100)) {
    change = "rising";
  } else if (latest.metricValue < baseline * (1 - options.minChangePercent / 100)) {
    change = "falling";
  }
  if (change === "stable") return null;

  const percentChange = baseline > 0 ? ((latest.metricValue - baseline) / baseline) * 100 : null;
  const profile = metricProfile(latest.metricKey);
  const qualityFlags = [...new Set(rows.flatMap((row) => row.qualityFlags))];
  const insufficientSampleCoverage = rows.some(
    (row) => row.sampleSize === null || row.sampleSize < options.minSampleSizeForModerate
  );
  const limited =
    qualityFlags.length > 0 ||
    /sample|partial|estimate|unknown/.test(latest.dataScope) ||
    insufficientSampleCoverage;

  const direction = change === "falling" ? "decreased" : "increased";
  const comparison = percentChange === null
    ? "from a zero baseline"
    : Math.abs(percentChange).toFixed(1) + "% versus the prior-period median";

  return {
    id: [latest.sourceId, latest.segmentKey, latest.metricKey, latest.periodStart].join(":"),
    title: profile.measure + " " + change,
    change,
    direction,
    businessObjective: profile.objective,
    claim: profile.measure + " for “" + latest.segmentLabel + "” " + direction + " in " + latest.platform + " (" + comparison + ").",
    businessImplication: profile.implication,
    recommendedAction: profile.action,
    measurementPlan: profile.validation,
    confidence: limited ? "limited" : "moderate",
    confidenceReason: limited
      ? "Sampled, partial, flagged or at least one analyzed period lacks the configured sample-size floor."
      : "Every analyzed period meets the configured sample-size floor with no quality flags; this is not market-wide proof.",
    sourceScope: {
      sourceId: latest.sourceId,
      sourceName: latest.sourceName,
      platform: latest.platform,
      dataScope: latest.dataScope,
      metricKey: latest.metricKey,
      segmentKey: latest.segmentKey,
      segmentLabel: latest.segmentLabel,
      unit: latest.unit,
      sampleSize: latest.sampleSize,
    },
    evidence: rows.slice(-options.maxEvidencePoints).map(buildEvidence),
    evidenceSummary: {
      periodsAnalyzed: rows.length,
      baselinePeriods: history.length,
      baselineMedian: baseline,
      latestValue: latest.metricValue,
      absoluteChange: latest.metricValue - baseline,
      percentChange: percentChange === null ? null : Number(percentChange.toFixed(2)),
    },
    limitations: [
      "This is a source-specific observation, not a representative estimate of the whole market.",
      "A change in activity does not by itself prove purchase intent, sentiment, revenue impact or causation.",
      "Cross-source and first-party corroboration should be obtained before material business decisions.",
    ],
    qualityFlags,
    generatedAt,
  };
}

/**
 * Generate conservative, traceable insight cards.
 * Time series are never pooled across source, platform, segment, metric, unit or data scope.
 * Pass an explicit clock in tests or reproducible report builds.
 */
export function generateInsights(inputRows, config = {}, now = new Date()) {
  if (!Array.isArray(inputRows)) throw new TypeError("observations must be an array");
  if (!config || typeof config !== "object" || Array.isArray(config)) {
    throw new TypeError("config must be an object");
  }
  if (!(now instanceof Date) || Number.isNaN(now.getTime())) {
    throw new TypeError("now must be a valid Date");
  }
  for (const key of Object.keys(config)) {
    if (!CONFIG_KEYS.has(key)) throw new TypeError("Unknown intelligence option: " + key);
  }

  const options = { ...DEFAULTS, ...config };
  for (const key of ["minPeriods", "baselinePeriods", "maxEvidencePoints"]) {
    if (!Number.isSafeInteger(options[key]) || options[key] <= 0) {
      throw new TypeError(key + " must be a positive integer");
    }
  }
  if (options.minPeriods < options.baselinePeriods + 1) {
    throw new TypeError("minPeriods must be at least baselinePeriods + 1");
  }
  if (!Number.isFinite(options.minChangePercent) || options.minChangePercent < 0) {
    throw new TypeError("minChangePercent must be a non-negative finite number");
  }
  if (!Number.isFinite(options.minSampleSizeForModerate) || options.minSampleSizeForModerate < 0) {
    throw new TypeError("minSampleSizeForModerate must be a non-negative finite number");
  }
  if (options.maxEvidencePoints > 100) {
    throw new TypeError("maxEvidencePoints must not exceed 100");
  }

  const groups = new Map();
  for (const rawRow of inputRows) {
    const row = normalize(rawRow);
    if (!row || row.qualityFlags.some((flag) => BLOCKED.has(flag))) continue;
    const key = groupKey(row);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  }

  const generatedAt = now.toISOString();
  const insights = [];
  for (const group of groups.values()) {
    const rows = deduplicatePeriods(group);
    if (rows.length < options.minPeriods) continue;
    const insight = createInsight(rows, options, generatedAt);
    if (insight) insights.push(insight);
  }

  const rank = { moderate: 0, limited: 1 };
  return insights.sort((a, b) =>
    rank[a.confidence] - rank[b.confidence] ||
    Math.abs(b.evidenceSummary.percentChange ?? 0) - Math.abs(a.evidenceSummary.percentChange ?? 0)
  );
}

export const INTELLIGENCE_ENGINE_DEFAULTS = DEFAULTS;
