import test from "node:test";
import assert from "node:assert/strict";
import { collectSource } from "../../../research-api/src/lib/feed-engine.js";

const REVIEW_DATE = "2026-12-25";
const TERMS_URL = "https://docs.joinmastodon.org/methods/trends/";
const INSTANCE_TERMS_URL = "https://mastodon.social/api/v1/instance/terms_of_service";

function source(overrides = {}) {
  return {
    source_id: "mastodon_mastodon_social_trends",
    platform: "Mastodon",
    connector: "mastodon_trends",
    base_url: "https://mastodon.social",
    terms_url: TERMS_URL,
    enabled: true,
    policy_acknowledged: true,
    policy_reviewed_on: REVIEW_DATE,
    policy_status: "reviewed_public_api_aggregate_only",
    retention_days: 14,
    config_json: {
      limit: 20,
      policy_review: {
        scope: "One-instance public trending tags only. Hashtag daily uses/accounts aggregates; no posts or identities.",
        reviewed_on: REVIEW_DATE,
        terms_url: TERMS_URL,
        instance_terms_url: INSTANCE_TERMS_URL,
        instance_terms_effective_date: "2026-08-31",
        limits: { daily_runs: 4 },
      },
    },
    ...overrides,
  };
}

const response = [
  {
    id: "tag-1",
    name: "ArtificialIntelligence",
    url: "https://mastodon.social/tags/ArtificialIntelligence",
    history: [
      { day: "1798156800", uses: "50", accounts: "35" },
      { day: "1798070400", uses: "42", accounts: "30" },
    ],
  },
  {
    id: "tag-2",
    name: "Robotics",
    url: "https://mastodon.social/tags/Robotics",
    history: [
      { day: "1798156800", uses: "18", accounts: "16" },
      { day: "1798070400", uses: "12", accounts: "11" },
    ],
  },
];

function jsonResponse(payload) {
  return new Response(JSON.stringify(payload), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}

test("Mastodon collector requests only public trend tags from the reviewed instance", async () => {
  let requestedUrl = "";
  let requestedHeaders;
  const result = await collectSource(source(), {
    fetchImpl: async (url, init) => {
      requestedUrl = String(url);
      requestedHeaders = init.headers;
      return jsonResponse(response);
    },
    now: new Date("2026-12-25T12:00:00.000Z"),
  });

  assert.equal(requestedUrl, "https://mastodon.social/api/v1/trends/tags?limit=20");
  assert.equal(result.request_count, 1);
  assert.equal(result.records_scanned, 2);
  assert.equal(result.observations.length, 8);
  assert.deepEqual(
    result.observations.slice(0, 4).map((row) => [row.metric_key, row.metric_value, row.unit]),
    [
      ["mastodon_tag_uses", 50, "uses"],
      ["mastodon_tag_accounts", 35, "accounts"],
      ["mastodon_tag_uses", 42, "uses"],
      ["mastodon_tag_accounts", 30, "accounts"],
    ],
  );
  assert.ok(result.observations.every((row) => row.data_scope === "single_instance_trending_tag_history"));
  assert.ok(result.observations.every((row) => row.quality_flags.instance_algorithm_selected_trends === true));
  assert.ok(result.observations.every((row) => !JSON.stringify(row).includes("tag-1")));
  assert.ok(result.observations.every((row) => !JSON.stringify(row).includes("https://mastodon.social/tags/")));
  assert.equal(requestedHeaders.Accept, "application/json");
  assert.equal(requestedHeaders.Authorization, undefined);
});

test("Mastodon collector clips the configured tag limit to 20 and skips malformed records", async () => {
  let requestedUrl = "";
  const result = await collectSource(source({
    config_json: {
      limit: 200,
      policy_review: source().config_json.policy_review,
    },
  }), {
    fetchImpl: async (url) => {
      requestedUrl = String(url);
      return jsonResponse([
        { name: "ValidTag", history: [{ day: "1798156800", uses: "5", accounts: "3" }] },
        { name: "BadTag", history: [{ day: "invalid", uses: "2", accounts: "1" }] },
        { name: "", history: [{ day: "1798156800", uses: "2", accounts: "1" }] },
        { name: "UnsafeCount", history: [{ day: "1798156800", uses: "-1", accounts: "1" }] },
      ]);
    },
    now: new Date("2026-12-25T12:00:00.000Z"),
  });

  assert.equal(requestedUrl, "https://mastodon.social/api/v1/trends/tags?limit=20");
  assert.equal(result.records_scanned, 4);
  assert.equal(result.observations.length, 3);
  assert.deepEqual(result.observations.map((row) => row.metric_value), [5, 3, 1]);
});

test("Mastodon collector fails closed when its reviewed source host or policy is changed", async () => {
  let requested = false;
  await assert.rejects(
    () => collectSource(source({ base_url: "https://example.invalid" }), {
      fetchImpl: async () => { requested = true; throw new Error("must not request"); },
    }),
    (error) => error.code === "source_host_not_allowlisted",
  );
  await assert.rejects(
    () => collectSource(source({
      policy_acknowledged: false,
    }), {
      fetchImpl: async () => { requested = true; throw new Error("must not request"); },
    }),
    (error) => error.code === "policy_hold",
  );
  assert.equal(requested, false);
});
