const present = value => value !== null && value !== undefined && String(value).trim() !== "";
const pct = (count, total) => total ? Math.round(count / total * 1000) / 10 : null;

export function buildReportInsights({ rows = [], monthBuckets = [], metricDefinitions = [], truncated = false } = {}) {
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
        ? row[key] !== null && row[key] !== undefined && Number.isFinite(Number(row[key]))
        : present(row[key])).length;
    return { key, label, note, present: count, missing: total - count, percent: pct(count, total) };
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

  const series = new Map();
  for (const bucket of monthBuckets) {
    if (!/^\d{4}-\d{2}$/.test(String(bucket.month || ""))) continue;
    const key = [bucket.platform, bucket.metric, bucket.unit, bucket.scope, bucket.method].map(v => String(v ?? "")).join("|");
    if (!series.has(key)) series.set(key, []);
    series.get(key).push(bucket);
  }
  const movements = Array.from(series.values()).filter(items => items.length >= 2).map(items => {
    items.sort((a, b) => String(a.month).localeCompare(String(b.month)));
    const first = items[0], last = items[items.length - 1];
    const startMean = Number(first.sum) / Number(first.count);
    const latestMean = Number(last.sum) / Number(last.count);
    const delta = latestMean - startMean;
    return {
      platform: String(last.platform || "Unspecified"),
      metricKey: String(last.metric || "Unspecified"),
      unit: String(last.unit || ""),
      scope: String(last.scope || "Unspecified"),
      method: String(last.method || "Unspecified"),
      firstMonth: String(first.month),
      latestMonth: String(last.month),
      startMean, latestMean, delta,
      percentChange: Number.isFinite(startMean) && startMean > 0 ? Math.round(delta / startMean * 1000) / 10 : null,
      startCount: Number(first.count) || 0,
      latestCount: Number(last.count) || 0,
      monthsObserved: items.length
    };
  }).filter(item => Number.isFinite(item.startMean) && Number.isFinite(item.latestMean))
    .sort((a, b) => b.latestMonth.localeCompare(a.latestMonth) || a.platform.localeCompare(b.platform) || a.metricKey.localeCompare(b.metricKey))
    .slice(0, 8);

  const warnings = [];
  const add = (severity, title, detail) => warnings.push({ severity, title, detail });
  if (syntheticDemoRows) add("hold", "Synthetic demo observations are included", "Remove fabricated demo rows before using this report as a client deliverable.");
  if (truncated) add("hold", "The report reached its observation review limit", "Only the first 10,000 matching observations are included in this report. Review the full dataset before drawing conclusions.");
  const sourceField = fields.find(item => item.key === "source_reference");
  const sampleField = fields.find(item => item.key === "sample_size");
  const rightsField = fields.find(item => item.key === "rights_status");
  const usesField = fields.find(item => item.key === "permitted_uses");
  const definitionField = fields.find(item => item.key === "metric_definition");
  if (rightsField.missing || usesField.missing) add("review", "Rights and permitted-use labels are incomplete", "Confirm data authorization and permitted client use for every affected record before sharing externally.");
  if (sourceField.missing) add("review", "Some records have no source reference", sourceField.missing + " of " + total + " records do not carry a source reference. Add export or source references where available.");
  if (definitionField.missing) add("review", "Some metric keys lack a dictionary match", definitionField.missing + " of " + total + " records do not match a metric definition in this workspace. Review their meaning and unit before comparison.");
  if (sampleField.missing) add("context", "Sample-size context is incomplete", sampleField.missing + " of " + total + " records have no sample-size value. Avoid treating the observed values as representative without supporting context.");
  if (rawContentRetainedRows) add("review", "Some records are marked as retaining raw content", rawContentRetainedRows + " records carry a raw-content-retained flag. Review retention and sharing permissions for these records.");
  if (!warnings.length) add("note", "No metadata gaps were detected in the checks shown", "Completeness checks do not establish source authenticity, rights validity, accuracy or representativeness.");

  return {
    total, platformCount: platforms.size, entityCount: entities.size, metricGroupCount: metricGroups.size,
    minDate: starts[0] || "", maxDate: ends[ends.length - 1] || "",
    syntheticDemoRows, rawContentRetainedRows, truncated, fields, warnings, movements
  };
}
