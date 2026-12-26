import test from "node:test";
import assert from "node:assert/strict";
import { buildReportInsights } from "../../../src/report-insights.js";

const metricDefinitions = [{ metric_key: "post_views" }];
const baseRow = {
  platform: "Instagram",
  metric_key: "post_views",
  metric_unit: "views",
  data_scope: "customer_export",
  collection_method: "native_analytics_export",
  period_start: "2026-01-01",
  period_end: "2026-01-31",
  source_reference: "export-2026-01",
  rights_status: "",
  permitted_uses: [],
  sample_size: 120
};
const months = [
  { month: "2026-01", platform: "Instagram", metric: "post_views", unit: "views", scope: "customer_export", method: "native_analytics_export", sum: 100, count: 1 },
  { month: "2026-02", platform: "Instagram", metric: "post_views", unit: "views", scope: "customer_export", method: "native_analytics_export", sum: 260, count: 2 },
  { month: "2026-03", platform: "Instagram", metric: "post_views", unit: "views", scope: "customer_export", method: "native_analytics_export", sum: 320, count: 2 }
];

test("invalid sample sizes are separate from missing values", () => {
  const rows = [
    { ...baseRow, record_id: "valid", sample_size: "120" },
    { ...baseRow, record_id: "missing", sample_size: null },
    { ...baseRow, record_id: "zero", sample_size: 0 },
    { ...baseRow, record_id: "text", sample_size: "unknown" },
    { ...baseRow, record_id: "boolean", sample_size: true }
  ];
  const insights = buildReportInsights({ rows, metricDefinitions });
  const sample = insights.fields.find(item => item.key === "sample_size");
  assert.equal(sample.present, 1);
  assert.equal(sample.missing, 1);
  assert.equal(sample.invalid, 3);
  assert.ok(insights.warnings.some(item => item.title === "Some sample-size values are invalid"));
  assert.equal(insights.actions[0].priority, "review");
});

test("sample-size quality coverage accepts only positive safe whole numbers", () => {
  const rows = [
    { ...baseRow, record_id: "integer", sample_size: 120 },
    { ...baseRow, record_id: "integer-string", sample_size: "45" },
    { ...baseRow, record_id: "fraction", sample_size: 1.5 },
    { ...baseRow, record_id: "fraction-string", sample_size: "2.25" },
    { ...baseRow, record_id: "unsafe", sample_size: 9007199254740992 }
  ];
  const insights = buildReportInsights({ rows, metricDefinitions });
  const sample = insights.fields.find(item => item.key === "sample_size");
  assert.equal(sample.present, 2);
  assert.equal(sample.invalid, 3);
  assert.equal(sample.missing, 0);
  assert.ok(insights.warnings.some(item => item.title === "Some sample-size values are invalid"));
  assert.ok(insights.actions.some(item => item.title === "Some sample-size values are invalid"));
});

test("action plan links metadata gaps to concrete next steps", () => {
  const insights = buildReportInsights({ rows: [{ ...baseRow, rights_status: "", permitted_uses: [] }], metricDefinitions });
  const rightsAction = insights.actions.find(item => item.title === "Rights and permitted-use labels are incomplete");
  assert.ok(rightsAction);
  assert.match(rightsAction.nextStep, /source agreement/);
  assert.match(rightsAction.evidence, /permitted client use/);
});

test("movement exposes a bounded monthly timeline and a neutral investigation action", () => {
  const insights = buildReportInsights({ rows: [baseRow], monthBuckets: months, metricDefinitions });
  const [movement] = insights.movements;
  assert.equal(movement.direction, "increase");
  assert.deepEqual(movement.points.map(point => point.month), ["2026-01", "2026-02", "2026-03"]);
  assert.equal(movement.points[1].mean, 130);
  const action = insights.actions.find(item => item.priority === "investigate");
  assert.ok(action);
  assert.match(action.nextStep, /Trace the first and latest period records/);
  assert.equal(action.metricGroup.platform, "Instagram");
});

test("movement is not inferred from a single reporting month", () => {
  const insights = buildReportInsights({
    rows: [baseRow],
    monthBuckets: months.slice(0, 1),
    metricDefinitions
  });
  assert.deepEqual(insights.movements, []);
  assert.equal(insights.actions.some(item => item.priority === "investigate"), false);
});

test("monthly trend points are limited to the latest twelve months", () => {
  const monthBuckets = Array.from({ length: 15 }, (_, index) => {
    const month = new Date(Date.UTC(2025, index, 1)).toISOString().slice(0, 7);
    return { ...months[0], month, sum: index + 1, count: 1 };
  });
  const insights = buildReportInsights({ rows: [baseRow], monthBuckets, metricDefinitions });
  assert.equal(insights.movements[0].points.length, 12);
  assert.equal(insights.movements[0].points[0].month, monthBuckets[3].month);
  assert.equal(insights.movements[0].points.at(-1).month, monthBuckets.at(-1).month);
});


test("missing months inside an observed monthly range become an analyst review action", () => {
  const insights = buildReportInsights({
    rows: [baseRow],
    monthBuckets: [months[0], months[2]],
    metricDefinitions
  });

  assert.equal(insights.periodGaps.length, 1);
  assert.equal(insights.periodGaps[0].platform, "Instagram");
  assert.equal(insights.periodGaps[0].metricKey, "post_views");
  assert.equal(insights.periodGaps[0].missingMonthCount, 1);
  assert.deepEqual(insights.periodGaps[0].missingMonths, ["2026-02"]);

  const warning = insights.warnings.find(item => item.title === "Missing months inside observed reporting ranges");
  assert.ok(warning);
  assert.equal(warning.severity, "review");
  assert.match(warning.detail, /A gap is not zero activity/);

  const action = insights.actions.find(item => item.title === "Missing months inside observed reporting ranges");
  assert.ok(action);
  assert.equal(action.priority, "review");
  assert.match(action.nextStep, /never fill a gap with zero or interpolate it/i);
});

test("monthly gap checks stay isolated by platform and metric dimensions", () => {
  const facebookFebruary = {
    ...months[1],
    platform: "Facebook"
  };
  const facebookMarch = {
    ...months[2],
    platform: "Facebook"
  };
  const insights = buildReportInsights({
    rows: [baseRow],
    monthBuckets: [months[0], months[2], facebookFebruary, facebookMarch],
    metricDefinitions
  });

  assert.equal(insights.periodGaps.length, 1);
  assert.equal(insights.periodGaps[0].platform, "Instagram");
  assert.deepEqual(insights.periodGaps[0].missingMonths, ["2026-02"]);
});

test("contiguous monthly observations and single-month series do not create gap warnings", () => {
  const contiguous = buildReportInsights({
    rows: [baseRow],
    monthBuckets: months,
    metricDefinitions
  });
  const singleMonth = buildReportInsights({
    rows: [baseRow],
    monthBuckets: months.slice(0, 1),
    metricDefinitions
  });

  assert.deepEqual(contiguous.periodGaps, []);
  assert.deepEqual(singleMonth.periodGaps, []);
  assert.equal(
    contiguous.warnings.some(item => item.title === "Missing months inside observed reporting ranges"),
    false
  );
});

test("monthly gap diagnostics do not extrapolate beyond supplied first and last months", () => {
  const insights = buildReportInsights({
    rows: [baseRow],
    monthBuckets: [months[0], months[2]],
    metricDefinitions
  });

  assert.deepEqual(insights.periodGaps[0].missingMonths, ["2026-02"]);
  assert.equal(insights.periodGaps[0].firstMonth, "2026-01");
  assert.equal(insights.periodGaps[0].latestMonth, "2026-03");
});


test("monthly gap detection remains separate for each entity on the same platform and metric", () => {
  const brandAJanuary = { ...months[0], entityType: "brand", entityKey: "brand-a", entityName: "Brand A" };
  const brandAMarch = { ...months[2], entityType: "brand", entityKey: "brand-a", entityName: "Brand A" };
  const brandBFebruary = { ...months[1], entityType: "brand", entityKey: "brand-b", entityName: "Brand B" };
  const brandBMarch = { ...months[2], entityType: "brand", entityKey: "brand-b", entityName: "Brand B" };
  const insights = buildReportInsights({
    rows: [baseRow],
    monthBuckets: [brandAJanuary, brandAMarch, brandBFebruary, brandBMarch],
    metricDefinitions
  });

  assert.equal(insights.periodGaps.length, 1);
  assert.equal(insights.periodGaps[0].entityName, "Brand A");
  assert.deepEqual(insights.periodGaps[0].missingMonths, ["2026-02"]);
});


test("requested report window detects leading and trailing missing months as well as internal gaps", () => {
  const insights = buildReportInsights({
    rows: [baseRow],
    monthBuckets: [months[1]],
    metricDefinitions,
    expectedPeriodStart: "2025-12-01",
    expectedPeriodEnd: "2026-03-31"
  });

  assert.equal(insights.periodGaps.length, 1);
  assert.equal(insights.periodGaps[0].firstMonth, "2025-12");
  assert.equal(insights.periodGaps[0].latestMonth, "2026-03");
  assert.equal(insights.periodGaps[0].observedMonthCount, 1);
  assert.equal(insights.periodGaps[0].missingMonthCount, 3);
  assert.deepEqual(insights.periodGaps[0].missingMonths, ["2025-12", "2026-01", "2026-03"]);
  assert.ok(insights.warnings.some(item => item.title === "Missing months inside requested reporting window"));
});

test("requested report window does not flag periods before or after its boundaries", () => {
  const outside = [
    { ...months[0], month: "2025-11" },
    { ...months[1], month: "2026-01" },
    { ...months[2], month: "2026-02" },
    { ...months[2], month: "2026-04" }
  ];
  const insights = buildReportInsights({
    rows: [baseRow],
    monthBuckets: outside,
    metricDefinitions,
    expectedPeriodStart: "2026-01-01",
    expectedPeriodEnd: "2026-02-28"
  });

  assert.deepEqual(insights.periodGaps, []);
});

test("requested report window validates both dates and chronological order", () => {
  assert.throws(() => buildReportInsights({
    rows: [baseRow], monthBuckets: months, metricDefinitions,
    expectedPeriodStart: "2026-12-01"
  }), /both expected reporting-period dates/i);
  assert.throws(() => buildReportInsights({
    rows: [baseRow], monthBuckets: months, metricDefinitions,
    expectedPeriodStart: "2026-02-30", expectedPeriodEnd: "2026-03-31"
  }), /real YYYY-MM-DD/);
  assert.throws(() => buildReportInsights({
    rows: [baseRow], monthBuckets: months, metricDefinitions,
    expectedPeriodStart: "2026-12-31", expectedPeriodEnd: "2026-12-01"
  }), /cannot precede/i);
});


function normalizedMonthlyRow(overrides = {}) {
  return {
    record_id: "record-1",
    platform: "Instagram",
    entity_type: "brand",
    entity_key: "brand-1",
    entity_name: "Acme",
    metric_key: "post_views",
    metric_value: 100,
    metric_unit: "views",
    data_scope: "customer_export",
    collection_method: "native_analytics_export",
    period_start: "2026-11-01",
    period_end: "2026-11-30",
    ...overrides
  };
}

test("derives monthly movements from normalized rows when no month buckets are supplied", () => {
  const insights = buildReportInsights({
    rows: [
      normalizedMonthlyRow({ record_id: "nov", metric_value: 100 }),
      normalizedMonthlyRow({
        record_id: "dec",
        metric_value: 150,
        period_start: "2026-12-01",
        period_end: "2026-12-07"
      })
    ],
    metricDefinitions,
    expectedPeriodStart: "2026-11-01",
    expectedPeriodEnd: "2026-12-31"
  });

  assert.equal(insights.movements.length, 1);
  assert.equal(insights.movements[0].platform, "Instagram");
  assert.equal(insights.movements[0].metricKey, "post_views");
  assert.equal(insights.movements[0].entityKey, "brand-1");
  assert.equal(insights.movements[0].firstMonth, "2026-11");
  assert.equal(insights.movements[0].latestMonth, "2026-12");
  assert.equal(insights.movements[0].startMean, 100);
  assert.equal(insights.movements[0].latestMean, 150);
  assert.equal(insights.movements[0].delta, 50);
  assert.equal(insights.movements[0].percentChange, 50);
});

test("keeps derived movement series separate by entity and platform", () => {
  const insights = buildReportInsights({
    rows: [
      normalizedMonthlyRow({ record_id: "a-nov", metric_value: 10 }),
      normalizedMonthlyRow({ record_id: "a-dec", metric_value: 20, period_start: "2026-12-01" }),
      normalizedMonthlyRow({ record_id: "b-nov", entity_key: "brand-2", entity_name: "Beta", metric_value: 30 }),
      normalizedMonthlyRow({ record_id: "b-dec", entity_key: "brand-2", entity_name: "Beta", metric_value: 60, period_start: "2026-12-01" }),
      normalizedMonthlyRow({ record_id: "tiktok-nov", platform: "TikTok", metric_value: 5 }),
      normalizedMonthlyRow({ record_id: "tiktok-dec", platform: "TikTok", metric_value: 10, period_start: "2026-12-01" })
    ],
    metricDefinitions
  });

  assert.equal(insights.movements.length, 3);
  assert.equal(insights.movements.find(item => item.entityKey === "brand-2").latestMean, 60);
  assert.equal(insights.movements.find(item => item.platform === "TikTok").latestMean, 10);
});

test("explicit month buckets remain authoritative over derived row buckets", () => {
  const insights = buildReportInsights({
    rows: [
      normalizedMonthlyRow({ metric_value: 100 }),
      normalizedMonthlyRow({ metric_value: 150, period_start: "2026-12-01" })
    ],
    monthBuckets: [
      { ...months[0], month: "2026-11", sum: 10, count: 1 },
      { ...months[1], month: "2026-12", sum: 20, count: 1 }
    ],
    metricDefinitions
  });

  assert.equal(insights.movements.length, 1);
  assert.equal(insights.movements[0].startMean, 10);
  assert.equal(insights.movements[0].latestMean, 20);
});

test("invalid dates and non-numeric values do not create derived monthly movements", () => {
  const insights = buildReportInsights({
    rows: [
      normalizedMonthlyRow({ record_id: "bad-date-a", period_start: "not-a-date", metric_value: 10 }),
      normalizedMonthlyRow({ record_id: "bad-date-b", period_start: "also-invalid", metric_value: 20 }),
      normalizedMonthlyRow({ record_id: "bad-value-a", period_start: "2026-11-01", metric_value: "not numeric" }),
      normalizedMonthlyRow({ record_id: "bad-value-b", period_start: "2026-12-01", metric_value: "" })
    ],
    metricDefinitions
  });

  assert.deepEqual(insights.movements, []);
});
