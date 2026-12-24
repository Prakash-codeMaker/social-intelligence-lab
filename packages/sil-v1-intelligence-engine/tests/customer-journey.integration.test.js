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
  report_config: { dataset_id: dataset.dataset_id },
  updated_at: "2026-12-20T09:00:00.000Z"
};
const metrics = [{ metric_key: "post_views", unit_family: "count" }];
const csv = [
  "platform,entity_name,metric_key,metric_value,metric_unit,period_start,period_end,data_scope,source_reference,rights_status,permitted_uses,license_reference,expires_at",
  "instagram,Northstar,post_views,120,count,2026-12-01,2026-12-07,owned,https://example.test/export/december,authorized,client_reporting,license:customer-export,2027-12-31T00:00:00Z"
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
    buildInsights: ({ rows }) => ({ syntheticDemoRows: rows.filter(row =>
      row.data_scope === "synthetic_demo_only" ||
      String(row.source_reference || "").startsWith("SYNTHETIC-DEMO-NOT-REAL")
    ).length }),
    buildPassport: async (_report, _dataset, _client, rows) => ({
      ...structuredClone(passport),
      records: rows.map(row => ({ record_id: row.record_id || null }))
    }),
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
  assert.equal(result.sourceRecordCount, 1);
  assert.equal(result.withheldRecordCount, 0);
  assert.equal(result.passport.delivery_eligibility.eligible_rows, 1);
  assert.equal(result.passport.analyst_review.snapshot_record_count, 1);
  assert.equal(result.passport.analyst_review.snapshot_eligible_record_count, 1);
  assert.equal(renders[0].rows.length, 1);
  assert.equal(result.passport.analyst_review.dataset_snapshot_sha256, fixture.hash);
  assert.equal(result.passport.report_version.history_persisted, true);
  assert.equal(renders.length, 1);
  assert.equal(downloads.length, 1);
  assert.equal(reportDeliveryStatus(
    report, fixture.store.auditEvents, [], [dataset]
  ), "generated_current");
});


test("client report and Passport omit records without explicit client_reporting permission", async () => {
  const fixture = await importedJourneyFixture();
  fixture.rows.push({
    ...fixture.rows[0],
    record_id: "record-workspace-only",
    record_fingerprint: "fingerprint-workspace-only",
    entity_name: "Workspace-only evidence",
    permitted_uses: ["workspace_analysis"]
  });
  fixture.hash = snapshotHash(report, dataset, fixture.rows);
  const approval = fixture.store.auditEvents.find(event => event.action === "report.analyst.reviewed");
  approval.metadata.dataset_snapshot_sha256 = fixture.hash;
  const { adapters, downloads, renders } = makeDeliveryAdapters(fixture);

  const result = await runApprovedReportDelivery(adapters);

  assert.equal(result.sourceRecordCount, 2);
  assert.equal(result.recordCount, 1);
  assert.equal(result.withheldRecordCount, 1);
  assert.equal(result.deliveryEligibility.reasons.permitted_use_missing, 1);
  assert.equal(renders[0].rows.length, 1);
  assert.equal(renders[0].rows[0].entity_name, "Northstar");
  assert.equal(result.passport.records.length, 1);
  assert.equal(result.passport.delivery_eligibility.withheld_rows, 1);
  assert.equal(downloads.length, 1);
});

test("client delivery stops without persisting or rendering when no record permits client_reporting", async () => {
  const fixture = await importedJourneyFixture();
  fixture.rows[0].permitted_uses = ["workspace_analysis"];
  fixture.hash = snapshotHash(report, dataset, fixture.rows);
  const approval = fixture.store.auditEvents.find(event => event.action === "report.analyst.reviewed");
  approval.metadata.dataset_snapshot_sha256 = fixture.hash;
  const { adapters, downloads, renders } = makeDeliveryAdapters(fixture);

  await assert.rejects(
    runApprovedReportDelivery(adapters),
    /no observations explicitly pass client_reporting rights, permitted-use and retention checks/
  );
  assert.equal(fixture.store.auditEvents.length, 1);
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
  const [agency, preview, workflow, previewWorkflow] = await Promise.all([
    read("src/agency.js"),
    read("agency-preview/agency.js"),
    read("src/client-workflow.js"),
    read("agency-preview/client-workflow.js")
  ]);
  assert.equal(agency, preview);
  assert.equal(workflow, previewWorkflow);

  const importStart = agency.indexOf("async function importCSV(");
  const importEnd = agency.indexOf("\nasync function ", importStart + 1);
  const importBlock = agency.slice(importStart, importEnd);
  assert.match(importBlock, /org_id:context\.orgId,workspace_id:context\.workspaceId/);
  assert.match(importBlock, /preflight\.context[\s\S]*?assertWorkspaceContext\(context\)/);
  assert.match(importBlock, /\.eq\("org_id",context\.orgId\)\.eq\("workspace_id",context\.workspaceId\)\s*\.eq\("dataset_id",dataset\.dataset_id\)/);
  assert.match(importBlock, /neon\.from\("dataset_records"\)\.insert\(batch\)/);
  assert.match(importBlock, /\.eq\("org_id",context\.orgId\)\.eq\("workspace_id",context\.workspaceId\)\.eq\("import_id",importRow\.import_id\)/);
  assert.match(importBlock, /interrupted_by_workspace_change/);
  assert.match(importBlock, /partial_import_failure:imported>0/);

  const reviewStart = agency.indexOf("async function recordAnalystReview(");
  const reviewEnd = agency.indexOf("\nasync function recordOutcome(", reviewStart);
  const reviewBlock = agency.slice(reviewStart, reviewEnd);
  assert.match(reviewBlock, /org_id:context\.orgId,workspace_id:context\.workspaceId,actor_subject:context\.userId/);
  assert.match(reviewBlock, /action:"report\.analyst\.reviewed",target_type:"saved_report",target_id:reportId/);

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
  assert.match(persistenceBlock, /p_org_id:context\.orgId[\s\S]*?p_workspace_id:context\.workspaceId[\s\S]*?p_report_id:report\.report_id/);
  assert.match(persistenceBlock, /neon\.rpc\("append_report_passport_version"/);
  assert.match(persistenceBlock, /assertWorkspaceContext\(context\)[\s\S]*?state\.reportEvents\.unshift\(inserted\)/);
  assert.match(persistenceBlock, /metadata\.research_dossier_id!==passport\.passport_id/);
  assert.match(agency, /for\(const importIdChunk of referencedImportIdChunks\)/);
  assert.match(agency, /\.in\("import_id",importIdChunk\)/);
  assert.match(agency, /findMissingIds\(referencedImportIdChunks\.flat\(\),imports\.map\(batch=>batch\.import_id\)\)/);
  assert.match(agency, /referenced_batches:referencedImportIdChunks\.reduce/);
  assert.doesNotMatch(agency, /dataset_id,dataset\.dataset_id\)\.order\("created_at",\{ascending:false\}\)\.limit\(100\)/);
});


test("first-run workspace setup is atomic, actor-scoped and safe to retry", async () => {
  const [agency, preview, migration] = await Promise.all([
    read("src/agency.js"),
    read("agency-preview/agency.js"),
    read("migrations/20261224_atomic_workspace_provisioning.sql")
  ]);
  assert.equal(agency, preview);

  const setupStart = agency.indexOf("async function createOrganizationAndWorkspace(form)");
  const setupEnd = agency.indexOf("\nfunction navTo(", setupStart);
  assert.ok(setupStart >= 0 && setupEnd > setupStart, "workspace setup handler must exist");
  const setup = agency.slice(setupStart, setupEnd);
  assert.match(setup, /neon\.rpc\("create_agency_workspace"/);
  assert.match(setup, /p_org_id:orgId\|\|null/);
  assert.match(setup, /p_organization_name:organizationName/);
  assert.match(setup, /p_workspace_name:workspaceName/);
  assert.match(setup, /created\.organization_id/);
  assert.match(setup, /created\.workspace_id/);
  assert.doesNotMatch(setup, /neon\.from\("(organizations|organization_members|workspaces|workspace_members)"\)\.insert/);

  assert.match(migration, /CREATE OR REPLACE FUNCTION sil\.create_agency_workspace/);
  assert.match(migration, /LANGUAGE plpgsql SECURITY DEFINER/);
  assert.match(migration, /SET search_path = pg_catalog/);
  assert.match(migration, /sil\.current_user_id\(\)/);
  assert.match(migration, /sil\.can_manage_org\(v_org_id\)/);
  assert.match(migration, /pg_advisory_xact_lock/);
  assert.match(migration, /owner_subject/);
  assert.match(migration, /member_role,\\s*joined_at/);
  assert.match(migration, /member_role,\\s*added_by/);
  assert.match(migration, /:organization:/);
  assert.match(migration, /:workspace:/);
  assert.match(migration, /ON CONFLICT \(slug\) DO NOTHING/);
  assert.match(migration, /ON CONFLICT \(org_id, slug\) DO NOTHING/);
  assert.match(migration, /REVOKE ALL ON FUNCTION sil\.create_agency_workspace/);
  assert.match(migration, /GRANT EXECUTE ON FUNCTION sil\.create_agency_workspace[\s\S]*TO authenticated/);
});
