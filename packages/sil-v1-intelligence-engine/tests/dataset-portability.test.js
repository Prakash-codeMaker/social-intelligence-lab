import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { webcrypto } from "node:crypto";
import {
  DATASET_EXPORT_FIELDS,
  buildDatasetExportCsv,
  buildDatasetExportPackage,
  loadAllDatasetRows,
  verifyDatasetExportPackage
} from "../../../src/dataset-portability.js";

const root = new URL("../../../", import.meta.url);
const read = path => readFile(new URL(path, root), "utf8");
const identity = {
  organization: { org_id: "org-a", name: "Agency A" },
  workspace: { workspace_id: "workspace-a", name: "Client portfolio", timezone: "Asia/Kolkata" },
  dataset: { dataset_id: "dataset-a", name: "December metrics", dataset_kind: "customer_upload", status: "active" },
  client: { client_id: "client-a", name: "Northstar", industry: "Retail", region: "India" }
};

function rows(count) {
  return Array.from({ length: count }, (_, index) => ({
    record_id: "record-" + String(index + 1).padStart(4, "0"),
    record_fingerprint: "fingerprint-" + index,
    import_id: "import-a",
    platform: "Instagram",
    entity_name: "Northstar",
    metric_key: "post_views",
    metric_value: index + 10,
    metric_unit: "views",
    period_start: "2026-12-01",
    period_end: "2026-12-07",
    permitted_uses: ["workspace_analysis"],
    quality_flags: { source: "customer_upload" }
  }));
}

test("loads every dataset page and stops only after a short page", async () => {
  const source = rows(1201);
  const calls = [];
  const result = await loadAllDatasetRows({
    pageSize: 500,
    fetchPage: async (offset, size) => {
      calls.push({ offset, size });
      return source.slice(offset, offset + size);
    }
  });
  assert.equal(result.length, 1201);
  assert.deepEqual(calls, [
    { offset: 0, size: 500 },
    { offset: 500, size: 500 },
    { offset: 1000, size: 500 }
  ]);
  assert.equal(result[1200].record_id, "record-1201");
});

test("uses a one-row boundary probe when a dataset exactly reaches the export cap", async () => {
  const source = rows(4);
  const calls = [];
  const result = await loadAllDatasetRows({
    pageSize: 2,
    maxRecords: 4,
    fetchPage: async (offset, size) => {
      calls.push({ offset, size });
      return source.slice(offset, offset + size);
    }
  });
  assert.equal(result.length, 4);
  assert.deepEqual(calls, [
    { offset: 0, size: 2 },
    { offset: 2, size: 2 },
    { offset: 4, size: 1 }
  ]);
});

test("refuses to silently produce a partial export above the configured cap", async () => {
  const source = rows(5);
  await assert.rejects(loadAllDatasetRows({
    pageSize: 2,
    maxRecords: 4,
    fetchPage: async (offset, size) => source.slice(offset, offset + size)
  }), /exceeds the 50,000-record self-serve export limit/);
});

test("rejects invalid page readers and invalid page responses", async () => {
  await assert.rejects(loadAllDatasetRows({ fetchPage: null }), /fetchPage must be a function/);
  await assert.rejects(loadAllDatasetRows({ fetchPage: async () => ({ rows: [] }) }), /invalid page/);
  await assert.rejects(loadAllDatasetRows({ pageSize: 0, fetchPage: async () => [] }), /pageSize/);
});

test("builds a complete portable package with deterministic record ordering and safe metadata", async () => {
  const source = rows(2).reverse();
  const pack = await buildDatasetExportPackage({
    ...identity,
    rows: source,
    importBatches: [{ import_id: "import-a", file_name: "metrics.csv", file_sha256: "a".repeat(64), internal_secret: "omit" }],
    sourceConnections: [{ source_connection_id: "source-a", platform: "Instagram", access_token: "omit" }],
    metricDefinitions: [{ metric_key: "post_views", display_name: "Post views", unit_family: "count" }],
    exportedAt: "2026-12-24T10:00:00.000Z",
    cryptoProvider: webcrypto
  });
  assert.equal(pack.schema_version, "sil/dataset-portability/1.0");
  assert.equal(pack.record_count, 2);
  assert.equal(pack.records[0].record_id, "record-0001");
  assert.equal(pack.records[1].record_id, "record-0002");
  assert.equal(pack.import_batches[0].file_sha256, "a".repeat(64));
  assert.equal("internal_secret" in pack.import_batches[0], false);
  assert.equal("access_token" in pack.source_connections[0], false);
  assert.equal(pack.records[0].quality_flags.source, "customer_upload");
});

test("verifies an untouched portable export and detects changes to data or metadata", async () => {
  const pack = await buildDatasetExportPackage({
    ...identity, rows: rows(2), cryptoProvider: webcrypto
  });
  const verified = await verifyDatasetExportPackage(JSON.stringify(pack), webcrypto);
  assert.equal(verified.recordCount, 2);
  assert.equal(verified.datasetName, "December metrics");
  assert.match(verified.digest, /^[a-f0-9]{64}$/);

  const changedRecord = structuredClone(pack);
  changedRecord.records[0].metric_value += 1;
  await assert.rejects(verifyDatasetExportPackage(JSON.stringify(changedRecord), webcrypto), /checksum does not match/);

  const changedMetadata = structuredClone(pack);
  changedMetadata.dataset.name = "Changed dataset";
  await assert.rejects(verifyDatasetExportPackage(JSON.stringify(changedMetadata), webcrypto), /checksum does not match/);
});

test("rejects malformed packages, mismatched row counts and duplicate record IDs", async () => {
  await assert.rejects(verifyDatasetExportPackage("{", webcrypto), /not valid JSON/);
  const pack = await buildDatasetExportPackage({ ...identity, rows: rows(1), cryptoProvider: webcrypto });
  await assert.rejects(verifyDatasetExportPackage(JSON.stringify({ ...pack, record_count: 2 }), webcrypto), /record count/);
  const duplicate = { ...pack, records: [pack.records[0], pack.records[0]], record_count: 2 };
  await assert.rejects(verifyDatasetExportPackage(JSON.stringify(duplicate), webcrypto), /repeated record ID/);
});

test("exports all supported provenance fields as properly escaped CSV", () => {
  const row = {
    record_id: "id-1",
    entity_name: 'Northstar, "Retail"',
    metric_value: 12,
    quality_flags: { note: "first line\nsecond line" },
    permitted_uses: ["workspace_analysis", "client_reporting"]
  };
  const csv = buildDatasetExportCsv([row]);
  assert.ok(csv.startsWith(DATASET_EXPORT_FIELDS.map(field => '"' + field + '"').join(",") + "\r\n"));
  assert.ok(csv.includes('"Northstar, ""Retail"""'));
  assert.ok(csv.includes('"[""workspace_analysis"",""client_reporting""]"'));
  assert.ok(csv.includes('"{""note"":""first line\\nsecond line""}"'));
});

test("neutralizes spreadsheet formula prefixes in exported text cells", () => {
  const csv = buildDatasetExportCsv([{
    record_id: "id-formula",
    entity_name: '=HYPERLINK("https://bad.example","click")',
  assert.ok(csv.includes('"\\'  +IMPORTXML(1,2)"'));
    source_reference: "@SUM(1,2)"
  }]);
  assert.ok(csv.includes('"\'=HYPERLINK(""https://bad.example"",""click"")"'));
  assert.ok(csv.includes('"  \'+IMPORTXML(1,2)"'));
  assert.ok(csv.includes('"\'@SUM(1,2)"'));
});

test("refuses to create an archive larger than the offline verifier can process", async () => {
  await assert.rejects(
    buildDatasetExportPackage({ ...identity, rows: rows(1), cryptoProvider: webcrypto, maxPackageBytes: 100 }),
    /exceeds the 100 MB offline verification limit/
  );
});

test("keeps the deployed Agency Desk source and static preview copies in parity", async () => {
  const [sourceAgency, previewAgency, sourceHelper, previewHelper, sourceVerifier, previewVerifier] = await Promise.all([
    read("src/agency.js"),
    read("agency-preview/agency.js"),
    read("src/dataset-portability.js"),
    read("agency-preview/dataset-portability.js"),
    read("src/verify.html"),
    read("agency-preview/verify.html")
  ]);
  assert.equal(sourceAgency, previewAgency);
  assert.equal(sourceHelper, previewHelper);
  assert.equal(sourceVerifier, previewVerifier);
  assert.match(sourceAgency, /\.eq\("org_id",context\.orgId\)/);
  assert.match(sourceAgency, /\.eq\("workspace_id",context\.workspaceId\)/);
  assert.match(sourceAgency, /\.range\(offset,offset\+size-1\)/);
  assert.match(sourceAgency, /Export all records · CSV \+ JSON/);
});
