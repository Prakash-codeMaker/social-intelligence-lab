# SIL Release Topology and Deployment Manifest

**Audit date:** 2026-12-27  
**Repository:** `Prakash-codeMaker/social-intelligence-lab`  
**Status:** Read-only audit snapshot. No PRs merged, no branch retargeted, no project settings or production routes changed.

## Executive summary

SIL has a substantial evidence-first product implementation, but the Git integration history and Vercel project topology are not yet release-safe. Keep the current release decision at **NO-GO for production and public customer rollout**.

The current work is spread across a linear chain of 12 open draft PRs. The chain is structurally consistent: each PR after #1 targets the preceding feature branch, and its recorded base SHA matches that preceding PR's head SHA. However, the chain begins at an older `main` commit. Current `main` has advanced four commits since that base.

A separate comparison of `main` against `feature/sil-evidence-impact-v1` reports 1,174 commits ahead and 4 behind, with merge base `0141cbdea76182ee78645c369d835716f82dd519`. Treat this as a warning that the feature branch is not a small, clean release patch. It is not a safe basis for a blind merge.

Vercel's team is on the Hobby plan. The deployment API returned `api-deployments-free-per-day` (>100 calls in the 24-hour window) for the feature PR. No deployment exists for `feature/sil-anonymous-feedback` in either the staging API or Agency UI preview project.

## 1. Git release topology

### Verified PR chain

All listed PRs were open, unmerged and draft at the time of this audit.

| Order | PR | Feature | Base branch | Head branch | Head SHA |
|---:|---:|---|---|---|---|
| 1 | [#1](https://github.com/Prakash-codeMaker/social-intelligence-lab/pull/1) | SIL V1 evidence-first intelligence engine | `main` | `feature/sil-v1-intelligence-engine` | `996bf1f79a7d374fd23f5ebaf9e9978a3c0afcde` |
| 2 | [#18](https://github.com/Prakash-codeMaker/social-intelligence-lab/pull/18) | Neon Auth/API acceptance and RLS-safe onboarding | `feature/sil-v1-intelligence-engine` | `feature/sil-local-auth-acceptance` | `48e620ef59bf33eb59e51c87185486b78b9e4b84` |
| 3 | [#19](https://github.com/Prakash-codeMaker/social-intelligence-lab/pull/19) | Client outcome measurement | `feature/sil-local-auth-acceptance` | `feature/sil-client-outcome-onboarding` | `c1c2be6fdb1a82af4e1dd371c36dfa5823dea5b2` |
| 4 | [#20](https://github.com/Prakash-codeMaker/social-intelligence-lab/pull/20) | Data quality and temporal validation | `feature/sil-client-outcome-onboarding` | `feature/sil-data-quality-guardrails` | `affa03937a6eb9b33363dfdffae59ad1f0f976a1` |
| 5 | [#21](https://github.com/Prakash-codeMaker/social-intelligence-lab/pull/21) | Dataset evidence coverage and provenance | `feature/sil-data-quality-guardrails` | `feature/sil-dataset-evidence-profile` | `f881f11d64d728fb1656eeed0c6dcbc30568e784` |
| 6 | [#22](https://github.com/Prakash-codeMaker/social-intelligence-lab/pull/22) | Staging acceptance cleanup and deletion recovery | `feature/sil-dataset-evidence-profile` | `fix/sil-staging-acceptance-cleanup` | `97882b959bfccc0ea04bb7de1fbf6338f58523fa` |
| 7 | [#23](https://github.com/Prakash-codeMaker/social-intelligence-lab/pull/23) | Evidence diffs in report version history | `fix/sil-staging-acceptance-cleanup` | `feature/sil-evidence-diff-v1` | `f14aa38d36b76251ea1b054de0293fac112ee66b` |
| 8 | [#26](https://github.com/Prakash-codeMaker/social-intelligence-lab/pull/26) | Comparability matrix | `feature/sil-evidence-diff-v1` | `feature/sil-comparability-matrix-v1` | `e9aa03cc94e47a519efa1fef610049416ced1f5a` |
| 9 | [#27](https://github.com/Prakash-codeMaker/social-intelligence-lab/pull/27) | Navigable report Evidence Graph | `feature/sil-comparability-matrix-v1` | `feature/sil-evidence-graph-v1` | `4c7c50b1f27bbded79d7388072239ba04613b2fd` |
| 10 | [#28](https://github.com/Prakash-codeMaker/social-intelligence-lab/pull/28) | Evidence Diff/comparability connected to graph | `feature/sil-evidence-graph-v1` | `feature/sil-evidence-navigation-v1` | `a94d8a0673ceeba62fd1139ef74ab4a14e365b4b` |
| 11 | [#30](https://github.com/Prakash-codeMaker/social-intelligence-lab/pull/30) | Evidence Impact and guided investigation | `feature/sil-evidence-navigation-v1` | `feature/sil-evidence-impact-v1` | `4ed1b7f6224eca73d3546ac2c0d2073381dd701e` |
| 12 | [#33](https://github.com/Prakash-codeMaker/social-intelligence-lab/pull/33) | Private report/version-linked feedback flow | `feature/sil-evidence-impact-v1` | `feature/sil-anonymous-feedback` | `87b75724f3dac97e60f27374017d008166b028cc` |

**Ancestry check:** the base SHA recorded on each PR from #18 onward matches the preceding PR's head SHA. This confirms the intended stacked dependency chain at the recorded PR snapshots. It does not prove that every branch still has no later commits; refresh branch refs before integration.

**Base divergence:** PR #1 was opened against `main` at `0141cbdea76182ee78645c369d835716f82dd519`. Current `main` is `1a42e458a5cea9995d3ae0414c69469e5484bdff`, exactly four commits ahead of that historical base. The current feature impact branch comparison reports 1,174 ahead / 4 behind, with the same merge base.

### Safe integration method

1. Freeze merges across the stack while preparing the candidate.
2. Refresh exact branch heads and PR base/head SHAs; re-run comparisons against the current `main`.
3. Inspect the four commits now on `main` since the stack's original base and identify any overlap/conflict with the stack.
4. Build a file-level ownership map across the 12 PRs. Separate required product code from generated files, docs, experimental collectors, recovery code and staging-only utilities.
5. Create a clean candidate branch from the latest `main` and replay only reviewed, required changes in dependency order. Prefer coherent feature slices with isolated tests rather than merging all 1,174 reported commits as one unit.
6. Run the complete CI suite after each slice and retain exact source SHA, migration set and rollback reference.
7. Only after review and controlled staging acceptance should any candidate PR be marked ready. Do not retarget PR #33 directly to `main`.

No PR was merged or retargeted during this audit.

## 2. Vercel project inventory

The four projects below are linked to the same GitHub repository. Project settings reads available in this audit exposed framework, Node version, domains, protection, analytics and deployment metadata, but did **not** expose each project's configured Root Directory, install command, build command or output directory. Those settings remain explicitly unverified; do not infer them solely from repository paths.

| Role | Vercel project / ID | Domains | Latest observed deployment / source | Protection | Runtime observations |
|---|---|---|---|---|---|
| Production web | `social-intelligence-lab` / `prj_RLmcAcLsatFIzgENfzZlxThAf4ms` | `social-intelligence-lab.vercel.app` | READY, production target; commit `0141cbdea76182ee78645c369d835716f82dd519` on `main` | SSO off | Framework null; Node 26.x; region iad1; Web Analytics enabled 2026-12-27 05:53 UTC |
| Staging API | `social-intelligence-lab-staging-api` / `prj_KsHNDnrOclk8cxFe1C1lFW4z0SdE` | `social-intelligence-lab-staging-api.vercel.app` | READY; latest observed source is `campaign/sil-instagram-dec-2026`, commit `43f66653c51150ccbc4f9e43cea655c91b8797d1` | SSO on for all deployments except custom domains | Framework null; Node 26.x; region iad1 |
| Agency UI preview | `sil-agency-ui-preview` / `prj_iwbjBQVWxy4Y7NvgfHfHzdqDBiWk` | `sil-agency-ui-preview.vercel.app` | READY; `feature/sil-evidence-impact-v1`, commit `19a832327406b21b4ffc06a703e680407539fbe1` | SSO on for all deployments except custom domains | Framework null; Node 22.x; region iad1 |
| Monitoring staging runner | `sil-monitoring-staging-runner` / `prj_9lgcMf4so7Q9p6F6PXWmmNuWHF4s` | `sil-monitoring-staging-runner.vercel.app` | READY; `feature/sil-evidence-impact-v1`, commit `19a832327406b21b4ffc06a703e680407539fbe1` | **SSO off** | Framework null; Node 26.x; region sin1 |

All four project names and IDs were read from the connected Vercel team `Im Prakash's projects`. The team plan returned as **Hobby**.

### Deployment freshness findings

- Production's latest deployment is still at `0141cb...`, while current `main` is `1a42e...` (four commits newer). Production freshness must be resolved before any release claim.
- Staging API's latest deployment is from the campaign branch `campaign/sil-instagram-dec-2026`, not the current feedback feature branch and not the latest evidence-impact feature SHA.
- Agency UI preview and monitoring runner are at `19a832...`, not the feedback branch head `87b757...`.
- Vercel returned `api-deployments-free-per-day` after more than 100 deployment API calls in the 24-hour window. The latest Vercel inspection found no deployment for `feature/sil-anonymous-feedback` in either staging API or Agency UI preview.
- Therefore, the feedback feature must not be described as deployed, live, or externally usable.

### Protection and access findings

- Production project SSO is off. Treat it as a public surface and do not place test-only feedback endpoints or staging credentials there.
- Staging API and Agency UI preview have SSO protection enabled for Vercel deployment URLs; the feedback UI itself correctly labels the preview as not ready for clients.
- The monitoring runner project currently reports SSO protection off. Verify that every route is authenticated and that no sensitive operation is reachable before using it; keep its deployment non-customer-facing.
- The feedback API database and rate-limit environment variable names were previously verified as Preview-only and branch-scoped to `feature/sil-anonymous-feedback`. Secret values are intentionally not recorded here.
- Do not turn off staging protection or copy staging credentials into the production project to work around deployment access.


### Alternate preview lane: Render (verified 2026-12-27)

A separate Render path is available for static UI verification while Vercel's deployment API quota is exhausted. It is a **frontend-only smoke-test route**, not a substitute for the protected Vercel API or customer acceptance.

| Render service | Type / URL | Git source | Root directory | Deploy behavior | Observed state |
|---|---|---|---|---|---|
| `sil-agency-impact-preview` | Static site · `https://sil-agency-impact-preview.onrender.com` | `feature/sil-evidence-impact-v1` | `agency-preview` | Auto-deploy on Git updates; no build step; publish path `.` | Live deploy from commit `ec044ba6c3b483886c0dce616dd1d61f7aafc3b0` at 2026-12-27 04:31 UTC |
| `sil-product-preview-v1` | Static site · `https://sil-product-preview-v1.onrender.com` | `feature/sil-data-engine-v1` | `agency-preview` | Auto-deploy on Git updates; no build step; publish path `.` | Service is not suspended; no new deployment requested |
| `sil-agency-full-preview` | Static site · `https://sil-agency-full-preview.onrender.com` | `pilot/sil-agency-desk-isolated` | `agency-preview` | Auto-deploy disabled; manual deploy only | Not selected as the active preview lane |
| `sil-agency-desk-pilot` | Web service · `https://sil-agency-desk-pilot.onrender.com` | `staging/sil-agency-desk-pilot` | `agency-preview` | Auto-deploy disabled; health route `/healthz` | Last successful deploy observed 2026-12-24; an unauthenticated live health fetch returned HTTP 503 on 2026-12-27 |
| `sil-agency-desk-gated-preview` | Web service | `feature/sil-v1-intelligence-engine` | `agency-preview` | Auto-deploy disabled | Service is suspended |

The active Render static preview was fetched successfully at `/` and `/agency.html`. Its `/feedback.html` path returned HTTP 404. This is expected because the static service tracks the Evidence Impact branch, not the unmerged feedback branch.

The feedback page on `feature/sil-anonymous-feedback` currently posts to `https://social-intelligence-lab-staging-api.vercel.app/api/feedback`. The Vercel deployment inventory still has no deployment for that branch in either the staging API or Agency UI preview project. Therefore, copying or exposing the feedback HTML on the public Render static host would not make the feedback flow operational, and would bypass the private-preview access boundary. **Do not publish the feedback form on the public Render static host.**

**Recommended use while Vercel is quota-blocked:** keep the existing Render static preview for public, fictional-data UI smoke tests only. It can validate page rendering and client-side demo behavior without consuming Vercel deployment API calls. It does not validate protected API routes, Neon writes, signed sessions, customer workspaces or end-to-end report delivery.

The Render pilot web service is not a ready fallback yet: the HTTP 503 observation must be resolved and `/healthz` must return 200 before it is used for any acceptance. Its current configuration uses a Basic-auth gate for static-file requests; do not expose a customer workflow through it until the live service and auth boundary have both been re-tested.

## 3. Repository deployment configuration inventory

The source tree contains multiple Vercel config roots. Their presence alone does not prove which file a connected project consumes; that depends on the Vercel project's configured Root Directory.

### Current `main` at `1a42e...`

| Repository path | Present on current `main`? | Observed content / issue |
|---|---:|---|
| `vercel.json` | No | Root-level config not present on current main. |
| `src/vercel.json` | Yes | Security headers; rewrites `/site.pack`, `/api/data`, `/api/decision-brief`, `/api/feeds-status`, `/api/ingest` to a fixed deployment hostname; daily `/api/ingest` cron at `30 3 * * *`. |
| `research-api/vercel.json` | Yes | Security headers and a second `/api/ingest` cron at `30 3 * * *`; no explicit function mapping in this main-branch copy. |
| `research-api/src/vercel.json` | No | Not present on current main. |
| `monitoring-runner/vercel.json` | No | Not present on current main. |

### Feature branch `feature/sil-anonymous-feedback`

| Repository path | Present on feedback branch? | Observed content / issue |
|---|---:|---|
| `vercel.json` | Yes | Static output directory is `agency-preview`. |
| `src/vercel.json` | Yes | Same security headers and fixed-host rewrites/cron noted above. |
| `research-api/vercel.json` | Yes | Includes a staging-feed schedule/function path rooted at `src/api/staging-feed-refresh`. |
| `research-api/src/vercel.json` | Yes | Includes a similar schedule/function path rooted at `api/staging-feed-refresh`; the two paths differ. |
| `monitoring-runner/vercel.json` | Yes | Scheduled `api/monitoring-runner.js` function, `0 10 * * *`, timezone `Asia/Kolkata`. |

### Package roots observed

- `src/package.json`: Node engine `>=20`; `@neondatabase/serverless` dependency; no test script in the inspected file.
- `research-api/src/package.json` on current main: Node engine `>=20`; `@neondatabase/serverless`; `npm test` runs `node --test tests/*.test.js`.
- `research-api/src/package.json` on feedback branch additionally includes `@vercel/schedules`.
- `monitoring-runner/package.json` exists on the feature branch, with `pg`, `@vercel/schedules` and a Node test script; it is absent on current main.

### Configuration risks to resolve

1. Four possible deployment roots/configurations must not be treated as interchangeable: repository root, `src/`, `research-api/`, and `research-api/src/`.
2. The main-branch UI rewrites point to a deployment-specific hostname rather than a documented stable service alias. Verify ownership, intended API project and rollback before changing it.
3. The main-branch `src/vercel.json` and `research-api/vercel.json` both declare the same ingest cron. Determine which project is intended to own the schedule and ensure it is registered only once.
4. The two research API config copies use different relative function paths (`src/api/...` vs `api/...`). Select one canonical config only after confirming the project's Root Directory and deployed function paths.
5. The feedback branch introduces root and staging-runner configs not present on current main. These must not accidentally become active production configuration during integration.

## 4. Required deployment manifest fields — still to verify in Vercel

For each of the four project IDs above, record the following directly from Vercel Project Settings / Git settings and confirm against the deployed artifact:

- Root Directory (exact path; include whether "include files outside the root directory" is enabled).
- Framework preset and Node.js version.
- Install command, build command, output directory and ignored-build-step command.
- Production branch and preview branch rules.
- Exact Git deployment source SHA, commit ref, alias and deployment target.
- Environment-variable **names only**, with target and branch scope; never record values.
- API function entrypoints and final deployed route inventory.
- Rewrites/redirects and the stable service hostname they target.
- Cron jobs: schedule, timezone, owning project, function path, active/inactive state and last successful execution.
- SSO / password / trusted-IP protection for every environment.
- Database project/branch and role identity (never connection strings or passwords).
- Known-good rollback deployment ID and smoke-test evidence.

**Current limitation:** the available Vercel project-read response did not return the first four build/root settings. They must be checked in the Vercel dashboard or a read endpoint that exposes full project settings; no values have been guessed or changed in this audit.

## 5. Ordered release execution plan

### Gate A — Git integration
- [ ] Refresh main and all 12 branch heads.
- [ ] Explain the 4 commits added to main after the #1 base.
- [ ] Inspect file ownership and dependency order for every PR in the stack.
- [ ] Prepare a clean release candidate from current main; replay selected changes only.
- [ ] Run all CI and security checks; preserve a reproducible rollback point.

### Gate B — Deployment architecture
- [ ] Record actual Root Directory/build settings for the four Vercel projects.
- [ ] Select one authoritative config per project and remove/retire duplicates only in a reviewed PR.
- [ ] Resolve fixed-host rewrites and duplicate cron ownership.
- [ ] Confirm the monitoring runner is protected and non-customer-facing.
- [ ] Wait until the Vercel daily deployment API quota is available; then deploy one exact reviewed SHA, not a sequence of speculative retries.
- [ ] While Vercel is quota-blocked, use the existing Render static preview only for public, fictional-data UI smoke tests; do not place private feedback, customer data or protected workflow acceptance there.
- [ ] Re-test the Render pilot health route and authentication boundary before considering it as a private staging fallback.
- [ ] Verify the source SHA, protected aliases, API origin, functions and cron state.

### Gate C — Data and customer acceptance
- [ ] Build a fresh isolated database from an ordered baseline and migrations.
- [ ] Verify grants, forced RLS, policies, triggers and least privilege.
- [ ] Reconcile remaining legacy synthetic staging fixtures through the guarded deletion workflow.
- [ ] Run real signed-session browser acceptance through import, validation, analyst approval, report/Passport version, delivery and outcome capture.
- [ ] Verify tenant isolation with a second tenant.
- [ ] Submit one synthetic feedback record through the live protected preview and prove it lands only in the isolated feedback database; clean up the synthetic record through the documented process.

### Gate D — First agency pilot and distribution
- [ ] Run one bounded agency pilot on customer-authorized aggregate export data.
- [ ] Measure baseline vs SIL preparation time, review time, corrections, usefulness, decisions and repeat intent.
- [ ] Invite neutral feedback from eligible users after genuine report use; do not selectively solicit positive responses.
- [ ] Publish only after the product destination and campaign measurement are live and verified. Keep paid ads and customer testimonials disabled until the evidence and permissions exist.

## 6. Current release decision

**NO-GO for production release, public customer access to the feedback form, autonomous publishing or paid promotion.**

The implementation and CI evidence are meaningful, but deployment freshness, Git integration, canonical project roots, database bootstrap, live authenticated acceptance and a real agency pilot remain open. This manifest is an audit record and execution guide; it does not itself approve a release.
