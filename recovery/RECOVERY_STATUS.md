# Source recovery status

Updated: 2026-12-22

## Deployments used as sources

- Production web application: `social-intelligence-2cfla08mf-im-prakashs-projects.vercel.app` (deployment `dpl_EB8nxGKmiRUgNo7PMvqchkb9kQpf`).
- Research API deployment: `social-intelligence-lvdpmpis5-im-prakashs-projects.vercel.app` (deployment `dpl_GphRM6JDbpsKGfU4fHYhTRRonV5q`).
- Agency Desk review/approval preview: `social-intelligence-mj0jj5wi7-im-prakashs-projects.vercel.app` (deployment `dpl_aSwrb6gcAReMJSUy7tVwncAEpH85`).
- Later staging role-sync patch: `social-intelligence-hpr8srt80-im-prakashs-projects.vercel.app` (deployment `dpl_8WNwxm4aRKTXwY3cqiJgGt3D9YQi`).

## Recovered in this repository

- Production front-end HTML, CSS and JavaScript fetched from the deployed public assets.
- Production package manifest.
- One complete billing cancel handler.
- Research API `data.js`, `lib/feed-engine.js`, `lib/decision-brief.js`, package manifest and index page.
- A separate copy of the Agency Desk preview overlay JavaScript, plus its matching HTML/CSS references.
- The staging role-sync patch.
- Vercel routing/cron configuration reconstructed from the deployment configuration response and verified rewrite destinations.

## Quality improvements added in this recovery

- Keyboard skip links and visible focus indicators across the homepage, Agency Desk, Research Workspace, CSV audit, sample report and Passport verifier.
- Mobile navigation now returns focus to the menu button when dismissed with Escape.
- Homepage social sharing metadata and a brand SVG favicon.
- Hero and feature images reference a stable, immutable Vercel deployment URL so they continue to load when the project alias moves.
- Agency Desk billing panel clearly states that the private beta is free and checkout is disabled; it no longer calls billing status endpoints while billing is off.
- Vercel project root directory is set to `src/`, matching the recovered deployment structure.

## Known gaps — not falsely marked complete

The Vercel source-file contents action truncates larger source files at roughly 1.5 KB of decoded content. The following deployed sources were identified but could not be retrieved in full through that endpoint:

- Production billing: `src/api/billing/_lib.js`, `checkout.js`, `status.js`, `verify.js`, `webhook.js`.
- Research API routes: `src/api/decision-brief.js`, `feeds-status.js`, and `ingest.js`. The deployed `src/api/ingest.js` was located in the Vercel deployment file tree and its opening source was inspected; its local `dateIsValid()` accepts only `YYYY-MM-DD`, rejecting a PostgreSQL DATE serialized as an ISO-midnight timestamp. The Vercel source-content response is truncated, so the complete handler has not yet been restored into Git. A clean replacement handler is now present on the SIL V1 feature branch at `research-api/src/api/ingest.js`, backed by `research-api/src/lib/ingest-runner.js` and `ingest-auth.js`. It is a reconstruction, not a verbatim restoration, and has not been deployed.
- Research data payload: `src/site.pack` (opaque binary response).
- Image assets: `src/assets/evidence-review.webp`, `review-detail.webp`, and `team-collab.webp` (binary bytes were not returned losslessly by the available fetch path).
- Compressed research modules from the separate module deployment: `analyst-audit.js.gz`, `analyst-insights.js.gz`, `research-dossier.js.gz`, and `research-workflow.js.gz`.

These files remain on the original Vercel deployments. Do not delete those deployments or change production routing until these gaps are recovered from the original local source or a lossless Vercel deployment export.

## Deployment and safety notes

- The repository is currently public, as requested. Do not add secrets, credentials, private datasets or customer exports while it remains public.
- No environment variable values, database credentials, cron secrets or payment secrets were copied into Git.
- The preview Agency Desk overlay is stored separately and must not be assumed to be production code.
- A current Vercel deployment is Git-linked to this repository's `main` branch; the older research API deployment remains a CLI-uploaded source artifact. No new preview or production deployment has been triggered.
- Before changing project roots, rewrites or production build behavior, recover missing deployment-only files, reconcile the multi-deployment rewrites, add a root build/verification script, and test in an isolated preview deployment.
- Billing and social feed ingestion remain gated; deployment alone must not switch them on.

## 2026-12-22 policy-gate investigation

- Added `research-api/src/lib/policy-date.js` to canonicalize PostgreSQL DATE values represented as either `YYYY-MM-DD` or UTC-midnight ISO strings.
- The recovered `research-api/src/lib/feed-engine.js` now exposes `validateSourcePolicy()`; it checks the top-level acknowledgement/date, nested review date and scope, and consistency between the reviewed terms URL and the source terms URL before collection.
- Added integration tests for date normalization, missing acknowledgement, mismatched nested review metadata, and the current Mastodon terms URL mismatch.
- The deployed ingestion handler remains a known deployment-only source gap. It still contains its own legacy date matcher in the available Vercel source prefix; it has not been updated by this PR or redeployed. Therefore the live `policy_hold` is not yet resolved.
- Production database rows, source enablement, collection schedules and Vercel deployments were not changed during this investigation.

## 2026-12-22 ingestion replacement and staging boundary

- The feature branch now contains a complete, independently testable `/api/ingest` replacement and a policy-gated runner. It validates operator acknowledgement, reviewed policy status/date/scope, terms URL agreement, fixed HTTPS host allowlists, retention, aggregate observation schema and source-specific daily run limits before storage.
- Ingestion requires `INGEST_CRON_SECRET` or `CRON_SECRET` and uses `FEED_DATABASE_URL` or `DATABASE_WRITE_URL`; it does not fall back to the read-only `DATABASE_URL`.
- The Vercel project currently has the cron secret and feed-writer database connection configured for production only. Preview does not receive those production credentials, so the replacement handler fails closed in preview unless a separate staging-only secret and writer connection are deliberately configured.
- The existing production deployment still runs the old deployment-only handler. The replacement has not been deployed, and the production `policy_hold` remains unresolved.
- Mastodon remains held by the reviewed nested terms URL mismatch. Bluesky passes the new source-policy validator in tests, but no live network collection has been attempted as part of this work.
- GitHub Actions for the latest code-bearing commit passed 34 tests with zero failures and the synthetic demo passed.
- No production environment variables, source records, database rows, cron schedule or deployments were modified.
