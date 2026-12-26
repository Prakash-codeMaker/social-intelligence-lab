# SIL legacy staging owner recovery

Updated: 2026-12-26

## Purpose and safety boundary

This runbook restores access to the **existing** Neon Auth user that owns the preserved SIL staging fixture. It does not create a replacement owner, transfer ownership, impersonate the old account, edit membership rows, or weaken the dataset-deletion trigger.

The supported recovery mechanism is Managed Better Auth's Admin plugin:
- An authenticated project Auth administrator can call `admin.setUserPassword({ userId, newPassword })`.
- The administrator can immediately invalidate existing sessions with `admin.revokeUserSessions({ userId })`.
- After an independently approved reset, the owner signs in normally as the same existing account. The resulting JWT subject must remain the original `sil.organizations.owner_subject` and `sil.workspace_members.user_subject`.

Neon documents the Admin plugin methods and its requirements here:
- [Managed Better Auth Admin plugin](https://neon.com/docs/auth/guides/plugins/admin)
- [Neon admin dashboard example](https://neon.com/guides/admin-dashboard-neon-auth)

Admin plugin operations require an authenticated session with HTTP-only cookies on the same site as the Managed Better Auth API. A database-owner SQL session, a Neon API key, or an Auth JWT alone is not a substitute for that admin browser session.

## Verified legacy fixture

Read-only verification on 2026-12-26 confirmed the following on the isolated staging branch:

| Field | Verified value |
| --- | --- |
| Neon project | `curly-cherry-67942393` |
| Neon branch | `br-still-waterfall-biv3fw02` (`sil-data-engine-v1`) |
| Database | `social_intelligence` |
| Organization | `8ff227d1-a386-49eb-af06-96d0061c4899` |
| Workspace | `4d8456cc-bafa-4fb9-9f6f-1a50b77782ff` |
| Client | `face047a-14e9-4b04-915b-70eab9a4bffa` |
| Dataset | `4e31b3bf-8113-4ae6-9e5a-66af4dfe2bfa` |
| Original owner / Auth subject | `00afd044-d5b0-496e-91eb-c1cd84f6a150` |
| Workspace admins | Exactly one; the original subject above |
| Auth account | `emailVerified=true`, `banned=false`, role `user` |
| Dataset evidence | `data_scope=synthetic_demo_only` |
| Synthetic marker | `SYNTHETIC-DEMO-NOT-REAL-51900520835` |
| Raw content retention | `false` |
| Import storage key | `NULL` |
| Latest deletion-state audit event | None |

The Auth subject, organization owner subject, and only workspace-admin subject match. No legitimate `data.deletion.requested` event exists, so the database guard correctly refuses operator deletion at present.

The staging branch currently has **zero Neon Auth users with role `admin`**. The old Auth user is still role `user`; no recovery administrator has been provisioned. This is the current operational blocker.

## Why the disposable inbox is not recoverable

The original CI identity used a TempMailKey API inbox that was manually deleted. TempMailKey states that the inbox key is stored only as a one-way hash, a lost key cannot be recovered, and a manually deleted inbox cannot be reopened. It also states that API-created inboxes cannot be reopened after expiry. See the [TempMailKey developer documentation](https://tempmailkey.com/developers) and [official explanation of deleted inboxes](https://tempmailkey.com/blog/what-happens-when-temporary-email-expires).

Do not try to recreate the same address, recover a key from Neon, or use the mailbox address alone as proof of ownership.

## Recovery prerequisites

1. **Provision a dedicated, permanent, verified recovery-admin account.** Use a mailbox controlled by the authorized SIL staging operator, not a disposable inbox or customer account. The account must be separate from the legacy owner and must not be added to the SIL workspace.
2. **Select and verify the exact staging branch before granting admin.** In the Neon Console:
   - Open project `curly-cherry-67942393`.
   - Select branch `sil-data-engine-v1` and verify its ID is exactly `br-still-waterfall-biv3fw02`.
   - Only then open **Auth → Users**. Locate the dedicated recovery-admin account by its permanent, verified email and confirm it is not the legacy owner.
   - Open that user's three-dot menu and select **Make admin**. Neon documents this Console action as the bootstrap path for the first Admin user.
   - Refresh the same branch's **Auth → Users** view and verify the account now has the `admin` role, `emailVerified=true`, and `banned=false`. Record only the non-secret Auth user ID and a reference to the Console attestation.

   **Branch boundary:** Managed Better Auth operates at the branch level; each branch has independent Auth configuration and user state. An Admin grant on `main`, production, or any other branch does not satisfy this staging recovery gate. Stop if the selected project or branch ID differs from the exact values above. See [Neon's branch-level Managed Better Auth documentation](https://neon.com/docs/auth/guides/manage-auth-api).
3. Sign in to the protected same-origin internal admin surface with that account and verify the authenticated session is for this exact staging project/branch and has the `admin` role. Do not use impersonation. Record the session check time; the preflight requires it to be no more than 15 minutes old.
4. Open a recovery case with a unique case reference and a distinct requester and second approver. The second approver must review all three evidence classes:
   - GitHub Actions run/artifact proving the CI identity was created for the synthetic acceptance fixture.
   - A fresh read-only staging database read-back proving exact organization, workspace, client, dataset, Auth subject and sole workspace-admin linkage.
   - Neon Console confirmation that the recovery-admin account is a separate, authenticated Auth administrator on this exact staging branch.
5. Export or capture each evidence item to a private local file. Compute its SHA-256 digest over the exact bytes reviewed. Record the artifact reference, digest, observation time, verification time, case reference and verifier. The second approver must verify each item directly from its source.
6. Agree on a secure out-of-band channel controlled by the authorized recipient for the temporary password. The password must never appear in Git, a PR, an issue, a CI artifact, a log, or this recovery case file.

The dedicated admin identity is an Auth administration role, not a SIL workspace membership. Do not add it to the legacy workspace or change the original owner's role.

## Fail-closed preflight

Create a **private local** JSON case file. Do not commit it. The file contains IDs, timestamps, evidence references and hashes only; it must not contain a password, OTP, Auth token, cookie, inbox key or other credential. Restrict its access (on macOS/Linux, for example, create it with `umask 077` or run `chmod 600 /secure/path/sil-owner-recovery-case.json`).

The following is the required structure. Replace the illustrative timestamps, IDs for the recovery admin and evidence references with the values from the live case. Each evidence item must have its own unique reference and the SHA-256 digest of the exact file or export reviewed.

```json
{
  "environment": "staging",
  "scope": {
    "projectId": "curly-cherry-67942393",
    "branchId": "br-still-waterfall-biv3fw02",
    "databaseName": "social_intelligence",
    "orgId": "8ff227d1-a386-49eb-af06-96d0061c4899",
    "workspaceId": "4d8456cc-bafa-4fb9-9f6f-1a50b77782ff",
    "clientId": "face047a-14e9-4b04-915b-70eab9a4bffa",
    "datasetId": "4e31b3bf-8113-4ae6-9e5a-66af4dfe2bfa",
    "ownerSubject": "00afd044-d5b0-496e-91eb-c1cd84f6a150"
  },
  "tenant": {
    "authUserId": "00afd044-d5b0-496e-91eb-c1cd84f6a150",
    "organizationOwnerSubject": "00afd044-d5b0-496e-91eb-c1cd84f6a150",
    "emailVerified": true,
    "banned": false,
    "authRole": "user",
    "workspaceAdminSubjects": ["00afd044-d5b0-496e-91eb-c1cd84f6a150"],
    "datasetId": "4e31b3bf-8113-4ae6-9e5a-66af4dfe2bfa",
    "dataScope": "synthetic_demo_only",
    "sourceReference": "SYNTHETIC-DEMO-NOT-REAL-51900520835",
    "rawContentRetained": false,
    "storageKey": null,
    "externalCopiesPresent": false,
    "latestDeletionAction": null
  },
  "adminSession": {
    "authenticated": true,
    "role": "admin",
    "projectId": "curly-cherry-67942393",
    "branchId": "br-still-waterfall-biv3fw02",
    "emailVerified": true,
    "banned": false,
    "sameOrigin": true,
    "userId": "[separate Neon Auth admin user ID]",
    "checkedAt": "2026-12-26T08:19:00.000Z"
  },
  "approval": {
    "caseReference": "SIL-RECOVERY-CASE-001",
    "requestedBy": "[stable requester account ID]",
    "requestedAt": "2026-12-26T08:00:00.000Z",
    "approvedBy": "[different stable approver account ID]",
    "approvedAt": "2026-12-26T08:10:00.000Z",
    "deliveryChannel": "verified_secure_out_of_band"
  },
  "evidence": [
    {
      "type": "github_actions_manifest",
      "reference": "[private artifact path or immutable run/artifact reference]",
      "sha256": "[64 hexadecimal characters]",
      "caseReference": "SIL-RECOVERY-CASE-001",
      "observedAt": "2026-12-26T07:45:00.000Z",
      "verifiedAt": "2026-12-26T07:50:00.000Z",
      "verifiedBy": "[same stable approver account ID]"
    },
    {
      "type": "staging_database_readback",
      "reference": "[private read-only export path or immutable reference]",
      "sha256": "[64 hexadecimal characters]",
      "caseReference": "SIL-RECOVERY-CASE-001",
      "observedAt": "2026-12-26T07:45:00.000Z",
      "verifiedAt": "2026-12-26T07:55:00.000Z",
      "verifiedBy": "[same stable approver account ID]"
    },
    {
      "type": "neon_console_admin_attestation",
      "reference": "[private Console evidence path or immutable reference]",
      "sha256": "[64 hexadecimal characters]",
      "caseReference": "SIL-RECOVERY-CASE-001",
      "observedAt": "2026-12-26T07:45:00.000Z",
      "verifiedAt": "2026-12-26T08:00:00.000Z",
      "verifiedBy": "[same stable approver account ID]"
    }
  ]
}
```

Timestamp requirements:
- Use RFC 3339 timestamps with an explicit timezone.
- The approval request must not be later than approval. Approval must be in the past and no more than 24 hours old when preflight runs.
- Each evidence item must have been observed and verified before approval, must not be future-dated, and must be no more than 24 hours old at preflight time.
- The recovery-admin session check must be in the past and no more than 15 minutes old when preflight runs.
- Each required evidence type must appear exactly once, have a unique reference, match the same case reference, include a 64-character SHA-256 hex digest, and be verified by the independent approver.

Run:

```bash
node scripts/sil-owner-recovery-preflight.cjs /secure/path/sil-owner-recovery-case.json
node --test scripts/sil-owner-recovery-preflight.test.cjs
```

The preflight only emits `eligible`, blocker codes and the approved action plan. It rejects unrecognized fields and common credential-shaped values as defense in depth; it is not a general secret scanner, so do not put secrets in any field. On POSIX systems it refuses a recovery-case file that grants group or other users any permissions. It does not call Neon, cryptographically authenticate the admin browser session, change credentials, grant roles, or mutate the database. The `sameOrigin`, session and evidence fields are operator attestations; the independent approver must verify the underlying sources directly. SHA-256 provides file-integrity comparison, not proof that a source is authentic. The program is a consistency gate, not a replacement for identity verification or two-person authorization. It is deliberately pinned to the exact staging scope above; a production or other-branch target is rejected.

## Admin-assisted credential recovery

Only after the preflight passes and the second approver has signed off:

1. In the same-origin protected admin application, use the documented SDK Admin API to locate the exact Auth user by both its user ID and email. Do not select by email alone.
2. Generate a high-entropy temporary password locally in memory. Do not write it to a file, terminal transcript, telemetry, CI output or ticket.
3. Call the supported methods in sequence:

```ts
await authClient.admin.setUserPassword({
  userId: originalOwnerAuthUserId,
  newPassword: temporaryPassword,
});

await authClient.admin.revokeUserSessions({
  userId: originalOwnerAuthUserId,
});
```

4. Deliver the temporary password only through the verified secure out-of-band channel recorded in the case. Do not send it to the deleted TempMailKey inbox.
5. The owner signs in normally using the **existing email address** and the temporary password. Do not call `admin.impersonateUser`; do not create a replacement Auth user; do not update the organization's `owner_subject`.
6. Immediately verify the fresh Neon-issued JWT signature and subject, then call `rpc/current_user_id`. Both values must equal the original owner subject `00afd044-d5b0-496e-91eb-c1cd84f6a150`.
7. Only the signed-in original workspace administrator may submit `data.deletion.requested` through the existing application workflow. The existing trigger continues to require `actor_subject = sil.current_user_id()` and workspace-admin membership.
8. Once the pending request is durably read back, the isolated database operator may follow the existing guarded deletion workflow documented in [SIL Neon acceptance](../../SIL_NEON_AUTHENTICATED_API_ACCEPTANCE.md). Re-check that the exact request is still pending before deleting records/import metadata/dataset and recording `data.deletion.completed`.
9. Delete the test Auth identity through Neon Auth management only after data cleanup is fully verified. Record a sanitized recovery receipt referencing the case; never include the temporary password or any Auth credential.

If a step fails, stop and preserve the account and tenant. Do not substitute another actor or bypass the trigger.

## Explicitly prohibited

- No `admin.impersonateUser` for this recovery.
- No direct Auth-table edits, owner-subject changes, membership inserts, or role escalation through SQL.
- No direct dataset, record or import deletion before a valid pending request.
- No trigger disablement, RLS weakening, broad `DELETE` grants, or privileged RPC that bypasses the guard.
- No credential, email, OTP, token or cookie in GitHub, logs, artifacts or chat.
- No production or default-branch operations.

## Prevention for new tenants

- Never use disposable email addresses for durable workspace owners or administrators.
- Require at least two independently controlled, verified workspace administrators for every durable customer workspace.
- Keep a separate permanent Neon Auth project-admin account for support; do not reuse a customer workspace identity.
- Test a real password-reset/recovery procedure before a tenant becomes data-bearing.
- Retain a sanitized ownership and recovery record that can be reconciled to the Auth subject, organization and workspace.

## Current status

**Prepared but not executed.** The recovery code and runbook are in the repository, but the branch currently has no Neon Auth `admin` user. A project operator must provision and verify the separate permanent recovery-admin account in the Neon Console and complete the two-person case approval before the credential reset is authorized.
