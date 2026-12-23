const SHA256_HEX = /^[0-9a-f]{64}$/;
const PASSPORT_SCHEMA = "social-intelligence-lab/evidence-passport/v1";
const JSONB_CANONICALIZATION = "PostgreSQL jsonb::text UTF-8 SHA-256";

function assertWellFormedUnicode(value) {
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    if (code === 0) throw new TypeError("PostgreSQL JSONB cannot represent a NUL character.");
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(index + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) {
        throw new TypeError("PostgreSQL JSONB cannot represent an unpaired Unicode surrogate.");
      }
      index++;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      throw new TypeError("PostgreSQL JSONB cannot represent an unpaired Unicode surrogate.");
    }
  }
}

function postgresJsonbNumber(value) {
  if (!Number.isFinite(value)) throw new TypeError("Non-finite numbers are not valid JSONB numbers.");
  if (Object.is(value, -0)) return "0";
  const token = String(value);
  if (!/[eE]/.test(token)) return token;

  const match = /^(-?)(\d+)(?:\.(\d+))?[eE]([+-]?\d+)$/.exec(token);
  if (!match) throw new TypeError("Could not normalize a numeric value for PostgreSQL JSONB.");
  const [, sign, integer, fraction = "", exponentText] = match;
  const digits = integer + fraction;
  const decimalPosition = integer.length + Number(exponentText);
  if (decimalPosition <= 0) return sign + "0." + "0".repeat(-decimalPosition) + digits;
  if (decimalPosition >= digits.length) return sign + digits + "0".repeat(decimalPosition - digits.length);
  return sign + digits.slice(0, decimalPosition) + "." + digits.slice(decimalPosition);
}

function compareJsonbKeys(left, right, encoder) {
  const a = encoder.encode(left);
  const b = encoder.encode(right);
  if (a.length !== b.length) return a.length - b.length;
  for (let index = 0; index < a.length; index++) {
    if (a[index] !== b[index]) return a[index] - b[index];
  }
  return 0;
}

/**
 * Produces PostgreSQL jsonb_out text for JSON-compatible values.
 * Object keys are ordered by UTF-8 byte length and then bytewise; separators
 * include PostgreSQL's spaces. Numeric exponents are expanded like numeric_out.
 */
export function postgresJsonbText(value, { maxDepth = 100, maxNodes = 1_000_000 } = {}) {
  if (!Number.isSafeInteger(maxDepth) || maxDepth < 1 || maxDepth > 512) {
    throw new TypeError("maxDepth must be a safe integer between 1 and 512.");
  }
  if (!Number.isSafeInteger(maxNodes) || maxNodes < 1) {
    throw new TypeError("maxNodes must be a positive safe integer.");
  }
  if (typeof TextEncoder !== "function") throw new Error("UTF-8 encoding is unavailable in this runtime.");
  const encoder = new TextEncoder();
  let visited = 0;

  function serialize(item, depth) {
    visited++;
    if (visited > maxNodes) throw new RangeError("Passport JSON exceeds the canonicalization node limit.");
    if (depth > maxDepth) throw new RangeError("Passport JSON exceeds the canonicalization depth limit.");
    if (item === null) return "null";
    if (typeof item === "boolean") return item ? "true" : "false";
    if (typeof item === "number") return postgresJsonbNumber(item);
    if (typeof item === "string") {
      assertWellFormedUnicode(item);
      return JSON.stringify(item);
    }
    if (Array.isArray(item)) {
      return "[" + item.map(value => serialize(value, depth + 1)).join(", ") + "]";
    }
    if (typeof item === "object") {
      const prototype = Object.getPrototypeOf(item);
      if (prototype !== Object.prototype && prototype !== null) {
        throw new TypeError("Only plain JSON objects can be canonicalized.");
      }
      const keys = Object.keys(item);
      for (const key of keys) assertWellFormedUnicode(key);
      keys.sort((left, right) => compareJsonbKeys(left, right, encoder));
      return "{" + keys.map(key =>
        JSON.stringify(key) + ": " + serialize(item[key], depth + 1)
      ).join(", ") + "}";
    }
    throw new TypeError("Unsupported value in Evidence Passport JSON.");
  }

  return serialize(value, 0);
}

export function buildEvidencePassportDossierPayload(passport) {
  if (!passport || typeof passport !== "object" || Array.isArray(passport)) {
    throw new TypeError("Evidence Passport must be a JSON object.");
  }
  const payload = { ...passport };
  delete payload.report_version;

  if (passport.verification && typeof passport.verification === "object" && !Array.isArray(passport.verification)) {
    payload.verification = { ...passport.verification };
    // These two fields are appended only after the database has hashed the original passport.
    delete payload.verification.history_chain_sha256;
    delete payload.verification.history_chain_canonicalization;
  }
  return payload;
}

export function buildEvidencePassportReceiptPayload(passport) {
  const version = passport?.report_version;
  const verification = passport?.verification;
  if (!version || version.history_persisted !== true || !verification) return null;
  return {
    report_id: version.report_id ?? null,
    version_number: Number(version.version_number),
    passport_id: passport.passport_id ?? null,
    manifest_sha256: verification.manifest_sha256 ?? null,
    research_dossier_id: version.research_dossier_id ?? null,
    research_dossier_sha256: version.research_dossier_sha256 ?? null,
    previous_manifest_sha256: version.previous_manifest_sha256 ?? null,
    previous_chain_sha256: version.previous_chain_sha256 ?? null,
    review_snapshot_sha256: passport.analyst_review?.dataset_snapshot_sha256 ?? null,
    review_event_id: passport.analyst_review?.review_event_id ?? null,
    generated_at: passport.generated_at ?? null
  };
}

export async function verifyEvidencePassport(passport, hashText) {
  if (typeof hashText !== "function") throw new TypeError("hashText must be a function.");
  if (!passport || typeof passport !== "object" || Array.isArray(passport)) {
    throw new TypeError("Evidence Passport must be a JSON object.");
  }
  if (passport.passport_schema !== PASSPORT_SCHEMA) {
    throw new TypeError("Unsupported Evidence Passport schema.");
  }
  if (!Array.isArray(passport.records) || !passport.verification ||
      typeof passport.verification.manifest_sha256 !== "string") {
    throw new TypeError("The required record manifest or manifest SHA-256 is missing.");
  }

  const expectedManifest = passport.verification.manifest_sha256.toLowerCase();
  if (!SHA256_HEX.test(expectedManifest)) throw new TypeError("The manifest digest is not a valid SHA-256 hex value.");
  const actualManifest = String(await hashText(JSON.stringify(passport.records)) || "").toLowerCase();
  const manifestMatches = actualManifest === expectedManifest;
  const countMatches = Number(passport.coverage?.records) === passport.records.length;

  let dossier = { status: "unavailable", expected: "", actual: "", message: "No v2 report receipt is attached to this passport." };
  let receipt = { status: "unavailable", expected: "", actual: "", message: "No v2 report receipt is attached to this passport." };
  const version = passport.report_version;

  if (version?.history_persisted === true) {
    const expectedDossier = String(version.research_dossier_sha256 || "").toLowerCase();
    if (version.research_dossier_id !== passport.passport_id || !SHA256_HEX.test(expectedDossier)) {
      dossier = { status: "unverifiable", expected: expectedDossier, actual: "", message: "The stored dossier ID or digest is missing or invalid." };
    } else {
      try {
        const canonical = postgresJsonbText(buildEvidencePassportDossierPayload(passport));
        const actual = String(await hashText(canonical) || "").toLowerCase();
        dossier = {
          status: actual === expectedDossier ? "match" : "mismatch",
          expected: expectedDossier,
          actual,
          message: actual === expectedDossier ? "The passport body matches the dossier digest stored in the private report receipt." : "The passport body does not match the dossier digest stored in the private report receipt."
        };
      } catch (error) {
        dossier = { status: "unverifiable", expected: expectedDossier, actual: "", message: error.message || "The passport cannot be canonicalized safely." };
      }
    }

    const expectedReceipt = String(version.chain_sha256 || passport.verification.history_chain_sha256 || "").toLowerCase();
    const historyReceipt = String(passport.verification.history_chain_sha256 || "").toLowerCase();
    const canonicalization = version.chain_hash_canonicalization || passport.verification.history_chain_canonicalization;
    if (!SHA256_HEX.test(expectedReceipt) || canonicalization !== JSONB_CANONICALIZATION ||
        (historyReceipt && historyReceipt !== expectedReceipt)) {
      receipt = { status: "unverifiable", expected: expectedReceipt, actual: "", message: "The v2 receipt digest or canonicalization metadata is missing or inconsistent." };
    } else {
      try {
        const payload = buildEvidencePassportReceiptPayload(passport);
        const validOptionalDigest = value => value === null || SHA256_HEX.test(String(value));
        if (!payload || !Number.isSafeInteger(payload.version_number) || payload.version_number < 1 ||
            !SHA256_HEX.test(String(payload.manifest_sha256 || "")) ||
            !SHA256_HEX.test(String(payload.research_dossier_sha256 || "")) ||
            !validOptionalDigest(payload.previous_manifest_sha256) ||
            !validOptionalDigest(payload.previous_chain_sha256) ||
            !validOptionalDigest(payload.review_snapshot_sha256) ||
            (payload.review_event_id !== null && typeof payload.review_event_id !== "string")) {
          throw new TypeError("The receipt payload contains missing or malformed digest fields.");
        }
        const actual = String(await hashText(postgresJsonbText(payload)) || "").toLowerCase();
        receipt = {
          status: actual === expectedReceipt ? "match" : "mismatch",
          expected: expectedReceipt,
          actual,
          message: actual === expectedReceipt ? "The report-version receipt digest matches its canonical payload." : "The report-version receipt digest does not match its canonical payload."
        };
      } catch (error) {
        receipt = { status: "unverifiable", expected: expectedReceipt, actual: "", message: error.message || "The receipt cannot be canonicalized safely." };
      }
    }
  } else if (version && version.history_persisted === false) {
    dossier = { ...dossier, status: "unavailable", message: "This passport's report version was not saved to private history." };
    receipt = { ...receipt, status: "unavailable", message: "This passport's report version was not saved to private history." };
  }

  const mismatches = !manifestMatches || !countMatches || dossier.status === "mismatch" || receipt.status === "mismatch";
  const fullyVerified = manifestMatches && countMatches && dossier.status === "match" &&
    receipt.status === "match";
  return {
    status: mismatches ? "mismatch" : fullyVerified ? "verified" : "partial",
    manifest: { status: manifestMatches ? "match" : "mismatch", expected: expectedManifest, actual: actualManifest },
    record_count: { status: countMatches ? "match" : "mismatch", expected: Number(passport.coverage?.records), actual: passport.records.length },
    dossier,
    receipt
  };
}
