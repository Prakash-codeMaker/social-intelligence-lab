import test from "node:test";
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { verifyEvidenceReviewPack, evidenceReviewPackToCsv } from "../../../src/evidence-review-pack.js";
import { prepareCsvImport } from "../../../src/csv-preflight.js";

async function createPack(overrides = {}) {
  const body = {
    schema_version: "sil.evidence-review-pack/1.0",
    generated_at: "2026-12-24T05:00:00.000Z",
    workflow_status: "awaiting_analyst_review",
    decision: { question: "Which weekly format should we test?", intended_output: "analyst-reviewed client decision brief" },
    assessment: {
      readiness: "Evidence follow-up required",
      rows_read: 2,
      accepted_unique_observations: 1,
      rejected_rows: 0,
      exact_duplicates_excluded: 1,
      conflicting_duplicate_rows_rejected: 0,
      conflicting_duplicate_groups: 0,
      records_with_follow_up: 1,
      potential_comparable_series: 0,
      metadata_coverage: {
        source_references: { present: 1, total: 1 },
        permitted_use_notes: { present: 1, total: 1 },
        data_scope: { present: 1, total: 1 },
        collection_method: { present: 1, total: 1 },
        positive_sample_size: { present: 1, total: 1 }
      },
      issues: []
    },
    normalized_aggregate_observations: [{
      source_record_number: 2,
      entity: "Meridian, Foods",
      metric: "post_views",
      value: 123,
      unit: "views",
      period_start: "2026-11-02",
      period_end: "2026-11-08",
      platform: "Instagram",
      sample_size: 25,
      source_reference: "https://example.test/export/1",
      permitted_uses: "internal_analysis",
      data_scope: "account_total",
      collection_method: "platform_export",
      preflight_status: "accepted",
      metadata_warnings: []
    }],
    record_diagnostics: [{
      source_record_number: 3,
      status: "duplicate",
      issues: [{ code: "EXACT_DUPLICATE", severity: "info", issue: "Exact duplicate excluded", recommended_action: "Remove the repeated row." }]
    }],
    delivery_gate: {
      structural_preflight: "completed",
      analyst_review: "required",
      source_authenticity: "not_verified",
      legal_permission: "not_verified",
      representativeness: "not_assessed",
      client_delivery: "blocked_pending_analyst_review"
    },
    limitations: [
      "A source reference is metadata, not proof of authenticity.",
      "This local package does not record analyst approval."
    ],
    ...overrides
  };
  const digest = Array.from(
    new Uint8Array(await webcrypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(body)))),
    byte => byte.toString(16).padStart(2, "0")
  ).join("");
  return JSON.stringify({
    ...body,
    integrity: {
      algorithm: "SHA-256",
      digest,
      digest_scope: "UTF-8 compact JSON of all package fields before the integrity object was appended"
    }
  });
}

test("verifies a valid SIL review pack checksum and maps only accepted observations", async () => {
  const verified = await verifyEvidenceReviewPack(await createPack(), webcrypto);
  assert.equal(verified.pack.schema_version, "sil.evidence-review-pack/1.0");
  assert.equal(verified.observations.length, 1);
  assert.equal(verified.decisionQuestion, "Which weekly format should we test?");
  assert.equal(verified.recordDiagnostics.length, 1);

  const csv = evidenceReviewPackToCsv(verified);
  assert.match(csv, /"Meridian, Foods"/);
  assert.match(csv, /"platform_export"/);
  assert.match(csv, /"internal_analysis"/);
  assert.doesNotMatch(csv, /Exact duplicate excluded/);
});


test("validates and returns only bounded value-free source diagnostics for analyst review", async () => {
  const verified = await verifyEvidenceReviewPack(await createPack({
    record_diagnostics: [
      {
        source_record_number: 3,
        status: "duplicate",
        raw_value: "must not be surfaced",
        issues: [{
          code: "EXACT_DUPLICATE",
          severity: "info",
          issue: "Exact duplicate excluded",
          recommended_action: "Remove the repeated row.",
          source_value: "must not be surfaced"
        }]
      },
      {
        source_record_number: 4,
        status: "accepted_with_warnings",
        issues: [{
          code: "SOURCE_REFERENCE_MISSING",
          severity: "warning",
          issue: "Source reference is missing",
          recommended_action: "Add a traceable source reference."
        }]
      }
    ]
  }), webcrypto);

  assert.deepEqual(verified.recordDiagnostics, [
    {
      source_record_number: 3,
      status: "duplicate",
      issues: [{
        code: "EXACT_DUPLICATE",
        severity: "info",
        issue: "Exact duplicate excluded",
        recommended_action: "Remove the repeated row."
      }]
    },
    {
      source_record_number: 4,
      status: "accepted_with_warnings",
      issues: [{
        code: "SOURCE_REFERENCE_MISSING",
        severity: "warning",
        issue: "Source reference is missing",
        recommended_action: "Add a traceable source reference."
      }]
    }
  ]);
  assert.doesNotMatch(JSON.stringify(verified.recordDiagnostics), /must not be surfaced/);
});

test("rejects malformed, repeated or excessive source diagnostics", async () => {
  const invalidSets = [
    [{ source_record_number: 3, status: "approved", issues: [{ code: "X", severity: "info", issue: "x", recommended_action: "y" }] }],
    [{ source_record_number: 3, status: "duplicate", issues: [{ code: "X", severity: "critical", issue: "x", recommended_action: "y" }] }],
    [
      { source_record_number: 3, status: "duplicate", issues: [{ code: "X", severity: "info", issue: "x", recommended_action: "y" }] },
      { source_record_number: 3, status: "rejected", issues: [{ code: "Y", severity: "error", issue: "z", recommended_action: "fix" }] }
    ]
  ];
  for (const diagnostics of invalidSets) {
    await assert.rejects(verifyEvidenceReviewPack(await createPack({ record_diagnostics: diagnostics }), webcrypto));
  }
  await assert.rejects(
    verifyEvidenceReviewPack(await createPack({
      record_diagnostics: Array.from({ length: 5001 }, (_, index) => ({
        source_record_number: index + 2,
        status: "duplicate",
        issues: [{ code: "EXACT_DUPLICATE", severity: "info", issue: "Duplicate", recommended_action: "Remove it." }]
      }))
    }), webcrypto),
    /up to 5,000/
  );
});

test("rejects a modified handoff body when the digest no longer matches", async () => {
  const pack = JSON.parse(await createPack());
  pack.decision.question = "A changed decision";
  await assert.rejects(
    verifyEvidenceReviewPack(JSON.stringify(pack), webcrypto),
    /checksum does not match/
  );
});

test("rejects synthetic, unaccepted or malformed observations even with a recomputed digest", async () => {
  const base = JSON.parse(await createPack());
  for (const patch of [
    { normalized_aggregate_observations: [{ ...base.normalized_aggregate_observations[0], data_scope: "synthetic_demo_only" }] },
    { normalized_aggregate_observations: [{ ...base.normalized_aggregate_observations[0], preflight_status: "rejected" }] },
    { normalized_aggregate_observations: [{ ...base.normalized_aggregate_observations[0], value: "123" }] }
  ]) {
    await assert.rejects(verifyEvidenceReviewPack(await createPack(patch), webcrypto));
  }
});

test("rejects duplicate source record numbers, missing delivery blocks and unsupported versions", async () => {
  const base = JSON.parse(await createPack());
  const row = base.normalized_aggregate_observations[0];
  await assert.rejects(
    verifyEvidenceReviewPack(await createPack({
      assessment: { ...base.assessment, accepted_unique_observations: 2 },
      normalized_aggregate_observations: [row, { ...row }]
    }), webcrypto),
    /repeats a source record number/
  );
  await assert.rejects(
    verifyEvidenceReviewPack(await createPack({ delivery_gate: { analyst_review: "not required", client_delivery: "approved" } }), webcrypto),
    /analyst-review and delivery blocks/
  );
  await assert.rejects(
    verifyEvidenceReviewPack(await createPack({ schema_version: "unknown/2.0" }), webcrypto),
    /not a supported SIL/
  );
});

test("rejects oversized or invalid JSON handoffs", async () => {
  await assert.rejects(verifyEvidenceReviewPack("{"), /not valid JSON/);
  await assert.rejects(verifyEvidenceReviewPack("x".repeat(5 * 1024 * 1024 + 1)), /limited to 5 MB/);
});

test("revalidates the mapped handoff against the active workspace metric dictionary", async () => {
  const verified = await verifyEvidenceReviewPack(await createPack(), webcrypto);
  const csv = evidenceReviewPackToCsv(verified);
  const result = await prepareCsvImport(csv, { dataset_id: "dataset-a", client_id: "client-a" }, {
    metrics: [{ metric_key: "post_views", unit_family: "count" }],
    organization: { org_id: "org-a" },
    workspace: { workspace_id: "workspace-a" }
  });
  assert.equal(result.prepared.length, 1);
  assert.equal(result.errors.length, 0);
  assert.equal(result.prepared[0].collection_method, "platform_export");
  assert.equal(result.prepared[0].quality_flags.source_record_number, 2);
  assert.equal(result.prepared[0].quality_flags.source_permitted_uses_note, "internal_analysis");
  assert.deepEqual(result.prepared[0].permitted_uses, ["workspace_analysis"]);
  assert.equal(result.prepared[0].rights_status, "customer_owned");
});
