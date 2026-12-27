import { timingSafeEqual } from "node:crypto";
import { Schedules } from "@vercel/schedules";

const BRANCH = "feature/sil-v1-intelligence-engine";
const SCHEDULE = "sil-daily-monitoring";

function sameSecret(expected, supplied) {
  if (typeof expected !== "string" || typeof supplied !== "string") return false;
  const left = Buffer.from(expected);
  const right = Buffer.from(supplied);
  return left.length === right.length && timingSafeEqual(left, right);
}

export default async function handler(req, res) {
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({ error: "Method not allowed" });
  }

  const branch = process.env.VERCEL_GIT_COMMIT_REF || "";
  if (
    process.env.VERCEL_ENV !== "preview" ||
    branch !== BRANCH ||
    process.env.SIL_MONITORING_STAGING_MODE !== "true" ||
    process.env.SIL_MONITORING_FORCE_BOOTSTRAP_ONCE === "true"
  ) {
    return res.status(404).json({ error: "Not found" });
  }

  const supplied = typeof req.query?.token === "string" ? req.query.token : "";
  if (!sameSecret(process.env.SIL_MONITORING_SMOKE_TOKEN, supplied)) {
    return res.status(404).json({ error: "Not found" });
  }

  try {
    const schedule = await Schedules.get({ name: SCHEDULE });
    if (
      !schedule ||
      schedule.target?.type !== "function" ||
      !String(schedule.target.function || "").includes("monitoring-runner")
    ) {
      return res.status(409).json({
        error: "The expected monitoring schedule is not registered for this Preview deployment.",
        scheduleFound: Boolean(schedule),
        targetType: schedule?.target?.type || null
      });
    }

    await Schedules.invoke({ name: SCHEDULE });
    return res.status(202).json({
      accepted: true,
      schedule: SCHEDULE,
      scheduleStateBeforeInvoke: schedule.state || null,
      branch,
      mode: "preview-staging-only"
    });
  } catch (error) {
    console.error("SIL staging schedule smoke invocation failed:", error?.message || "unknown error");
    return res.status(502).json({ error: "Schedule invocation failed", detail: error?.message || "unknown error" });
  }
}
