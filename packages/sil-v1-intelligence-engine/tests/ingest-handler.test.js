import test from "node:test";
import assert from "node:assert/strict";
import { createIngestHandler } from "../../../research-api/src/api/ingest.js";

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
    if (query.includes("INSERT INTO public.feed_runs")) return [];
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
