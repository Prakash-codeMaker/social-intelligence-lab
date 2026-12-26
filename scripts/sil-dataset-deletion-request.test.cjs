"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const {
  assertDatasetWorkspaceLinkage,
  buildDatasetDeletionRequest,
  canDeleteMailboxForUser
} = require("./sil-dataset-deletion-request.cjs");

const scope = {
  datasetId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  orgId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
  workspaceId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
  clientId: "dddddddd-dddd-4ddd-8ddd-dddddddddddd"
};
const dataset = {
  dataset_id: scope.datasetId,
  org_id: scope.orgId,
  workspace_id: scope.workspaceId,
  client_id: scope.clientId
};

test("accepts a dataset whose read-back matches the exact org/workspace/client scope", () => {
  assert.deepEqual(assertDatasetWorkspaceLinkage(dataset, scope), dataset);
});

test("compares UUID identifiers case-insensitively", () => {
  assert.doesNotThrow(() => assertDatasetWorkspaceLinkage({
    ...dataset,
    dataset_id: scope.datasetId.toUpperCase()
  }, scope));
});

test("rejects a dataset that belongs to a different workspace", () => {
  assert.throws(
    () => assertDatasetWorkspaceLinkage({ ...dataset, workspace_id: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee" }, scope),
    error => error.code === "SIL_DATASET_LINKAGE_MISMATCH"
      && error.mismatches.some(item => item.field === "workspace_id")
  );
});

test("rejects a missing read-back row instead of treating it as an empty fixture", () => {
  assert.throws(
    () => assertDatasetWorkspaceLinkage(null, scope),
    /read-back must be an object/i
  );
});

test("builds a deletion request only from verified dataset linkage", () => {
  const request = buildDatasetDeletionRequest(dataset, scope, "verified-subject", "2026-12-26T05:00:00.000Z");
  assert.equal(request.org_id, scope.orgId);
  assert.equal(request.workspace_id, scope.workspaceId);
  assert.equal(request.actor_subject, "verified-subject");
  assert.equal(request.action, "data.deletion.requested");
  assert.equal(request.target_type, "dataset");
  assert.equal(request.target_id, scope.datasetId);
  assert.equal(request.metadata.schema, "sil/dataset-deletion-request/v1");
  assert.equal(request.metadata.execution_mode, "manual_operator_required");
  assert.equal(request.metadata.customer_data_copied_into_request, false);
});

test("does not construct a deletion request if any scope identifier differs", () => {
  assert.throws(
    () => buildDatasetDeletionRequest(
      { ...dataset, org_id: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee" },
      scope,
      "verified-subject"
    ),
    error => error.code === "SIL_DATASET_LINKAGE_MISMATCH"
  );
});

test("rejects unverified actors and invalid request timestamps", () => {
  assert.throws(() => buildDatasetDeletionRequest(dataset, scope, ""), /authenticated actor/i);
  assert.throws(() => buildDatasetDeletionRequest(dataset, scope, "verified-subject", "not-a-date"), /valid date/i);
});

test("keeps the OTP mailbox when a data-bearing tenant lacks a deletion request", () => {
  const tenants = [{
    user: { subject: "owner-a" },
    datasetId: scope.datasetId,
    deletionRequestRecorded: false
  }];
  assert.equal(canDeleteMailboxForUser("owner-a", tenants), false);
});

test("allows mailbox cleanup after a deletion request is durably recorded", () => {
  const tenants = [{
    user: { subject: "owner-a" },
    datasetId: scope.datasetId,
    deletionRequestRecorded: true
  }];
  assert.equal(canDeleteMailboxForUser("owner-a", tenants), true);
});

test("preserves the OTP mailbox for an empty tenant until owner deletion is confirmed", () => {
  const tenants = [{
    user: { subject: "owner-b" },
    datasetId: null,
    organizationDeleted: false,
    deletionRequestRecorded: false
  }];
  assert.equal(canDeleteMailboxForUser("owner-b", tenants), false);
});

test("allows mailbox cleanup after the verified owner confirms the empty tenant", () => {
  const tenants = [{
    user: { subject: "owner-b" },
    datasetId: null,
    organizationDeleted: false,
    emptyTenantVerified: true,
    deletionRequestRecorded: false
  }];
  assert.equal(canDeleteMailboxForUser("owner-b", tenants), true);
});

test("allows mailbox cleanup after an empty organization is deleted by the operator", () => {
  const tenants = [{
    user: { subject: "owner-b" },
    datasetId: null,
    organizationDeleted: true,
    emptyTenantVerified: true,
    deletionRequestRecorded: false
  }];
  assert.equal(canDeleteMailboxForUser("owner-b", tenants), true);
});

test("does not treat a missing tenant inventory as proof of cleanup for an identified owner", () => {
  const tenants = [{
    user: { subject: "owner-b" },
    datasetId: null,
    organizationDeleted: false,
    deletionRequestRecorded: false
  }];
  assert.equal(canDeleteMailboxForUser("owner-b", tenants), false);
});
