import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const root = new URL("../../../", import.meta.url);
const read = path => readFile(new URL(path, root), "utf8");

test("Agency Desk and guided demo source styles stay identical to preview styles", async () => {
  const [agency, agencyPreview, demo, demoPreview] = await Promise.all([
    read("src/agency-premium.css"),
    read("agency-preview/agency-premium.css"),
    read("src/demo.css"),
    read("agency-preview/demo.css")
  ]);

  assert.equal(agency, agencyPreview);
  assert.equal(demo, demoPreview);
});

test("Agency Desk controls, tables and dense content use readable interaction sizing", async () => {
  const css = await read("src/agency-premium.css");

  assert.match(css, /\.ag-nav-item\{[^}]*min-height:44px/);
  assert.match(css, /\.ag-button\{min-height:44px/);
  assert.match(css, /\.ag-table td\{font-size:12px/);
  assert.match(css, /\.ag-field input[^}]*min-height:46px/);
  assert.match(css, /\.ag-nav-item:focus-visible/);
  assert.match(css, /prefers-reduced-motion:reduce/);
});

test("guided demo preserves the primary action on small screens and hides collapsed panels", async () => {
  const css = await read("src/demo.css");

  assert.match(css, /\.preflight-preview\[hidden\]\{display:none!important\}/);
  assert.match(css, /\.topbar-cta\{display:inline-flex;min-height:36px/);
  assert.match(css, /\.mobile-nav \.nav-item\{min-height:40px/);
  assert.match(css, /button:focus-visible,a:focus-visible/);
  assert.match(css, /prefers-reduced-motion:reduce/);
});

test("public homepage social preview metadata uses one valid image URL", async () => {
  const html = await read("src/index.html");
  const images = [...html.matchAll(/<meta (?:property="og:image"|name="twitter:image") content="([^"]+)"/g)]
    .map(match => match[1]);

  assert.equal(images.length, 2);
  assert.equal(images[0], images[1]);
  assert.match(images[0], /^https:\/\//);
  assert.doesNotMatch(images[0], /https:\/\/[^"]+https:\/\//);
});

test("homepage styles contain a proper reduced-motion fallback, not a base64 patch", async () => {
  const [premium, sales] = await Promise.all([
    read("src/home-premium.css"),
    read("src/home-sales.css")
  ]);

  assert.match(premium, /\.hero-scene\{top:25%;right:22%\}/);
  assert.match(premium, /prefers-reduced-motion:reduce/);
  assert.doesNotMatch(premium, /^[A-Za-z0-9+/]{120,}={0,2}$/m);
  assert.match(sales, /\.hero-lead\{[^}]*font-size:16px/);
  assert.match(sales, /a:focus-visible/);
});
