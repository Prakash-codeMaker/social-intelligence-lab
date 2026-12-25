# Growth Decision Workspace V1

## Purpose

The Growth Decision Workspace is a first product slice for the SIL Decision-to-Outcome Loop. It helps an agency structure one client objective, the evidence for a finding, a planned action and a later KPI outcome in one connected record.

## Current implementation

The current page is a browser-local prototype served from `/growth-workspace.html`.

1. Define a client/brand label, business objective, KPI, unit, baseline, optional target and baseline period.
2. Record the evidence source category, evidence period, observation, interpretation and limitations.
3. Plan a specific action and hypothesis, with an owner role/team, status, due date and review date.
4. Record an observed KPI value, measurement date, other changes during the period and outcome notes.
5. View a live decision-record summary, workflow-completeness indicator and descriptive baseline-to-outcome movement.
6. Save automatically in browser local storage, export a JSON decision record, or print/save a PDF.

The page uses no external API, network request, authenticated account, database write, live connector, notification or campaign execution. Local storage is device/browser-specific and is not a secure shared customer record. The prototype warns users to use fictional or non-confidential test information.

## Measurement rules

- Counts and currency values show the signed absolute difference and relative percentage change against the entered baseline.
- Percentage metrics show the signed percentage-point difference as well as relative percentage change when the baseline is non-zero.
- A zero baseline does not produce a relative percentage change.
- The only currently encoded lower-is-better objective is reducing acquisition cost. Other objectives are treated as higher-is-better in this prototype.
- The comparison is descriptive. It does not infer causal attribution, incremental revenue or the effect of an action.
- A reached-target label compares the entered outcome with the target supplied by the user; it is not an independent validation of the target or source.

## Explicit limitations

- The user supplies every observation and recommendation; no AI strategist or automated insight model is connected to this page.
- Evidence source selections and notes are declared context, not verified provenance or usage rights.
- No actual client identity, customer dataset or outcome is persisted to SIL's authenticated workspace.
- No multi-user collaboration, assignment service, due-date reminders or scheduled outcome checks exist here.
- No external platform connector, GA4/CRM/commerce ingestion or revenue attribution is active through this prototype.
- Browser storage may be unavailable, cleared or isolated from another device. The JSON export is the portability mechanism for this prototype, not a signed or authenticated artefact.

## Next integration milestone

After usability testing, integrate this flow into the authenticated Agency Desk:

- Bind the brief to the existing organization, workspace, client and authorized dataset.
- Link every finding to exact evidence records and provenance context.
- Create an analyst-reviewed recommendation and append-only action lifecycle events.
- Store baseline and outcome measures with explicit metric definition, unit, measurement window and source reference.
- Preserve confounders and interpretation limits alongside every outcome.
- Gate customer-facing report generation on the existing analyst review and exact evidence snapshot.
- Measure pilot workflow time, corrections, rework, independent calculation reconciliation, decision usefulness and willingness to pay before making commercial impact claims.

## Pilot acceptance

A controlled pilot should test the existing manual workflow against a comparable baseline for the same client question, input scope and reporting period. Record full active analyst time, independent calculation reconciliation, invalid comparisons, operator intervention, decision usefulness and the buyer's concrete paid-continuation conditions. A single pilot is directional case evidence, not generalized product ROI.
