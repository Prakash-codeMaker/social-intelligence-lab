import test from "node:test";
import assert from "node:assert/strict";
import {
  parseCompetitorNames,
  buildCompetitorComparisons,
  latestWorkflowReview,
  buildReviewSnapshotManifest,
  reviewStatusForSnapshot,
  validateOutcomeRecord
} from "../../../src/client-workflow.js";

const base = {
  platform: "Instagram",
  metric_key: "post_views",
  metric_unit: "views",
  data_scope: "customer_export",
  collection_method: "native_analytics_export",
  period_start: "2026-12-01",
  period_end: "2026-12-07"
};

test("parses competitors, removes duplicates case-insensitively and enforces limits", () => {
  assert.deepEqual(parseCompetitorNames("Northstar, Acme\n northstar ; Beta"), ["Northstar", "Acme", "Beta"]);
  assert.throws(() => parseCompetitorNames("x,y,z", 2), /maximum/);
  assert.throws(() => parseCompetitorNames("x".repeat(101)), /100 characters/);
});

test("compares competitors only within identical evidence dimensions and dates", () => {
  const rows = [
    { ...base, entity_name: "Client Brand", metric_value: 120 },
    { ...base, entity_name: "Rival One", metric_value: 100 },
    { ...base, entity_name: "Rival One", metric_value: 110 },
    { ...base, entity_name: "Rival Two", metric_value: 90 },
    { ...base, entity_name: "Rival One", platform: "TikTok", metric_value: 400 },
    { ...base, entity_name: "Rival One", metric_unit: "likes", metric_value: 20 },
    { ...base, entity_name: "Rival One", period_end: "2026-12-08", metric_value: 200 },
    { ...base, entity_name: "Other Brand", metric_value: 999 }
  ];
  const result = buildCompetitorComparisons({
    rows, primaryEntityName: "client brand", competitors: ["Rival One", "Rival Two"]
  });
  assert.equal(result.length, 2);
  const rivalOne = result.find(item => item.competitor === "Rival One");
  assert.equal(rivalOne.primaryMean, 120);
  assert.equal(rivalOne.competitorMean, 105);
  assert.equal(rivalOne.primaryRecordCount, 1);
  assert.equal(rivalOne.competitorRecordCount, 2);
  assert.equal(rivalOne.percentDifference, 14.29);
});

test("does not invent comparisons when there is no matched period", () => {
  const rows = [
    { ...base, entity_name: "Client Brand", metric_value: 100 },
    { ...base, entity_name: "Competitor", period_start: "2026-11-24", period_end: "2026-11-30", metric_value: 90 }
  ];
  assert.deepEqual(buildCompetitorComparisons({
    rows, primaryEntityName: "Client Brand", competitors: ["Competitor"]
  }), []);
});

test("latest workflow review is derived from append-only review events", () => {
  const events = [
    { action: "report.analyst.reviewed", occurred_at: "2026-12-01T00:00:00Z", metadata: { decision: "approved" } },
    { action: "report.outcome.recorded", occurred_at: "2026-12-03T00:00:00Z", metadata: { outcome: "achieved" } },
    { action: "report.analyst.reviewed", occurred_at: "2026-12-04T00:00:00Z", metadata: { decision: "changes_requested" } }
  ];
  assert.equal(latestWorkflowReview(events).metadata.decision, "changes_requested");
});

test("validates and normalizes outcome evidence", () => {
  assert.deepEqual(validateOutcomeRecord({
    outcome: "achieved", metric: "Qualified enquiries", baseline: "10", current: "16",
    measuredOn: "2026-12-22", notes: "Measured from the client's CRM export."
  }), {
    outcome: "achieved", metric: "Qualified enquiries", baseline: 10, current: 16,
    measuredOn: "2026-12-22", notes: "Measured from the client's CRM export."
  });
  assert.throws(() => validateOutcomeRecord({
    outcome: "maybe", metric: "Leads", baseline: 1, current: 2, measuredOn: "2026-12-22"
  }), /outcome status/);
  assert.throws(() => validateOutcomeRecord({
    outcome: "achieved", metric: "Leads", baseline: true, current: 2, measuredOn: "2026-12-22"
  }), /non-negative numbers/);
  assert.throws(() => validateOutcomeRecord({
    outcome: "achieved", metric: "Leads", baseline: 1, current: 2, measuredOn: "2026-02-30"
  }), /valid measurement date/);
});

test("never uses synthetic demo observations in competitor comparisons", () => {
  const rows = [
    { ...base, entity_name: "Client Brand", metric_value: 120, data_scope: "synthetic_demo_only" },
    { ...base, entity_name: "Rival One", metric_value: 100, source_reference: "SYNTHETIC-DEMO-NOT-REAL" }
  ];
  assert.deepEqual(buildCompetitorComparisons({
    rows, primaryEntityName: "Client Brand", competitors: ["Rival One"]
  }), []);
});


test("review snapshot manifest is deterministic and covers metric plus provenance fields", () => {
  const first = [
    { record_id: "b", metric_value: 12, source_reference: "export-b", permitted_uses: ["client_reporting", "internal_analysis"] },
    { record_id: "a", metric_value: 7, source_reference: "export-a", permitted_uses: ["internal_analysis"] }
  ];
  const second = [...first].reverse();
  assert.deepEqual(buildReviewSnapshotManifest(first), buildReviewSnapshotManifest(second));
  const changed = first.map(row => ({ ...row }));
  changed[0].metric_value = 13;
  assert.notDeepEqual(buildReviewSnapshotManifest(first), buildReviewSnapshotManifest(changed));
  const rightsChanged = first.map(row => ({ ...row }));
  rightsChanged[0].permitted_uses = ["internal_analysis"];
  assert.notDeepEqual(buildReviewSnapshotManifest(first), buildReviewSnapshotManifest(rightsChanged));
});

test("an analyst approval is valid only for the exact complete dataset snapshot", () => {
  const approved = {
    action: "report.analyst.reviewed",
    occurred_at: "2026-12-22T12:00:00Z",
    metadata: { decision: "approved", dataset_snapshot_sha256: "snapshot-a", partial: false }
  };
  assert.equal(reviewStatusForSnapshot([approved], "snapshot-a").status, "approved");
  assert.equal(reviewStatusForSnapshot([approved], "snapshot-a", { syntheticDemoRows: 1 }).status, "synthetic_data");
  assert.equal(reviewStatusForSnapshot([], "snapshot-a", { syntheticDemoRows: 1 }).status, "synthetic_data");
  assert.equal(reviewStatusForSnapshot([approved], "snapshot-b").status, "stale_review");
  assert.equal(reviewStatusForSnapshot([approved], "snapshot-a", { truncated: true }).status, "incomplete_snapshot");
  assert.equal(reviewStatusForSnapshot([{ ...approved, metadata: { decision: "approved", partial: true, dataset_snapshot_sha256: "snapshot-a" } }], "snapshot-a").status, "incomplete_snapshot");
});

test("a later changes-requested review supersedes an earlier approval", () => {
  const events = [
    { action: "report.analyst.reviewed", occurred_at: "2026-12-21T12:00:00Z", metadata: { decision: "approved", dataset_snapshot_sha256: "snapshot-a" } },
    { action: "report.analyst.reviewed", occurred_at: "2026-12-22T12:00:00Z", metadata: { decision: "changes_requested", dataset_snapshot_sha256: "snapshot-a" } }
  ];
  assert.equal(reviewStatusForSnapshot(events, "snapshot-a").status, "changes_requested");
});
