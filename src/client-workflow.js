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
