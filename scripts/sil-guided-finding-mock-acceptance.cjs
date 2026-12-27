#!/usr/bin/env node
"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const { chromium } = require("playwright");

const root = path.resolve(__dirname, "../agency-preview");
const mimeTypes = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".ico": "image/x-icon",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".txt": "text/plain; charset=utf-8",
  ".webp": "image/webp"
};

function fixtures() {
  const orgId = "org-sil-mock-001";
  const workspaceId = "workspace-sil-mock-001";
  const userId = "user-sil-mock-001";
  const clientId = "client-sil-mock-001";
  const datasetId = "dataset-sil-mock-001";
  const reportId = "report-sil-mock-001";
  const importId = "import-sil-mock-001";
  const sourceId = "source-sil-mock-001";
  const common = {
    org_id: orgId,
    workspace_id: workspaceId,
    dataset_id: datasetId,
    import_id: importId,
    source_connection_id: sourceId,
    platform: "Instagram",
    entity_type: "brand",
    entity_key: "brand-sil-mock",
    entity_name: "SIL Synthetic QA Brand",
    topic_key: "qa-topic",
    metric_key: "reach",
    metric_unit: "accounts",
    data_scope: "organic",
    collection_method: "customer_upload",
    sample_size: 40,
    quality_score: 0.95,
    quality_flags: [],
    rights_status: "customer_owned",
    permitted_uses: ["workspace_analysis"],
    license_reference: "synthetic-license-reference",
    source_reference: "https://synthetic.invalid/private-export.csv",
    raw_content_retained: false,
    expires_at: null,
    created_at: "2026-12-26T10:00:00.000Z"
  };

  const tables = {
    organizations: [{
      org_id: orgId,
      name: "SIL Synthetic QA Organization",
      created_at: "2026-12-26T09:00:00.000Z",
      owner_subject: userId
    }],
    workspaces: [{
      workspace_id: workspaceId,
      org_id: orgId,
      name: "SIL Synthetic QA Workspace",
      slug: "sil-synthetic-qa",
      timezone: "Asia/Kolkata",
      created_by: userId,
      created_at: "2026-12-26T09:01:00.000Z"
    }],
    workspace_members: [{
      org_id: orgId,
      workspace_id: workspaceId,
      user_subject: userId,
      member_role: "workspace_admin"
    }],
    clients: [{
      client_id: clientId,
      org_id: orgId,
      workspace_id: workspaceId,
      name: "SIL Synthetic QA Brand",
      industry: "Synthetic QA",
      market_region: "Non-customer test",
      created_by: userId,
      created_at: "2026-12-26T09:02:00.000Z"
    }],
    datasets: [{
      dataset_id: datasetId,
      org_id: orgId,
      workspace_id: workspaceId,
      client_id: clientId,
      name: "SIL Synthetic Monthly Evidence",
      description: "In-memory synthetic fixture. No customer data.",
      dataset_kind: "customer_owned",
      access_scope: "workspace",
      status: "active",
      methodology: { origin: "synthetic_mock_acceptance" },
      updated_at: "2026-12-26T09:03:00.000Z",
      created_at: "2026-12-26T09:03:00.000Z"
    }],
    metric_definitions: [{
      metric_key: "reach",
      display_name: "Reach",
      description: "Synthetic reach metric for UI acceptance testing.",
      active: true,
      unit: "accounts"
    }],
    dataset_imports: [{
      import_id: importId,
      org_id: orgId,
      workspace_id: workspaceId,
      dataset_id: datasetId,
      client_id: clientId,
      file_name: "sil-guided-finding-synthetic.csv",
      import_status: "completed",
      total_rows: 2,
      imported_rows: 2,
      rejected_rows: 0,
      created_by: userId,
      created_at: "2026-12-26T09:04:00.000Z"
    }],
    source_connections: [{
      source_connection_id: sourceId,
      org_id: orgId,
      workspace_id: workspaceId,
      platform: "Instagram",
      connector_key: "customer_export",
      source_mode: "customer_upload",
      connection_status: "recorded",
      permission_status: "customer_confirmed",
      created_at: "2026-12-26T09:04:00.000Z"
    }],
    dataset_records: [
      {
        ...common,
        record_id: "sil-mock-record-nov",
        record_fingerprint: "sil-mock-fingerprint-nov",
        metric_value: 100,
        period_start: "2026-11-01",
        period_end: "2026-11-30",
        observed_at: "2026-11-30T12:00:00.000Z"
      },
      {
        ...common,
        record_id: "sil-mock-record-dec",
        record_fingerprint: "sil-mock-fingerprint-dec",
        metric_value: 150,
        period_start: "2026-12-01",
        period_end: "2026-12-07",
        observed_at: "2026-12-07T12:00:00.000Z"
      }
    ],
    saved_reports: [{
      report_id: reportId,
      org_id: orgId,
      workspace_id: workspaceId,
      client_id: clientId,
      report_name: "SIL Synthetic Guided Finding Report",
      report_type: "brand_performance",
      report_status: "draft",
      created_by: userId,
      created_at: "2026-12-26T09:05:00.000Z",
      report_config: {
        dataset_id: datasetId,
        dataset_name: "SIL Synthetic Monthly Evidence",
        workflow_schema: "sil/client-workflow/v1",
        workflow_status: "draft",
        report_period_start: "2026-11-01",
        report_period_end: "2026-12-31",
        business_question: "Can the monthly movement be traced to exact supplied observations?",
        primary_entity: "SIL Synthetic QA Brand",
        competitor_names: []
      }
    }],
    audit_events: []
  };

  return { tables, orgId, workspaceId, userId, reportId, datasetId };
}

function createStaticServer() {
  return http.createServer((req, res) => {
    const url = new URL(req.url || "/", "http://127.0.0.1");
    if (!["GET", "HEAD"].includes(req.method || "GET")) {
      res.writeHead(405, { allow: "GET, HEAD" });
      return res.end("method not allowed");
    }

    let pathname;
    try {
      pathname = decodeURIComponent(url.pathname);
    } catch {
      res.writeHead(400);
      return res.end("bad path");
    }
    if (pathname === "/") pathname = "/index.html";
    if (pathname.split("/").some(part => part === ".." || part.startsWith("."))) {
      res.writeHead(404);
      return res.end("not found");
    }

    const file = path.resolve(root, "." + pathname);
    if (file !== root && !file.startsWith(root + path.sep)) {
      res.writeHead(404);
      return res.end("not found");
    }

    fs.readFile(file, "utf8", (error, source) => {
      if (error) {
        res.writeHead(error.code === "ENOENT" ? 404 : 500, { "cache-control": "no-store" });
        return res.end("not found");
      }
      let body = source;
      if (pathname === "/agency.js") {
        const guard = "const AUTH_ORIGIN_ALLOWED = window.location.origin === AUTHORIZED_AGENCY_ORIGIN;";
        assert.ok(body.includes(guard), "The expected Agency Desk origin guard was not found.");
        // This test-only local server enables a synthetic mock Neon client.
        // The committed preview file and hosted origins are never modified.
        body = body.replace(
          guard,
          "const AUTH_ORIGIN_ALLOWED = window.location.origin === AUTHORIZED_AGENCY_ORIGIN || window.__SIL_TEST_MODE__ === true;"
        );
      }
      res.writeHead(200, {
        "content-type": mimeTypes[path.extname(pathname).toLowerCase()] || "application/octet-stream",
        "cache-control": "no-store",
        "x-content-type-options": "nosniff"
      });
      res.end(body);
    });
  });
}

const mockClientInit = ({ fixture }) => {
  window.__SIL_TEST_MODE__ = true;
  window.__SIL_TEST_FIXTURE__ = fixture;
  window.__SIL_TEST_WRITES__ = [];
  const tables = fixture.tables;
  const clone = value => value === undefined ? undefined : JSON.parse(JSON.stringify(value));

  class Query {
    constructor(table) {
      this.table = table;
      this.mode = "select";
      this.payload = null;
      this.filters = [];
      this.orders = [];
      this.maxRows = null;
      this.rangeBounds = null;
    }
    select() { return this; }
    insert(payload) { this.mode = "insert"; this.payload = payload; return this; }
    eq(field, value) { this.filters.push(row => String(row?.[field] ?? "") === String(value ?? "")); return this; }
    neq(field, value) { this.filters.push(row => String(row?.[field] ?? "") !== String(value ?? "")); return this; }
    in(field, values) {
      const accepted = new Set((values || []).map(value => String(value)));
      this.filters.push(row => accepted.has(String(row?.[field] ?? "")));
      return this;
    }
    gte(field, value) { this.filters.push(row => String(row?.[field] ?? "") >= String(value ?? "")); return this; }
    lte(field, value) { this.filters.push(row => String(row?.[field] ?? "") <= String(value ?? "")); return this; }
    order(field, options = {}) {
      this.orders.push({ field, ascending: options.ascending !== false });
      return this;
    }
    limit(value) { this.maxRows = Number(value); return this; }
    range(start, end) { this.rangeBounds = [Number(start), Number(end)]; return this; }
    run() {
      if (!Array.isArray(tables[this.table])) throw new Error("Unexpected mock table: " + this.table);
      if (this.mode === "insert") {
        const inserted = (Array.isArray(this.payload) ? this.payload : [this.payload]).map((item, index) => ({
          ...clone(item),
          ...(this.table === "audit_events" ? {
            audit_event_id: "sil-mock-audit-" + (window.__SIL_TEST_WRITES__.length + index + 1),
            occurred_at: "2026-12-26T10:30:00.000Z"
          } : {})
        }));
        tables[this.table].push(...inserted);
        window.__SIL_TEST_WRITES__.push({ table: this.table, rows: clone(inserted) });
        return inserted;
      }
      let rows = tables[this.table].filter(row => this.filters.every(filter => filter(row)));
      for (const order of [...this.orders].reverse()) {
        rows.sort((a, b) => {
          const left = String(a?.[order.field] ?? "");
          const right = String(b?.[order.field] ?? "");
          return (left.localeCompare(right)) * (order.ascending ? 1 : -1);
        });
      }
      if (this.rangeBounds) rows = rows.slice(this.rangeBounds[0], this.rangeBounds[1] + 1);
      if (this.maxRows !== null) rows = rows.slice(0, this.maxRows);
      return clone(rows);
    }
    then(resolve, reject) {
      try {
        return Promise.resolve({ data: this.run(), error: null }).then(resolve, reject);
      } catch (error) {
        return Promise.reject(error).then(resolve, reject);
      }
    }
    single() {
      try {
        const value = this.run();
        return Promise.resolve({ data: Array.isArray(value) ? (value[0] ?? null) : value, error: null });
      } catch (error) {
        return Promise.reject(error);
      }
    }
  }

  window.__SIL_TEST_NEON__ = {
    auth: {
      getSession: async () => ({
        data: {
          user: { id: fixture.userId, email: "sil-guided-finding@synthetic.invalid" },
          session: { token: "synthetic-session-token-not-a-real-credential" }
        },
        error: null
      }),
      signOut: async () => ({ data: null, error: null })
    },
    from: table => new Query(table)
  };
};

async function main() {
  const fixture = fixtures();
  const server = createStaticServer();
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const baseUrl = "http://127.0.0.1:" + address.port;

  let browser;
  try {
    browser = await chromium.launch({ headless: true });
    const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
    const page = await context.newPage();
    const pageErrors = [];
    const neonNetworkRequests = [];

    page.on("pageerror", error => pageErrors.push(error.message));
    page.on("request", request => {
      if (/\.neonauth\.|\.apirest\./i.test(new URL(request.url()).hostname)) {
        neonNetworkRequests.push(request.url());
      }
    });
    await page.addInitScript(mockClientInit, { fixture });
    await page.route(/^https:\/\/esm\.sh\/@neon\/neon-js@0\.10\.3/, route => route.fulfill({
      status: 200,
      contentType: "application/javascript; charset=utf-8",
      headers: { "access-control-allow-origin": "*" },
      body: "export function createClient(){ return window.__SIL_TEST_NEON__; }"
    }));

    const response = await page.goto(baseUrl + "/agency.html", { waitUntil: "domcontentloaded", timeout: 30000 });
    assert.equal(response?.status(), 200, "The local Agency Desk page must load.");
    await page.locator("#workspaceHeading").waitFor({ state: "visible", timeout: 30000 });
    assert.equal(await page.locator("#organizationCrumb").innerText(), "SIL Synthetic QA Organization");
    assert.equal(await page.locator("#workspaceHeading").innerText(), "SIL Synthetic QA Workspace");
    assert.equal(await page.locator("#workspaceRoleChip").innerText(), "Workspace admin");

    await page.locator('.ag-nav-item[data-tab="reports"]').click();
    let reportRow = page.locator('tr[data-filter-row="report"]').filter({ hasText: "SIL Synthetic Guided Finding Report" });
    await reportRow.waitFor({ state: "visible", timeout: 15000 });

    // First exercise the history route before any version receipt exists.
    await reportRow.locator('[data-action="view-report-history"]').click();
    await page.locator("#reportHistoryPanel").getByText("No generated passports recorded yet").waitFor({
      state: "visible", timeout: 15000
    });
    let graph = page.locator("#sil-eg-graph");
    await graph.waitFor({ state: "visible", timeout: 30000 });
    let findingDetails = graph.locator('details.ag-eg-node').filter({
      has: page.locator('[data-action="investigate-evidence-node"][data-node-id^="finding:movement:"]')
    });
    assert.equal(await findingDetails.count(), 1,
      "The no-version history state must still expose the current report finding.");
    await findingDetails.locator("summary").click();
    await findingDetails.locator('[data-action="investigate-evidence-node"]').click();
    let historyFindingPanel = page.locator("#sil-finding-investigation");
    await historyFindingPanel.waitFor({ state: "visible", timeout: 15000 });
    assert.match(await historyFindingPanel.innerText(), /EXACT SERIES MATCH/);
    assert.match(await historyFindingPanel.locator(".ag-ei-summary").innerText(), /LOADED OBSERVATIONS\s+2/i);
    assert.equal((await historyFindingPanel.innerText()).includes("synthetic.invalid"), false);

    // Return to Reports and exercise the existing report-level review workflow.
    await page.locator('.ag-nav-item[data-tab="reports"]').click();
    reportRow = page.locator('tr[data-filter-row="report"]').filter({ hasText: "SIL Synthetic Guided Finding Report" });
    await reportRow.waitFor({ state: "visible", timeout: 15000 });
    await reportRow.locator('[data-action="open-client-workflow"]').click();

    graph = page.locator("#sil-eg-graph");
    await graph.waitFor({ state: "visible", timeout: 30000 });
    findingDetails = graph.locator('details.ag-eg-node').filter({ has: page.locator('[data-action="investigate-evidence-node"][data-node-id^="finding:movement:"]') });
    assert.equal(await findingDetails.count(), 1,
      "The interactive report workflow must produce a report_finding node from normalized monthly rows.");
    await findingDetails.locator("summary").click();
    await findingDetails.locator('[data-action="investigate-evidence-node"]').click();

    const findingPanel = page.locator("#sil-finding-investigation");
    await findingPanel.waitFor({ state: "visible", timeout: 15000 });
    const findingText = await findingPanel.innerText();
    assert.match(findingText, /EXACT SERIES MATCH/);
    const findingSummary = await findingPanel.locator(".ag-ei-summary").innerText();
    assert.match(findingSummary, /LOADED OBSERVATIONS\s+2/i);
    assert.equal(findingText.includes("synthetic.invalid"), false,
      "Raw source URLs must not be displayed in the finding detail.");

    const reviewButton = findingPanel.locator('[data-action="prepare-finding-review"]');
    await reviewButton.click();
    const reviewForm = page.locator("#analystReviewForm");
    await reviewForm.locator("#analystFindingReviewContext").waitFor({ state: "visible" });
    const notes = reviewForm.locator('textarea[name="notes"]');
    assert.match(await notes.inputValue(), /Finding-focused review:/);
    await reviewForm.locator('select[name="decision"]').selectOption("changes_requested");
    await notes.fill("Synthetic QA only: verify this finding's exact linked observations and retain the lineage limits.");
    await reviewForm.locator('button[type="submit"]').click();

    await page.locator("#agencyToast").filter({ hasText: "Changes requested and recorded" }).waitFor({
      state: "visible", timeout: 30000
    });
    const writes = await page.evaluate(() => window.__SIL_TEST_WRITES__);
    assert.equal(writes.length, 1, "Only the single in-memory analyst-review audit write is expected.");
    assert.equal(writes[0].table, "audit_events");
    assert.equal(writes[0].rows.length, 1);
    const review = writes[0].rows[0];
    assert.equal(review.action, "report.analyst.reviewed");
    assert.equal(review.target_id, fixture.reportId);
    const findingContext = review.metadata?.finding_investigation;
    assert.ok(findingContext, "The analyst-review audit event must carry the finding context.");
    assert.equal(findingContext.schema, "sil/finding-investigation-review/v1");
    assert.equal(findingContext.finding_node_id, "finding:movement:1");
    assert.equal(findingContext.evidence_detail_status, "exact");
    assert.equal(findingContext.supporting_series_count, 2);
    assert.equal(findingContext.matched_observation_count, 2);
    assert.equal(findingContext.dataset_snapshot_sha256.length, 64);
    assert.equal(JSON.stringify(findingContext).includes("synthetic.invalid"), false);

    // Seed two historical, metadata-only version receipts entirely in memory.
    // Their review snapshot intentionally differs from the current report
    // snapshot so the UI must label both the old review and receipts as stale.
    await page.evaluate(({ reportId, userId, orgId, workspaceId }) => {
      const events = window.__SIL_TEST_FIXTURE__.tables.audit_events;
      const historicalSnapshot = "historical-snapshot-sha256-not-current-00000000000000000000000000000000";
      events.push({
        audit_event_id: "sil-mock-historical-review-001",
        org_id: orgId,
        workspace_id: workspaceId,
        actor_subject: userId,
        action: "report.analyst.reviewed",
        target_type: "saved_report",
        target_id: reportId,
        occurred_at: "2026-12-10T09:00:00.000Z",
        metadata: {
          decision: "approved",
          dataset_snapshot_sha256: historicalSnapshot,
          snapshot_record_count: 2,
          record_count: 2,
          review_schema: "sil/analyst-review/v1"
        }
      });
      const summary = (version, dimensions, manifest) => ({
        schema: "sil/report-version-evidence-summary/v1",
        record_count: 2,
        partial: false,
        reporting_window: {
          start: "2026-11-01",
          end: "2026-12-31",
          observed_start: "2026-11-01",
          observed_end: "2026-12-07"
        },
        dimensions,
        series_count: 1,
        import_count: 1,
        import_counts: {
          total: 1, completed: 1, failed: 0, pending: 0,
          unknown: 0, excluded_rows: 0, orphan_rows: 0,
          registry_truncated: false
        },
        import_registry_sha256: "synthetic-registry-v" + version,
        coverage: Object.fromEntries([
          "source_reference",
          "source_connection",
          "sample_size",
          "observed_at",
          "collected_at",
          "rights_status",
          "permitted_uses",
          "license_reference"
        ].map(field => [field, { present: 2, total: 2, percent: 100 }])),
        manifest_sha256: manifest
      });
      events.push({
        audit_event_id: "sil-mock-version-1",
        org_id: orgId,
        workspace_id: workspaceId,
        actor_subject: userId,
        action: "report.passport.generated",
        target_type: "saved_report",
        target_id: reportId,
        occurred_at: "2026-12-11T09:00:00.000Z",
        metadata: {
          version_number: 1,
          passport_id: "sil-mock-passport-v1",
          record_count: 2,
          partial: false,
          manifest_sha256: "a".repeat(64),
          review_event_id: "sil-mock-historical-review-001",
          review_snapshot_sha256: historicalSnapshot,
          evidence_summary: summary(1, {
            platforms: ["Facebook"],
            metric_keys: ["impressions"],
            units: ["views"],
            data_scopes: ["paid"],
            collection_methods: ["platform_export"]
          }, "a".repeat(64))
        }
      });
      events.push({
        audit_event_id: "sil-mock-version-2",
        org_id: orgId,
        workspace_id: workspaceId,
        actor_subject: userId,
        action: "report.passport.generated",
        target_type: "saved_report",
        target_id: reportId,
        occurred_at: "2026-12-12T09:00:00.000Z",
        metadata: {
          version_number: 2,
          passport_id: "sil-mock-passport-v2",
          record_count: 2,
          partial: false,
          manifest_sha256: "b".repeat(64),
          review_event_id: "sil-mock-historical-review-001",
          review_snapshot_sha256: historicalSnapshot,
          evidence_summary: summary(2, {
            platforms: ["Instagram"],
            metric_keys: ["reach"],
            units: ["accounts"],
            data_scopes: ["organic"],
            collection_methods: ["customer_upload"]
          }, "b".repeat(64))
        }
      });
    }, {
      reportId: fixture.reportId,
      userId: fixture.userId,
      orgId: fixture.orgId,
      workspaceId: fixture.workspaceId
    });

    // Reopen the history panel with persisted-looking but synthetic audit rows.
    await page.locator('.ag-nav-item[data-tab="reports"]').click();
    reportRow = page.locator('tr[data-filter-row="report"]').filter({ hasText: "SIL Synthetic Guided Finding Report" });
    await reportRow.waitFor({ state: "visible", timeout: 15000 });
    await reportRow.locator('[data-action="view-report-history"]').click();

    const historyPanel = page.locator("#reportHistoryPanel");
    await historyPanel.getByText("2 recorded versions").waitFor({ state: "visible", timeout: 15000 });
    await historyPanel.getByText("CHANGES DETECTED").waitFor({ state: "visible", timeout: 15000 });
    assert.match(await historyPanel.innerText(), /v1[\s\S]*v2|v2[\s\S]*v1/i,
      "The history table must render both synthetic version receipts.");
    const evidenceDiff = historyPanel.locator('[aria-label="Evidence difference between report versions"]');
    await evidenceDiff.waitFor({ state: "visible" });
    assert.match(await evidenceDiff.innerText(), /Platforms/);
    assert.match(await evidenceDiff.innerText(), /Facebook/);
    assert.match(await evidenceDiff.innerText(), /Instagram/);

    graph = page.locator("#sil-eg-graph");
    const versionDetails = graph.locator('details.ag-eg-node').filter({
      has: page.locator('[data-action="investigate-evidence-node"][data-node-id^="version:sil-mock-version-"]')
    });
    assert.equal(await versionDetails.count(), 2,
      "The graph must include both historical report-version nodes.");
    const oldVersionNode = graph.locator('details.ag-eg-node:has([data-action="investigate-evidence-node"][data-node-id="version:sil-mock-version-1"])');
    assert.equal(await oldVersionNode.count(), 1,
      "The graph must expose the first historical version as a distinct node.");
    await oldVersionNode.locator("summary").click();
    assert.match(await oldVersionNode.innerText(), /Stale/,
      "The first report-version receipt must remain visibly stale against the current snapshot.");
    assert.match(await graph.locator("#sil-eg-stage-reviews").innerText(), /Stale/,
      "The historical analyst-review binding must be marked stale.");

    // Guided finding inspection must remain available from the populated
    // version-history screen and still resolve the exact current observations.
    findingDetails = graph.locator('details.ag-eg-node').filter({
      has: page.locator('[data-action="investigate-evidence-node"][data-node-id^="finding:movement:"]')
    });
    assert.equal(await findingDetails.count(), 1);
    await findingDetails.locator("summary").click();
    await findingDetails.locator('[data-action="investigate-evidence-node"]').click();
    historyFindingPanel = page.locator("#sil-finding-investigation");
    await historyFindingPanel.waitFor({ state: "visible", timeout: 15000 });
    assert.match(await historyFindingPanel.innerText(), /EXACT SERIES MATCH/);
    assert.match(await historyFindingPanel.locator(".ag-ei-summary").innerText(), /LOADED OBSERVATIONS\s+2/i);
    assert.equal((await historyFindingPanel.innerText()).includes("synthetic.invalid"), false,
      "Historical inspection must not expose raw source URLs.");

    // A valid summary can name a current dimension value that is not represented
    // by any current Evidence Graph series. The diff must not offer a guessed
    // stage-level or historical-value jump in that case.
    await page.evaluate(() => {
      const version = window.__SIL_TEST_FIXTURE__.tables.audit_events.find(event =>
        event.audit_event_id === "sil-mock-version-2");
      version.metadata.evidence_summary.dimensions.platforms = ["SIL-No-Current-Series-Target"];
    });
    await page.locator('.ag-nav-item[data-tab="reports"]').click();
    reportRow = page.locator('tr[data-filter-row="report"]').filter({ hasText: "SIL Synthetic Guided Finding Report" });
    await reportRow.locator('[data-action="view-report-history"]').click();
    await historyPanel.getByRole("cell", { name: "SIL-No-Current-Series-Target", exact: true }).waitFor({
      state: "visible", timeout: 15000
    });
    await historyPanel.locator('[aria-label="Evidence difference between report versions"]').waitFor({ state: "visible" });
    const noTargetPlatformRow = historyPanel.locator('[aria-label="Evidence difference between report versions"] tbody tr').filter({
      hasText: "Platforms"
    });
    assert.equal(await noTargetPlatformRow.locator("a").count(), 0,
      "A dimension diff without an exact current series node must not expose a guessed graph jump.");
    assert.match(await noTargetPlatformRow.innerText(), /No exact current series node/);

    // A v1 envelope with missing required fields is not a safe basis for a
    // field-level comparison; the UI must say NOT AVAILABLE instead of showing
    // missing dimensions as removals.
    await page.evaluate(() => {
      const version = window.__SIL_TEST_FIXTURE__.tables.audit_events.find(event =>
        event.audit_event_id === "sil-mock-version-2");
      delete version.metadata.evidence_summary.dimensions.platforms;
    });
    await page.locator('.ag-nav-item[data-tab="reports"]').click();
    reportRow = page.locator('tr[data-filter-row="report"]').filter({ hasText: "SIL Synthetic Guided Finding Report" });
    await reportRow.locator('[data-action="view-report-history"]').click();
    const unavailableDiff = historyPanel.locator(".ag-evidence-diff-card");
    await unavailableDiff.getByText("NOT AVAILABLE").waitFor({ state: "visible", timeout: 15000 });
    assert.match(await unavailableDiff.innerText(), /incomplete evidence summary/i);
    assert.equal(await unavailableDiff.locator("tbody tr").count(), 0,
      "No field-level changes may be shown for an incomplete summary.");

    const finalWrites = await page.evaluate(() => window.__SIL_TEST_WRITES__);
    assert.equal(finalWrites.length, 1,
      "History browsing and graph selection must not create additional audit writes.");

    assert.deepEqual(neonNetworkRequests, [], "The synthetic test must never contact a live Neon host.");
    assert.deepEqual(pageErrors, [], "The interactive workflow must not produce uncaught browser errors.");

    console.log("PASS: protected Agency Desk code path exercised with an in-memory authenticated Neon mock");
    console.log("PASS: no-version Report Version History exposes finding investigation and exact observations");
    console.log("PASS: two synthetic version receipts render an Evidence Diff and remain linked to stale historical review metadata");
    console.log("PASS: finding investigation remains available from populated Version History and uses the current exact observation snapshot");
    console.log("PASS: unmatched current dimension values do not create guessed Evidence Graph navigation");
    console.log("PASS: incomplete v1 evidence summaries render an explicit NOT AVAILABLE state");
    console.log("PASS: normalized rows produce one report finding in the interactive Evidence Graph");
    console.log("PASS: finding investigation displays the two exact supporting observations without raw source URLs");
    console.log("PASS: Use this finding in analyst review links the finding to the existing review form");
    console.log("PASS: changes-requested review appends only compact finding metadata to the in-memory audit log");
    console.log("PASS: no live Neon requests, credentials, real staging writes, or uncaught browser errors");

    await context.close();
  } finally {
    if (browser) await browser.close();
    await new Promise(resolve => server.close(resolve));
  }
}

main().catch(error => {
  console.error("SIL guided finding mock acceptance failed: " + (error.stack || error.message || String(error)));
  process.exitCode = 1;
});
