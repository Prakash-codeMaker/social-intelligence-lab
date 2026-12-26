"use strict";

function sameId(actual, expected) {
  return typeof actual === "string"
    && typeof expected === "string"
    && actual.trim().toLowerCase() === expected.trim().toLowerCase();
}

function assertDatasetWorkspaceLinkage(dataset, expected) {
  if (!dataset || typeof dataset !== "object" || Array.isArray(dataset)) {
    throw new TypeError("Dataset read-back must be an object.");
  }
  if (!expected || typeof expected !== "object") {
    throw new TypeError("Expected dataset scope must be an object.");
  }

  const checks = [
    ["dataset_id", dataset.dataset_id, expected.datasetId],
    ["org_id", dataset.org_id, expected.orgId],
    ["workspace_id", dataset.workspace_id, expected.workspaceId],
    ["client_id", dataset.client_id, expected.clientId]
  ];
  const mismatches = checks
    .filter(([, actual, wanted]) => !sameId(actual, wanted))
    .map(([field, actual, wanted]) => ({
      field,
      actual: actual == null ? null : String(actual),
      expected: wanted == null ? null : String(wanted)
    }));

  if (mismatches.length) {
    const error = new Error(
      "Dataset read-back does not match the expected org/workspace/client scope: "
      + mismatches.map(item => item.field + "=" + String(item.actual)
        + " (expected " + String(item.expected) + ")").join(", ")
    );
    error.code = "SIL_DATASET_LINKAGE_MISMATCH";
    error.mismatches = mismatches;
    throw error;
  }

  return Object.freeze({
    dataset_id: dataset.dataset_id,
    org_id: dataset.org_id,
    workspace_id: dataset.workspace_id,
    client_id: dataset.client_id
  });
}

function buildDatasetDeletionRequest(dataset, expected, actorSubject, requestedAt) {
  if (typeof actorSubject !== "string" || !actorSubject.trim()) {
    throw new TypeError("A verified authenticated actor subject is required.");
  }
  const linked = assertDatasetWorkspaceLinkage(dataset, expected);
  const timestamp = requestedAt || new Date().toISOString();

  if (!Number.isFinite(Date.parse(timestamp))) {
    throw new TypeError("Deletion request timestamp must be a valid date.");
  }

  return {
    org_id: linked.org_id,
    workspace_id: linked.workspace_id,
    actor_subject: actorSubject,
    action: "data.deletion.requested",
    target_type: "dataset",
    target_id: linked.dataset_id,
    metadata: {
      schema: "sil/dataset-deletion-request/v1",
      requested_at: timestamp,
      requested_scope: "dataset_records_and_linked_import_metadata",
      status: "pending_operator_review",
      execution_mode: "manual_operator_required",
      customer_data_copied_into_request: false,
      note: "Synthetic CI acceptance fixture; remove through the staging operator deletion workflow."
    }
  };
}

function canDeleteMailboxForUser(userSubject, tenants) {
  if (typeof userSubject !== "string" || !userSubject.trim() || !Array.isArray(tenants)) {
    return false;
  }
  const owned = tenants.filter(tenant => tenant && tenant.user
    && tenant.user.subject === userSubject);
  return owned.every(tenant =>
    tenant.organizationDeleted === true
    || tenant.emptyTenantVerified === true
    || (Boolean(tenant.datasetId) && tenant.deletionRequestRecorded === true)
  );
}

function summarizeAcceptanceCleanup(tenants, mailboxes) {
  if (!Array.isArray(tenants) || !Array.isArray(mailboxes)) {
    throw new TypeError("Cleanup summary requires tenant and mailbox arrays.");
  }

  const pendingTenants = tenants.filter(tenant =>
    !tenant || !["not_created", "deleted"].includes(tenant.cleanupDisposition)
  );
  const pendingMailboxes = mailboxes.filter(mailbox =>
    !mailbox || mailbox.cleanupStatus !== "deleted"
  );
  const blockedTenant = pendingTenants.some(tenant =>
    !tenant || !tenant.cleanupDisposition
      || ["blocked_missing_deletion_request", "state_unconfirmed"].includes(tenant.cleanupDisposition)
  );
  const blockedMailbox = pendingMailboxes.some(mailbox =>
    !mailbox || !mailbox.cleanupStatus
      || ["retained_for_identity_safety", "delete_rejected", "delete_failed"].includes(mailbox.cleanupStatus)
  );

  return {
    cleanup_status: blockedTenant || blockedMailbox
      ? "blocked"
      : pendingTenants.length || pendingMailboxes.length
        ? "operator_action_required"
        : "complete",
    requires_operator_action: Boolean(pendingTenants.length || pendingMailboxes.length),
    pending_tenant_count: pendingTenants.length,
    pending_mailbox_count: pendingMailboxes.length
  };
}

module.exports = {
  assertDatasetWorkspaceLinkage,
  buildDatasetDeletionRequest,
  canDeleteMailboxForUser,
  summarizeAcceptanceCleanup
};
