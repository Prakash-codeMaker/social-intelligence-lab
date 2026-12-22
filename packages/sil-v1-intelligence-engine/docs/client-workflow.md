# SIL Client Intelligence Workflow

## Purpose

The Agency Desk report workflow connects a customer question to source-aware evidence, an analyst decision, a client deliverable and a measured first-party outcome. It is a lightweight V1 operating workflow, not an automated strategist or an attribution engine.

## Workflow

1. **Define the brief.** Save the business question, dataset, primary entity and up to eight competitor names on a report draft.
2. **Check evidence coverage.** Inspect source references, sample-size fields, rights labels, permitted-use labels and metric-dictionary matches. Coverage is metadata presence, not proof of validity.
3. **Compare competitors cautiously.** The comparison helper pairs only records sharing the exact platform, metric key, unit, data scope, collection method and reporting period. It computes unweighted descriptive means from supplied records. It will not fill gaps with another platform, a different period, or an inferred zero.
4. **Review as an analyst.** Record either `approved` or `changes_requested` with required notes. This is an internal review state only; it does not publish, email or share the report.
5. **Generate the client report.** The HTML report includes the business question, evidence coverage, exact-match competitor comparisons where available, observation lineage and Evidence Passport.
6. **Track the outcome.** Record a client-reported first-party KPI, its baseline, current result, measurement date and notes. The record is before/after context, not causal attribution.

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
- Synthetic demo observations must not be used as client evidence.
- Analysts must independently confirm authorization, client-sharing permissions and any relevant source/license restrictions before delivery.

## Test coverage

The pure helper tests cover competitor-name validation, exact-dimension comparison, no-match behavior, latest review selection and outcome validation. CI also runs JavaScript syntax checks on the Agency Desk and workflow helpers.
