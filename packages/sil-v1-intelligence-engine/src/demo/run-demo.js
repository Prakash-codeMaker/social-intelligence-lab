import { generateInsights } from "../lib/intelligence-engine.js";

const dates = ["2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04"];
const values = [100, 106, 112, 150];

const observations = dates.map((date, index) => ({
  source_id: "bluesky-public-search-demo",
  source_name: "Bluesky public search (synthetic demo)",
  platform: "Bluesky",
  segment_key: "budget-laptop",
  segment_label: "budget laptop",
  metric_key: "bluesky_search_indexed_hit_sample_count",
  metric_value: values[index],
  unit: "results",
  period_start: date,
  period_end: date,
  observed_at: date + "T12:00:00.000Z",
  sample_size: 250,
  data_scope: "aggregate_sample",
  quality_flags: [],
  source_endpoint: "https://public.api.bsky.app/",
}));

console.log(JSON.stringify(generateInsights(observations), null, 2));
