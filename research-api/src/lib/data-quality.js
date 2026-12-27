const HOUR_MS = 60 * 60 * 1000;

const BLOCKING_FLAGS = new Set([
  "synthetic",
  "synthetic_demo_only",
  "policy_hold",
  "unverified_source",
  "source_unavailable",
  "invalid_period",
  "invalid_metric",
  "incomplete_record",
  "raw_content_persisted",
]);

function toDate(value) {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function enabledFlags(value) {
  if (typeof value === "string") {
    try { value = JSON.parse(value); } catch { return [value.toLowerCase()]; }
  }
  if (Array.isArray(value)) return value.map((flag) => String(flag).trim().toLowerCase());
  if (value && typeof value === "object") {
    return Object.entries(value)
      .filter(([, enabled]) => enabled === true)
      .map(([flag]) => flag.toLowerCase());
  }
  return [];
}

export function classifyFreshness(observedAt, now = new Date()) {
  const observed = toDate(observedAt);
  if (!observed || !(now instanceof Date) || Number.isNaN(now.getTime())) {
    return { status: "unknown", age_hours: null };
  }
  const signedAgeHours = (now.getTime() - observed.getTime()) / HOUR_MS;
  if (signedAgeHours < -(5 / 60)) {
    return { status: "future", age_hours: Number(signedAgeHours.toFixed(2)) };
  }
  const ageHours = Math.max(0, signedAgeHours);
  const status = ageHours <= 6 ? "fresh"
    : ageHours <= 24 ? "recent"
      : ageHours <= 48 ? "stale"
        : "outdated";
  return { status, age_hours: Number(ageHours.toFixed(2)) };
}

/**
 * Transparent quality assessment for a single aggregate observation.
 * Labels are operational review states, not calibrated probabilities.
 */
export function assessObservationQuality(observation, source, now = new Date()) {
  const flags = enabledFlags(observation?.quality_flags_json ?? observation?.quality_flags);
  const blocking = flags.filter((flag) => BLOCKING_FLAGS.has(flag));
  const freshness = classifyFreshness(observation?.observed_at, now);
  const sampleSize = observation?.sample_size == null ? null : Number(observation.sample_size);
  const permitted = source?.enabled === true &&
    source?.policy_acknowledged === true &&
    source?.policy_status === "reviewed_public_api_aggregate_only" &&
    Boolean(source?.policy_reviewed_on);

  const reasons = [];
  if (!permitted) reasons.push("source_not_authorized_or_enabled");
  if (blocking.length) reasons.push(...blocking);
  if (freshness.status === "unknown") reasons.push("observation_time_unknown");
  if (freshness.status === "future") reasons.push("observation_time_in_future");
  if (freshness.status === "stale" || freshness.status === "outdated") reasons.push("observation_is_not_fresh");
  if (sampleSize === null) reasons.push("sample_size_not_reported");
  else if (!Number.isSafeInteger(sampleSize) || sampleSize < 30) reasons.push("sample_below_review_floor");
  if (/sample|partial|estimate|unknown|not_platform_total/i.test(String(observation?.data_scope || ""))) {
    reasons.push("sampled_or_non_total_scope");
  }

  const status = !permitted || blocking.length
    ? "blocked"
    : freshness.status === "unknown" || freshness.status === "future" || freshness.status === "outdated" || sampleSize === null ||
      !Number.isSafeInteger(sampleSize) || sampleSize < 30 || flags.length > 0
      ? "limited"
      : "usable";

  return {
    status,
    freshness,
    sample_size: Number.isSafeInteger(sampleSize) && sampleSize >= 0 ? sampleSize : null,
    quality_flags: [...new Set(flags)].sort(),
    reasons: [...new Set(reasons)],
    confidence_is_calibrated: false,
  };
}

export function assessSourceFreshness(source, latestObservationAt, observationCount, latestRun, now = new Date()) {
  const freshness = classifyFreshness(latestObservationAt, now);
  const authorized = source?.policy_acknowledged === true &&
    source?.policy_status === "reviewed_public_api_aggregate_only" &&
    Boolean(source?.policy_reviewed_on);
  let status = "not_configured";
  if (!authorized) status = "policy_review_required";
  else if (!source?.enabled) status = "disabled";
  else if (!observationCount) status = latestRun?.status === "failed" ? "collection_failing" : "awaiting_first_observation";
  else if (freshness.status === "future") status = "invalid_timestamp";
  else if (freshness.status === "outdated" || freshness.status === "unknown") status = "stale";
  else if (latestRun?.status === "failed") status = "degraded";
  else status = "healthy";

  return {
    status,
    authorized,
    freshness,
    observation_count_14d: Number(observationCount || 0),
    latest_run_status: latestRun?.status || null,
    latest_run_at: latestRun?.started_at || null,
    last_error_code: latestRun?.error_code || null,
  };
}
