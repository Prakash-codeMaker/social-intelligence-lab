import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { prepareCsvImport } from "../../../src/csv-preflight.js";
import {
  buildReviewSnapshotManifest,
  reportDeliveryStatus,
  runApprovedReportDelivery
} from "../../../src/client-workflow.js";

const root = new URL("../../../", import.meta.url);
const read = path => readFile(new URL(path, root), "utf8");

const contextA = Object.freeze({ orgId: "org-a", workspaceId: "workspace-a", userId: "analyst-a" });
const dataset = {
  dataset_id: "dataset-a",
  client_id: "client-a",
  updated_at: "2026-12-20T09:00:00.000Z"
};
const report = {
  report_id: "report-a",
  report_name: "December performance",
  report_config: { dataset_id: dataset.dataset_id, report_period_start: "2026-12-01", report_period_end: "2026-12-31" },
  updated_at: "2026-12-20T09:00:00.000Z"
};
const metrics = [{ metric_key: "post_views", unit_family: "count" }];
const csv = [
  "platform,entity_name,metric_key,metric_value,metric_unit,period_start,period_end,data_scope,source_reference",
  "instagram,Northstar,post_views,120,count,2026-12-01,2026-12-07,owned,https://example.test/export/december"
].join("\n");

function snapshotHash(reportRecord, datasetRecord, rows) {
  return createHash("sha256").update(JSON.stringify({
    report_id: reportRecord.report_id,
    dataset_id: datasetRecord.dataset_id,
    records: buildReviewSnapshotManifest(rows)
  })).digest("hex");
}

function createTenantStore() {
  return {
    imports: [],
    records: [],
    auditEvents: [],
    insert(table, row, context) {
      assert.equal(row.org_id, context.orgId, table + " must be organization-scoped");
      assert.equal(row.workspace_id, context.workspaceId, table + " must be workspace-scoped");
      this[table].push(structuredClone(row));
      return structuredClone(row);
    }
  };
}

async function importedJourneyFixture() {
  const preflight = await prepareCsvImport(csv, dataset, {
    metrics,
    organization: { org_id: contextA.orgId },
    workspace: { workspace_id: contextA.workspaceId }
  });
  assert.equal(preflight.prepared.length, 1);
  assert.equal(preflight.errors.length, 0);

  const store = createTenantStore();
  const importRow = store.insert("imports", {
    org_id: contextA.orgId,
    workspace_id: contextA.workspaceId,
    dataset_id: dataset.dataset_id,
    import_status: "completed",
    imported_rows: preflight.prepared.length,
    raw_csv_not_stored: true
  }, contextA);

  const rows = preflight.prepared.map(row => ({
    ...row,
    org_id: contextA.orgId,
    workspace_id: contextA.workspaceId,
    import_id: "import-a"
  }));
  for (const row of rows) store.insert("records", row, contextA);

  const hash = snapshotHash(report, dataset, rows);
  const review = store.insert("auditEvents", {
    org_id: contextA.orgId,
    workspace_id: contextA.workspaceId,
    actor_subject: contextA.userId,
    audit_event_id: "review-a",
    action: "report.analyst.reviewed",
    target_type: "saved_report",
    target_id: report.report_id,
    occurred_at: "2026-12-22T10:00:00.000Z",
    metadata: {
      decision: "approved",
      dataset_snapshot_sha256: hash,
      partial: false,
      readiness_checklist: {
        schema: "sil/analyst-readiness/v1",
        snapshot_sha256: hash,
        blocker_keys: [],
        required_item_keys: ["client_sharing_authority"],
        acknowledged_item_keys: ["client_sharing_authority"]
      },
      reviewer_label: "Workspace analyst"
    }
  }, contextA);

  return { preflight, store, importRow, rows, hash, review };
}

function makeDeliveryAdapters(fixture, hooks = {}) {
  const currentContext = { value: contextA };
  const downloads = [];
  const renders = [];
  const passport = {
    passport_id: "passport-a",
    generated_at: "2026-12-22T10:05:00.000Z",
    dataset: { dataset_id: dataset.dataset_id },
    verification: { manifest_sha256: "f".repeat(64) }
  };
  const assertWorkspaceContext = context => {
    if (currentContext.value.orgId !== context.orgId ||
        currentContext.value.workspaceId !== context.workspaceId ||
        currentContext.value.userId !== context.userId) {
      throw new Error("This action was interrupted because the active workspace changed. Review the current workspace and try again.");
    }
  };
  const adapters = {
    context: contextA,
    report,
    dataset,
    client: { client_id: "client-a", name: "Northstar" },
    metricDefinitions: metrics,
    assertWorkspaceContext,
    loadRows: async requestedDatasetId => {
      assert.equal(requestedDatasetId, dataset.dataset_id);
      return { rows: fixture.rows, truncated: false };
    },
    loadReviewEvents: async (reportId, context) => {
      assert.equal(reportId, report.report_id);
      assertWorkspaceContext(context);
      return fixture.store.auditEvents.filter(event =>
        event.action === "report.analyst.reviewed" &&
        event.target_type === "saved_report" &&
        event.target_id === reportId &&
        event.org_id === context.orgId &&
        event.workspace_id === context.workspaceId
      );
    },
    buildSnapshotHash: snapshotHash,
    buildInsights: ({ rows, expectedPeriodStart, expectedPeriodEnd }) => {
      if (hooks.buildInsights) return hooks.buildInsights({ rows, expectedPeriodStart, expectedPeriodEnd });
      return { syntheticDemoRows: rows.filter(row =>
        row.data_scope === "synthetic_demo_only" ||
        String(row.source_reference || "").startsWith("SYNTHETIC-DEMO-NOT-REAL")
      ).length };
    },
    buildPassport: async () => structuredClone(passport),
    persistPassport: async (reportRecord, generatedPassport, rows, truncated, context) => {
      assertWorkspaceContext(context);
      if (hooks.persistPassport) return hooks.persistPassport({
        reportRecord, generatedPassport, rows, truncated, context, currentContext, fixture
      });
      const generated = fixture.store.insert("auditEvents", {
        org_id: context.orgId,
        workspace_id: context.workspaceId,
        actor_subject: context.userId,
        audit_event_id: "passport-event-a",
        action: "report.passport.generated",
        target_type: "saved_report",
        target_id: reportRecord.report_id,
        occurred_at: generatedPassport.generated_at,
        metadata: {
          review_event_id: generatedPassport.analyst_review.review_event_id,
          review_snapshot_sha256: generatedPassport.analyst_review.dataset_snapshot_sha256,
          record_count: rows.length,
          partial: truncated,
          version_number: 1
        }
      }, context);
      generatedPassport.report_version = {
        report_id: reportRecord.report_id,
        version_number: 1,
        history_persisted: true,
        history_event_id: generated.audit_event_id
      };
      assertWorkspaceContext(context);
    },
    renderArtifact: async details => {
      renders.push(details);
      return { html: "<html>verified report</html>", passport: details.passport };
    },
    deliverArtifact: async artifact => {
      downloads.push(artifact);
    }
  };
  return { adapters, downloads, renders, currentContext, passport };
}

test("customer journey imports reviewed CSV, records scoped approval, persists Passport, then permits download", async () => {
  const fixture = await importedJourneyFixture();
  const { adapters, downloads, renders } = makeDeliveryAdapters(fixture);

  const result = await runApprovedReportDelivery(adapters);

  assert.equal(fixture.preflight.prepared.length, 1);
  assert.equal(fixture.store.imports.length, 1);
  assert.equal(fixture.store.records.length, 1);
  assert.equal(fixture.store.auditEvents.length, 2);
  assert.equal(result.reviewEventId, "review-a");
  assert.equal(result.recordCount, 1);
  assert.equal(result.passport.analyst_review.dataset_snapshot_sha256, fixture.hash);
  assert.equal(result.passport.report_version.history_persisted, true);
  assert.equal(renders.length, 1);
  assert.equal(downloads.length, 1);
  assert.equal(reportDeliveryStatus(
    report, fixture.store.auditEvents, [], [dataset]
  ), "generated_current");
});

test("report generation rejects an approval without the snapshot readiness checklist", async () => {
  const fixture = await importedJourneyFixture();
  delete fixture.review.metadata.readiness_checklist;
  delete fixture.store.auditEvents[0].metadata.readiness_checklist;
  const { adapters, downloads, renders } = makeDeliveryAdapters(fixture);
  await assert.rejects(runApprovedReportDelivery(adapters), /readiness checklist/);
  assert.equal(renders.length, 0);
  assert.equal(downloads.length, 0);
});

test("raw-content-retained observations block report generation even with an older approval", async () => {
  const fixture = await importedJourneyFixture();
  fixture.rows[0].raw_content_retained = true;
  const { adapters, downloads, renders } = makeDeliveryAdapters(fixture);
  await assert.rejects(runApprovedReportDelivery(adapters), /delivery blocker/);
  assert.equal(renders.length, 0);
  assert.equal(downloads.length, 0);
});

test("a Passport-history persistence failure never renders or downloads a report", async () => {
  const fixture = await importedJourneyFixture();
  const { adapters, downloads, renders } = makeDeliveryAdapters(fixture, {
    persistPassport: async () => { throw new Error("simulated private audit insert failure"); }
  });

  await assert.rejects(
    runApprovedReportDelivery(adapters),
    /Evidence Passport could not be saved.*No report was downloaded/
  );
  assert.equal(renders.length, 0);
  assert.equal(downloads.length, 0);
});

test("switching workspace while source rows are loading stops the journey before reading approval history", async () => {
  const fixture = await importedJourneyFixture();
  const { adapters, downloads, renders, currentContext } = makeDeliveryAdapters(fixture);
  let approvalReads = 0;
  adapters.loadRows = async () => {
    currentContext.value = { orgId: "org-b", workspaceId: "workspace-b", userId: "analyst-a" };
    return { rows: fixture.rows, truncated: false };
  };
  adapters.loadReviewEvents = async () => {
    approvalReads++;
    return fixture.store.auditEvents;
  };

  await assert.rejects(runApprovedReportDelivery(adapters), /active workspace changed/);
  assert.equal(approvalReads, 0);
  assert.equal(renders.length, 0);
  assert.equal(downloads.length, 0);
});

test("switching workspace during Passport persistence prevents rendering and file delivery", async () => {
  const fixture = await importedJourneyFixture();
  const { adapters, downloads, renders, currentContext } = makeDeliveryAdapters(fixture, {
    persistPassport: async ({ reportRecord, generatedPassport, rows, truncated, context, currentContext, fixture }) => {
      fixture.store.insert("auditEvents", {
        org_id: context.orgId,
        workspace_id: context.workspaceId,
        actor_subject: context.userId,
        audit_event_id: "passport-event-a",
        action: "report.passport.generated",
        target_type: "saved_report",
        target_id: reportRecord.report_id,
        occurred_at: generatedPassport.generated_at,
        metadata: {
          review_event_id: generatedPassport.analyst_review.review_event_id,
          review_snapshot_sha256: generatedPassport.analyst_review.dataset_snapshot_sha256,
          record_count: rows.length,
          partial: truncated,
          version_number: 1
        }
      }, context);
      currentContext.value = { orgId: "org-b", workspaceId: "workspace-b", userId: "analyst-a" };
    }
  });

  await assert.rejects(runApprovedReportDelivery(adapters), /active workspace changed/);
  assert.equal(renders.length, 0);
  assert.equal(downloads.length, 0);
});

test("live Agency Desk wiring keeps CSV, review, Passport writes tenant-scoped and source/preview code aligned", async () => {
  const [agency, preview, workflow, previewWorkflow, preflight, previewPreflight, handoff, previewHandoff] = await Promise.all([
    read("src/agency.js"),
    read("agency-preview/agency.js"),
    read("src/client-workflow.js"),
    read("agency-preview/client-workflow.js"),
    read("src/csv-preflight.js"),
    read("agency-preview/csv-preflight.js"),
    read("src/evidence-review-pack.js"),
    read("agency-preview/evidence-review-pack.js")
  ]);
  assert.equal(agency, preview);
  assert.equal(workflow, previewWorkflow);
  assert.equal(preflight, previewPreflight);
  assert.equal(handoff, previewHandoff);
  assert.match(agency, /evidencePackForm/);
  assert.match(agency, /verifyEvidenceReviewPack\(originalJson\)/);
  assert.match(agency, /assertWorkspaceContext\(activeEvidencePackPreflight\.workspaceContext\)/);
  assert.match(agency, /permitted_use_note_is_authorization:false/);
  assert.match(agency, /validateCustomerValueRecord/);
  assert.match(workflow, /export function validateCustomerValueRecord/);
  assert.match(agency, /name="baseline_active_minutes"/);
  assert.match(agency, /name="sil_active_minutes"/);
  assert.match(agency, /name="client_usefulness_source"/);
  assert.match(agency, /name="repeat_intent"/);
  assert.match(agency, /buildAnalystReadinessChecklist/);
  assert.match(agency, /report_period_start/);
  assert.match(agency, /report_period_end/);
  assert.match(agency, /request=request\.gte\("period_start",period\.start\)\.lte\("period_end",period\.end\)/);
  assert.match(agency, /requested_start:report\.report_config\?\.report_period_start/);
  assert.match(agency, /requested_end:report\.report_config\?\.report_period_end/);
  assert.match(agency, /referencedImportIds=uniqueValues\(rows\.map\(r=>r\.import_id\)\)/);
  assert.match(agency, /\.in\("import_id",referencedImportIds\)/);

  assert.match(agency, /Requested report window/);
  assert.match(agency, /Observed record span/);


  assert.match(agency, /validateAnalystReadinessAcknowledgements/);
  assert.match(agency, /readiness_acknowledgements/);
  assert.match(workflow, /hasCurrentReadinessChecklist/);
  assert.match(workflow, /review_checklist_incomplete/);
  assert.match(agency, /Inspect source preflight diagnostics/);
  assert.ok(agency.includes("esc(issue.issue)"));
  assert.ok(agency.includes("esc(issue.recommended_action)"));
  assert.ok(agency.includes("diagnostics.slice(0,20)"));
  assert.match(handoff, /MAX_RECORD_DIAGNOSTICS = 5000/);
  assert.match(handoff, /VALID_DIAGNOSTIC_STATUSES/);
  assert.match(handoff, /integrity\.algorithm !== "SHA-256"/);

  const importStart = agency.indexOf("async function importCSV(");
  const importEnd = agency.indexOf("\nasync function ", importStart + 1);
  const importBlock = agency.slice(importStart, importEnd);
  assert.match(importBlock, /org_id:state\.organization\.org_id,workspace_id:state\.workspace\.workspace_id/);
  assert.match(importBlock, /neon\.rpc\("complete_dataset_import"/);
  assert.match(importBlock, /p_import_id:importRow\.import_id/);
  assert.match(importBlock, /atomic_import_rolled_back:true/);
  assert.doesNotMatch(importBlock, /neon\.from\("dataset_records"\)\.insert\(/);
  assert.match(agency, /excludeUncompletedImportObservations\(rawRows,importBatches\)/);

  const reviewStart = agency.indexOf("async function recordAnalystReview(");
  const reviewEnd = agency.indexOf("\nasync function recordOutcome(", reviewStart);
  const reviewBlock = agency.slice(reviewStart, reviewEnd);
  assert.match(reviewBlock, /org_id:context\.orgId,workspace_id:context\.workspaceId,actor_subject:context\.userId/);
  assert.match(reviewBlock, /action:"report\.analyst\.reviewed",target_type:"saved_report",target_id:reportId/);

  const outcomeStart = agency.indexOf("async function recordOutcome(");
  const outcomeEnd = agency.indexOf("\\nasync function ", outcomeStart + 1);
  const outcomeBlock = agency.slice(outcomeStart, outcomeEnd);
  assert.match(outcomeBlock, /customerValue=validateCustomerValueRecord/);
  assert.match(outcomeBlock, /customer_value_schema:"sil\\/customer-value-ledger\\/v1"/);
  assert.match(outcomeBlock, /action:"report\\.outcome\\.recorded",target_type:"saved_report",target_id:reportId/);
  assert.match(outcomeBlock, /org_id:context\\.orgId,workspace_id:context\\.workspaceId,actor_subject:context\\.userId/);
  const generationStart = agency.indexOf("async function generateReport(");
  const generationEnd = agency.indexOf("\nasync function persistReportVersion(", generationStart);
  const generationBlock = agency.slice(generationStart, generationEnd);
  assert.match(generationBlock, /runApprovedReportDelivery\(/);
  assert.match(generationBlock, /loadReviewEvents:[\s\S]*?\.eq\("org_id",workspaceContext\.orgId\)\.eq\("workspace_id",workspaceContext\.workspaceId\)/);
  assert.match(generationBlock, /persistPassport:[\s\S]*?persistReportVersion\(/);
  assert.match(generationBlock, /deliverArtifact:[\s\S]*?downloadFile\(/);

  const persistenceStart = agency.indexOf("async function persistReportVersion(");
  const persistenceEnd = agency.indexOf("\nasync function viewReportHistory(", persistenceStart);
  const persistenceBlock = agency.slice(persistenceStart, persistenceEnd);
  assert.match(persistenceBlock, /\.eq\("org_id",context\.orgId\)\.eq\("workspace_id",context\.workspaceId\)/);
  assert.match(persistenceBlock, /assertWorkspaceContext\(context\);\s*state\.reportEvents\.unshift\(inserted\)/);
});


test("approved report delivery binds import-registry diagnostics into its snapshot, Passport and report", async () => {
  const fixture = await importedJourneyFixture();
  const { adapters, downloads } = makeDeliveryAdapters(fixture);
  const diagnostics = {
    total_import_batches: 2,
    completed_import_batches: 1,
    failed_import_batches: 1,
    pending_import_batches: 0,
    unknown_import_batches: 0,
    uncompleted_import_rows_excluded: 2,
    orphan_records_excluded: 0,
    excluded_rows_by_status: { failed: 2 },
    import_registry_sha256: "a".repeat(64),
    registry_truncated: false
  };
  let snapshotDiagnostics = null;
  let passportDiagnostics = null;
  let renderDiagnostics = null;
  const originalSnapshot = adapters.buildSnapshotHash;
  const originalPassport = adapters.buildPassport;
  const originalRender = adapters.renderArtifact;
  adapters.loadRows = async () => ({ rows: fixture.rows, truncated: false, importDiagnostics: diagnostics });
  adapters.buildSnapshotHash = async (...args) => {
    snapshotDiagnostics = args[3];
    return originalSnapshot(...args.slice(0, 3));
  };
  adapters.buildPassport = async (...args) => {
    passportDiagnostics = args[6];
    return originalPassport(...args);
  };
  adapters.renderArtifact = async input => {
    renderDiagnostics = input.importDiagnostics;
    return originalRender(input);
  };

  const result = await runApprovedReportDelivery(adapters);

  assert.deepEqual(snapshotDiagnostics, diagnostics);
  assert.deepEqual(passportDiagnostics, diagnostics);
  assert.deepEqual(renderDiagnostics, diagnostics);
  assert.deepEqual(result.importDiagnostics, diagnostics);
  assert.equal(downloads.length, 1);
});

test("report delivery refuses pending, unknown and orphaned import evidence", async () => {
  const fixture = await importedJourneyFixture();
  const { adapters, downloads, renders } = makeDeliveryAdapters(fixture);
  adapters.loadRows = async () => ({
    rows: fixture.rows,
    truncated: true,
    importDiagnostics: {
      pending_import_batches: 1,
      unknown_import_batches: 0,
      orphan_records_excluded: 0,
      registry_truncated: false
    }
  });

  await assert.rejects(
    runApprovedReportDelivery(adapters),
    /pending, unknown and unlinked import records are reconciled/
  );
  assert.equal(downloads.length, 0);
  assert.equal(renders.length, 0);
});

test("approved report delivery evaluates evidence against the saved reporting window", async () => {
  const fixture = await importedJourneyFixture();
  let receivedPeriod = null;
  const { adapters, downloads } = makeDeliveryAdapters(fixture, {
    buildInsights: ({ expectedPeriodStart, expectedPeriodEnd }) => {
      receivedPeriod = { start: expectedPeriodStart, end: expectedPeriodEnd };
      return { syntheticDemoRows: 0 };
    }
  });

  const result = await runApprovedReportDelivery(adapters);

  assert.deepEqual(receivedPeriod, { start: "2026-12-01", end: "2026-12-31" });
  assert.equal(result.recordCount, 1);
  assert.equal(downloads.length, 1);
});
