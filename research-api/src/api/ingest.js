import { neon } from "@neondatabase/serverless";
import { timingSafeEqual } from "node:crypto";
import { createNeonIngestStore, runEnabledSources } from "../lib/ingest-runner.js";
import { collectSource } from "../lib/feed-engine.js";

export const config = { maxDuration: 60 };

function authorized(req, secret) {
  const header = req.headers?.authorization;
  if (typeof header !== "string" || !header.startsWith("Bearer ")) return false;
  const supplied = Buffer.from(header.slice(7));
  const expected = Buffer.from(secret);
  return supplied.length === expected.length && timingSafeEqual(supplied, expected);
}

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Content-Type-Options", "nosniff");

  if (req.method !== "GET" && req.method !== "POST") {
    res.setHeader("Allow", "GET, POST");
    return res.status(405).json({ error: "Method not allowed" });
  }

  const secret = process.env.INGEST_CRON_SECRET || process.env.CRON_SECRET;
  if (!secret) {
    return res.status(503).json({ error: "Ingestion authentication is not configured" });
  }
  if (!authorized(req, secret)) {
    return res.status(401).json({ error: "Unauthorized" });
  }
  const databaseUrl = process.env.FEED_DATABASE_URL || process.env.DATABASE_WRITE_URL;
  if (!databaseUrl) {
    return res.status(503).json({ error: "Feed writer database is not configured" });
  }

  try {
    const sql = neon(databaseUrl);
    const sources = await sql`SELECT
        source_id, platform, connector, base_url, terms_url, enabled,
        policy_acknowledged, policy_reviewed_on, policy_status, retention_days,
        config_json
      FROM public.feed_sources
      WHERE enabled = TRUE
      ORDER BY source_id`;

    const store = createNeonIngestStore(sql);
    const runs = await runEnabledSources({
      sources,
      store,
      collect: collectSource,
      now: new Date(),
    });

    const failed = runs.filter((run) => run.status === "failed").length;
    const dailyLimited = runs.filter((run) => run.status === "daily_limit_reached").length;
    const held = runs.filter((run) => run.status === "policy_hold").length;
    return res.status(200).json({
      status: failed ? "partial_failure" : held ? "policy_hold" : dailyLimited === runs.length && runs.length > 0 ? "daily_limit_reached" : "ok",
      source_count: sources.length,
      run_count: runs.length,
      succeeded: runs.filter((run) => run.status === "succeeded").length,
      policy_held: held,
      daily_limited: dailyLimited,
      failed,
      runs,
    });
  } catch (error) {
    console.error("feed_ingestion_failed", error?.message || "unknown error");
    return res.status(503).json({ error: "Feed ingestion temporarily unavailable" });
  }
}
