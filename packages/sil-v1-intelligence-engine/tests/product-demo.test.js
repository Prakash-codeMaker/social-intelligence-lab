import test from "node:test";
import assert from "node:assert/strict";
import {
  sampleRows,
  sampleCsvRows,
  sampleEntities,
  serializeSampleCsv
} from "../../../src/demo-data.js";
import { prepareCsvImport } from "../../../src/csv-preflight.js";

const metrics = ["post_views", "likes", "comments"].map(metric_key => ({
  metric_key,
  unit_family: "count"
}));
const dataset = { dataset_id: "demo-dataset", client_id: "demo-client" };
const organization = { org_id: "demo-org" };
const workspace = { workspace_id: "demo-workspace" };

test("the fictional demo fixture contains three entities and sixteen unique observations", () => {
  assert.equal(sampleEntities.length, 3);
  assert.equal(sampleRows.length, 16);
  assert.equal(sampleCsvRows.length, 18);
  assert.ok(sampleRows.every(row => row.data_scope === "synthetic_demo_only"));
  assert.ok(sampleRows.every(row => row.source_reference === "SYNTHETIC-DEMO-NOT-REAL"));
  assert.ok(sampleRows.every(row => row.collection_method === "customer_upload"));
});

test("the downloadable demo CSV runs through the real preflight with the advertised counts", async () => {
  const review = await prepareCsvImport(serializeSampleCsv(), dataset, {
    metrics, organization, workspace
  });
  assert.equal(review.stats.totalRows, 18);
  assert.equal(review.stats.validUniqueRows, 16);
  assert.equal(review.stats.duplicateRowsInFile, 2);
  assert.equal(review.stats.rejectedRows, 0);
  assert.equal(review.stats.syntheticDemoRows, 18);
  assert.equal(review.stats.unknownColumns.length, 0);
  assert.equal(review.prepared.length, 16);
  assert.ok(review.alerts === undefined || Array.isArray(review.alerts));
  assert.ok(review.stats.alerts.some(alert => /synthetic/i.test(alert.title)));
  assert.equal(review.prepared[0].collection_method, "customer_upload");
});

test("demo comparison dimensions are consistent within each reporting period", () => {
  const groups = new Map();
  for (const row of sampleRows) {
    if (row.metric_key !== "post_views") continue;
    const key = [row.platform, row.metric_key, row.metric_unit, row.data_scope,
      row.collection_method, row.period_start, row.period_end].join("|");
    if (!groups.has(key)) groups.set(key, new Set());
    groups.get(key).add(row.entity_name);
  }
  assert.equal(groups.size, 2);
  for (const entities of groups.values()) {
    assert.deepEqual([...entities].sort(), ["Green Table", "Meridian Foods", "Rival Harvest"]);
  }
});
