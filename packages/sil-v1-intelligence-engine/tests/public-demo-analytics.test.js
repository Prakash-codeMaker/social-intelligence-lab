import test from "node:test";
import assert from "node:assert/strict";
import { buildComparison } from "../../../demo-preview/demo-analytics.js";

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
