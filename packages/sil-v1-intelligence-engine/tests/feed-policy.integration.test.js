import test from "node:test";
import assert from "node:assert/strict";
import { validateSourcePolicy, validateSourceTarget, FeedError } from "../../../research-api/src/lib/feed-engine.js";

const bluesky = () => ({
  source_id: "bluesky_public_search",
  connector: "bluesky_search",
  platform: "Bluesky",
  base_url: "https://public.api.bsky.app",
  terms_url: "https://support.bsky.social/about/support/tos",
  enabled: true,
  policy_acknowledged: true,
  policy_status: "reviewed_public_api_aggregate_only",
  policy_reviewed_on: "2026-12-20T00:00:00.000Z",
  retention_days: 30,
  config_json: {
    policy_review: {
      scope: "Cached public AppView search endpoint only; counts only.",
      reviewed_on: "2026-12-20",
      terms_url: "https://support.bsky.social/about/support/tos",
    },
  },
});

test("accepts a complete review when PostgreSQL DATE is serialized as UTC midnight", () => {
  const source = bluesky();
  assert.deepEqual(validateSourcePolicy(source), {
    reviewedOn: "2026-12-20",
    scope: "Cached public AppView search endpoint only; counts only.",
  });
  assert.equal(validateSourceTarget(source).baseUrl, "https://public.api.bsky.app");
});

test("holds a source without a dated operator acknowledgement", () => {
  const source = bluesky();
  source.policy_acknowledged = false;
  assert.throws(
    () => validateSourcePolicy(source),
    (error) => error instanceof FeedError && error.code === "policy_hold"
  );
});

test("holds impossible or non-midnight review dates", () => {
  for (const date of ["2026-02-30", "2026-12-20T13:00:00.000Z"]) {
    const source = bluesky();
    source.policy_reviewed_on = date;
    assert.throws(
      () => validateSourcePolicy(source),
      (error) => error instanceof FeedError && error.code === "policy_hold"
    );
  }
});

test("holds nested policy reviews whose date differs from the acknowledged date", () => {
  const source = bluesky();
  source.config_json.policy_review.reviewed_on = "2026-12-19";
  assert.throws(
    () => validateSourcePolicy(source),
    (error) => error instanceof FeedError && error.code === "policy_review_date_mismatch"
  );
});

test("holds inconsistent terms URLs instead of silently trusting one metadata field", () => {
  const source = bluesky();
  source.config_json.policy_review.terms_url = "https://example.com/terms";
  assert.throws(
    () => validateSourcePolicy(source),
    (error) => error instanceof FeedError && error.code === "terms_url_mismatch"
  );
});

test("accepts Mastodon instance trending data only under a dated, narrow aggregate review", () => {
  const source = {
    ...bluesky(),
    source_id: "mastodon_mastodon_social_trends",
    connector: "mastodon_trends",
    platform: "Mastodon",
    base_url: "https://mastodon.social",
    terms_url: "https://docs.joinmastodon.org/methods/trends/",
    policy_reviewed_on: "2026-12-25",
    policy_status: "reviewed_public_api_aggregate_only",
    policy_acknowledged: true,
    retention_days: 14,
    config_json: {
      limit: 20,
      policy_review: {
        scope: "Single-instance pilot: request only GET /api/v1/trends/tags from mastodon.social. Store only the instance-reported daily hashtag uses and distinct-account counts; do not request status content, account profiles, usernames or identifiers. Do not describe results as representative of Mastodon or the Fediverse. Use only the public endpoint at no more than four requests per UTC day. Retain these aggregate observations for 14 days.",
        reviewed_on: "2026-12-25",
        terms_url: "https://docs.joinmastodon.org/methods/trends/",
        instance_terms_url: "https://mastodon.social/api/v1/instance/terms_of_service",
        instance_terms_effective_date: "2026-08-31",
        limitations: [
          "Mastodon.social's own trend ranking only; not a network-wide or population estimate.",
          "The API history is server-reported and may be recalculated.",
          "No individual user data or post content is collected.",
        ],
        limits: { daily_runs: 4 },
      },
    },
  };

  assert.deepEqual(validateSourcePolicy(source), {
    reviewedOn: "2026-12-25",
    scope: source.config_json.policy_review.scope,
  });
  assert.equal(validateSourceTarget(source).baseUrl, "https://mastodon.social");
});

test("holds sources without the reviewed aggregate policy status", () => {
  const source = bluesky();
  source.policy_status = "hold_for_terms_review_and_acknowledgement";
  assert.throws(
    () => validateSourcePolicy(source),
    (error) => error instanceof FeedError && error.code === "policy_hold"
  );
});
