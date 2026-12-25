import { buildDecisionBrief } from "../lib/decision-brief.js";

export function createDecisionBriefHandler({
  neonClient = null,
  env = process.env,
  now = () => new Date(),
} = {}) {
  return async function handler(req, res) {
    res.setHeader("Cache-Control", "private, no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    if (req.method !== "GET") {
      res.setHeader("Allow", "GET");
      return res.status(405).json({ error: "Method not allowed" });
    }
    if (!env.DATABASE_URL) {
      return res.status(503).json({ error: "Research database is not configured" });
    }

    try {
      const client = neonClient || (await import("@neondatabase/serverless")).neon;
      const sql = client(env.DATABASE_URL);
      const generatedAt = now();
      const [sources, runs, observations] = await Promise.all([
        sql`SELECT source_id, platform, enabled, policy_acknowledged,
            policy_reviewed_on::text AS policy_reviewed_on, policy_status, retention_days
          FROM public.feed_sources
          ORDER BY platform, source_id`,
        sql`SELECT source_id, started_at, completed_at, status, request_count,
            records_scanned, observations_written, error_code, error_message
          FROM public.feed_runs
          WHERE started_at >= NOW() - INTERVAL '14 days'
          ORDER BY started_at DESC
          LIMIT 50`,
        sql`SELECT o.observation_id, o.source_id, s.platform,
            s.source_id AS source_name, o.segment_key, o.segment_label,
            o.metric_key, o.metric_value, o.unit, o.period_start::text AS period_start,
            o.period_end::text AS period_end, o.observed_at, o.sample_size,
            o.data_scope, o.quality_flags_json, o.source_endpoint, o.terms_url
          FROM public.feed_observations o
          INNER JOIN public.feed_sources s ON s.source_id = o.source_id
          WHERE s.enabled = TRUE
            AND s.policy_acknowledged = TRUE
            AND s.policy_status = 'reviewed_public_api_aggregate_only'
            AND s.policy_reviewed_on IS NOT NULL
            AND o.retention_expires_at > NOW()
            AND o.observed_at >= NOW() - INTERVAL '14 days'
            AND COALESCE(o.quality_flags_json->>'synthetic', 'false') <> 'true'
            AND COALESCE(o.quality_flags_json->>'synthetic_demo_only', 'false') <> 'true'
            AND o.data_scope NOT ILIKE '%synthetic%'
          ORDER BY o.observed_at DESC
          LIMIT 5000`,
      ]);
      const brief = buildDecisionBrief({ sources, runs, observations, now: generatedAt });
      return res.status(200).json(brief);
    } catch (error) {
      console.error("decision_brief_query_failed", error?.message || "unknown error");
      return res.status(503).json({ error: "Decision brief temporarily unavailable" });
    }
  };
}

export default createDecisionBriefHandler();
