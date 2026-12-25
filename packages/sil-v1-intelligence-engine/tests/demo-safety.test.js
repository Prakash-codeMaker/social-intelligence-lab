import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const root = new URL("../../../", import.meta.url);
const read = path => readFile(new URL(path, root), "utf8");

test("the public product demo is client-side only and cannot write workspace data", async () => {
  const [html, script, data] = await Promise.all([
    read("src/demo.html"),
    read("src/demo.js"),
    read("src/demo-data.js")
  ]);
  assert.match(html, /FICTIONAL SAMPLE DATA/);
  assert.match(html, /No account, upload or database write is created/);
  assert.match(script, /from "\.\/demo-data\.js"/);
  assert.match(data, /data_scope: "synthetic_demo_only"/);
  assert.match(data, /SYNTHETIC-DEMO-NOT-REAL/);
  assert.doesNotMatch(html, /<form\b/i);
  assert.doesNotMatch(script, /\b(fetch|XMLHttpRequest|WebSocket|indexedDB|localStorage|sessionStorage)\b/i);
  assert.doesNotMatch(script, /neon\.from|neon\.auth|\.insert\s*\(/i);
});

test("the isolated preview demo is an exact copy of the tested source assets", async () => {
  const paths = ["demo.html", "demo.css", "demo.js", "demo-data.js"];
  for (const path of paths) {
    const [source, preview] = await Promise.all([
      read("src/" + path),
      read("agency-preview/" + path)
    ]);
    assert.equal(preview, source, path + " must stay in sync with the isolated preview");
  }
});

test("the marketing homepage routes visitors into the no-sign-up demo and Agency Desk", async () => {
  const [agency, agencyPreview, homepage, homepagePreview] = await Promise.all([
    read("src/agency.html"),
    read("agency-preview/agency.html"),
    read("src/index.html"),
    read("agency-preview/index.html")
  ]);
  assert.match(agency, /href="\/demo\.html"/);
  assert.equal(agencyPreview, agency);
  assert.equal(homepagePreview, homepage);
  assert.match(homepage, /href="\/agency\.html"/);
  assert.match(homepage, /href="\/demo\.html"/);
  assert.match(homepage, /href="\/workspace\.html"/);
  assert.match(homepage, /href="\/csv-preflight\.html"/);
  assert.match(homepage, /href="\/demo-report\.html"/);
  assert.match(homepage, /href="\/verify\.html"/);
});


test("the first-visit journey guides visitors through the fictional demo before workspace creation", async () => {
  const [homepage, demo, demoScript, report] = await Promise.all([
    read("src/index.html"),
    read("src/demo.html"),
    read("src/demo.js"),
    read("src/demo-report.html")
  ]);
  assert.ok(homepage.includes('href="/demo.html">Explore the interactive demo'));
  assert.ok(homepage.includes("NO SIGN-UP REQUIRED"));
  assert.ok(homepage.includes('href="/agency.html">create your beta workspace'));
  assert.ok(demo.includes('id="demoStartTour"'));
  assert.ok(demo.includes("Fictional sample only. Nothing is uploaded, saved to an account or approved"));
  assert.ok(demoScript.includes('$("demoStartTour").addEventListener("click", startTour);'));
  assert.ok(demo.includes('href="/demo-report.html"'));
  assert.ok(report.includes('href="/demo.html">Interactive demo'));
  assert.ok(report.includes('id="nextStepTitle"'));
});

test("the first-visit source and preview files stay byte-identical", async () => {
  const paths = ["index.html", "demo.html", "demo.js", "demo-report.html", "experience-overhaul.css"];
  for (const path of paths) {
    const [source, preview] = await Promise.all([
      read("src/" + path),
      read("agency-preview/" + path)
    ]);
    assert.equal(preview, source, path + " must stay in sync with the isolated preview");
  }
});
