import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const root = new URL("../../../", import.meta.url);
const read = path => readFile(new URL(path, root), "utf8");
import {
  DATASET_DELETION_REQUEST_SCHEMA,
  DATASET_RETENTION_SCHEMA,
  applyRetentionExpiry,
  buildDatasetDeletionRequestMetadata,
  buildDatasetDeletionCancellationMetadata,
  buildDatasetRetentionPolicy,
  calculateRetentionExpiry,
  datasetRetentionDays,
  excludeExpiredObservations,
  latestDatasetDeletionRequest,
  validateRetentionDays
} from "../../../src/data-lifecycle.js";

test("validates the supported retention window and rejects ambiguous values", () => {
  assert.equal(validateRetentionDays("30"), 30);
  assert.equal(validateRetentionDays(365), 365);
  assert.equal(validateRetentionDays("3650"), 3650);
  for (const value of ["", "30.5", "-1", "1e3", true, null, "abc"]) {
    assert.throws(() => validateRetentionDays(value));
  }
  assert.throws(() => validateRetentionDays(29), /between 30 and 3,650/);
  assert.throws(() => validateRetentionDays(3651), /between 30 and 3,650/);
});

test("stores an explicit future-import policy and does not imply a backfill", () => {
  const policy = buildDatasetRetentionPolicy({
    retentionDays: 180,
    configuredAt: "2026-12-25T12:00:00.000Z",
    configuredBy: "workspace-admin"
  });
  assert.deepEqual(policy, {
    schema: DATASET_RETENTION_SCHEMA,
    retention_days: 180,
    effective_scope: "future_imports_only",
    configured_at: "2026-12-25T12:00:00.000Z",
    configured_by: "workspace-admin"
  });
  assert.equal(datasetRetentionDays({ methodology: { retention_policy: policy } }), 180);
  assert.equal(datasetRetentionDays({ methodology: {} }), null);
  assert.equal(datasetRetentionDays({ methodology: { retention_policy: { ...policy, retention_days: 5 } } }), null);
  assert.throws(() => buildDatasetRetentionPolicy({ retentionDays: 90, scope: "all_existing_records" }), /future-import/);
});

test("calculates UTC expiry across month, year and leap-day boundaries", () => {
  assert.equal(
    calculateRetentionExpiry("2026-12-25T12:00:00.000Z", 30),
    "2027-01-24T12:00:00.000Z"
  );
  assert.equal(
    calculateRetentionExpiry("2028-01-30T12:00:00.000Z", 30),
    "2028-02-29T12:00:00.000Z"
  );
  assert.throws(() => calculateRetentionExpiry("not-a-date", 90), /valid import timestamp/);
});

test("applies one consistent expiry timestamp to each newly imported observation", () => {
  const expiry = "2027-12-25T12:00:00.000Z";
  const result = applyRetentionExpiry([{ metric_value: 1 }, { metric_value: 2, expires_at: null }], expiry);
  assert.deepEqual(result.map(row => row.expires_at), [expiry, expiry]);
  assert.equal(applyRetentionExpiry([], expiry).length, 0);
  assert.throws(() => applyRetentionExpiry("not-rows", expiry), /Rows must be an array/);
});

test("expired observations are excluded from reports and counted without deleting stored rows", () => {
  const rows = [
    { record_id: "expired", expires_at: "2026-12-24T00:00:00.000Z" },
    { record_id: "active", expires_at: "2026-12-26T00:00:00.000Z" },
    { record_id: "no-expiry", expires_at: null }
  ];
  const result = excludeExpiredObservations(rows, "2026-12-25T00:00:00.000Z");
  assert.deepEqual(result.rows.map(row => row.record_id), ["active", "no-expiry"]);
  assert.equal(result.expiredRowsExcluded, 1);
  assert.equal(rows.length, 3);
  assert.throws(() => excludeExpiredObservations(rows, "not-a-date"), /reference timestamp/);
});

test("deletion requests are descriptive append-only intent, not a destructive command", () => {
  const metadata = buildDatasetDeletionRequestMetadata({
    dataset: { dataset_id: "dataset-a" },
    requestedAt: "2026-12-25T12:00:00.000Z"
  });
  assert.equal(metadata.schema, DATASET_DELETION_REQUEST_SCHEMA);
  assert.equal(metadata.status, "pending_operator_review");
  assert.equal(metadata.execution_mode, "manual_operator_required");
  assert.equal(metadata.customer_data_copied_into_request, false);
  assert.match(metadata.note, /does not delete/);
  assert.throws(() => buildDatasetDeletionRequestMetadata({ dataset: {} }), /saved dataset/);
});

test("records deletion request cancellation without claiming that data was restored", () => {
  const metadata = buildDatasetDeletionCancellationMetadata({
    dataset: { dataset_id: "dataset-a" },
    priorRequestEventId: "request-event-a",
    cancelledAt: "2026-12-25T12:00:00.000Z"
  });
  assert.equal(metadata.status, "cancelled");
  assert.equal(metadata.prior_request_event_id, "request-event-a");
  assert.match(metadata.note, /does not reverse any deletion/);
  assert.throws(() => buildDatasetDeletionCancellationMetadata({
    dataset: { dataset_id: "dataset-a" }
  }), /prior deletion request event ID/);
});

test("reports the latest dataset deletion-request state without rewriting history", () => {
  const events = [
    { action: "data.deletion.requested", target_type: "dataset", target_id: "dataset-a", occurred_at: "2026-12-20T00:00:00Z" },
    { action: "data.deletion.cancelled", target_type: "dataset", target_id: "dataset-a", occurred_at: "2026-12-21T00:00:00Z" },
    { action: "data.deletion.requested", target_type: "dataset", target_id: "dataset-a", occurred_at: "2026-12-22T00:00:00Z" },
    { action: "data.deletion.completed", target_type: "dataset", target_id: "dataset-b", occurred_at: "2026-12-23T00:00:00Z" }
  ];
  assert.equal(latestDatasetDeletionRequest(events, "dataset-a").status, "pending_operator_review");
  assert.equal(latestDatasetDeletionRequest(events, "dataset-b").status, "completed");
  assert.equal(latestDatasetDeletionRequest(events, "dataset-c").status, "none");
});


test("Agency Desk applies future-import expiry and excludes expired rows from report snapshots", async () => {
  const [agency, preview] = await Promise.all([
    read("src/agency.js"),
    read("agency-preview/agency.js")
  ]);
  assert.equal(agency, preview);
  assert.match(agency, /retention_policy:retentionPolicy/);
  assert.match(agency, /const retentionDays=datasetRetentionDays\(dataset\)/);
  assert.match(agency, /retention_expires_at:retentionExpiresAt/);
  assert.match(agency, /applyRetentionExpiry\(prepared\.slice\(i,i\+100\),retentionExpiresAt\)/);
  assert.match(agency, /excludeExpiredObservations\(page,reportReadAt\)/);
  assert.match(agency, /expiredRowsExcluded\+=activePage\.expiredRowsExcluded/);
  assert.match(agency, /Expired observations excluded from this review/);
  assert.match(agency, /Expired observations excluded/);
  assert.match(agency, /expired_observations_excluded_from_this_report/);
});

test("deletion requests require a workspace admin and append metadata-only intent without deleting rows", async () => {
  const [agency, preview] = await Promise.all([
    read("src/agency.js"),
    read("agency-preview/agency.js")
  ]);
  assert.equal(agency, preview);
  assert.match(agency, /state\.currentMemberRole!=="workspace_admin"/);
  assert.match(agency, /action:"data\.deletion\.requested",target_type:"dataset"/);
  assert.match(agency, /buildDatasetDeletionRequestMetadata\(\{dataset/);
  assert.match(agency, /It will NOT delete the dataset, reports, audit history or backups/);
  assert.match(agency, /dataset remains stored until an authorized operator/);
  assert.doesNotMatch(agency, /neon\.from\("dataset_records"\)\.delete\(/);
  assert.doesNotMatch(agency, /neon\.from\("datasets"\)\.delete\(/);
});

test("retention policy and deletion history reads remain scoped to the active workspace", async () => {
  const agency = await read("src/agency.js");
  assert.match(agency, /\.eq\("org_id",state\.organization\.org_id\)\.eq\("workspace_id",state\.workspace\.workspace_id\)[\s\S]*?\.eq\("target_type","dataset"\)/);
  assert.match(agency, /data\.deletion\.requested[\s\S]*?data\.deletion\.completed/);
  const [helper, previewHelper] = await Promise.all([
    read("src/data-lifecycle.js"),
    read("agency-preview/data-lifecycle.js")
  ]);
  assert.equal(helper, previewHelper);
});


test("pending deletion blocks import, report creation, review and generation in the aligned Agency Desk bundles", async () => {
  const [agency, preview] = await Promise.all([
    read("src/agency.js"),
    read("agency-preview/agency.js")
  ]);
  assert.equal(agency, preview);
  assert.match(agency, /async function importCSV\([\\s\\S]*?assertDatasetNotPendingDeletion\(dataset,"import new observations into it"\)/);
  assert.match(agency, /async function createReport\([\\s\\S]*?assertDatasetNotPendingDeletion\(ds,"create a report from it"\)/);
  assert.match(agency, /async function openClientWorkflow\([\\s\\S]*?assertDatasetNotPendingDeletion\(dataset,"review this report"\)/);
  assert.match(agency, /async function generateReport\([\\s\\S]*?assertDatasetNotPendingDeletion\(dataset,"generate a report from it"\)/);
});

test("deletion request cancellation is workspace-admin-only and leaves an audit event", async () => {
  const agency = await read("src/agency.js");
  assert.match(agency, /async function cancelDatasetDeletionRequest\([\\s\\S]*?state\.currentMemberRole!==\"workspace_admin\"/);
  assert.match(agency, /action:\"data\.deletion\.cancelled\",target_type:\"dataset\"/);
  assert.match(agency, /buildDatasetDeletionCancellationMetadata\([\\s\\S]*?priorRequestEventId:latest\.event\.audit_event_id/);
  assert.match(agency, /cancel-dataset-deletion/);
  assert.match(agency, /It cannot restore data already deleted by an operator/);
});

test("deletion-request state is cleared when organization/workspace context is lost", async () => {
  const agency = await read("src/agency.js");
  assert.match(agency, /async function switchOrganization\([\\s\\S]*?state\.lifecycleEvents=\[\]/);
  assert.match(agency, /async function switchWorkspace\([\\s\\S]*?state\.lifecycleEvents=\[\]/);
  assert.match(agency, /function renderWorkspaceLoadError\([\\s\\S]*?state\.lifecycleEvents=\[\]/);
});
