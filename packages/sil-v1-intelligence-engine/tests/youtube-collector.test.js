import test from "node:test";
import assert from "node:assert/strict";
import { collectSource } from "../../../research-api/src/lib/feed-engine.js";

const TERMS = "https://developers.google.com/youtube/terms/api-services-terms-of-service";
function source(overrides = {}) {
  return {
    source_id: "youtube_public_search",
    platform: "YouTube",
    connector: "youtube_search",
    base_url: "https://youtube.googleapis.com",
    terms_url: TERMS,
    enabled: true,
    policy_acknowledged: true,
    policy_reviewed_on: "2026-12-22",
    policy_status: "reviewed_public_api_aggregate_only",
    retention_days: 14,
    config_json: {
      queries: [{ enabled: true, q: "budget laptop", label: "Budget laptop" }],
      policy_review: {
        scope: "Public YouTube Data API search results and public video statistics; aggregate sample only.",
        reviewed_on: "2026-12-22",
        terms_url: TERMS,
      },
    },
    ...overrides,
  };
}

function jsonResponse(payload) {
  return new Response(JSON.stringify(payload), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}

test("YouTube collector emits only aggregate counts and keeps API credentials out of URLs", async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url: String(url), headers: init.headers });
    if (String(url).includes("/search?")) {
      return jsonResponse({
        items: [
          { id: { videoId: "videoABC123" } },
          { id: { videoId: "videoXYZ987" } },
        ],
        nextPageToken: "more-results",
      });
    }
    return jsonResponse({
      items: [
        { statistics: { viewCount: "1000", likeCount: "40", commentCount: "4" } },
        { statistics: { viewCount: "2500", likeCount: "60", commentCount: "6" } },
      ],
    });
  };

  const result = await collectSource(source(), {
    env: { YOUTUBE_API_KEY: "test-secret-not-for-url" },
    fetchImpl,
    sleep: async () => {},
    now: new Date("2026-12-25T12:00:00.000Z"),
  });

  assert.equal(result.request_count, 2);
  assert.equal(result.records_scanned, 2);
  assert.equal(result.observations.length, 4);
  assert.deepEqual(result.observations.map((row) => row.metric_value), [2, 3500, 100, 10]);
  assert.ok(result.observations.every((row) => row.data_scope === "public_youtube_search_result_sample_not_platform_total"));
  assert.ok(result.observations.every((row) => row.quality_flags.search_page_truncated === true));
  assert.ok(result.observations.every((row) => !JSON.stringify(row).includes("videoABC123")));
  assert.ok(result.observations.every((row) => !JSON.stringify(row).includes("test-secret-not-for-url")));
  assert.ok(calls.every((call) => !call.url.includes("test-secret-not-for-url")));
  assert.ok(calls.every((call) => call.headers["X-Goog-Api-Key"] === "test-secret-not-for-url"));
});

test("YouTube collector fails closed when its public API key is missing", async () => {
  let requested = false;
  await assert.rejects(
    () => collectSource(source(), {
      env: {},
      fetchImpl: async () => { requested = true; throw new Error("must not request"); },
    }),
    (error) => error.code === "credential_missing"
  );
  assert.equal(requested, false);
});

test("YouTube collector enforces exact reviewed terms and the configured query bound", async () => {
  const mismatch = source({
    terms_url: "https://example.invalid/terms",
  });
  await assert.rejects(
    () => collectSource(mismatch, { env: { YOUTUBE_API_KEY: "key" } }),
    (error) => error.code === "terms_url_mismatch"
  );

  const tooMany = source({
    config_json: {
      ...source().config_json,
      queries: Array.from({ length: 6 }, (_, index) => ({
        enabled: true,
        q: "query " + index,
        label: "Query " + index,
      })),
    },
  });
  await assert.rejects(
    () => collectSource(tooMany, { env: { YOUTUBE_API_KEY: "key" } }),
    (error) => error.code === "invalid_query_config"
  );
});
