# Product Experience and Interaction Model

This document defines the product model for the Social Intelligence Lab Agency Desk. It is a practical design and engineering contract for screens, workflow language, trust labels and access boundaries.

## Product promise

**Turn authorized customer data into comparable evidence, reviewed intelligence and a client-ready decision brief.**

The product is not a social feed scraper or a generic dashboard. It organizes customer-authorized observations, explains what can and cannot be compared, and makes review and provenance part of the deliverable.

The main journey is:

1. Organize the agency and the workspaces that separate teams or client portfolios.
2. Add clients so that ownership is explicit.
3. Create a dataset with a clear scope, source and reporting period.
4. Preflight and review a normalized aggregate CSV before importing it. The public preflight can export a portable, local analyst handoff containing accepted normalized aggregate rows, row diagnostics and an integrity digest; the package is not uploaded or treated as an approval.
5. Write a report brief around a business question and a specific dataset.
6. Review the exact evidence snapshot, request changes or approve it.
7. Generate the client report with its Evidence Passport and version receipt.
8. Record the client's first-party KPI outcome after delivery, including the measurement date and other changes during the period that could affect the result. Treat before/after movement as descriptive; it does not establish that the report or action caused the change.
9. Optionally create monitoring rules and review alerts as a separate operational workflow.

The interface should keep the next unfinished step visible and avoid asking users to understand the database or implementation vocabulary. The overview checklist should continue beyond report generation: it is complete only after a valid, report-linked client outcome is recorded after the current Evidence Passport.

## Independent dataset portability

Data Studio must let an agency take its normalized evidence with it. The dataset action exports all records—not just a recent sample—as a CSV for analysis and a checksummed JSON archive for exact, machine-readable preservation. The archive includes safe dataset/workspace identity, normalized record fields, linked import hashes, linked source-connection metadata and matching metric definitions. Each page is scoped to the active organization, workspace and dataset. The download is assembled in the browser and can be verified offline at `/verify.html` without uploading customer data.

The export has a hard 50,000-record self-serve limit. If more rows exist, the boundary check must fail closed and explain that the dataset needs to be split; it must never label a partial file as complete. The digest is an internal consistency check only—not a digital signature, source-authenticity claim, license certificate or proof of issuer identity. See [the portability contract](./data-portability.md).

## Dataset-level evidence profile

Data Studio must provide a dataset-wide evidence profile when an analyst opens a dataset. It is calculated from a complete, paginated read of the selected dataset's normalized observations and its complete import-batch registry; it must not reuse a capped workspace overview count or silently score a partial page.

The **metadata coverage score** is a weighted completeness measure, not a trust rating:
- Source references: 20%.
- Explicit collection method: 15%. The default `customer_upload` label alone is not an explicit source-method disclosure.
- Valid measurement window: 20%. The period dates must be real calendar dates in order, and the observation timestamp must fall inside that period.
- Metric dictionary match: 15%.
- Positive safe whole-number sample size: 10%.
- Rights status and permitted-use labels both present: 20%.

Show each dimension's record count, percentage, missing count and invalid count alongside the total score. Show failed and cancelled import batches even if they contributed no observations. Treat Neon `queued`, `validating`, `ready` and `processing` states as pending; preserve failed, cancelled and unknown states separately. Missing or duplicate registry IDs make reconciliation unresolved. Separately show import-batch status and record linkage (completed, pending, failed, cancelled, unknown, missing import ID and missing batch), plus quality signals for restricted, research-only, expired or unknown rights statuses, missing rights status, missing or malformed permitted-use labels, synthetic demo rows, raw-content retention, expired records, invalid sample sizes/windows, unmatched metrics and duplicate identities. Rights metadata coverage requires one of the database's allowed rights statuses and a non-empty, unique array of non-blank string labels no longer than 120 characters. This checks structure only, not the legal meaning of custom permitted-use labels. The dataset detail view exposes a rights-status count breakdown and the frequency of each permitted-use declaration so reviewers can inspect the claims rather than relying on a single coverage percentage. It separately displays linked source-connection state (`pending`, `connected`, `syncing`, `paused`, `error`, `revoked`) and permission state (`pending_review`, `authorized`, `restricted`, `revoked`, `expired`). Missing or duplicate connection references, an `authorized` permission without a review timestamp or valid non-empty use declaration, unknown connection lifecycle states, and record use labels that exceed the linked source's declared labels require review. Label comparison is exact and structural only; it does not interpret the terms legally. The profile reads status-only fields and never fetches source credentials, secret references or private configuration. A 100/100 metadata coverage score must not suppress any of these independent review signals.

- Assess up to 50,000 observations and 5,000 import batches using bounded, deterministic pagination. If either boundary is exceeded or a read fails, show **Not assessed** and do not produce a partial score.
- A record linked to a non-completed, unknown or missing import batch remains a review signal. Do not rewrite or silently remove the underlying evidence from this profile.
- Mark synthetic demo rows and retained raw content visibly; they require analyst review and are not made suitable for client reporting by a high metadata score.
- Always state **Independent source verification: Not performed**. A source reference, declared method, rights label or permitted-use field is not proof of authenticity, accuracy, representativeness or legal permission.
- A complete profile with no configured flags is not an approval, delivery authorization or Evidence Passport. Existing import, analyst review, report approval and RLS gates remain authoritative.
- The profile is read-only: it does not alter observations, import status, rights labels or source metadata.

## Product object model

The classification hierarchy is:

- **Organization** — the legal or operating agency/account boundary.
- **Workspace** — a team or portfolio boundary inside an organization. Every workspace-owned record must remain scoped to both its organization and workspace.
- **Client** — the brand or customer for whom work is performed. A dataset may be client-owned or explicitly workspace-level.
- **Dataset** — a named collection with an owner, scope, source context, period, metric definitions and rights/quality metadata.
- **Observation** — one normalized aggregate measurement. It is not raw post text and is not automatically a verified fact.
- **Report brief** — a question, report type, dataset, entity scope and comparison intent.
- **Evidence snapshot** — the exact normalized records and report configuration used for review and generation.
- **Analyst review** — an append-only decision against one exact evidence snapshot. Changes to the brief or data make the previous approval stale.
- **Report version** — the rendered client artefact plus its evidence manifest and append-only receipt.
- **Monitoring rule / alert** — an operational watch and its review history. It is not itself a client report or proof of business impact.

Do not merge these objects into a single generic “project” or “report” concept. Their different ownership and lifecycle rules are important.

## Navigation model

The authenticated Agency Desk should use a small number of stable destinations:

| Destination | User question it answers | Primary action |
|---|---|---|
| Overview | What needs attention next? | Continue the next setup or review step |
| Clients | Who is this work for? | Add or inspect a client |
| Data Studio | What evidence do we have, and may we use it? | Create a dataset or review an import |
| Reports | What decision are we answering? | Create a brief, review evidence or generate a report |
| Monitoring | What changed, and who is responsible for reviewing it? | Save a rule, run a check or resolve an alert |
| API & billing | How is the platform account configured? | Inspect usage and plan actions |

Organization and workspace selection are context controls, not separate destinations. The active context and the user's membership role must remain visible while working.

## Language and classification rules

Use language that communicates the user's next decision:

- Say **“Review evidence”** before **“approve snapshot”** in primary buttons. The detailed snapshot concept belongs in supporting copy.
- Say **“Generate client report”** rather than requiring the user to understand the export or passport implementation.
- Keep the name **Evidence Passport** in explanatory copy because it describes a useful trust artefact; do not make it sound like a separate mandatory step.
- Say **“Schedule saved · automation pending”** when a cadence exists but the runner is not active. Never label a saved preference as an active schedule.
- Distinguish **customer-owned**, **synthetic demonstration**, **platform-sourced**, and **independently verified** data. These labels are not interchangeable.
- Use **“descriptive change”** for a measured difference. Do not imply causation, sentiment, intent, demand or revenue impact without appropriate evidence.
- Where counts are capped, say **“at least N”** or **“latest N”** instead of presenting a capped result as a total.

Every dataset and report should make these dimensions findable: owner, source, platform, metric, unit, entity, scope, time period, method, sample size, usage rights and quality limitations.

## Temporal coverage checks

Monthly reporting analysis must detect missing months across the report's explicit requested window for each exact series of entity, platform, metric, unit, data scope and collection method. The report brief's start and end dates define the expected month range.

- Report an internal gap as a review item and an analyst acknowledgement, not as zero activity or an automatic estimate.
- Do not interpolate, carry forward, backfill or silently remove missing months from the interpretation.
- Ask the analyst to check whether the period was outside scope, the export is missing, or no observation was supplied.
- When the report brief defines an expected reporting window, include leading and trailing missing months inside that window. Never infer gaps beyond its boundaries.
- CSV preflight must flag an `observed_at` timestamp both before `period_start` and after `period_end`. Do not silently clamp or rewrite the timestamp; ask the analyst to confirm whether an export/collection time was entered instead of the observation time. Preserve `collected_at` as a distinct field when supplied.
- Sample size is a positive, safe whole-number count. Import preflight and report-level quality checks must apply the same rule; fractional, unsafe-integer, zero, negative or non-numeric values are invalid, not valid sample counts.
- Keep gap detection isolated to exact series dimensions. Data from another platform, metric, unit, scope or collection method must not fill the gap.

## Interaction principles

1. **One primary action per context.** A screen may provide secondary actions, but its main next step should be obvious.
2. **Progressive disclosure.** Explain the decision first; expose technical detail such as snapshot hashes and audit IDs in expandable detail or version history.
3. **No silent destructive or irreversible action.** Explain what changes, require a clear confirmation when data or approvals are affected, and preserve append-only review history.
4. **Preflight before import.** Show accepted, duplicate, rejected and suspicious rows before any write. Require the user to confirm that they reviewed the preview and have the right to import the data.
5. **Explain unavailable states.** Empty, loading, permission-denied, stale-review, partial-data and not-deployed states need distinct text and a useful next action.
6. **Preserve context.** Every navigation and selector should make the active organization, workspace and client/dataset context clear.
7. **Make interfaces resilient.** Switching context must invalidate older in-flight reads so delayed responses cannot render data from the previous workspace.
8. **Accessible by default.** All controls need labels, keyboard focus, sufficient contrast and touch-friendly targets; motion must respect reduced-motion preferences.

## Report-version Evidence Diff

New report versions may include a compact `sil/report-version-evidence-summary/v1` metadata object in the existing private `report.passport.generated` audit event. The summary is designed for version-to-version comparison and contains only:

- Included observation count and partial-snapshot state.
- Requested and observed reporting-window boundaries.
- Distinct platform, metric-key, unit, data-scope and collection-method dimensions.
- Count of distinct measurement series.
- Import-registry digest and aggregate import-state counts.
- Metadata-coverage counts and percentages for source references, source connections, sample size, timestamps, rights declarations and license references.
- The existing normalized-record manifest digest.

The summary must not copy row-level metric values, entity names, source URLs, original CSV contents, raw text, credentials or customer contact information into the audit event. The manifest digest remains the reference for exact normalized-record changes; the summary is not a replacement for the Evidence Passport or an independent source-verification mechanism.

The version-history UI compares the newest version with its immediate predecessor. It must distinguish:
- A field-level comparison when both versions have the v1 evidence summary.
- A legacy state when either version predates that summary, without inventing a diff.
- A partial current snapshot, which remains visibly review-required.
- A digest change, which means the normalized record manifest changed, but does not say whether the new evidence is better.

Evidence Diff is explanatory metadata. It does not approve a report, change an analyst decision, rewrite a prior event, infer causality, certify legal permission or establish source authenticity. Existing exact-snapshot approval and client-delivery gates remain authoritative.

## Trust and security contract

- Neon Auth supplies the signed-in identity. The database's row-level security policies are the authority for tenant access; hiding a control is never a substitute for backend authorization.
- Read and write operations must be scoped by organization and workspace and remain protected by RLS. Client-side selectors only expose choices returned by the authenticated data API.
- The UI may display a membership role and provide role-aware affordances, but backend policies must independently enforce each action.
- Customer imports remain normalized aggregate data. Do not persist credentials, access tokens, raw captions, comments or raw post text through the CSV workflow.
- A generated report must bind to the exact reviewed dataset/report snapshot. New imports or edits invalidate the old approval.
- An Evidence Passport proves artefact consistency and recorded provenance metadata. It does not independently prove that upstream observations are authentic.
- Monitoring must not imply live collection or automatic execution unless those capabilities are deployed, authorized and verified.
- The staging bridge must remain synthetic-only, least-privilege and disabled until its isolated service is deployed and passes end-to-end tests. It must never accept a customer dataset identifier or copy customer observations.

## Product quality gates

A screen or workflow is not complete until:

- The first-time user can identify the next step without reading implementation documentation.
- The active organization and workspace are visible, and switching context does not mix results.
- Every important state has a clear explanation and a recovery action.
- The same labels and definitions are used in the authenticated app, demo, report and documentation.
- Permission checks are enforced by the backend and covered by tests.
- Keyboard navigation, narrow-screen layout and reduced motion are checked.
- Import, review, generation and monitoring workflows have tests for success, rejection, stale state and retry behavior.
- Operational claims match the deployed state; a passing unit test is not proof of a live integration.

## Experience measures to track

Track the quality of the workflow, not vanity engagement:

- Time from account creation to first validated dataset.
- Time from first dataset to first approved client report.
- Percentage of imports completed without a rejected-row surprise.
- Percentage of reports requiring re-review because the source snapshot changed.
- Report generation failures and missing version receipts.
- Workspace-switch errors and stale-response incidents.
- Alert review and resolution time, with alert quality assessed separately from alert volume.
- User-reported task completion and confusion at each step.

These measures should guide product iterations and should not be represented as measured until instrumentation exists.


## Portable analyst handoff from the public preflight

The no-sign-up public demo may export a sil.evidence-review-pack/1.0 JSON package after local CSV assessment. The package carries the optional decision question, accepted normalized aggregate observations, metadata coverage, row-level diagnostics, delivery-gate state and a SHA-256 checksum over the package body.

- Include only accepted normalized aggregate observations and value-free diagnostics for rejected, duplicate or conflicting records. Do not copy the rejected source-cell values into the package.
- State that analyst review is required and client delivery remains blocked.
- Keep source authenticity, legal permission and representativeness as unverified or not assessed. The checksum is an integrity check for the package bytes, not upstream provenance verification.
- The package is generated and downloaded locally. The public demo must not upload it, persist it, create a workspace record, record an analyst decision, or label it an Evidence Passport.
- The package may be transferred by the customer to an authorized analyst through a separately agreed secure channel. The authenticated Agency Desk continues to require its own tenant-scoped import preflight, review event, exact snapshot digest and approval gate; a public-demo package is not a shortcut around those controls.


## Authenticated handoff import

The Agency Desk may accept a local `sil.evidence-review-pack/1.0` file from the public preflight. The user selects the destination dataset inside the active workspace. The client verifies the file's SHA-256 body digest, then reruns the current workspace metric dictionary and import preflight before enabling an explicit confirmation.

The imported observations are new customer-upload records. The source collection method and permitted-use note remain declared customer context and are not independently verified. The imported permission stays limited to workspace analysis. Do not infer client-sharing rights from the public pack. Store the handoff's schema version, digest, original decision question and aggregate counts as import validation metadata, never the source JSON contents. No report or analyst approval is created by importing a pack.


## Explainable comparability matrix

The authenticated analyst workflow and generated report methodology use the same deterministic `sil/comparability-matrix/v1` assessment.

- The existing `buildCompetitorComparisons` function remains the only authority for eligible exact-match series. The matrix explains its results; it does not create a second path to comparison.
- Each requested primary/comparator pair shows Match, Mismatch, Missing or Not assessed for platform, metric key, unit, metric-dictionary denominator, data scope, collection method and exact observation period.
- Reason codes are stable and dimension-specific (`COMPARABILITY_<DIMENSION>_<STATE>`). `NO_EXACT_MATCHING_SERIES` explains a blocked pair even when individual dimension value sets appear to overlap. `COMPARABILITY_PARTIAL_SERIES_COVERAGE` prevents a pair from being labelled a full match when some rows remain outside the exact-match series, even if its overall dimension value sets are equal.
- A partial pair may contain some exact-match series. Only those series are listed as eligible; unmatched rows remain excluded.
- A missing denominator in the metric dictionary is Missing, not a match. If the dictionary is not supplied to the assessment, denominator status is Not assessed, never Match.
- Suggested next steps request source-backed correction or narrower selection. SIL never imputes, normalizes or transforms unlike measurements to make a comparison pass.
- The matrix does not establish source authenticity, denominator quality, legal permission, representativeness, statistical equivalence or causality. Exact dimension matching is only a comparability precondition.

The matrix is explanatory and does not override snapshot-bound analyst approval or report-delivery gates.


## Report-scoped Evidence Graph

The authenticated Agency Desk can render a bounded navigation graph from data already loaded for the active report and workspace. The graph is a read-only projection; it does not create a second object store or replace the authoritative audit events.

- The lineage path is source context → import batch → normalized observation group → exact measurement series → report finding → analyst review → report-version receipt → growth action → measured outcome.
- Observation groups are aggregated by import, source-connection and exact series dimensions. Individual metric values, raw source references, URLs, CSV contents, reviewer notes, emails and connector credentials are not copied into graph nodes.
- Source and import nodes are connected only when their existing IDs match the observation records. Missing IDs, missing registry records, missing review-event references and unlinked outcomes are shown as explicit gaps; the graph does not infer a substitute edge.
- A report finding is connected to series only when entity, platform, metric, unit, scope, collection method and period window match the movement evidence supplied to the graph.
- Review and report-version edges use the exact audit-event ID and snapshot digest. Growth-action and measured-outcome edges use the exact growth-plan event ID and snapshot hash where recorded.
- Truncated observation reads, truncated import registries, unresolved import states, orphan observations and graph navigation limits produce a Partial state. Stale snapshot hashes remain visible and do not inherit current approval.
- Graph reads reuse the existing authenticated workspace context, Neon RLS and organization/workspace-scoped report audit query. The graph builder filters records carrying explicit tenant identifiers that do not match the active organization/workspace. This client-side filter is defence in depth, not a replacement for RLS.
- The graph is bounded by node/edge limits and aggregates excess groups with explicit omission counts. Native disclosure controls and anchor links keep navigation keyboard accessible.
- Connection status, permission labels and source references are customer/workspace context only. A graph edge does not establish source authenticity, legal permission, representativeness, statistical equivalence or causality.

The graph must never alter analyst approval, Evidence Passport generation, report delivery, imports or observations.


## Cross-surface Evidence Graph navigation

Evidence Diff and the Comparability Matrix link into the same report-scoped Evidence Graph:

- Each dimension row in the Comparability Matrix offers a separate primary-entity and comparator trace. The target is matched by exact entity name and the relevant measurement dimension(s); exact-match series rows require the complete set of platform, metric, unit, scope, method and observation period.
- Evidence Diff fields map to stable graph stages. Changes to platforms, metrics, units, scopes and collection methods can also link directly to current exact series nodes using structured current values retained in the diff result.
- Import registry changes link to import batches and observation groups; provenance coverage changes link to source context and observations; review binding changes link to reviews and report versions.
- Historical differences are traced against the currently loaded workspace graph. The graph continues to display stale review/version bindings when hashes differ; it does not reconstruct missing historical observations.
- Stage anchors remain present even when a stage has no nodes. The user lands on an explicit empty-stage explanation rather than a broken link.
- No fuzzy matching, nearest-series substitution or inferred edges are permitted. A missing exact target falls back only to the relevant stage navigation.

These links are navigation aids and do not alter comparison eligibility, analyst approval, snapshot hashes, report delivery or source permissions.


## Evidence Impact Analysis

The authenticated analyst workflow and report version history may render a deterministic, read-only **Evidence Impact** projection from the current report-scoped Evidence Graph and the latest available Evidence Diff.

- A changed field seeds only its mapped graph stage. Changes to platform, metric key, unit, data scope, collection method and reporting period seed measurement series only when the relevant value or complete period matches exactly.
- The impact engine follows recorded outbound graph edges only. It never infers an edge, selects a nearest series, or reconstructs historical observations.
- Each visible item carries its relationship class (exact selection, recorded lineage, stale binding or unknown), priority, reason, next step and closure condition.
- Findings supporting changed series are prioritized for analyst attention. Stale review/version bindings remain stale until the ordinary review workflow records a new decision against the current exact snapshot.
- Missing, unlinked, aggregated, omitted or truncated graph portions produce explicit unknown items. Unknown is not equivalent to unaffected.
- Tenant-scoped graph nodes are filtered using the active workspace context as defence in depth; Neon RLS remains the authorization boundary.
- Output is bounded and deterministically ordered. The panel links to exact rendered graph anchors where available and does not copy raw metric values, CSV contents, source URLs, reviewer notes or credentials.
- The projection does not edit observations, comparison eligibility, audit events, approvals, Evidence Passport receipts, report delivery, permissions or staging recovery controls.

The impact panel is an analyst worklist, not a legal, source-authenticity, statistical-equivalence or causal assessment. A clear result means only that no changed path was identified in the graph and versions currently available.

 
## Interactive Evidence Investigation

The authenticated analyst workflow supports a selected-node investigation mode on top of the report-scoped Evidence Graph and Evidence Impact analysis.

- Analysts may select any visible graph node, including an import, observation group, metric series, finding, review, report version, growth action or outcome.
- A selected node is an exact seed. The engine follows recorded incoming edges to show supporting lineage and recorded outgoing edges to show downstream decisions. Edge direction is preserved in the displayed path; reverse traversal does not create a new evidence relationship.
- The selected node, its related paths and the Evidence Impact worklist update together. Unrelated graph nodes are visually de-emphasized, not deleted or hidden from the graph.
- The analyst can clear the selection to return to the complete graph and the version-diff/current-state impact worklist.
- The selected report, organization, workspace and signed-in user context are checked before applying a selection. A stale selection from another workspace or report is rejected.
- Traversal remains deterministic and bounded; cycles are guarded by visited-state tracking. Exact/indirect/stale/unknown classification is retained, and incomplete lineage propagates as unknown.
- The investigation is client-side and read-only. It does not fetch additional records, alter permissions, change report review state, rewrite history or trigger ingestion.

 
## Guided Finding Investigation

The authenticated analyst workflow provides a finding-scoped evidence detail view.

- Selecting a report finding walks only recorded incoming Evidence Graph edges to exact metric-series nodes and their visible observation-group/source/import lineage.
- Loaded report rows are matched against each supporting series using the same complete series key used by the Evidence Graph: platform, entity type/key/name, metric, unit, data scope, collection method, and complete start/end period.
- Rows that match only a similar label, an overlapping period, or an aggregated series are not included as supporting observations.
- The detail panel shows a bounded table of normalized values, periods, sample size, rights/permitted-use status, quality metadata, and short import/source identifiers. Raw source URLs, source-reference contents, license-reference contents, and connector credentials are excluded.
- Partial graph paths, missing or aggregated lineage, row-count mismatch, and truncated report retrieval remain explicit limitations. The UI does not treat missing rows as evidence that a finding is unaffected.
- The "Use this finding in analyst review" action opens or focuses the existing report-level Analyst review form. It does not create a new decision workflow or write an event on its own.
- When the existing review is submitted, the backend flow recomputes the dataset snapshot and checks the selected finding context against the current report, workspace, user and snapshot. The append-only review event stores only the finding node/label, evidence status, series/observation counts and snapshot hash—not row-level values or source references.
- All approval requirements, checklist acknowledgements, pending-deletion safeguards, workspace-context checks and Neon RLS enforcement remain unchanged.
