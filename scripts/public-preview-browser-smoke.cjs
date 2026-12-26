#!/usr/bin/env node
"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { chromium } = require("playwright");

const root = path.resolve(__dirname, "../agency-preview");
const mimeTypes = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".ico": "image/x-icon",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".txt": "text/plain; charset=utf-8",
  ".webp": "image/webp"
};

function createStaticServer() {
  return http.createServer((req, res) => {
    const url = new URL(req.url || "/", "http://127.0.0.1");
    if (url.pathname.startsWith("/api/")) {
      // No external API is contacted and no sample metrics are fabricated.
      res.writeHead(503, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
      return res.end(JSON.stringify({ error: "API intentionally unavailable in the local browser smoke test." }));
    }

    if (req.method !== "GET" && req.method !== "HEAD") {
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

    fs.stat(file, (statError, stat) => {
      const target = !statError && stat.isDirectory() ? path.join(file, "index.html") : file;
      fs.readFile(target, (readError, data) => {
        if (readError) {
          res.writeHead(readError.code === "ENOENT" ? 404 : 500, { "cache-control": "no-store" });
          return res.end("not found");
        }
        res.writeHead(200, {
          "content-type": mimeTypes[path.extname(target).toLowerCase()] || "application/octet-stream",
          "cache-control": "no-store",
          "x-content-type-options": "nosniff"
        });
        res.end(req.method === "HEAD" ? undefined : data);
      });
    });
  });
}

async function main() {
  const server = createStaticServer();
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });

  const address = server.address();
  assert.ok(address && typeof address === "object", "Local preview server must bind to a TCP port.");
  const baseUrl = "http://127.0.0.1:" + address.port;

  let browser;
  try {
    browser = await chromium.launch({ headless: true });
    const context = await browser.newContext({ acceptDownloads: true });
    const page = await context.newPage();
    const pageErrors = [];
    const consoleErrors = [];
    const requestFailures = [];
    const badStaticResponses = [];
    const mutatingRequests = [];
    const externalNeonRequests = [];

    page.on("pageerror", error => pageErrors.push(error.message));
    page.on("console", message => {
      if (message.type() === "error") consoleErrors.push(message.text());
    });
    page.on("requestfailed", request => requestFailures.push({
      url: request.url(), failure: request.failure()?.errorText || "unknown"
    }));
    page.on("request", request => {
      const requestUrl = new URL(request.url());
      if (/\\.neonauth\\.|\\.apirest\\./i.test(requestUrl.hostname)) {
        externalNeonRequests.push(requestUrl.hostname);
      }
    });
    page.on("response", response => {
      const responseUrl = new URL(response.url());
      if (responseUrl.origin !== baseUrl) return;
      const isExpectedUnavailableApi = responseUrl.pathname.startsWith("/api/") && response.status() === 503;
      if (response.status() >= 400 && !isExpectedUnavailableApi) {
        badStaticResponses.push({ path: responseUrl.pathname, status: response.status() });
      }
    });
    page.on("request", request => {
      const requestUrl = new URL(request.url());
      if (requestUrl.origin === baseUrl && !["GET", "HEAD"].includes(request.method())) {
        mutatingRequests.push({ path: requestUrl.pathname, method: request.method() });
      }
    });

    const routes = [
      ["/", /Social Intelligence Lab/i],
      ["/growth-workspace.html", /Growth Decision Workspace/i],
      ["/agency.html", /Intelligence Studio for Agencies/i],
      ["/demo.html", /Interactive Product Preview/i],
      ["/demo-report.html", /Fictional Sample Report/i],
      ["/workspace.html", /Research Workspace/i],
      ["/csv-preflight.html", /Evidence Readiness Audit/i],
      ["/verify.html", /Evidence Integrity Verifier/i]
    ];

    for (const [route, expectedTitle] of routes) {
      const response = await page.goto(baseUrl + route, { waitUntil: "domcontentloaded", timeout: 30000 });
      assert.equal(response?.status(), 200, route + " must return HTTP 200.");
      assert.match(await page.title(), expectedTitle, route + " must render the expected page title.");
      if (route === "/workspace.html") {
        await page.locator("#pageContent").waitFor({ state: "visible" });
        await page.getByText(/Research data is not connected in this preview/i).waitFor({ state: "visible" });
      }
    }

    // The public static Agency Desk must not expose account actions or contact Neon.
    await page.goto(baseUrl + "/agency.html", { waitUntil: "domcontentloaded", timeout: 30000 });
    try {
      await page.locator("#publicPreviewOnly").waitFor({ state: "visible", timeout: 10000 });
    } catch (error) {
      const diagnostics = {
        pageErrors,
        consoleErrors: consoleErrors.slice(-12),
        requestFailures: requestFailures.slice(-12),
        agencyScript: await page.locator('script[type="module"][src="/agency.js"]').count(),
        authScreenText: await page.locator("#authScreen").innerText().catch(() => ""),
        authFormCount: await page.locator("#authForm").count(),
        signInPanelHtml: (await page.locator("#authScreen").innerHTML().catch(() => "")).slice(0, 1200)
      };
      throw new Error("Public preview did not render its read-only access notice: " +
        error.message + "\\nDiagnostics: " + JSON.stringify(diagnostics));
    }
    assert.equal(await page.locator("#authForm").count(), 0, "Public static preview must not expose an account sign-in form.");
    assert.equal(await page.locator("#otpForm").count(), 0, "Public static preview must not expose an email verification form.");
    assert.match(await page.locator("#publicPreviewOnly").innerText(), /Workspace access is disabled here/i);
    assert.deepEqual(externalNeonRequests, [], "Public static preview must not contact Neon Auth or the Data API.");

    // Exercise the browser-local Growth Decision Workspace using synthetic values only.
    await page.goto(baseUrl + "/growth-workspace.html", { waitUntil: "domcontentloaded", timeout: 30000 });
    await page.locator('[name="client"]').fill("SIL CI Synthetic Client");
    await page.locator('[name="objective"]').selectOption("increase_qualified_leads");
    await page.locator('[name="metric"]').fill("Qualified leads");
    await page.locator('[name="baseline"]').fill("100");
    await page.locator('[name="target"]').fill("125");
    await page.locator('[name="source"]').selectOption({ label: "Google Analytics 4 export" });
    await page.locator('[name="evidencePeriod"]').fill("1–30 November 2026");
    await page.locator('[name="observation"]').fill("Synthetic CI observation: 100 qualified leads in the baseline window.");
    await page.locator('[name="interpretation"]').fill("Synthetic test only; no live business inference.");
    await page.locator('[name="limitations"]').fill("Synthetic sample; no causal attribution.");
    await page.locator('[name="action"]').fill("Test a revised landing-page headline.");
    await page.locator('[name="hypothesis"]').fill("A revised headline may improve qualified leads; measure before drawing conclusions.");
    await page.locator('[name="owner"]').fill("QA analyst");
    await page.waitForFunction(() => {
      const raw = localStorage.getItem("sil.growth-decision-plan.v1");
      return Boolean(raw && raw.includes("SIL CI Synthetic Client"));
    }, null, { timeout: 10000 });

    await page.reload({ waitUntil: "domcontentloaded" });
    assert.equal(await page.locator('[name="client"]').inputValue(), "SIL CI Synthetic Client");
    assert.equal(await page.locator('[name="metric"]').inputValue(), "Qualified leads");

    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "sil-browser-smoke-"));
    const exportPath = path.join(tempDir, "decision-record.json");
    const [download] = await Promise.all([
      page.waitForEvent("download"),
      page.locator("#exportButton").click()
    ]);
    await download.saveAs(exportPath);
    const exported = JSON.parse(fs.readFileSync(exportPath, "utf8"));
    assert.equal(exported.fields?.client, "SIL CI Synthetic Client");
    assert.equal(exported.fields?.metric, "Qualified leads");
    fs.rmSync(tempDir, { recursive: true, force: true });

    assert.deepEqual(badStaticResponses, [], "All preview pages and local assets must load successfully.");
    assert.deepEqual(mutatingRequests, [], "The smoke test must not issue mutating HTTP requests.");
    assert.deepEqual(pageErrors, [], "No public preview page may throw an uncaught JavaScript error.");

    console.log("PASS: seven public preview routes and their same-origin assets load");
    console.log("PASS: Research Workspace handles unavailable APIs without JavaScript errors or invented data");
    console.log("PASS: public Agency Desk preview disables account forms and makes no Neon Auth/Data API requests");
    console.log("PASS: Growth Decision Workspace saves synthetic data locally and restores it after reload");
    console.log("PASS: JSON export contains the synthetic decision record");
    console.log("PASS: no mutating HTTP requests or uncaught browser errors");
    await context.close();
  } finally {
    if (browser) await browser.close();
    await new Promise(resolve => server.close(resolve));
  }
}

main().catch(error => {
  console.error(error.stack || error.message || String(error));
  process.exitCode = 1;
});
