import test from "node:test";
import assert from "node:assert/strict";
import { createIngestHandler } from "../../../research-api/src/api/ingest.js";
import { createScheduledRunId } from "../../../research-api/src/lib/ingest-runner.js";

const SECRET = "staging-test-secret";
const DATABASE_URL = "postgresql://staging.test.invalid/social_intelligence";

function validMockFixture() {
  return {
    source_id: "sil_staging_mock_fixture",
    platform: "Bluesky",
    connector: "bluesky_search",
    base_url: "https://public.api.bsky.app",
    terms_url: "https://support.bsky.social/about/support/tos",
    enabled: false,
    policy_acknowledged: true,
    policy_reviewed_on: "2026-12-22T00:00:00.000Z",
    policy_status: "reviewed_public_api_aggregate_only",
    retention_days: 1,
    config_json: {
      queries: [],
      policy_review: {
        scope: "Synthetic fixture only; no platform API access or external network requests.",
        reviewed_on: "2026-12-22",
        terms_url: "https://support.bsky.social/about/support/tos",
      },
    },
  };
}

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

function makeSqlClient() {
  const calls = [];
  const sql = async (strings, ...values) => {
    const query = strings.join(" ").replace(/\s+/g, " ").trim();
    calls.push({ query, values });
    if (query.includes("FROM public.feed_sources")) return [validMockFixture()];
    if (query.includes("COUNT(*)::int AS run_count")) return [{ run_count: 0 }];
    if (query.includes("INSERT INTO public.feed_runs")) return [{ run_id: "run-1" }];
    if (query.includes("UPDATE public.feed_runs")) return [];
    if (query.includes("INSERT INTO public.feed_observations")) {
      return [{ observation_id: "synthetic-staging-observation" }];
    }
    throw new Error("Unexpected SQL in route test");
  };
  return { sql, calls };
}

test("preview ingestion refuses non-mock requests before connecting to the database", async () => {
  let connected = false;
  const handler = createIngestHandler({
    neonClient: () => { connected = true; throw new Error("must not connect"); },
    env: {
      VERCEL_ENV: "preview",
      INGEST_MOCK_MODE: "true",
      INGEST_CRON_SECRET: SECRET,
      FEED_DATABASE_URL: DATABASE_URL,
    },
  });
  const res = makeResponse();

  await handler({ method: "POST", headers: { authorization: `Bearer ${SECRET}` }, body: {} }, res);

  assert.equal(res.statusCode, 403);
  assert.equal(connected, false);
});

test("preview mock mode authenticates and stores synthetic aggregates without calling the real collector", async () => {
  const { sql, calls } = makeSqlClient();
  let realCollectorCalls = 0;
  let databaseUrlUsed;
  const handler = createIngestHandler({
    neonClient: (url) => { databaseUrlUsed = url; return sql; },
    env: {
      VERCEL_ENV: "preview",
      INGEST_MOCK_MODE: "true",
      INGEST_CRON_SECRET: SECRET,
      FEED_DATABASE_URL: DATABASE_URL,
    },
    collectReal: async () => {
      realCollectorCalls++;
      throw new Error("real collector must never run in preview");
    },
    now: () => new Date("2026-12-22T13:40:00.000Z"),
  });
  const res = makeResponse();

  await handler({
    method: "POST",
    headers: { authorization: `Bearer ${SECRET}` },
    body: { mode: "mock" },
  }, res);

  assert.equal(res.statusCode, 200);
  assert.equal(res.body.mode, "mock");
  assert.equal(res.body.status, "ok");
  assert.equal(res.body.source_count, 1);
  assert.equal(res.body.run_count, 1);
  assert.equal(res.body.succeeded, 1);
  assert.equal(res.body.failed, 0);
  assert.equal(res.body.runs[0].observations_written, 1);
  assert.equal(realCollectorCalls, 0);
  assert.equal(databaseUrlUsed, DATABASE_URL);
  assert.ok(calls.some(({ query }) => query.includes("policy_reviewed_on::text AS policy_reviewed_on")));
  assert.ok(calls.some(({ query }) => query.includes("INSERT INTO public.feed_runs")));
  assert.ok(calls.some(({ query }) => query.includes("INSERT INTO public.feed_observations")));
});

test("Vercel-SSO-authenticated Preview GET can run the same mock without bearer headers", async () => {
  const { sql, calls } = makeSqlClient();
  let realCollectorCalls = 0;
  const handler = createIngestHandler({
    neonClient: () => sql,
    env: {
      VERCEL_ENV: "preview",
      INGEST_MOCK_MODE: "true",
      INGEST_CRON_SECRET: SECRET,
      FEED_DATABASE_URL: DATABASE_URL,
    },
    collectReal: async () => {
      realCollectorCalls++;
      throw new Error("real collector must never run in Preview");
    },
    now: () => new Date("2026-12-22T13:40:00.000Z"),
  });
  const res = makeResponse();

  await handler({ method: "GET", headers: {}, query: { mode: "mock" } }, res);

  assert.equal(res.statusCode, 200);
  assert.equal(res.body.mode, "mock");
  assert.equal(res.body.succeeded, 1);
  assert.equal(res.body.runs[0].observations_written, 1);
  assert.equal(realCollectorCalls, 0);
  assert.ok(calls.some(({ query }) => query.includes("INSERT INTO public.feed_observations")));
});

test("unauthenticated preview POST mock requests are rejected before database access", async () => {
  let connected = false;
  const handler = createIngestHandler({
    neonClient: () => { connected = true; throw new Error("must not connect"); },
    env: {
      VERCEL_ENV: "preview",
      INGEST_MOCK_MODE: "true",
      INGEST_CRON_SECRET: SECRET,
      FEED_DATABASE_URL: DATABASE_URL,
    },
  });
  const res = makeResponse();

  await handler({ method: "POST", headers: {}, body: { mode: "mock" } }, res);

  assert.equal(res.statusCode, 401);
  assert.equal(connected, false);
});

test("mock mode is unavailable outside Vercel Preview", async () => {
  let connected = false;
  const handler = createIngestHandler({
    neonClient: () => { connected = true; throw new Error("must not connect"); },
    env: {
      VERCEL_ENV: "production",
      INGEST_MOCK_MODE: "true",
      INGEST_CRON_SECRET: SECRET,
      FEED_DATABASE_URL: DATABASE_URL,
    },
  });
  const res = makeResponse();

  await handler({ method: "POST", headers: { authorization: `Bearer ${SECRET}` }, body: { mode: "mock" } }, res);

  assert.equal(res.statusCode, 403);
  assert.equal(connected, false);
});


test("scheduled ingestion is a harmless no-op outside Preview even if staging flags are present", async () => {
  let connected = false;
  const handler = createIngestHandler({
    neonClient: () => { connected = true; throw new Error("must not connect"); },
    env: {
      VERCEL_ENV: "production",
      SIL_ENABLE_STAGING_SCHEDULE: "true",
      CRON_SECRET: SECRET,
      FEED_DATABASE_URL: DATABASE_URL,
      STAGING_DATABASE_HOST: "staging.test.invalid",
    },
  });
  const res = makeResponse();

  await handler({ method: "GET", headers: { authorization: `Bearer ${SECRET}` }, query: { mode: "scheduled" } }, res);

  assert.equal(res.statusCode, 204);
  assert.equal(connected, false);
});

test("scheduled Preview ingestion stays disabled until its explicit branch flag is set", async () => {
  let connected = false;
  const handler = createIngestHandler({
    neonClient: () => { connected = true; throw new Error("must not connect"); },
    env: {
      VERCEL_ENV: "preview",
      CRON_SECRET: SECRET,
      FEED_DATABASE_URL: DATABASE_URL,
      STAGING_DATABASE_HOST: "staging.test.invalid",
    },
  });
  const res = makeResponse();

  await handler({ method: "GET", headers: { authorization: `Bearer ${SECRET}` }, query: { mode: "scheduled" } }, res);

  assert.equal(res.statusCode, 204);
  assert.equal(connected, false);
});

test("public ingestion route cannot impersonate the private Preview schedule", async () => {
  let connected = false;
  const handler = createIngestHandler({
    neonClient: () => { connected = true; throw new Error("must not connect"); },
    env: {
      VERCEL_ENV: "preview",
      SIL_ENABLE_STAGING_SCHEDULE: "true",
      CRON_SECRET: SECRET,
      FEED_DATABASE_URL: DATABASE_URL,
      STAGING_DATABASE_HOST: "staging.test.invalid",
    },
  });
  const res = makeResponse();

  await handler({ method: "GET", headers: { authorization: `Bearer ${SECRET}` }, query: { mode: "scheduled" } }, res);

  assert.equal(res.statusCode, 204);
  assert.equal(connected, false);
});

test("scheduled Preview ingestion fails closed when the writer database host is not pinned exactly", async () => {
  let connected = false;
  const handler = createIngestHandler({
    trustedSchedule: true,
    neonClient: () => { connected = true; throw new Error("must not connect"); },
    env: {
      VERCEL_ENV: "preview",
      SIL_ENABLE_STAGING_SCHEDULE: "true",
      CRON_SECRET: SECRET,
      FEED_DATABASE_URL: DATABASE_URL,
      STAGING_DATABASE_HOST: "different.test.invalid",
    },
  });
  const res = makeResponse();

  await handler({ method: "GET", headers: { authorization: `Bearer ${SECRET}` }, query: { mode: "scheduled" } }, res);

  assert.equal(res.statusCode, 503);
  assert.match(res.body.error, /exact staging database host pin/);
  assert.equal(connected, false);
});

test("authorized staging Preview schedule can run only after the exact database host pin passes", async () => {
  const calls = [];
  let databaseUrlUsed;
  let collected = 0;
  const insertedRunIds = [];
  const source = {
    source_id: "mastodon_mastodon_social_trends",
    platform: "Mastodon",
    connector: "mastodon_trends",
    base_url: "https://mastodon.social",
    terms_url: "https://docs.joinmastodon.org/methods/trends/",
    enabled: true,
    policy_acknowledged: true,
    policy_reviewed_on: "2026-12-25",
    policy_status: "reviewed_public_api_aggregate_only",
    retention_days: 14,
    config_json: {
      limit: 20,
      policy_review: {
        scope: "Single-instance public trending tags only; store the server-reported daily uses and accounts aggregates, no post content or user identifiers.",
        reviewed_on: "2026-12-25",
        terms_url: "https://docs.joinmastodon.org/methods/trends/",
        instance_terms_url: "https://mastodon.social/api/v1/instance/terms_of_service",
        instance_terms_effective_date: "2026-08-31",
        limits: { daily_runs: 4 },
      },
    },
  };
  const sql = async (strings, ...values) => {
    const query = strings.join(" ").replace(/\s+/g, " ");
    calls.push(query);
    if (query.includes("FROM public.feed_sources")) return [source];
    if (query.includes("COUNT(*)::int AS run_count")) return [{ run_count: 0 }];
    if (query.includes("INSERT INTO public.feed_runs")) {
      insertedRunIds.push(values[0]);
      return [{ run_id: values[0] }];
    }
    if (query.includes("UPDATE public.feed_runs")) return [];
    if (query.includes("INSERT INTO public.feed_observations")) {
      return [{ observation_id: "scheduled-aggregate-observation" }];
    }
    throw new Error("Unexpected SQL in scheduled ingestion test");
  };
  const handler = createIngestHandler({
    trustedSchedule: true,
    scheduleExecutionId: "vercel-test-execution",
    neonClient: (url) => { databaseUrlUsed = url; return sql; },
    env: {
      VERCEL_ENV: "preview",
      SIL_ENABLE_STAGING_SCHEDULE: "true",
      CRON_SECRET: SECRET,
      FEED_DATABASE_URL: DATABASE_URL,
      STAGING_DATABASE_HOST: "staging.test.invalid",
    },
    collectReal: async () => {
      collected++;
      return {
        request_count: 1,
        records_scanned: 1,
        observations: [{
          segment_key: "tag:artificial-intelligence",
          segment_label: "#ArtificialIntelligence",
          metric_key: "mastodon_tag_uses",
          metric_value: 1,
          unit: "uses",
          period_start: "2026-12-24",
          period_end: "2026-12-24",
          observed_at: "2026-12-25T12:00:00.000Z",
          sample_size: 1,
          data_scope: "single_instance_trending_tag_history",
          quality_flags: { instance_algorithm_selected_trends: true, history_is_instance_reported: true },
          source_endpoint: "https://mastodon.social/api/v1/trends/tags?limit=20",
        }],
      };
    },
    now: () => new Date("2026-12-25T12:00:00.000Z"),
  });
  const res = makeResponse();

  await handler({ method: "GET", headers: { authorization: `Bearer ${SECRET}` }, query: { mode: "scheduled" } }, res);

  assert.equal(res.statusCode, 200);
  assert.equal(res.body.mode, "live");
  assert.equal(res.body.succeeded, 1);
  assert.equal(collected, 1);
  assert.equal(databaseUrlUsed, DATABASE_URL);
  assert.deepEqual(insertedRunIds, [createScheduledRunId("vercel-test-execution", source.source_id)]);
  assert.ok(calls.some((query) => query.includes("WHERE enabled = TRUE")));
});
