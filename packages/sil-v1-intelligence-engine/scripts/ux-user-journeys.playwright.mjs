import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, test } from "node:test";
import { chromium } from "playwright";

const repoRoot = resolve(fileURLToPath(new URL("../../..", import.meta.url)));
const webRoot = resolve(repoRoot, "src");
const mimeTypes = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".txt": "text/plain; charset=utf-8",
  ".webp": "image/webp"
};

let server;
let browser;
let baseUrl;

const neonMock = `
const tables = {
  organizations: [],
  organization_members: [],
  workspaces: [],
  workspace_members: [],
  clients: [],
  datasets: [],
  dataset_imports: [],
  dataset_records: [],
  saved_reports: [],
  source_connections: [],
  audit_events: [],
  metric_definitions: [
    { metric_key: "post_views", display_name: "Post views", unit_family: "count", active: true },
    { metric_key: "likes", display_name: "Likes", unit_family: "count", active: true },
    { metric_key: "comments", display_name: "Comments", unit_family: "count", active: true }
  ]
};
const calls = [];
let actor = null;
let sequence = 0;
const primaryKeys = {
  organizations: "org_id",
  organization_members: "organization_member_id",
  workspaces: "workspace_id",
  workspace_members: "workspace_member_id",
  clients: "client_id",
  datasets: "dataset_id",
  dataset_imports: "import_id",
  dataset_records: "record_id",
  saved_reports: "report_id",
  source_connections: "source_connection_id"
};
const ids = () => "qa-" + (++sequence);
const matches = (row, filters) => filters.every(filter => {
  if (filter.kind === "eq") return String(row[filter.key] ?? "") === String(filter.value ?? "");
  if (filter.kind === "in") return filter.values.some(value => String(value) === String(row[filter.key] ?? ""));
  return true;
});
function makeRow(table, input) {
  const row = { ...input };
  const key = primaryKeys[table];
  if (key && !row[key]) row[key] = ids();
  if (!row.created_at) row.created_at = new Date().toISOString();
  return row;
}
class Query {
  constructor(table) {
    this.table = table;
    this.operation = "select";
    this.payload = null;
    this.filters = [];
    this.maxRows = null;
    this.orderBy = null;
    this.isSingle = false;
  }
  select() { return this; }
  insert(value) { this.operation = "insert"; this.payload = value; return this; }
  update(value) { this.operation = "update"; this.payload = value; return this; }
  delete() { this.operation = "delete"; return this; }
  eq(key, value) { this.filters.push({ kind: "eq", key, value }); return this; }
  in(key, values) { this.filters.push({ kind: "in", key, values: [...(values || [])] }); return this; }
  order(key, options = {}) { this.orderBy = { key, ascending: options.ascending !== false }; return this; }
  limit(value) { this.maxRows = Number(value); return this; }
  single() { this.isSingle = true; return this; }
  maybeSingle() { this.isSingle = true; return this; }
  async execute() {
    const rows = tables[this.table] || (tables[this.table] = []);
    let result = [];
    if (this.operation === "insert") {
      const payloads = Array.isArray(this.payload) ? this.payload : [this.payload];
      result = payloads.map(item => {
        const row = makeRow(this.table, item || {});
        rows.push(row);
        return row;
      });
      calls.push({ table: this.table, operation: "insert", count: result.length });
    } else if (this.operation === "update") {
      result = rows.filter(row => matches(row, this.filters));
      for (const row of result) Object.assign(row, this.payload || {});
      calls.push({ table: this.table, operation: "update", count: result.length });
    } else if (this.operation === "delete") {
      result = rows.filter(row => matches(row, this.filters));
      for (const row of result) rows.splice(rows.indexOf(row), 1);
      calls.push({ table: this.table, operation: "delete", count: result.length });
    } else {
      result = rows.filter(row => matches(row, this.filters));
      if (this.orderBy) {
        const { key, ascending } = this.orderBy;
        result = [...result].sort((a, b) => {
          const value = String(a[key] ?? "").localeCompare(String(b[key] ?? ""));
          return ascending ? value : -value;
        });
      }
      if (Number.isFinite(this.maxRows)) result = result.slice(0, this.maxRows);
    }
    return { data: this.isSingle ? (result[0] || null) : result, error: null };
  }
  then(resolve, reject) { return this.execute().then(resolve, reject); }
}
async function createAgencyWorkspace(args) {
  const organizationId = args.p_org_id || ids();
  let org = tables.organizations.find(row => row.org_id === organizationId);
  if (!org) {
    org = makeRow("organizations", {
      org_id: organizationId,
      name: args.p_organization_name || "QA Organization",
      owner_subject: actor?.id,
      plan_key: "free"
    });
    tables.organizations.push(org);
  }
  if (!tables.organization_members.some(row => row.org_id === organizationId && row.user_subject === actor?.id)) {
    tables.organization_members.push(makeRow("organization_members", {
      org_id: organizationId, user_subject: actor?.id, member_role: "owner"
    }));
  }
  const workspaceId = ids();
  const workspace = makeRow("workspaces", {
    workspace_id: workspaceId,
    org_id: organizationId,
    name: args.p_workspace_name,
    slug: "qa-workspace",
    timezone: args.p_timezone || "Asia/Kolkata",
    created_by: actor?.id
  });
  tables.workspaces.push(workspace);
  tables.workspace_members.push(makeRow("workspace_members", {
    org_id: organizationId,
    workspace_id: workspaceId,
    user_subject: actor?.id,
    member_role: "workspace_admin",
    added_by: actor?.id
  }));
  return [{ organization_id: organizationId, workspace_id: workspaceId }];
}
globalThis.__silQa = { tables, calls };
export function createClient() {
  return {
    auth: {
      getSession: async () => ({
        data: { user: actor, session: actor ? { token: "qa-token" } : null },
        error: null
      }),
      signIn: {
        email: async ({ email }) => {
          actor = { id: "qa-user-01", email: email || "qa@example.test" };
          return { data: { user: actor }, error: null };
        }
      },
      signUp: { email: async () => ({ data: {}, error: null }) },
      emailOtp: { verifyEmail: async () => {
        actor = { id: "qa-user-01", email: "qa@example.test" };
        return { data: { user: actor }, error: null };
      } },
      signOut: async () => { actor = null; return { data: {}, error: null }; }
    },
    from: table => new Query(table),
    rpc: async (name, args) => {
      calls.push({ operation: "rpc", name });
      if (name === "create_agency_workspace") return { data: await createAgencyWorkspace(args), error: null };
      return { data: [], error: null };
    }
  };
}
`;

async function openPage(options = {}) {
  const context = await browser.newContext({
    viewport: options.viewport || { width: 1440, height: 960 },
    reducedMotion: options.reducedMotion || "reduce"
  });
  const page = await context.newPage();
  const pageErrors = [];
  page.on("pageerror", error => pageErrors.push(error.message));
  await page.route("https://esm.sh/**", async route => {
    if (route.request().url().includes("@neon/neon-js@0.10.3")) {
      await route.fulfill({
        status: 200,
        contentType: "text/javascript; charset=utf-8",
        body: neonMock
      });
      return;
    }
    await route.continue();
  });
  return { context, page, pageErrors };
}

async function assertNoHorizontalOverflow(page, label) {
  const metrics = await page.evaluate(() => {
    const offenders = [...document.querySelectorAll("body *")].map(element => {
      const rect = element.getBoundingClientRect();
      const style = getComputedStyle(element);
      return {
        tag: element.tagName.toLowerCase(),
        id: element.id || "",
        className: typeof element.className === "string" ? element.className.slice(0, 100) : "",
        left: Math.round(rect.left),
        right: Math.round(rect.right),
        width: Math.round(rect.width),
        position: style.position
      };
    }).filter(item => item.width > 0 && (item.right > window.innerWidth + 1 || item.left < -1))
      .sort((a, b) => (b.right - window.innerWidth) - (a.right - window.innerWidth))
      .slice(0, 12);
    return {
      viewport: window.innerWidth,
      document: document.documentElement.scrollWidth,
      body: document.body.scrollWidth,
      offenders
    };
  });
  assert.ok(
    metrics.document <= metrics.viewport + 1 && metrics.body <= metrics.viewport + 1,
    label + " has horizontal page overflow: " + JSON.stringify(metrics)
  );
}

before(async () => {
  server = createServer(async (request, response) => {
    try {
      const requestUrl = new URL(request.url || "/", "http://127.0.0.1");
      const pathname = decodeURIComponent(requestUrl.pathname === "/" ? "/index.html" : requestUrl.pathname);
      const filePath = resolve(webRoot, "." + pathname);
      if (filePath !== webRoot && !filePath.startsWith(webRoot + sep)) {
        response.writeHead(403);
        response.end("Forbidden");
        return;
      }
      const content = await readFile(filePath);
      response.writeHead(200, {
        "Content-Type": mimeTypes[extname(filePath)] || "application/octet-stream",
        "Cache-Control": "no-store"
      });
      response.end(content);
    } catch {
      response.writeHead(404);
      response.end("Not found");
    }
  });
  await new Promise((resolveListen, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolveListen);
  });
  const address = server.address();
  baseUrl = "http://127.0.0.1:" + address.port;
  browser = await chromium.launch({ headless: true });
});

after(async () => {
  if (browser) await browser.close();
  if (server) await new Promise(resolveClose => server.close(resolveClose));
});

test("responsive layouts work at desktop, tablet and 390px mobile", { timeout: 120000 }, async () => {
  const viewports = [
    { name: "desktop", width: 1440, height: 960 },
    { name: "tablet", width: 768, height: 1024 },
    { name: "mobile", width: 390, height: 844 }
  ];
  for (const viewport of viewports) {
    for (const route of ["/", "/agency.html", "/demo.html"]) {
      const { context, page } = await openPage({ viewport });
      await page.goto(baseUrl + route, { waitUntil: "domcontentloaded" });
      if (route === "/agency.html") {
        await page.locator("#authScreen").waitFor({ state: "visible" });
      }
      await assertNoHorizontalOverflow(page, viewport.name + " " + route);
      if (route === "/demo.html" && viewport.width <= 760) {
        await page.locator(".mobile-nav").waitFor({ state: "visible" });
        await page.locator(".topbar-cta").waitFor({ state: "visible" });
      }
      if (route === "/" && viewport.width <= 760) {
        const menu = page.locator("#menu-toggle");
        await menu.waitFor({ state: "visible" });
        await menu.click();
        assert.equal(await menu.getAttribute("aria-expanded"), "true");
        await page.keyboard.press("Escape");
        assert.equal(await menu.getAttribute("aria-expanded"), "false");
      }
      await context.close();
    }
  }
});

test("journey 1 and 2: discover the interactive demo and understand its sample data", { timeout: 60000 }, async () => {
  const { context, page, pageErrors } = await openPage();
  await page.goto(baseUrl + "/agency.html", { waitUntil: "domcontentloaded" });
  await page.locator("#authScreen").waitFor({ state: "visible" });
  await page.locator(".ag-hero-cta").click();
  await page.waitForURL("**/demo.html");
  await page.locator("#view-overview").waitFor({ state: "visible" });
  assert.match(await page.locator("#viewTitle").innerText(), /Make better decisions/i);

  await page.locator("#tourButton").click();
  assert.equal(await page.locator("#tourProgress").innerText(), "1 of 4");
  await page.locator("#tourNext").click();
  await page.locator("#tourNext").click();
  await page.locator("#view-data").waitFor({ state: "visible" });
  assert.equal(await page.locator("#sampleRows tr").count(), 9);
  assert.match(await page.locator("#view-data").innerText(), /Fictional|synthetic/i);
  await page.locator("#runPreflight").click();
  await page.locator("#preflightDetails").waitFor({ state: "visible" });
  assert.match(await page.locator("#preflightDetails").innerText(), /Schema checks passed/i);
  assert.match(await page.locator("#preflightDetails").innerText(), /illustrative/i);
  assert.deepEqual(pageErrors, []);
  await context.close();
});

test("journey 3 and 4: create a private workspace, create a dataset and import a reviewed CSV", { timeout: 90000 }, async () => {
  const { context, page, pageErrors } = await openPage();
  await page.goto(baseUrl + "/agency.html", { waitUntil: "domcontentloaded" });
  await page.locator("#authScreen").waitFor({ state: "visible" });
  await page.locator('[data-auth-mode="signin"]').click();
  await page.locator("#authEmail").fill("qa@example.test");
  await page.locator("#authPassword").fill("Safe-QA-Password-123");
  await page.locator("#authSubmit").click();
  await page.locator("#setupScreen").waitFor({ state: "visible" });

  await page.locator("#orgName").fill("SIL QA Organization");
  await page.locator("#workspaceName").fill("Client Intelligence QA");
  await page.locator('#setupForm button[type="submit"]').click();
  await page.locator("#workspaceScreen").waitFor({ state: "visible" });
  await page.locator("#workspaceHeading").getByText("Client Intelligence QA").waitFor({ state: "visible" });

  const setup = await page.evaluate(() => ({
    organizations: globalThis.__silQa.tables.organizations.length,
    workspaces: globalThis.__silQa.tables.workspaces.length,
    organizationOwners: globalThis.__silQa.tables.organization_members.length,
    workspaceAdmins: globalThis.__silQa.tables.workspace_members.length,
    rpcProvisionCalls: globalThis.__silQa.calls.filter(call => call.operation === "rpc" && call.name === "create_agency_workspace").length,
    clientSideProvisionWrites: globalThis.__silQa.calls.filter(call =>
      call.operation === "insert" && ["organizations", "organization_members", "workspaces", "workspace_members"].includes(call.table)
    ).length
  }));
  assert.equal(setup.organizations, 1);
  assert.equal(setup.workspaces, 1);
  assert.equal(setup.organizationOwners, 1);
  assert.equal(setup.workspaceAdmins, 1);
  assert.ok(setup.rpcProvisionCalls === 1 || setup.clientSideProvisionWrites === 4,
    "Workspace provisioning should follow one supported path, not a partial mix.");

  await page.locator('.ag-nav-item[data-tab="data"]').click();
  await page.locator("#datasetForm").waitFor({ state: "visible" });
  await page.locator('#datasetForm input[name="name"]').fill("November Instagram QA");
  await page.locator('#datasetForm button[type="submit"]').click();
  try {
    await page.locator("#importForm").waitFor({ state: "visible", timeout: 10000 });
  } catch {
    const diagnostics = await page.evaluate(() => ({
      workspaceVisible: !document.getElementById("workspaceScreen")?.hidden,
      workspaceText: document.getElementById("workspaceContent")?.innerText?.slice(0, 1600),
      toast: document.getElementById("agencyToast")?.innerText,
      datasets: globalThis.__silQa?.tables?.datasets,
      calls: globalThis.__silQa?.calls?.slice(-15)
    }));
    throw new Error("CSV import form did not appear after dataset creation: " + JSON.stringify(diagnostics));
  }

  const csv = [
    "platform,entity_type,entity_name,metric_key,metric_value,metric_unit,period_start,period_end,data_scope,source_reference,sample_size",
    "instagram,brand,QA Sample Brand,post_views,125,views,2026-11-02,2026-11-08,customer_authorized,qa-authorized-export.csv,5"
  ].join("\n") + "\n";
  await page.locator("#csvImportFile").setInputFiles({
    name: "qa-authorized-export.csv",
    mimeType: "text/csv",
    buffer: Buffer.from(csv, "utf8")
  });
  await page.locator("#csvPreflight").getByText("Review before import").waitFor({ state: "visible" });
  assert.match(await page.locator("#csvPreflight").innerText(), /Normalized row preview/i);
  await page.locator("#importReviewConfirmed").check();
  const importButton = page.locator("#importSubmitButton");
  await importButton.waitFor({ state: "visible" });
  assert.equal(await importButton.isDisabled(), false);
  await importButton.click();
  await page.getByText(/Imported 1 new records/i).waitFor({ state: "visible" });

  const imported = await page.evaluate(() => ({
    records: globalThis.__silQa.tables.dataset_records.length,
    imports: globalThis.__silQa.tables.dataset_imports,
    recordTextStored: JSON.stringify(globalThis.__silQa.tables.dataset_imports).includes("QA Sample Brand,post_views,125")
  }));
  assert.equal(imported.records, 1);
  assert.equal(imported.imports.length, 1);
  assert.equal(imported.imports[0].import_status, "completed");
  assert.equal(imported.imports[0].validation_report.raw_csv_not_stored, true);
  assert.equal(imported.recordTextStored, false);
  assert.deepEqual(pageErrors, []);
  await context.close();
});

test("journey 5: inspect a sample report and return focus to the opener", { timeout: 60000 }, async () => {
  const { context, page, pageErrors } = await openPage();
  await page.goto(baseUrl + "/demo.html", { waitUntil: "domcontentloaded" });
  await page.locator('.demo-nav [data-view="reports"]').click();
  await page.locator("#openReport").click();
  await page.locator("#reportPreview").waitFor({ state: "visible" });
  assert.match(await page.locator("#reportPreview").innerText(), /Evidence Passport/i);
  await page.locator("#closeReport").click();
  await page.locator("#reportPreview").waitFor({ state: "hidden" });
  assert.equal(await page.locator("#openReport").getAttribute("aria-expanded"), "false");
  assert.equal(await page.evaluate(() => document.activeElement?.id), "openReport");
  assert.deepEqual(pageErrors, []);
  await context.close();
});

console.log("SIL critical UX journeys: responsive shell + five customer tasks verified with a mocked, isolated data API.");
