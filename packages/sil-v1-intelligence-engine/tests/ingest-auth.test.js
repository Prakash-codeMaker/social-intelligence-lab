import test from "node:test";
import assert from "node:assert/strict";
import { isAuthorizedIngestRequest } from "../../../research-api/src/lib/ingest-auth.js";

test("accepts the exact bearer token", () => {
  assert.equal(isAuthorizedIngestRequest({ headers: { authorization: "Bearer expected-secret" } }, "expected-secret"), true);
});

test("rejects absent, malformed, and incorrect bearer tokens", () => {
  assert.equal(isAuthorizedIngestRequest({ headers: {} }, "expected-secret"), false);
  assert.equal(isAuthorizedIngestRequest({ headers: { authorization: "expected-secret" } }, "expected-secret"), false);
  assert.equal(isAuthorizedIngestRequest({ headers: { authorization: "Bearer wrong-secret" } }, "expected-secret"), false);
  assert.equal(isAuthorizedIngestRequest({ headers: { authorization: "Bearer " } }, "expected-secret"), false);
});

test("fails closed when no server secret is configured", () => {
  assert.equal(isAuthorizedIngestRequest({ headers: { authorization: "Bearer x" } }, ""), false);
  assert.equal(isAuthorizedIngestRequest({ headers: { authorization: "Bearer x" } }, null), false);
});
