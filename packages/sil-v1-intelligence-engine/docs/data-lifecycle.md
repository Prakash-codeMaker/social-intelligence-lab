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