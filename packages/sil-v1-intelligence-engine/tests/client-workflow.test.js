import test from "node:test";
import assert from "node:assert/strict";
import {
  parseCompetitorNames,
  buildCompetitorComparisons,
  buildComparabilityMatrix,
  latestWorkflowReview,
  buildReviewSnapshotManifest,
  reviewStatusForSnapshot,
  buildAnalystReadinessChecklist,
  validateAnalystReadinessAcknowledgements,
  reportDeliveryStatus,
  buildAgencyOnboardingProgress,
  validateOutcomeRecord,
  validateCustomerValueRecord,
  validateGrowthPlan,
  assessGrowthOutcome,
  validateReportPeriod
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

test("comparability matrix reports every checked dimension for an exact matched pair", () => {
  const rows = [
    { ...base, entity_name: "Client Brand", metric_value: 120 },
    { ...base, entity_name: "Rival One", metric_value: 100 }
  ];
  const matrix = buildComparabilityMatrix({
    rows,
    primaryEntityName: "Client Brand",
    competitors: ["Rival One"],
    metricDefinitions: [{ metric_key: "post_views", denominator: "Accounts reached" }],
    requestedPeriod: { start: "2026-12-01", end: "2026-12-31" }
  });
  const pair = matrix.pairs[0];
  assert.equal(matrix.schema, "sil/comparability-matrix/v1");
  assert.equal(pair.status, "match");
  assert.equal(pair.matched_series_count, 1);
  assert.deepEqual(pair.reason_codes, []);
  assert.deepEqual(pair.dimensions.map(item => item.status), Array(7).fill("match"));
  assert.equal(pair.dimensions.find(item => item.key === "denominator").primaryValues[0], "Accounts reached");
});

test("comparability matrix reports all simultaneous mismatches and does not coerce dimensions", () => {
  const rows = [
    { ...base, entity_name: "Client Brand", metric_value: 120 },
    {
      ...base, entity_name: "Rival One", platform: "TikTok", metric_key: "link_clicks",
      metric_unit: "clicks", data_scope: "public_estimate",
      collection_method: "manual_estimate", period_start: "2026-12-08",
      period_end: "2026-12-14", metric_value: 100
    }
  ];
  const matrix = buildComparabilityMatrix({
    rows,
    primaryEntityName: "Client Brand",
    competitors: ["Rival One"],
    metricDefinitions: [
      { metric_key: "post_views", denominator: "Accounts reached" },
      { metric_key: "link_clicks", denominator: "Website sessions" }
    ]
  });
  const pair = matrix.pairs[0];
  assert.equal(pair.status, "blocked");
  assert.equal(pair.matched_series_count, 0);
  for (const code of [
    "COMPARABILITY_PLATFORM_MISMATCH",
    "COMPARABILITY_METRIC_MISMATCH",
    "COMPARABILITY_UNIT_MISMATCH",
    "COMPARABILITY_DATA_SCOPE_MISMATCH",
    "COMPARABILITY_COLLECTION_METHOD_MISMATCH",
    "COMPARABILITY_REPORTING_PERIOD_MISMATCH",
    "COMPARABILITY_DENOMINATOR_MISMATCH",
    "NO_EXACT_MATCHING_SERIES"
  ]) assert.ok(pair.reason_codes.includes(code), code);
  assert.match(pair.next_step, /do not normalize unlike metrics/i);
});

test("missing comparability metadata is never treated as a match", () => {
  const rows = [
    { ...base, entity_name: "Client Brand", metric_value: 120 },
    {
      ...base, entity_name: "Rival One", data_scope: "", collection_method: "",
      period_start: "", metric_value: 100
    }
  ];
  const matrix = buildComparabilityMatrix({
    rows,
    primaryEntityName: "Client Brand",
    competitors: ["Rival One"],
    metricDefinitions: [{ metric_key: "post_views" }]
  });
  const pair = matrix.pairs[0];
  assert.equal(pair.status, "blocked");
  for (const key of ["data_scope", "collection_method", "reporting_period", "denominator"]) {
    assert.equal(pair.dimensions.find(item => item.key === key).status, "missing");
    assert.ok(pair.reason_codes.includes("COMPARABILITY_" +
      pair.dimensions.find(item => item.key === key).code + "_MISSING"));
  }
  assert.equal(pair.matched_series_count, 0);
});

test("comparability matrix distinguishes partial overlap from a full pair match", () => {
  const rows = [
    { ...base, entity_name: "Client Brand", metric_value: 120 },
    { ...base, entity_name: "Client Brand", platform: "TikTok", metric_value: 90 },
    { ...base, entity_name: "Rival One", metric_value: 100 }
  ];
  const matrix = buildComparabilityMatrix({
    rows,
    primaryEntityName: "Client Brand",
    competitors: ["Rival One"],
    metricDefinitions: [{ metric_key: "post_views", denominator: "Accounts reached" }]
  });
  assert.equal(matrix.pairs[0].status, "partial");
  assert.equal(matrix.pairs[0].matched_series_count, 1);
  assert.ok(matrix.pairs[0].reason_codes.includes("COMPARABILITY_PLATFORM_MISMATCH"));
});

test("dimension sets do not hide unmatched measurement-series combinations", () => {
  const rows = [
    { ...base, entity_name: "Client Brand", metric_value: 120 },
    { ...base, entity_name: "Client Brand", platform: "TikTok", metric_key: "link_clicks", metric_unit: "clicks", metric_value: 90 },
    { ...base, entity_name: "Rival One", metric_value: 100 },
    { ...base, entity_name: "Rival One", platform: "Instagram", metric_key: "link_clicks", metric_unit: "clicks", metric_value: 40 },
    { ...base, entity_name: "Rival One", platform: "TikTok", metric_key: "link_clicks", metric_unit: "clicks", metric_value: 30 }
  ];
  const matrix = buildComparabilityMatrix({
    rows,
    primaryEntityName: "Client Brand",
    competitors: ["Rival One"],
    metricDefinitions: [
      { metric_key: "post_views", denominator: "Accounts reached" },
      { metric_key: "link_clicks", denominator: "Website sessions" }
    ]
  });
  const pair = matrix.pairs[0];
  assert.deepEqual(pair.dimensions.map(item => item.status), Array(7).fill("match"));
  assert.equal(pair.matched_series_count, 2);
  assert.equal(pair.status, "partial");
  assert.equal(pair.unmatched_primary_record_count, 0);
  assert.equal(pair.unmatched_comparator_record_count, 1);
  assert.ok(pair.reason_codes.includes("COMPARABILITY_PARTIAL_SERIES_COVERAGE"));
});

test("denominator is marked not assessed when metric definitions are not supplied", () => {
  const rows = [
    { ...base, entity_name: "Client Brand", metric_value: 120 },
    { ...base, entity_name: "Rival One", metric_value: 100 }
  ];
  const matrix = buildComparabilityMatrix({
    rows, primaryEntityName: "Client Brand", competitors: ["Rival One"]
  });
  assert.equal(matrix.pairs[0].dimensions.find(item => item.key === "denominator").status, "not_assessed");
  assert.ok(matrix.pairs[0].reason_codes.includes("COMPARABILITY_DENOMINATOR_NOT_ASSESSED"));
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


test("customer value ledger records measured workflow time, rework and direct client response", () => {
  const value = validateCustomerValueRecord({
    baselineActiveMinutes: "120",
    silActiveMinutes: "85",
    silReviewMinutes: "15",
    measurementMethod: "stopwatch",
    revisionCycles: "2",
    reconciliationCorrections: "4",
    clientUsefulnessSource: "client_direct",
    clientUsefulness: "useful",
    decisionStatus: "experiment_planned",
    repeatIntent: "wants_repeat",
    notes: "Same reporting scope; stopwatch timing."
  });
  assert.deepEqual(value, {
    schema: "sil/customer-value-ledger/v1",
    time: {
      baselineActiveMinutes: 120,
      silActiveMinutes: 85,
      silReviewMinutes: 15,
      measurementMethod: "stopwatch",
      minutesSaved: 35,
      interpretation: "less_or_equal_time"
    },
    revisionCycles: 2,
    reconciliationCorrections: 4,
    clientFeedback: { source: "client_direct", usefulness: "useful" },
    decisionStatus: "experiment_planned",
    repeatIntent: "wants_repeat",
    notes: "Same reporting scope; stopwatch timing."
  });
});

test("customer value ledger preserves negative time results without claiming savings", () => {
  const value = validateCustomerValueRecord({
    baselineActiveMinutes: 60,
    silActiveMinutes: 75,
    measurementMethod: "time_log"
  });
  assert.equal(value.time.minutesSaved, -15);
  assert.equal(value.time.interpretation, "more_time_with_sil");
});

test("customer value ledger is optional and empty defaults create no event payload", () => {
  assert.equal(validateCustomerValueRecord({}), null);
  assert.equal(validateCustomerValueRecord({
    clientUsefulnessSource: "not_collected",
    clientUsefulness: "not_collected",
    decisionStatus: "not_recorded",
    repeatIntent: "not_asked"
  }), null);
});

test("customer value ledger rejects incomplete timing, invalid review time and unmeasured method", () => {
  assert.throws(() => validateCustomerValueRecord({
    baselineActiveMinutes: 60, measurementMethod: "stopwatch"
  }), /both baseline and SIL active minutes/);
  assert.throws(() => validateCustomerValueRecord({
    baselineActiveMinutes: 60, silActiveMinutes: 45
  }), /Choose how workflow time was measured/);
  assert.throws(() => validateCustomerValueRecord({
    baselineActiveMinutes: 60, silActiveMinutes: 45, silReviewMinutes: 50,
    measurementMethod: "time_log"
  }), /cannot exceed total SIL active minutes/);
});

test("customer value ledger rejects inferred client usefulness and invalid counts or enums", () => {
  assert.throws(() => validateCustomerValueRecord({
    clientUsefulnessSource: "not_collected", clientUsefulness: "useful"
  }), /Only direct client feedback/);
  assert.throws(() => validateCustomerValueRecord({ revisionCycles: 1.5 }), /whole number/);
  assert.throws(() => validateCustomerValueRecord({ reconciliationCorrections: 10001 }), /between 0 and 10000/);
  assert.throws(() => validateCustomerValueRecord({ repeatIntent: "yes" }), /valid repeat-use response/);
  assert.throws(() => validateCustomerValueRecord({ notes: "x".repeat(501) }), /500 characters or fewer/);
});

test("analyst readiness checklist distinguishes hard blockers from required human review", () => {
  const row = {
    ...base,
    entity_name: "Northstar",
    metric_value: 120,
    source_reference: "customer-export-2026-12",
    rights_status: "customer_owned",
    permitted_uses: ["workspace_analysis"],
    sample_size: 25,
    raw_content_retained: false
  };
  const checklist = buildAnalystReadinessChecklist({
    rows: [row],
    insights: {
      actions: [{
        priority: "review",
        title: "Some metric keys lack a dictionary match",
        evidence: "One metric is not mapped.",
        nextStep: "Map it to a definition or exclude it from comparison."
      }]
    }
  });
  assert.equal(checklist.canApprove, true);
  assert.equal(checklist.blockerCount, 0);
  assert.deepEqual(checklist.requiredAcknowledgements.map(item => item.key), [
    "client_sharing_authority",
    "evidence_some_metric_keys_lack_a_dictionary_match_1"
  ]);
  assert.match(checklist.requiredAcknowledgements[0].detail, /does not authorize external client-report sharing/);
  assert.match(checklist.requiredAcknowledgements[1].nextStep, /exclude it from comparison/);
});

test("analyst readiness checklist blocks missing, incomplete, synthetic and raw-content evidence", () => {
  const empty = buildAnalystReadinessChecklist({ rows: [] });
  assert.ok(empty.blockers.some(item => item.key === "evidence_missing"));

  const partial = buildAnalystReadinessChecklist({ rows: [{ ...base }], truncated: true });
  assert.ok(partial.blockers.some(item => item.key === "snapshot_incomplete"));

  const synthetic = buildAnalystReadinessChecklist({
    rows: [{ ...base, data_scope: "synthetic_demo_only" }]
  });
  assert.ok(synthetic.blockers.some(item => item.key === "synthetic_data"));

  const rawContent = buildAnalystReadinessChecklist({
    rows: [{ ...base, raw_content_retained: true }]
  });
  assert.ok(rawContent.blockers.some(item => item.key === "raw_content_retained"));
});

test("analyst approval requires every snapshot-specific readiness acknowledgement", () => {
  const checklist = buildAnalystReadinessChecklist({ rows: [{ ...base, metric_value: 10 }] });
  const snapshot = "a".repeat(64);
  assert.throws(
    () => validateAnalystReadinessAcknowledgements(checklist, [], snapshot),
    /client-facing sharing permission/
  );
  assert.throws(
    () => validateAnalystReadinessAcknowledgements({ ...checklist, blockers: [{ title: "Blocked" }] },
      ["client_sharing_authority"], snapshot),
    /Approval is blocked/
  );
  const review = validateAnalystReadinessAcknowledgements(
    checklist, ["client_sharing_authority"], snapshot
  );
  assert.equal(review.schema, "sil/analyst-readiness/v1");
  assert.equal(review.snapshot_sha256, snapshot);
  assert.deepEqual(review.blocker_keys, []);
  assert.deepEqual(review.required_item_keys, ["client_sharing_authority"]);
  assert.deepEqual(review.acknowledged_item_keys, ["client_sharing_authority"]);
});

test("snapshot approval fails closed when the readiness checklist is absent or stale", () => {
  const snapshot = "b".repeat(64);
  const review = {
    action: "report.analyst.reviewed",
    occurred_at: "2026-12-22T12:00:00Z",
    metadata: {
      decision: "approved",
      dataset_snapshot_sha256: snapshot,
      readiness_checklist: {
        schema: "sil/analyst-readiness/v1",
        snapshot_sha256: snapshot,
        blocker_keys: [],
        required_item_keys: ["client_sharing_authority"],
        acknowledged_item_keys: ["client_sharing_authority"]
      }
    }
  };
  const checklist = buildAnalystReadinessChecklist({ rows: [{ ...base, metric_value: 1 }] });
  assert.equal(reviewStatusForSnapshot([review], snapshot, { readiness: checklist }).status, "approved");
  assert.equal(reviewStatusForSnapshot([{
    ...review, metadata: { ...review.metadata, readiness_checklist: undefined }
  }], snapshot, { readiness: checklist }).status, "review_checklist_incomplete");
  assert.equal(reviewStatusForSnapshot([review], snapshot, {
    readiness: buildAnalystReadinessChecklist({ rows: [], insights: {} })
  }).status, "evidence_blocked");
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
    metadata: { decision: "approved", dataset_snapshot_sha256: "snapshot-a", partial: false, readiness_checklist: {
      schema: "sil/analyst-readiness/v1",
      snapshot_sha256: "snapshot-a",
      blocker_keys: [],
      required_item_keys: ["client_sharing_authority"],
      acknowledged_item_keys: ["client_sharing_authority"]
    } }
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
    dataset_snapshot_sha256: pilotSnapshotHash,
    readiness_checklist: {
      schema: "sil/analyst-readiness/v1",
      snapshot_sha256: pilotSnapshotHash,
      blocker_keys: [],
      required_item_keys: ["client_sharing_authority"],
      acknowledged_item_keys: ["client_sharing_authority"]
    }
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
const pilotOutcome = {
  audit_event_id: "outcome-1",
  action: "report.outcome.recorded",
  target_type: "saved_report",
  target_id: "report-1",
  occurred_at: "2026-12-22T10:10:00.000Z",
  metadata: {
    outcome_schema: "sil/client-outcome/v1",
    outcome: "achieved",
    metric: "Qualified enquiries",
    baseline: 10,
    current: 14,
    measuredOn: "2026-12-22",
    measured_on: "2026-12-22",
    notes: "Reported by the client from its CRM.",
    evidence_type: "client_reported_first_party_kpi"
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

test("agency onboarding follows the report through a measured client outcome", () => {
  const inputs = {
    clients: [{ client_id: "client-1" }],
    datasets: [pilotDataset],
    imports: [{ dataset_id: "dataset-1", import_status: "completed", created_at: "2026-12-21T10:00:00Z" }],
    reports: [pilotReport],
    reportEvents: [pilotReview]
  };
  const pending = buildAgencyOnboardingProgress(inputs);
  assert.equal(pending.completedCount, 4);
  assert.equal(pending.total, 6);
  assert.equal(pending.percent, 67);
  assert.equal(pending.steps[4].done, false);
  assert.equal(pending.steps[5].done, false);

  const delivered = buildAgencyOnboardingProgress({
    ...inputs,
    reportEvents: [pilotReview, pilotPassport]
  });
  assert.equal(delivered.completedCount, 5);
  assert.equal(delivered.percent, 83);
  assert.equal(delivered.hasCurrentGeneratedReport, true);
  assert.equal(delivered.hasRecordedClientOutcome, false);

  const closedLoop = buildAgencyOnboardingProgress({
    ...inputs,
    reportEvents: [pilotReview, pilotPassport, pilotOutcome]
  });
  assert.equal(closedLoop.completedCount, 6);
  assert.equal(closedLoop.percent, 100);
  assert.equal(closedLoop.hasCurrentGeneratedReport, true);
  assert.equal(closedLoop.hasRecordedClientOutcome, true);
});

test("onboarding ignores malformed, unrelated or pre-delivery outcome events", () => {
  const inputs = {
    clients: [{ client_id: "client-1" }],
    datasets: [pilotDataset],
    imports: [{ dataset_id: "dataset-1", import_status: "completed", created_at: "2026-12-21T10:00:00Z" }],
    reports: [pilotReport],
    reportEvents: [pilotReview, pilotPassport]
  };
  const invalidEvents = [
    { ...pilotOutcome, metadata: { ...pilotOutcome.metadata, outcome_schema: "unknown/v1" } },
    { ...pilotOutcome, target_type: "monitoring_alert" },
    { ...pilotOutcome, target_id: "another-report" },
    { ...pilotOutcome, occurred_at: "2026-12-22T10:04:00.000Z" },
    { ...pilotOutcome, metadata: { ...pilotOutcome.metadata, measuredOn: "2026-02-30" } }
  ];
  for (const event of invalidEvents) {
    const progress = buildAgencyOnboardingProgress({
      ...inputs,
      reportEvents: [...inputs.reportEvents, event]
    });
    assert.equal(progress.hasRecordedClientOutcome, false);
    assert.equal(progress.steps[5].done, false);
  }
});

test("monitoring rules do not count as customer report briefs in onboarding", () => {
  const progress = buildAgencyOnboardingProgress({
    reports: [{ report_id: "monitor-1", report_config: { schema: "sil/monitoring-rule/v1" } }]
  });
  assert.equal(progress.steps[3].done, false);
  assert.equal(progress.steps[4].done, false);
  assert.equal(progress.steps[5].done, false);
});


test("reporting window requires real dates in chronological order", () => {
  assert.deepEqual(validateReportPeriod("2026-12-01", "2026-12-31"), {
    start: "2026-12-01",
    end: "2026-12-31"
  });
  assert.deepEqual(validateReportPeriod("2024-02-29", "2024-03-01"), {
    start: "2024-02-29",
    end: "2024-03-01"
  });
  assert.throws(() => validateReportPeriod("", "2026-12-31"), /valid reporting start date/i);
  assert.throws(() => validateReportPeriod("2026-02-30", "2026-03-01"), /valid reporting start date/i);
  assert.throws(() => validateReportPeriod("2026-12-31", "2026-12-01"), /cannot precede/i);
});


test("growth plans validate objective, KPI, baseline, action ownership and dates", () => {
  const plan = validateGrowthPlan({
    objective: "improve_conversion",
    metric: "Conversion rate",
    unit: "percent",
    direction: "increase",
    baseline: "4",
    target: "5",
    periodStart: "2026-11-01",
    periodEnd: "2026-11-30",
    evidenceObservation: "The supplied analytics export reports a 4% conversion rate.",
    evidenceInterpretation: "The funnel may be losing qualified visitors.",
    evidenceLimitations: "Tracking completeness has not been independently verified.",
    action: "Test a clearer landing-page call to action.",
    hypothesis: "A clearer call to action may improve conversion.",
    owner: "Growth team",
    status: "proposed",
    dueDate: "2027-01-10",
    reviewDate: "2027-01-20"
  });
  assert.equal(plan.schema, "sil/growth-plan/v1");
  assert.equal(plan.baseline, 4);
  assert.equal(plan.target, 5);
  assert.equal(plan.periodStart, undefined);
  assert.equal(plan.baselinePeriodStart, "2026-11-01");
  assert.equal(plan.status, "proposed");
});

test("growth plans reject invalid objective, KPI direction, baseline and action dates", () => {
  const base = {
    objective: "improve_conversion", metric: "Conversion rate", unit: "percent",
    direction: "increase", baseline: 4, target: 5,
    action: "Test a clearer landing-page call to action.",
    hypothesis: "A clearer call to action may improve conversion.",
    owner: "Growth team", status: "proposed",
    evidenceObservation: "The dataset shows the current KPI baseline.",
    evidenceInterpretation: "The observation may indicate a funnel issue.",
    evidenceLimitations: "The export does not establish source representativeness."
  };
  assert.throws(() => validateGrowthPlan({ ...base, objective: "make_money" }), /business objective/);
  assert.throws(() => validateGrowthPlan({ ...base, direction: "unknown" }), /KPI should increase/);
  assert.throws(() => validateGrowthPlan({ ...base, baseline: true }), /Baseline must/);
  assert.throws(() => validateGrowthPlan({ ...base, periodStart: "2026-11-01" }), /valid reporting start date/);
  assert.throws(() => validateGrowthPlan({ ...base, dueDate: "2027-02-30" }), /valid action due date/);
  assert.throws(() => validateGrowthPlan({ ...base, dueDate: "2027-01-20", reviewDate: "2027-01-10" }), /cannot precede/);
});

test("growth outcome assessment distinguishes percentage points, relative change and target status", () => {
  const result = assessGrowthOutcome({
    baseline: 4, target: 5, direction: "increase"
  }, 4.8);
  assert.deepEqual(result, {
    baseline: 4, current: 4.8, difference: 0.8, relativeChange: 20,
    target: 5, targetReached: false, direction: "increase", movement: "desired"
  });
  const lower = assessGrowthOutcome({
    baseline: 120, target: 90, direction: "decrease"
  }, 85);
  assert.equal(lower.targetReached, true);
  assert.equal(lower.movement, "desired");
  assert.equal(assessGrowthOutcome({ baseline: 0, target: null, direction: "monitor" }, 2).relativeChange, null);
});
