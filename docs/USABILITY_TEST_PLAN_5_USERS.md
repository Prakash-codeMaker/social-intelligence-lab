# Five-person usability test plan

**Product:** Social Intelligence Lab (SIL)  
**Prepared for:** design PR #10 — `design/sil-ux-system-2026`  
**Design commit covered:** `7116a63c4878dc232841bea3070dc58e5bf50473`  
**Purpose:** observe whether intended users can understand the offer, discover the demo, navigate its sample workflow and correctly interpret its evidence limits.

## 1. What this test can and cannot validate

This is a small, formative usability study. Five participants are enough to expose recurring navigation, wording and comprehension problems; they are not a statistically representative sample and cannot establish market demand, product-market fit or business impact.

The currently documented public demo is fictional and client-side only. Its sample data is not live intelligence, does not connect to a social platform and does not persist workspace data. The demo can validate product comprehension and demo usability, but it cannot validate real customer-data workflows, analytical accuracy or customer outcomes.

The authenticated Agency Desk must **not** be included in customer sessions until the protected UI and API previews are aligned to the same reviewed commit and the operator has completed the acceptance checks in `SIL_CUSTOMER_PILOT_RUNBOOK.md`. The 2026-12-24 PR #10 Vercel previews were blocked by the account's daily deployment quota. Do not bypass that quota, use production, or substitute a stale preview.

**Environment gate before recruiting:** publish or otherwise provide a participant-accessible test build of the exact PR head SHA above, then verify the homepage, Agency Desk landing page and demo all load from that build. Record the tested URL, commit SHA, date and browser. If that is not possible, use a local in-person formative session and clearly mark the results as local-only; do not call it a live customer-pilot validation.

## 2. Participants

Recruit five people who resemble the intended users, ideally:

1. Agency owner or account director who oversees client reporting.
2. Social media strategist or social listening practitioner.
3. Brand or marketing manager who consumes agency reports.
4. Marketing/data analyst who works with campaign metrics or exports.
5. Consultant or small-agency operator who prepares client-facing insights.

Prefer people who have not seen SIL before. Avoid recruiting five developers or close collaborators; they are likely to overlook terminology and workflow problems that a target user would notice.

Ask only enough screening questions to confirm their work involves social/marketing reporting, reviewing performance evidence or using client-facing reports. Do not collect client names, account credentials, private messages or confidential campaign data.

## 3. Session setup

- **Format:** one participant at a time; moderated, preferably in person or over a screen-share.
- **Duration:** 25–30 minutes per participant.
- **Device:** desktop or laptop for the primary run; note mobile observations separately.
- **Browser:** current Chrome or another supported modern browser; record the actual browser and viewport.
- **Materials:** the exact tested build, this task script, a blank observation sheet and a timer.
- **Data:** use only the fictional sample data included in the demo. Do not ask participants to upload a customer export.
- **Recording:** obtain consent before recording. If consent is not given, take written notes. Do not record passwords, private customer information or unrelated desktop content.

### Moderator opening script

“Thanks for helping us evaluate this product. We are testing the product, not you. I’ll give you a few realistic tasks and I’m interested in what you expect, what you notice and where you get stuck. Please think aloud as you go. I won’t explain the interface unless you ask; if you do ask, I may first ask what you would try next. The demo uses fictional sample data, so please do not enter real client information. You can stop at any time.”

Do not pitch the product, teach the interface or lead the participant toward a preferred answer.

## 4. Tasks and exact prompts

Read each prompt as written. Start the timer when the participant begins. Do not point to controls or name the destination.

| # | Participant prompt | What to observe | Target time |
|---|---|---|---:|
| 1 | “Imagine your agency is evaluating a new reporting tool. From this page, tell me what you think Social Intelligence Lab helps a team do, and who you think it is for.” | Whether the value proposition and intended user are understood without a walkthrough; words or claims that confuse them. | 2 min |
| 2 | “Show me how you would try the product before creating an account or entering any information.” | Whether the demo is discoverable, the CTA label is clear, and the participant understands that the demo is safe to explore. | 2 min |
| 3 | “You have opened the demo. Find the guided tour and use it to understand the main areas. Then tell me which area you would use first to inspect a client’s performance.” | Tour discoverability, navigation labels, orientation, backtracking and mental model of the sections. | 4 min |
| 4 | “Look through the sample data and its preflight checks. Tell me what the checks are showing, and whether you think these observations are real customer data.” | Whether synthetic/sample status is noticed; whether the preflight result is understandable; whether the participant confuses sample checks with a live import. | 4 min |
| 5 | “Open the sample report. Find the evidence context and limitations. Based on what you see, what could you responsibly tell a client, and what would you avoid claiming?” | Report discoverability, evidence provenance, limitations comprehension, overclaim risk, and whether the participant can return to the prior view. | 5 min |

After each task, ask: “How confident are you that you completed that correctly?” Score 1 (not confident) to 5 (very confident). Do not explain whether their answer is correct until all tasks are complete.

### Post-task questions

1. “What felt easiest?”
2. “Where did you hesitate or expect something different?”
3. “What, if anything, made you trust or distrust the information?”
4. “What did you expect the product to do that it did not do?”
5. “Would you know what to do next if you wanted to evaluate this for a real client? What would that next step be?”

Finish with: “In your own words, what does this demo actually prove, and what does it not prove?”

## 5. Scoring rubric

Score each task independently:

- **2 — Unassisted success:** completed the requested task and gave a substantively correct explanation without hints.
- **1 — Assisted / partial:** completed only after a hint, took a substantially incorrect path before recovering, or gave an incomplete explanation.
- **0 — Not completed:** could not complete, abandoned, or formed a materially incorrect understanding.

For each task, record completion time, first point of hesitation, wrong turns, moderator assistance, confidence (1–5) and a short verbatim quote. Do not equate a fast click with understanding.

### Observation sheet

Duplicate this table for each participant. Use participant IDs P1–P5, not names.

| Task | Score (0–2) | Time | Confidence (1–5) | Hesitation / wrong turn | Quote or observed issue |
|---|---:|---:|---:|---|---|
| 1. Understand the offer | | | | | |
| 2. Find the demo | | | | | |
| 3. Navigate the tour | | | | | |
| 4. Interpret sample data/preflight | | | | | |
| 5. Explain report evidence/limits | | | | | |

**Participant background (non-identifying):** role category: ___; years using reporting tools: ___; desktop/mobile: ___; browser: ___; build SHA: ___; session date: ___.

## 6. Success criteria for this five-person round

Treat these as decision thresholds for prioritizing fixes, not statistical proof:

- At least **4 of 5** participants explain the core product purpose and intended user accurately (Task 1).
- At least **4 of 5** find and enter the demo without help (Task 2).
- At least **4 of 5** navigate the tour and reach the requested sample area without moderator intervention (Task 3).
- **All 5** correctly recognize that the demo data is fictional and do not mistake the preflight preview for a real customer import (Task 4).
- At least **4 of 5** can identify a meaningful evidence limitation and avoid claiming that the sample report proves causation, complete platform coverage or independently authenticated source truth (Task 5).
- No unresolved issue causes a participant to believe that social-platform ingestion, automatic monitoring, notifications, persistent sample review, public API access or billing is already active when it is not.

A single serious misunderstanding about real data, privacy, persistence or unsupported capabilities is a release-copy issue even if the numerical thresholds pass.

## 7. Severity and prioritization

Classify findings by impact:

- **P0 — Trust/safety blocker:** participant believes fictional data is real, believes private data is stored or sent when it is not, or is encouraged to provide sensitive/unauthorized data.
- **P1 — Core journey blocker:** participant cannot find or use the demo, loses their place, or cannot understand what the report evidence supports.
- **P2 — Repeated friction:** confusing labels, avoidable backtracking, hard-to-read content or non-obvious but recoverable controls.
- **P3 — Polish:** visual preference or minor wording issue with no meaningful effect on task completion or comprehension.

Fix P0 and P1 before broadening exposure. Fix a P2 when it repeats across at least two participants or materially increases task time. Keep P3 findings in a backlog unless inexpensive and clearly beneficial.

## 8. Synthesis after participant five

Create one finding per distinct issue, not one finding per participant. For each finding include:

- **Finding:** concise description.
- **Evidence:** participant IDs and task numbers; count out of five.
- **Impact:** affected task, comprehension or trust.
- **Severity:** P0–P3.
- **Proposed change:** specific wording, navigation or interaction change.
- **Validation:** which task should be rerun after the fix.

Report the results in this format:

| Measure | Result |
|---|---|
| Participants completed | /5 |
| Task 1 unassisted success | /5 |
| Task 2 unassisted success | /5 |
| Task 3 unassisted success | /5 |
| Task 4 correct synthetic-data understanding | /5 |
| Task 5 evidence-limit comprehension | /5 |
| P0 findings | count + IDs |
| P1 findings | count + IDs |
| Most common hesitation | short description |
| Highest-priority change | one specific action |

Do not report only an average task score. Include the misunderstanding or failure behind each important number.

## 9. Gate for a later authenticated pilot

This five-person demo study does **not** approve the authenticated Agency Desk for customer data. Before a separate authenticated pilot:

- Confirm protected UI and API preview deployments use the same reviewed commit.
- Complete the operator acceptance checks in `SIL_CUSTOMER_PILOT_RUNBOOK.md`.
- Use invited participants and a dedicated protected test environment.
- Obtain permission for any customer-owned aggregate export; exclude raw posts, captions, comments, private messages, tokens and unnecessary personal data.
- Verify workspace isolation, viewer/analyst permissions, import reconciliation, approval freshness, Evidence Passport consistency and report history.
- Keep ingestion, monitoring bridge, notifications, public API keys and billing disabled unless their separate release gates have passed.

## 10. Decision record

After synthesis, choose one:

- **Proceed to another usability round:** core tasks pass; only low-severity friction remains.
- **Revise and retest:** one or more repeated P1/P2 issues remain.
- **Stop and fix trust/safety wording:** any P0 issue remains.
- **Not yet testable:** exact PR build is inaccessible or does not match the recorded commit. Do not interpret this as a usability pass.

**Owner:** ___  
**Build URL:** ___  
**Commit SHA:** ___  
**Session dates:** ___  
**Decision:** ___  
**Follow-up PR/issues:** ___
