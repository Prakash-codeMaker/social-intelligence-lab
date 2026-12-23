import { runStagingMonitoring } from "../lib/runner.js";

export const config = { maxDuration: 300 };

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Content-Type-Options", "nosniff");

  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({ error: "Method not allowed" });
  }

  const secret = String(process.env.CRON_SECRET || "");
  const authorization = String(req.headers.authorization || "");
  if (!secret || authorization !== "Bearer " + secret) {
    return res.status(401).json({ error: "Unauthorized" });
  }

  try {
    const summary = await runStagingMonitoring({ env: process.env, argv: [] });
    return res.status(200).json(summary);
  } catch (error) {
    console.error("sil_staging_monitoring_failed", error?.message || "unknown");
    return res.status(503).json({ error: "Staging monitoring run failed" });
  }
}
