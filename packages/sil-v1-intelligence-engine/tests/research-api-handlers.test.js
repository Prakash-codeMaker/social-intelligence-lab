import test from "node:test";
import assert from "node:assert/strict";
import { createFeedsStatusHandler } from "../../../research-api/src/api/feeds-status.js";
import { createDecisionBriefHandler } from "../../../research-api/src/api/decision-brief.js";

function makeResponse() {
  return {
    headers: {},
    statusCode: 200,
    body: undefined,
    setHeader(key, value) { this.headers[key] = value; },
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
  };
}

const source = {
  source_id: "bluesky_public_search",
  platform: "Bluesky",
  connector: "bluesky_search",
  enabled: true,
  policy_acknowledged: true,
  policy_reviewed_on: "2026-12-20",
  policy_status: "reviewed_public_api_aggregate_only",
  retention_days: 14,
};
const observation = {
  observation_id: "obs-1",
  source_id: source.source_id,
  platform: "Bluesky",
  source_name: source.source_id,
  segment_key: "query:abc",
  segment_label: "budget laptop",
  metric_key: "bluesky_search_indexed_hit_sample_count",
  metric_value: 50,
  unit: "search hits",
  period_start: "2026-12-24",
  period_end: "2026-12-24",
  observed_at: "2026-12-25T11:00:00.000Z",
  sample_size: 50,
  data_scope: "public_search_sample_not_platform_total",
  quality_flags_json: {},
  source_endpoint: "https://public.api.bsky.app/xrpc/app.bsky.feed.searchPosts",
  terms_url: "https://support.bsky.social/about/support/tos",
};

function fakeSqlClient() {
  const queries = [];
  const sql = async (strings) => {
    const query = strings.join(" ").replace(/\s+/g, " ");
    queries.push(query);
    if (query.includes("FROM public.feed_sources")) return [source];
    if (query.includes("FROM public.feed_runs")) return [{
      source_id: source.source_id,
      started_at: "2026-12-25T11:00:00.000Z",
      completed_at: "2026-12-25T11:00:02.000Z",
      status: "succeeded",
      request_count: 1,
      records_scanned: 50,
      observations_written: 2,
      error_code: null,
    }];
    if (query.includes("FROM public.feed_observations")) {
      return query.includes("GROUP BY source_id")
        ? [{
          source_id: source.source_id,
          observation_count_14d: 14,
          latest_observation_at: "2026-12-25T11:00:00.000Z",
          observation_count_24h: 2,
        }]
        : [observation];
    }
    throw new Error("Unexpected SQL in handler test");
  };
  return { sql, queries };
}

test("feed status route is read-only, reports freshness and excludes synthetic rows", async () => {
  const { sql, queries } = fakeSqlClient();
  const handler = createFeedsStatusHandler({
    neonClient: () => sql,
    env: { DATABASE_URL: "postgresql://staging.invalid/db" },
    now: () => new Date("2026-12-25T12:00:00.000Z"),
  });
  const res = makeResponse();
  await handler({ method: "GET" }, res);

  assert.equal(res.statusCode, 200);
  assert.equal(res.body.summary.enabled_sources, 1);
  assert.equal(res.body.summary.healthy_enabled_sources, 1);
  assert.equal(res.body.sources[0].freshness.status, "fresh");
  assert.equal(res.headers["Cache-Control"], "private, no-store");
  assert.ok(queries.every((query) => !/^\s*(INSERT|UPDATE|DELETE)/i.test(query)));
  assert.ok(queries.some((query) => query.includes("synthetic_demo_only")));
});

test("decision brief returns only database-derived observations and guards policy/synthetic scope in SQL", async () => {
  const { sql, queries } = fakeSqlClient();
  const handler = createDecisionBriefHandler({
    neonClient: () => sql,
    env: { DATABASE_URL: "postgresql://staging.invalid/db" },
    now: () => new Date("2026-12-25T12:00:00.000Z"),
  });
  const res = makeResponse();
  await handler({ method: "GET" }, res);

  assert.equal(res.statusCode, 200);
  assert.equal(res.body.observation_count, 1);
  assert.equal(res.body.active_source_count, 1);
  assert.equal(res.body.latest_observation_at, observation.observed_at);
  const observationQuery = queries.find((query) => query.includes("FROM public.feed_observations"));
  assert.ok(observationQuery.includes("s.policy_acknowledged = TRUE"));
  assert.ok(observationQuery.includes("s.enabled = TRUE"));
  assert.ok(observationQuery.includes("synthetic_demo_only"));
  assert.ok(observationQuery.includes("retention_expires_at > NOW()"));
});

test("feed status route rejects writes and clearly reports missing database configuration", async () => {
  const handler = createFeedsStatusHandler({ env: {} });
  const wrongMethod = makeResponse();
  await handler({ method: "POST" }, wrongMethod);
  assert.equal(wrongMethod.statusCode, 405);

  const missingDb = makeResponse();
  await handler({ method: "GET" }, missingDb);
  assert.equal(missingDb.statusCode, 503);
});
