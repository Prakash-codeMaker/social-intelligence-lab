import test from "node:test";
import assert from "node:assert/strict";
import { evaluateMonitoringRule, validateMonitoringRule } from "../../../src/monitoring-engine.js";

function row(day, value, overrides = {}) {
  return {
    dataset_id: "dataset-1",
    entity_type: "brand",
    entity_key: "meridian",
    entity_name: "Meridian Foods",
    platform: "instagram",
    metric_key: "post_views",
    metric_value: value,
    metric_unit: "views",
    period_start: day,
    period_end: day,
    sample_size: 100,
    data_scope: "complete_aggregate",
    collection_method: "customer_upload",
    rights_status: "customer_owned",
    permitted_uses: ["internal_analysis"],
    quality_flags: {},
    dimensions: {},
    raw_content_retained: false,
    ...overrides
  };
}

const fourPeriods = [
  row("2026-12-01", 100),
  row("2026-12-08", 105),
  row("2026-12-15", 95),
  row("2026-12-22", 130)
];

const baseRule = {
  dataset_id: "dataset-1",
  metric_key: "post_views",
  threshold_percent: 20,
  direction: "either",
  baseline_periods: 3,
  minimum_sample_size: 30
};

test("validates persisted monitoring rule configuration", () => {
  assert.deepEqual(validateMonitoringRule(baseRule), {
    ...baseRule, entity_filter: "", enabled: true, cadence: "manual"
  });
  assert.throws(() => validateMonitoringRule({ ...baseRule, threshold_percent: 0 }), /threshold/);
  assert.throws(() => validateMonitoringRule({ ...baseRule, baseline_periods: 1 }), /Baseline periods/);
  assert.throws(() => validateMonitoringRule({ ...baseRule, direction: "sideways" }), /direction/);
  assert.throws(() => validateMonitoringRule({ ...baseRule, cadence: "daliy" }), /cadence/);
  assert.throws(() => validateMonitoringRule({ ...baseRule, threshold_percent: true }), /numeric/);
  assert.throws(() => validateMonitoringRule({ ...baseRule, minimum_sample_size: true }), /numeric/);
  assert.throws(() => validateMonitoringRule({ ...baseRule, enabled: "false" }), /boolean/);
  assert.equal(validateMonitoringRule({ ...baseRule, cadence: "weekly" }).cadence, "weekly");
});

test("triggers against the median of the preceding comparable periods", () => {
  const result = evaluateMonitoringRule({
    rule: baseRule,
    rows: fourPeriods,
    now: new Date("2026-12-23T12:00:00.000Z")
  });
  assert.equal(result.totalSeries, 1);
  assert.equal(result.triggered, 1);
  assert.equal(result.alerts[0].status, "triggered");
  assert.equal(result.alerts[0].baselineValue, 100);
  assert.equal(result.alerts[0].latestValue, 130);
  assert.equal(result.alerts[0].changePercent, 30);
  assert.equal(result.alerts[0].confidence, "supported_for_review");
  assert.equal(result.alerts[0].severity, "medium");
  assert.equal(result.alerts[0].impactAssessment, "not_assessed");
  assert.equal(result.alerts[0].thresholdMultiple, 1.5);
});

test("keeps insufficient periods out of the alert queue", () => {
  const result = evaluateMonitoringRule({ rule: baseRule, rows: fourPeriods.slice(0, 3) });
  assert.equal(result.triggered, 0);
  assert.equal(result.insufficient, 1);
  assert.equal(result.series[0].status, "insufficient_data");
  assert.equal(result.series[0].latestValue, null);
});

test("requires the configured sample-size floor in every baseline and latest period", () => {
  const rows = fourPeriods.map((item, index) => index === 1 ? { ...item, sample_size: 10 } : item);
  const result = evaluateMonitoringRule({ rule: baseRule, rows });
  assert.equal(result.triggered, 0);
  assert.equal(result.series[0].status, "insufficient_sample");
  assert.equal(result.series[0].changePercent, 30);
});

test("does not mix platform, unit, scope, method, entity or dimensions", () => {
  const extras = [
    row("2026-12-01", 10, { platform: "youtube" }),
    row("2026-12-08", 10, { platform: "youtube" }),
    row("2026-12-15", 10, { platform: "youtube" }),
    row("2026-12-22", 1000, { platform: "youtube" }),
    row("2026-12-01", 20, { metric_unit: "impressions" }),
    row("2026-12-08", 20, { metric_unit: "impressions" }),
    row("2026-12-15", 20, { metric_unit: "impressions" }),
    row("2026-12-22", 2000, { metric_unit: "impressions" })
  ];
  const result = evaluateMonitoringRule({ rule: baseRule, rows: [...fourPeriods, ...extras] });
  assert.equal(result.totalSeries, 3);
  assert.equal(result.triggered, 3);
  assert.ok(new Set(result.series.map(item => item.platform + "|" + item.metricUnit)).size === 3);
});

test("does not pool records with different dimensions", () => {
  const dimensionRows = [
    ...fourPeriods,
    row("2026-12-01", 10, { dimensions: { content_format: "reel" } }),
    row("2026-12-08", 10, { dimensions: { content_format: "reel" } }),
    row("2026-12-15", 10, { dimensions: { content_format: "reel" } }),
    row("2026-12-22", 100, { dimensions: { content_format: "reel" } })
  ];
  const result = evaluateMonitoringRule({ rule: baseRule, rows: dimensionRows });
  assert.equal(result.totalSeries, 2);
  assert.equal(result.triggered, 2);
  assert.equal(result.series[0].dimensions, "{}");
  assert.equal(result.series[1].dimensions, '{"content_format":"reel"}');
});

test("excludes synthetic, restricted, expired, raw-content and policy-held rows", () => {
  const blocked = [
    row("2026-12-01", 1, { data_scope: "synthetic_demo_only" }),
    row("2026-12-08", 1, { rights_status: "restricted" }),
    row("2026-12-15", 1, { expires_at: "2026-12-01T00:00:00.000Z" }),
    row("2026-12-22", 1, { raw_content_retained: true }),
    row("2026-12-22", 1, { quality_flags: { policy_hold: true } })
  ];
  const result = evaluateMonitoringRule({
    rule: baseRule, rows: [...fourPeriods, ...blocked], now: new Date("2026-12-23T00:00:00.000Z")
  });
  assert.equal(result.triggered, 1);
  assert.equal(result.excludedRows, 5);
});

test("rejects boolean and malformed numeric observations instead of coercing them", () => {
  const rows = [...fourPeriods.slice(0, 3), row("2026-12-22", true)];
  const result = evaluateMonitoringRule({ rule: baseRule, rows });
  assert.equal(result.triggered, 0);
  assert.equal(result.invalidRows, 1);
  assert.equal(result.series[0].status, "insufficient_data");
});

test("honors increase-only and decrease-only direction filters", () => {
  const increaseOnly = evaluateMonitoringRule({
    rule: { ...baseRule, direction: "increase" }, rows: fourPeriods
  });
  const decreaseOnly = evaluateMonitoringRule({
    rule: { ...baseRule, direction: "decrease" }, rows: fourPeriods
  });
  assert.equal(increaseOnly.triggered, 1);
  assert.equal(decreaseOnly.triggered, 0);
  assert.equal(decreaseOnly.series[0].status, "within_threshold");
});

test("staging fixtures are excluded normally and admitted only by the explicit staging-only override", () => {
  const staged = fourPeriods.map(item => ({
    ...item, source_reference: "SIL-STAGING-FIXTURE-NOT-REAL:demo-observation"
  }));
  const safeDefault = evaluateMonitoringRule({ rule: baseRule, rows: staged });
  assert.equal(safeDefault.triggered, 0);
  assert.equal(safeDefault.excludedRows, 4);
  const stagingOnly = evaluateMonitoringRule({
    rule: baseRule, rows: staged, allowStagingFixtures: true
  });
  assert.equal(stagingOnly.triggered, 1);
  assert.equal(stagingOnly.alerts[0].changePercent, 30);
});

test("isolates the configured dataset and requires an explicitly permitted internal use", () => {
  const rows = [
    ...fourPeriods,
    ...fourPeriods.map(item => ({ ...item, dataset_id: "another-dataset" })),
    row("2026-12-29", 999, { permitted_uses: [] }),
    row("2026-12-30", 888, { permitted_uses: ["client_reporting"] })
  ];
  const result = evaluateMonitoringRule({ rule: baseRule, rows });
  assert.equal(result.totalSeries, 1);
  assert.equal(result.triggered, 1);
  assert.equal(result.alerts[0].latestValue, 130);
  assert.equal(result.excludedRows, 2);
});

test("supports permitted-use JSON and excludes absent or malformed permission declarations", () => {
  const validJson = fourPeriods.map(item => ({ ...item, permitted_uses: '["internal_analysis"]' }));
  const invalid = fourPeriods.map(item => ({ ...item, permitted_uses: null }));
  assert.equal(evaluateMonitoringRule({ rule: baseRule, rows: validJson }).triggered, 1);
  const blocked = evaluateMonitoringRule({ rule: baseRule, rows: invalid });
  assert.equal(blocked.triggered, 0);
  assert.equal(blocked.excludedRows, 4);
});
