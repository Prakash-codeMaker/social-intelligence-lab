# SIL Client Intelligence Workflow

## Purpose

The Agency Desk report workflow connects a customer question to source-aware evidence, an analyst decision, a client deliverable and a measured first-party outcome. It is a lightweight V1 operating workflow, not an automated strategist or an attribution engine.

## Workflow

1. **Define the brief.** Save the business question, dataset, primary entity and up to eight competitor names on a report draft.
2. **Check evidence coverage.** Inspect source references, sample-size fields, rights labels, permitted-use labels and metric-dictionary matches. Invalid sample sizes are distinguished from missing values. Coverage is metadata presence, not proof of validity.
3. **Work the evidence-led action plan.** Resolve synthetic or truncated evidence holds first, then rights/provenance gaps, invalid sample-size values and metric-definition gaps. Monthly movement cards show up to 12 comparable monthly means and prompt source-level investigation; they do not label movement as good or bad.
4. **Compare competitors cautiously.** The comparison helper pairs only records sharing the exact platform, metric key, unit, data scope, collection method and reporting period. It computes unweighted descriptive means from supplied records. It will not fill gaps with another platform, a different period, or an inferred zero.
5. **Review as an analyst.** Record either `approved` or `changes_requested` with required notes. Approval requires an explicit analyst attestation covering source context, usage rights, limitations and comparison eligibility. Empty, truncated or synthetic-demo evidence sets cannot be approved for client delivery.
6. **Bind approval to a snapshot.** The review event stores a SHA-256 digest of the report brief, dataset configuration and deterministic normalized-record manifest. Any changed record, provenance field or report configuration makes the previous approval stale. The latest review decision always takes precedence.
7. **Generate the client report.** Generation is blocked unless the latest review approves the exact complete snapshot being exported. The Evidence Passport and append-only version receipt retain the review event ID and snapshot digest. The HTML report includes the business question, evidence coverage, exact-match competitor comparisons where available, observation lineage and Evidence Passport. The Passport resolves every non-empty import ID referenced by included records, using tenant- and dataset-scoped batches of at most 100 IDs; it does not rely on a fixed page of the newest imports, which could omit older batches still referenced by the report. If any referenced import batch cannot be resolved, Passport generation stops rather than silently emitting incomplete import lineage.
8. **Track the outcome.** Record a client-reported first-party KPI, its baseline, current result, measurement date and notes. The record is before/after context, not causal attribution.

## Persistence and access

- Report configuration stays in the existing tenant-scoped `saved_reports.report_config` JSON field.
- Analyst decisions and outcome measurements are appended to the existing tenant/workspace-scoped `audit_events` table using `report.analyst.reviewed` and `report.outcome.recorded` actions.
- The workflow adds no new database tables or roles. It relies on the Agency Desk's existing authenticated Neon session and row-level security.
- Event history is append-only from this UI; corrections should be recorded as a new event rather than overwriting earlier decisions.
- No public sharing endpoint, email delivery, automatic publishing, external data collection or production source enablement is added.

## Interpretation guardrails

- Competitor means are unweighted descriptive averages of records the customer supplied. They are not market share, rankings, population estimates or causal performance.
- Comparisons require an exact match on platform, metric, unit, data scope, collection method and period. A missing match means "not comparable", not zero activity.
- Evidence coverage measures fields present. It does not certify rights, source authenticity, accuracy, quality or representativeness.
- Client outcome entries are reported first-party measurements. A before/after difference does not establish that SIL or a business action caused the change.
- Synthetic demo observations must not be used as client evidence. The analyst review and report-generation gates fail closed if any included record is marked `synthetic_demo_only` or carries the reserved `SYNTHETIC-DEMO-NOT-REAL` source reference.
- Analysts must independently confirm authorization, client-sharing permissions and any relevant source/license restrictions before delivery.
- An approval is not a permanent status: it is valid only for the exact report configuration and complete normalized dataset snapshot reviewed. Adding or changing evidence requires a new review.
- The analyst checkbox records an internal attestation only; it is not independent verification by SIL and does not certify that source claims or licenses are true.

## Test coverage

The pure helper tests cover competitor-name validation, exact-dimension comparison, no-match behavior, latest review selection, deterministic evidence snapshot manifests, stale/partial approval invalidation, outcome validation and evidence-network construction. The evidence network excludes synthetic and invalid observations and draws links only from observed entity/metric/platform/period combinations, with unit, scope and collection method retained in each metric-group identity. Report-insight tests cover invalid sample-size values, evidence-led next steps, bounded monthly trend points and conservative interpretation. The Agency Desk includes an interactive entity → metric group → platform coverage network. Its links describe observed records only; they do not claim social relationships, influence or causality. The Evidence Passport binds the complete geographic dimensions object; maps are available only for source-declared centroid records that pass provenance and purpose-specific permission checks. CI also syntax-checks both the source Agency Desk and its isolated static Preview bundle.

## Geographic coverage

The Agency Desk accepts optional source-declared geographic fields on aggregate CSV rows. Geographic metadata is stored under dataset_records.dimensions.geography with schema sil/geography/v1; the existing JSONB column is used, so this feature does not add a table or change row-level access policies.

Required provenance fields: country code, supported source class, source reference, source observation date/time and explicit usage permission. Optional geography fields include country name, first-level administrative region, locality and centroid coordinates. Coordinates must be WGS84 and no more precise than three decimal places, with an explicit centroid precision (country_centroid, region_centroid or locality_centroid). A region centroid requires a region name; a locality centroid requires a locality name.

Record-level usage is independent from geographic usage. For workspace analysis, a record must have an allowed rights status and permitted_uses must explicitly include workspace_analysis. For client delivery, rights_status must be authorized or customer_owned and permitted_uses must explicitly include client_reporting. restricted, expired, research_only (for client delivery), unknown rights statuses, retained or unknown raw-content status, missing use permissions, malformed expiry timestamps and already-expired records are withheld. A blank CSV permitted_uses defaults to workspace_analysis only; a geography usage declaration never grants client-sharing rights. Date-only expires_at values are interpreted as 00:00 UTC at the start of that date; timestamps must declare a timezone. Monthly movement cards aggregate only records that pass the requested use and retention gate. The uploader's import confirmation is an attestation, not independent source verification. raw_content_retained must be explicitly false for a row to contribute to the network, trends, maps or client deliverables. Dataset CSV exports preserve permitted_uses, license_reference, expires_at and flattened source geography so rights and map permissions survive an export/import round trip.

Map eligibility is purpose-specific and fail-closed:
- Workspace maps require geo_usage_permission = workspace_analysis and permitted_uses to include workspace_analysis.
- Client report maps require geo_usage_permission = client_reporting and permitted_uses to include client_reporting.
- restricted, expired and (for client reporting) research_only rows are withheld. The separate record-level expires_at timestamp is also enforced: values at or before the evaluation time are withheld, and a non-empty malformed timestamp is withheld fail-closed. A missing expires_at is allowed only when every other geography, rights and purpose check passes. Synthetic demo rows, malformed geography and records without coordinate pairs are never plotted.
- Country/region-only context may be retained in the passport, but it does not produce a map marker without coordinates.
- The map uses bundled Natural Earth land outlines and source-supplied centroids only. It makes no geocoding or tile requests.

The Evidence Passport stores normalized geography inside each record manifest and exposes aggregate geography coverage for workspace-analysis and client-report purposes. Because dimensions is included in the deterministic review manifest, changing any geographic field or source permission invalidates the previous analyst approval.

Geography is customer-declared metadata, not an SIL verification or certification. Centroids must never be presented as exact addresses or person-level positions. The user interface must say when the data is absent, incomplete, invalid or permission-ineligible instead of filling the gap through inference.


## Workspace-bound CSV import

- CSV preflight records the organization, workspace and signed-in user that were active when the file was reviewed. Corrections and import confirmation must match that exact context; a switch invalidates the reviewed working copy.
- Duplicate checks, import rows, data batches and import-status updates are explicitly scoped to the captured organization, workspace and dataset. The captured context is rechecked after each asynchronous read or batch insert before another write can start.
- If the workspace changes during a multi-batch import, the operation stops before the next batch and attempts to mark the original import as failed with its inserted-row count and interruption flag. Any already committed batches remain visible in the original workspace for reconciliation; the import path does not claim transaction rollback.
