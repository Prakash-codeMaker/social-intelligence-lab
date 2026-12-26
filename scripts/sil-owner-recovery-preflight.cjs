"use strict";

const RECOVERY_SCOPE = Object.freeze({
  projectId: "curly-cherry-67942393",
  branchId: "br-still-waterfall-biv3fw02",
  databaseName: "social_intelligence",
  orgId: "8ff227d1-a386-49eb-af06-96d0061c4899",
  workspaceId: "4d8456cc-bafa-4fb9-9f6f-1a50b77782ff",
  clientId: "face047a-14e9-4b04-915b-70eab9a4bffa",
  datasetId: "4e31b3bf-8113-4ae6-9e5a-66af4dfe2bfa",
  ownerSubject: "00afd044-d5b0-496e-91eb-c1cd84f6a150",
  sourceReference: "SYNTHETIC-DEMO-NOT-REAL-51900520835"
});

const REQUIRED_EVIDENCE = Object.freeze([
  "github_actions_manifest",
  "staging_database_readback",
  "neon_console_admin_attestation"
]);

const SECRET_KEY = /(password|secret|token|otp|jwt|cookie|credential|inbox.?key)/i;

function nonEmpty(value) {
  return typeof value === "string" && value.trim().length > 0;
}

function collectSecretKeys(value, path = "$", found = []) {
  if (!value || typeof value !== "object") return found;
  for (const [key, child] of Object.entries(value)) {
    const next = path + "." + key;
    if (SECRET_KEY.test(key)) found.push(next);
    if (child && typeof child === "object") collectSecretKeys(child, next, found);
  }
  return found;
}

function evaluateOwnerRecovery(input) {
  const blockers = [];
  const add = (code) => {
    if (!blockers.includes(code)) blockers.push(code);
  };

  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return { eligible: false, blockers: ["recovery_case_invalid"], actions: [] };
  }

  if (collectSecretKeys(input).length) add("recovery_case_contains_secret_material");

  const scope = input.scope || {};
  for (const key of ["projectId", "branchId", "databaseName", "orgId", "workspaceId", "clientId", "datasetId", "ownerSubject"]) {
    if (scope[key] !== RECOVERY_SCOPE[key]) add("scope_mismatch_" + key);
  }
  if (input.environment !== "staging") add("environment_must_be_staging");

  const tenant = input.tenant || {};
  if (tenant.authUserId !== RECOVERY_SCOPE.ownerSubject
      || tenant.organizationOwnerSubject !== RECOVERY_SCOPE.ownerSubject) {
    add("original_owner_identity_not_proven");
  }
  if (tenant.datasetId !== RECOVERY_SCOPE.datasetId
      || tenant.dataScope !== "synthetic_demo_only"
      || tenant.sourceReference !== RECOVERY_SCOPE.sourceReference
      || tenant.rawContentRetained !== false
      || tenant.storageKey !== null
      || tenant.externalCopiesPresent !== false
      || tenant.latestDeletionAction !== null) {
    add("legacy_dataset_state_does_not_match_verified_fixture");
  }
  if (tenant.emailVerified !== true || tenant.banned !== false || tenant.authRole !== "user") {
    add("auth_account_state_not_eligible");
  }
  if (!Array.isArray(tenant.workspaceAdminSubjects)
      || tenant.workspaceAdminSubjects.length !== 1
      || tenant.workspaceAdminSubjects[0] !== RECOVERY_SCOPE.ownerSubject) {
    add("sole_workspace_admin_membership_not_confirmed");
  }

  const admin = input.adminSession || {};
  if (admin.authenticated !== true || admin.role !== "admin"
      || admin.projectId !== RECOVERY_SCOPE.projectId
      || admin.branchId !== RECOVERY_SCOPE.branchId
      || admin.emailVerified !== true || admin.banned !== false
      || !nonEmpty(admin.userId) || admin.userId === RECOVERY_SCOPE.ownerSubject) {
    add("separate_authenticated_neon_auth_admin_required");
  }

  const approval = input.approval || {};
  if (!nonEmpty(approval.caseReference)) add("recovery_case_reference_required");
  if (!nonEmpty(approval.requestedBy) || !nonEmpty(approval.approvedBy)
      || approval.requestedBy === approval.approvedBy) {
    add("independent_second_approver_required");
  }
  if (approval.deliveryChannel !== "verified_secure_out_of_band") {
    add("secure_out_of_band_password_handoff_required");
  }

  const evidence = Array.isArray(input.evidence) ? input.evidence : [];
  const evidenceTypes = new Set();
  for (const item of evidence) {
    if (!item || !nonEmpty(item.type) || !nonEmpty(item.reference)
        || !nonEmpty(item.verifiedBy)) continue;
    evidenceTypes.add(item.type);
  }
  for (const type of REQUIRED_EVIDENCE) {
    if (!evidenceTypes.has(type)) add("missing_evidence_" + type);
  }
  if (evidence.some(item => item && item.verifiedBy
      && item.verifiedBy !== approval.approvedBy)) {
    add("evidence_verifier_must_match_approver");
  }

  const eligible = blockers.length === 0;
  return {
    eligible,
    blockers,
    method: eligible ? "managed_better_auth_admin_password_reset" : null,
    actions: eligible ? [
      "Use the authenticated Neon Auth admin session to call admin.setUserPassword for the exact existing Auth user ID.",
      "Immediately call admin.revokeUserSessions for that same user ID.",
      "Deliver the temporary password only through the independently verified secure out-of-band channel; never log or commit it.",
      "Have the owner sign in normally with the existing email and temporary password. Do not impersonate the user or change the Auth user ID.",
      "Verify the new session JWT subject and sil.current_user_id() both equal the original owner subject.",
      "Have that authenticated workspace administrator submit data.deletion.requested through the existing guarded workflow.",
      "Only after the request is durably recorded may the isolated staging operator perform the existing guarded deletion workflow."
    ] : []
  };
}

function runCli(argv = process.argv) {
  const inputPath = argv[2];
  if (!inputPath) {
    process.stderr.write("Usage: node scripts/sil-owner-recovery-preflight.cjs <private-recovery-case.json>\n");
    return 1;
  }

  try {
    const fs = require("node:fs");
    const input = JSON.parse(fs.readFileSync(inputPath, "utf8"));
    const result = evaluateOwnerRecovery(input);
    process.stdout.write(JSON.stringify({
      eligible: result.eligible,
      blockers: result.blockers,
      method: result.method,
      actions: result.actions
    }, null, 2) + "\n");
    return result.eligible ? 0 : 2;
  } catch (error) {
    process.stderr.write("Could not evaluate the recovery case: " + String(error.message || error) + "\n");
    return 1;
  }
}

if (require.main === module) {
  process.exitCode = runCli();
}

module.exports = {
  RECOVERY_SCOPE,
  REQUIRED_EVIDENCE,
  evaluateOwnerRecovery,
  runCli
};
