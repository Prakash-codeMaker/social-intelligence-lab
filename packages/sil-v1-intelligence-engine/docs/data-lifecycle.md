# Data retention and deletion lifecycle

## Retention policy

Each customer-upload dataset must carry an explicit `sil/dataset-retention/v1` policy in `datasets.methodology.retention_policy`. The policy stores a whole number of days (30–3,650), configuration timestamp and workspace actor. The UI starts with 365 days as a convenience value; the workspace administrator must choose and verify the period against the client agreement, source terms and applicable requirements. This is not a statutory default or legal recommendation. The first implementation applies this policy to **future imports only**. It does not silently backdate or modify existing observations when a policy is added or changed.

At import time, SIL computes one UTC expiry timestamp from the import start and the selected retention days. That timestamp is written to every new `dataset_records.expires_at` row and to `dataset_imports.retention_expires_at`. Once an observation's expiry is reached, it is excluded from report evidence, analyst readiness and new approvals. This makes a prior approval stale when the active evidence snapshot changes. The expiry date is not an automatic deletion: there is no live purge scheduler, verified deletion worker or backup-retention integration. An expired row remains stored until a separately authorized, tested operator deletion process completes.

## Deletion requests

A workspace administrator can record a dataset deletion request. The Agency Desk inserts a metadata-only `data.deletion.requested` event into the existing workspace audit log. The event identifies the dataset and requested scope but does not copy observation values, source files or user-supplied free text. The UI labels the state **pending operator review**. While a request is pending, SIL blocks new imports, new report briefs, report review and report generation against that dataset. The administrator may cancel the pending request with a separate `data.deletion.cancelled` event; cancellation records intent only and cannot restore anything already deleted by an operator. A request is not a delete operation and does not change the dataset, records, imports, reports, audit history or backups. Database-level audit immutability and permissions have not been independently verified.

The manual operator process must identify the exact organization/workspace/dataset; export any required customer copy before deletion; inspect linked imports, source connections, reports and Evidence Passport events; obtain required customer confirmation; apply the approved deletion to the isolated pilot database only; verify that dataset records and import metadata have been removed; and record the outcome without embedding the deleted data into the audit event. Customer/legal retention requirements and legal holds override convenience defaults.

## Pending request behaviour

While a deletion request is pending, the dataset remains visible and can still be exported so the customer can retain a copy before any operator action. Before imports, report creation, analyst review, report generation and request/cancellation actions, the Agency Desk re-reads the current dataset deletion events scoped to the active organization/workspace. If the read fails, the protected action fails closed. A workspace administrator can cancel the request before operator completion; the cancellation is a new audit event, not an edit to the original request. A cancellation does not reverse an operator deletion that may already have occurred.

These are application-level checks, not a database constraint or atomic lock. A direct Data API call or a concurrent operation that races after the status check may bypass the UI guard. Database-side enforcement is not yet verified or enabled; do not treat this as a complete deletion freeze or a substitute for backend authorization.

## Existing records and audit history

Older datasets without a valid retention policy are shown as **retention not configured**. Setting a policy applies to future imports only; existing rows keep their current `expires_at` values (often null) until a separate backfill is explicitly designed, approved and tested. Do not represent those rows as scheduled for deletion.

Report approvals and generated-report audit events are separate from dataset records. A dataset deletion may leave metadata-only audit history, report snapshots, local HTML downloads, browser downloads, backups or external customer copies. SIL must not promise complete erasure until each relevant copy and retention layer is covered by a verified process. Preserve operational audit evidence only to the extent permitted by the agreed retention schedule and applicable requirements.

## Current capability boundary

- Retention policy capture: implemented in the Agency Desk source and protected-preview bundle.
- Expiry metadata for future imports: implemented.
- Expiry visibility and manual review: implemented.
- Metadata-only deletion request and cancellation events: implemented in the Agency Desk UI. Database-level audit immutability is not independently verified.
- Automatic expiry purge: not enabled.
- One-click dataset deletion: not enabled.
- Backup/log/object-storage deletion: not verified.
- Legal hold, subject-access and formal erasure workflows: not implemented.

Do not advertise automatic retention enforcement or certified erasure as a current SIL capability.

## Database-enforcement hardening — 2026-12-25

The database hardening is split into two migrations:

- `migrations/20261225_database_enforced_dataset_lifecycle.sql` contains the first-generation retention and pending-request triggers. These four first-generation triggers are present on the long-lived isolated pilot Neon branch.
- `migrations/20261225_database_lifecycle_enforcement_hardening.sql` is the second-stage hardening. It makes the database set the import creation/expiry timestamps, protects import linkage and expiry metadata, validates deletion-state transitions, restricts physical deletion to the isolated database operator, requires linked observations/import metadata to be removed before the dataset row, and adds only the browser workflow's required column-level UPDATE grants.

### Disposable Neon verification

The second-stage migration was applied to a disposable branch cloned from the isolated pilot branch: `sil-lifecycle-test-20261225`. No production or customer data was present. The following live PostgreSQL checks passed:

- A caller-supplied future creation timestamp and long expiry were replaced by database time plus the configured retention period.
- A record with an expiry that did not exactly match its import batch was rejected.
- A dataset without a valid retention policy could not accept an import.
- A non-admin could not configure retention or request dataset deletion.
- A pending request blocked import and observation inserts.
- A deletion cancellation had to reference the actual pending request and include the manual workflow metadata.
- An authenticated user could not manufacture a completed event or directly delete observations.
- A database operator could remove the rows/import metadata and then the dataset only while a request was pending; the completion event was accepted only after those objects were absent and the operator attested that backup/external-copy review was complete.
- The ordinary import-status updates used by the Agency Desk continued to work under the new column-level grants.

The browser submits neither a client creation timestamp nor an expiry guess. It takes the exact expiry string returned by the database and applies it to every inserted observation. It deliberately does not round the timestamp through JavaScript's millisecond-precision `Date.toISOString()`.

### Long-lived pilot branch status

The hardening migration has **not** been applied to the long-lived `sil-agency-desk-pilot` branch. Its first-generation triggers remain in place, and its dataset, import and observation tables were verified empty during this review. The authenticated role currently lacks UPDATE privileges on the dataset `methodology` column and the import-status columns; the second-stage migration grants only those columns and retains the existing RLS policies. Apply the second-stage migration to the long-lived pilot branch only through the authorized deployment path, then repeat the live acceptance checks before inviting an agency.

This verification does not constitute a production release, a customer pilot, or proof that all external copies/backups have been erased. The completion event is an operator attestation after a manual review; backup/object-storage deletion remains outside the automated database checks.

### Remaining capability boundary

- Automatic expiry purge: not enabled.
- Automatic backup, log, object-storage or external-copy erasure: not implemented or verified.
- Certified erasure or legal-compliance certification: not claimed.
- The disposable test branch is temporary and must be removed after verification.
