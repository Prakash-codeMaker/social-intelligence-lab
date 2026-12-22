import test from "node:test";
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";

const root = new URL("../../../", import.meta.url);
const read = path => readFile(new URL(path, root), "utf8");

test("public demo preview is a self-contained, read-only sample experience", async () => {
  const [index, demo, script, data, css, names] = await Promise.all([
    read("demo-preview/index.html"),
    read("demo-preview/demo.html"),
    read("demo-preview/demo.js"),
    read("demo-preview/demo-data.js"),
    read("demo-preview/demo.css"),
    readdir(new URL("demo-preview/", root))
  ]);
  assert.equal(index, demo, "the root route must open the demo directly");
  assert.match(index, /FICTIONAL SAMPLE DATA/);
  assert.match(index, /No account, upload or database write is created/);
  assert.match(index, /href="\/demo.css"/);
  assert.match(index, /src="\/demo.js"/);
  assert.doesNotMatch(index, /\/agency\.html|authForm|otpForm/i);
  assert.doesNotMatch(script, /\b(fetch|XMLHttpRequest|WebSocket|indexedDB|localStorage|sessionStorage)\b/i);
  assert.doesNotMatch(script, /neon\.from|neon\.auth|\.insert\s*\(/i);
  assert.match(data, /data_scope: "synthetic_demo_only"/);
  assert.match(data, /SYNTHETIC-DEMO-NOT-REAL/);
  assert.ok(css.includes(".demo-shell"));
  assert.deepEqual(names.sort(), ["README.md", "demo.css", "demo.html", "demo.js", "demo-data.js", "index.html"].sort());
  const links = [...index.matchAll(/href=["']([^"']+)["']/g)].map(match => match[1]);
  assert.ok(links.every(link => link.startsWith("/") || link.startsWith("#") || link.startsWith("https://github.com/Prakash-codeMaker/social-intelligence-lab")),
    "public demo links must be local assets or the repository source");
});
