# SIL Data Engine V1 — implementation and activation gates

## Purpose

The product's value comes from fresh, authorized, representative-enough data and evidence that improves decisions. The interface must report what is connected and what is not; it must never manufacture values to make a dashboard look complete.

## Implemented in this tranche

- Repeated aggregate collections now upsert an existing source/segment/metric/day row only when the incoming `observed_at` timestamp is newer. Delayed runs cannot overwrite newer measurements. The latest source endpoint, quality flags, sample size and retention expiry move with the accepted observation.
- Scheduled executions derive a deterministic UUIDv8 for each source from Vercel's `executionId`. The database inserts each run with `ON CONFLICT (run_id) DO NOTHING`; duplicate deliveries skip that source before external collection, preventing repeated API quota use for the same schedule occurrence.
- `GET /api/feeds-status` returns source authorization state, collection health, latest observation freshness, 24-hour/14-day aggregate counts and recent run status. It excludes synthetic fixtures from live source counts.
- `GET /api/decision-brief` builds the evidence brief from rows that are unexpired, from enabled and policy-acknowledged sources, and are explicitly marked as reviewed. Synthetic observations are excluded in SQL before any signal calculation.
- `research-api/src/lib/data-quality.js` makes freshness bands, sample-size gaps, policy state and blocking flags explicit. The output states that confidence is not calibrated probability.
- A bounded Mastodon public-trends collector is available for the single `mastodon.social` instance. It requests at most 20 trending tags in one public API call and stores only the instance-reported daily hashtag-use and distinct-account counts. It does not request or store statuses, post text, profile data, usernames, account IDs or tag record IDs. Each result is explicitly scoped to one instance's algorithm-selected trends, not the Fediverse or the wider population.
- Automated tests cover freshness and quality states, read-only API route behavior, SQL policy/synthetic exclusions, newer-only upserts, Mastodon trend aggregation, and collector privacy boundaries.

## Source eligibility and platform boundaries

A source is not live merely because collector code exists. Before enabling any source, an operator must document the applicable terms, approved access method, use case, scope, retention, quotas and policy review date. The connector enforces the recorded review and exact terms URL. The current staging sources remain disabled until that review is completed.

### Mastodon (technical pilot candidate; commercial use remains gated)

The official API documentation describes `GET /api/v1/trends/tags` as public (no OAuth required), returning tags used more frequently during the past week with instance-reported daily `uses` and `accounts` history. Results are ranked by an internal score that is recalculated periodically, so this is an algorithm-selected view rather than a stable or representative measure. The endpoint allows at most 20 tags. The pilot code is restricted to `mastodon.social`, at most 20 tag results and one request per scheduled run (four maximum runs/day). See https://docs.joinmastodon.org/methods/trends/.

The collector persists only the daily aggregate values the instance itself returns. It does not request trending statuses or links, does not download post content, and does not persist tag object IDs, account identifiers, usernames or profile data. A tag's instance URL is not stored. Results must always be attributed to mastodon.social and described as server-selected tag trends—not as global Mastodon/Fediverse trends, public opinion, population prevalence or a complete census.

The `mastodon.social` instance Terms of Service endpoint reports an effective date of 2026-08-31, but its text describes terms for registered users and says they do not apply to non-registered users. It is not a commercial API data licence and does not settle SIL's rights to reuse the returned aggregates in a paid intelligence product. A public/no-OAuth endpoint is an access characteristic, not a grant of commercial reuse rights. Therefore this is engineering readiness only: keep the source disabled until the product's intended commercial use, applicable privacy/data-protection obligations and any instance-specific restrictions are reviewed; obtain written confirmation from the service operator where needed. Do not record an operator acknowledgement or mark the source policy-approved merely because the endpoint is publicly reachable. The 14-day retention and four-runs-per-day limits are SIL-side safeguards, not contractual terms from Mastodon.

### X

No X connector is enabled or included in this tranche. X's current Developer Policy states that the API may not be used to measure or analyse X performance for benchmarking, competitive or commercial purposes and specifically names aggregate Post metrics. Because SIL's proposed commercial intelligence workflow could overlap with those restrictions, implementation must wait for a written X permission or a reviewed use case that clearly falls within the current terms. Do not create daily post-count, engagement-total or competitor benchmarking measures from X without that clearance.

### Meta

No Meta collector is included yet. The correct route is an OAuth connection for customer-authorized professional accounts, requested scopes only for the approved feature, and the required Meta app review / access approvals. Do not use shared passwords, session cookies, browser scraping or a single operator's personal credentials as a substitute.

### Other sources

- Reddit commercial data use requires an explicit review of Reddit's current terms and any required written permission.
- TikTok Research Tools must not be treated as commercial API access.
- Bluesky remains a separately held public-search sample collector until its exact use case and data-handling scope are reviewed. The Mastodon pilot is limited to instance-level public tag trends.

## Freshness and quality contract

- `fresh`: observation is no more than 6 hours old.
- `recent`: observation is more than 6 hours and no more than 24 hours old.
- `stale`: observation is more than 24 hours and no more than 48 hours old.
- `outdated`: observation is more than 48 hours old.
- `unknown`: the timestamp is absent or invalid.

Observation states:
- `blocked`: source is not enabled and policy-reviewed, or the record carries a blocking flag such as synthetic, policy hold, unverified source, invalid metric or incomplete record.
- `limited`: freshness, sample-size or quality conditions do not meet the normal review floor.
- `usable`: the configured policy is approved, the observation is current, its sample is at least 30 and no blocking/quality flags are present.

These are operational review labels, not statistically calibrated confidence scores. All platform search samples stay labelled as samples and must not be presented as platform-wide totals or representative population measures.

## Deployment and activation gates

This branch contains the collector and scheduling code. The isolated Neon branch `sil-data-engine-v1` has branch-scoped Preview credentials configured in Vercel: a SELECT-only reader (`sil_data_reader_v1`) and the existing restricted feed worker (`sil_preview_feed_worker`). The worker has SELECT/INSERT/UPDATE on `feed_observations` (which stores aggregate-only records; no DELETE), SELECT/INSERT/UPDATE on `feed_runs`, and SELECT on `feed_sources`. It has no access to `research_snapshots`. A repeatable grant script is included at `research-api/src/sql/preview-feed-worker-grants-v1.sql`. The Mastodon source row remains disabled and unacknowledged; no real collection has occurred. No Production setting or deployment-protection rule was changed.

The API project now declares a six-hour `Asia/Kolkata` Vercel Schedule targeting a private function protected by Vercel's `schedule/v1beta` trigger and `handleSchedule`. The private function has no public URL; the ingestion handler accepts its scheduled call only when the private wrapper explicitly marks it trusted, `VERCEL_ENV` is Preview, and `SIL_ENABLE_STAGING_SCHEDULE=true`. It also requires an exact `STAGING_DATABASE_HOST` match against the writer URL. The private schedule does not require a public `CRON_SECRET` route and returns without collecting in Production. This schedule is code-configured, not yet activated for real collection: until branch-scoped secrets and approved sources exist, it cannot collect live data.

Before a scheduled live pilot can run:
1. The branch-scoped Preview variables `DATABASE_URL`, `FEED_DATABASE_URL`, `STAGING_DATABASE_HOST` and `SIL_ENABLE_STAGING_SCHEDULE=true` are provisioned only for `feature/sil-data-engine-v1`. Verify the new deployment actually receives them; do not widen them to all Preview branches or the public static site. The reader and writer use separate roles. The read-only role is limited to four tables; the worker can read/write aggregate observations and feed-run records, read source configuration, and cannot delete records or access research snapshots.
2. Complete a product-specific commercial-use/privacy review for the Mastodon source. Only then may an operator record the exact policy scope/date/terms references, 14-day retention, `daily_runs: 4`, and explicit enablement. Do not enable any other source.
3. Deploy the branch to protected Preview and verify the six-hour schedule is visible and enabled. Vercel currently reports a deployment/build rate limit for this project (`retry in 24 hours`), so this verification has not been completed. SSO remains enabled. After deployment, verify run records, bounded failures, daily request budgets, upsert, retention and error alerts. Vercel schedule executions do not automatically retry a failed invocation. The `executionId` guard prevents duplicate delivery, but not lost work after a timeout; add a durable queue/workflow before promising retries or stronger delivery guarantees.
4. Verify `/api/feeds-status` and `/api/decision-brief` against this branch and run browser acceptance checks while SSO remains enabled.

The Mastodon source row is still disabled and unacknowledged. The exact branch-scoped database variables have been provisioned, but Vercel has not deployed this branch because the team's Hobby deployment quota is exhausted (100 deployments per day, with a 24-hour retry-after response). The private schedule is therefore code-configured, not deployed or active, and no live data has been collected. Vercel's deployment checks for this project currently report a 24-hour build-rate limit; retry only after Vercel allows a new build. No real-time or continuous-ingestion claim should be made before a successful protected Preview run is observed.
