# SIL pilot session playbook

Last reviewed: 2026-12-24  
Applies to: invitation-only, manual-first agency pilot  
Companion: [customer brief](./SIL_PILOT_CUSTOMER_BRIEF.md), [measurement protocol](./SIL_PILOT_MEASUREMENT_PROTOCOL.md), [scorecard CSV](./SIL_PILOT_SCORECARD_TEMPLATE.csv), [customer pilot runbook](./SIL_CUSTOMER_PILOT_RUNBOOK.md)

## Operating principle

Run one real workflow, with the scope frozen before measurement. Prove safety and correctness before discussing speed or value. Record what happened, including failed tasks, workarounds and operator assistance. Do not turn a single customer result into a generalized ROI claim.

## Roles

| Role | Responsibility |
|---|---|
| Agency decision-maker | Owns the business problem, confirms data authorization and evaluates whether the output informs a decision |
| Reporting analyst | Performs the existing and SIL-assisted workflows; explains normal steps and friction |
| SIL facilitator | Guides access and task sequence; observes without coaching; records interventions |
| Independent evaluator | Prepares expected counts/calculations before seeing SIL output; checks import, comparisons, report and Passport |
| Client-side reviewer (optional) | Confirms whether the report answers the agreed client question |

For a small pilot, the facilitator and evaluator may be the same person only if the independent calculation sheet is prepared and timestamped before opening the SIL report. Record this limitation.

## Gate 0 — no-data discovery

Do not request or accept a data file during the first call.

Confirm:

- [ ] The agency has a recurring reporting task that is painful or risky enough to test.
- [ ] The decision the report is meant to support is explicit.
- [ ] The analyst who does this work today can participate.
- [ ] A decision-maker can review the result and discuss a next step.
- [ ] The agency can identify an export it is authorized to use.
- [ ] The agency agrees to a baseline and SIL-assisted comparison.
- [ ] The agency is willing to define a success threshold before the test.
- [ ] The workflow can be tested without raw social content, credentials or unnecessary personal data.

**Stop here** if the only requested outcome is live scraping, unapproved competitor monitoring, automated notifications, a guaranteed business result or an unapproved transfer of personal/confidential data.

Discovery questions:

1. Show me the report or recurring task you want to improve. What decision is made from it?
2. Which steps consume the most analyst time: export, cleanup, metric reconciliation, comparison, review or presentation?
3. Which mistakes are most costly or difficult to catch?
4. How do you currently decide whether two metrics are comparable?
5. Who signs off on the report and what evidence do they need?
6. What export can you lawfully provide for this limited purpose?
7. What measurable result would make a second pilot worthwhile?
8. Who would approve a paid continuation, and what would they need to see?

Record exact answers; do not turn opinions into facts.

## Gate 1 — written scope and data contract

Before any upload, complete the customer-approved scope record in the private pilot log:

- organization and anonymized pilot ID;
- named business question and decision;
- brand, comparator set and exact reporting period;
- source/export name, owner and authorization basis;
- permitted columns and fields to exclude;
- transfer method and access list;
- retention/deletion instruction and who will verify it;
- baseline task definition and timing method;
- success threshold and stop conditions;
- deviations that would invalidate the comparison.

Use the current in-product CSV template. Do not invent column names or transform the export to fit an assumed schema. If mapping is required, document every mapping and retain a copy of the original outside SIL only in the customer-approved location. No raw customer rows belong in this repository.

## Gate 2 — environment and access readiness

Before inviting the customer:

- [ ] UI Preview and API Preview identify the same reviewed branch commit.
- [ ] Both deployments are protected and access is limited to the invited cohort.
- [ ] The release gates in the customer runbook have passed.
- [ ] Production project, database roles, rewrites and ingestion settings are untouched.
- [ ] No live connectors, monitoring bridge, scheduler, notifications or billing are enabled for this test.
- [ ] A test user can access only the intended workspace.
- [ ] A viewer cannot perform analyst-only review or approval actions.
- [ ] A second workspace/user test shows no cross-tenant data.
- [ ] An operator knows how to stop the session and whom to contact for an access or data incident.

**Hard stop:** any tenant-isolation failure, unexpected production access, unapproved data flow, exposed credential or uncertainty about the deployed UI/API commit. Do not upload customer data to investigate.

## Gate 3 — prepare the measurement before opening SIL output

1. Freeze the business question, dataset version, reporting period, entities, metric definitions and expected report sections.
2. Save a copy/hash or other stable identifier for the exact input file in the customer-approved evidence location. Do not add the file to GitHub.
3. Prepare an independent worksheet/script with expected source rows, accepted/duplicate/rejected counts and all deterministic calculations.
4. Define comparison eligibility rules for platform, metric, unit, scope, collection method and period.
5. Record analyst familiarity with the existing workflow and SIL.
6. Agree which tasks and timing events count. Include export, cleanup, import, review and final handoff in end-to-end time.
7. Select workflow order. If more than one comparable analyst/task is available, counterbalance order. If only one analyst completes both, randomize where practical and explicitly note learning/carryover risk.

Do not use SIL's displayed output to create the expected-results worksheet. Do not retroactively change thresholds after seeing results.

## Gate 4 — run the paired workflow

The baseline and SIL-assisted runs must answer the same question using the same input version and scope. Do not compare different reporting periods, entity sets, metrics or levels of cleanup.

For each workflow:

1. Read the same frozen task brief.
2. Start the timer at the pre-agreed start event.
3. Record active analyst time separately from unattended waiting.
4. Record manual corrections and transformations, with category and reason.
5. Record rework cycles after initial review.
6. Record every operator intervention: duration, cause and whether it was training, product defect, environment/access or scope clarification.
7. Stop the timer when the agreed report is reviewable and handoff-ready.
8. Save report/version identifiers and evidence references in the private log.

Do not silently coach the analyst. If help is needed, provide it, record it and classify the intervention. Do not exclude a failed or slower task just because it hurts the result. Exclusions are allowed only for a pre-defined reason and must remain visible in the deviations log.

If the customer changes the question, period, entity set, metric definitions or source file mid-run, pause. Record the deviation; restart the affected comparison from a clean scope or mark it invalid.

## Gate 5 — independent verification

Before customer debrief, evaluator checks:

- source rows = accepted + duplicate + rejected under the documented import counting rules;
- rejection reasons and duplicate handling are consistent;
- every report aggregate, baseline, percentage movement and ranking used in the decision;
- no comparison crosses incompatible platform, metric, unit, scope, collection method or period;
- missing periods remain missing and are not silently represented as zero;
- report approval refers to the exact dataset snapshot;
- Passport and private history refer to the same snapshot, approval and report version;
- a data or brief change makes the previous approval/report milestone stale as specified.

For deterministic counts/calculations, any unexplained mismatch is a failed gate. Allow only a documented display-rounding tolerance. Never average away an integrity failure.

## Gate 6 — debrief without leading the customer

Ask the analyst first, before showing the facilitator's interpretation:

1. What was easier or harder than the normal process?
2. Which step took more time than expected?
3. What did SIL catch that the existing process might have missed?
4. Which result do you trust, and what would you still verify?
5. What did the Evidence Passport prove, and what did it not prove?
6. Would you repeat this workflow without the facilitator? What help would you still need?

Ask the decision-maker separately:

1. Did the report answer the agreed question?
2. Which specific evidence changed or clarified a decision?
3. What is still missing before you would use it with a client?
4. Would this solve a recurring problem or only this one task?
5. What would need to be true to approve another pilot or paid continuation?

Record exact feedback with permission. Separate observed behavior, measured results, customer statements and SIL hypotheses.

## Gate 7 — decision

### Stop / remediate

Any security, authorization, tenant isolation, calculation, comparison, approval or Passport integrity failure. Do not expand.

### Continue one-to-one

Safety and correctness pass, but the workflow remains confusing, assistance is high, time outcome is neutral/negative or decision usefulness is not yet clear. Fix one highest-severity issue and repeat the same scoped task.

### Expand to a small cohort

All hard gates pass; the customer completes the workflow without operator database intervention; baseline and SIL measures are complete; a concrete decision benefit is documented; and a buyer confirms a specific next step toward paid continuation. A single pilot remains directional case evidence, not a generalizable ROI result.

## Required session record

Use [SIL_PILOT_SCORECARD_TEMPLATE.csv](./SIL_PILOT_SCORECARD_TEMPLATE.csv) for one row per workflow/task. Keep the detailed private evidence register in the customer-approved location. The Git repository should contain templates and product documentation only—never customer data, raw exports, private feedback or credentials.

At close-out, complete:

- pilot ID and anonymized customer segment;
- reviewed UI/API commit IDs;
- scope and exact input version;
- task order and analyst familiarity;
- baseline and SIL active/elapsed times;
- import reconciliation and independent calculation result;
- invalid comparisons and defects found;
- operator assistance, rework and deviations;
- usefulness feedback and commercial next step;
- unresolved risks and decision: stop/remediate, continue one-to-one or expand.

No pilot is customer-verified until the real session has occurred and the private evidence has been reviewed.
