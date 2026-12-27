import test from "node:test";
import assert from "node:assert/strict";
import { canonicalPolicyReviewDate, isValidPolicyReviewDate } from "../src/lib/policy-date.js";

test("accepts canonical SQL DATE values", () => {
  assert.equal(canonicalPolicyReviewDate("2026-12-20"), "2026-12-20");
  assert.equal(isValidPolicyReviewDate("2026-12-20"), true);
});

test("accepts PostgreSQL DATE values serialized as ISO midnight timestamps", () => {
  assert.equal(canonicalPolicyReviewDate("2026-12-20T00:00:00.000Z"), "2026-12-20");
  assert.equal(canonicalPolicyReviewDate("2026-12-20T00:00:00Z"), "2026-12-20");
});

test("rejects impossible dates and unsupported timestamp shapes", () => {
  assert.equal(canonicalPolicyReviewDate("2026-02-30"), null);
  assert.equal(canonicalPolicyReviewDate("2026-12-20T13:00:00.000Z"), null);
  assert.equal(canonicalPolicyReviewDate(null), null);
});
