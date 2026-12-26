# SIL real Neon Auth and Data API acceptance

This is the no-browser, no-secret alternative to the local Playwright acceptance run. It is executed by the repository's GitHub Actions workflow against the isolated Neon staging branch.

## What it does

1. Uses the documented Managed Better Auth email/password sign-up endpoint.
2. Creates a unique disposable mailbox through [Mail.tm](https://mail.tm) for each synthetic test identity.
3. Receives the real Neon email-verification OTP, submits it to Managed Better Auth, and signs in normally. Email verification remains enabled; no verification setting is modified or bypassed.
4. Retrieves the session JWT through Managed Better Auth's /get-session API and verifies its signature, key ID, issuer origin and time claims against the staging branch's Neon JWKS.
5. Uses the JWT as a bearer token against the actual Neon Data API:
   - Create separate organizations and workspaces for two users.
   - Create a client and retention-controlled dataset.
   - Create a queued import and complete it through sil.complete_dataset_import.
   - Reconcile the completed manifest, persisted synthetic observation, record fingerprint, source marker and database-generated retention expiry.
   - Create and read back a report brief.
   - Prove user B cannot read user A's organization, client or dataset.
   - Prove user B's cross-tenant insert is denied and leaves no row.
6. Emits the exact test organization IDs and Neon Auth subjects for operator cleanup; the temporary OTP mailboxes are deleted automatically. Dataset deletion remains operator-only and follows the database's audited deletion workflow.

## Why this is a different path

It calls the same public Neon Auth and Data API endpoints used by the app, with genuine provider-issued JWTs, but does not require a protected Vercel browser session. The Origin header is the already-approved Agency Desk origin. No SSO bypass, extra trusted domain, localhost origin, password secret, OTP secret, Vercel secret, Neon API key or TinyFish wallet is needed.

This verifies the authentication provider, OTP verification, JWT signature validation, the live Data API, database import RPC and real RLS decisions. It does not prove that the Agency Desk's browser UI correctly renders or drives every screen; keep the existing public-preview Playwright regression and treat UI interaction as a separate concern.

## Third-party mailbox boundary

TempMailKey is tried first, with Anonibox as a fallback, only for randomly generated disposable test addresses; neither receives customer information. Each mailbox has a private bearer key generated at runtime, never logged, and the mailbox is explicitly deleted after the test. Their published REST APIs support inbox creation, OTP retrieval and deletion without an account or shared API key. The CI runner respects per-inbox wait/rate limits. See [TempMailKey API documentation](https://tempmailkey.com/developers) and [Anonibox API documentation](https://www.anonibox.com/api-docs).

If both disposable inbox APIs rate-limit or block creation, or Neon shared SMTP rejects the address, the acceptance job fails closed. Do not disable Neon email verification as a workaround. Production should use a dedicated email provider; this disposable inbox is strictly for staging acceptance.

## Results and cleanup

The workflow uploads a seven-day sanitized artifact at test-results/sil-neon-authenticated-api-acceptance.json. It records test outcomes, elapsed time, and Neon Auth user subjects so the operator can remove the two ephemeral Neon Auth accounts with the connected Neon user-management action after the run. It does not contain mailbox addresses, passwords, mailbox tokens, OTPs, JWTs, session cookies or customer data.

The CI job deletes the two synthetic organizations in a finally cleanup path and deletes both temporary mailbox accounts. If cleanup fails, the job prints a non-secret warning. Neon Auth user rows are intentionally not removed by SQL or by an unauthenticated endpoint; use the Neon staging user-management action with the two recorded subject IDs after the workflow completes.

## Operator cleanup

Dataset deletion is deliberately restricted to the staging database operator. The runner records the authenticated owner's `data.deletion.requested` event for its one synthetic dataset, prints `CLEANUP_REQUIRED` lines, and uploads the IDs in the seven-day private Actions artifact. For each listed dataset, verify the matching pending request, delete linked observation/import rows as `sil_staging_owner`, delete the now-empty dataset, then record `data.deletion.completed` with schema `sil/dataset-deletion-operator/v1`, execution_mode `manual_operator`, manual_verification=true and backup_and_external_copy_reviewed=true. Remove the synthetic organizations only after their datasets are gone. Finally delete the listed Neon Auth users through Neon staging user management. Do not grant broad DELETE privileges to `authenticated`.

## Staging scope

- Neon project: social-intelligence-lab-staging
- Neon branch: sil-data-engine-v1
- Auth and Data API URLs are fixed in the runner to this isolated branch.
- No production project, default branch, or main deployment is targeted.
- All imported rows are labelled synthetic_demo_only and cannot be delivered as customer evidence.

## Local execution (optional)

```bash
node scripts/sil-neon-authenticated-api-acceptance.cjs
```

## Verified execution — 2026-12-26

GitHub Actions run [51895107191](https://github.com/Prakash-codeMaker/social-intelligence-lab/actions/runs/51895107191) completed successfully. Both jobs passed: the real Neon Auth/Data API acceptance and the main unit/integration, synthetic demo, JWT verifier, syntax and public-preview browser regression suite. The authenticated job passed separate real OTP verification and cryptographic JWT checks for A and B; organization/workspace/client/dataset creation; atomic synthetic import and report readback; B's cross-tenant read/write denial; and A's governed deletion request. The accepted fixture's dataset, record, import, organizations and both Neon Auth users were removed through the staging operator workflow after the job.

Requirements: Node.js 20+, outbound HTTPS access to the isolated Neon Auth/Data API endpoints and TempMailKey (Anonibox fallback). The script uses Node's built-in fetch; it has no additional npm dependencies.