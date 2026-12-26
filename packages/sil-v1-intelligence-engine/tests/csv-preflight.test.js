import test from "node:test";
import assert from "node:assert/strict";
import { parseCsvText, prepareCsvImport } from "../../../src/csv-preflight.js";

const metrics = [{ metric_key: "post_views", unit_family: "count" }];
const dataset = { dataset_id: "dataset-1", client_id: "client-1" };
const organization = { org_id: "org-1" };
const workspace = { workspace_id: "workspace-1" };

test("CSV parser preserves escaped quotes, commas and multiline fields with physical source lines", () => {
  const rows = parseCsvText(
    'platform,entity_name,note\r\n' +
    'instagram,"Brand, ""A""","first line\r\nsecond line"\r\n' +
    '\r\n' +
    'youtube,Plain,value'
  );

  assert.equal(rows.length, 2);
  assert.equal(rows[0].entity_name, 'Brand, "A"');
  assert.equal(rows[0].note, "first line\nsecond line");
  assert.deepEqual(rows.lineNumbers, [2, 5]);
  assert.deepEqual(rows.headers, ["platform", "entity_name", "note"]);
});

test("CSV parser rejects a quote embedded in an unquoted field", () => {
  assert.throws(
    () => parseCsvText('name,value\nBrand "A",12'),
    /quote inside an unquoted field/i
  );
});

test("CSV parser rejects characters after a closing quoted field", () => {
  assert.throws(
    () => parseCsvText('name,value\n"Brand"x,12'),
    /characters after a closing quote/i
  );
});

test("CSV parser rejects an unclosed quote and null bytes", () => {
  assert.throws(() => parseCsvText('name,value\n"Brand,12'), /unclosed quote/i);
  assert.throws(() => parseCsvText("name,value\nBrand,12\u0000"), /null byte/i);
});

test("CSV parser caps the number of columns", () => {
  const headers = Array.from({ length: 65 }, (_, index) => "column_" + index).join(",");
  const values = Array.from({ length: 65 }, () => "x").join(",");
  assert.throws(() => parseCsvText(headers + "\n" + values), /no more than 64 columns/i);
});

test("CSV shape errors report physical lines even after multiline and blank records", () => {
  const csv = 'name,note\n' +
    '"first\ncontinued",ok\n' +
    '\n' +
    'too,many,values';
  assert.throws(() => parseCsvText(csv), /CSV row 5 contains more values than the header/i);
});

test("import validation reports the physical start line of a multiline record", async () => {
  const csv =
    "platform,entity_name,metric_key,metric_value,metric_unit,period_start,period_end,data_scope\n" +
    'instagram,Valid,post_views,12,count,2026-12-01,2026-12-07,owned\n' +
    '"instagram","Broken\ncontinuation",post_views,oops,count,2026-12-01,2026-12-07,owned';

  const result = await prepareCsvImport(csv, dataset, { metrics, organization, workspace });
  assert.equal(result.prepared.length, 1);
  assert.equal(result.rejectedRows[0].line, 3);
  assert.match(result.errors[0], /^Row 3:/);
});


test("import flags observation timestamps that fall outside the declared reporting period", async () => {
  const csv = [
    "platform,entity_name,metric_key,metric_value,metric_unit,period_start,period_end,data_scope,observed_at",
    "instagram,Before,post_views,10,count,2026-12-01,2026-12-07,owned,2026-11-30T23:59:00Z",
    "instagram,After,post_views,20,count,2026-12-01,2026-12-07,owned,2026-12-08T00:00:00Z",
    "instagram,Inside,post_views,30,count,2026-12-01,2026-12-07,owned,2026-12-05T12:00:00Z"
  ].join("\n");

  const result = await prepareCsvImport(csv, dataset, { metrics, organization, workspace });
  assert.equal(result.prepared.length, 3);
  assert.equal(result.stats.observationBeforePeriod, 1);
  assert.equal(result.stats.observationAfterPeriod, 1);
  assert.ok(result.stats.alerts.some(alert =>
    alert.title === "Observation timestamps follow their period" &&
    alert.severity === "review"
  ));
  assert.equal(result.stats.alerts.some(alert =>
    alert.title === "Observation timestamps precede their period"
  ), true);
});

test("import rejects overlong fields instead of silently truncating scope or provenance", async () => {
  const headers = [
    "platform", "entity_name", "metric_key", "metric_value", "metric_unit",
    "period_start", "period_end", "data_scope", "source_reference"
  ];
  const base = {
    platform: "instagram",
    entity_name: "Brand",
    metric_key: "post_views",
    metric_value: "12",
    metric_unit: "count",
    period_start: "2026-12-01",
    period_end: "2026-12-07",
    data_scope: "owned",
    source_reference: "https://example.test/export/1"
  };
  const limits = {
    entity_name: 180,
    metric_unit: 48,
    data_scope: 220,
    source_reference: 500
  };

  for (const [field, limit] of Object.entries(limits)) {
    const row = { ...base, [field]: "x".repeat(limit + 1) };
    const csv = [
      headers.join(","),
      headers.map(header => row[header]).join(",")
    ].join("\n");
    const result = await prepareCsvImport(csv, dataset, { metrics, organization, workspace });
    assert.equal(result.prepared.length, 0, field + " must not be silently shortened");
    assert.equal(result.rejectedRows[0].fields.includes(field), true);
    assert.match(result.errors.join(" "), new RegExp(field + " must be " + limit + " characters or fewer"));
  }
});


test("import rejects zero sample sizes while preserving zero-valued metric observations", async () => {
  const csv = [
    "platform,entity_name,metric_key,metric_value,metric_unit,period_start,period_end,data_scope,sample_size",
    "instagram,Brand,post_views,0,count,2026-12-01,2026-12-07,owned,0"
  ].join("\n");

  const result = await prepareCsvImport(csv, dataset, { metrics, organization, workspace });
  assert.equal(result.prepared.length, 0);
  assert.equal(result.rejectedRows[0].fields.includes("sample_size"), true);
  assert.match(result.errors.join(" "), /sample_size must be a positive safe whole number/);

  const validZeroMetric = csv.replace(",owned,0", ",owned,1");
  const accepted = await prepareCsvImport(validZeroMetric, dataset, { metrics, organization, workspace });
  assert.equal(accepted.prepared.length, 1);
  assert.equal(accepted.prepared[0].metric_value, 0);
  assert.equal(accepted.prepared[0].sample_size, 1);

  const unsafeSample = csv.replace(",owned,0", ",owned,9007199254740992");
  const unsafe = await prepareCsvImport(unsafeSample, dataset, { metrics, organization, workspace });
  assert.equal(unsafe.prepared.length, 0);
  assert.equal(unsafe.rejectedRows[0].fields.includes("sample_size"), true);
  assert.match(unsafe.errors.join(" "), /sample_size must be a positive safe whole number/);
});


test("synthetic demo markers are normalized case-insensitively before import", async () => {
  const headers = [
    "platform", "entity_name", "metric_key", "metric_value", "metric_unit",
    "period_start", "period_end", "data_scope", "source_reference"
  ];
  const base = {
    platform: "instagram",
    entity_name: "Demo Brand",
    metric_key: "post_views",
    metric_value: "0",
    metric_unit: "count",
    period_start: "2026-12-01",
    period_end: "2026-12-07",
    data_scope: "owned",
    source_reference: ""
  };
  const toCsv = row => [
    headers.join(","),
    headers.map(header => row[header] ?? "").join(",")
  ].join("\n");

  const uppercaseScope = await prepareCsvImport(
    toCsv({ ...base, data_scope: "SYNTHETIC_DEMO_ONLY" }),
    dataset,
    { metrics, organization, workspace }
  );
  assert.equal(uppercaseScope.prepared.length, 1);
  assert.equal(uppercaseScope.prepared[0].data_scope, "synthetic_demo_only");
  assert.equal(uppercaseScope.stats.syntheticDemoRows, 1);

  const lowercaseReference = await prepareCsvImport(
    toCsv({ ...base, source_reference: "synthetic-demo-not-real-fixture-1" }),
    dataset,
    { metrics, organization, workspace }
  );
  assert.equal(lowercaseReference.prepared.length, 1);
  assert.equal(lowercaseReference.prepared[0].data_scope, "synthetic_demo_only");
  assert.equal(lowercaseReference.stats.syntheticDemoRows, 1);
});


test("preserves source collection context from an analyst handoff without granting its usage note", async () => {
  const input = [
    "platform,entity_type,entity_name,metric_key,metric_value,metric_unit,period_start,period_end,data_scope,source_reference,collection_method,source_record_number,source_permitted_uses_note",
    "instagram,other,Northstar,post_views,42,views,2026-12-01,2026-12-07,account_total,https://example.test/export/1,platform_export,7,client_report"
  ].join("\n");
  const result = await prepareCsvImport(input, dataset, {
    metrics,
    organization,
    workspace
  });

  assert.equal(result.prepared.length, 1);
  assert.equal(result.errors.length, 0);
  assert.equal(result.prepared[0].collection_method, "platform_export");
  assert.equal(result.prepared[0].quality_flags.source_record_number, 7);
  assert.equal(result.prepared[0].quality_flags.source_permitted_uses_note, "client_report");
  assert.deepEqual(result.prepared[0].permitted_uses, ["workspace_analysis"]);
  assert.equal(result.prepared[0].rights_status, "customer_owned");
});
