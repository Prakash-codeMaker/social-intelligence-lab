const API_URL = "https://social-intelligence-lab-staging-api.vercel.app/api/feedback";
const form = document.getElementById("feedbackForm");
const typeSelect = document.getElementById("feedbackType");
const reportFields = document.getElementById("reportFields");
const pilotFields = document.getElementById("pilotFields");
const message = document.getElementById("message");
const messageLabel = document.getElementById("messageLabel");
const messageHelp = document.getElementById("messageHelp");
const contactEmail = document.getElementById("contactEmail");
const reportReference = document.getElementById("reportReference");
const reportVersion = document.getElementById("reportVersion");
const usefulness = document.getElementById("usefulness");
const actionTaken = document.getElementById("actionTaken");
const consent = document.getElementById("consent");
const submitButton = document.getElementById("submitButton");
const status = document.getElementById("formStatus");
const successPanel = document.getElementById("successPanel");

const params = new URLSearchParams(window.location.search);
const initialType = params.get("type");
if (["report_feedback", "pilot_request"].includes(initialType)) typeSelect.value = initialType;
if (params.get("report")) reportReference.value = params.get("report").slice(0, 120);
if (params.get("version")) reportVersion.value = params.get("version").slice(0, 40);
if (reportReference.value) reportReference.readOnly = true;
if (reportVersion.value) reportVersion.readOnly = true;

function updateFields() {
  const reportMode = typeSelect.value === "report_feedback";
  const pilotMode = typeSelect.value === "pilot_request";
  reportFields.hidden = !reportMode;
  pilotFields.hidden = !pilotMode;
  usefulness.required = reportMode;
  actionTaken.required = reportMode;
  reportReference.required = reportMode;
  reportVersion.required = reportMode;
  contactEmail.required = pilotMode;
  message.required = !reportMode;
  messageLabel.textContent = reportMode
    ? "What could be improved? (Optional)"
    : pilotMode
      ? "What would you like to validate in a pilot?"
      : "Describe the problem or suggestion";
  messageHelp.textContent = reportMode
    ? "Comments are optional. Your structured usefulness and action responses are still recorded."
    : "Please include enough detail for the team to understand the request (20–3,000 characters).";
  if (pilotMode) document.getElementById("issueCategory").value = "pilot_interest";
}
typeSelect.addEventListener("change", updateFields);
updateFields();

function getValue(name) {
  const value = new FormData(form).get(name);
  return typeof value === "string" ? value.trim() : "";
}

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  status.textContent = "";
  if (!form.reportValidity()) return;

  const payload = {
    feedback_type: getValue("feedback_type"),
    respondent_role: getValue("respondent_role"),
    issue_category: getValue("issue_category"),
    message: getValue("message") || null,
    contact_email: getValue("contact_email") || null,
    company: getValue("company") || null,
    report_reference: getValue("report_reference") || null,
    report_version: getValue("report_version") || null,
    usefulness: getValue("usefulness") || null,
    action_taken: getValue("action_taken") || null,
    rating: getValue("rating") || null,
    source_path: window.location.pathname,
    utm_source: params.get("utm_source") || null,
    utm_medium: params.get("utm_medium") || null,
    utm_campaign: params.get("utm_campaign") || null,
    consent: consent.checked,
    website: getValue("website"),
  };

  submitButton.disabled = true;
  submitButton.textContent = "Sending privately…";
  try {
    const response = await fetch(API_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "omit",
      cache: "no-store",
      body: JSON.stringify(payload),
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error || "Feedback could not be submitted.");
    document.getElementById("submissionReference").textContent = result.submission_id || "received";
    successPanel.hidden = false;
    form.hidden = true;
    successPanel.scrollIntoView({ behavior: "smooth", block: "nearest" });
  } catch (error) {
    status.textContent = error?.message || "Feedback could not be submitted. Please try again.";
    submitButton.disabled = false;
    submitButton.innerHTML = 'Send private feedback <span aria-hidden="true">→</span>';
  }
});
