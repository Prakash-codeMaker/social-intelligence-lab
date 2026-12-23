import test from "node:test";
import assert from "node:assert/strict";
import { buildDatasetExportCsv, parseCsvText, prepareCsvImport } from "../../../src/csv-preflight.js";

const metrics = [{ metric_key: "post_views", unit_family: "count" }];
const dataset = { dataset_id: "dataset-1", client_id: "client-1" };
const organization = { org_id: "org-1" };
const workspace = { workspace_id: "workspace-1" };



test("dataset CSV export never upgrades unknown rights or retention to authorized false", async () => {
  const csvText = buildDatasetExportCsv([{
    platform: "instagram",
    entity_type: "brand",
    entity_name: "Legacy metadata gap",
    metric_key: "post_views",
    metric_value: 1,
    metric_unit: "views",
    period_start: "2026-12-01",
    period_end: "2026-12-07",
    data_scope: "customer_export",
    permitted_uses: ["workspace_analysis"]
  }]);
  const parsed = parseCsvText(csvText);
  assert.equal(parsed[0].rights_status, "unknown");
  assert.equal(parsed[0].raw_content_retained, "unknown");
  const imported = await prepareCsvImport(csvText,dataset,{metrics,organization,workspace});
  assert.equal(imported.prepared.length, 0);
  assert.ok(imported.rejectedRows[0].fields.includes("rights_status"));
  assert.ok(imported.rejectedRows[0].fields.includes("raw_content_retained"));
});

test("dataset CSV export preserves an empty permitted-use array as explicit none", () => {
  const csvText = buildDatasetExportCsv([{
    platform: "instagram",
    entity_type: "brand",
    entity_name: "Restricted Use",
    metric_key: "post_views",
    metric_value: 1,
    metric_unit: "views",
    period_start: "2026-12-01",
    period_end: "2026-12-07",
    data_scope: "customer_export",
    rights_status: "authorized",
    permitted_uses: [],
    raw_content_retained: false
  }]);
  const parsed = parseCsvText(csvText);
  assert.equal(parsed[0].permitted_uses, "none");
});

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

test("CSV preflight persists valid source-declared geography and explicit permitted uses", async () => {
  const headers = ["platform","entity_name","metric_key","metric_value","metric_unit","period_start","period_end","data_scope","sample_size",
    "geo_country_code","geo_country_name","geo_admin1_name","geo_admin1_code","geo_locality_name","geo_latitude","geo_longitude",
    "geo_precision","geo_source_type","geo_source_reference","geo_observed_at","geo_usage_permission",
    "rights_status","permitted_uses","license_reference","expires_at"];
  const row = ["instagram","Brand","post_views","12","count","2026-12-01","2026-12-07","customer_export","30",
    "IN","India","Maharashtra","MH","Pune","18.520","73.856","locality_centroid","customer_export",
    "exports/geo-dec-2026.csv#row-2","2026-12-05T12:00:00Z","client_reporting",
    "authorized","workspace_analysis;client_reporting","license:geo-dec-2026","2027-12-31T00:00:00Z"];
  const result = await prepareCsvImport([headers.join(","),row.join(",")].join("\n"),dataset,{metrics,organization,workspace});
  assert.equal(result.prepared.length, 1);
  assert.equal(result.prepared[0].dimensions.geography.country_code, "IN");
  assert.equal(result.prepared[0].dimensions.geography.precision, "locality_centroid");
  assert.equal(result.prepared[0].dimensions.geography.independently_verified, false);
  assert.deepEqual(result.prepared[0].permitted_uses, ["workspace_analysis","client_reporting"]);
  assert.equal(result.prepared[0].rights_status, "authorized");
  assert.equal(result.prepared[0].license_reference, "license:geo-dec-2026");
  assert.equal(result.prepared[0].expires_at, "2027-12-31T00:00:00.000Z");
  assert.equal(result.prepared[0].quality_flags.rights_status_assertion, "source_declared");
  assert.equal(result.stats.geographicClientMapEligibleRows, 1);
  assert.equal(result.stats.geographicRows, 1);
  assert.equal(result.stats.geographicCoordinateRows, 1);
  assert.equal(result.stats.geographicClientRows, 1);
});


test("geography permission alone never grants record-level client reporting use", async () => {
  const headers = [
    "platform","entity_name","metric_key","metric_value","metric_unit","period_start","period_end","data_scope",
    "geo_country_code","geo_country_name","geo_latitude","geo_longitude","geo_precision","geo_source_type",
    "geo_source_reference","geo_observed_at","geo_usage_permission"
  ];
  const values = [
    "instagram","Brand","post_views","12","count","2026-12-01","2026-12-07","customer_export",
    "IN","India","18.520","73.856","country_centroid","customer_export",
    "exports/geo.csv#row-3","2026-12-05T12:00:00Z","client_reporting"
  ];
  const result = await prepareCsvImport([headers.join(","),values.join(",")].join("\n"),dataset,{metrics,organization,workspace});
  assert.equal(result.prepared.length, 1);
  assert.deepEqual(result.prepared[0].permitted_uses, ["workspace_analysis"]);
  assert.equal(result.prepared[0].dimensions.geography.usage_permission, "client_reporting");
  assert.equal(result.stats.geographicClientRows, 1);
  assert.equal(result.stats.geographicClientMapEligibleRows, 0);
  assert.equal(result.stats.geographicClientPermissionMismatches, 1);
  assert.ok(result.stats.alerts.some(alert => /Client map permission is incomplete/.test(alert.title)));
});

test("CSV preflight validates record rights, explicit permitted uses, expiry and license reference", async () => {
  const headers = [
    "platform","entity_name","metric_key","metric_value","metric_unit","period_start","period_end","data_scope",
    "rights_status","permitted_uses","expires_at","license_reference","raw_content_retained"
  ];
  const values = ["instagram","Brand","post_views","12","count","2026-12-01","2026-12-07","customer_export",
    "authorized","workspace_analysis;client_reporting","2027-12-31","license:one","false"];
  const toCsv = row => [headers.join(","),headers.map(header => row[header] ?? "").join(",")].join("\n");
  const valid = await prepareCsvImport(toCsv(Object.fromEntries(headers.map((h,i)=>[h,values[i]]))),dataset,{metrics,organization,workspace});
  assert.deepEqual(valid.prepared[0].permitted_uses, ["workspace_analysis","client_reporting"]);
  assert.equal(valid.prepared[0].expires_at, "2027-12-31T00:00:00.000Z");
  assert.equal(valid.prepared[0].license_reference, "license:one");

  const fractional = Object.fromEntries(headers.map((h,i)=>[h,values[i]]));
  fractional.expires_at = "2027-12-31T23:59:59.123Z";
  const fractionalResult = await prepareCsvImport(toCsv(fractional),dataset,{metrics,organization,workspace});
  assert.equal(fractionalResult.prepared[0].expires_at, "2027-12-31T23:59:59.123Z");

  for (const [field,value,pattern] of [
    ["rights_status","third_party",/rights_status must be/],
    ["permitted_uses","workspace_analysis;admin",/permitted_uses may contain only/],
    ["expires_at","2027-02-30",/expires_at must be a real ISO date/],
    ["expires_at","2027-02-30T23:59:59Z",/expires_at must be a real ISO date/],
    ["expires_at","0100-02-29T00:00:00Z",/expires_at must be a real ISO date/],
    ["expires_at","2027-12-31T24:00:00Z",/expires_at must be a real ISO date/],
    ["expires_at","2027-12-31T12:00:00",/expires_at must be a real ISO date/],
    ["expires_at","2027-12-31T23:59:59.1234Z",/expires_at must be a real ISO date/],
    ["license_reference","x".repeat(501),/license_reference must be 500 characters or fewer/],
    ["raw_content_retained","true",/raw_content_retained must be false/]
  ]) {
    const row=Object.fromEntries(headers.map((h,i)=>[h,values[i]]));
    row[field]=value;
    const rejected=await prepareCsvImport(toCsv(row),dataset,{metrics,organization,workspace});
    assert.equal(rejected.prepared.length,0,field+" should be rejected");
    assert.ok(rejected.rejectedRows[0].fields.includes(field));
    assert.match(rejected.errors.join(" "),pattern);
  }

  const none=Object.fromEntries(headers.map((h,i)=>[h,values[i]]));
  none.permitted_uses="none";
  const noUse=await prepareCsvImport(toCsv(none),dataset,{metrics,organization,workspace});
  assert.deepEqual(noUse.prepared[0].permitted_uses,[]);
});

test("CSV defaults workspace use separately from uploader-attested rights", async () => {
  const csvText = [
    "platform,entity_name,metric_key,metric_value,metric_unit,period_start,period_end,data_scope",
    "instagram,Brand,post_views,12,count,2026-12-01,2026-12-07,customer_export"
  ].join("\n");
  const result=await prepareCsvImport(csvText,dataset,{metrics,organization,workspace});
  assert.equal(result.prepared[0].rights_status,"authorized");
  assert.deepEqual(result.prepared[0].permitted_uses,["workspace_analysis"]);
  assert.equal(result.prepared[0].quality_flags.rights_status_assertion,"workspace_uploader_attested");
  assert.equal(result.prepared[0].quality_flags.permitted_uses_assertion,"workspace_import_default");
  assert.equal(result.prepared[0].raw_content_retained,false);
  assert.equal(result.prepared[0].quality_flags.raw_content_retained_assertion,"workspace_import_default_false");
  assert.equal(result.stats.defaultedRightsStatus,1);
  assert.equal(result.stats.defaultedPermittedUses,1);
});


test("dataset CSV export round-trips rights, retention, expiry and source geography", async () => {
  const sourceRow = {
    platform: "instagram",
    entity_type: "brand",
    entity_name: "Northstar",
    entity_key: "northstar",
    topic_key: "launch",
    metric_key: "post_views",
    metric_value: 120,
    metric_unit: "views",
    period_start: "2026-12-01",
    period_end: "2026-12-07",
    observed_at: "2026-12-07T23:00:00.000Z",
    sample_size: 30,
    data_scope: "customer_export",
    rights_status: "customer_owned",
    permitted_uses: ["workspace_analysis", "client_reporting"],
    license_reference: "license:customer-export",
    expires_at: "2027-12-31T00:00:00.000Z",
    raw_content_retained: false,
    source_reference: "exports/northstar.csv#row-7",
    dimensions: {
      geography: {
        schema: "sil/geography/v1",
        country_code: "IN",
        country_name: "India",
        admin1_name: "Maharashtra",
        admin1_code: "MH",
        locality_name: "Pune",
        latitude: 18.52,
        longitude: 73.856,
        precision: "locality_centroid",
        coordinate_reference_system: "WGS84",
        source_type: "customer_export",
        source_reference: "exports/northstar.csv#row-7",
        observed_at: "2026-12-07T23:00:00Z",
        usage_permission: "client_reporting",
        source_assertion: "customer_declared",
        independently_verified: false
      }
    }
  };
  const csvText = buildDatasetExportCsv([sourceRow]);
  const parsed = parseCsvText(csvText);
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].rights_status, "customer_owned");
  assert.equal(parsed[0].permitted_uses, "workspace_analysis;client_reporting");
  assert.equal(parsed[0].license_reference, "license:customer-export");
  assert.equal(parsed[0].expires_at, "2027-12-31T00:00:00.000Z");
  assert.equal(parsed[0].raw_content_retained, "false");
  assert.equal(parsed[0].geo_country_code, "IN");
  assert.equal(parsed[0].geo_latitude, "18.52");
  assert.equal(parsed[0].geo_usage_permission, "client_reporting");

  const imported = await prepareCsvImport(csvText,dataset,{metrics,organization,workspace});
  assert.equal(imported.prepared.length, 1);
  assert.equal(imported.prepared[0].rights_status, "customer_owned");
  assert.deepEqual(imported.prepared[0].permitted_uses, ["workspace_analysis","client_reporting"]);
  assert.equal(imported.prepared[0].license_reference, "license:customer-export");
  assert.equal(imported.prepared[0].expires_at, "2027-12-31T00:00:00.000Z");
  assert.equal(imported.prepared[0].raw_content_retained, false);
  assert.equal(imported.prepared[0].dimensions.geography.locality_name, "Pune");
});

test("CSV preflight keeps geography optional and rejects invalid supplied geography", async () => {
  const baseRow = ["instagram","Brand","post_views","12","count","2026-12-01","2026-12-07","customer_export","30"];
  const baseHeaders = ["platform","entity_name","metric_key","metric_value","metric_unit","period_start","period_end","data_scope","sample_size"];
  const withoutGeo = await prepareCsvImport([baseHeaders.join(","),baseRow.join(",")].join("\n"),dataset,{metrics,organization,workspace});
  assert.equal(withoutGeo.prepared.length, 1);
  assert.deepEqual(withoutGeo.prepared[0].dimensions, {});
  const headers = [...baseHeaders,"geo_country_code","geo_country_name","geo_latitude","geo_longitude","geo_precision","geo_source_type","geo_source_reference","geo_observed_at","geo_usage_permission"];
  const invalid = [...baseRow,"IN","India","91","73.856","country_centroid","customer_export","exports/geo.csv","2026-12-05","workspace_analysis"];
  const rejected = await prepareCsvImport([headers.join(","),invalid.join(",")].join("\n"),dataset,{metrics,organization,workspace});
  assert.equal(rejected.prepared.length, 0);
  assert.ok(rejected.rejectedRows[0].fields.includes("geo_latitude"));
  assert.match(rejected.errors.join(" "), /geo_latitude must be between -90 and 90/);
});


test("dataset CSV export neutralizes spreadsheet formulas in untrusted text cells", () => {
  const csvText = buildDatasetExportCsv([{
    platform: "=1+1",
    entity_name: "\t=HYPERLINK('https://example.test','open')",
    entity_key: "@SUM(1,2)",
    metric_key: "-SUM(1,2)",
    metric_value: -17,
    metric_unit: "views",
    period_start: "2026-12-01",
    period_end: "2026-12-07",
    data_scope: "customer_export",
    source_reference: "+cmd|' /C calc'!A0"
  }]);
  const [row] = parseCsvText(csvText);

  assert.equal(row.platform, "'=1+1");
  assert.equal(row.entity_name, "'\t=HYPERLINK('https://example.test','open')");
  assert.equal(row.entity_key, "'@SUM(1,2)");
  assert.equal(row.metric_key, "'-SUM(1,2)");
  assert.equal(row.source_reference, "'+cmd|' /C calc'!A0");
  assert.equal(row.metric_value, "-17");
});


test("CSV preflight accepts century leap days only under Gregorian leap-year rules", async () => {
  const headers = [
    "platform","entity_name","metric_key","metric_value","metric_unit","period_start","period_end","data_scope",
    "rights_status","permitted_uses","expires_at","raw_content_retained"
  ];
  const row = ["instagram","Brand","post_views","12","count","2026-12-01","2026-12-07","customer_export",
    "authorized","workspace_analysis","0400-02-29T00:00:00Z","false"];
  const valid = await prepareCsvImport([headers.join(","),row.join(",")].join("\n"),dataset,{metrics,organization,workspace});
  assert.equal(valid.prepared.length,1);
  assert.equal(valid.prepared[0].expires_at,"0400-02-29T00:00:00.000Z");
});
