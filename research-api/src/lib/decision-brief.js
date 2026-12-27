import { generateInsights } from "./intelligence-engine.js";

const DAY_MS = 24 * 60 * 60 * 1000;

function median(values) {
  const sorted = values.map(Number).filter(Number.isFinite).sort((a, b) => a - b);
  if (!sorted.length) return null;
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function safeDate(value) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function describeMetric(metricKey) {
  const labels = {
    mastodon_tag_uses: "Tag usage",
    mastodon_tag_accounts: "Accounts using tag",
    bluesky_search_indexed_hit_sample_count: "Indexed search-result sample",
    bluesky_search_unique_author_sample_count: "Distinct-author sample",
  };
  return labels[metricKey] || String(metricKey || "Observed metric").replaceAll("_", " ");
}

/**
 * Builds source-specific, conservative signals. Series are never pooled across
 * sources, metrics, units, segments or data scopes.
 */
export function buildBriefSignals(observations, now = new Date()) {
  const groups = new Map();
  for (const row of observations || []) {
    const key = [row.source_id, row.segment_key, row.metric_key, row.unit, row.data_scope].join("\u001f");
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  }

  const signals = [];
  for (const rows of groups.values()) {
    rows.sort((a, b) => String(a.period_start).localeCompare(String(b.period_start)));
    if (rows.length < 4) continue;

    const latest = rows[rows.length - 1];
    const observedAt = safeDate(latest.observed_at);
    if (!observedAt || now.getTime() - observedAt.getTime() > 48 * 60 * 60 * 1000) continue;

    const baselineRows = rows.slice(Math.max(0, rows.length - 8), -1);
    if (baselineRows.length < 3) continue;

    const baseline = median(baselineRows.map((row) => row.metric_value));
    const current = Number(latest.metric_value);
    const sampleSize = latest.sample_size == null ? null : Number(latest.sample_size);
    if (baseline == null || baseline <= 0 || !Number.isFinite(current)) continue;
    if (sampleSize != null && sampleSize < 20) continue;

    const changeRatio = (current - baseline) / baseline;
    if (Math.abs(changeRatio) < 0.30) continue;

    const periods = rows.length;
    const freshHours = Math.max(0, (now.getTime() - observedAt.getTime()) / (60 * 60 * 1000));
    const components = {
      freshness: freshHours <= 24 ? "strong" : "acceptable",
      baseline: baselineRows.length >= 6 ? "strong" : "limited",
      sample: sampleSize == null ? "not reported" : sampleSize >= 100 ? "strong" : "limited",
      independent_sources: "not assessed",
      representativeness: "not established",
    };
    const grade = baselineRows.length >= 6 && sampleSize != null && sampleSize >= 100 && freshHours <= 24
      ? "suggestive"
      : "exploratory";

    signals.push({
      signal_id: [latest.source_id, latest.segment_key, latest.metric_key, latest.period_start].join(":"),
      platform: latest.platform,
      source_id: latest.source_id,
      segment_label: latest.segment_label,
      metric_key: latest.metric_key,
      metric_label: describeMetric(latest.metric_key),
      current_value: current,
      baseline_median: baseline,
      change_ratio: changeRatio,
      direction: changeRatio > 0 ? "increased" : "decreased",
      unit: latest.unit,
      period_start: latest.period_start,
      period_end: latest.period_end,
      observed_at: latest.observed_at,
      sample_size: sampleSize,
      baseline_periods: baselineRows.length,
      total_periods: periods,
      data_scope: latest.data_scope,
      confidence_grade: grade,
      evidence_components: components,
      source_endpoint: latest.source_endpoint,
      terms_url: latest.terms_url,
      quality_flags: latest.quality_flags_json || {},
      interpretation: `${describeMetric(latest.metric_key)} for ${latest.segment_label} ${changeRatio > 0 ? "increased" : "decreased"} ${Math.abs(changeRatio * 100).toFixed(0)}% versus its recent same-source median. This describes the observed sample only; it does not establish a market-wide change or explain its cause.`,
      recommended_action: "Check whether the movement persists in the next collection and seek independent customer or market evidence before changing a product or marketing decision.",
    });
  }

  return signals.sort((a, b) => Math.abs(b.change_ratio) - Math.abs(a.change_ratio)).slice(0, 8);
}

export function buildDecisionBrief({ sources = [], runs = [], observations = [], now = new Date() }) {
  const signals = buildBriefSignals(observations, now);
  const insights = generateInsights(observations, {}, now);
  const activeSources = sources.filter((source) => source.enabled === true && source.policy_acknowledged === true && source.policy_reviewed_on && source.policy_status === "reviewed_public_api_aggregate_only");
  const latestObservation = observations.reduce((latest, row) => {
    if (!latest || String(row.observed_at) > String(latest.observed_at)) return row;
    return latest;
  }, null);
  const runMap = new Map(runs.map((run) => [run.source_id, run]));
  const sourceHealth = sources.map((source) => ({
    source_id: source.source_id,
    platform: source.platform,
    enabled: source.enabled,
    policy_status: source.policy_status,
    policy_reviewed_on: source.policy_reviewed_on,
    retention_days: source.retention_days,
    latest_run: runMap.get(source.source_id) || null,
    observations_14d: observations.filter((row) => row.source_id === source.source_id).length,
  }));

  let state = "building_baseline";
  let headline = "Your intelligence baseline is being built.";
  let summary = "No decision-grade change is available yet. The system needs repeated observations before it can distinguish a meaningful movement from a one-day fluctuation.";
  if (signals.length || insights.length) {
    state = "signals_available";
    headline = insights.length
      ? `${insights.length} evidence-linked intelligence insight${insights.length === 1 ? "" : "s"} available in the observed source samples.`
      : `${signals.length} evidence-backed movement${signals.length === 1 ? "" : "s"} detected in the observed sample.`;
    summary = "These are source-specific changes against recent same-source baselines. They are leads for investigation, not proof of market-wide demand or causation.";
  } else if (observations.length) {
    state = "no_material_shift";
    headline = "No material shift passed the current evidence thresholds.";
    summary = "Observations are available, but none currently meet the freshness, sample and baseline requirements for a signal. A quiet brief is preferable to manufacturing urgency.";
  }

  return {
    release: "3.0.0",
    generated_at: now.toISOString(),
    state,
    headline,
    summary,
    scope: "Mastodon public tag-trend aggregates and Bluesky public-search aggregates only",
    evidence_window_days: 14,
    observation_count: observations.length,
    active_source_count: activeSources.length,
    latest_observation_at: latestObservation?.observed_at || null,
    signals,
    insights,
    sources: sourceHealth,
    recent_runs: runs,
    methodology: {
      baseline: "Median of up to the seven preceding same-series daily observations; at least three baseline periods required.",
      movement_threshold: "Absolute change of at least 30% from the recent median.",
      sample_floor: "Where reported, sample size must be at least 20.",
      freshness: "Latest observation must be no older than 48 hours.",
      comparability: "No pooling across platforms, sources, metrics, units, segments or data scopes.",
      confidence: "Exploratory or suggestive evidence grades; not calibrated probabilities.",
      v1_intelligence_engine: "Evidence-linked insight cards use at least four distinct periods and a 20% movement threshold against the median of up to three prior periods. Moderate confidence requires a reported sample size of at least 30 and no quality flags; this is not calibrated probability or market-wide proof.",
    },
    limitations: [
      "Public search and tag-trend samples are not representative of all platform activity or the general population.",
      "A change in a search sample is not equivalent to a change in total demand, sentiment or market size.",
      "The available collectors do not establish willingness to pay, purchase intent or cause.",
      "Independent-source confirmation is not currently assessed by this first release.",
    ],
  };
}