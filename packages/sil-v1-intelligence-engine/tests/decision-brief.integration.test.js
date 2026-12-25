import test from "node:test";
import assert from "node:assert/strict";
import { buildDecisionBrief } from "../../../research-api/src/lib/decision-brief.js";

function observation(day, metricValue, overrides = {}) {
  return {
    source_id: "bluesky-public-search",
    source_name: "Bluesky public search",
    platform: "Bluesky",
    segment_key: "budget-laptop",
    segment_label: "budget laptop",
    metric_key: "bluesky_search_indexed_hit_sample_count",
    metric_value: metricValue,
    unit: "results",
    period_start: day,
    period_end: day,
    observed_at: day + "T10:00:00.000Z",
    sample_size: 200,
    data_scope: "complete_aggregate",
    quality_flags_json: {},
    source_endpoint: "https://public.api.bsky.app/",
    ...overrides,
  };
}

const observations = [
  observation("2026-12-19", 100),
  observation("2026-12-20", 100),
  observation("2026-12-21", 100),
  observation("2026-12-22", 125),
];

test("decision brief adds V1 insights without removing the legacy signals contract", () => {
  const brief = buildDecisionBrief({
    observations,
    now: new Date("2026-12-22T12:00:00.000Z"),
  });

  assert.ok(Array.isArray(brief.signals));
  assert.equal(brief.signals.length, 0);
  assert.equal(brief.insights.length, 1);
  assert.equal(brief.insights[0].change, "rising");
  assert.equal(brief.insights[0].confidence, "moderate");
  assert.equal(brief.insights[0].evidence.length, 4);
  assert.equal(brief.state, "signals_available");
  assert.match(brief.methodology.v1_intelligence_engine, /20% movement threshold/);
});

test("decision brief does not surface policy-held observations as V1 insights", () => {
  const held = observations.map((row) => ({
    ...row,
    quality_flags_json: { policy_hold: true },
  }));
  const brief = buildDecisionBrief({
    observations: held,
    now: new Date("2026-12-22T12:00:00.000Z"),
  });

  assert.deepEqual(brief.insights, []);
});

test("decision brief propagates its clock to generated insight provenance", () => {
  const now = new Date("2026-12-22T20:30:00.000Z");
  const brief = buildDecisionBrief({ observations, now });
  assert.equal(brief.generated_at, "2026-12-22T20:30:00.000Z");
  assert.equal(brief.insights[0].generatedAt, "2026-12-22T20:30:00.000Z");
});


test("decision brief does not count enabled but unapproved or policy-held sources as active", () => {
  const brief = buildDecisionBrief({
    sources: [{
      source_id: "unreviewed-source",
      platform: "Example",
      enabled: true,
      policy_acknowledged: true,
      policy_reviewed_on: "2026-12-22",
      policy_status: "hold_for_terms_review",
    }],
    observations: [],
    now: new Date("2026-12-25T12:00:00.000Z"),
  });

  assert.equal(brief.active_source_count, 0);
  assert.equal(brief.sources.length, 1);
});
