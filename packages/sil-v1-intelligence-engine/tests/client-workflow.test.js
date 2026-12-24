import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import {
  parseCompetitorNames,
  evaluateReportHistoryLinks,
  buildReportHistoryCursorFilter,
  buildReportReceiptCanonicalText,
  verifyReportHistoryReceiptDigests,
  assertWorkspaceContextMatches,
  chunkUniqueIds,
  findMissingIds,
  buildCompetitorComparisons,
  buildEvidenceNetwork,
  buildEligibleMonthlyBuckets,
  assessRecordUseEligibility,
  summarizeRecordUseEligibility,
  normalizeSourceGeography,
  buildGeographicCoverage,
  latestWorkflowReview,
  buildReviewSnapshotManifest,
  reviewStatusForSnapshot,
  reportDeliveryStatus,
  buildAgencyOnboardingProgress,
  validateOutcomeRecord
} from "../../../src/client-workflow.js";

const root = new URL("../../../", import.meta.url);
const read = path => readFile(new URL(path, root), "utf8");

const base = {
  platform: "Instagram",
  metric_key: "post_views",
  metric_unit: "views",
  data_scope: "customer_export",
  collection_method: "native_analytics_export",
  period_start: "2026-12-01",
  period_end: "2026-12-07",
  rights_status: "authorized",
  permitted_uses: ["workspace_analysis"],
  raw_content_retained: false,
  expires_at: null
};

test("chunks unique non-empty IDs into bounded, deterministic batches", () => {
  const ids = Array.from({ length: 205 }, (_, index) => "import-" + String(index).padStart(3, "0"));
  const chunks = chunkUniqueIds([...ids, ...ids.slice(0, 10), null, undefined, "  "], 100);
  assert.deepEqual(chunks.map(chunk => chunk.length), [100, 100, 5]);
  assert.deepEqual(chunks.flat(), ids);
  assert.equal(new Set(chunks.flat()).size, 205);
  assert.deepEqual(chunkUniqueIds([], 100), []);
  assert.throws(() => chunkUniqueIds(ids, 0), /chunkSize must be an integer between 1 and 100/);
  assert.throws(() => chunkUniqueIds(ids, 101), /chunkSize must be an integer between 1 and 100/);
});

test("reports unresolved import IDs so Passport creation can fail closed", () => {
  assert.deepEqual(
    findMissingIds(["import-a", "import-b", "import-a", null, " "], ["import-a"]),
    ["import-b"]
  );
  assert.deepEqual(findMissingIds(["import-a"], [" import-a "]), []);
  assert.deepEqual(findMissingIds([], []), []);
  assert.throws(() => findMissingIds("import-a", []), /must be arrays/);
});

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

const validGeoCsvRow = {
  geo_country_code: "IN", geo_country_name: "India", geo_admin1_name: "Maharashtra",
  geo_admin1_code: "MH", geo_locality_name: "Pune", geo_latitude: "18.520", geo_longitude: "73.856",
  geo_precision: "locality_centroid", geo_source_type: "customer_export",
  geo_source_reference: "customer-export:regions-2026-12.csv#row-14",
  geo_observed_at: "2026-12-20T10:30:00Z", geo_usage_permission: "workspace_analysis"
};

test("normalizes explicit source geography as a declared, unverified centroid", () => {
  const result = normalizeSourceGeography(validGeoCsvRow);
  assert.deepEqual(result.problems, []);
  assert.equal(result.geography.schema, "sil/geography/v1");
  assert.equal(result.geography.country_code, "IN");
  assert.equal(result.geography.latitude, 18.52);
  assert.equal(result.geography.longitude, 73.856);
  assert.equal(result.geography.coordinate_reference_system, "WGS84");
  assert.equal(result.geography.precision, "locality_centroid");
  assert.equal(result.geography.source_assertion, "customer_declared");
  assert.equal(result.geography.independently_verified, false);
});

test("source geography requires provenance, paired coordinates and centroid precision", () => {
  const missingSource = normalizeSourceGeography({ ...validGeoCsvRow, geo_source_reference: "" });
  assert.ok(missingSource.problems.some(message => /geo_source_reference is required/.test(message)));
  const loneLatitude = normalizeSourceGeography({ ...validGeoCsvRow, geo_longitude: "" });
  assert.ok(loneLatitude.problems.some(message => /must be supplied together/.test(message)));
  const noPrecision = normalizeSourceGeography({ ...validGeoCsvRow, geo_precision: "" });
  assert.ok(noPrecision.problems.some(message => /coordinates require/.test(message)));
});

test("source geography rejects invalid coordinate ranges and excess precision", () => {
  const tooFar = normalizeSourceGeography({ ...validGeoCsvRow, geo_latitude: "91.0" });
  assert.ok(tooFar.problems.some(message => /between -90 and 90/.test(message)));
  const overPrecise = normalizeSourceGeography({ ...validGeoCsvRow, geo_longitude: "73.8561" });
  assert.ok(overPrecise.problems.some(message => /no more than 3 decimal places/.test(message)));
});

test("geographic coverage maps only explicit, permitted, non-synthetic centroids", () => {
  const geo = normalizeSourceGeography(validGeoCsvRow).geography;
  const rows = [
    { ...base, entity_name: "Brand A", metric_value: 10, dimensions: { geography: geo }, permitted_uses: ["workspace_analysis"], rights_status: "customer_owned" },
    { ...base, entity_name: "Brand B", metric_value: 12, dimensions: { geography: geo }, permitted_uses: ["workspace_analysis"], rights_status: "customer_owned" },
    { ...base, entity_name: "Brand C", metric_value: 15, dimensions: { geography: { ...geo, usage_permission: "none" } }, permitted_uses: ["workspace_analysis"], rights_status: "customer_owned" },
    { ...base, entity_name: "Brand D", metric_value: 18, dimensions: { geography: geo }, permitted_uses: ["workspace_analysis"], rights_status: "restricted" },
    { ...base, entity_name: "Brand E", metric_value: 99, data_scope: "synthetic_demo_only", dimensions: { geography: geo }, permitted_uses: ["workspace_analysis"], rights_status: "customer_owned" },
    { ...base, entity_name: "Brand F", metric_value: 20, dimensions: { geography: { ...geo, latitude: 200 } }, permitted_uses: ["workspace_analysis"], rights_status: "customer_owned" }
  ];
  const result = buildGeographicCoverage(rows, { purpose: "workspace_analysis" });
  assert.equal(result.rows_with_geography, 5);
  assert.equal(result.map_eligible_rows, 2);
  assert.equal(result.unique_points, 1);
  assert.equal(result.points[0].record_count, 2);
  assert.equal(result.permission_denied_rows, 2);
  assert.equal(result.synthetic_rows_excluded, 1);
  assert.equal(result.invalid_geography_rows, 1);
  assert.equal(result.map_available, true);
});

test("geographic coverage enforces client reporting permission and rights status", () => {
  const geo = normalizeSourceGeography({ ...validGeoCsvRow, geo_usage_permission: "client_reporting" }).geography;
  const allowed = { ...base, dimensions: { geography: geo }, permitted_uses: ["workspace_analysis", "client_reporting"], rights_status: "customer_owned" };
  const researchOnly = { ...base, dimensions: { geography: geo }, permitted_uses: ["workspace_analysis", "client_reporting"], rights_status: "research_only" };
  const workspaceOnly = { ...base, dimensions: { geography: { ...geo, usage_permission: "workspace_analysis" } }, permitted_uses: ["workspace_analysis"], rights_status: "customer_owned" };
  const result = buildGeographicCoverage([allowed, researchOnly, workspaceOnly], { purpose: "client_reporting" });
  assert.equal(result.map_eligible_rows, 1);
  assert.equal(result.permission_denied_rows, 2);
});

test("country-only source geography is retained but not mapped", () => {
  const geo = normalizeSourceGeography({
    geo_country_code: "NZ", geo_country_name: "New Zealand",
    geo_source_type: "licensed_dataset", geo_source_reference: "license://region-table/42",
    geo_observed_at: "2026-12-01", geo_usage_permission: "workspace_analysis"
  }).geography;
  const result = buildGeographicCoverage([{ ...base, dimensions: { geography: geo }, permitted_uses: ["workspace_analysis"], rights_status: "authorized" }]);
  assert.equal(result.rows_with_geography, 1);
  assert.equal(result.rows_without_coordinates, 1);
  assert.equal(result.unique_countries, 1);
  assert.deepEqual(result.countries.map(country => [country.country_code, country.record_count]), [["NZ", 1]]);
  assert.equal(result.unique_points, 0);
  assert.equal(result.map_available, false);
});


test("record-use eligibility requires known rights, explicit purpose and live retention", () => {
  const asOf = "2026-12-23T12:00:00.000Z";
  const allowed = { ...base, rights_status: "authorized", permitted_uses: ["workspace_analysis"] };
  assert.deepEqual(assessRecordUseEligibility(allowed, { purpose: "workspace_analysis", asOf }), { eligible: true, reason: null });
  assert.equal(assessRecordUseEligibility({ ...allowed, rights_status: "" }, { asOf }).reason, "rights_status_unknown");
  assert.equal(assessRecordUseEligibility({ ...allowed, rights_status: "unknown" }, { asOf }).reason, "rights_status_unknown");
  assert.equal(assessRecordUseEligibility({ ...allowed, rights_status: "restricted" }, { asOf }).reason, "restricted");
  assert.equal(assessRecordUseEligibility({ ...allowed, permitted_uses: [] }, { asOf }).reason, "permitted_use_missing");
  assert.equal(assessRecordUseEligibility({ ...allowed, rights_status: "research_only" }, { purpose: "client_reporting", asOf }).reason, "research_only");
  assert.equal(assessRecordUseEligibility({ ...allowed, raw_content_retained: true }, { asOf }).reason, "raw_content_retained");
  assert.equal(assessRecordUseEligibility({ ...allowed, raw_content_retained: undefined }, { asOf }).reason, "raw_content_status_unknown");
  assert.equal(assessRecordUseEligibility({ ...allowed, expires_at: "not-a-date" }, { asOf }).reason, "invalid_expiry");
  assert.equal(assessRecordUseEligibility({ ...allowed, expires_at: "2026-12-23T12:00:00.000Z" }, { asOf }).reason, "expired");
  assert.equal(assessRecordUseEligibility({ ...allowed, expires_at: "2026-12-23T12:00:01.000Z" }, { asOf }).eligible, true);
  assert.equal(assessRecordUseEligibility({ ...allowed, data_scope: "synthetic_demo_only" }, { asOf }).reason, "synthetic_demo");

  const summary = summarizeRecordUseEligibility([
    allowed,
    { ...allowed, rights_status: "restricted" },
    { ...allowed, permitted_uses: [] }
  ], { purpose: "workspace_analysis", asOf });
  assert.equal(summary.total_rows, 3);
  assert.equal(summary.eligible_rows, 1);
  assert.equal(summary.withheld_rows, 2);
  assert.deepEqual(summary.reasons, { permitted_use_missing: 1, restricted: 1 });
  assert.throws(() => assessRecordUseEligibility(allowed, { purpose: "client_delivery", asOf }), /purpose/);
  assert.throws(() => summarizeRecordUseEligibility({}, { asOf }), /array/);
  assert.throws(() => summarizeRecordUseEligibility([], { purpose: "public", asOf }), /purpose/);
});

test("evidence network excludes restricted, expired and otherwise unpermitted records", () => {
  const rows = [
    { ...base, entity_name: "Allowed", metric_value: 10 },
    { ...base, entity_name: "Research only", metric_value: 11, rights_status: "research_only" },
    { ...base, entity_name: "Restricted", metric_value: 12, rights_status: "restricted" },
    { ...base, entity_name: "Missing use", metric_value: 13, permitted_uses: [] },
    { ...base, entity_name: "Raw content", metric_value: 14, raw_content_retained: true },
    { ...base, entity_name: "Expired", metric_value: 15, expires_at: "2026-12-23T11:59:59.000Z" }
  ];
  const network = buildEvidenceNetwork({ rows, asOf: "2026-12-23T12:00:00.000Z" });
  assert.equal(network.eligibleRows, 2);
  assert.equal(network.policyExcludedRows, 4);
  assert.equal(network.policyExclusionReasons.expired, 1);
  assert.equal(network.policyExclusionReasons.permitted_use_missing, 1);
  assert.equal(network.policyExclusionReasons.raw_content_retained, 1);
  assert.equal(network.policyExclusionReasons.restricted, 1);
  assert.equal(network.syntheticRowsExcluded, 0);
});

test("geographic workspace maps require a positive rights allowlist and reject retained raw content", () => {
  const geo = normalizeSourceGeography(validGeoCsvRow).geography;
  const rows = [
    { ...base, entity_name: "Authorized", dimensions: { geography: geo } },
    { ...base, entity_name: "Owned", rights_status: "customer_owned", dimensions: { geography: geo } },
    { ...base, entity_name: "Research", rights_status: "research_only", dimensions: { geography: geo } },
    { ...base, entity_name: "Missing", rights_status: "", dimensions: { geography: geo } },
    { ...base, entity_name: "Unknown", rights_status: "unverified", dimensions: { geography: geo } },
    { ...base, entity_name: "Retained", raw_content_retained: true, dimensions: { geography: geo } },
    { ...base, entity_name: "Restricted", rights_status: "restricted", dimensions: { geography: geo } }
  ];
  const result = buildGeographicCoverage(rows, { purpose: "workspace_analysis", asOf: "2026-12-23T12:00:00Z" });
  assert.equal(result.map_eligible_rows, 3);
  assert.equal(result.permission_denied_rows, 4);
  assert.equal(result.unique_points, 1);
});


test("monthly trend buckets include only purpose-eligible records and exact comparable dimensions", () => {
  const rows = [
    { ...base, period_start: "2026-12-01", metric_value: 10 },
    { ...base, period_start: "2027-01-01", metric_value: 20 },
    { ...base, period_start: "2027-01-15", metric_value: 30 },
    { ...base, period_start: "2027-02-01", metric_value: 999, rights_status: "restricted" },
    { ...base, period_start: "2027-02-01", metric_value: 888, permitted_uses: [] },
    { ...base, period_start: "2027-02-01", metric_value: 777, raw_content_retained: true },
    { ...base, period_start: "2027-02-01", metric_value: 666, expires_at: "2027-02-01T00:00:00Z" },
    { ...base, period_start: "2027-02-01", metric_value: 555, rights_status: "research_only" }
  ];
  const workspace = buildEligibleMonthlyBuckets(rows, { purpose: "workspace_analysis", asOf: "2027-02-01T00:00:00Z" });
  assert.deepEqual(workspace.map(bucket => [bucket.month, bucket.count, bucket.sum]), [
    ["2026-12", 1, 10], ["2027-01", 2, 50], ["2027-02", 1, 555]
  ]);
  const clientRows = rows.map((row, index) => ({
    ...row,
    permitted_uses: index === 4
      ? ["workspace_analysis"]
      : ["workspace_analysis", "client_reporting"]
  }));
  const client = buildEligibleMonthlyBuckets(clientRows, {
    purpose: "client_reporting",
    asOf: "2027-02-01T00:00:00Z"
  });
  assert.deepEqual(client.map(bucket => [bucket.month, bucket.count, bucket.sum]), [
    ["2026-12", 1, 10], ["2027-01", 2, 50]
  ]);
  assert.throws(() => buildEligibleMonthlyBuckets({}, { asOf: "2027-01-01" }), /array/);
  assert.throws(() => buildEligibleMonthlyBuckets(rows, { purpose: "public", asOf: "2027-01-01" }), /purpose/);
});

test("geography is part of the deterministic snapshot manifest", () => {
  const geo = normalizeSourceGeography(validGeoCsvRow).geography;
  const first = [{ record_id: "geo-1", metric_value: 10, dimensions: { geography: geo, extra: { z: 2, a: 1 } } }];
  const reordered = [{ record_id: "geo-1", metric_value: 10, dimensions: { extra: { a: 1, z: 2 }, geography: { ...geo } } }];
  assert.deepEqual(buildReviewSnapshotManifest(first), buildReviewSnapshotManifest(reordered));
  const changed = [{ ...first[0], dimensions: { geography: { ...geo, latitude: 18.521 }, extra: { z: 2, a: 1 } } }];
  assert.notDeepEqual(buildReviewSnapshotManifest(first), buildReviewSnapshotManifest(changed));
});

test("review snapshot manifest binds record rights, sharing, retention and expiry metadata", () => {
  const record = {
    ...base,
    record_id: "rights-bound-record",
    record_fingerprint: "rights-bound-fingerprint",
    rights_status: "authorized",
    permitted_uses: ["workspace_analysis", "client_reporting"],
    license_reference: "license:source-one",
    source_reference: "exports/source-one.csv#row-7",
    raw_content_retained: false,
    expires_at: "2027-12-31T00:00:00.000Z"
  };
  const baseline = buildReviewSnapshotManifest([record]);
  for (const [field, value] of [
    ["rights_status", "restricted"],
    ["permitted_uses", ["workspace_analysis"]],
    ["license_reference", "license:source-two"],
    ["source_reference", "exports/source-two.csv#row-7"],
    ["raw_content_retained", true],
    ["expires_at", "2027-06-30T00:00:00.000Z"]
  ]) {
    assert.notDeepEqual(
      buildReviewSnapshotManifest([{ ...record, [field]: value }]),
      baseline,
      field + " must invalidate an earlier analyst approval"
    );
  }
});

test("geographic coverage fails closed for expired or malformed expiry timestamps", () => {
  const geo = normalizeSourceGeography(validGeoCsvRow).geography;
  const permitted = {
    ...base,
    dimensions: { geography: geo },
    permitted_uses: ["workspace_analysis"],
    rights_status: "customer_owned"
  };
  const asOf = "2026-12-23T12:00:00.000Z";
  const rows = [
    { ...permitted, record_id: "already-expired", expires_at: "2026-12-23T11:59:59.000Z" },
    { ...permitted, record_id: "expires-now", expires_at: "2026-12-23T12:00:00.000Z" },
    { ...permitted, record_id: "invalid-expiry", expires_at: "not-a-date" },
    { ...permitted, record_id: "valid-future-expiry", expires_at: "2026-12-23T12:00:01.000Z" },
    { ...permitted, record_id: "expired-rights-status", rights_status: "expired", expires_at: "2026-12-24T12:00:00.000Z" },
    { ...permitted, record_id: "no-expiry" }
  ];

  const result = buildGeographicCoverage(rows, { purpose: "workspace_analysis", asOf });
  assert.equal(result.map_eligible_rows, 2);
  assert.equal(result.permission_denied_rows, 4);
  assert.equal(result.expired_rows_excluded, 4);
  assert.equal(result.points.reduce((sum, point) => sum + point.record_count, 0), 2);
  assert.throws(() => buildGeographicCoverage([], { asOf: "not-a-date" }), /asOf/);
});


test("workspace action guard rejects organization, workspace and user changes", () => {
  const expected = { orgId: "org-a", workspaceId: "workspace-a", userId: "user-a" };
  assert.equal(assertWorkspaceContextMatches(expected, { ...expected }), true);
  for (const changed of [
    { ...expected, orgId: "org-b" },
    { ...expected, workspaceId: "workspace-b" },
    { ...expected, userId: "user-b" },
    { ...expected, workspaceId: "" },
    null
  ]) {
    assert.throws(
      () => assertWorkspaceContextMatches(expected, changed),
      /active workspace changed/
    );
  }
  assert.throws(
    () => assertWorkspaceContextMatches({ orgId: "org-a", workspaceId: "", userId: "user-a" }, expected),
    /active workspace changed/
  );
});

test("record-use expiry parsing rejects impossible calendar dates and clock values", () => {
  const allowed = { ...base, entity_name: "Expiry edge", metric_value: 1 };
  const asOf = "2026-01-01T00:00:00.000Z";
  for (const expires_at of [
    "2026-02-29",
    "0100-02-29T00:00:00Z",
    "2026-02-31T00:00:00Z",
    "2026-12-23T24:00:00Z",
    "2026-12-23T12:60:00Z",
    "2026-12-23T12:00:60Z",
    "2026-12-23T12:00:00+14:30",
    "2026-12-23T12:00:00"
  ]) {
    assert.equal(
      assessRecordUseEligibility({ ...allowed, expires_at }, { asOf }).reason,
      "invalid_expiry",
      expires_at + " must fail closed"
    );
  }
  assert.equal(
    assessRecordUseEligibility({ ...allowed, expires_at: "2026-02-28" }, { asOf }).eligible,
    true
  );
  assert.equal(
    assessRecordUseEligibility({ ...allowed, expires_at: "2026-12-23T12:00:00+05:30" }, { asOf }).eligible,
    true
  );
  assert.equal(
    assessRecordUseEligibility(
      { ...allowed, expires_at: "0400-02-29T00:00:00Z" },
      { asOf: "0001-01-01T00:00:00.000Z" }
    ).eligible,
    true,
    "year 0400 is a Gregorian leap year"
  );
});


const HISTORY_V2 = "social-intelligence-lab/report-version/v2";
const digest = char => char.repeat(64);
function historyEvent(version, {
  schema = HISTORY_V2,
  manifest = digest(String(version).padStart(1, "0").slice(-1)),
  chain = digest(String.fromCharCode(96 + version)),
  previousManifest = version > 1 ? digest(String(version - 1)) : null,
  previousChain = version > 1 ? digest(String.fromCharCode(95 + version)) : null
} = {}) {
  return {
    audit_event_id: "event-" + version,
    metadata: {
      history_schema: schema,
      version_number: version,
      manifest_sha256: manifest,
      chain_sha256: chain,
      previous_manifest_sha256: previousManifest,
      previous_chain_sha256: previousChain,
      research_dossier_id: "passport-" + version,
      research_dossier_sha256: digest("d"),
      chain_hash_canonicalization: "PostgreSQL jsonb::text UTF-8 SHA-256",
      version_lock_strategy: "database_advisory_xact_lock"
    }
  };
}

test("report history identifies a complete v2 chain linked back to genesis", () => {
  const v1 = historyEvent(1, { manifest: digest("a"), chain: digest("b") });
  const v2 = historyEvent(2, {
    manifest: digest("c"), chain: digest("d"),
    previousManifest: digest("a"), previousChain: digest("b")
  });
  const result = evaluateReportHistoryLinks([v2, v1]);
  assert.equal(result.status, "linked");
  assert.deepEqual(result.checked_versions, [2, 1]);
  assert.deepEqual(result.reason_codes, []);
});

test("report history detects a predecessor receipt digest mismatch", () => {
  const v1 = historyEvent(1, { manifest: digest("a"), chain: digest("b") });
  const v2 = historyEvent(2, {
    manifest: digest("c"), chain: digest("d"),
    previousManifest: digest("a"), previousChain: digest("e")
  });
  const result = evaluateReportHistoryLinks([v2, v1]);
  assert.equal(result.status, "broken");
  assert.ok(result.reason_codes.includes("previous-chain-link-mismatch"));
});

test("report history treats missing versions, legacy boundaries and full windows as incomplete", () => {
  const v3 = historyEvent(3);
  const v1 = historyEvent(1, { schema: "social-intelligence-lab/report-version/v1", manifest: digest("a"), chain: "" });
  const gap = evaluateReportHistoryLinks([v3, v1]);
  assert.equal(gap.status, "incomplete");
  assert.ok(gap.reason_codes.includes("missing-intermediate-version"));
  assert.ok(gap.reason_codes.includes("legacy-or-unsupported-schema"));

  const completeLooking = [historyEvent(2, {
    manifest: digest("c"), chain: digest("d"), previousManifest: digest("a"), previousChain: digest("b")
  }), historyEvent(1, { manifest: digest("a"), chain: digest("b") })];
  assert.equal(evaluateReportHistoryLinks(completeLooking, { hasMore: true }).status, "incomplete");
  assert.equal(evaluateReportHistoryLinks(completeLooking).status, "linked");
});

test("report history rejects malformed v2 receipts and duplicate version numbers", () => {
  const malformed = historyEvent(1, { manifest: "not-a-sha", chain: digest("b") });
  assert.equal(evaluateReportHistoryLinks([malformed]).status, "broken");
  assert.equal(evaluateReportHistoryLinks([historyEvent(1), historyEvent(1)]).reason_codes[0], "duplicate-version-number");
  assert.equal(evaluateReportHistoryLinks([]).status, "empty");
  assert.throws(() => evaluateReportHistoryLinks({}), /must be an array/);
});

test("Agency Desk displays report-history link status and sorts rows by allocated version", async () => {
  const [agency, preview] = await Promise.all([
    read("src/agency.js"),
    read("agency-preview/agency.js")
  ]);
  assert.equal(agency, preview);
  assert.match(agency, /evaluateReportHistoryLinks\(events,\{hasMore\}\)/);
  assert.match(agency, /CHAIN LINKS MATCH/);
  assert.match(agency, /CHAIN LINK MISMATCH/);
  assert.match(agency, /CHAIN INCOMPLETE/);
  assert.match(agency, /REPORT_HISTORY_PAGE_SIZE\+1/);
  assert.match(agency, /request=request\.or\(buildReportHistoryCursorFilter\(cursor\)\)/);
  assert.match(agency, /data-action="load-older-report-history"/);
  assert.match(agency, /order\("audit_event_id",\{ascending:false\}\)/);
  assert.match(agency, /if\(name==="load-older-report-history"\)loadOlderReportHistory\(\)/);
  assert.match(agency, /function navTo\(tab\) \{\s*activeReportHistory=null;reportHistoryLoadSequence\+\+/);
  assert.match(agency, /Number\(b\.metadata\?\.version_number\|\|0\)-Number\(a\.metadata\?\.version_number\|\|0\)/);
  assert.match(agency, /verifyReportHistoryReceiptDigests\(history\.events,sha256\)/);
  assert.match(agency, /RECEIPT DIGEST MISMATCH/);
  assert.match(agency, /Digest recomputation/);
  assert.match(agency, /The Evidence Passport dossier digest cannot be recomputed/);
});


test("report history cursor uses a stable timestamp and UUID tie-breaker", () => {
  const cursor = {
    occurred_at: "2026-12-23T16:55:25.123456+00:00",
    audit_event_id: "123e4567-e89b-42d3-a456-426614174000"
  };
  assert.equal(
    buildReportHistoryCursorFilter(cursor),
    "occurred_at.lt.2026-12-23T16:55:25.123456+00:00,and(occurred_at.eq.2026-12-23T16:55:25.123456+00:00,audit_event_id.lt.123e4567-e89b-42d3-a456-426614174000)"
  );
  assert.equal(buildReportHistoryCursorFilter(null), null);
  assert.throws(() => buildReportHistoryCursorFilter({
    occurred_at: "2026-12-23T00:00:00Z),or(id.eq.anything",
    audit_event_id: cursor.audit_event_id
  }), /database timestamp and UUID/);
  assert.throws(() => buildReportHistoryCursorFilter({
    occurred_at: cursor.occurred_at,
    audit_event_id: "not-a-uuid"
  }), /database timestamp and UUID/);
});


function fixtureReceiptMetadata() {
  return {
    history_schema: HISTORY_V2,
    report_id: "report-1",
    version_number: 2,
    passport_id: "passport-2",
    manifest_sha256: digest("a"),
    research_dossier_id: "passport-2",
    research_dossier_sha256: digest("b"),
    previous_manifest_sha256: digest("c"),
    previous_chain_sha256: digest("d"),
    review_snapshot_sha256: digest("e"),
    review_event_id: "event-1",
    generated_at: "2026-12-23T12:00:00.000Z",
    chain_hash_canonicalization: "PostgreSQL jsonb::text UTF-8 SHA-256",
    version_lock_strategy: "database_advisory_xact_lock"
  };
}
const nodeSha256 = async value => createHash("sha256").update(value, "utf8").digest("hex");

test("receipt canonical text matches PostgreSQL jsonb::text key order and spacing", async () => {
  const metadata = {
    ...fixtureReceiptMetadata(),
    report_id: "report-1",
    passport_id: "passport-2",
    generated_at: "2026-12-23T12:00:00.000Z"
  };
  const expected = '{"report_id": "report-1", "passport_id": "passport-2", "generated_at": "2026-12-23T12:00:00.000Z", "version_number": 2, "manifest_sha256": "'+digest("a")+'", "review_event_id": "event-1", "research_dossier_id": "passport-2", "previous_chain_sha256": "'+digest("d")+'", "review_snapshot_sha256": "'+digest("e")+'", "research_dossier_sha256": "'+digest("b")+'", "previous_manifest_sha256": "'+digest("c")+'"}';
  assert.equal(buildReportReceiptCanonicalText(metadata), expected);
  assert.equal(await nodeSha256(expected), "c7fd43e534952adc8a37b9ec20ed532ade5ca36af67bf733059532de83d53a1f");
});

test("receipt verifier detects a modified digest and leaves legacy receipts unverifiable", async () => {
  const validText = buildReportReceiptCanonicalText(fixtureReceiptMetadata());
  const validHash = await nodeSha256(validText);
  const events = [
    { audit_event_id: "valid", metadata: { ...fixtureReceiptMetadata(), chain_sha256: validHash } },
    { audit_event_id: "bad", metadata: { ...fixtureReceiptMetadata(), chain_sha256: digest("f") } },
    { audit_event_id: "legacy", metadata: { history_schema: "social-intelligence-lab/report-version/v1", chain_sha256: digest("f") } },
    { audit_event_id: "unsupported", metadata: { ...fixtureReceiptMetadata(), generated_at: "non-ascii-☃", chain_sha256: digest("f") } }
  ];
  const results = await verifyReportHistoryReceiptDigests(events, nodeSha256);
  assert.deepEqual(results.map(item => item.status), ["match", "mismatch", "unverifiable", "unverifiable"]);
  assert.equal(results[0].computed_chain_sha256, validHash);
  assert.equal(results[1].stored_chain_sha256, digest("f"));
});

test("receipt verifier requires a hashing function and an array", async () => {
  await assert.rejects(verifyReportHistoryReceiptDigests([], null), /hashText/);
  await assert.rejects(verifyReportHistoryReceiptDigests({}, nodeSha256), /array/);
});
