"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const {
  RECOVERY_SCOPE,
  MAX_EVIDENCE_AGE_MS,
  MAX_ADMIN_SESSION_AGE_MS,
  evaluateOwnerRecovery
} = require("./sil-owner-recovery-preflight.cjs");

const NOW = Date.parse("2026-12-26T08:30:00.000Z");
const iso = value => new Date(value).toISOString();
const digest = char => char.repeat(64);

function validCase() {
  const requestedAt = NOW - 30 * 60 * 1000;
  const approvedAt = NOW - 10 * 60 * 1000;
  const observedAt = NOW - 20 * 60 * 1000;
  const verifiedAt = NOW - 15 * 60 * 1000;
  const caseReference = "SIL-RECOVERY-CASE-001";
  return {
    environment: "staging",
    scope: {
      projectId: RECOVERY_SCOPE.projectId,
      branchId: RECOVERY_SCOPE.branchId,
      databaseName: RECOVERY_SCOPE.databaseName,
      orgId: RECOVERY_SCOPE.orgId,
      workspaceId: RECOVERY_SCOPE.workspaceId,
      clientId: RECOVERY_SCOPE.clientId,
      datasetId: RECOVERY_SCOPE.datasetId,
      ownerSubject: RECOVERY_SCOPE.ownerSubject
    },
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
      sameOrigin: true,
      userId: "separate-neon-auth-admin",
      checkedAt: iso(NOW - 2 * 60 * 1000)
    },
    approval: {
      caseReference,
      requestedBy: "operator-one",
      requestedAt: iso(requestedAt),
      approvedBy: "reviewer-two",
      approvedAt: iso(approvedAt),
      deliveryChannel: "verified_secure_out_of_band"
    },
    evidence: [
      { type: "github_actions_manifest", reference: "run-51900520835-artifact", sha256: digest("a"), caseReference,
        observedAt: iso(observedAt), verifiedAt: iso(verifiedAt), verifiedBy: "reviewer-two" },
      { type: "staging_database_readback", reference: "readback-2026-12-26", sha256: digest("b"), caseReference,
        observedAt: iso(observedAt), verifiedAt: iso(verifiedAt), verifiedBy: "reviewer-two" },
      { type: "neon_console_admin_attestation", reference: "console-review-001", sha256: digest("c"), caseReference,
        observedAt: iso(observedAt), verifiedAt: iso(verifiedAt), verifiedBy: "reviewer-two" }
    ]
  };
}

const evaluate = input => evaluateOwnerRecovery(input, { now: new Date(NOW) });

test("allows only a fully evidenced staging recovery using a separate fresh Auth admin", () => {
  const result = evaluate(validCase());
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
  const result = evaluate(input);
  assert.equal(result.eligible, false);
  assert.ok(result.blockers.includes("environment_must_be_staging"));
  assert.ok(result.blockers.includes("scope_mismatch_branchId"));
});

test("requires the original subject to remain both organization owner and Auth user", () => {
  const input = validCase();
  input.tenant.authUserId = "replacement-user";
  assert.ok(evaluate(input).blockers.includes("original_owner_identity_not_proven"));
});

test("rejects a tenant with a second workspace administrator or missing owner admin", () => {
  const input = validCase();
  input.tenant.workspaceAdminSubjects.push("another-admin");
  assert.ok(evaluate(input).blockers.includes("sole_workspace_admin_membership_not_confirmed"));
});

test("requires the separate admin role and a live same-origin authenticated admin session", () => {
  const input = validCase();
  input.adminSession.role = "user";
  assert.ok(evaluate(input).blockers.includes("separate_authenticated_neon_auth_admin_required"));
  input.adminSession.role = "admin";
  input.adminSession.sameOrigin = false;
  assert.ok(evaluate(input).blockers.includes("separate_authenticated_neon_auth_admin_required"));
});

test("rejects a stale or future admin-session attestation", () => {
  const input = validCase();
  input.adminSession.checkedAt = iso(NOW - MAX_ADMIN_SESSION_AGE_MS - 1);
  assert.ok(evaluate(input).blockers.includes("recovery_admin_session_attestation_stale"));
  input.adminSession.checkedAt = iso(NOW + 1000);
  assert.ok(evaluate(input).blockers.includes("recovery_admin_session_attestation_stale"));
});

test("requires a distinct second approver and secure out-of-band handoff", () => {
  const input = validCase();
  input.approval.approvedBy = " OPERATOR-ONE ";
  input.approval.deliveryChannel = "github_comment";
  const result = evaluate(input);
  assert.ok(result.blockers.includes("independent_second_approver_required"));
  assert.ok(result.blockers.includes("secure_out_of_band_password_handoff_required"));
});

test("rejects missing, reversed, future, or stale approval timestamps", () => {
  const input = validCase();
  input.approval.requestedAt = iso(NOW - 5 * 60 * 1000);
  input.approval.approvedAt = iso(NOW - 10 * 60 * 1000);
  assert.ok(evaluate(input).blockers.includes("recovery_approval_missing_invalid_or_stale"));
  input.approval.requestedAt = iso(NOW + 1000);
  input.approval.approvedAt = iso(NOW + 2000);
  assert.ok(evaluate(input).blockers.includes("recovery_approval_missing_invalid_or_stale"));
  input.approval.requestedAt = iso(NOW - MAX_EVIDENCE_AGE_MS - 1);
  input.approval.approvedAt = iso(NOW - MAX_EVIDENCE_AGE_MS - 1);
  assert.ok(evaluate(input).blockers.includes("recovery_approval_missing_invalid_or_stale"));
});

test("rejects customer data, an existing pending request, or an unexpected dataset", () => {
  const input = validCase();
  input.tenant.dataScope = "customer_provided";
  input.tenant.latestDeletionAction = "data.deletion.requested";
  assert.ok(evaluate(input).blockers.includes("legacy_dataset_state_does_not_match_verified_fixture"));
});

test("requires all three independent evidence records", () => {
  const input = validCase();
  input.evidence = input.evidence.slice(0, 1);
  const result = evaluate(input);
  assert.ok(result.blockers.includes("missing_evidence_staging_database_readback"));
  assert.ok(result.blockers.includes("missing_evidence_neon_console_admin_attestation"));
});

test("binds every evidence record to the same case and its SHA-256 digest", () => {
  const input = validCase();
  input.evidence[0].caseReference = "SIL-RECOVERY-CASE-999";
  input.evidence[1].sha256 = "not-a-digest";
  const result = evaluate(input);
  assert.ok(result.blockers.includes("evidence_case_reference_mismatch"));
  assert.ok(result.blockers.includes("evidence_sha256_invalid_staging_database_readback"));
});

test("rejects duplicate evidence types and duplicate references", () => {
  const input = validCase();
  input.evidence[1].type = input.evidence[0].type;
  input.evidence[1].reference = input.evidence[0].reference;
  const result = evaluate(input);
  assert.ok(result.blockers.includes("duplicate_evidence_type_github_actions_manifest"));
  assert.ok(result.blockers.includes("evidence_reference_missing_or_duplicated"));
  assert.ok(result.blockers.includes("missing_evidence_staging_database_readback"));
});

test("requires each artifact to be observed and verified before approval and within freshness window", () => {
  const input = validCase();
  input.evidence[0].observedAt = iso(NOW - MAX_EVIDENCE_AGE_MS - 1);
  input.evidence[1].verifiedAt = iso(NOW + 1000);
  const result = evaluate(input);
  assert.ok(result.blockers.includes("evidence_timestamp_invalid_or_stale_github_actions_manifest"));
  assert.ok(result.blockers.includes("evidence_timestamp_invalid_or_stale_staging_database_readback"));
});

test("requires the evidence to be verified by the independent approver", () => {
  const input = validCase();
  input.evidence[1].verifiedBy = input.approval.requestedBy;
  assert.ok(evaluate(input).blockers.includes("evidence_verifier_must_match_approver"));
});

test("rejects unsupported and malformed evidence records", () => {
  const input = validCase();
  input.evidence[0].type = "operator_claim";
  input.evidence[1] = null;
  const result = evaluate(input);
  assert.ok(result.blockers.includes("unsupported_evidence_type"));
  assert.ok(result.blockers.includes("evidence_record_invalid"));
});

test("rejects customer-data evidence with raw content or external copies", () => {
  const input = validCase();
  input.tenant.rawContentRetained = true;
  input.tenant.externalCopiesPresent = true;
  assert.ok(evaluate(input).blockers.includes("legacy_dataset_state_does_not_match_verified_fixture"));
});

test("never accepts secrets or credentials in the recovery case file", () => {
  const input = validCase();
  input.temporaryPassword = "should-never-be-in-this-file";
  assert.ok(evaluate(input).blockers.includes("recovery_case_contains_secret_material"));
});


test("rejects unexpected fields instead of silently ignoring unreviewed case data", () => {
  const input = validCase();
  input.operatorNotes = "unreviewed extra field";
  assert.ok(evaluate(input).blockers.includes("recovery_case_has_unexpected_fields"));
});

test("rejects credential-shaped values even when placed in an evidence reference", () => {
  const input = validCase();
  input.evidence[0].reference = "https://example.invalid/export?access_token=super-secret-value";
  assert.ok(evaluate(input).blockers.includes("recovery_case_contains_secret_material"));
});
