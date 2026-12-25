# SIL Data Engine V1 — implementation and activation gates

## Purpose

The product's value comes from fresh, authorized, representative-enough data and evidence that improves decisions. The interface must report what is connected and what is not; it must never manufacture values to make a dashboard look complete.

## Implemented in this tranche

- Repeated aggregate collections now upsert an existing source/segment/metric/day row only when the incoming `observed_at` timestamp is newer. Delayed runs cannot overwrite newer measurements. The latest source endpoint, quality flags, sample size and retention expiry move with the accepted observation.
- Scheduled executions derive a deterministic UUIDv8 for each source from Vercel's `executionId`. The database inserts each run with `ON CONFLICT (run_id) DO NOTHING`; duplicate deliveries skip that source before external collection, preventing repeated API quota use for the same schedule occurrence.
- `GET /api/feeds-status` returns source authorization state, collection health, latest observation freshness, 24-hour/14-day aggregate counts and recent run status. It excludes synthetic fixtures from live source counts.
- `GET /api/decision-brief` builds the evidence brief from rows that are unexpired, from enabled and policy-acknowledged sources, and are explicitly marked as reviewed. Synthetic observations are excluded in SQL before any signal calculation.
- `research-api/src/lib/data-quality.js` makes freshness bands, sample-size gaps, policy state and blocking flags explicit. The output states that confidence is not calibrated probability.
- A bounded public YouTube Data API collector is available as `youtube_search`. It accepts up to five operator-configured search terms, retrieves one page per term for the previous UTC day, optionally retrieves public statistics for those video IDs, and writes aggregate counts only. IDs, titles, descriptions and transcripts are not persisted. Search pagination is explicitly marked as truncated rather than implied to be complete.
- Automated tests cover freshness and quality states, read-only API route behavior, SQL policy/synthetic exclusions, newer-only upserts, YouTube aggregate output and API-key handling.

## Source eligibility and platform boundaries

A source is not live merely because collector code exists. Before enabling any source, an operator must document the applicable terms, approved access method, use case, scope, retention, quotas and policy review date. The connector enforces the recorded review and exact terms URL. The current staging sources remain disabled until that review is completed.

### YouTube

The connector uses public YouTube Data API search and video-statistics methods. It requires a server-side `YOUTUBE_API_KEY`, restricted to the YouTube Data API and the intended server environment. The key is sent as an API request header, never placed in a URL or returned to the browser. The collector limits query count, pages and records, and does not collect raw video metadata into SIL's aggregate table.

Before activation:
1. Create and restrict a dedicated API key in Google Cloud.
2. Review the current YouTube API Services Terms and Developer Policies for SIL's exact commercial use, user notices, storage, refresh and deletion obligations.
3. Add the key only to the protected Research API environment.
4. Add a source row with its exact reviewed scope, terms URL, review date, query list and daily run limit.
5. Test one authorized query and confirm freshness, quotas, retention and source attribution.

### X

No X connector is enabled or included in this tranche. X's current Developer Policy states that the API may not be used to measure or analyse X performance for benchmarking, competitive or commercial purposes and specifically names aggregate Post metrics. Because SIL's proposed commercial intelligence workflow could overlap with those restrictions, implementation must wait for a written X permission or a reviewed use case that clearly falls within the current terms. Do not create daily post-count, engagement-total or competitor benchmarking measures from X without that clearance.

### Meta

No Meta collector is included yet. The correct route is an OAuth connection for customer-authorized professional accounts, requested scopes only for the approved feature, and the required Meta app review / access approvals. Do not use shared passwords, session cookies, browser scraping or a single operator's personal credentials as a substitute.

### Other sources

- Reddit commercial data use requires an explicit review of Reddit's current terms and any required written permission.
- TikTok Research Tools must not be treated as commercial API access.
- Mastodon and Bluesky remain scoped public-sample collectors; their counts do not represent the whole platform or population.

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
2. Configure `YOUTUBE_API_KEY` in the protected API service only, after reviewing terms and cost/quota limits.
3. Obtain the exact source-policy acknowledgement, set a daily request budget, configure the query list and enable only that reviewed source.
4. Confirm the six-hour Preview schedule is visible and enabled; verify run records, bounded failures, daily request budgets, upsert, retention and error alerts. Vercel function and path schedule targets do not automatically retry a failed invocation. The `executionId` guard prevents duplicate delivery, but not lost work after a timeout; add a durable queue/workflow before promising retries or stronger delivery guarantees.
5. Verify the endpoints against the same staging branch and run browser acceptance checks while SSO remains enabled.

The current pilot branch does not yet have branch-scoped Research API credentials, and the existing live Bluesky/Mastodon source rows are disabled and unacknowledged. The YouTube connector therefore cannot collect live data yet. No real-time or continuous-ingestion claim should be made until the activation gates pass.
