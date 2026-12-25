import test from "node:test";
import assert from "node:assert/strict";
import { FeedError } from "../../../research-api/src/lib/feed-engine.js";
import { createScheduledRunId, createNeonIngestStore, processSourceRun, runEnabledSources } from "../../../research-api/src/lib/ingest-runner.js";

function validBlueskySource(overrides = {}) {
  return {
    source_id: "bluesky_public_search",
    platform: "Bluesky",
    connector: "bluesky_search",
    base_url: "https://public.api.bsky.app",
    terms_url: "https://support.bsky.social/about/support/tos",
    enabled: true,
    policy_acknowledged: true,
    policy_status: "reviewed_public_api_aggregate_only",
    policy_reviewed_on: "2026-12-20T00:00:00.000Z",
    retention_days: 30,
    config_json: {
      queries: [{ enabled: true, q: "budget laptop", label: "budget laptop" }],
      policy_review: {
        scope: "Cached public AppView search endpoint only; counts only.",
        reviewed_on: "2026-12-20",
        terms_url: "https://support.bsky.social/about/support/tos",
      },
    },
    ...overrides,
  };
}

function makeStore() {
  const state = { created: [], completed: [], written: [] };
  return {
    state,
    async countRunsToday() { return 0; },
    async createRun(run) { state.created.push(run); },
    async completeRun(run) { state.completed.push(run); },
    async writeObservations(source, collected) {
      state.written.push({ source: source.source_id, count: collected.observations.length });
      return collected.observations.length;
    },
  };
}

const aggregateBatch = {
  request_count: 1,
  records_scanned: 4,
  observations: [{
    segment_key: "query:abc",
    segment_label: "budget laptop",
    metric_key: "bluesky_search_indexed_hit_sample_count",
    metric_value: 4,
    unit: "search hits",
    period_start: "2026-12-21",
    period_end: "2026-12-21",
    observed_at: "2026-12-22T00:00:00.000Z",
    sample_size: 4,
    data_scope: "public_search_index_time_window_sample_not_platform_total",
    quality_flags: { post_text_persisted: false },
    source_endpoint: "https://public.api.bsky.app/xrpc/app.bsky.feed.searchPosts",
  }],
};

test("normalizes PostgreSQL DATE serialization and completes a valid aggregate run", async () => {
  const store = makeStore();
  let called = 0;
  const result = await processSourceRun({
    source: validBlueskySource(),
    store,
    collect: async () => { called++; return aggregateBatch; },
    now: new Date("2026-12-22T00:00:00.000Z"),
  });

  assert.equal(called, 1);
  assert.equal(result.status, "succeeded");
  assert.equal(result.observations_written, 1);
  assert.equal(store.state.created.length, 1);
  assert.equal(store.state.completed[0].status, "succeeded");
});

test("policy-held sources never call the collector or write observations", async () => {
  const store = makeStore();
  const source = validBlueskySource({ policy_acknowledged: false });
  let called = 0;
  const result = await processSourceRun({
    source,
    store,
    collect: async () => { called++; return aggregateBatch; },
    now: new Date("2026-12-22T00:00:00.000Z"),
  });

  assert.equal(called, 0);
  assert.equal(result.status, "policy_hold");
  assert.equal(result.request_count, 0);
  assert.equal(store.state.written.length, 0);
  assert.equal(store.state.completed[0].status, "policy_hold");
});

test("Mastodon nested terms mismatch remains held before any network request", async () => {
  const store = makeStore();
  const source = {
    ...validBlueskySource(),
    source_id: "mastodon_mastodon_social_trends",
    platform: "Mastodon",
    connector: "mastodon_trends",
    base_url: "https://mastodon.social",
    terms_url: "https://docs.joinmastodon.org/methods/trends/",
    config_json: {
      limit: 20,
      policy_review: {
        scope: "Public tag-trends API only; aggregate history.",
        reviewed_on: "2026-12-20",
        terms_url: "https://mastodon.social/api/v1/instance/terms_of_service",
      },
    },
  };
  let called = 0;
  const result = await processSourceRun({
    source,
    store,
    collect: async () => { called++; return aggregateBatch; },
    now: new Date("2026-12-22T00:00:00.000Z"),
  });

  assert.equal(called, 0);
  assert.equal(result.status, "policy_hold");
  assert.equal(result.error.code, "terms_url_mismatch");
});

test("records collector failures without leaking unexpected error details", async () => {
  const store = makeStore();
  const result = await processSourceRun({
    source: validBlueskySource(),
    store,
    collect: async () => { throw new Error("private internal detail"); },
    now: new Date("2026-12-22T00:00:00.000Z"),
  });

  assert.equal(result.status, "failed");
  assert.equal(result.error.code, "collector_error");
  assert.doesNotMatch(result.error.message, /private internal detail/);
});

test("records no-enabled-query runs without treating them as failures", async () => {
  const store = makeStore();
  const result = await processSourceRun({
    source: validBlueskySource(),
    store,
    collect: async () => ({ request_count: 0, records_scanned: 0, observations: [], noEnabledQueries: true }),
    now: new Date("2026-12-22T00:00:00.000Z"),
  });

  assert.equal(result.status, "no_enabled_queries");
  assert.equal(store.state.completed[0].status, "no_enabled_queries");
});

test("skips disabled sources", async () => {
  const store = makeStore();
  const results = await runEnabledSources({
    sources: [validBlueskySource({ enabled: false })],
    store,
    collect: async () => aggregateBatch,
    now: new Date("2026-12-22T00:00:00.000Z"),
  });

  assert.deepEqual(results, []);
  assert.deepEqual(store.state.created, []);
});

test("enforces source-specific daily API call limits before creating a run", async () => {
  const store = makeStore();
  store.countRunsToday = async () => 1;
  let called = 0;
  const source = validBlueskySource({
    config_json: {
      ...validBlueskySource().config_json,
      policy_review: {
        ...validBlueskySource().config_json.policy_review,
        limits: { daily_runs: 1 },
      },
    },
  });
  const result = await processSourceRun({
    source,
    store,
    collect: async () => { called++; return aggregateBatch; },
    now: new Date("2026-12-22T18:00:00.000Z"),
  });

  assert.equal(result.status, "daily_limit_reached");
  assert.equal(called, 0);
  assert.equal(store.state.created.length, 0);
});

test("non-numeric metric values are rejected before storage", async () => {
  const store = makeStore();
  store.writeObservations = async () => {
    const { createNeonIngestStore } = await import("../../../research-api/src/lib/ingest-runner.js");
    const fakeSql = async () => [];
    const neonStore = createNeonIngestStore(fakeSql);
    await neonStore.writeObservations(validBlueskySource(), {
      observations: [{ ...aggregateBatch.observations[0], metric_value: "4" }],
    }, new Date("2026-12-22T00:00:00.000Z"));
  };
  const result = await processSourceRun({
    source: validBlueskySource(),
    store,
    collect: async () => aggregateBatch,
    now: new Date("2026-12-22T00:00:00.000Z"),
  });

  assert.equal(result.status, "failed");
  assert.equal(result.error.code, "invalid_observation");
});

test("invalid calendar dates are rejected before database insertion", async () => {
  const { createNeonIngestStore } = await import("../../../research-api/src/lib/ingest-runner.js");
  const fakeSql = async () => [];
  const neonStore = createNeonIngestStore(fakeSql);
  await assert.rejects(
    () => neonStore.writeObservations(validBlueskySource(), {
      observations: [{ ...aggregateBatch.observations[0], period_start: "2026-02-30" }],
    }, new Date("2026-12-22T00:00:00.000Z")),
    (error) => error.code === "invalid_observation"
  );
});

test("preserves safe SQLSTATE codes for persistence failures", async () => {
  const store = makeStore();
  store.writeObservations = async () => {
    const error = new Error("permission denied for table feed_observations");
    error.code = "42501";
    throw error;
  };
  const result = await processSourceRun({
    source: validBlueskySource(),
    store,
    collect: async () => aggregateBatch,
    now: new Date("2026-12-22T00:00:00.000Z"),
  });

  assert.equal(result.status, "failed");
  assert.equal(result.error.code, "42501");
  assert.doesNotMatch(result.error.message, /permission denied/);
  assert.equal(store.state.completed[0].errorCode, "42501");
});


test("repeated same-day observations refresh only when the incoming measurement is newer", async () => {
  const { createNeonIngestStore } = await import("../../../research-api/src/lib/ingest-runner.js");
  let statement = "";
  const fakeSql = async (strings) => {
    statement = strings.join(" ").replace(/\s+/g, " ");
    return [{ observation_id: "existing-observation" }];
  };
  const store = createNeonIngestStore(fakeSql);
  const written = await store.writeObservations(
    validBlueskySource(),
    aggregateBatch,
    new Date("2026-12-22T00:00:00.000Z")
  );

  assert.equal(written, 1);
  assert.match(statement, /ON CONFLICT \(source_id, segment_key, metric_key, period_start\) DO UPDATE SET/);
  assert.match(statement, /metric_value = EXCLUDED\.metric_value/);
  assert.match(statement, /observed_at = EXCLUDED\.observed_at/);
  assert.match(statement, /WHERE EXCLUDED\.observed_at > public\.feed_observations\.observed_at/);
  assert.match(statement, /quality_flags_json = EXCLUDED\.quality_flags_json/);
  assert.match(statement, /retention_expires_at = EXCLUDED\.retention_expires_at/);
});


test("scheduled run IDs are stable per execution/source and isolate different runs", () => {
  const first = createScheduledRunId("vercel-execution-123", "bluesky_public_search");
  const duplicate = createScheduledRunId("vercel-execution-123", "bluesky_public_search");
  const otherSource = createScheduledRunId("vercel-execution-123", "youtube_public_search");
  const nextExecution = createScheduledRunId("vercel-execution-456", "bluesky_public_search");

  assert.equal(first, duplicate);
  assert.notEqual(first, otherSource);
  assert.notEqual(first, nextExecution);
  assert.match(first, /^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
});

test("duplicate scheduled execution skips collection when the idempotent run insert already exists", async () => {
  const store = {
    async countRunsToday() { return 0; },
    async createRun() { return false; },
    async completeRun() { throw new Error("duplicate run must not be completed again"); },
    async writeObservations() { throw new Error("duplicate run must not write observations"); },
  };
  let collected = 0;
  const runId = createScheduledRunId("execution-1", "bluesky_public_search");
  const result = await processSourceRun({
    source: validBlueskySource(),
    store,
    runId,
    skipIfAlreadyExists: true,
    collect: async () => { collected++; return aggregateBatch; },
    now: new Date("2026-12-25T12:00:00.000Z"),
  });

  assert.equal(result.status, "duplicate_run_skipped");
  assert.equal(result.run_id, runId);
  assert.equal(collected, 0);
});

test("database run creation ignores duplicate run IDs atomically", async () => {
  let statement = "";
  const fakeSql = async (strings) => {
    statement = strings.join(" ").replace(/\s+/g, " ");
    return [];
  };
  const store = createNeonIngestStore(fakeSql);
  const created = await store.createRun({
    runId: createScheduledRunId("execution-2", "bluesky_public_search"),
    sourceId: "bluesky_public_search",
    startedAt: "2026-12-25T12:00:00.000Z",
  });

  assert.equal(created, false);
  assert.match(statement, /ON CONFLICT \(run_id\) DO NOTHING RETURNING run_id/);
});
