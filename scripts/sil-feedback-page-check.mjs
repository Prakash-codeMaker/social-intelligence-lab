import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

async function read(path) {
  return readFile(new URL("../" + path, import.meta.url), "utf8");
}

const mirrorPairs = [
  ["src/feedback.html", "agency-preview/feedback.html"],
  ["src/feedback.css", "agency-preview/feedback.css"],
  ["src/feedback.js", "agency-preview/feedback.js"],
  ["src/agency.html", "agency-preview/agency.html"],
  ["src/agency.js", "agency-preview/agency.js"],
];

for (const [sourcePath, previewPath] of mirrorPairs) {
  assert.equal(
    await read(sourcePath),
    await read(previewPath),
    `Source/preview mismatch: ${sourcePath} != ${previewPath}`,
  );
}

const page = await read("src/feedback.html");
const client = await read("src/feedback.js");
const agency = await read("src/agency.js");
const api = await read("research-api/src/api/feedback.js");
const tests = await read("research-api/src/tests/feedback.test.js");

assert.match(page, /Protected preview — not ready to share with clients/);
assert.match(page, /authorised Vercel preview access is required/i);
assert.match(page, /not permission to publish a quote, logo, testimonial or case study/i);
assert.match(page, /name="consent"[^>]*required/);
assert.match(page, /value="not_useful"/);
assert.match(page, /value="partly_useful"/);
assert.match(page, /value="useful"/);
assert.match(page, /report_reference/);
assert.match(page, /report_version/);
assert.match(client, /credentials:\s*"omit"/);
assert.match(client, /params\.get\("type"\)/);\nassert.match(client, /"report_feedback"/);
assert.doesNotMatch(client, /SIL_FEEDBACK_DATABASE_URL|SIL_FEEDBACK_RATE_LIMIT_SECRET/);

assert.match(agency, /reportFeedbackLink/);
assert.match(agency, /passport\.report_version\?\.version_number/);
assert.match(agency, /feedback\.html\?type=report_feedback/);

assert.match(api, /env\.VERCEL_ENV !== "preview"/);
assert.match(api, /createHmac\("sha256"/);
assert.match(api, /MAX_BODY_BYTES/);
assert.match(api, /MAX_PER_HOUR/);
assert.match(api, /SIL_FEEDBACK_DATABASE_URL/);
assert.match(tests, /production environment fails closed/);
assert.match(tests, /oversized JSON is rejected/);

console.log("SIL feedback page parity, consent, preview-only guard, report links and frontend secret isolation passed.");
