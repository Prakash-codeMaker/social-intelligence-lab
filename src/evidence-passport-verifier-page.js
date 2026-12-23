import { verifyEvidencePassport } from "./evidence-passport-verifier.js";

const fileInput = document.getElementById("passportFile");
const button = document.getElementById("verifyButton");
const drop = document.getElementById("dropZone");
const result = document.getElementById("result");
const title = document.getElementById("statusTitle");
const description = document.getElementById("statusDescription");
const checks = document.getElementById("checks");
let selectedFile = null;

function setFile(file) {
  selectedFile = file || null;
  button.disabled = !selectedFile;
  drop.querySelector("strong").textContent = selectedFile ? selectedFile.name : "Drop a passport JSON here or choose a file";
  result.hidden = true;
}
fileInput.addEventListener("change", () => setFile(fileInput.files && fileInput.files[0]));
["dragenter", "dragover"].forEach(type => drop.addEventListener(type, event => {
  event.preventDefault();
  drop.classList.add("drag");
}));
["dragleave", "drop"].forEach(type => drop.addEventListener(type, event => {
  event.preventDefault();
  drop.classList.remove("drag");
}));
drop.addEventListener("drop", event => {
  const file = event.dataTransfer && event.dataTransfer.files && event.dataTransfer.files[0];
  if (file) setFile(file);
});

function hex(buffer) {
  return Array.from(new Uint8Array(buffer)).map(byte => byte.toString(16).padStart(2, "0")).join("");
}
async function sha256(value) {
  if (!crypto.subtle) throw new Error("Secure SHA-256 is unavailable. Open this page in a modern browser over HTTPS.");
  return hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)));
}
function addCheck(label, value, detail = "") {
  const node = document.createElement("div");
  node.className = "check";
  const small = document.createElement("small");
  small.textContent = label;
  const strong = document.createElement("b");
  strong.textContent = value;
  node.append(small, strong);
  if (detail) {
    const note = document.createElement("span");
    note.className = "muted";
    note.textContent = detail;
    node.append(note);
  }
  checks.append(node);
}
function showError(message) {
  result.hidden = false;
  title.textContent = "Could not verify this file";
  title.className = "status bad";
  description.textContent = message;
  checks.replaceChildren();
}
function displayStatus(status) {
  if (status === "match") return "MATCH";
  if (status === "mismatch") return "MISMATCH";
  if (status === "unavailable") return "NOT AVAILABLE";
  return "UNVERIFIABLE";
}
function shortDigest(value) {
  return value ? String(value).slice(0, 20) + "…" : "Not supplied";
}

button.addEventListener("click", async () => {
  if (!selectedFile) return;
  button.disabled = true;
  button.textContent = "Checking…";
  result.hidden = true;
  checks.replaceChildren();
  try {
    if (selectedFile.size > 25 * 1024 * 1024) throw new Error("This verifier accepts passports up to 25 MB.");
    const passport = JSON.parse(await selectedFile.text());
    const verification = await verifyEvidencePassport(passport, sha256);
    const mismatch = verification.status === "mismatch";
    result.hidden = false;
    title.className = "status " + (mismatch ? "bad" : verification.status === "verified" ? "good" : "warn");
    title.textContent = mismatch ? "Evidence integrity check failed" :
      verification.status === "verified" ? "Evidence Passport and report receipt verified" :
      "Manifest verified; private dossier verification incomplete";
    description.textContent = mismatch ?
      "At least one stored digest or record-count check did not match. Do not rely on this file as an unchanged copy of its recorded Evidence Passport." :
      verification.status === "verified" ?
        "The record manifest, original passport dossier and report-version receipt digests all match their stored values. This confirms internal consistency, not source authenticity." :
        "The record manifest matches, but a private dossier or receipt digest was unavailable. This may be an older passport or one without a persisted report version.";
    addCheck("Passport ID", String(passport.passport_id || "Not supplied"));
    addCheck("Report", String(passport.report && passport.report.name || "Not supplied"));
    addCheck("Report version", passport.report_version && passport.report_version.version_number ? "v" + passport.report_version.version_number : "Not recorded");
    addCheck("Manifest records", passport.records.length.toLocaleString("en-IN"));
    addCheck("Record count", displayStatus(verification.record_count.status));
    addCheck("Records manifest SHA-256", displayStatus(verification.manifest.status), shortDigest(verification.manifest.expected));
    addCheck("Original dossier SHA-256", displayStatus(verification.dossier.status), verification.dossier.message);
    if (verification.dossier.actual) addCheck("Computed dossier digest", shortDigest(verification.dossier.actual));
    addCheck("Report receipt SHA-256", displayStatus(verification.receipt.status), verification.receipt.message);
    if (verification.receipt.actual) addCheck("Computed receipt digest", shortDigest(verification.receipt.actual));
    addCheck("Source authenticity", "Not verified", "The verifier cannot prove where the supplied observations originated.");
    addCheck("Digital signature", passport.verification.digitally_signed === true ? "Signed" : "Not signed");
  } catch (error) {
    showError(error.message || "The file could not be read.");
  } finally {
    button.disabled = !selectedFile;
    button.textContent = "Verify Evidence Passport";
  }
});