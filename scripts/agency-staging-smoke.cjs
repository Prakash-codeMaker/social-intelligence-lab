#!/usr/bin/env node
"use strict";

const assert = require("node:assert/strict");
const { chromium } = require("playwright");

const baseUrl = (process.env.STAGING_BASE_URL || "https://sil-agency-desk-pilot.onrender.com").replace(/\/+$/, "");
const username = process.env.STAGING_USER;
const password = process.env.STAGING_PASSWORD;

async function main() {
  assert.ok(username, "Missing STAGING_USER repository secret.");
  assert.ok(password, "Missing STAGING_PASSWORD repository secret.");

  const base = new URL(baseUrl);
  const healthResponse = await fetch(new URL("/healthz", base), { redirect: "manual" });
  assert.equal(healthResponse.status, 200, "The staging health endpoint must return HTTP 200.");
  assert.equal((await healthResponse.text()).trim(), "ok", "The staging health endpoint must return 'ok'.");

  // Confirm the protected routes reject a request that does not provide Basic Auth.
  for (const route of ["/agency.html", "/growth-workspace.html"]) {
    const response = await fetch(new URL(route, base), { redirect: "manual" });
    assert.equal(response.status, 401, `Expected ${route} to reject unauthenticated requests with HTTP 401.`);
    assert.match(response.headers.get("www-authenticate") || "", /^Basic\b/i, `${route} must advertise HTTP Basic authentication.`);
  }

  const browser = await chromium.launch({ headless: true });
  const pageErrors = [];
  const sameOriginFailures = [];

  try {
    const context = await browser.newContext({
      httpCredentials: { username, password, origin: base.origin, send: "always" }
    });
    const page = await context.newPage();

    page.on("pageerror", error => pageErrors.push(error.message));
    page.on("response", response => {
      try {
        const responseUrl = new URL(response.url());
        if (responseUrl.origin === base.origin && response.status() >= 400) {
          sameOriginFailures.push({ path: responseUrl.pathname, status: response.status() });
        }
      } catch {
        // Ignore non-URL response values; Playwright normally provides absolute URLs.
      }
    });

    const agencyResponse = await page.goto(new URL("/agency.html", base).href, {
      waitUntil: "domcontentloaded",
      timeout: 30000
    });
    assert.equal(agencyResponse?.status(), 200, "Authenticated Agency Desk page must return HTTP 200.");
    assert.match(await page.title(), /Intelligence Studio for Agencies/i);
    await page.locator("#authForm").waitFor({ state: "visible", timeout: 15000 });
    await page.locator("#authEmail").waitFor({ state: "visible" });
    await page.locator("#authPassword").waitFor({ state: "visible" });

    // Exercise the sign-in mode switch only. This smoke test does not submit credentials
    // to Neon Auth or create accounts, clients, reports, plans, or outcomes.
    const signInMode = page.locator('#authSwitch [data-auth-mode="signin"]');
    await signInMode.click();
    assert.match(await signInMode.getAttribute("class") || "", /active/, "The Agency Desk sign-in mode should become active.");

    const growthResponse = await page.goto(new URL("/growth-workspace.html", base).href, {
      waitUntil: "domcontentloaded",
      timeout: 30000
    });
    assert.equal(growthResponse?.status(), 200, "Authenticated Growth Decision Workspace must return HTTP 200.");
    assert.match(await page.title(), /Growth Decision Workspace/i);
    await page.locator("#growthForm").waitFor({ state: "visible", timeout: 15000 });
    await page.locator("#exportButton").waitFor({ state: "visible" });
    assert.match(await page.locator("body").innerText(), /browser only|browser-only/i);

    assert.deepEqual(sameOriginFailures, [], "The protected staging pages must not reference missing same-origin assets.");
    assert.deepEqual(pageErrors, [], "The protected staging pages must not throw uncaught JavaScript errors.");

    console.log("PASS: staging health endpoint");
    console.log("PASS: unauthenticated requests are denied on both protected routes");
    console.log("PASS: HTTP Basic credentials unlock the Agency Desk and Growth Decision pages");
    console.log("PASS: Agency Desk sign-in view and Growth Decision form render without JavaScript errors");
    console.log("NOTE: Neon user sign-in and database mutations are intentionally not exercised by this smoke test.");
    await context.close();
  } finally {
    await browser.close();
  }
}

main().catch(error => {
  console.error(error.stack || error.message || String(error));
  process.exitCode = 1;
});
