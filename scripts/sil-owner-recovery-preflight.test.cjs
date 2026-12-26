"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const {
  RECOVERY_SCOPE,
  evaluateOwnerRecovery
} = require("./sil-owner-recovery-preflight.cjs");

function validCase() {
  return {
    environment: "staging",
    scope: { ...RECOVERY_SCOPE },
    tenant: {
      authUserId: RECOVERY_SCOPE.ownerSubject,
      organizationOwnerSubject: RECOVERY_SCOPE.ownerSubject,
      emailVerified: true,
      banned: false,
      authRole: "user",
      workspaceAdminSubjects: [RECOVERY_SCOPE.ownerSubject],
      datasetId: RECOVERY_SCOPE.datasetId,
      dataScope: "synthetic_demo_only",
      sourceReference: RECOVERY_SCOPE.sourceReference,
      rawContentRetained: false,
      storageKey: null,
      externalCopiesPresent: false,
      latestDeletionAction: null
    },
    adminSession: {
      authenticated: true,
      role: "admin",
      projectId: RECOVERY_SCOPE.projectId,
      branchId: RECOVERY_SCOPE.branchId,
      emailVerified: true,
      banned: false,
      userId: "separate-neon-auth-admin"
    },
    approval: {
      caseReference: "SIL-RECOVERY-CASE-001",
      requestedBy: "operator-one",
      approvedBy: "reviewer-two",
      deliveryChannel: "verified_secure_out_of_band"
    },
    evidence: [
      { type: "github_actions_manifest", reference: "run-51900520835-artifact", verifiedBy: "reviewer-two" },
      { type: "staging_database_readback", reference: "readback-2026-12-26", verifiedBy: "reviewer-two" },
      { type: "neon_console_admin_attestation", reference: "console-review-001", verifiedBy: "reviewer-two" }
    ]
  };
}

test("allows only a fully evidenced staging recovery using a separate Auth admin", () => {
  const result = evaluateOwnerRecovery(validCase());
  assert.equal(result.eligible, true);
  assert.deepEqual(result.blockers, []);
  assert.equal(result.method, "managed_better_auth_admin_password_reset");
  assert.ok(result.actions.some(action => action.includes("admin.setUserPassword")));
  assert.ok(result.actions.some(action => action.includes("admin.revokeUserSessions")));
});

test("rejects production and mismatched Neon project or branch targets", () => {
  const input = validCase();
  input.environment = "production";
  input.scope.branchId = "production-branch";
  const result = evaluateOwnerRecovery(input);
  assert.equal(result.eligible, false);
  assert.ok(result.blockers.includes("environment_must_be_staging"));
  assert.ok(result.blockers.includes("scope_mismatch_branchId"));
});

test("requires the original subject to remain both organization owner and Auth user", () => {
  const input = validCase();
  input.tenant.authUserId = "replacement-user";
  const result = evaluateOwnerRecovery(input);
  assert.ok(result.blockers.includes("original_owner_identity_not_proven"));
});

test("rejects a tenant with a second workspace administrator or missing owner admin", () => {
  const input = validCase();
  input.tenant.workspaceAdminSubjects.push("another-admin");
  const result = evaluateOwnerRecovery(input);
  assert.ok(result.blockers.includes("sole_workspace_admin_membership_not_confirmed"));
});

test("requires the separate admin role and a live authenticated admin session", () => {
  const input = validCase();
  input.adminSession.role = "user";
  const result = evaluateOwnerRecovery(input);
  assert.ok(result.blockers.includes("separate_authenticated_neon_auth_admin_required"));
});

test("requires a distinct second approver and secure out-of-band handoff", () => {
  const input = validCase();
  input.approval.approvedBy = input.approval.requestedBy;
  input.approval.deliveryChannel = "github_comment";
  const result = evaluateOwnerRecovery(input);
  assert.ok(result.blockers.includes("independent_second_approver_required"));
  assert.ok(result.blockers.includes("secure_out_of_band_password_handoff_required"));
});

test("rejects customer data, an existing pending request, or an unexpected dataset", () => {
  const input = validCase();
  input.tenant.dataScope = "customer_provided";
  input.tenant.latestDeletionAction = "data.deletion.requested";
  const result = evaluateOwnerRecovery(input);
  assert.ok(result.blockers.includes("legacy_dataset_state_does_not_match_verified_fixture"));
});

test("requires all three independent evidence records", () => {
  const input = validCase();
  input.evidence = input.evidence.slice(0, 1);
  const result = evaluateOwnerRecovery(input);
  assert.ok(result.blockers.includes("missing_evidence_staging_database_readback"));
  assert.ok(result.blockers.includes("missing_evidence_neon_console_admin_attestation"));
});

test("never accepts secrets or credentials in the recovery case file", () => {
  const input = validCase();
  input.temporaryPassword = "should-never-be-in-this-file";
  const result = evaluateOwnerRecovery(input);
  assert.ok(result.blockers.includes("recovery_case_contains_secret_material"));
});

test("requires the evidence to be verified by the independent approver", () => {
  const input = validCase();
  input.evidence[1].verifiedBy = input.approval.requestedBy;
  const result = evaluateOwnerRecovery(input);
  assert.ok(result.blockers.includes("evidence_verifier_must_match_approver"));
});


test("rejects an administrator session from another branch", () => {
  const input = validCase();
  input.adminSession.branchId = "br-production";
  const result = evaluateOwnerRecovery(input);
  assert.ok(result.blockers.includes("separate_authenticated_neon_auth_admin_required"));
});

test("rejects an unverified or banned recovery administrator account", () => {
  const input = validCase();
  input.adminSession.emailVerified = false;
  const result = evaluateOwnerRecovery(input);
  assert.ok(result.blockers.includes("separate_authenticated_neon_auth_admin_required"));
});
