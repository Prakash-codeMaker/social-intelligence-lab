import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";

const root = path.resolve("agency-preview");
const read = (relative) => fs.readFileSync(path.resolve(root, relative), "utf8");
const exists = (relative) => fs.existsSync(path.resolve(root, relative));

const required = [
  "index.html", "agency.html", "agency.js", "agency.css", "agency-premium.css",
  "client-workflow.js", "csv-preflight.js", "report-insights.js", "monitoring-engine.js",
  "demo.html", "demo.js", "demo.css", "demo-data.js", "verify.html"
];
for (const file of required) assert.ok(exists(file), `Agency preview is missing required file: ${file}`);

assert.equal(read("index.html"), read("agency.html"), "The root entry page must match agency.html");
assert.equal(read("index.html"), fs.readFileSync("src/agency.html", "utf8"), "The staged entry page must match src/agency.html");
assert.equal(read("verify.html"), fs.readFileSync("src/verify.html", "utf8"), "The passport verifier preview must match src/verify.html");

const mirrors = [
  ["agency.js", "src/agency.js"],
  ["client-workflow.js", "src/client-workflow.js"],
  ["csv-preflight.js", "src/csv-preflight.js"],
  ["report-insights.js", "src/report-insights.js"],
  ["monitoring-engine.js", "src/monitoring-engine.js"],
  ["demo.html", "src/demo.html"]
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
