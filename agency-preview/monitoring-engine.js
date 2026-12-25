const ALLOWED_RIGHTS = new Set(["authorized", "customer_owned"]);
const BLOCKED_FLAGS = new Set([
  "policy_hold", "unverified_source", "source_unavailable", "invalid_metric",
  "incomplete_record", "expired_source", "rights_expired", "synthetic"
]);

function finiteNonNegative(value) {
  if (typeof value !== "number" && typeof value !== "string") return null;
  if (typeof value === "string" && value.trim() === "") return null;
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 ? number : null;
}

function validIsoDate(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value + "T00:00:00.000Z");
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function parseFlags(value) {
  if (typeof value === "string") {
    try { value = JSON.parse(value); } catch { return new Set([value.trim().toLowerCase()]); }
  }
  if (Array.isArray(value)) return new Set(value.map(item => String(item).trim().toLowerCase()));
  if (value && typeof value === "object") {
    return new Set(Object.entries(value)
      .filter(([, enabled]) => enabled === true)
      .map(([key]) => key.toLowerCase()));
  }
  return new Set();
}

function canonicalDimensions(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return "{}";
  const sort = input => {
    if (Array.isArray(input)) return input.map(sort);
    if (input && typeof input === "object") {
      return Object.fromEntries(Object.keys(input).sort().map(key => [key, sort(input[key])]));
    }
    return input;
  };
  return JSON.stringify(sort(value));
}

function median(values) {
  const ordered = [...values].sort((a, b) => a - b);
  if (!ordered.length) return null;
  const middle = Math.floor(ordered.length / 2);
  return ordered.length % 2
    ? ordered[middle]
    : (ordered[middle - 1] + ordered[middle]) / 2;
}

export function validateMonitoringRule(input = {}) {
  const datasetId = String(input.dataset_id ?? input.datasetId ?? "").trim();
  const metricKey = String(input.metric_key ?? input.metricKey ?? "").trim();
  const thresholdInput = input.threshold_percent ?? input.thresholdPercent;
  const baselineInput = input.baseline_periods ?? input.baselinePeriods ?? 3;
  const sampleSizeInput = input.minimum_sample_size ?? input.minimumSampleSize ?? 1;
  const direction = String(input.direction ?? "either");
  const cadence = String(input.cadence ?? "manual");
  const entityFilter = String(input.entity_filter ?? input.entityFilter ?? "").trim();

  for (const [name, value] of [
    ["movement threshold", thresholdInput],
    ["baseline periods", baselineInput],
    ["minimum sample size", sampleSizeInput]
  ]) {
    if ((typeof value !== "number" && typeof value !== "string")
        || (typeof value === "string" && value.trim() === "")) {
      throw new TypeError(name + " must be numeric.");
    }
  }
  const threshold = Number(thresholdInput);
  const baselinePeriods = Number(baselineInput);
  const minimumSampleSize = Number(sampleSizeInput);

  if (!["manual", "daily", "weekly"].includes(cadence)) {
    throw new TypeError("Choose manual, daily or weekly monitoring cadence.");
  }
  if (input.enabled !== undefined && typeof input.enabled !== "boolean") {
    throw new TypeError("Monitoring enabled must be a boolean.");
  }
  if (!datasetId) throw new TypeError("Select a dataset for this monitoring rule.");
  if (!metricKey) throw new TypeError("Select a metric for this monitoring rule.");
  if (!Number.isFinite(threshold) || threshold <= 0 || threshold > 500) {
    throw new RangeError("The movement threshold must be greater than 0 and no more than 500 percent.");
  }
  if (!["either", "increase", "decrease"].includes(direction)) {
    throw new TypeError("Choose increase, decrease or either direction.");
  }
  if (!Number.isInteger(baselinePeriods) || baselinePeriods < 2 || baselinePeriods > 6) {
    throw new RangeError("Baseline periods must be a whole number from 2 to 6.");
  }
  if (!Number.isInteger(minimumSampleSize) || minimumSampleSize < 1 || minimumSampleSize > 1000000) {
    throw new RangeError("Minimum sample size must be a whole number from 1 to 1,000,000.");
  }
  if (entityFilter.length > 120) throw new RangeError("Entity filter must be 120 characters or fewer.");

  return {
    dataset_id: datasetId,
    metric_key: metricKey,
    threshold_percent: threshold,
    direction,
    baseline_periods: baselinePeriods,
    minimum_sample_size: minimumSampleSize,
    entity_filter: entityFilter,
    enabled: input.enabled !== false,
    cadence
  };
}

function parsePermittedUses(value) {
  if (typeof value === "string") {
    try { value = JSON.parse(value); } catch { value = [value]; }
  }
  if (Array.isArray(value)) return new Set(value.map(item => String(item).trim().toLowerCase()));
  return new Set();
}

function isEligibleRecord(row, nowMs, { allowStagingFixtures = false } = {}) {
  if (!row || row.raw_content_retained === true) return false;
  const sourceReference = String(row.source_reference ?? "");
  if (row.data_scope === "synthetic_demo_only" ||
      sourceReference.startsWith("SYNTHETIC-DEMO-NOT-REAL") ||
      (sourceReference.startsWith("SIL-STAGING-FIXTURE-NOT-REAL") && !allowStagingFixtures)) return false;
  if (!ALLOWED_RIGHTS.has(String(row.rights_status ?? "").toLowerCase())) return false;
  const permittedUses = parsePermittedUses(row.permitted_uses);
  if (!permittedUses.has("internal_analysis") &&
      !permittedUses.has("monitoring") &&
      !permittedUses.has("trend_monitoring")) return false;
  const flags = parseFlags(row.quality_flags);
  if ([...flags].some(flag => BLOCKED_FLAGS.has(flag))) return false;
  if (row.expires_at) {
    const expiry = Date.parse(row.expires_at);
    if (Number.isNaN(expiry) || expiry <= nowMs) return false;
  }
  return true;
}

function makeSeriesKey(row) {
  return [
    row.entity_type,
    row.entity_key || row.entity_name,
    row.platform,
    row.metric_key,
    row.metric_unit,
    row.data_scope,
    row.collection_method,
    canonicalDimensions(row.dimensions)
  ].map(value => String(value ?? "").trim()).join("\\u001f");
}

/**
 * Evaluate a persisted rule over authorized aggregate records.
 * Comparisons are partitioned by entity, platform, unit, scope, method and dimensions.
 * Each series uses the median of the immediately preceding N periods as its baseline.
 */
export function evaluateMonitoringRule({ rule: rawRule, rows = [], now = new Date(), allowStagingFixtures = false } = {}) {
  if (!Array.isArray(rows)) throw new TypeError("Monitoring observations must be an array.");
  if (!(now instanceof Date) || Number.isNaN(now.getTime())) {
    throw new TypeError("Monitoring evaluation requires a valid clock.");
  }
  const rule = validateMonitoringRule(rawRule);
  const nowMs = now.getTime();
  const groups = new Map();
  let excludedRows = 0;
  let invalidRows = 0;

  for (const row of rows) {
    if (String(row?.dataset_id ?? "") !== rule.dataset_id) continue;
    if (String(row?.metric_key ?? "") !== rule.metric_key) continue;
    if (!isEligibleRecord(row, nowMs, { allowStagingFixtures })) {
      excludedRows += 1;
      continue;
    }
    const value = finiteNonNegative(row.metric_value);
    const periodStart = String(row.period_start ?? "");
    const periodEnd = String(row.period_end ?? "");
    const identity = String(row.entity_key || row.entity_name || "").trim();
    if (value === null || !validIsoDate(periodStart) || !validIsoDate(periodEnd)
      || periodEnd < periodStart || !identity || !row.platform || !row.metric_unit
      || !row.data_scope || !row.collection_method) {
      invalidRows += 1;
      continue;
    }
    if (rule.entity_filter && identity.toLowerCase() !== rule.entity_filter.toLowerCase()
      && String(row.entity_name ?? "").toLowerCase() !== rule.entity_filter.toLowerCase()) continue;

    const key = makeSeriesKey(row);
    if (!groups.has(key)) groups.set(key, { key, rows: [], identity, entityName: row.entity_name || identity,
      entityType: row.entity_type || "other", entityKey: row.entity_key || identity,
      platform: row.platform, metricUnit: row.metric_unit, dataScope: row.data_scope,
      collectionMethod: row.collection_method, dimensions: canonicalDimensions(row.dimensions),
      metricKey: row.metric_key });
    groups.get(key).rows.push({ value, periodStart, periodEnd, sampleSize: finiteNonNegative(row.sample_size) });
  }

  const series = [];
  for (const group of groups.values()) {
    const byPeriod = new Map();
    for (const row of group.rows) {
      const periodKey = row.periodStart + "\\u001f" + row.periodEnd;
      if (!byPeriod.has(periodKey)) byPeriod.set(periodKey, []);
      byPeriod.get(periodKey).push(row);
    }
    const periods = [...byPeriod.entries()].map(([periodKey, values]) => {
      const [start, end] = periodKey.split("\\u001f");
      const sampleSizes = values.map(item => item.sampleSize);
      return {
        start, end,
        value: values.reduce((sum, item) => sum + item.value, 0) / values.length,
        rowCount: values.length,
        sampleSize: sampleSizes.every(item => item !== null) ? Math.min(...sampleSizes) : null
      };
    }).sort((a, b) => a.end.localeCompare(b.end) || a.start.localeCompare(b.start));

    if (periods.length < rule.baseline_periods + 1) {
      series.push({
        ...group, status: "insufficient_data", periodsAvailable: periods.length,
        requiredPeriods: rule.baseline_periods + 1, baselineValue: null, latestValue: null,
        changePercent: null, confidence: "insufficient", reason: "Not enough comparable periods for the configured baseline."
      });
      continue;
    }

    const latest = periods.at(-1);
    const baselinePeriods = periods.slice(-(rule.baseline_periods + 1), -1);
    const baseline = median(baselinePeriods.map(item => item.value));
    const sampleComplete = [latest, ...baselinePeriods].every(item =>
      item.sampleSize !== null && item.sampleSize >= rule.minimum_sample_size
    );
    if (baseline === null || baseline === 0) {
      series.push({
        ...group, status: "not_evaluable", periodsAvailable: periods.length,
        requiredPeriods: rule.baseline_periods + 1, baselineValue: baseline, latestValue: latest.value,
        changePercent: null, confidence: sampleComplete ? "limited" : "insufficient",
        latestPeriod: { start: latest.start, end: latest.end },
        reason: "Percentage movement cannot be calculated from a zero or unavailable baseline."
      });
      continue;
    }
    if (!sampleComplete) {
      series.push({
        ...group, status: "insufficient_sample", periodsAvailable: periods.length,
        requiredPeriods: rule.baseline_periods + 1, baselineValue: baseline, latestValue: latest.value,
        changePercent: Number((((latest.value - baseline) / baseline) * 100).toFixed(2)),
        confidence: "insufficient",
        latestPeriod: { start: latest.start, end: latest.end },
        reason: "At least one baseline or latest period is missing the configured minimum sample size."
      });
      continue;
    }

    const changePercent = Number((((latest.value - baseline) / baseline) * 100).toFixed(2));
    const directionMatches = rule.direction === "either"
      || (rule.direction === "increase" && changePercent > 0)
      || (rule.direction === "decrease" && changePercent < 0);
    const triggered = directionMatches && Math.abs(changePercent) >= rule.threshold_percent;
    const magnitude = Math.abs(changePercent) / rule.threshold_percent;
    series.push({
      ...group,
      status: triggered ? "triggered" : "within_threshold",
      periodsAvailable: periods.length,
      requiredPeriods: rule.baseline_periods + 1,
      baselineValue: Number(baseline.toFixed(4)),
      latestValue: Number(latest.value.toFixed(4)),
      changeAbsolute: Number((latest.value - baseline).toFixed(4)),
      changePercent,
      baselinePeriods: baselinePeriods.map(item => ({ start: item.start, end: item.end, value: item.value, sampleSize: item.sampleSize })),
      latestPeriod: { start: latest.start, end: latest.end },
      confidence: "supported_for_review",
      signalBand: magnitude >= 2 ? "large_movement" : "threshold_crossed",
      severity: magnitude >= 2 ? "high" : magnitude >= 1.5 ? "medium" : "low",
      impactAssessment: "not_assessed",
      thresholdMultiple: Number(magnitude.toFixed(2)),
      reason: triggered
        ? "The latest comparable period crossed the configured movement threshold. Verify provenance and context before acting."
        : "The latest comparable period did not cross the configured threshold."
    });
  }

  const results = series.sort((a, b) =>
    a.entityName.localeCompare(b.entityName) || a.platform.localeCompare(b.platform)
  );
  return {
    rule,
    evaluatedAt: now.toISOString(),
    totalSeries: results.length,
    triggered: results.filter(item => item.status === "triggered").length,
    insufficient: results.filter(item => ["insufficient_data", "insufficient_sample", "not_evaluable"].includes(item.status)).length,
    excludedRows,
    invalidRows,
    alerts: results.filter(item => item.status === "triggered"),
    series: results
  };
}

/**
 * Resolve an assignment only against members returned for the current workspace.
 * Callers must obtain this list through the authenticated, tenant-scoped query.
 */
export function validateMonitoringAssignment(input = {}, members = []) {
  const subject = String(input.assignedSubject ?? "").trim();
  if (!subject || subject.length > 256) throw new TypeError("Select a valid workspace analyst");
  const member = members.find(item => String(item?.user_subject ?? "") === subject);
  if (!member) throw new TypeError("The selected analyst is not a member of this workspace");
  return {
    assignedSubject: subject,
    assignedRole: String(member.member_role ?? "member").slice(0, 64)
  };
}

/**
 * Rebuild each alert's latest workflow state from append-only audit events.
 */
export function latestMonitoringAlertState(events = []) {
  if (!Array.isArray(events)) throw new TypeError("monitoring events must be an array");
  const detections = new Map();
  const latestStatus = new Map();
  const latestAssignment = new Map();
  const latestOutcome = new Map();
  const ordered = [...events].sort((a, b) =>
    String(b?.occurred_at ?? "").localeCompare(String(a?.occurred_at ?? "")) ||
    String(b?.audit_event_id ?? "").localeCompare(String(a?.audit_event_id ?? ""))
  );
  for (const event of ordered) {
    if (event?.target_type !== "monitoring_alert" || !event?.target_id) continue;
    const id = String(event.target_id);
    if (event.action === "monitoring.alert.detected" && !detections.has(id)) detections.set(id, event);
    if (["monitoring.alert.reviewed", "monitoring.alert.resolved"].includes(event.action) && !latestStatus.has(id)) {
      latestStatus.set(id, event);
    }
    if (event.action === "monitoring.alert.assigned" && !latestAssignment.has(id)) latestAssignment.set(id, event);
    if (event.action === "monitoring.alert.outcome_recorded" && !latestOutcome.has(id)) latestOutcome.set(id, event);
  }
  return [...detections.entries()].map(([id, event]) => {
    const statusEvent = latestStatus.get(id) || null;
    return {
      id, event, statusEvent,
      assignmentEvent: latestAssignment.get(id) || null,
      outcomeEvent: latestOutcome.get(id) || null,
      status: statusEvent?.action === "monitoring.alert.resolved" ? "resolved" : statusEvent ? "reviewed" : "open"
    };
  }).sort((a, b) => String(b.event?.occurred_at ?? "").localeCompare(String(a.event?.occurred_at ?? "")));
}
