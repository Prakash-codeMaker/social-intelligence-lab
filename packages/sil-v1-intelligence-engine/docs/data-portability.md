# Complete dataset portability

The Agency Desk Data Studio offers a customer-controlled export of the normalized evidence stored in a selected dataset. This is intended to reduce lock-in: an agency can retain and inspect its own normalized records outside SIL without using a SIL API or platform connector.

## Files produced

A single export action downloads two files:

- **CSV:** all normalized observation records, including stable record IDs, source/import references, metric dimensions, periods, values, scope, collection method, quality flags, rights labels, permitted uses and retention metadata. Nested fields are serialized as JSON inside CSV cells using RFC 4180-style quoting. Text values that begin—after leading whitespace—with `=`, `+`, `-` or `@` are prefixed with an apostrophe to reduce spreadsheet formula-injection risk. This intentionally changes those CSV text cells; the JSON archive preserves the exact normalized record values.
- **Checksummed JSON:** schema `sil/dataset-portability/1.0`, organization/workspace/dataset metadata, optional client metadata, every normalized record, linked import-batch metadata, linked source-connection metadata, and matched metric definitions. The records are ordered by `record_id`.

The package excludes credentials, passwords, session material, API keys and access tokens. Original uploaded CSV contents are not stored in the package; import file hashes and safe validation metadata are included where available.

## Completeness and isolation

- Records are read in stable pages of 500.
- Each record query is explicitly restricted to the active organization, workspace and selected dataset, in addition to the database's row-level security policies.
- Import-batch metadata is fetched for the same organization, workspace and dataset. Source-connection metadata is fetched only for source IDs referenced by included records.
- The reader checks for another row after reaching its cap. It never describes a partial export as complete.
- The self-serve limit is 50,000 records and 100 MB for the JSON archive. Larger datasets or archives fail with an actionable message and must be split into smaller datasets before exporting.
- The export is assembled and downloaded in the browser. The files are not uploaded to a separate service.

## Dataset-level evidence profile

The authenticated Agency Desk calculates a read-only profile for the complete selected dataset. The profile reads all normalized observations in deterministic pages (maximum 50,000 records) and the linked import registry (maximum 5,000 batches). It does not use the capped recent-import or workspace overview lists. If the full observation set or import registry cannot be read inside those bounds, the UI shows **Not assessed** and does not calculate a score from partial data.

The metadata coverage score is a transparent weighted completeness measure: source references (20%), explicit collection method (15%), valid observation timestamp inside a valid reporting period (20%), metric dictionary match (15%), positive safe whole-number sample size (10%), and both rights-status and permitted-use labels (20%). The default `customer_upload` method marker alone does not count as an explicitly disclosed collection method.

Failed and cancelled batches remain visible even when they inserted no observations. Neon import states `queued`, `validating`, `ready` and `processing` are treated as pending rather than unknown; `failed` and `cancelled` remain distinct terminal outcomes and keep reconciliation unresolved. Unknown states remain explicit. The registry check also fails closed on missing or duplicate import IDs instead of silently overwriting an ID-to-status mapping. Import reconciliation is displayed separately, including records linked to completed, pending, failed, cancelled or unknown batches and records with missing import IDs or missing registry entries. Additional flags include synthetic-demo rows, retained raw content, expired rows, invalid sample sizes or measurement windows, unmatched metrics, duplicate record identities, and rights labels requiring review (restricted, research-only, expired or unknown) or missing/malformed permitted-use labels. Rights metadata coverage now requires a rights status from the schema's allowed status set and a non-empty array of unique, non-blank string labels (each at most 120 characters). The profile also shows row counts for each declared rights status and the frequency of each structurally valid permitted-use label. For referenced source connections, it separately reconciles the connection and permission states, checks missing/duplicate references, and requires both a review timestamp and a valid non-empty permitted-use declaration when a connection says permission is authorized. It flags rows whose permitted-use labels exceed the linked source connection's declared labels. Connection states and permission states remain distinct. The profile reads only source-connection IDs, statuses, permitted-use labels and review timestamps; it does not fetch secret references or configuration payloads. This is structural validation only: SIL does not infer what a custom permitted-use label legally allows or independently verify source terms. A complete metadata score does not clear those review signals.

### Prioritized analyst remediation plan

The profile also produces a deterministic action plan from the configured quality and reconciliation flags:

- **P0 — resolve before use:** rights and intended-use declarations, synthetic/demo isolation, retained raw content, and expired evidence. Affected records should remain out of client-facing use until the appropriate human review is complete.
- **P1 — reconcile integrity:** import registry states and links, source-connection references and lifecycle status, and duplicate record identities.
- **P2 — improve metadata:** source references, collection-method disclosure, observation windows, metric dictionary mappings and sample sizes.

Each action includes the signals that triggered it, a suggested role, a concrete next step, and a close-out condition. The counts are signal counts and may overlap; they are not a count of unique records. The plan is triage guidance only: it does not make legal decisions, independently verify sources, approve permissions, assign tasks, mutate data, or change existing report-delivery, retention, or deletion gates. Analysts must use source evidence rather than inventing values to improve the score.

**Interpretation boundary:** the score measures metadata coverage only. Independent upstream source verification is not performed. References and declarations do not prove authenticity, measurement accuracy, representativeness, or legal permission. A complete profile is not an analyst approval, client-sharing authorization or Evidence Passport, and it does not change or replace the existing import and report gates.

## Independent integrity check

The JSON archive contains a SHA-256 digest over the compact JSON representation of every package field before the `integrity` object is appended. The Evidence Passport verifier at `/verify.html` recognizes both Evidence Passports and portable dataset archives. The dataset verifier recomputes the digest locally and checks schema, dataset identity, record count and duplicate record IDs.

An integrity match means the file is internally consistent with its embedded digest. It does not prove source authenticity, original-file identity, permission, accuracy, representativeness or issuer identity. The archive is not digitally signed; a person who can edit the package can also calculate a new digest.

## Release and support boundary

This export is a portability aid, not a backup/restore service or a data-deletion workflow. It does not export private workspace audit history, billing records, account membership, raw source files, or unrelated datasets. Customer deletion requests, retention enforcement, backup/restore and incident-response evidence remain separate operational controls that must be verified before a broader paid or enterprise launch.
