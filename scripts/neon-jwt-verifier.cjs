"use strict";

const crypto = require("node:crypto");

function decodePart(value, label) {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]+$/.test(value)) {
    throw new Error(`JWT ${label} is not valid base64url.`);
  }
  try {
    return Buffer.from(value, "base64url");
  } catch {
    throw new Error(`JWT ${label} could not be decoded.`);
  }
}

function parseJsonPart(value, label) {
  try {
    return JSON.parse(decodePart(value, label).toString("utf8"));
  } catch (error) {
    throw new Error(`JWT ${label} is not valid JSON: ${error.message}`);
  }
}

function verifySignature(algorithm, jwk, signingInput, signature) {
  const key = crypto.createPublicKey({ key: jwk, format: "jwk" });
  const data = Buffer.from(signingInput, "utf8");

  if (algorithm === "EdDSA") {
    if (jwk.kty !== "OKP" || !["Ed25519", "Ed448"].includes(jwk.crv)) return false;
    return crypto.verify(null, data, key, signature);
  }

  const match = /^(RS|PS|ES)(256|384|512)$/.exec(algorithm);
  if (!match) throw new Error(`JWT signing algorithm ${algorithm} is not allowed.`);
  const family = match[1];
  const bits = Number(match[2]);
  const digest = `sha${bits}`;

  if (family === "RS" && jwk.kty !== "RSA") return false;
  if (family === "PS" && jwk.kty !== "RSA") return false;
  if (family === "ES" && (jwk.kty !== "EC" || jwk.crv !== `P-${bits}`)) return false;

  if (family === "PS") {
    return crypto.verify(digest, data, {
      key,
      padding: crypto.constants.RSA_PKCS1_PSS_PADDING,
      saltLength: crypto.constants.RSA_PSS_SALTLEN_DIGEST
    }, signature);
  }
  if (family === "ES") {
    return crypto.verify(digest, data, { key, dsaEncoding: "ieee-p1363" }, signature);
  }
  return crypto.verify(digest, data, key, signature);
}

async function verifyNeonJwt(token, options = {}) {
  const jwksUrl = options.jwksUrl;
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  const nowSeconds = options.nowSeconds ?? Math.floor(Date.now() / 1000);
  const clockToleranceSeconds = options.clockToleranceSeconds ?? 60;
  const expectedIssuerOrigin = options.expectedIssuerOrigin || (jwksUrl ? new URL(jwksUrl).origin : "");

  if (typeof token !== "string") throw new Error("A Neon session JWT is required.");
  if (!jwksUrl || typeof fetchImpl !== "function") throw new Error("A Neon JWKS URL and fetch implementation are required.");
  const jwks = new URL(jwksUrl);
  if (jwks.protocol !== "https:") throw new Error("The Neon JWKS endpoint must use HTTPS.");

  const parts = token.split(".");
  if (parts.length !== 3) throw new Error("The observed Neon session token is not a compact JWT.");
  const header = parseJsonPart(parts[0], "header");
  const claims = parseJsonPart(parts[1], "payload");
  if (!header || typeof header !== "object" || Array.isArray(header)) throw new Error("JWT header must be an object.");
  if (!claims || typeof claims !== "object" || Array.isArray(claims)) throw new Error("JWT payload must be an object.");
  if (header.crit !== undefined) throw new Error("JWT critical extensions are not supported by this verifier.");
  if (header.b64 === false) throw new Error("Unencoded JWT payloads are not supported.");
  if (typeof header.kid !== "string" || !header.kid) throw new Error("JWT header is missing its signing key ID.");
  if (typeof claims.sub !== "string" || !claims.sub.trim()) throw new Error("JWT subject claim is missing.");
  if (typeof claims.iss !== "string" || !claims.iss.trim()) throw new Error("JWT issuer claim is missing.");
  if (!Number.isFinite(claims.exp)) throw new Error("JWT expiry claim is missing or invalid.");
  if (claims.exp <= nowSeconds - clockToleranceSeconds) throw new Error("Neon session JWT has expired.");
  if (claims.nbf !== undefined && (!Number.isFinite(claims.nbf) || claims.nbf > nowSeconds + clockToleranceSeconds)) {
    throw new Error("Neon session JWT is not active yet.");
  }
  if (claims.iat !== undefined && (!Number.isFinite(claims.iat) || claims.iat > nowSeconds + clockToleranceSeconds)) {
    throw new Error("Neon session JWT was issued in the future.");
  }

  const issuer = new URL(claims.iss);
  if (issuer.protocol !== "https:" || issuer.origin !== expectedIssuerOrigin) {
    throw new Error("JWT issuer does not match the configured Neon Auth host.");
  }

  const response = await fetchImpl(jwks.href, {
    method: "GET",
    headers: { Accept: "application/json" },
    signal: AbortSignal.timeout(10000)
  });
  if (!response || !response.ok) throw new Error(`Neon JWKS request failed with HTTP ${response ? response.status : "unknown"}.`);
  const document = await response.json();
  if (!document || !Array.isArray(document.keys)) throw new Error("Neon JWKS response has no keys array.");

  const candidates = document.keys.filter(key => key && key.kid === header.kid && (!key.use || key.use === "sig")
    && (!key.key_ops || key.key_ops.includes("verify")));
  if (candidates.length !== 1) throw new Error("JWT key ID did not resolve to exactly one usable signing key.");
  const jwk = candidates[0];
  if (jwk.alg && jwk.alg !== header.alg) throw new Error("JWT algorithm does not match the JWK algorithm.");
  const signature = decodePart(parts[2], "signature");
  const valid = verifySignature(header.alg, jwk, `${parts[0]}.${parts[1]}`, signature);
  if (!valid) throw new Error("Neon session JWT signature verification failed.");

  return Object.freeze({
    subject: claims.sub,
    issuer: claims.iss,
    expiresAt: claims.exp,
    issuedAt: Number.isFinite(claims.iat) ? claims.iat : null,
    algorithm: header.alg,
    keyId: header.kid
  });
}

module.exports = { verifyNeonJwt };
