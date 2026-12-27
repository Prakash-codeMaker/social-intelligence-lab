export const sampleWeeks = [
  { start: "2026-11-02", end: "2026-11-08", observed: "2026-11-08T23:00:00Z" },
  { start: "2026-11-09", end: "2026-11-15", observed: "2026-11-15T23:00:00Z" }
];

export const sampleEntities = [
  { name: "Meridian Foods", key: "meridian-foods", values: [{ post_views: 1250, likes: 94, comments: 11 }, { post_views: 1410, likes: 108, comments: 13 }] },
  { name: "Rival Harvest", key: "rival-harvest", values: [{ post_views: 1190, likes: 90, comments: 10 }, { post_views: 1320, likes: 99, comments: 12 }] },
  { name: "Green Table", key: "green-table", values: [{ post_views: 1010, likes: 80, comments: 8 }, { post_views: 1140, likes: 88, comments: 9 }] }
];

export const metricUnits = { post_views: "views", likes: "likes", comments: "comments" };

const allSampleRows = [];
for (const entity of sampleEntities) {
  for (const [weekIndex, week] of sampleWeeks.entries()) {
    for (const [metric, value] of Object.entries(entity.values[weekIndex])) {
      allSampleRows.push({
        platform: "instagram",
        entity_type: "brand",
        entity_name: entity.name,
        entity_key: entity.key,
        topic_key: "seasonal_launch",
        metric_key: metric,
        metric_value: value,
        metric_unit: metricUnits[metric],
        period_start: week.start,
        period_end: week.end,
        observed_at: week.observed,
        sample_size: 1,
        data_scope: "synthetic_demo_only",
        collection_method: "customer_upload",
        source_reference: "SYNTHETIC-DEMO-NOT-REAL"
      });
    }
  }
}

const duplicateKeys = new Set([
  "Rival Harvest|comments|2026-11-09",
  "Green Table|comments|2026-11-09"
]);

export const sampleRows = allSampleRows.filter(row =>
  !duplicateKeys.has([row.entity_name, row.metric_key, row.period_start].join("|"))
);

export const duplicateSampleRows = [
  sampleRows.find(row => row.entity_name === "Meridian Foods" && row.metric_key === "likes" && row.period_start === "2026-11-02"),
  sampleRows.find(row => row.entity_name === "Green Table" && row.metric_key === "post_views" && row.period_start === "2026-11-09")
].filter(Boolean);

export const sampleCsvRows = [...sampleRows, ...duplicateSampleRows];

export const sampleCsvHeaders = [
  "platform", "entity_type", "entity_name", "entity_key", "topic_key",
  "metric_key", "metric_value", "metric_unit", "period_start", "period_end",
  "observed_at", "sample_size", "data_scope", "source_reference"
];

export function serializeSampleCsv() {
  const quote = value => {
    const text = String(value ?? "");
    return /[",\n\r]/.test(text) ? '"' + text.replace(/"/g, '""') + '"' : text;
  };
  return [sampleCsvHeaders.join(","), ...sampleCsvRows.map(row =>
    sampleCsvHeaders.map(header => quote(row[header])).join(",")
  )].join("\r\n") + "\r\n";
}
