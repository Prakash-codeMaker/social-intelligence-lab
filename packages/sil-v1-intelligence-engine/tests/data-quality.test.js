import test from "node:test";
import assert from "node:assert/strict";
import {
  assessObservationQuality,
  assessSourceFreshness,
  classifyFreshness,
} from "../../../research-api/src/lib/data-quality.js";

const now = new Date("2026-12-25T12:00:00.000Z");
const source = {
  enabled: true,
  policy_acknowledged: true,
  policy_status: "reviewed_public_api_aggregate_only",
  policy_reviewed_on: "2026-12-20",
};

test("classifies data freshness using explicit UTC age bands", () => {
  assert.equal(classifyFreshness("2026-12-25T11:00:00.000Z", now).status, "fresh");
  assert.equal(classifyFreshness("2026-12-25T00:00:00.000Z", now).status, "recent");
  assert.equal(classifyFreshness("2026-12-23T12:00:00.000Z", now).status, "stale");
  assert.equal(classifyFreshness("2026-12-22T00:00:00.000Z", now).status, "outdated");
  assert.equal(classifyFreshness("not-a-date", now).status, "unknown");
  assert.equal(classifyFreshness("2026-12-25T13:00:00.000Z", now).status, "future");
});

test("marks a sufficiently sampled, current, policy-reviewed aggregate as usable", () => {
  const result = assessObservationQuality({
    observed_at: "2026-12-25T11:00:00.000Z",
    sample_size: 125,
    data_scope: "public_search_sample_not_platform_total",
    quality_flags_json: {},
  }, source, now);

  assert.equal(result.status, "usable");
  assert.equal(result.freshness.status, "fresh");
  assert.equal(result.confidence_is_calibrated, false);
  assert.ok(result.reasons.includes("sampled_or_non_total_scope"));
});

test("blocks synthetic or unapproved observations", () => {
  const synthetic = assessObservationQuality({
    observed_at: "2026-12-25T11:00:00.000Z",
    sample_size: 200,
    data_scope: "synthetic_staging_fixture",
    quality_flags_json: { synthetic: true },
  }, source, now);
  const unapproved = assessObservationQuality({
    observed_at: "2026-12-25T11:00:00.000Z",
    sample_size: 200,
    data_scope: "public_sample",
    quality_flags_json: {},
  }, { ...source, policy_acknowledged: false }, now);

  assert.equal(synthetic.status, "blocked");
  assert.equal(unapproved.status, "blocked");
});

test("future-dated observations cannot be classified as usable", () => {
  const result = assessObservationQuality({
    observed_at: "2026-12-25T13:00:00.000Z",
    sample_size: 100,
    data_scope: "public_search_sample",
    quality_flags_json: {},
  }, source, now);
  assert.equal(result.status, "limited");
  assert.ok(result.reasons.includes("observation_time_in_future"));
});

test("limited observations explain the data gap rather than hiding it", () => {
  const result = assessObservationQuality({
    observed_at: "2026-12-24T12:00:00.000Z",
    sample_size: 8,
    data_scope: "partial_search_sample",
    quality_flags_json: { truncated_at_page_cap: true },
  }, source, now);

  assert.equal(result.status, "limited");
  assert.ok(result.reasons.includes("sample_below_review_floor"));
  assert.ok(result.reasons.includes("sampled_or_non_total_scope"));
});

test("source health distinguishes disabled, unapproved, stale and healthy feeds", () => {
  const run = { status: "succeeded", started_at: "2026-12-25T11:00:00.000Z" };
  assert.equal(assessSourceFreshness(source, "2026-12-25T11:00:00.000Z", 5, run, now).status, "healthy");
  assert.equal(assessSourceFreshness({ ...source, enabled: false }, null, 0, null, now).status, "disabled");
  assert.equal(assessSourceFreshness({ ...source, policy_acknowledged: false }, null, 0, null, now).status, "policy_review_required");
  assert.equal(assessSourceFreshness(source, "2026-12-20T11:00:00.000Z", 5, run, now).status, "stale");
});
