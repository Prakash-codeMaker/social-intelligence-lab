# Social Intelligence Lab

Evidence-first social reporting, research and analyst workflows.

Production site: https://social-intelligence-lab.vercel.app/

## Current project direction

The current product strategy, verified engineering status and next release gates are maintained in [PROJECT_STATE.md](./PROJECT_STATE.md). The current operational red lines, deployment-directory reconciliation, customer-value priorities and distribution baseline are in [SIL_RED_LINE_EXECUTION_PLAN.md](./SIL_RED_LINE_EXECUTION_PLAN.md). The chosen near-term path is a narrow, evidence-first agency pilot using customer-authorized aggregate data—not a broad social-listening connector build.

## Repository recovery

This repository is a source-control recovery of the deployed Vercel application. The original Vercel deployments were created from CLI uploads and had no Git repository attached. Source files are being restored from the deployment artifacts and public static assets.

### Layout

- `src/` — recovered production web application (static HTML, CSS and JavaScript).
- `research-api/` — recovered research API deployment assets and source that could be retrieved.
- `recovery/preview-agency-overlay/` — later Agency Desk review/approval overlay from a preview deployment; this is kept separately from the production baseline.
- `recovery/RECOVERY_STATUS.md` — exact recovery scope, omissions and follow-up work.

### Product tour

Open the Agency Desk at `/agency.html` and choose **Explore the interactive demo** to try the product without creating an account. The demo includes a sample client portfolio, Data Studio, a guided tour and a report preview. All sample observations are explicitly fictional (`synthetic_demo_only`); the demo is client-side only and does not connect to the database or write workspace data.

### Local development

The recovered production web app is a static HTML/ESM application with a small Node package manifest. It imports the Neon browser SDK from esm.sh and connects to the configured Neon Auth / Data API endpoints. Do not commit database credentials, API tokens, cron secrets or production environment values.

For an initial local smoke test, serve the `src/` directory with a static server. The original application was deployed with Vercel-specific rewrites to a separately deployed research API host; those deployment aliases and project settings must be reviewed before using this repository as a Vercel production source.

#### Automated Neon Auth acceptance

The preferred no-browser acceptance path runs real Neon email sign-up/OTP verification, cryptographic JWT checks, Data API import and two-user RLS tests in GitHub Actions without stored credentials. See [SIL_NEON_AUTHENTICATED_API_ACCEPTANCE.md](./SIL_NEON_AUTHENTICATED_API_ACCEPTANCE.md). The interactive Playwright route remains available for separate UI testing.

#### Local authenticated acceptance

The credential-free, headed Playwright workflow for real Neon Auth sign-in, JWKS-verified JWTs, tenant isolation and synthetic-evidence safeguards is documented in [SIL_LOCAL_AUTHENTICATED_ACCEPTANCE.md](./SIL_LOCAL_AUTHENTICATED_ACCEPTANCE.md). It uses manual Vercel SSO and email OTP entry; it does not require GitHub secrets or a browser-automation wallet.

#### Customer pilot

The manual-first, invitation-only customer pilot is documented in [SIL_CUSTOMER_PILOT_RUNBOOK.md](./SIL_CUSTOMER_PILOT_RUNBOOK.md). The execution kit includes a [customer brief](./SIL_PILOT_CUSTOMER_BRIEF.md), [session playbook](./SIL_PILOT_SESSION_PLAYBOOK.md), [measurement protocol](./SIL_PILOT_MEASUREMENT_PROTOCOL.md), [scorecard template](./SIL_PILOT_SCORECARD_TEMPLATE.csv) and [decision record](./SIL_PILOT_DECISION_RECORD_TEMPLATE.md). These templates are for controlled pilot execution; completed customer evidence must stay in a customer-approved private location.

## Important

- Do not assume a preview overlay is already deployed to the production domain.
- Do not enable social feed ingestion or billing merely by deploying this repository. Those functions have separate policy, environment and security gates.
- Evidence Passport integrity checks prove consistency of the generated report artefact; they do not independently prove the authenticity of upstream source data.
- Keep the repository private before adding any operational secrets or non-public datasets.

## License

No license is declared. All rights remain with the project owner.
