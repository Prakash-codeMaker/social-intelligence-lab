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

export function buildDecisionBrief({ question, entityKey, metricKey }, observations = sampleRows) {
  const normalizedQuestion = typeof question === "string" ? question.trim() : "";
  if (!normalizedQuestion) throw new TypeError("Enter the decision question before generating a brief.");
  if (normalizedQuestion.length > 240) throw new RangeError("Keep the decision question under 240 characters.");

  const entity = sampleEntities.find(item => item.key === entityKey);
  if (!entity) throw new RangeError("Choose a supported sample client.");
  const comparison = buildComparison(metricKey, observations);
  const series = comparison.series.find(item => item.entityName === entity.name);
  if (!series) throw new Error("No comparable sample series is available for this client and metric.");

  const complete = series.complete;
  const finding = complete
    ? entity.name + " recorded " + series.baselineValue.toLocaleString("en-IN") + " to " + series.latestValue.toLocaleString("en-IN") + " " + comparison.unit + " across the two supplied sample periods. This is descriptive movement in fictional observations, not proof of what caused it."
    : entity.name + " has only one accepted period for " + comparison.metricLabel.toLowerCase() + ". A period-to-period change cannot be calculated without inventing missing evidence.";

  const nextStep = complete
    ? "Inspect the underlying source export, confirm that the reporting windows and measurement scope match, then test the content-format hypothesis with a longer authorized dataset."
    : "Obtain and validate the missing reporting period for this metric. Do not replace the missing value with zero or compare this incomplete series as if it were complete.";

  return {
    question: normalizedQuestion,
    entityName: entity.name,
    metricKey,
    metricLabel: comparison.metricLabel,
    unit: comparison.unit,
    periods: comparison.periods,
    baselineValue: series.baselineValue,
    latestValue: series.latestValue,
    change: series.change,
    changePercent: series.changePercent,
    complete,
    finding,
    nextStep,
    limitations: "Evidence boundary: all observations are synthetic_demo_only. Source authenticity, usage rights, statistical representativeness and causality are not established. This preview cannot be approved or delivered to a client."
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


const signalDirections = new Set(["either", "increase", "decrease"]);

export function buildSignalWatch({
  entityKey = "all",
  metricKey = "post_views",
  thresholdPercent = 10,
  direction = "either"
} = {}, observations = sampleRows) {
  const threshold = Number(thresholdPercent);
  if (!Number.isFinite(threshold) || threshold <= 0 || threshold > 500) {
    throw new RangeError("Signal threshold must be greater than 0 and no more than 500 percent.");
  }
  if (!signalDirections.has(direction)) {
    throw new RangeError("Choose either, increase or decrease as the signal direction.");
  }
  if (entityKey !== "all" && !sampleEntities.some(entity => entity.key === entityKey)) {
    throw new RangeError("Choose a supported sample entity or all entities.");
  }

  const comparison = buildComparison(metricKey, observations);
  const selected = entityKey === "all"
    ? comparison.series
    : comparison.series.filter(item => sampleEntities.find(entity => entity.name === item.entityName)?.key === entityKey);

  const results = selected.map(series => {
    let status = "within-threshold";
    let reason = "Observed movement did not cross the configured rule threshold.";
    if (!series.complete) {
      status = "insufficient-data";
      reason = "At least one reporting period is missing; no movement alert can be evaluated.";
    } else if (series.changePercent === null) {
      status = "not-evaluable";
      reason = "Percentage movement is undefined for a zero baseline.";
    } else {
      const matchesDirection = direction === "either"
        || (direction === "increase" && series.changePercent > 0)
        || (direction === "decrease" && series.changePercent < 0);
      if (matchesDirection && Math.abs(series.changePercent) >= threshold) {
        status = "triggered";
        reason = "Observed movement crossed the configured threshold. Verify source and scope before acting.";
      }
    }
    return {
      entityName: series.entityName,
      baselineValue: series.baselineValue,
      latestValue: series.latestValue,
      change: series.change,
      changePercent: series.changePercent,
      complete: series.complete,
      status,
      reason
    };
  });

  return {
    metricKey: comparison.metricKey,
    metricLabel: comparison.metricLabel,
    unit: comparison.unit,
    entityKey,
    thresholdPercent: threshold,
    direction,
    periods: comparison.periods,
    total: results.length,
    triggered: results.filter(item => item.status === "triggered").length,
    insufficient: results.filter(item => item.status === "insufficient-data" || item.status === "not-evaluable").length,
    results
  };
}

export function serializeSignalWatchCsv(watch, reviewStates = {}) {
  if (!watch || !Array.isArray(watch.results) || !Number.isFinite(watch.thresholdPercent)) {
    throw new TypeError("A completed signal-watch result is required for CSV export.");
  }
  const columns = [
    "entity", "metric", "unit", "baseline_period_start", "baseline_period_end",
    "baseline_value", "latest_period_start", "latest_period_end", "latest_value",
    "change", "change_percent", "threshold_percent", "direction", "watch_status",
    "review_status", "evidence_scope"
  ];
  const quote = value => {
    const text = String(value ?? "");
    return /[",\\n\\r]/.test(text) ? '"' + text.replace(/"/g, '""') + '"' : text;
  };
  const rows = watch.results.map(item => [
    item.entityName, watch.metricKey, watch.unit,
    watch.periods[0].start, watch.periods[0].end, item.baselineValue,
    watch.periods[1].start, watch.periods[1].end, item.latestValue,
    item.change, item.changePercent === null ? "" : item.changePercent.toFixed(1),
    watch.thresholdPercent, watch.direction, item.status,
    reviewStates[item.entityName] ? "reviewed-in-this-session" : "not-reviewed",
    "synthetic_demo_only"
  ]);
  return [columns.join(","), ...rows.map(row => row.map(quote).join(","))].join("\\r\\n") + "\\r\\n";
}

function escapeMarkdownText(value) {
  const markdownMeta = new Set(["\\", String.fromCharCode(96), "*", "_", "{", "}", "[", "]", "(", ")", "#", "+", "!", "|", ">"]);
  return [...String(value ?? "").replace(/\s+/g, " ").trim()]
    .map(character => markdownMeta.has(character) ? "\\" + character : character)
    .join("");
}

export function formatDecisionBriefMarkdown(result) {
  if (!result || typeof result !== "object" || typeof result.question !== "string"
    || typeof result.entityName !== "string" || typeof result.metricLabel !== "string"
    || !Array.isArray(result.periods) || result.periods.length !== 2) {
    throw new TypeError("A generated decision brief is required for Markdown export.");
  }
  const unit = escapeMarkdownText(result.unit);
  const value = item => item === null || item === undefined
    ? "Unavailable"
    : Number(item).toLocaleString("en-IN") + " " + unit;
  const change = result.change === null || result.change === undefined
    ? "Unavailable"
    : (result.change > 0 ? "+" : "") + Number(result.change).toLocaleString("en-IN") + " " + unit
      + (result.changePercent === null || result.changePercent === undefined
        ? ""
        : " (" + (result.changePercent > 0 ? "+" : "") + Number(result.changePercent).toFixed(1) + "%)");
  return [
    "# Social Intelligence Lab — Decision Evidence Brief",
    "",
    "> **SYNTHETIC DEMO — NOT CLIENT EVIDENCE — NOT DELIVERABLE**",
    "",
    "## Decision question",
    "",
    escapeMarkdownText(result.question),
    "",
    "## Scope",
    "",
    "- Entity: " + escapeMarkdownText(result.entityName),
    "- Platform: Instagram",
    "- Metric: " + escapeMarkdownText(result.metricLabel),
    "- Baseline period: " + escapeMarkdownText(result.periods[0].start) + " to " + escapeMarkdownText(result.periods[0].end),
    "- Latest period: " + escapeMarkdownText(result.periods[1].start) + " to " + escapeMarkdownText(result.periods[1].end),
    "- Data scope: synthetic_demo_only",
    "",
    "## Observed values",
    "",
    "- Baseline: " + value(result.baselineValue),
    "- Latest: " + value(result.latestValue),
    "- Observed change: " + change,
    "- Period completeness: " + (result.complete ? "2 / 2 periods" : "1 / 2 periods"),
    "",
    "## What the data says",
    "",
    escapeMarkdownText(result.finding),
    "",
    "## Suggested next step",
    "",
    escapeMarkdownText(result.nextStep),
    "",
    "## Limitations and evidence boundary",
    "",
    escapeMarkdownText(result.limitations),
    "",
    "No analyst approval, reviewer identity, snapshot digest, or client-delivery event is created by this public demo.",
    ""
  ].join("\n");
}
