# SIL Client Intelligence Workflow

## Purpose

The Agency Desk report workflow connects a customer question to source-aware evidence, an analyst decision, a client deliverable and a measured first-party outcome. It is a lightweight V1 operating workflow, not an automated strategist or an attribution engine.

## Workflow

1. **Define the brief.** Save the business question, dataset, explicit reporting-window start and end dates, primary entity and up to eight competitor names on a report draft. Only observations whose complete measurement periods fall inside the selected window are included; boundary-spanning periods are excluded rather than prorated.
2. **Check evidence coverage.** Inspect source references, sample-size fields, rights labels, permitted-use labels and metric-dictionary matches. Invalid sample sizes are distinguished from missing values. Coverage is metadata presence, not proof of validity.
3. **Work the evidence-led action plan.** Resolve synthetic or truncated evidence holds first, then rights/provenance gaps, invalid sample-size values, metric-definition gaps and entity-specific missing months across the complete requested reporting window, including leading and trailing months. Gap checks stay separate by entity, platform, metric, unit, scope and method. A missing month is a review item, not zero activity; analysts must check the source export and agreed reporting window. Monthly movement cards show up to 12 comparable monthly means and prompt source-level investigation; the monthly observations table labels the entity explicitly. They do not label movement as good or bad.
4. **Compare competitors cautiously.** The comparison helper pairs only records sharing the exact platform, metric key, unit, data scope, collection method and reporting period. It computes unweighted descriptive means from supplied records. It will not fill gaps with another platform, a different period, or an inferred zero.
5. **Review as an analyst.** Record either `approved` or `changes_requested` with required notes. Approval requires an explicit analyst attestation covering source context, usage rights, limitations and comparison eligibility. Empty, truncated or synthetic-demo evidence sets cannot be approved for client delivery.
6. **Bind approval to a snapshot.** The review event stores a SHA-256 digest of the report brief, dataset configuration and deterministic normalized-record manifest. Any changed record, provenance field or report configuration makes the previous approval stale. The latest review decision always takes precedence.
7. **Generate the client report.** Generation is blocked unless the latest review approves the exact complete snapshot being exported. The Evidence Passport and append-only version receipt retain the review event ID and snapshot digest. The HTML report includes the business question, evidence coverage, exact-match competitor comparisons where available, observation lineage and Evidence Passport.
8. **Track the outcome.** Record a client-reported first-party KPI, its baseline, current result, measurement date and notes. The record is before/after context, not causal attribution.

## Persistence and access

- Report configuration stays in the existing tenant-scoped `saved_reports.report_config` JSON field.
- Analyst decisions and outcome measurements are appended to the existing tenant/workspace-scoped `audit_events` table using `report.analyst.reviewed` and `report.outcome.recorded` actions.
- The workflow adds no new database tables or roles. It relies on the Agency Desk's existing authenticated Neon session and row-level security.
- The Agency Desk records corrections as new audit events rather than editing earlier decisions. Database-level audit immutability and role permissions have not been independently verified for the isolated pilot branch.
- No public sharing endpoint, email delivery, automatic publishing, external data collection or production source enablement is added.

## Customer-controlled export

Data Studio provides a complete, workspace-scoped export of the selected dataset as CSV plus a checksummed JSON archive. The export reader paginates through all matching records, includes linked import and source metadata, and checks the 50,000-record boundary before it downloads. The JSON archive can be checked locally at `/verify.html`. The export does not include source-file contents, account credentials, private audit history or unrelated datasets. See [complete dataset portability](./data-portability.md).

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

The pure helper tests cover competitor-name validation, exact-dimension comparison, no-match behavior, latest review selection, deterministic evidence snapshot manifests, stale/partial approval invalidation and outcome validation. Report-insight tests cover invalid sample-size values, evidence-led next steps, bounded monthly trend points and conservative interpretation. CI also syntax-checks both the source Agency Desk and its isolated static Preview bundle.


## Importing a portable Evidence Review Pack

The authenticated Agency Desk accepts the public preflight's `sil.evidence-review-pack/1.0` JSON handoff through Data Studio.

- Verify the package schema and SHA-256 digest locally before any database write. The digest detects package changes; it does not authenticate the upstream source or the sender.
- Bind the import to a dataset selected from the active organization and workspace. Re-run the current workspace metric dictionary, dates, units, sample-size and row-shape checks before showing the confirmation control.
- Import only the accepted normalized aggregate observations. Rejected and duplicate source-cell values are not part of the package. Store the source package checksum, decision question and summary counts as import metadata; do not store the uploaded JSON file.
- Inspect the value-free source row diagnostics before import. The preview distinguishes accepted-with-warnings, exact duplicates, conflicting duplicates and rejected rows, and shows their issue descriptions and correction actions. These diagnostics are bounded and sanitized; they do not include rejected source-cell values.
- Preserve the source-declared collection method as customer-supplied, unverified metadata. Preserve any source permitted-use note as context only. Imported records retain `rights_status=customer_owned` and `permitted_uses=[workspace_analysis]`; package text never grants client-report or external-sharing permission.
- Require an explicit authorized-user confirmation. The import creates dataset observations, not a report, analyst review, Evidence Passport or delivery approval. The normal analyst attestation and snapshot-bound report-generation gate remain mandatory.
- Before approval, the Client workflow builds a snapshot-specific analyst readiness checklist. Empty, truncated, synthetic and raw-content-retaining evidence sets are hard blockers. Source-reference, metric-definition and sample-size findings become required analyst review items, along with an explicit client-sharing authority check.
- Imported `workspace_analysis` permission is not treated as permission for client-report sharing. The analyst must verify the client's instruction/contract and applicable source terms outside SIL, then record the basis in review notes. The checklist acknowledgement is an internal attestation, not independent legal or source verification.
- Store the readiness checklist schema, exact evidence snapshot hash, blocker keys and acknowledged item keys on the append-only analyst review event. Report generation recomputes the checklist against the current dataset and refuses to deliver unless the same snapshot has no blockers and every required item was acknowledged.
