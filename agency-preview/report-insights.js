const present = value => value !== null && value !== undefined && String(value).trim() !== "";
const pct = (count, total) => total ? Math.round(count / total * 1000) / 10 : null;
const validSampleSize = value => {
  if (typeof value !== "number" && typeof value !== "string") return false;
  if (typeof value === "string" && !value.trim()) return false;
  const number = Number(value);
  return Number.isSafeInteger(number) && number > 0;
};

export function buildReportInsights({
  rows = [], monthBuckets = [], metricDefinitions = [], truncated = false,
  expectedPeriodStart = "", expectedPeriodEnd = ""
} = {}) {
  const periodStart = String(expectedPeriodStart ?? "").trim();
  const periodEnd = String(expectedPeriodEnd ?? "").trim();
  if (Boolean(periodStart) !== Boolean(periodEnd)) {
    throw new TypeError("Both expected reporting-period dates are required.");
  }
  if (periodStart && (!/^\d{4}-\d{2}-\d{2}$/.test(periodStart) ||
      !/^\d{4}-\d{2}-\d{2}$/.test(periodEnd) ||
      !Number.isFinite(Date.parse(periodStart + "T00:00:00.000Z")) ||
      !Number.isFinite(Date.parse(periodEnd + "T00:00:00.000Z")) ||
      new Date(periodStart + "T00:00:00.000Z").toISOString().slice(0, 10) !== periodStart ||
      new Date(periodEnd + "T00:00:00.000Z").toISOString().slice(0, 10) !== periodEnd)) {
    throw new TypeError("Expected reporting-period dates must be real YYYY-MM-DD calendar dates.");
  }
  if (periodStart && periodStart > periodEnd) {
    throw new RangeError("The expected reporting-period end cannot precede its start.");
  }
  const expectedWindow = periodStart ? {
    firstMonth: periodStart.slice(0, 7),
    lastMonth: periodEnd.slice(0, 7)
  } : null;
  const data = Array.isArray(rows) ? rows : [];
  const total = data.length;
  const metricKeys = new Set(metricDefinitions.map(item => String(item?.metric_key || "")));
  const fields = [
    ["source_reference", "Source references", "Record-level reference to the supplied source"],
    ["sample_size", "Sample sizes", "Sample size recorded for the observation"],
    ["observed_at", "Observation timestamps", "When the metric was observed"],
    ["collected_at", "Collection timestamps", "When the record was collected"],
    ["rights_status", "Rights labels", "Rights or ownership label supplied with the record"],
    ["permitted_uses", "Permitted-use labels", "Declared permitted uses for the record"]
  ].map(([key, label, note]) => {
    const count = data.filter(row => key === "permitted_uses"
      ? Array.isArray(row[key]) && row[key].length > 0
      : key === "sample_size"
        ? validSampleSize(row[key])
        : present(row[key])).length;
    const invalid = key === "sample_size"
      ? data.filter(row => present(row[key]) && !validSampleSize(row[key])).length
      : 0;
    return { key, label, note, present: count, missing: total - count - invalid, invalid, percent: pct(count, total) };
  });
  const definitionCount = data.filter(row => metricKeys.has(String(row.metric_key || ""))).length;
  fields.push({
    key: "metric_definition", label: "Metric dictionary matches",
    note: "Observation metric key matched to a workspace definition",
    present: definitionCount, missing: total - definitionCount, percent: pct(definitionCount, total)
  });

  const platforms = new Set(data.map(row => String(row.platform || "Unspecified")));
  const entities = new Set(data.map(row => String(row.entity_type || "other") + ":" + String(row.entity_key || row.entity_name || "unknown")));
  const metricGroups = new Set(data.map(row => [row.platform, row.metric_key, row.metric_unit, row.data_scope, row.collection_method].map(v => String(v ?? "")).join("|")));
  const starts = data.map(row => String(row.period_start || "")).filter(value => /^\d{4}-\d{2}-\d{2}$/.test(value)).sort();
  const ends = data.map(row => String(row.period_end || "")).filter(value => /^\d{4}-\d{2}-\d{2}$/.test(value)).sort();
  const syntheticDemoRows = data.filter(row => row.data_scope === "synthetic_demo_only" || String(row.source_reference || "").startsWith("SYNTHETIC-DEMO-NOT-REAL")).length;
  const rawContentRetainedRows = data.filter(row => row.raw_content_retained === true).length;

  // Report review pages often start with normalized rows rather than pre-built
  // report HTML month buckets. Derive the exact same monthly grouping here so
  // findings are available in the interactive Evidence Graph as well.
  const effectiveMonthBuckets = Array.isArray(monthBuckets) && monthBuckets.length
    ? monthBuckets
    : (() => {
      const grouped = new Map();
      for (const row of data) {
        const month = String(row?.period_start || "").slice(0, 7);
        const valuePresent = present(row?.metric_value);
        const value = Number(row?.metric_value);
        if (!/^\\d{4}-(0[1-9]|1[0-2])$/.test(month) || !valuePresent || !Number.isFinite(value)) continue;
        const entityType = row.entity_type || "other";
        const entityKey = row.entity_key || row.entity_name || "unknown";
        const entityName = row.entity_name || row.entity_key || "Unknown entity";
        const key = [row.platform, row.metric_key, row.metric_unit, row.data_scope,
          row.collection_method, entityType, entityKey, month]
          .map(item => String(item ?? "")).join("|");
        if (!grouped.has(key)) grouped.set(key, {
          platform: row.platform, metric: row.metric_key, unit: row.metric_unit,
          scope: row.data_scope, method: row.collection_method,
          entityType, entityKey, entityName, month, count: 0, sum: 0
        });
        const bucket = grouped.get(key);
        bucket.count++;
        bucket.sum += value;
      }
      return Array.from(grouped.values());
    })();

  const series = new Map();
  for (const bucket of effectiveMonthBuckets) {
    if (!/^\d{4}-\d{2}$/.test(String(bucket.month || ""))) continue;
    const key = [bucket.platform, bucket.metric, bucket.unit, bucket.scope, bucket.method, bucket.entityType, bucket.entityKey].map(v => String(v ?? "")).join("|");
    if (!series.has(key)) series.set(key, []);
    series.get(key).push(bucket);
  }
  // Detect missing months over the requested report window when one is set.
  // Legacy reports without a window remain limited to their observed range.
  const periodGaps = [];
  for (const items of series.values()) {
    const observedMonths = Array.from(new Set(items
      .map(item => String(item.month || ""))
      .filter(month => /^\d{4}-(0[1-9]|1[0-2])$/.test(month))))
      .sort();
    if (!observedMonths.length || (observedMonths.length < 2 && !expectedWindow)) continue;
    const toIndex = month => {
      const [year, monthNumber] = month.split("-").map(Number);
      return year * 12 + monthNumber - 1;
    };
    const fromIndex = index => {
      const year = Math.floor(index / 12);
      const month = (index % 12) + 1;
      return String(year).padStart(4, "0") + "-" + String(month).padStart(2, "0");
    };
    const firstIndex = toIndex(expectedWindow?.firstMonth || observedMonths[0]);
    const lastIndex = toIndex(expectedWindow?.lastMonth || observedMonths[observedMonths.length - 1]);
    const observedIndexes = new Set(observedMonths.map(toIndex)
      .filter(index => index >= firstIndex && index <= lastIndex));
    const missingMonthCount = Math.max(0, lastIndex - firstIndex + 1 - observedIndexes.size);
    if (!missingMonthCount) continue;
    const missingMonths = [];
    for (let index = firstIndex; index <= lastIndex && missingMonths.length < 12; index++) {
      if (!observedIndexes.has(index)) missingMonths.push(fromIndex(index));
    }
    const first = items[0];
    periodGaps.push({
      platform: String(first.platform || "Unspecified"),
      metricKey: String(first.metric || "Unspecified"),
      unit: String(first.unit || ""),
      scope: String(first.scope || "Unspecified"),
      method: String(first.method || "Unspecified"),
      entityType: String(first.entityType || "other"),
      entityKey: String(first.entityKey || first.entityName || "unknown"),
      entityName: String(first.entityName || first.entityKey || "Unknown entity"),
      firstMonth: fromIndex(firstIndex),
      latestMonth: fromIndex(lastIndex),
      observedMonthCount: observedIndexes.size,
      missingMonthCount,
      missingMonths
    });
  }
  periodGaps.sort((a, b) =>
    b.missingMonthCount - a.missingMonthCount ||
    a.platform.localeCompare(b.platform) ||
    a.metricKey.localeCompare(b.metricKey)
  );

  const movements = Array.from(series.values()).filter(items => items.length >= 2).map(items => {
    items.sort((a, b) => String(a.month).localeCompare(String(b.month)));
    const first = items[0], last = items[items.length - 1];
    const startMean = Number(first.sum) / Number(first.count);
    const latestMean = Number(last.sum) / Number(last.count);
    const delta = latestMean - startMean;
    const points = items.slice(-12).map(bucket => ({
      month: String(bucket.month),
      mean: Number(bucket.sum) / Number(bucket.count),
      count: Number(bucket.count) || 0
    })).filter(point => Number.isFinite(point.mean) && point.count > 0);
    return {
      platform: String(last.platform || "Unspecified"),
      metricKey: String(last.metric || "Unspecified"),
      unit: String(last.unit || ""),
      scope: String(last.scope || "Unspecified"),
      method: String(last.method || "Unspecified"),
      entityType: String(last.entityType || "other"),
      entityKey: String(last.entityKey || last.entityName || "unknown"),
      entityName: String(last.entityName || last.entityKey || "Unknown entity"),
      firstMonth: String(first.month),
      latestMonth: String(last.month),
      startMean, latestMean, delta,
      direction: delta > 0 ? "increase" : delta < 0 ? "decrease" : "unchanged",
      percentChange: Number.isFinite(startMean) && startMean > 0 ? Math.round(delta / startMean * 1000) / 10 : null,
      startCount: Number(first.count) || 0,
      latestCount: Number(last.count) || 0,
      monthsObserved: items.length,
      points
    };
  }).filter(item => Number.isFinite(item.startMean) && Number.isFinite(item.latestMean))
    .sort((a, b) => b.latestMonth.localeCompare(a.latestMonth) || a.platform.localeCompare(b.platform) || a.metricKey.localeCompare(b.metricKey))
    .slice(0, 8);

  const warnings = [];
  const add = (severity, title, detail) => warnings.push({ severity, title, detail });
  if (syntheticDemoRows) add("hold", "Synthetic demo observations are included", "Remove fabricated demo rows before using this report as a client deliverable.");
  if (truncated) add("hold", "The report reached its observation review limit", "Only the first 10,000 matching observations are included in this report. Review the full dataset before drawing conclusions.");
  if (periodGaps.length) {
    const missingMonthCount = periodGaps.reduce((sum, item) => sum + item.missingMonthCount, 0);
    const examples = periodGaps.slice(0, 4).map(item =>
      item.entityName + " / " + item.metricKey + " / " + item.platform + ": " +
      item.missingMonths.join(", ") +
      (item.missingMonthCount > item.missingMonths.length ? " and additional gap(s)" : "")
    ).join("; ");
    add(
      "review",
      expectedWindow ? "Missing months inside requested reporting window" : "Missing months inside observed reporting ranges",
      periodGaps.length + " comparable monthly series contain " + missingMonthCount +
      " unobserved month(s) " + (expectedWindow ? "within the requested reporting window. " : "between their first and last supplied month. ") +
      examples + ". Confirm whether each gap is an absent export, an out-of-scope period or a period with no supplied observation. A gap is not zero activity."
    );
  }
  const sourceField = fields.find(item => item.key === "source_reference");
  const sampleField = fields.find(item => item.key === "sample_size");
  const rightsField = fields.find(item => item.key === "rights_status");
  const usesField = fields.find(item => item.key === "permitted_uses");
  const definitionField = fields.find(item => item.key === "metric_definition");
  if (rightsField.missing || usesField.missing) add("review", "Rights and permitted-use labels are incomplete", "Confirm data authorization and permitted client use for every affected record before sharing externally.");
  if (sourceField.missing) add("review", "Some records have no source reference", sourceField.missing + " of " + total + " records do not carry a source reference. Add export or source references where available.");
  if (definitionField.missing) add("review", "Some metric keys lack a dictionary match", definitionField.missing + " of " + total + " records do not match a metric definition in this workspace. Review their meaning and unit before comparison.");
  if (sampleField.missing) add("context", "Sample-size context is incomplete", sampleField.missing + " of " + total + " records have no sample-size value. Avoid treating the observed values as representative without supporting context.");
  if (sampleField.invalid) add("review", "Some sample-size values are invalid", sampleField.invalid + " records contain a zero, negative or non-numeric sample-size value. Correct the source metadata before using sample size to qualify comparisons.");
  if (rawContentRetainedRows) add("review", "Some records are marked as retaining raw content", rawContentRetainedRows + " records carry a raw-content-retained flag. Review retention and sharing permissions for these records.");
  if (!warnings.length) add("note", "No metadata gaps were detected in the checks shown", "Completeness checks do not establish source authenticity, rights validity, accuracy or representativeness.");

  const nextSteps = {
    "Synthetic demo observations are included": "Remove fabricated demo rows from the selected dataset, then rerun the report review.",
    "The report reached its observation review limit": "Narrow the reporting slice or split the review into complete, clearly scoped datasets before approval.",
    "Missing months inside observed reporting ranges": "Check each gap against the agreed reporting window and source export. Recover the missing export or document the limitation; never fill a gap with zero or interpolate it.",
    "Missing months inside requested reporting window": "Check each missing month against the agreed reporting window and source export. Recover the missing export or document the limitation; never fill a gap with zero or interpolate it.",
    "Rights and permitted-use labels are incomplete": "Verify the source agreement and record a valid rights status plus the allowed uses for every affected row.",
    "Some records have no source reference": "Add an export ID, source URL or other durable reference so reviewers can trace the affected observations.",
    "Some metric keys lack a dictionary match": "Map each unmatched metric key to a documented definition and unit, or exclude it from comparison.",
    "Sample-size context is incomplete": "Recover the sample-size metadata from the original export or mark the limitation in the report brief.",
    "Some sample-size values are invalid": "Correct zero, negative or non-numeric sample-size values against the source export; do not estimate them.",
    "Some records are marked as retaining raw content": "Review retention purpose, access and client-sharing permission for the flagged records."
  };
  const actions = warnings.filter(item => item.severity !== "note").map(item => ({
    priority: item.severity === "hold" ? "blocker" : item.severity === "context" ? "context" : "review",
    title: item.title,
    evidence: item.detail,
    nextStep: nextSteps[item.title] || "Review the affected source records and document the resolution before external sharing."
  }));
  for (const item of movements.filter(item => item.delta !== 0).slice(0, 4)) {
    const change = item.percentChange === null ? "percentage change not calculable from a zero baseline"
      : (item.percentChange > 0 ? "+" : "") + item.percentChange + "%";
    actions.push({
      priority: "investigate",
      title: item.metricKey + " movement · " + item.platform,
      evidence: item.firstMonth + " to " + item.latestMonth + ": " + item.startMean + " to " + item.latestMean + " " + item.unit + " (" + change + ").",
      nextStep: "Trace the first and latest period records, verify sample sizes and collection consistency, and compare another period before changing strategy.",
      metricGroup: { platform: item.platform, metricKey: item.metricKey, unit: item.unit, scope: item.scope, method: item.method }
    });
  }

  return {
    total, platformCount: platforms.size, entityCount: entities.size, metricGroupCount: metricGroups.size,
    minDate: starts[0] || "", maxDate: ends[ends.length - 1] || "",
    syntheticDemoRows, rawContentRetainedRows, truncated, fields, warnings, movements, periodGaps, actions
  };
}
