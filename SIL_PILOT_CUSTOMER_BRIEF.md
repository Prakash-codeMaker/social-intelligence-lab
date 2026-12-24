# SIL agency pilot: customer brief

Last reviewed: 2026-12-24  
Status: proposed invitation-only, manual-first pilot  
Companion documents: [session playbook](./SIL_PILOT_SESSION_PLAYBOOK.md), [measurement protocol](./SIL_PILOT_MEASUREMENT_PROTOCOL.md)

## The question we want to answer

Can Social Intelligence Lab (SIL) help an agency produce one client report with stronger evidence traceability and less analyst effort, without introducing unacceptable workflow friction?

This is a test of a specific reporting workflow. It is not a claim that SIL has already demonstrated ROI, replaced an analyst, or independently verified the truth of upstream platform data.

## What SIL is being tested for

For one agreed reporting question, SIL is intended to help an analyst:

- import a customer-authorized aggregate analytics export;
- review accepted, duplicate and rejected rows and their reasons;
- inspect source context and metric definitions;
- prevent comparisons when platform, metric, unit, scope, collection method or period do not match;
- record an analyst review decision;
- generate a versioned report with an Evidence Passport linked to the reviewed evidence snapshot.

The Evidence Passport is an integrity and traceability artefact for the generated report. It does not independently authenticate the upstream source or prove that a platform export is complete or truthful.

## Proposed scope

| Item | Pilot boundary |
|---|---|
| Agency | One agency team |
| Brand | One client/brand |
| Business question | One specific reporting or campaign question |
| Comparators | Up to three, only when dimensions match |
| Period | One agreed reporting period |
| Input | One authorized aggregate export, using the current in-product CSV template |
| Participants | One reporting analyst and one agency decision-maker; client-side reviewer optional |
| Workflow | Existing process compared with the SIL-assisted process |
| Delivery | One reviewed report, Evidence Passport, reconciliation notes and a short findings review |

The final scope, success threshold and permitted fields are agreed before any data is uploaded.

## What the agency provides

- A named analyst who performs the reporting task today.
- A decision-maker who can assess whether the output helps a real workflow.
- One export the agency or client is authorized to use for this purpose.
- The current reporting brief or task instructions, with confidential details removed where possible.
- A description of the existing workflow and a measured baseline. Estimates are labelled as estimates and are not treated as measured results.
- Written confirmation of the permitted data, purpose, participants and retention instructions before upload.

## What SIL provides

- A scoped onboarding and working session.
- Import and evidence-preflight walkthrough.
- A report workflow for the agreed question.
- An independently checked reconciliation and calculation summary.
- A comparison of the two workflows covering time, corrections, rework, evidence defects, operator help and decision usefulness.
- A close-out review with limitations, unresolved issues and a recommended next step.

## Data boundaries

Only customer-owned or properly licensed aggregate measurements necessary for the agreed question may be used.

Do not provide raw post text, captions, comments, direct messages, customer lists, credentials, access tokens, passwords, private profile data or unnecessary personal information. Do not send data by email or add it to GitHub issues. Use only the agreed protected pilot workspace and customer-approved transfer method.

No data should be uploaded until both sides have agreed in writing on the exact fields, purpose, access, retention and deletion process. SIL must not promise deletion until the relevant storage locations and backups have been verified.

## What this pilot does not include

- Social-platform scraping or live connector activation.
- Automated daily or weekly monitoring or a scheduler.
- Email, Slack or push notifications.
- Public API keys or developer access.
- Self-serve onboarding at scale.
- Billing, subscription or checkout activation.
- A guarantee of reach, engagement, revenue, market share, sentiment accuracy or campaign lift.

The pilot is manual-first and invitation-only. A public synthetic demo is for product explanation only; it is not evidence of customer-data performance.

## How success is judged

The pilot has non-negotiable safety and correctness gates: access separation must hold, imported counts must reconcile, deterministic calculations must independently match, incompatible comparisons must be blocked, and the report, approval and Passport must refer to the same evidence snapshot.

Only after those gates pass do we evaluate workflow completion, active analyst time, rework and whether the report helped a real decision. The desired time or quality threshold is agreed before the session. A single pilot is a case study, not proof of market-wide ROI.

Either side can pause the pilot if data rights, access, safety, correctness or scope become unclear.

## Next step

Start with a 20-minute no-data scoping call. The purpose is to choose the reporting task, confirm the decision-maker and analyst, agree the success threshold, and decide whether there is a safe, authorized aggregate export. No customer data is required for that first conversation.

---

*This brief describes a product pilot, not a legal agreement, security certification, data-processing agreement or commitment to a production service. Any required customer procurement, legal or security review must be completed separately before data is shared.*
