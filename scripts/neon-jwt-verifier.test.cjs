"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const { verifyNeonJwt } = require("./neon-jwt-verifier.cjs");

const now = 1_800_000_000;
const { publicKey, privateKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwk = publicKey.export({ format: "jwk" });
jwk.kid = "unit-test-key";
jwk.alg = "RS256";
jwk.use = "sig";
const jwksUrl = "https://neon-auth.example.test/db/auth/.well-known/jwks.json";
const issuer = "https://neon-auth.example.test/db/auth";

function encode(value) {
  return Buffer.from(JSON.stringify(value)).toString("base64url");
}

function createToken(overrides = {}) {
  const header = encode({ alg: "RS256", typ: "JWT", kid: "unit-test-key" });
  const payload = encode({ sub: "user-123", iss: issuer, iat: now - 10, exp: now + 300, ...overrides });
  const input = `${header}.${payload}`;
  const signature = crypto.sign("RSA-SHA256", Buffer.from(input), privateKey).toString("base64url");
  return `${input}.${signature}`;
}

const fetchImpl = async () => ({ ok: true, status: 200, json: async () => ({ keys: [jwk] }) });

test("verifies a signed JWT against a matching JWKS key", async () => {
  const result = await verifyNeonJwt(createToken(), { jwksUrl, fetchImpl, nowSeconds: now });
  assert.equal(result.subject, "user-123");
  assert.equal(result.algorithm, "RS256");
  assert.equal(result.keyId, "unit-test-key");
});

test("rejects a tampered signature", async () => {
  const token = createToken();
  const parts = token.split(".");
  parts[1] = encode({ sub: "attacker", iss: issuer, iat: now - 10, exp: now + 300 });
  await assert.rejects(
    verifyNeonJwt(parts.join("."), { jwksUrl, fetchImpl, nowSeconds: now }),
    /signature verification failed/
  );
});

test("rejects an expired token", async () => {
  await assert.rejects(
    verifyNeonJwt(createToken({ exp: now - 120 }), { jwksUrl, fetchImpl, nowSeconds: now }),
    /expired/
  );
});

test("rejects an issuer from a different host", async () => {
  await assert.rejects(
    verifyNeonJwt(createToken({ iss: "https://evil.example.test/auth" }), { jwksUrl, fetchImpl, nowSeconds: now }),
    /issuer does not match/
  );
});

test("rejects a key ID absent from the JWKS", async () => {
  const token = createToken();
  const missingKeyFetch = async () => ({ ok: true, status: 200, json: async () => ({ keys: [] }) });
  await assert.rejects(
    verifyNeonJwt(token, { jwksUrl, fetchImpl: missingKeyFetch, nowSeconds: now }),
    /did not resolve/
  );
});

test("verifies an ES256 JWT using the matching EC JWK", async () => {
  const ecPair = crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const ecJwk = ecPair.publicKey.export({ format: "jwk" });
  ecJwk.kid = "ec-test-key";
  ecJwk.alg = "ES256";
  ecJwk.use = "sig";
  const header = encode({ alg: "ES256", typ: "JWT", kid: "ec-test-key" });
  const payload = encode({ sub: "ec-user", iss: issuer, iat: now - 10, exp: now + 300 });
  const input = `${header}.${payload}`;
  const signature = crypto.sign("sha256", Buffer.from(input), {
    key: ecPair.privateKey,
    dsaEncoding: "ieee-p1363"
  }).toString("base64url");
  const result = await verifyNeonJwt(`${input}.${signature}`, {
    jwksUrl,
    nowSeconds: now,
    fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ keys: [ecJwk] }) })
  });
  assert.equal(result.subject, "ec-user");
  assert.equal(result.algorithm, "ES256");
});

test("verifies an EdDSA JWT using the matching Ed25519 JWK", async () => {
  const edPair = crypto.generateKeyPairSync("ed25519");
  const edJwk = edPair.publicKey.export({ format: "jwk" });
  edJwk.kid = "ed-test-key";
  edJwk.alg = "EdDSA";
  edJwk.use = "sig";
  const header = encode({ alg: "EdDSA", typ: "JWT", kid: "ed-test-key" });
  const payload = encode({ sub: "ed-user", iss: issuer, iat: now - 10, exp: now + 300 });
  const input = `${header}.${payload}`;
  const signature = crypto.sign(null, Buffer.from(input), edPair.privateKey).toString("base64url");
  const result = await verifyNeonJwt(`${input}.${signature}`, {
    jwksUrl,
    nowSeconds: now,
    fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ keys: [edJwk] }) })
  });
  assert.equal(result.subject, "ed-user");
  assert.equal(result.algorithm, "EdDSA");
});
