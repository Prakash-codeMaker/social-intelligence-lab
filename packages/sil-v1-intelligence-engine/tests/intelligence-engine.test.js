import test from "node:test";
import assert from "node:assert/strict";
import { generateInsights } from "../src/lib/intelligence-engine.js";

function observation(periodStart, metricValue, overrides = {}) {
  return {
    source_id: "bluesky-public-search",
    source_name: "Bluesky public search",
    platform: "Bluesky",
    segment_key: "budget-laptop",
    segment_label: "budget laptop",
    metric_key: "bluesky_search_indexed_hit_sample_count",
    metric_value: metricValue,
    unit: "results",
    period_start: periodStart,
    period_end: periodStart,
    observed_at: periodStart + "T12:00:00.000Z",
    sample_size: 250,
    data_scope: "aggregate_sample",
    quality_flags: [],
    source_endpoint: "https://public.api.bsky.app/",
    terms_url: "https://support.bsky.social/about/support/tos",
    ...overrides,
  };
}

const risingSeries = [
  observation("2026-12-01", 100),
  observation("2026-12-02", 106),
  observation("2026-12-03", 112),
  observation("2026-12-04", 150),
];

test("creates a traceable insight for a material rise", () => {
  const [insight] = generateInsights(risingSeries);
  assert.ok(insight);
  assert.equal(insight.change, "rising");
  assert.equal(insight.confidence, "limited");
  assert.equal(insight.evidence.length, 4);
  assert.equal(insight.sourceScope.platform, "Bluesky");
  assert.match(insight.claim, /budget laptop/);
  assert.match(insight.businessImplication, /purchase intent/);
  assert.ok(insight.measurementPlan.length > 20);
});

test("does not create an insight for a stable series", () => {
  const rows = [
    observation("2026-12-01", 100, { data_scope: "complete_aggregate" }),
    observation("2026-12-02", 102, { data_scope: "complete_aggregate" }),
    observation("2026-12-03", 99, { data_scope: "complete_aggregate" }),
    observation("2026-12-04", 101, { data_scope: "complete_aggregate" }),
  ];
  assert.deepEqual(generateInsights(rows), []);
});

test("requires a minimum time series before making a directional claim", () => {
  assert.deepEqual(generateInsights(risingSeries.slice(0, 3)), []);
});

test("never pools metrics or sources into one time series", () => {
  const mixed = [
    ...risingSeries,
    ...risingSeries.map((row) => ({ ...row, source_id: "mastodon", platform: "Mastodon" })),
  ];
  const insights = generateInsights(mixed);
  assert.equal(insights.length, 2);
  assert.equal(new Set(insights.map((item) => item.sourceScope.sourceId)).size, 2);
});

test("drops records held by source policy", () => {
  const held = risingSeries.map((row) => ({ ...row, quality_flags: ["policy_hold"] }));
  assert.deepEqual(generateInsights(held), []);
});

test("deduplicates a period using the latest observation", () => {
  const rows = [
    observation("2026-12-01", 90),
    observation("2026-12-02", 90),
    observation("2026-12-03", 90),
    observation("2026-12-04", 90, { observed_at: "2026-12-04T09:00:00.000Z" }),
    observation("2026-12-04", 140, { observed_at: "2026-12-04T18:00:00.000Z" }),
  ];
  const [insight] = generateInsights(rows);
  assert.equal(insight.evidence.at(-1).value, 140);
});

test("rejects invalid configuration instead of silently accepting it", () => {
  assert.throws(() => generateInsights(risingSeries, { minPeriods: 0 }), /minPeriods/);
});

test("returns no insight for malformed dates or non-numeric values", () => {
  const invalid = [
    observation("2026-02-30", 100),
    observation("2026-12-02", "not-a-number"),
    observation("2026-12-03", 100),
    observation("2026-12-04", 150),
  ];
  assert.deepEqual(generateInsights(invalid), []);
});

test("honors the deployed observation quality_flags_json field", () => {
  const rows = risingSeries.map((row) => ({ ...row, quality_flags_json: { policy_hold: true } }));
  assert.deepEqual(generateInsights(rows), []);
});

test("does not coerce explicit null metrics into zero", () => {
  const rows = risingSeries.map((row, index) => ({
    ...row,
    metric_value: index === 3 ? null : row.metric_value,
  }));
  assert.deepEqual(generateInsights(rows), []);
});

test("rejects boolean metrics instead of coercing true into numeric one", () => {
  const invalid = risingSeries.map((row, index) => ({
    ...row,
    metric_value: index === 3 ? true : row.metric_value,
  }));
  assert.deepEqual(generateInsights(invalid), []);
});

test("does not treat a boolean sample size as a reported numeric sample", () => {
  const rows = risingSeries.map((row, index) => ({
    ...row,
    sample_size: index === 3 ? true : row.sample_size,
    data_scope: "complete_aggregate",
  }));
  const [insight] = generateInsights(rows);
  assert.ok(insight);
  assert.equal(insight.confidence, "limited");
  assert.equal(insight.sourceScope.sampleSize, null);
});

test("requires coherent integer period and evidence limits", () => {
  assert.throws(
    () => generateInsights(risingSeries, { minPeriods: 3, baselinePeriods: 3 }),
    /baselinePeriods/
  );
  assert.throws(
    () => generateInsights(risingSeries, { maxEvidencePoints: 1.5 }),
    /maxEvidencePoints/
  );
  assert.throws(
    () => generateInsights(risingSeries, { minPeriods: 4.5 }),
    /minPeriods/
  );
});

test("rejects misspelled configuration keys instead of silently ignoring them", () => {
  assert.throws(
    () => generateInsights(risingSeries, { minPeriod: 5 }),
    /Unknown intelligence option/
  );
});

test("uses the supplied clock for reproducible insight output", () => {
  const clock = new Date("2026-12-22T20:00:00.000Z");
  const [first] = generateInsights(risingSeries, {}, clock);
  const [second] = generateInsights(risingSeries, {}, clock);
  assert.equal(first.generatedAt, "2026-12-22T20:00:00.000Z");
  assert.deepEqual(first, second);
});

test("rejects an invalid injected clock", () => {
  assert.throws(
    () => generateInsights(risingSeries, {}, new Date("invalid")),
    /valid Date/
  );
});

test("limits confidence when any period in the baseline misses the sample-size floor", () => {
  const rows = risingSeries.map((row, index) => ({
    ...row,
    data_scope: "complete_aggregate",
    sample_size: index === 0 ? 10 : 250,
  }));
  const [insight] = generateInsights(rows);
  assert.ok(insight);
  assert.equal(insight.confidence, "limited");
  assert.match(insight.confidenceReason, /at least one analyzed period/);
});
