import test from "node:test";
import assert from "node:assert/strict";
import {
  parseCompetitorNames,
  buildCompetitorComparisons,
  buildEvidenceNetwork,
  latestWorkflowReview,
  buildReviewSnapshotManifest,
  reviewStatusForSnapshot,
  reportDeliveryStatus,
  buildAgencyOnboardingProgress,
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


const pilotReport = {
  report_id: "report-1",
  report_config: { dataset_id: "dataset-1" },
  created_at: "2026-12-20T09:00:00.000Z",
  updated_at: "2026-12-20T09:00:00.000Z"
};
const pilotDataset = {
  dataset_id: "dataset-1",
  created_at: "2026-12-20T09:00:00.000Z",
  updated_at: "2026-12-20T09:00:00.000Z"
};
const pilotSnapshotHash = "a".repeat(64);
const pilotReview = {
  audit_event_id: "review-1",
  action: "report.analyst.reviewed",
  target_type: "saved_report",
  target_id: "report-1",
  occurred_at: "2026-12-22T10:00:00.000Z",
  metadata: {
    decision: "approved",
    partial: false,
    dataset_snapshot_sha256: pilotSnapshotHash
  }
};
const pilotPassport = {
  audit_event_id: "passport-1",
  action: "report.passport.generated",
  target_type: "saved_report",
  target_id: "report-1",
  occurred_at: "2026-12-22T10:05:00.000Z",
  metadata: {
    review_event_id: "review-1",
    review_snapshot_sha256: pilotSnapshotHash,
    record_count: 12,
    partial: false,
    version_number: 1
  }
};

test("report delivery is complete only when the latest approval is linked to a complete generated passport", () => {
  assert.equal(reportDeliveryStatus(pilotReport, [pilotReview, pilotPassport], [], [pilotDataset]), "generated_current");
  assert.equal(reportDeliveryStatus(pilotReport, [pilotReview], [], [pilotDataset]), "awaiting_generation");
  assert.equal(reportDeliveryStatus(pilotReport, [], [], [pilotDataset]), "pending_review");
});

test("a later review decision invalidates an older generated passport for onboarding", () => {
  const changesRequested = {
    ...pilotReview,
    audit_event_id: "review-2",
    occurred_at: "2026-12-22T11:00:00.000Z",
    metadata: { decision: "changes_requested", partial: false }
  };
  assert.equal(reportDeliveryStatus(
    pilotReport, [pilotReview, pilotPassport, changesRequested], [], [pilotDataset]
  ), "changes_requested");
});

test("a generated passport must reference the latest approval event", () => {
  const laterApproval = {
    ...pilotReview,
    audit_event_id: "review-2",
    occurred_at: "2026-12-22T11:10:00.000Z"
  };
  assert.equal(reportDeliveryStatus(
    pilotReport, [pilotReview, pilotPassport, laterApproval], [], [pilotDataset]
  ), "review_changed");
});

test("a generated passport must carry the exact SHA-256 snapshot hash approved by the analyst", () => {
  const mismatchedPassport = {
    ...pilotPassport,
    metadata: { ...pilotPassport.metadata, review_snapshot_sha256: "b".repeat(64) }
  };
  assert.equal(reportDeliveryStatus(
    pilotReport, [pilotReview, mismatchedPassport], [], [pilotDataset]
  ), "snapshot_mismatch");

  const missingHashPassport = {
    ...pilotPassport,
    metadata: { ...pilotPassport.metadata, review_snapshot_sha256: "" }
  };
  assert.equal(reportDeliveryStatus(
    pilotReport, [pilotReview, missingHashPassport], [], [pilotDataset]
  ), "snapshot_mismatch");
});

test("events from a different target type cannot approve or complete a customer report", () => {
  const foreignReview = {
    ...pilotReview,
    target_type: "monitoring_alert",
    audit_event_id: "foreign-review"
  };
  assert.equal(reportDeliveryStatus(
    pilotReport, [foreignReview, pilotPassport], [], [pilotDataset]
  ), "pending_review");
});

test("a generated passport timestamp must follow the approval it references", () => {
  const beforeApproval = {
    ...pilotPassport,
    occurred_at: "2026-12-22T09:55:00.000Z"
  };
  assert.equal(reportDeliveryStatus(
    pilotReport, [pilotReview, beforeApproval], [], [pilotDataset]
  ), "invalid_generation_record");
});

test("a later completed or attempted import makes a previously generated report stale", () => {
  const laterImport = {
    dataset_id: "dataset-1",
    import_status: "completed",
    created_at: "2026-12-22T10:06:00.000Z"
  };
  assert.equal(reportDeliveryStatus(
    pilotReport, [pilotReview, pilotPassport], [laterImport], [pilotDataset]
  ), "evidence_changed");
});

test("a report or dataset edit after generation makes the onboarding delivery step incomplete", () => {
  const editedReport = { ...pilotReport, updated_at: "2026-12-22T10:06:00.000Z" };
  const editedDataset = { ...pilotDataset, updated_at: "2026-12-22T10:06:00.000Z" };
  assert.equal(reportDeliveryStatus(editedReport, [pilotReview, pilotPassport], [], [pilotDataset]), "evidence_changed");
  assert.equal(reportDeliveryStatus(pilotReport, [pilotReview, pilotPassport], [], [editedDataset]), "evidence_changed");
});

test("incomplete or missing source datasets cannot finish onboarding", () => {
  const partialPassport = {
    ...pilotPassport,
    metadata: { ...pilotPassport.metadata, partial: true }
  };
  assert.equal(reportDeliveryStatus(pilotReport, [pilotReview, partialPassport], [], [pilotDataset]), "incomplete");
  assert.equal(reportDeliveryStatus(pilotReport, [pilotReview, pilotPassport], [], []), "source_dataset_missing");
});

test("agency onboarding has five milestones and does not complete at report-brief creation", () => {
  const inputs = {
    clients: [{ client_id: "client-1" }],
    datasets: [pilotDataset],
    imports: [{ dataset_id: "dataset-1", import_status: "completed", created_at: "2026-12-21T10:00:00Z" }],
    reports: [pilotReport],
    reportEvents: [pilotReview]
  };
  const pending = buildAgencyOnboardingProgress(inputs);
  assert.equal(pending.completedCount, 4);
  assert.equal(pending.total, 5);
  assert.equal(pending.percent, 80);
  assert.equal(pending.steps[4].done, false);

  const complete = buildAgencyOnboardingProgress({
    ...inputs,
    reportEvents: [pilotReview, pilotPassport]
  });
  assert.equal(complete.completedCount, 5);
  assert.equal(complete.percent, 100);
  assert.equal(complete.hasCurrentGeneratedReport, true);
});

test("monitoring rules do not count as customer report briefs in onboarding", () => {
  const progress = buildAgencyOnboardingProgress({
    reports: [{ report_id: "monitor-1", report_config: { schema: "sil/monitoring-rule/v1" } }]
  });
  assert.equal(progress.steps[3].done, false);
  assert.equal(progress.steps[4].done, false);
});


test("evidence network contains only observed entity/metric/platform/period combinations", () => {
  const rows = [
    { ...base, entity_type: "brand", entity_key: "northstar", entity_name: "Northstar", metric_value: 10 },
    { ...base, entity_type: "brand", entity_key: "northstar", entity_name: "Northstar", metric_value: 12 },
    { ...base, entity_type: "brand", entity_key: "acme", entity_name: "Acme", metric_value: 8 },
    { ...base, entity_type: "brand", entity_key: "northstar", entity_name: "Northstar", platform: "TikTok", metric_value: 14 },
    { ...base, entity_type: "brand", entity_key: "northstar", entity_name: "Northstar", data_scope: "synthetic_demo_only", metric_value: 999 },
    { ...base, entity_type: "brand", entity_key: "northstar", entity_name: "Northstar", source_reference: "SYNTHETIC-DEMO-NOT-REAL:1", metric_value: 999 },
    { ...base, entity_type: "brand", entity_key: "northstar", entity_name: "Northstar", metric_value: "not-a-number" },
    { ...base, entity_name: "", entity_key: "", metric_value: 5 }
  ];

  const network = buildEvidenceNetwork({ rows });
  assert.equal(network.eligibleRows, 4);
  assert.equal(network.representedRecords, 4);
  assert.equal(network.syntheticRowsExcluded, 2);
  assert.equal(network.invalidMetricRowsExcluded, 1);
  assert.equal(network.incompleteRowsExcluded, 1);
  assert.equal(network.entities.length, 2);
  assert.equal(network.platforms.length, 2);
  assert.ok(network.links.some(link => link.kind === "entity-metric" && link.count === 2));
  assert.ok(network.links.some(link => link.kind === "metric-platform" && link.count === 3));
});

test("evidence network never implies a link that is not present in the normalized rows", () => {
  const network = buildEvidenceNetwork({
    rows: [
      { ...base, entity_name: "Northstar", metric_value: 10 },
      { ...base, entity_name: "Acme", platform: "TikTok", metric_value: 20 }
    ]
  });
  assert.equal(network.links.length, 4);
  const northstarLink = network.links.find(link =>
    link.kind === "entity-metric" &&
    link.source === JSON.stringify(["other", "northstar"])
  );
  assert.ok(northstarLink, "Northstar should link to its observed metric group");
  assert.equal(JSON.parse(northstarLink.target)[4], "instagram");
  const northstarPlatformLink = network.links.find(link =>
    link.kind === "metric-platform" && link.source === northstarLink.target
  );
  assert.equal(northstarPlatformLink?.target, "instagram");
  assert.ok(!network.links.some(link =>
    link.kind === "entity-metric" &&
    link.source === JSON.stringify(["other", "northstar"]) &&
    JSON.parse(link.target)[4] === "tiktok"
  ));
});

test("evidence network validates display limits and reports omitted high-cardinality records", () => {
  assert.throws(() => buildEvidenceNetwork({ rows: [], maxEntities: 0 }), /maxEntities/);
  const rows = Array.from({ length: 4 }, (_, index) => ({
    ...base, entity_name: "Entity " + index, entity_key: "entity-" + index, metric_value: index + 1
  }));
  const network = buildEvidenceNetwork({ rows, maxEntities: 2 });
  assert.equal(network.entities.length, 2);
  assert.equal(network.omittedRecords, 2);
});
