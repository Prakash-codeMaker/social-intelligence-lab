# SIL pilot measurement protocol

Last reviewed: 2026-12-24
Applies to: invitation-only, manual-first customer pilot
Companion: [SIL_CUSTOMER_PILOT_RUNBOOK.md](./SIL_CUSTOMER_PILOT_RUNBOOK.md)

## Purpose

Measure whether SIL improves the reliability and economics of one real, customer-authorized marketing reporting workflow. This protocol separates measured outcomes, customer-reported feedback and hypotheses. Synthetic demo results must never be entered as pilot evidence.

## Pilot design

- Recruit one digital agency serving multiple consumer brands, preferably e-commerce, beauty, fashion, food or FMCG.
- Include one agency owner/operations decision-maker and one reporting analyst. Invite the relevant client-side stakeholder to review the final report where practical.
- Select one real reporting question, one brand, no more than three competitors, one exact date-bounded reporting period and one authorized aggregate export. Record the inclusive start and end dates before timing begins.
- Use a paired workflow: the analyst completes the normal workflow and the SIL-assisted workflow for the same reporting question and comparable input scope. Randomize the order where practical; record the order because learning effects can bias timing.
- Do not change the source data, metric definitions or reporting scope between the two workflows. Record any unavoidable differences.
- Start only after the protected UI and API previews are confirmed to run the same reviewed commit and all runbook release gates pass.

## Pre-registered measurement and comparison controls

Before the session, write down one primary hypothesis and its success threshold. Examples include lower active analyst time, fewer manual corrections, fewer rework cycles or stronger traceability. The customer and SIL must agree which outcome matters most before seeing the SIL result. There is no universal percentage-saving threshold; choose a threshold that is meaningful for the specific task and label it as a pilot target, not a product benchmark.

Freeze the task brief, inclusive reporting-window dates, input version, entity set, metrics, comparison rules and expected output before timing begins. The normal workflow and SIL run must use the same date window; log any observation excluded for crossing a window boundary. Baseline and SIL-assisted runs must use the same source export and scope. A historical estimate is not a measured baseline; label it as reported/estimated and do not calculate measured time savings from it.

Record workflow order and analyst familiarity. When one analyst does both workflows, treat learning and carryover effects as a limitation. Counterbalance order across comparable tasks/analysts where practical. Never compare analysts with materially different experience as though they were randomized equivalents.

Prepare the independent expected-results worksheet before reviewing SIL output. Record every task, including failed, slower and incomplete attempts. Exclude a task only for a reason defined before the run; preserve the excluded record and reason. Scope changes require a pause and a documented deviation, followed by a clean rerun or an invalidated comparison.

A one-agency, one-brand pilot is a case study. It can establish whether the workflow worked for that task and customer; it cannot establish statistical significance, repeatability across agencies or generalized ROI.

## Evidence and data boundaries

Permitted pilot input: customer-owned or properly licensed aggregate measurements needed for the agreed question.

Do not collect or upload raw posts, comments, captions, private messages, credentials, access tokens, personal data not required for the task, or data whose use is not authorized. Keep customer row-level data and confidential feedback out of this repository and public GitHub issues. Store the private pilot log only in an access-controlled customer-approved location.

## Baseline and SIL measures

Record the following separately for each workflow:

| Measure | Definition |
|---|---|
| End-to-end elapsed time | Minutes from beginning the agreed workflow to a reviewable report, including export, cleanup, import and review |
| Active analyst time | Minutes actively spent by the analyst; exclude unattended waiting and record excluded wait separately |
| Manual corrections | Count of manual data corrections or transformations, with a short category |
| Rework | Number of return-to-edit cycles after initial review |
| Data-quality defects found | Count of duplicate, invalid, missing-metadata or inconsistent rows/fields detected |
| Invalid comparisons | Count of comparisons that violate the agreed matching dimensions |
| Reconciliation variance | Difference between independently recalculated and SIL-reported counts/metrics |
| Decision usefulness | Stakeholder rating and written explanation; qualitative, not a causal business outcome |
| Assistance required | Number and duration of operator interventions, classified as product issue, training or environment issue |

For each timing measure, record start/end timestamps and the person recording them. Do not infer time saved from a partial workflow.

### In-product Customer Value Ledger

The Agency Desk report outcome form includes a compact, optional Customer Value Ledger. Use it only after the report has been reviewed and the first-party KPI outcome is being recorded. It stores, in the same append-only report audit event:

- Baseline and SIL active minutes for the same agreed task scope, plus timing method; SIL review minutes are a subset of SIL active minutes, not additional time.
- Revision-cycle and reconciliation-correction counts.
- Client usefulness only when the source is explicitly recorded as direct client feedback. Leave it as not collected when the response was not obtained; do not turn analyst opinion into client feedback.
- Whether the report led to a decision and whether the client wants to repeat the workflow.
- Optional short, non-sensitive measurement context.

The ledger is optional and does not replace this full pilot scorecard. It does not capture elapsed time, unattended waiting, export-cleanup time, operator interventions, defect counts, independent reconciliation, stakeholder rating scale, or detailed commercial conditions; those remain in the private pilot scorecard. The form reports negative time deltas honestly and never converts workflow minutes into ROI or causal business impact. Keep identifiable customer feedback, quotes and row-level customer data in the customer-approved private pilot record, not in public source control.

## Independent correctness check

Before the session, define the expected calculations and comparison rules in a separate worksheet or script controlled by the evaluator. Independently calculate:

1. Source row count.
2. Accepted, duplicate and rejected row counts, with rejected reasons.
3. Every displayed aggregate, baseline, percentage movement and ranking used in the report.
4. Eligibility of each comparison across platform, metric, unit, scope, collection method and reporting period.
5. Whether missing periods remain missing rather than being silently treated as zero.
6. Whether approval and the generated Passport refer to the exact same dataset snapshot and report version.

Acceptance for the tested scope requires exact reconciliation for deterministic counts and calculations (allow only a documented numeric rounding tolerance where the display format requires it), and zero invalid comparisons. Any unexplained mismatch is a failure, not an average score.

## Value calculations

Calculate time capacity released:

    hours_released = (baseline_active_minutes - sil_active_minutes) / 60

Calculate gross labour-capacity value:

    gross_capacity_value = hours_released * customer_confirmed_loaded_hourly_cost

Calculate net estimated value only when all incremental operating costs are known:

    net_estimated_value = gross_capacity_value - incremental_export_cleanup_review_training_and_tool_costs

Report the underlying minutes and assumptions alongside any currency estimate. Capacity released is not automatically cash savings. Do not claim revenue lift, retention improvement, avoided legal exposure or causal business impact without a separate suitable study.

If baseline time is zero or SIL takes longer, report the negative or zero result honestly. Do not cherry-pick only the best task.

## Session procedure

Use the [session playbook](./SIL_PILOT_SESSION_PLAYBOOK.md) to run the gates in order. Capture one row per task/workflow in the [scorecard template](./SIL_PILOT_SCORECARD_TEMPLATE.csv) and complete the [decision record](./SIL_PILOT_DECISION_RECORD_TEMPLATE.md) after verification. Keep completed customer-specific records in an access-controlled location approved by the customer.

### Before

- Confirm the UI and API preview deployments identify the same reviewed commit.
- Confirm protected access, tenant isolation and role permissions.
- Confirm the customer is authorized to provide the export and that it contains only permitted aggregate fields.
- Agree the question, scope, metrics, comparison dimensions and success criteria in writing.
- Prepare the independent calculation sheet before seeing SIL's output.
- Record the analyst's familiarity with the existing workflow and SIL.

### During

- Observe without coaching unless intervention is needed for safety or the session would otherwise stop.
- Record task start/end times, errors, help requests, workarounds and operator interventions.
- Reconcile import counts and all displayed calculations independently.
- Test stale approval after data or brief changes.
- Verify report download, Passport digest, version history and audit linkage.
- Ask the analyst to explain what the evidence supports and what it does not support.

### After

- Ask the analyst and decision-maker what changed in their understanding and whether the report supports a real decision.
- Ask what was missing, confusing, slow or untrustworthy.
- Ask whether they would repeat the workflow and whether they would pay; record the exact answer and any stated price range without treating intent as a purchase.
- Confirm customer data handling and retention obligations with the operator.
- Keep the private session log separate from this repository.

## Scorecard

Complete one row per task/session. Use "not tested" rather than assuming a pass.

| Gate | Pass condition | Result |
|---|---|---|
| Access and tenant isolation | Invited user signs in; workspace boundaries and roles behave correctly | Not tested |
| Import reconciliation | Source = accepted + duplicate + rejected under documented counting rules | Not tested |
| Metric correctness | Independent calculations reconcile exactly within documented display rounding | Not tested |
| Comparison safety | Zero comparisons across incompatible dimensions | Not tested |
| Review integrity | Report generation requires current approval of the exact snapshot | Not tested |
| Passport integrity | Passport and version history reference the same approved snapshot and report | Not tested |
| Staleness | Data/brief change invalidates prior approval/report milestone as specified | Not tested |
| Workflow completion | Customer completes agreed workflow without operator database intervention | Not tested |
| Time outcome | Full baseline and SIL time recorded, including export/cleanup/review | Not tested |
| Decision usefulness | Stakeholder identifies a concrete decision benefit and explains why | Not tested |
| Commercial signal | Buyer states whether they would pay and under what conditions | Not tested |

## Decision rules

The primary success hypothesis and threshold must be agreed before the session. Do not invent a threshold after seeing the result. A neutral or negative time result is still a valid finding; a traceability or error-detection benefit may justify another test only when the customer identifies why it matters and a buyer confirms a concrete next step.

- **Stop / remediate:** any unexplained calculation mismatch, invalid comparison, tenant-isolation failure, unauthorized data path, missing approval gate or Passport inconsistency.
- **Continue one-to-one pilot:** correctness gates pass, but workflow friction or value evidence is mixed. Fix the highest-severity issue and repeat the same scoped test.
- **Expand to a small cohort:** all correctness/security gates pass; at least one customer completes the workflow; measured time and qualitative decision value are documented; and a buyer confirms a credible paid-pilot path. One pilot is directional evidence, not proof of market-wide ROI.
- **Do not claim production readiness** based on CI, synthetic demos or this protocol alone.

## Evidence maturity and claims

Use the following labels in internal and external updates:

- **Environment checked:** protected UI/API versions and access gates were checked; no customer workflow has been completed.
- **Workflow tested:** the agreed workflow was exercised, but customer value and independent verification may still be incomplete.
- **Single-pilot verified:** a real customer completed the scoped workflow and the private evidence record supports the specific reported measurements.
- **Repeated evidence:** the same result pattern has been reproduced across multiple independent customers/tasks using comparable definitions.

Do not use "customer-validated", "proven ROI", "production-ready" or broad accuracy claims unless the evidence actually supports that exact statement. A single pilot does not justify generalization.

## Reporting template

For each pilot, report:

- Customer segment and participant roles (use anonymized labels unless customer approves attribution).
- Business question, data source type, reporting period and scope.
- Reviewed UI/API commit identifiers.
- Baseline and SIL active time and elapsed time.
- Import counts and independent reconciliation result.
- Number of invalid comparisons and defects found.
- Operator assistance and rework.
- Decision usefulness feedback, with direct quotes only with permission.
- Willingness-to-pay response and stated conditions.
- Limitations, deviations and unresolved defects.
- Final decision: stop/remediate, continue one-to-one, or expand.

No result should be described as customer-verified until a real customer session has taken place and the supporting private evidence has been reviewed.
