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
const MAX_EVIDENCE_AGE_MS = 24 * 60 * 60 * 1000;
const MAX_ADMIN_SESSION_AGE_MS = 15 * 60 * 1000;
const SECRET_KEY = /(password|secret|token|otp|jwt|cookie|credential|inbox.?key)/i;
const SECRET_VALUE = /\\bBearer\\s+[A-Za-z0-9._~+/-]{12,}|\\beyJ[A-Za-z0-9_-]{10,}\\.[A-Za-z0-9_-]{10,}\\.[A-Za-z0-9_-]{8,}|(?:password|secret|access[_-]?token|refresh[_-]?token|api[_-]?key|otp|cookie)\\s*[:=]\\s*[^\\s,;]+/i;
const CASE_REFERENCE = /^SIL-RECOVERY-[A-Z0-9][A-Z0-9-]{5,63}$/;
const RFC3339_WITH_ZONE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/;

function nonEmpty(value) {
  return typeof value === "string" && value.trim().length > 0;
}

function normalizeIdentity(value) {
  return typeof value === "string" ? value.trim().toLocaleLowerCase("en-US") : "";
}

function parseTimestamp(value) {
  if (!nonEmpty(value) || !RFC3339_WITH_ZONE.test(value)) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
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

function collectSecretLikeValues(value, path = "$", found = []) {
  if (typeof value === "string") {
    if (SECRET_VALUE.test(value)) found.push(path);
    return found;
  }
  if (!value || typeof value !== "object") return found;
  for (const [key, child] of Object.entries(value)) {
    collectSecretLikeValues(child, path + "." + key, found);
  }
  return found;
}

function hasUnexpectedFields(value, allowed) {
  return Boolean(value && typeof value === "object" && !Array.isArray(value)
    && Object.keys(value).some(key => !allowed.includes(key)));
}

function evaluateOwnerRecovery(input, options = {}) {
  const blockers = [];
  const add = code => {
    if (!blockers.includes(code)) blockers.push(code);
  };

  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return { eligible: false, blockers: ["recovery_case_invalid"], actions: [] };
  }

  const nowValue = options.now instanceof Date ? options.now.getTime() : Date.now();
  if (!Number.isFinite(nowValue)) add("preflight_clock_invalid");
  if (collectSecretKeys(input).length || collectSecretLikeValues(input).length) {
    add("recovery_case_contains_secret_material");
  }
  if (hasUnexpectedFields(input, ["environment", "scope", "tenant", "adminSession", "approval", "evidence"])) {
    add("recovery_case_has_unexpected_fields");
  }

  const scope = input.scope && typeof input.scope === "object" && !Array.isArray(input.scope)
    ? input.scope : {};
  if (hasUnexpectedFields(scope, ["projectId", "branchId", "databaseName", "orgId", "workspaceId", "clientId", "datasetId", "ownerSubject"])) {
    add("recovery_case_has_unexpected_fields");
  }
  for (const key of ["projectId", "branchId", "databaseName", "orgId", "workspaceId", "clientId", "datasetId", "ownerSubject"]) {
    if (scope[key] !== RECOVERY_SCOPE[key]) add("scope_mismatch_" + key);
  }
  if (input.environment !== "staging") add("environment_must_be_staging");

  const tenant = input.tenant && typeof input.tenant === "object" && !Array.isArray(input.tenant)
    ? input.tenant : {};
  if (hasUnexpectedFields(tenant, ["authUserId", "organizationOwnerSubject", "emailVerified", "banned", "authRole", "workspaceAdminSubjects", "datasetId", "dataScope", "sourceReference", "rawContentRetained", "storageKey", "externalCopiesPresent", "latestDeletionAction"])) {
    add("recovery_case_has_unexpected_fields");
  }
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

  const admin = input.adminSession && typeof input.adminSession === "object" && !Array.isArray(input.adminSession)
    ? input.adminSession : {};
  if (hasUnexpectedFields(admin, ["authenticated", "role", "projectId", "branchId", "emailVerified", "banned", "sameOrigin", "userId", "checkedAt"])) {
    add("recovery_case_has_unexpected_fields");
  }
  if (admin.authenticated !== true || admin.role !== "admin"
      || admin.projectId !== RECOVERY_SCOPE.projectId
      || admin.branchId !== RECOVERY_SCOPE.branchId
      || admin.emailVerified !== true || admin.banned !== false
      || admin.sameOrigin !== true
      || !nonEmpty(admin.userId) || normalizeIdentity(admin.userId) === normalizeIdentity(RECOVERY_SCOPE.ownerSubject)) {
    add("separate_authenticated_neon_auth_admin_required");
  }
  const adminCheckedAt = parseTimestamp(admin.checkedAt);
  if (adminCheckedAt === null || adminCheckedAt > nowValue
      || nowValue - adminCheckedAt > MAX_ADMIN_SESSION_AGE_MS) {
    add("recovery_admin_session_attestation_stale");
  }

  const approval = input.approval && typeof input.approval === "object" && !Array.isArray(input.approval)
    ? input.approval : {};
  if (hasUnexpectedFields(approval, ["caseReference", "requestedBy", "requestedAt", "approvedBy", "approvedAt", "deliveryChannel"])) {
    add("recovery_case_has_unexpected_fields");
  }
  const caseReference = typeof approval.caseReference === "string" ? approval.caseReference.trim() : "";
  if (!CASE_REFERENCE.test(caseReference)) add("recovery_case_reference_invalid");
  const requester = normalizeIdentity(approval.requestedBy);
  const approver = normalizeIdentity(approval.approvedBy);
  if (!requester || !approver || requester === approver) {
    add("independent_second_approver_required");
  }
  if (approval.deliveryChannel !== "verified_secure_out_of_band") {
    add("secure_out_of_band_password_handoff_required");
  }

  const requestedAt = parseTimestamp(approval.requestedAt);
  const approvedAt = parseTimestamp(approval.approvedAt);
  if (requestedAt === null || approvedAt === null || requestedAt > approvedAt
      || approvedAt > nowValue || nowValue - approvedAt > MAX_EVIDENCE_AGE_MS) {
    add("recovery_approval_missing_invalid_or_stale");
  }

  const evidence = Array.isArray(input.evidence) ? input.evidence : [];
  const evidenceTypes = new Set();
  const evidenceReferences = new Set();
  for (const item of evidence) {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      add("evidence_record_invalid");
      continue;
    }
    if (hasUnexpectedFields(item, ["type", "reference", "sha256", "caseReference", "observedAt", "verifiedAt", "verifiedBy"])) {
      add("recovery_case_has_unexpected_fields");
    }
    const type = typeof item.type === "string" ? item.type.trim() : "";
    if (!REQUIRED_EVIDENCE.includes(type)) {
      add("unsupported_evidence_type");
      continue;
    }
    if (evidenceTypes.has(type)) add("duplicate_evidence_type_" + type);
    evidenceTypes.add(type);

    const reference = typeof item.reference === "string" ? item.reference.trim() : "";
    if (!reference || evidenceReferences.has(reference)) add("evidence_reference_missing_or_duplicated");
    if (reference) evidenceReferences.add(reference);

    if (item.caseReference !== caseReference) add("evidence_case_reference_mismatch");
    if (typeof item.sha256 !== "string" || !/^[a-f0-9]{64}$/i.test(item.sha256)) {
      add("evidence_sha256_invalid_" + type);
    }
    if (normalizeIdentity(item.verifiedBy) !== approver || !approver) {
      add("evidence_verifier_must_match_approver");
    }

    const observedAt = parseTimestamp(item.observedAt);
    const verifiedAt = parseTimestamp(item.verifiedAt);
    if (observedAt === null || verifiedAt === null || verifiedAt < observedAt
        || verifiedAt > nowValue || observedAt > nowValue
        || nowValue - observedAt > MAX_EVIDENCE_AGE_MS
        || (approvedAt !== null && verifiedAt > approvedAt)) {
      add("evidence_timestamp_invalid_or_stale_" + type);
    }
  }
  for (const type of REQUIRED_EVIDENCE) {
    if (!evidenceTypes.has(type)) add("missing_evidence_" + type);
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
    const stat = fs.statSync(inputPath);
    if (process.platform !== "win32" && (stat.mode & 0o077) !== 0) {
      process.stderr.write("Recovery case file permissions are too broad; restrict access (for example chmod 600).\n");
      return 2;
    }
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
    process.stderr.write("Could not evaluate the recovery case. Check the private file path and JSON syntax.\n");
    return 1;
  }
}

if (require.main === module) {
  process.exitCode = runCli();
}

module.exports = {
  RECOVERY_SCOPE,
  REQUIRED_EVIDENCE,
  MAX_EVIDENCE_AGE_MS,
  MAX_ADMIN_SESSION_AGE_MS,
  evaluateOwnerRecovery,
  runCli
};
