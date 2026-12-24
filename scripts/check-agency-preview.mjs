import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";

const root = path.resolve("agency-preview");
const read = (relative) => fs.readFileSync(path.resolve(root, relative), "utf8");
const exists = (relative) => fs.existsSync(path.resolve(root, relative));

const required = [
  "index.html", "agency.html", "agency.js", "agency.css", "agency-premium.css",
  "client-workflow.js", "csv-preflight.js", "evidence-review-pack.js", "report-insights.js", "monitoring-engine.js",
  "demo.html", "demo.js", "demo.css", "demo-data.js", "verify.html"
];
for (const file of required) assert.ok(exists(file), `Agency preview is missing required file: ${file}`);

assert.equal(read("index.html"), read("agency.html"), "The root entry page must match agency.html");
assert.equal(read("index.html"), fs.readFileSync("src/agency.html", "utf8"), "The staged entry page must match src/agency.html");
assert.equal(read("verify.html"), fs.readFileSync("src/verify.html", "utf8"), "The passport verifier preview must match src/verify.html");

const mirrors = [
  ["agency.js", "src/agency.js"],
  ["agency-premium.css", "src/agency-premium.css"],
  ["evidence-review-pack.js", "src/evidence-review-pack.js"],
  ["client-workflow.js", "src/client-workflow.js"],
  ["csv-preflight.js", "src/csv-preflight.js"],
  ["report-insights.js", "src/report-insights.js"],
  ["monitoring-engine.js", "src/monitoring-engine.js"],
  ["demo.html", "src/demo.html"],
  ["agency.css", "src/agency.css"],
  ["demo.css", "src/demo.css"],
  ["demo.js", "src/demo.js"]
];
for (const [preview, source] of mirrors) {
  assert.equal(read(preview), fs.readFileSync(source, "utf8"), `Source/preview mismatch: ${source} vs agency-preview/${preview}`);
}

const app = read("agency.js");
assert.match(app, /ep-morning-queen-bi9rvpd6\.neonauth\./, "The staging app must use the isolated Neon Auth endpoint");
assert.match(app, /ep-morning-queen-bi9rvpd6\.apirest\./, "The staging app must use the isolated Neon Data API endpoint");
assert.doesNotMatch(app, /ep-billow(?:ing)?-wind-biexk7kx/, "The staging app must not contain the primary Neon endpoint");
assert.match(app, /MONITORING_BRIDGE_ENABLED\s*=\s*false/, "The monitoring bridge must stay disabled for the manual-first pilot");
assert.match(app, /runApprovedReportDelivery\s*\(/, "The report-delivery coordinator must be called by the Agency Desk");
assert.match(app, /verifyEvidenceReviewPack\s*\(/, "The Agency Desk must verify portable Evidence Review Packs");
assert.match(app, /buildAnalystReadinessChecklist\s*\(/, "Analyst approval must carry the evidence-readiness checklist");
assert.match(app, /validateAnalystReadinessAcknowledgements\s*\(/, "Approval must validate required analyst acknowledgements");
assert.match(app, /readiness_acknowledgements/, "The readiness checklist must be part of the review form");

const agencyHtml = read("agency.html");
const demoHtml = read("demo.html");
const agencyCss = read("agency.css");
const demoScript = read("demo.js");
assert.match(agencyHtml, /<meta name="robots" content="noindex, nofollow, noarchive">/, "The authenticated staging desk must remain out of search indexes");
assert.match(agencyHtml, /<nav class="ag-sidebar-nav" aria-label="Workspace navigation">/, "The authenticated workspace needs a named navigation landmark");
assert.match(agencyHtml, /id="workspaceAnnouncement"[^>]*aria-live="polite"/, "Workspace changes must be announced to assistive technology");
assert.match(agencyCss, /\.ag-sr-only/, "The workspace announcement needs a visually-hidden utility");
assert.match(agencyHtml, /aria-busy="true"/, "Workspace content must expose its initial loading state");
assert.doesNotMatch(app, /onclick\s*=/i, "Generated reports must not rely on inline event handlers");
assert.match(app, /id="printReport" type="button"/, "Generated report print control must be an explicit button");
assert.match(app, /aria-current","page"/, "The active workspace section must be exposed to assistive technology");
assert.match(demoHtml, /<nav class="demo-nav" aria-label="Workspace views">/, "The demo desktop navigation needs an accessible name");
assert.match(demoHtml, /aria-controls="tourCallout" aria-expanded="false"/, "The guided tour control must expose its expanded state");
assert.match(demoHtml, /id="reportPreview" role="region" aria-labelledby="reportPreviewTitle"/, "The sample report panel must have a programmatic name");
for (const [label, html] of [["Agency Desk", agencyHtml], ["Public demo", demoHtml]]) {
  const missingTypes = [...html.matchAll(/<button\b([^>]*)>/g)].filter((match) => !/\btype\s*=/.test(match[1]));
  assert.equal(missingTypes.length, 0, `${label} contains buttons without explicit types`);
}
assert.match(demoScript, /function closeSampleReport\(/, "The report preview needs a focus-safe close handler");
assert.match(demoScript, /prefers-reduced-motion: reduce/, "Demo navigation must respect reduced-motion preferences");

const htmlFiles = fs.readdirSync(root).filter((file) => file.endsWith(".html"));
const localReferences = [];
for (const file of htmlFiles) {
  const html = read(file);
  for (const match of html.matchAll(/(?:href|src)=["']([^"']+)["']/g)) {
    const reference = match[1].trim().replace(/^["']|["']$/g, "");
    if (!reference || reference.startsWith("#") || reference.startsWith("//") || /^[a-z][a-z\d+.-]*:/i.test(reference)) continue;
    const pathname = decodeURIComponent(reference.split(/[?#]/, 1)[0]);
    const relative = pathname === "/" ? "index.html" : pathname.replace(/^\//, "");
    if (!relative || relative.startsWith("api/")) continue;
    localReferences.push({ from: file, reference, relative });
  }
}
for (const item of localReferences) {
  assert.ok(exists(item.relative), `Broken local route/asset in ${item.from}: ${item.reference}`);
}

const localStylesheets = ["agency.css", "agency-premium.css", "demo.css"];
for (const stylesheet of localStylesheets) {
  const css = read(stylesheet);
  for (const match of css.matchAll(/url\(([^)]+)\)/g)) {
    const reference = match[1].trim();
    if (!reference || reference.startsWith("#") || reference.startsWith("//") || /^[a-z][a-z\d+.-]*:/i.test(reference)) continue;
    const pathname = decodeURIComponent(reference.split(/[?#]/, 1)[0]);
    const relative = pathname.replace(/^\//, "");
    assert.ok(exists(relative), `Broken local CSS asset in ${stylesheet}: ${reference}`);
  }
}
assert.ok(!exists("workspace.html"), "The non-isolated research workspace must not ship in the Agency Desk pilot bundle");

assert.doesNotMatch(read("index.html"), /href=["\']\/workspace\.html["\']/, "The isolated pilot must not link to the non-isolated research workspace");

const verifier = read("verify.html");
assert.match(verifier, /crypto\.subtle|SHA-256/i, "The Evidence Passport verifier must calculate a local digest");
assert.doesNotMatch(verifier, /fetch\s*\(/, "The Evidence Passport verifier must not upload the selected file");

console.log(`Agency preview package checks passed: ${required.length} required files, ${mirrors.length} mirrored files, ${localReferences.length} local HTML references.`);
