# Data retention and deletion lifecycle

## Retention policy

Each customer-upload dataset must carry an explicit `sil/dataset-retention/v1` policy in `datasets.methodology.retention_policy`. The policy stores a whole number of days (30–3,650), configuration timestamp and workspace actor. The first implementation applies this policy to **future imports only**. It does not silently backdate or modify existing observations when a policy is added or changed.

At import time, SIL computes one UTC expiry timestamp from the import start and the selected retention days. That timestamp is written to every new `dataset_records.expires_at` row and to `dataset_imports.retention_expires_at`. Once an observation's expiry is reached, it is excluded from report evidence, analyst readiness and new approvals. This makes a prior approval stale when the active evidence snapshot changes. The expiry date is not an automatic deletion: there is no live purge scheduler, verified deletion worker or backup-retention integration. An expired row remains stored until a separately authorized, tested operator deletion process completes.

## Deletion requests

A workspace administrator can record a dataset deletion request. SIL appends a metadata-only `data.deletion.requested` event to the existing workspace audit log. The event identifies the dataset and requested scope but does not copy observation values, source files or user-supplied free text. The UI labels the state **pending operator review**. A request is not a delete operation and does not change the dataset, records, imports, reports, audit history or backups.

The manual operator process must identify the exact organization/workspace/dataset; export any required customer copy before deletion; inspect linked imports, source connections, reports and Evidence Passport events; obtain required customer confirmation; apply the approved deletion to the isolated pilot database only; verify that dataset records and import metadata have been removed; and record the outcome without embedding the deleted data into the audit event. Customer/legal retention requirements and legal holds override convenience defaults.

## Existing records and audit history

Older datasets without a valid retention policy are shown as **retention not configured**. Setting a policy applies to future imports only; existing rows keep their current `expires_at` values (often null) until a separate backfill is explicitly designed, approved and tested. Do not represent those rows as scheduled for deletion.

Report approvals and generated-report audit events are separate from dataset records. A dataset deletion may leave metadata-only audit history, report snapshots, local HTML downloads, browser downloads, backups or external customer copies. SIL must not promise complete erasure until each relevant copy and retention layer is covered by a verified process. Preserve operational audit evidence only to the extent permitted by the agreed retention schedule and applicable requirements.

## Current capability boundary

- Retention policy capture: implemented in the Agency Desk source and protected-preview bundle.
- Expiry metadata for future imports: implemented.
- Expiry visibility and manual review: implemented.
- Append-only deletion request logging: implemented.
- Automatic expiry purge: not enabled.
- One-click dataset deletion: not enabled.
- Backup/log/object-storage deletion: not verified.
- Legal hold, subject-access and formal erasure workflows: not implemented.

Do not advertise automatic retention enforcement or certified erasure as a current SIL capability.