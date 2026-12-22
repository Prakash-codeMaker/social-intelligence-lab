import { sampleEntities, sampleRows, sampleWeeks, metricUnits } from "./demo-data.js";

export const comparisonMetrics = Object.freeze([
  { key: "post_views", label: "Post views" },
  { key: "likes", label: "Likes" },
  { key: "comments", label: "Comments" }
]);

export function buildComparison(metricKey, observations = sampleRows) {
  const metric = comparisonMetrics.find(item => item.key === metricKey);
  if (!metric) throw new RangeError("Unsupported comparison metric: " + metricKey);

  const unit = metricUnits[metricKey];
  const firstPeriod = sampleWeeks[0];
  const lastPeriod = sampleWeeks.at(-1);
  if (!firstPeriod || !lastPeriod || firstPeriod.start === lastPeriod.start) {
    throw new Error("The demo comparison requires at least two distinct sample periods.");
  }

  const series = sampleEntities.map(entity => {
    const matchingRows = observations.filter(row =>
      row.entity_key === entity.key
      && row.platform === "instagram"
      && row.metric_key === metricKey
      && row.metric_unit === unit
      && row.data_scope === "synthetic_demo_only"
      && typeof row.metric_value === "number"
      && Number.isFinite(row.metric_value)
    );
    const byPeriod = new Map(matchingRows.map(row => [row.period_start, row]));
    const baseline = byPeriod.get(firstPeriod.start) ?? null;
    const latest = byPeriod.get(lastPeriod.start) ?? null;
    const complete = Boolean(baseline && latest);
    const change = complete ? latest.metric_value - baseline.metric_value : null;
    const changePercent = complete && baseline.metric_value !== 0
      ? (change / baseline.metric_value) * 100
      : null;

    return {
      entityName: entity.name,
      baselineValue: baseline ? baseline.metric_value : null,
      latestValue: latest ? latest.metric_value : null,
      change,
      changePercent,
      complete
    };
  });

  const periods = [
    { start: firstPeriod.start, end: firstPeriod.end, label: "02–08 Nov" },
    { start: lastPeriod.start, end: lastPeriod.end, label: "09–15 Nov" }
  ];
  return {
    metricKey,
    metricLabel: metric.label,
    unit,
    periods,
    totalSeries: series.length,
    completeSeries: series.filter(item => item.complete).length,
    series
  };
}

export function serializeComparisonCsv(metricKey) {
  const comparison = buildComparison(metricKey);
  const columns = [
    "entity", "metric", "unit",
    "baseline_period_start", "baseline_period_end", "baseline_value",
    "latest_period_start", "latest_period_end", "latest_value",
    "change", "change_percent", "coverage_status", "data_scope"
  ];
  const quote = value => {
    const text = String(value ?? "");
    return /[",\n\r]/.test(text) ? '"' + text.replace(/"/g, '""') + '"' : text;
  };
  const rows = comparison.series.map(item => [
    item.entityName,
    comparison.metricKey,
    comparison.unit,
    comparison.periods[0].start,
    comparison.periods[0].end,
    item.baselineValue,
    comparison.periods[1].start,
    comparison.periods[1].end,
    item.latestValue,
    item.change,
    item.changePercent === null ? "" : item.changePercent.toFixed(1),
    item.complete ? "complete" : "incomplete",
    "synthetic_demo_only"
  ]);
  return [columns.join(","), ...rows.map(row => row.map(quote).join(","))].join("\r\n") + "\r\n";
}
