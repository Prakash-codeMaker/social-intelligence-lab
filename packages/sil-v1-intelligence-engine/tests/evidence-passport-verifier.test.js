import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  postgresJsonbText,
  buildEvidencePassportDossierPayload,
  buildEvidencePassportReceiptPayload,
  verifyEvidencePassport
} from "../../../src/evidence-passport-verifier.js";

const sha256 = value => createHash("sha256").update(value, "utf8").digest("hex");
const digest = value => String(value).repeat(64);
const SQL_DOSSIER_SHA256 = "98977ae3d01751ac9465619cfac8f60aa422611b3767ceea535e721f6e5f2448";
const SQL_DOSSIER_SHA256_FOR_RECORD_HASH = "b4f7ff2880f818a85a977d386dea684f8ba6b53097e8bf1af2d35e6d7fce12cc";

function samplePassport() {
  return {
    passport_schema: "social-intelligence-lab/evidence-passport/v1",
    passport_id: "SIL-EP-ABCD",
    generated_at: "2026-12-23T12:00:00.000Z",
    report: { name: "Café Growth 💛", configuration: { z: 2, a: 1 } },
    records: [{ value: 12.5, entity: "München", labels: ["one", "two"] }],
    coverage: { records: 1 },
    verification: { manifest_sha256: digest("a"), digitally_signed: false },
    report_version: {
      report_id: "report-1",
      version_number: 1,
      previous_manifest_sha256: null,
      previous_chain_sha256: null,
      history_persisted: true,
      research_dossier_id: "SIL-EP-ABCD",
      research_dossier_sha256: SQL_DOSSIER_SHA256,
      chain_hash_canonicalization: "PostgreSQL jsonb::text UTF-8 SHA-256"
    },
    analyst_review: null
  };
}

test("PostgreSQL JSONB canonicalizer matches the exact SQL Unicode fixture", () => {
  const value = {
    passport_schema: "social-intelligence-lab/evidence-passport/v1",
    passport_id: "SIL-EP-ABCD",
    generated_at: "2026-12-23T12:00:00.000Z",
    report: { name: "Café Growth 💛", configuration: { z: 2, a: 1 } },
    records: [{ value: 12.5, entity: "München", labels: ["one", "two"] }],
    coverage: { records: 1 },
    analyst_review: null,
    verification: { manifest_sha256: digest("a"), digitally_signed: false }
  };
  const expected = '{"report": {"name": "Café Growth 💛", "configuration": {"a": 1, "z": 2}}, "records": [{"value": 12.5, "entity": "München", "labels": ["one", "two"]}], "coverage": {"records": 1}, "passport_id": "SIL-EP-ABCD", "generated_at": "2026-12-23T12:00:00.000Z", "verification": {"manifest_sha256": "'+digest("a")+'", "digitally_signed": false}, "analyst_review": null, "passport_schema": "social-intelligence-lab/evidence-passport/v1"}';
  assert.equal(postgresJsonbText(value), expected);
  assert.equal(sha256(expected), SQL_DOSSIER_SHA256);
});

test("PostgreSQL JSONB numeric output expands exponents and normalizes negative zero", () => {
  const value = JSON.parse('{"large":1e+21,"plain":1,"small":1e-7,"fraction":1.23,"negative_zero":-0}');
  assert.equal(
    postgresJsonbText(value),
    '{"large": 1000000000000000000000, "plain": 1, "small": 0.0000001, "fraction": 1.23, "negative_zero": 0}'
  );
});

test("dossier payload removes only fields appended after the database hash", () => {
  const passport = samplePassport();
  passport.verification.history_chain_sha256 = digest("b");
  passport.verification.history_chain_canonicalization = "PostgreSQL jsonb::text UTF-8 SHA-256";
  const payload = buildEvidencePassportDossierPayload(passport);
  assert.equal(Object.hasOwn(payload, "report_version"), false);
  assert.equal(Object.hasOwn(payload.verification, "history_chain_sha256"), false);
  assert.equal(Object.hasOwn(payload.verification, "history_chain_canonicalization"), false);
  assert.equal(payload.passport_id, passport.passport_id);
  assert.equal(passport.verification.history_chain_sha256, digest("b"), "the source passport is not mutated");
});

test("standalone verifier matches manifest, original dossier and exact v2 receipt digest", async () => {
  const passport = samplePassport();
  passport.verification.manifest_sha256 = sha256(JSON.stringify(passport.records));
  passport.report_version.research_dossier_sha256 = SQL_DOSSIER_SHA256_FOR_RECORD_HASH;
  passport.verification.history_chain_canonicalization = "PostgreSQL jsonb::text UTF-8 SHA-256";
  passport.verification.history_chain_sha256 = "0".repeat(64);
  const receiptPayload = buildEvidencePassportReceiptPayload(passport);
  const receiptHash = sha256(postgresJsonbText(receiptPayload));
  passport.report_version.chain_sha256 = receiptHash;
  passport.verification.history_chain_sha256 = receiptHash;

  const result = await verifyEvidencePassport(passport, async value => sha256(value));
  assert.equal(result.dossier.status, "match", JSON.stringify(result));
  assert.equal(result.receipt.status, "match", JSON.stringify(result));
  assert.equal(result.status, "verified", JSON.stringify(result));
  assert.equal(result.manifest.status, "match");
  assert.equal(result.record_count.status, "match");
  assert.equal(result.dossier.status, "match");
  assert.equal(result.dossier.actual, SQL_DOSSIER_SHA256_FOR_RECORD_HASH);
  assert.equal(result.receipt.status, "match");
});

test("standalone verifier detects a modified original passport body", async () => {
  const passport = samplePassport();
  passport.verification.manifest_sha256 = sha256(JSON.stringify(passport.records));
  const original = sha256(postgresJsonbText(buildEvidencePassportDossierPayload(passport)));
  passport.report_version.research_dossier_sha256 = original;
  passport.report.name = "Edited Café Growth 💛";
  const result = await verifyEvidencePassport(passport, async value => sha256(value));
  assert.equal(result.manifest.status, "match");
  assert.equal(result.dossier.status, "mismatch");
  assert.equal(result.status, "mismatch");
});

test("standalone verifier reports legacy or unsaved dossiers as unavailable, not tampered", async () => {
  const passport = samplePassport();
  passport.verification.manifest_sha256 = sha256(JSON.stringify(passport.records));
  delete passport.report_version;
  const result = await verifyEvidencePassport(passport, async value => sha256(value));
  assert.equal(result.status, "partial");
  assert.equal(result.manifest.status, "match");
  assert.equal(result.dossier.status, "unavailable");

  passport.report_version = { history_persisted: false };
  const unsaved = await verifyEvidencePassport(passport, async value => sha256(value));
  assert.equal(unsaved.dossier.status, "unavailable");
});

test("standalone verifier detects malformed receipt metadata and digest mismatch", async () => {
  const passport = samplePassport();
  passport.verification.manifest_sha256 = sha256(JSON.stringify(passport.records));
  passport.report_version.chain_sha256 = digest("f");
  passport.verification.history_chain_sha256 = digest("f");
  passport.verification.history_chain_canonicalization = "PostgreSQL jsonb::text UTF-8 SHA-256";
  const result = await verifyEvidencePassport(passport, async value => sha256(value));
  assert.equal(result.receipt.status, "mismatch");
  assert.equal(result.status, "mismatch");
});

test("verifier rejects unsupported schemas, malformed hashes and unsupported canonical values", async () => {
  const passport = samplePassport();
  await assert.rejects(verifyEvidencePassport({ ...passport, passport_schema: "unknown" }, async value => sha256(value)), /Unsupported/);
  await assert.rejects(verifyEvidencePassport({ ...passport, verification: { manifest_sha256: "bad" } }, async value => sha256(value)), /valid SHA-256/);
  assert.throws(() => postgresJsonbText({ value: undefined }), /Unsupported value/);
  assert.throws(() => postgresJsonbText({ value: String.fromCharCode(0) }), /NUL/);
});
