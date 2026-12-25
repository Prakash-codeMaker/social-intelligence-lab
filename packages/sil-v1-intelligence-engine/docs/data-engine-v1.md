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
- Automated tests cover freshness and quality states, read-only API route behavior, SQL policy/synthetic exclusions, newer-only upserts, YouTube aggregate output and API-key handling.

## Source eligibility and platform boundaries

A source is not live merely because collector code exists. Before enabling any source, an operator must document the applicable terms, approved access method, use case, scope, retention, quotas and policy review date. The connector enforces the recorded review and exact terms URL. The current staging sources remain disabled until that review is completed.

### Mastodon (first live-source candidate)

The API documentation describes `GET /api/v1/trends/tags` as a public endpoint that returns tags used more frequently during the past week, together with instance-reported daily `uses` and `accounts` history. The instance's own Terms of Service page is also recorded alongside the API documentation. This pilot is intentionally restricted to `mastodon.social`, with at most 20 tag results and one request per scheduled run (four maximum runs/day).

The collector persists only the daily aggregate values the instance itself returns. It does not request trending statuses or links, does not download post content, and does not persist tag object IDs, account identifiers, usernames or profile data. A tag's instance URL is not stored. Results must always be attributed to mastodon.social and described as server-selected tag trends—not as global Mastodon/Fediverse trends, public opinion, population prevalence or a complete census.

The source's recorded scope includes the current instance Terms of Service effective date observed during review (2026-08-31), the official API method documentation, a 14-day retention window and a four-runs-per-day cap. The public endpoint is not an express commercial licence. This is a narrow, documented operational review for public aggregate trend metadata, not a blanket legal opinion or permission to collect user content. Reassess if the endpoint, instance terms, data fields or product use changes.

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

This branch contains code only. It does not activate a live feed or change a database source row, API credential, deployment protection rule or Production service.

The API project now declares a six-hour `Asia/Kolkata` Vercel Schedule targeting a private function protected by Vercel's `schedule/v1beta` trigger and `handleSchedule`. The private function has no public URL; the ingestion handler accepts its scheduled call only when the private wrapper explicitly marks it trusted, `VERCEL_ENV` is Preview, and `SIL_ENABLE_STAGING_SCHEDULE=true`. It also requires an exact `STAGING_DATABASE_HOST` match against the writer URL. The private schedule does not require a public `CRON_SECRET` route and returns without collecting in Production. This schedule is code-configured, not yet activated for real collection: until branch-scoped secrets and approved sources exist, it cannot collect live data.

Before a scheduled live pilot can run:
1. Configure the API project's Preview environment on this exact branch with branch-scoped read-only `DATABASE_URL`, restricted writer `FEED_DATABASE_URL`, `SIL_ENABLE_STAGING_SCHEDULE=true` and an exact `STAGING_DATABASE_HOST`. The private schedule target is verified by `handleSchedule`; keep the existing `INGEST_CRON_SECRET` only for the separate manual public ingestion route. Do not widen these secrets to all Preview branches or the public static site.
2. Verify the Mastodon source row has the exact policy scope/date/terms references, 14-day retention, `daily_runs: 4`, and `enabled=true`; do not enable any other source.
3. Confirm the six-hour Preview schedule is visible and enabled; verify run records, bounded failures, daily request budgets, upsert, retention and error alerts. Vercel function and path schedule targets do not automatically retry a failed invocation. The `executionId` guard prevents duplicate delivery, but not lost work after a timeout; add a durable queue/workflow before promising retries or stronger delivery guarantees.
4. Verify `/api/feeds-status` and `/api/decision-brief` against the same staging branch and run browser acceptance checks while SSO remains enabled.

The Mastodon source row is still disabled until the protected Preview branch has branch-scoped database credentials and the source review fields are updated in the staging database. The private schedule is configured in code but does not collect live data until those activation gates pass. No real-time or continuous-ingestion claim should be made before a successful production-like staging run is observed.
