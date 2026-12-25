#!/usr/bin/env node
"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { chromium } = require("playwright");
const { verifyNeonJwt } = require("./neon-jwt-verifier.cjs");
const INTERACTIVE_AUTH = process.env.SIL_INTERACTIVE_AUTH !== "0";
const AUTH_URL = process.env.SIL_NEON_AUTH_URL || "https://ep-old-waterfall-bilhkvhk.neonauth.c-5.ap-southeast-1.aws.neon.tech/social_intelligence/auth";
const JWKS_URL = process.env.SIL_NEON_JWKS_URL || AUTH_URL.replace(/\\/+$/, "") + "/.well-known/jwks.json";

const APP_URL = (process.env.SIL_STAGING_APP_URL || "https://sil-agency-ui-preview.vercel.app/agency.html").replace(/\/+$/, "");
const APP_ORIGIN = new URL(APP_URL).origin;
const BYPASS_SECRET = process.env.VERCEL_AUTOMATION_BYPASS_SECRET || "";
const USER_A_EMAIL = process.env.SIL_STAGING_TEST_USER_A_EMAIL || "";
const USER_A_PASSWORD = process.env.SIL_STAGING_TEST_USER_A_PASSWORD || "";
const USER_B_EMAIL = process.env.SIL_STAGING_TEST_USER_B_EMAIL || "";
const USER_B_PASSWORD = process.env.SIL_STAGING_TEST_USER_B_PASSWORD || "";

const TEST_ORG = "SIL CI AUTH ACCEPTANCE - NOT CUSTOMER DATA";
const TEST_WORKSPACE = "SIL CI AUTH ACCEPTANCE WORKSPACE";
const TEST_CLIENT = "SIL CI Test Brand - Not a Customer";
const TEST_DATASET = "SIL CI Explicit Synthetic Dataset";
const TEST_REPORT = "SIL CI Synthetic Delivery-Block Report";
const FIXTURE_FILE = "sil-ci-explicit-synthetic-fixture.csv";
const FIXTURE_SOURCE = "SYNTHETIC-DEMO-NOT-REAL-SIL-CI-ONLY";

const results = [];
const pageErrors = [];

function record(name, detail) {
  results.push({ name, detail: detail || "passed" });
  console.log("PASS: " + name + (detail ? " — " + detail : ""));
}

function writeSummary() {
  const outDir = path.join(process.cwd(), "test-results");
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(
    path.join(outDir, "sil-local-authenticated-acceptance.json"),
    JSON.stringify({ completed_at: new Date().toISOString(), results }, null, 2)
  );
  if (process.env.GITHUB_STEP_SUMMARY) {
    const lines = [
      "## SIL authenticated staging acceptance",
      "",
      ...results.map(item => "- **PASS** " + item.name + (item.detail ? " — " + item.detail : "")),
      "",
      "Synthetic fixtures were explicitly marked and the product delivery blocker was expected."
    ];
    fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, lines.join("\n") + "\n");
  }
}

async function jwtSubject(authorizationHeader) {
  assert.ok(authorizationHeader && authorizationHeader.startsWith("Bearer "), "A Neon Data API bearer token was not observed.");
  const token = authorizationHeader.slice("Bearer ".length);
  const verified = await verifyNeonJwt(token, { jwksUrl: JWKS_URL });
  record("Neon JWT cryptographic verification", "signature, key ID, issuer host and expiry verified against the configured Neon JWKS");
  return verified.subject;
}

function attachDataApiCapture(page) {
  const capture = { authorization: "", apiBase: "", apiKey: "", acceptProfile: "sil", contentProfile: "sil" };
  page.on("request", request => {
    const url = request.url();
    if (!url.includes("/rest/v1/")) return;
    const headers = request.headers();
    if (headers.authorization && headers.authorization.startsWith("Bearer ")) {
      capture.authorization = headers.authorization;
      capture.apiKey = headers.apikey || "";
      // Preserve the schema used by the live Neon client. The staging Data API
      // exposes only the sil schema; keep that value if a request omits a profile.
      capture.acceptProfile = headers["accept-profile"] || "sil";
      capture.contentProfile = headers["content-profile"] || "sil";
      const parsed = new URL(url);
      const marker = "/rest/v1";
      const markerIndex = parsed.pathname.indexOf(marker);
      if (markerIndex >= 0) {
        capture.apiBase = parsed.origin + parsed.pathname.slice(0, markerIndex + marker.length);
      }
    }
  });
  page.on("pageerror", error => pageErrors.push(error.message || "uncaught browser error"));
  return capture;
}

async function waitForDataApiCapture(page, capture, label) {
  for (let attempt = 0; attempt < 100; attempt++) {
    if (capture.authorization && capture.apiBase) return;
    await page.waitForTimeout(250);
  }
  const toast = await page.locator("#agencyToast").innerText().catch(() => "");
  throw new Error(label + " did not make an authenticated Data API request. " + toast);
}

async function createProtectedContext(browser) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  if (BYPASS_SECRET) {
    await context.route(APP_ORIGIN + "/**", async route => {
      const headers = {
        ...route.request().headers(),
        "x-vercel-protection-bypass": BYPASS_SECRET,
        "x-vercel-set-bypass-cookie": "true"
      };
      await route.continue({ headers });
    });
  }
  return context;
}

async function signIn(browser, email, password, label) {
  const context = await createProtectedContext(browser);
  const page = await context.newPage();
  const capture = attachDataApiCapture(page);

  const response = await page.goto(APP_URL, { waitUntil: "domcontentloaded", timeout: 45000 });
  if (!INTERACTIVE_AUTH) {
    assert.equal(response && response.status(), 200,
      label + " could not open the protected staging UI. Check the Vercel automation bypass secret.");
    await page.locator("#authForm").waitFor({ state: "visible", timeout: 20000 });
    await page.locator('[data-auth-mode="signin"]').click();
    await page.locator("#authEmail").fill(email);
    await page.locator("#authPassword").fill(password);
    await page.locator("#authSubmit").click();
    await page.waitForFunction(() => {
      const setup = document.querySelector("#setupScreen");
      const workspace = document.querySelector("#workspaceScreen");
      return Boolean((setup && !setup.hidden) || (workspace && !workspace.hidden));
    }, null, { timeout: 60000 });
  } else {
    console.log("\\n[" + label + "] Complete Vercel SSO in the browser if prompted.");
    await page.waitForFunction(() => {
      const visible = selector => { const el = document.querySelector(selector); return Boolean(el && !el.hidden); };
      return visible("#authForm") || visible("#setupScreen") || visible("#workspaceScreen");
    }, null, { timeout: 600000 });
    if (await page.locator("#authForm").isVisible().catch(() => false)) {
      console.log("[" + label + "] Sign in (or create the dedicated non-production account), complete the email OTP in the browser, and wait for the workspace/setup screen. No password or OTP is read by this runner.");
      await page.waitForFunction(() => {
        const setup = document.querySelector("#setupScreen");
        const workspace = document.querySelector("#workspaceScreen");
        return Boolean((setup && !setup.hidden) || (workspace && !workspace.hidden));
      }, null, { timeout: 600000 });
    }
  }

  await waitForDataApiCapture(page, capture, label);
  const subject = await jwtSubject(capture.authorization);
  return { context, page, capture, subject };
}

async function ensureTestWorkspace(page, label) {
  const setup = page.locator("#setupScreen");
  if (await setup.isVisible()) {
    const orgNameIsHidden = await page.locator("#orgNameWrap").evaluate(element => element.hidden);
    assert.equal(orgNameIsHidden, false,
      label + " test account already has an organization but no workspace. Use a fresh dedicated test identity.");
    await page.locator("#orgName").fill(TEST_ORG);
    await page.locator("#workspaceName").fill(TEST_WORKSPACE);
    await page.locator("#setupForm button[type='submit']").click();
    await page.waitForFunction(() => {
      const workspace = document.querySelector("#workspaceScreen");
      return Boolean(workspace && !workspace.hidden);
    }, null, { timeout: 60000 });
  }

  const organizationName = (await page.locator("#organizationCrumb").innerText()).trim();
  const workspaceName = (await page.locator("#workspaceHeading").innerText()).trim();
  assert.equal(organizationName, TEST_ORG,
    label + " identity is attached to a different organization; refusing to add CI fixtures there.");
  assert.equal(workspaceName, TEST_WORKSPACE,
    label + " identity is attached to a different workspace; refusing to add CI fixtures there.");
  record(label + " authenticated workspace", "dedicated non-customer organization and workspace");
}

async function openTab(page, tab) {
  await page.locator('.ag-nav-item[data-tab="' + tab + '"]').first().click();
  await page.locator("#workspaceContent").waitFor({ state: "visible" });
}

async function ensureClient(page) {
  await openTab(page, "clients");
  const matching = page.locator('tr[data-filter-row="client"]').filter({ hasText: TEST_CLIENT });
  let count = await matching.count();
  if (count === 0) {
    const form = page.locator("#clientForm");
    await form.locator('input[name="name"]').fill(TEST_CLIENT);
    await form.locator('input[name="industry"]').fill("Internal CI test fixture");
    await form.locator('input[name="market_region"]').fill("Non-customer staging");
    await form.locator('button[type="submit"]').click();
    await page.waitForFunction(name => {
      return Array.from(document.querySelectorAll('tr[data-filter-row="client"]'))
        .some(row => row.innerText.includes(name));
    }, TEST_CLIENT, { timeout: 60000 });
  }
  count = await matching.count();
  assert.equal(count, 1, "Expected exactly one dedicated CI client record.");
  const id = await matching.first().getAttribute("data-palette-id");
  assert.ok(id, "The CI client row did not expose its record identifier.");
  record("A created/read the CI client", "workspace-scoped client record");
  return id;
}

async function ensureDataset(page, clientId) {
  await openTab(page, "data");
  const matching = page.locator('tr[data-filter-row="dataset"]').filter({ hasText: TEST_DATASET });
  let count = await matching.count();
  if (count === 0) {
    const form = page.locator("#datasetForm");
    await form.locator('input[name="name"]').fill(TEST_DATASET);
    await form.locator('select[name="client_id"]').selectOption(clientId);
    await form.locator('textarea[name="description"]').fill(
      "CI-only dataset containing explicitly synthetic records. Never use as customer evidence."
    );
    await form.locator('input[name="retention_days"]').fill("365");
    await form.locator('button[type="submit"]').click();
    await page.waitForFunction(name => {
      return Array.from(document.querySelectorAll('tr[data-filter-row="dataset"]'))
        .some(row => row.innerText.includes(name));
    }, TEST_DATASET, { timeout: 60000 });
  }
  count = await matching.count();
  assert.equal(count, 1, "Expected exactly one dedicated CI dataset record.");
  const id = await matching.first().getAttribute("data-palette-id");
  assert.ok(id, "The CI dataset row did not expose its record identifier.");
  record("A created/read the CI dataset", "customer-owned staging fixture dataset with 365-day future-import metadata");
  return id;
}

function fixtureCsv() {
  const headers = [
    "platform", "entity_type", "entity_name", "entity_key", "topic_key",
    "metric_key", "metric_value", "metric_unit", "period_start", "period_end",
    "observed_at", "sample_size", "data_scope", "source_reference"
  ];
  const row = [
    "instagram", "brand", "SIL CI Test Brand", "sil-ci-test-brand", "ci-test",
    "post_views", "1200", "views", "2026-12-01", "2026-12-07",
    "2026-12-07T23:59:59Z", "25", "synthetic_demo_only", FIXTURE_SOURCE
  ];
  return headers.join(",") + "\n" + row.join(",") + "\n";
}

async function importSyntheticFixture(page, datasetId) {
  await openTab(page, "data");
  const importForm = page.locator("#importForm");
  await importForm.locator('select[name="dataset_id"]').selectOption(datasetId);
  const beforeCount = await page.locator("#workspaceContent tr").filter({ hasText: FIXTURE_FILE }).count();
  await importForm.locator('input[type="file"][name="file"]').setInputFiles({
    name: FIXTURE_FILE,
    mimeType: "text/csv",
    buffer: Buffer.from(fixtureCsv(), "utf8")
  });

  await page.locator("#csvPreflight").getByText("LOCAL CSV PREFLIGHT").waitFor({ state: "visible", timeout: 30000 });
  const preflightText = await page.locator("#csvPreflight").innerText();
  assert.ok(preflightText.includes("Synthetic demonstration rows detected"),
    "CSV preflight did not recognize the explicitly synthetic fixture.");
  assert.ok(preflightText.includes(FIXTURE_SOURCE),
    "CSV preflight did not display the synthetic fixture source reference.");
  await importForm.locator("#importReviewConfirmed").check();
  await importForm.locator("#importSubmitButton").click();

  await page.waitForFunction(args => {
    const rows = Array.from(document.querySelectorAll("#workspaceContent tr"))
      .filter(row => row.innerText.includes(args.fileName));
    return rows.length > args.beforeCount && rows.some(row => /\bcompleted\b/i.test(row.innerText));
  }, { fileName: FIXTURE_FILE, beforeCount }, { timeout: 90000 });

  record("A imported the explicitly synthetic aggregate fixture",
    "local preflight passed; the fixture remains marked synthetic and cannot become client evidence");
}

async function ensureReport(page, datasetId) {
  await openTab(page, "reports");
  const matching = page.locator('tr[data-filter-row="report"]').filter({ hasText: TEST_REPORT });
  let count = await matching.count();
  if (count === 0) {
    const form = page.locator("#reportForm");
    await form.locator('input[name="report_name"]').fill(TEST_REPORT);
    await form.locator('select[name="report_type"]').selectOption("brand_performance");
    await form.locator('select[name="dataset_id"]').selectOption(datasetId);
    await form.locator('input[name="report_period_start"]').fill("2026-12-01");
    await form.locator('input[name="report_period_end"]').fill("2026-12-07");
    await form.locator('input[name="business_question"]').fill(
      "CI safety check: prove explicitly synthetic evidence cannot be approved or delivered."
    );
    await form.locator('input[name="primary_entity"]').fill("SIL CI Test Brand");
    await form.locator('button[type="submit"]').click();
    await page.waitForFunction(name => {
      return Array.from(document.querySelectorAll('tr[data-filter-row="report"]'))
        .some(row => row.innerText.includes(name));
    }, TEST_REPORT, { timeout: 60000 });
  }
  count = await matching.count();
  assert.equal(count, 1, "Expected exactly one dedicated CI report brief.");
  const id = await matching.first().getAttribute("data-palette-id");
  assert.ok(id, "The CI report row did not expose its record identifier.");
  record("A created/read the CI report brief", "stable report brief reused across CI runs");
  return id;
}

function apiUrl(base, table, query) {
  const url = new URL(base + "/" + table);
  for (const [key, value] of Object.entries(query || {})) url.searchParams.set(key, value);
  return url.toString();
}

function apiHeaders(capture, authorization) {
  const headers = {
    Authorization: authorization,
    Accept: "application/json",
    "Accept-Profile": capture.acceptProfile || "sil",
    "Content-Profile": capture.contentProfile || "sil"
  };
  if (capture.apiKey) headers.apikey = capture.apiKey;
  return headers;
}

async function dataApiGet(capture, authorization, table, query) {
  const response = await fetch(apiUrl(capture.apiBase, table, query), {
    method: "GET",
    headers: apiHeaders(capture, authorization)
  });
  const body = await response.json().catch(() => null);
  return { response, body };
}

async function main() {
  assert.equal(APP_ORIGIN, "https://sil-agency-ui-preview.vercel.app", "Refusing to run authenticated tests outside the approved non-production Agency Desk origin.");
  if (!INTERACTIVE_AUTH) {
    assert.ok(BYPASS_SECRET, "Missing VERCEL_AUTOMATION_BYPASS_SECRET.");
    assert.ok(USER_A_EMAIL && USER_A_PASSWORD, "Missing SIL_STAGING_TEST_USER_A_EMAIL or SIL_STAGING_TEST_USER_A_PASSWORD.");
    assert.ok(USER_B_EMAIL && USER_B_PASSWORD, "Missing SIL_STAGING_TEST_USER_B_EMAIL or SIL_STAGING_TEST_USER_B_PASSWORD.");
    assert.notEqual(USER_A_EMAIL.toLowerCase(), USER_B_EMAIL.toLowerCase(), "The two staging test identities must be different users.");
  } else {
    console.log("SIL local acceptance: headed browser, human-entered Vercel SSO and Neon sign-in/OTP; no stored credentials or Vercel bypass secret.");
    console.log("Use two dedicated, disposable, non-production Neon Auth identities. Identity A must have no existing organization/workspace.");
  }

  const browser = await chromium.launch({ headless: !INTERACTIVE_AUTH });
  let contextA, contextB;
  try {
    const userA = await signIn(browser, USER_A_EMAIL, USER_A_PASSWORD, "Identity A");
    contextA = userA.context;
    assert.ok(userA.capture.apiBase, "Could not identify the staging Data API endpoint.");
    await ensureTestWorkspace(userA.page, "Identity A");

    const clientId = await ensureClient(userA.page);
    const datasetId = await ensureDataset(userA.page, clientId);
    await importSyntheticFixture(userA.page, datasetId);
    const reportId = await ensureReport(userA.page, datasetId);

    const ownClient = await dataApiGet(userA.capture, userA.capture.authorization, "clients", {
      select: "client_id,org_id,workspace_id,created_by",
      client_id: "eq." + clientId
    });
    assert.equal(ownClient.response.status, 200, "Identity A could not read its own client through the Neon Data API.");
    assert.ok(Array.isArray(ownClient.body) && ownClient.body.length === 1, "Identity A could not read back exactly one client.");
    const tenant = ownClient.body[0];

    const ownRows = await dataApiGet(userA.capture, userA.capture.authorization, "dataset_records", {
      select: "record_id,import_id,data_scope,source_reference",
      dataset_id: "eq." + datasetId
    });
    assert.equal(ownRows.response.status, 200, "Identity A could not read its own normalized dataset records.");
    assert.ok(Array.isArray(ownRows.body) && ownRows.body.length >= 1, "The imported normalized record was not persisted.");
    assert.ok(ownRows.body.every(row => row.data_scope === "synthetic_demo_only"), "A CI fixture row lost its explicit synthetic marker.");

    const imports = await dataApiGet(userA.capture, userA.capture.authorization, "dataset_imports", {
      select: "import_id,import_status,imported_rows,file_name",
      dataset_id: "eq." + datasetId,
      file_name: "eq." + FIXTURE_FILE,
      order: "created_at.desc",
      limit: "5"
    });
    assert.equal(imports.response.status, 200, "Identity A could not read back the import manifest.");
    assert.ok(Array.isArray(imports.body) && imports.body.length >= 1, "The completed import manifest was not persisted.");
    assert.ok(imports.body.some(item => item.import_status === "completed"), "No completed import manifest was found.");
    record("A verified Data API persistence", "client, dataset row and completed import manifest were read back with A's own signed session token");

    const savedReport = await dataApiGet(userA.capture, userA.capture.authorization, "saved_reports", {
      select: "report_id,report_name,report_config",
      report_id: "eq." + reportId
    });
    assert.equal(savedReport.response.status, 200, "Identity A could not read back the report brief.");
    assert.ok(Array.isArray(savedReport.body) && savedReport.body.length === 1, "The report brief was not persisted.");
    assert.equal(savedReport.body[0].report_config.dataset_id, datasetId, "The report brief is linked to a different dataset.");

    await userA.page.locator('button[data-action="open-client-workflow"][data-id="' + reportId + '"]').click();
    await userA.page.locator("#analystReviewForm").waitFor({ state: "visible", timeout: 45000 });
    const reviewPanelText = await userA.page.locator("#reportHistoryPanel").innerText();
    assert.ok(reviewPanelText.includes("Synthetic demonstration observations are included"),
      "The report review did not detect the synthetic evidence blocker.");
    const approvalOption = userA.page.locator('#analystReviewForm select[name="decision"] option[value="approved"]');
    assert.equal(await approvalOption.isDisabled(), true,
      "The application unexpectedly enabled approval for synthetic evidence.");

    await userA.page.locator('#analystReviewForm select[name="decision"]').selectOption("changes_requested");
    await userA.page.locator('#analystReviewForm textarea[name="notes"]').fill(
      "CI-only synthetic fixture. This is fabricated test data, not customer evidence, not source-verified, and not authorized for client delivery. Approval must remain blocked."
    );
    await userA.page.locator('#analystReviewForm button[type="submit"]').click();
    await userA.page.locator("#agencyToast").filter({ hasText: "Changes requested and recorded" }).waitFor({ state: "visible", timeout: 45000 });
    record("A exercised analyst review", "synthetic-evidence blocker visible; the approval choice was disabled; changes-requested review persisted");

    await userA.page.locator('button[data-action="generate-report"][data-id="' + reportId + '"]').click();
    await userA.page.waitForFunction(() => {
      const toast = document.querySelector("#agencyToast");
      return Boolean(toast && /synthetic demonstration rows/i.test(toast.innerText));
    }, null, { timeout: 45000 });

    const reviews = await dataApiGet(userA.capture, userA.capture.authorization, "audit_events", {
      select: "audit_event_id,action,target_id,metadata",
      target_type: "eq.saved_report",
      target_id: "eq." + reportId,
      action: "eq.report.analyst.reviewed",
      order: "occurred_at.desc",
      limit: "10"
    });
    assert.equal(reviews.response.status, 200, "Identity A could not read back the private analyst-review event.");
    assert.ok(Array.isArray(reviews.body) && reviews.body.some(event => event.metadata && event.metadata.decision === "changes_requested"),
      "The changes-requested analyst review event was not persisted.");

    const passports = await dataApiGet(userA.capture, userA.capture.authorization, "audit_events", {
      select: "audit_event_id,action,target_id,metadata",
      target_type: "eq.saved_report",
      target_id: "eq." + reportId,
      action: "eq.report.passport.generated",
      limit: "10"
    });
    assert.equal(passports.response.status, 200, "Identity A could not query report version history.");
    assert.ok(Array.isArray(passports.body) && passports.body.length === 0,
      "A Passport/version receipt was generated for synthetic-only evidence; the delivery gate failed.");

    record("Synthetic delivery safeguard", "report generation was rejected and no Evidence Passport/version receipt was written");

    const userB = await signIn(browser, USER_B_EMAIL, USER_B_PASSWORD, "Identity B");
    contextB = userB.context;
    assert.notEqual(userA.subject, userB.subject, "The two staging test accounts resolved to the same JWT subject.");
    assert.equal(userA.capture.apiBase, userB.capture.apiBase, "The two accounts reached different Neon Data API endpoints.");

    const crossClient = await dataApiGet(userB.capture, userB.capture.authorization, "clients", {
      select: "client_id,org_id,workspace_id",
      client_id: "eq." + clientId
    });
    assert.equal(crossClient.response.status, 200, "Identity B's cross-tenant client read did not return a normal RLS-filtered response.");
    assert.deepEqual(crossClient.body, [], "Identity B can read Identity A's client.");

    const crossDataset = await dataApiGet(userB.capture, userB.capture.authorization, "datasets", {
      select: "dataset_id,org_id,workspace_id",
      dataset_id: "eq." + datasetId
    });
    assert.equal(crossDataset.response.status, 200, "Identity B's cross-tenant dataset read did not return a normal RLS-filtered response.");
    assert.deepEqual(crossDataset.body, [], "Identity B can read Identity A's dataset.");

    const unauthorizedName = "SIL CI unauthorized cross-tenant write";
    const writeResponse = await fetch(apiUrl(userA.capture.apiBase, "clients", {}), {
      method: "POST",
      headers: {
        ...apiHeaders(userB.capture, userB.capture.authorization),
        "Content-Type": "application/json",
        Prefer: "return=representation"
      },
      body: JSON.stringify({
        org_id: tenant.org_id,
        workspace_id: tenant.workspace_id,
        name: unauthorizedName,
        industry: "Unauthorized CI probe",
        market_region: "Must be rejected",
        created_by: userB.subject
      })
    });
    assert.ok([401, 403].includes(writeResponse.status),
      "Identity B's cross-tenant client write was not rejected with HTTP 401/403.");

    const unauthorizedRow = await dataApiGet(userA.capture, userA.capture.authorization, "clients", {
      select: "client_id,name",
      name: "eq." + unauthorizedName
    });
    assert.equal(unauthorizedRow.response.status, 200, "Identity A could not verify the rejected write left no row.");
    assert.deepEqual(unauthorizedRow.body, [], "The rejected cross-tenant write left a client row.");
    record("Two-user RLS isolation", "B's JWT saw zero of A's client/dataset and its cross-tenant insert was denied");

    assert.deepEqual(pageErrors, [], "A browser page raised an uncaught JavaScript error.");
    record("Browser runtime", "no uncaught JavaScript page errors");
    writeSummary();
  } finally {
    if (contextB) await contextB.close().catch(() => {});
    if (contextA) await contextA.close().catch(() => {});
    await browser.close().catch(() => {});
  }
}

main().catch(error => {
  console.error("SIL authenticated staging acceptance failed: " + (error.message || String(error)));
  try { writeSummary(); } catch {}
  process.exitCode = 1;
});
