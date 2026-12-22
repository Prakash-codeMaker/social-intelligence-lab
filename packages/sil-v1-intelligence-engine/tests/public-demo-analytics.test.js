import test from "node:test";
import assert from "node:assert/strict";
import { buildComparison, buildDecisionBrief, serializeComparisonCsv } from "../../../demo-preview/demo-analytics.js";

test("builds complete comparison series from accepted sample observations", () => {
  const result = buildComparison("post_views");
  assert.equal(result.completeSeries, 3);
  assert.equal(result.totalSeries, 3);
  assert.equal(result.unit, "views");
  assert.deepEqual(result.series[0], {
    entityName: "Meridian Foods",
    baselineValue: 1250,
    latestValue: 1410,
    change: 160,
    changePercent: 12.8,
    complete: true
  });
});

test("preserves missing periods as unavailable instead of inventing zero", () => {
  const result = buildComparison("comments");
  assert.equal(result.completeSeries, 1);
  assert.equal(result.totalSeries, 3);
  const missing = result.series.filter(item => !item.complete);
  assert.equal(missing.length, 2);
  assert.ok(missing.every(item => item.latestValue === null && item.change === null && item.changePercent === null));
});

test("rejects unsupported metrics rather than silently returning an empty table", () => {
  assert.throws(() => buildComparison("revenue"), /Unsupported comparison metric/);
});

test("exports the selected comparison with explicit synthetic scope and blank missing values", () => {
  const csv = serializeComparisonCsv("comments");
  assert.match(csv, /entity,metric,unit,baseline_period_start,baseline_period_end,baseline_value,latest_period_start,latest_period_end,latest_value,change,change_percent,coverage_status,data_scope/);
  assert.match(csv, /Meridian Foods,comments,comments,2026-11-02,2026-11-08,11,2026-11-09,2026-11-15,13,2,18\.2,complete,synthetic_demo_only/);
  assert.match(csv, /Rival Harvest,comments,comments,2026-11-02,2026-11-08,10,2026-11-09,2026-11-15,,,,incomplete,synthetic_demo_only/);
  assert.throws(() => serializeComparisonCsv("revenue"), /Unsupported comparison metric/);
});

test("generates a specific evidence brief for a complete sample series", () => {
  const result = buildDecisionBrief({
    question: "Did views increase?",
    entityKey: "meridian-foods",
    metricKey: "post_views"
  });
  assert.equal(result.entityName, "Meridian Foods");
  assert.equal(result.metricLabel, "Post views");
  assert.equal(result.baselineValue, 1250);
  assert.equal(result.latestValue, 1410);
  assert.equal(result.change, 160);
  assert.equal(result.complete, true);
  assert.match(result.finding, /not proof of what caused it/);
  assert.match(result.limitations, /synthetic_demo_only/);
});

test("does not invent a change when the selected sample series is incomplete", () => {
  const result = buildDecisionBrief({
    question: "Did comments increase?",
    entityKey: "rival-harvest",
    metricKey: "comments"
  });
  assert.equal(result.complete, false);
  assert.equal(result.baselineValue, 10);
  assert.equal(result.latestValue, null);
  assert.equal(result.change, null);
  assert.match(result.finding, /cannot be calculated/);
  assert.match(result.nextStep, /missing reporting period/);
});

test("validates decision questions and selected sample entities", () => {
  assert.throws(() => buildDecisionBrief({ question: " ", entityKey: "meridian-foods", metricKey: "likes" }), /Enter the decision question/);
  assert.throws(() => buildDecisionBrief({ question: "Question", entityKey: "unknown", metricKey: "likes" }), /supported sample client/);
  assert.throws(() => buildDecisionBrief({ question: "x".repeat(241), entityKey: "meridian-foods", metricKey: "likes" }), /240 characters/);
});
