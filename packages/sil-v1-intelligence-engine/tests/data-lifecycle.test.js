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
  excludeUncompletedImportObservations,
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

test("only records from completed import batches can become report evidence", () => {
  const rows = [
    { record_id: "complete", import_id: "batch-complete" },
    { record_id: "queued", import_id: "batch-queued" },
    { record_id: "failed", import_id: "batch-failed" },
    { record_id: "unknown", import_id: "batch-unknown" },
    { record_id: "orphan", import_id: "batch-missing" },
    { record_id: "missing-id", import_id: null }
  ];
  const imports = [
    { import_id: "batch-complete", import_status: "completed" },
    { import_id: "batch-queued", import_status: "queued" },
    { import_id: "batch-failed", import_status: "failed" },
    { import_id: "batch-unknown", import_status: "unexpected" }
  ];
  const result = excludeUncompletedImportObservations(rows, imports);
  assert.deepEqual(result.rows.map(row => row.record_id), ["complete"]);
  assert.equal(result.excludedRows, 5);
  assert.equal(result.orphanRecordsExcluded, 2);
  assert.equal(result.completedImportBatches, 1);
  assert.equal(result.failedImportBatches, 1);
  assert.equal(result.pendingImportBatches, 1);
  assert.equal(result.unknownImportBatches, 1);
  assert.equal(result.unresolvedImportBatches, 2);
  assert.deepEqual(result.excludedRowsByStatus, {
    queued: 1, failed: 1, unexpected: 1, missing: 1, missing_import_id: 1
  });
  assert.throws(() => excludeUncompletedImportObservations(null, imports), /Rows must be an array/);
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
  const importStart = agency.indexOf("const importRow=await query(neon.from(\"dataset_imports\").insert({");
  const importEnd = agency.indexOf("}).select(\"*\").single());", importStart);
  assert.ok(importStart >= 0 && importEnd > importStart);
  const importPayload = agency.slice(importStart, importEnd);
  assert.doesNotMatch(importPayload, /retention_expires_at\\s*:/);
  assert.doesNotMatch(importPayload, /created_at\\s*:/);
  assert.match(agency, /applyRetentionExpiry\(prepared,persistedRetentionExpiresAt\)/);
  assert.match(agency, /neon\.rpc\("complete_dataset_import"/);
  assert.match(agency, /excludeExpiredObservations\(importGate\.rows,reportReadAt\)/);
  assert.match(agency, /expiredRowsExcluded:activeRows\.expiredRowsExcluded/);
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
  const section = (start, end) => {
    const first = agency.indexOf(start);
    const last = agency.indexOf(end, first + start.length);
    assert.ok(first >= 0 && last > first, "Expected function section: " + start);
    return agency.slice(first, last);
  };
  assert.ok(section("async function importCSV(", "function downloadTemplate(")
    .includes('await assertDatasetNotPendingDeletion(dataset,"import new observations into it",preflight?.workspaceContext||captureWorkspaceContext())'));
  assert.ok(section("async function createReport(", "function workflowNumber(")
    .includes('await assertDatasetNotPendingDeletion(ds,"create a report from it",captureWorkspaceContext())'));
  assert.ok(section("async function openClientWorkflow(", "async function recordAnalystReview(")
    .includes('await assertDatasetNotPendingDeletion(dataset,"review this report",context)'));
  assert.ok(section("async function generateReport(", "async function persistReportVersion(")
    .includes('await assertDatasetNotPendingDeletion(dataset,"generate a report from it",context)'));
});

test("protected dataset actions refresh current request state from the active tenant before proceeding", async () => {
  const agency = await read("src/agency.js");
  const refreshStart = agency.indexOf("async function refreshDatasetDeletionRequest(");
  const refreshEnd = agency.indexOf("async function assertDatasetNotPendingDeletion(", refreshStart);
  assert.ok(refreshStart >= 0 && refreshEnd > refreshStart);
  const refresh = agency.slice(refreshStart, refreshEnd);
  assert.ok(refresh.includes('neon.from("audit_events")'));
  assert.ok(refresh.includes('.eq("org_id",context.orgId).eq("workspace_id",context.workspaceId)'));
  assert.ok(refresh.includes('.eq("target_type","dataset").eq("target_id",dataset.dataset_id)'));
  assert.ok(refresh.includes('data.deletion.requested","data.deletion.cancelled"'));
  assert.ok(refresh.includes("assertWorkspaceContext(context)"));
  const reviewStart = agency.indexOf("async function recordAnalystReview(");
  const reviewEnd = agency.indexOf("async function recordGrowthPlan(", reviewStart);
  const review = agency.slice(reviewStart, reviewEnd);
  assert.ok(review.includes('await assertDatasetNotPendingDeletion(dataset,"record analyst review for it",context)'));
  assert.ok(review.lastIndexOf("await assertDatasetNotPendingDeletion(dataset") < review.indexOf("const reviewEvent=await"));
  const reportStart = agency.indexOf("async function generateReport(");
  const reportEnd = agency.indexOf("async function persistReportVersion(", reportStart);
  const report = agency.slice(reportStart, reportEnd);
  assert.ok(report.includes("loadRows:async requestedDatasetId=>"));
  assert.ok(report.includes("await assertDatasetNotPendingDeletion(datasetRecord"));
  assert.ok(report.includes("await assertDatasetNotPendingDeletion(dataset,\"download a report for it\",context)"));
});

test("deletion request cancellation is workspace-admin-only and leaves a distinct audit event", async () => {
  const agency = await read("src/agency.js");
  const start = agency.indexOf("async function cancelDatasetDeletionRequest(");
  const end = agency.indexOf("async function exportDataset(", start);
  assert.ok(start >= 0 && end > start);
  const block = agency.slice(start, end);
  assert.ok(block.includes('state.currentMemberRole!=="workspace_admin"'));
  assert.ok(block.includes('action:"data.deletion.cancelled",target_type:"dataset"'));
  assert.ok(block.includes("buildDatasetDeletionCancellationMetadata("));
  assert.ok(block.includes("priorRequestEventId:latest.event.audit_event_id"));
  assert.ok(block.includes("cannot restore data already deleted by an operator"));
  assert.ok(agency.includes('data-action="cancel-dataset-deletion"'));
});

test("deletion-request state is cleared when organization/workspace context is lost", async () => {
  const agency = await read("src/agency.js");
  const orgStart = agency.indexOf("async function switchOrganization(");
  const orgEnd = agency.indexOf("async function switchWorkspace(", orgStart);
  const workspaceEnd = agency.indexOf("function renderWorkspaceLoadError(", orgEnd);
  const errorEnd = agency.indexOf("function renderSetup(", workspaceEnd);
  assert.ok(orgStart >= 0 && orgEnd > orgStart && workspaceEnd > orgEnd && errorEnd > workspaceEnd);
  assert.ok(agency.slice(orgStart, orgEnd).includes("state.lifecycleEvents=[]"));
  assert.ok(agency.slice(orgEnd, workspaceEnd).includes("state.lifecycleEvents=[]"));
  assert.ok(agency.slice(workspaceEnd, errorEnd).includes("state.lifecycleEvents=[]"));
});

test("Agency Desk uses the database-returned import expiry for every observation batch", async () => {
  const [agency, preview] = await Promise.all([
    read("src/agency.js"),
    read("agency-preview/agency.js")
  ]);
  assert.equal(agency, preview);
  const start = agency.indexOf("const importRow=await query(neon.from(\"dataset_imports\").insert({");
  const end = agency.indexOf("function downloadTemplate()", start);
  assert.ok(start >= 0 && end > start);
  const block = agency.slice(start, end);
  assert.match(block, /String\(importRow\.retention_expires_at\|\|""\)/);
  assert.match(block, /Date\.parse\(persistedRetentionExpiresAt\)/);
  assert.doesNotMatch(block, /persistedExpiry\.toISOString\(\)/);
  assert.match(block, /applyRetentionExpiry\(prepared,persistedRetentionExpiresAt\)/);
  assert.match(block, /neon\.rpc\("complete_dataset_import"/);
  assert.doesNotMatch(block, /neon\.from\("dataset_records"\)\.insert\(/);
});

test("report and import surfaces fail closed on incomplete batches and use the atomic completion RPC", async () => {
  const [agency, preview] = await Promise.all([
    read("src/agency.js"),
    read("agency-preview/agency.js")
  ]);
  assert.equal(agency, preview);
  assert.match(agency, /excludeUncompletedImportObservations\(rawRows,importBatches\)/);
  assert.match(agency, /pending_import_batches/);
  assert.match(agency, /orphan_records_excluded/);
  assert.match(agency, /import_registry_sha256:await sha256\(JSON\.stringify\(importRegistryManifest\)\)/);
  assert.match(agency, /import_registry:\{[\s\S]*?sha256:String\(importDiagnostics\.import_registry_sha256\|\|""\)/);
  assert.match(agency, /buildWorkflowSnapshotHash\(report,dataset,records\.rows,records\.importDiagnostics\)/);
  assert.match(agency, /neon\.rpc\("complete_dataset_import"/);
  assert.doesNotMatch(agency, /neon\.from\("dataset_records"\)\.insert\(/);

  const migration = await read("packages/sil-v1-intelligence-engine/migrations/20261225_atomic_dataset_import.sql");
  assert.match(migration, /SECURITY INVOKER/);
  assert.match(migration, /FOR UPDATE/);
  assert.match(migration, /v_import\.created_by IS DISTINCT FROM sil\.current_user_id\(\)/);
  assert.match(migration, /INSERT INTO sil\.dataset_records/);
  assert.match(migration, /UPDATE sil\.dataset_imports/);
  assert.match(migration, /atomic_completion/);
  assert.match(migration, /REVOKE ALL ON FUNCTION sil\.complete_dataset_import\(uuid, jsonb\) FROM anonymous/);
  assert.match(migration, /GRANT EXECUTE ON FUNCTION sil\.complete_dataset_import\(uuid, jsonb\) TO authenticated/);
});

test("import completion is a terminal, database-reconciled state transition", async () => {
  const migration = await read("packages/sil-v1-intelligence-engine/migrations/20261225_import_state_transition_guard.sql");
  assert.match(migration, /OLD\.import_status IS DISTINCT FROM 'queued'/);
  assert.match(migration, /NEW\.import_status NOT IN \('completed', 'failed'\)/);
  assert.match(migration, /v_actual_rows <> v_expected_rows/);
  assert.match(migration, /NEW\.imported_rows IS DISTINCT FROM v_expected_rows/);
  assert.match(migration, /The reviewed import manifest is immutable while an import is queued/);
  assert.match(migration, /The reviewed new-row count cannot change when an import is completed/);
  assert.match(migration, /Completed and failed import manifests are immutable/);
  assert.match(migration, /SECURITY INVOKER|RETURNS trigger/);
  assert.match(migration, /search_path TO 'pg_catalog', 'sil'/);

  const [agency, preview] = await Promise.all([
    read("src/agency.js"),
    read("agency-preview/agency.js")
  ]);
  assert.equal(agency, preview);
  assert.match(agency, /new_rows:0/);
  assert.match(agency, /neon\.rpc\("complete_dataset_import"/);
});

test("observation inserts are limited to the authenticated owner of a queued import", async () => {
  const migration = await read("packages/sil-v1-intelligence-engine/migrations/20261225_import_record_write_guard.sql");
  assert.match(migration, /v_import_status IS DISTINCT FROM 'queued'/);
  assert.match(migration, /v_import_created_by IS DISTINCT FROM sil\.current_user_id\(\)/);
  assert.match(migration, /completed and failed imports are closed/);
  assert.match(migration, /Only the authenticated creator of the queued import may add its observations/);
  assert.match(migration, /CREATE OR REPLACE FUNCTION sil\.enforce_dataset_record_lifecycle\(\)/);
  assert.match(migration, /SET search_path TO 'pg_catalog', 'sil'/);
});

test("database lifecycle hardening makes expiry and deletion controls authoritative", async () => {
  const migration = await read("packages/sil-v1-intelligence-engine/migrations/20261225_database_lifecycle_enforcement_hardening.sql");
  assert.match(migration, /NEW\.created_at := clock_timestamp\(\)/);
  assert.match(migration, /NEW\.retention_expires_at := NEW\.created_at \+ make_interval\(days => v_days\)/);
  assert.match(migration, /Import dataset linkage, creation time and retention expiry are immutable/);
  assert.match(migration, /Only the isolated database operator can complete or reject deletion/);
  assert.match(migration, /Only a pending deletion request can be completed or rejected/);
  assert.match(migration, /Delete and verify linked observations and import metadata before deleting the dataset/);
  assert.match(migration, /backup_and_external_copy_reviewed/);
  assert.match(migration, /BEFORE DELETE ON sil\.dataset_records/);
  assert.match(migration, /BEFORE DELETE ON sil\.dataset_imports/);
  assert.match(migration, /BEFORE DELETE ON sil\.datasets/);
});

test("lifecycle migration grants only the columns needed by the Agency Desk", async () => {
  const migration = await read("packages/sil-v1-intelligence-engine/migrations/20261225_database_lifecycle_enforcement_hardening.sql");
  assert.ok(migration.includes("GRANT UPDATE (methodology) ON sil.datasets TO authenticated;"));
  assert.ok(migration.includes("GRANT UPDATE (import_status, imported_rows, rejected_rows, completed_at, validation_report)"));
  assert.ok(!migration.includes("GRANT UPDATE ON sil.datasets TO authenticated;"));
  assert.ok(!migration.includes("GRANT UPDATE ON sil.dataset_imports TO authenticated;"));
});
