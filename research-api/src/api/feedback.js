import { createHmac } from "node:crypto";

export const FEEDBACK_CONSENT_VERSION = "feedback-privacy-v1-2026-12";
const FEEDBACK_TYPES = new Set(["bug", "report_feedback", "feature_request", "pilot_request", "other"]);
const RESPONDENT_ROLES = new Set(["agency_owner", "account_manager", "analyst", "client_stakeholder", "other"]);
const ISSUE_CATEGORIES = new Set([
  "accuracy", "missing_context", "comparison", "source_provenance",
  "report_export", "usability", "performance", "security_privacy",
  "pilot_interest", "other",
]);
const USEFULNESS_VALUES = new Set(["useful", "partly_useful", "not_useful", "not_assessed"]);
const ACTION_VALUES = new Set(["no_action_yet", "investigated", "changed_client_action", "shared_with_team", "other"]);
const MAX_BODY_BYTES = 8_000;
const MAX_PER_HOUR = 5;

const text = (value, max) => {
  if (value === undefined || value === null) return null;
  const valueText = String(value).trim();
  return valueText ? valueText.slice(0, max) : null;
};

export function validateFeedbackPayload(input = {}) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return { ok: false, error: "Submit a valid feedback form." };
  }

  const feedbackType = text(input.feedback_type, 40);
  const role = text(input.respondent_role, 40);
  const issueCategory = text(input.issue_category, 40);
  const message = text(input.message, 3_000);
  const email = text(input.contact_email, 254)?.toLowerCase() ?? null;
  const company = text(input.company, 120);
  const reportReference = text(input.report_reference, 120);
  const reportVersion = text(input.report_version, 40);
  const usefulness = text(input.usefulness, 40);
  const actionTaken = text(input.action_taken, 40);
  const ratingValue = input.rating === undefined || input.rating === null || input.rating === ""
    ? null
    : Number(input.rating);
  const sourcePath = text(input.source_path, 300);
  const utmSource = text(input.utm_source, 120);
  const utmMedium = text(input.utm_medium, 120);
  const utmCampaign = text(input.utm_campaign, 120);

  if (!FEEDBACK_TYPES.has(feedbackType)) return { ok: false, error: "Choose a feedback type." };
  if (!RESPONDENT_ROLES.has(role)) return { ok: false, error: "Choose the role that best describes you." };
  if (!ISSUE_CATEGORIES.has(issueCategory)) return { ok: false, error: "Choose an issue category." };
  if (input.consent !== true) return { ok: false, error: "Consent is required to submit feedback." };
  if (ratingValue !== null && (!Number.isInteger(ratingValue) || ratingValue < 1 || ratingValue > 5)) {
    return { ok: false, error: "Rating must be between 1 and 5." };
  }
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) {
    return { ok: false, error: "Enter a valid email address." };
  }
  if (feedbackType === "pilot_request" && !email) {
    return { ok: false, error: "Add an email address so the team can respond to your pilot request." };
  }
  if (feedbackType === "report_feedback") {
    if (!reportReference || !reportVersion) {
      return { ok: false, error: "A report reference and version are required for report feedback." };
    }
    if (!USEFULNESS_VALUES.has(usefulness)) return { ok: false, error: "Choose how useful the report was." };
    if (!ACTION_VALUES.has(actionTaken)) return { ok: false, error: "Choose what happened after reviewing the report." };
  } else if (message && message.length < 20) {
    return { ok: false, error: "Add at least 20 characters so the team can understand the request." };
  }
  if (feedbackType !== "report_feedback" && (!message || message.length < 20)) {
    return { ok: false, error: "Add at least 20 characters so the team can understand the request." };
  }

  return {
    ok: true,
    value: {
      feedbackType,
      message,
      contactEmail: email,
      company,
      reportReference,
      reportVersion,
      respondentRole: role,
      rating: ratingValue,
      usefulness: feedbackType === "report_feedback" ? usefulness : null,
      actionTaken: feedbackType === "report_feedback" ? actionTaken : null,
      issueCategory,
      sourcePath,
      utmSource,
      utmMedium,
      utmCampaign,
    },
  };
}

function setHeaders(res) {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  // This is an intentionally public, anonymous POST endpoint. It accepts no
  // cookies or authorization headers and never returns submitted content.
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");
  res.setHeader("Vary", "Origin");
}

function clientAddress(req) {
  const direct = req.headers?.["x-real-ip"] || req.headers?.["x-vercel-forwarded-for"];
  const forwarded = req.headers?.["x-forwarded-for"];
  return String(direct || (Array.isArray(forwarded) ? forwarded[0] : forwarded?.split(",")[0]) || "unknown")
    .trim()
    .slice(0, 128) || "unknown";
}

function ipDigest(address, secret) {
  return createHmac("sha256", secret).update(address).digest("hex");
}

export function createFeedbackHandler({
  neonClient = null,
  env = process.env,
  maxPerHour = MAX_PER_HOUR,
  getAddress = clientAddress,
} = {}) {
  return async function handler(req, res) {
    setHeaders(res);

    if (req.method === "OPTIONS") return res.status(204).end();
    if (req.method !== "POST") {
      res.setHeader("Allow", "POST, OPTIONS");
      return res.status(405).json({ error: "Method not allowed" });
    }

    // The credential exists only on the dedicated preview branch. This guard
    // prevents a future environment-variable mistake from writing to prod.
    if (env.VERCEL_ENV !== "preview") {
      return res.status(404).json({ error: "Feedback endpoint not available" });
    }

    const contentLength = Number(req.headers?.["content-length"] || 0);
    if (Number.isFinite(contentLength) && contentLength > MAX_BODY_BYTES) {
      return res.status(413).json({ error: "Submission is too large." });
    }
    const contentType = String(req.headers?.["content-type"] || "");
    if (!contentType.toLowerCase().startsWith("application/json")) {
      return res.status(415).json({ error: "Send feedback as JSON." });
    }

    let input = req.body;
    if (typeof input === "string") {
      try { input = JSON.parse(input); } catch {
        return res.status(400).json({ error: "Submit valid JSON." });
      }
    }
    if (!input || typeof input !== "object" || Array.isArray(input)) {
      return res.status(400).json({ error: "Submit a valid feedback form." });
    }

    // Quietly absorb common bot submissions without storing them.
    if (text(input.website, 200)) return res.status(202).json({ ok: true });
    if (Buffer.byteLength(JSON.stringify(input), "utf8") > MAX_BODY_BYTES) {
      return res.status(413).json({ error: "Submission is too large." });
    }

    const validation = validateFeedbackPayload(input);
    if (!validation.ok) return res.status(400).json({ error: validation.error });

    const databaseUrl = env.SIL_FEEDBACK_DATABASE_URL;
    const rateSecret = env.SIL_FEEDBACK_RATE_LIMIT_SECRET;
    if (!databaseUrl || !rateSecret) {
      return res.status(503).json({ error: "Feedback storage is not configured." });
    }

    try {
      const client = neonClient || (await import("@neondatabase/serverless")).neon;
      const sql = client(databaseUrl);
      const digest = ipDigest(getAddress(req), rateSecret);
      const rateRows = await sql`INSERT INTO sil_feedback.rate_limits
        (ip_digest, window_started_at, request_count, expires_at)
        VALUES (${digest}, NOW(), 1, NOW() + INTERVAL '1 hour')
        ON CONFLICT (ip_digest) DO UPDATE SET
          request_count = CASE
            WHEN sil_feedback.rate_limits.expires_at <= NOW() THEN 1
            ELSE sil_feedback.rate_limits.request_count + 1
          END,
          window_started_at = CASE
            WHEN sil_feedback.rate_limits.expires_at <= NOW() THEN NOW()
            ELSE sil_feedback.rate_limits.window_started_at
          END,
          expires_at = CASE
            WHEN sil_feedback.rate_limits.expires_at <= NOW() THEN NOW() + INTERVAL '1 hour'
            ELSE sil_feedback.rate_limits.expires_at
          END
        RETURNING request_count`;

      if (!rateRows?.length) throw new Error("rate_limit_unavailable");
      if (Number(rateRows[0].request_count) > maxPerHour) {
        return res.status(429).json({ error: "Too many submissions. Please try again later." });
      }

      const item = validation.value;
      const saved = await sql`INSERT INTO sil_feedback.submissions (
          feedback_type, message, contact_email, company, report_reference,
          report_version, respondent_role, rating, usefulness, action_taken,
          issue_category, consent, consent_version, consented_at, source_path,
          utm_source, utm_medium, utm_campaign
        ) VALUES (
          ${item.feedbackType}, ${item.message}, ${item.contactEmail}, ${item.company},
          ${item.reportReference}, ${item.reportVersion}, ${item.respondentRole},
          ${item.rating}, ${item.usefulness}, ${item.actionTaken}, ${item.issueCategory},
          TRUE, ${FEEDBACK_CONSENT_VERSION}, NOW(), ${item.sourcePath},
          ${item.utmSource}, ${item.utmMedium}, ${item.utmCampaign}
        )
        RETURNING submission_id, created_at`;

      if (!saved?.length) throw new Error("feedback_insert_unavailable");

      // Expired keyed digests are removed as traffic arrives. Raw IP addresses
      // are never stored or logged.
      try {
        await sql`DELETE FROM sil_feedback.rate_limits WHERE expires_at < NOW()`;
      } catch {
        console.warn("sil_feedback_rate_limit_cleanup_failed");
      }

      return res.status(201).json({
        ok: true,
        submission_id: saved[0].submission_id,
        created_at: saved[0].created_at,
      });
    } catch (error) {
      console.error("sil_feedback_submission_failed", error?.code || "database_error");
      return res.status(503).json({ error: "Feedback could not be saved. Please try again later." });
    }
  };
}

export default createFeedbackHandler();
