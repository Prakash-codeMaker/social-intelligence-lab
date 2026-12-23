import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { extname, isAbsolute, relative, resolve, sep } from "node:path";
import { chromium } from "playwright";
import {
  buildEvidencePassportDossierPayload,
  buildEvidencePassportReceiptPayload,
  postgresJsonbText
} from "../../../src/evidence-passport-verifier.js";

const SOURCE_DIR = resolve(fileURLToPath(new URL("../../../src/", import.meta.url)));
const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".json": "application/json; charset=utf-8",
  ".txt": "text/plain; charset=utf-8"
};

let server;
let browser;
let origin;

function sha256(value) {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function createPassportFixture() {
  const records = [{
    record_id: "browser-record-001",
    platform: "instagram",
    entity_name: "Synthetic Northstar",
    metric_key: "post_views",
    metric_value: 1420,
    metric_unit: "views",
    period_start: "2026-12-01",
    period_end: "2026-12-07",
    data_scope: "synthetic_demo_only"
  }];
  const passport = {
    passport_schema: "social-intelligence-lab/evidence-passport/v1",
    passport_id: "SIL-EP-BROWSER-TEST",
    generated_at: "2026-12-23T12:00:00.000Z",
    report: {
      report_id: "browser-report-001",
      name: "Synthetic browser acceptance report"
    },
    records,
    coverage: { records: records.length },
    analyst_review: null,
    verification: {
      manifest_sha256: sha256(JSON.stringify(records)),
      digitally_signed: false
    },
    report_version: {
      report_id: "browser-report-001",
      version_number: 1,
      history_persisted: true,
      research_dossier_id: "SIL-EP-BROWSER-TEST",
      research_dossier_sha256: "0".repeat(64),
      previous_manifest_sha256: null,
      previous_chain_sha256: null,
      chain_hash_canonicalization: "PostgreSQL jsonb::text UTF-8 SHA-256"
    }
  };
  passport.report_version.research_dossier_sha256 = sha256(
    postgresJsonbText(buildEvidencePassportDossierPayload(passport))
  );
  const receiptDigest = sha256(
    postgresJsonbText(buildEvidencePassportReceiptPayload(passport))
  );
  passport.report_version.chain_sha256 = receiptDigest;
  passport.verification.history_chain_sha256 = receiptDigest;
  passport.verification.history_chain_canonicalization =
    "PostgreSQL jsonb::text UTF-8 SHA-256";
  return passport;
}

function startStaticServer() {
  server = createServer(async (request, response) => {
    try {
      let pathname = decodeURIComponent(new URL(request.url || "/", "http://127.0.0.1").pathname);
      if (pathname === "/") pathname = "/index.html";
      const filename = resolve(SOURCE_DIR, "." + pathname);
      const relativePath = relative(SOURCE_DIR, filename);
      if (!relativePath || relativePath === ".." ||
          relativePath.startsWith(".." + sep) || isAbsolute(relativePath)) {
        response.writeHead(403, { "content-type": "text/plain; charset=utf-8" });
        response.end("Forbidden");
        return;
      }
      const body = await readFile(filename);
      response.writeHead(200, {
        "content-type": MIME_TYPES[extname(filename)] || "application/octet-stream",
        "cache-control": "no-store",
        "x-content-type-options": "nosniff"
      });
      response.end(body);
    } catch {
      response.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
      response.end("Not found");
    }
  });
  return new Promise((resolveListen, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      origin = "http://127.0.0.1:" + address.port;
      resolveListen();
    });
  });
}

async function isolateToLocalOrigin(page) {
  const outsideRequests = [];
  page.on("request", request => {
    if (new URL(request.url()).origin !== origin) outsideRequests.push(request.url());
  });
  await page.route("**/*", route => {
    if (new URL(route.request().url()).origin === origin) return route.continue();
    return route.abort();
  });
  return outsideRequests;
}

before(async () => {
  await startStaticServer();
  browser = await chromium.launch({ headless: true });
});

after(async () => {
  if (browser) await browser.close();
  if (server) await new Promise(resolveClose => server.close(resolveClose));
});

test("browser acceptance: public Agency Desk demo works across desktop and mobile", {
  timeout: 90000
}, async () => {
  const page = await browser.newPage({
    viewport: { width: 1440, height: 1000 },
    acceptDownloads: true
  });
  const runtimeErrors = [];
  page.on("pageerror", error => runtimeErrors.push(error.message));
  const outsideRequests = await isolateToLocalOrigin(page);

  try {
    const response = await page.goto(origin + "/demo.html", { waitUntil: "networkidle" });
    assert.equal(response.status(), 200);
    assert.equal(await page.title(), "Explore SIL · Interactive Demo");
    assert.match(await page.locator(".sample-badge").innerText(), /FICTIONAL SAMPLE DATA/);

    await page.locator('.demo-nav [data-view="clients"]').click();
    assert.equal(await page.locator("#view-clients").isVisible(), true);
    assert.match(await page.locator("#viewTitle").innerText(), /Keep every client/);

    await page.locator('.demo-nav [data-view="data"]').click();
    assert.equal(await page.locator("#sampleRows tr").count(), 9);
    await page.locator("#runPreflight").click();
    assert.equal(await page.locator("#preflightDetails").isVisible(), true);
    await page.locator("#runPreflight").click();
    assert.equal(await page.locator("#preflightDetails").isVisible(), false);

    const [download] = await Promise.all([
      page.waitForEvent("download"),
      page.locator("#downloadCsv").click()
    ]);
    assert.equal(download.suggestedFilename(), "SIL-fictional-demo-data-NOT-REAL.csv");
    const downloadPath = await download.path();
    assert.ok(downloadPath, "the sample CSV should download");
    const csv = await readFile(downloadPath, "utf8");
    assert.match(csv, /data_scope/);
    assert.match(csv, /synthetic_demo_only/);

    await page.locator('.demo-nav [data-view="reports"]').click();
    await page.locator("#openReport").click();
    assert.equal(await page.locator("#reportPreview").isVisible(), true);
    assert.match(await page.locator("#reportPreviewTitle").innerText(), /Brand pulse/);
    await page.locator("#closeReport").click();
    assert.equal(await page.locator("#reportPreview").isVisible(), false);
    assert.equal(await page.locator("#openReport").evaluate(element => document.activeElement === element), true);

    await page.locator("#tourButton").click();
    assert.equal(await page.locator("#tourCallout").isVisible(), true);
    assert.match(await page.locator("#tourStepTitle").innerText(), /Start with the business question/);
    await page.locator("#tourNext").click();
    assert.match(await page.locator("#tourStepTitle").innerText(), /Keep client work separated/);
    await page.locator("#tourNext").click();
    await page.locator("#tourNext").click();
    await page.locator("#tourNext").click();
    assert.equal(await page.locator("#tourCallout").isVisible(), false);
    assert.match(await page.locator("#demoToast").innerText(), /Tour complete/);

    await page.setViewportSize({ width: 390, height: 844 });
    await page.reload({ waitUntil: "networkidle" });
    assert.equal(await page.locator(".mobile-nav").isVisible(), true);
    const overflowDiagnostics = await page.evaluate(() => ({
      overflows: document.documentElement.scrollWidth > window.innerWidth,
      width: window.innerWidth,
      documentWidth: document.documentElement.scrollWidth,
      elements: [...document.querySelectorAll("body *")].map(element => {
        const rect = element.getBoundingClientRect();
        return { tag: element.tagName, id: element.id, className: String(element.className || "").slice(0, 100), left: Math.round(rect.left), right: Math.round(rect.right), width: Math.round(rect.width) };
      }).filter(item => item.width > 0 && (item.left < -1 || item.right > window.innerWidth + 1))
        .sort((left, right) => right.right - left.right).slice(0, 12)
    }));
    assert.equal(overflowDiagnostics.overflows, false, "mobile horizontal overflow: " + JSON.stringify(overflowDiagnostics));
    await page.locator('.mobile-nav [data-view="reports"]').click();
    assert.equal(await page.locator("#view-reports").isVisible(), true);

    assert.deepEqual(runtimeErrors, [], "the public demo should not throw browser runtime errors");
    assert.deepEqual(outsideRequests, [], "the public demo must not send requests outside the local fixture server");
  } finally {
    await page.close();
  }
});

test("browser acceptance: local Passport verifier accepts valid files and detects dossier edits", {
  timeout: 60000
}, async () => {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  const runtimeErrors = [];
  page.on("pageerror", error => runtimeErrors.push(error.message));
  const outsideRequests = await isolateToLocalOrigin(page);

  try {
    const response = await page.goto(origin + "/verify.html", { waitUntil: "networkidle" });
    assert.equal(response.status(), 200);
    assert.equal(await page.title(), "Evidence Passport Verifier · Social Intelligence Lab");
    assert.equal(await page.locator("#verifyButton").isDisabled(), true);

    const passport = createPassportFixture();
    const validFile = {
      name: "SIL-synthetic-browser-passport.json",
      mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify(passport))
    };
    await page.locator("#passportFile").setInputFiles(validFile);
    assert.equal(await page.locator("#verifyButton").isEnabled(), true);
    await page.locator("#verifyButton").click();
    await page.locator("#statusTitle").waitFor({ state: "visible" });
    assert.equal(
      await page.locator("#statusTitle").innerText(),
      "Evidence Passport and report receipt verified"
    );

    const matchedChecks = await page.locator(".check").evaluateAll(nodes =>
      Object.fromEntries(nodes.map(node => [
        node.querySelector("small")?.textContent,
        node.querySelector("b")?.textContent
      ]))
    );
    assert.equal(matchedChecks["Records manifest SHA-256"], "MATCH");
    assert.equal(matchedChecks["Original dossier SHA-256"], "MATCH");
    assert.equal(matchedChecks["Report receipt SHA-256"], "MATCH");
    assert.equal(matchedChecks["Source authenticity"], "Not verified");

    passport.report.name = "Edited after Passport generation";
    await page.locator("#passportFile").setInputFiles({
      name: "SIL-edited-browser-passport.json",
      mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify(passport))
    });
    await page.locator("#verifyButton").click();
    await page.waitForFunction(() => document.querySelector("#statusTitle")?.textContent === "Evidence integrity check failed", null, { timeout: 10000 });
    assert.equal(await page.locator("#statusTitle").innerText(), "Evidence integrity check failed");
    const changedChecks = await page.locator(".check").evaluateAll(nodes =>
      Object.fromEntries(nodes.map(node => [
        node.querySelector("small")?.textContent,
        node.querySelector("b")?.textContent
      ]))
    );
    assert.equal(changedChecks["Records manifest SHA-256"], "MATCH");
    assert.equal(changedChecks["Original dossier SHA-256"], "MISMATCH");
    assert.equal(changedChecks["Report receipt SHA-256"], "MATCH");

    assert.deepEqual(runtimeErrors, [], "the Passport verifier should not throw browser runtime errors");
    assert.deepEqual(outsideRequests, [], "the Passport file must be verified without external network requests");
  } finally {
    await page.close();
  }
});
