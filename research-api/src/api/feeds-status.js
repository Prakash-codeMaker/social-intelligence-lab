import { assessSourceFreshness } from "../lib/data-quality.js";

export function createFeedsStatusHandler({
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
      const [sources, runs, observations] = await Promise.all([
        sql`SELECT source_id, platform, connector, enabled, policy_acknowledged,
            policy_reviewed_on::text AS policy_reviewed_on, policy_status, retention_days
          FROM public.feed_sources
          ORDER BY platform, source_id`,
        sql`SELECT DISTINCT ON (source_id)
            source_id, started_at, completed_at, status, request_count,
            records_scanned, observations_written, error_code
          FROM public.feed_runs
          WHERE started_at >= NOW() - INTERVAL '30 days'
          ORDER BY source_id, started_at DESC
          LIMIT 100`,
        sql`SELECT source_id,
            COUNT(*)::int AS observation_count_14d,
            MAX(observed_at) AS latest_observation_at,
            COUNT(*) FILTER (WHERE observed_at >= NOW() - INTERVAL '24 hours')::int AS observation_count_24h
          FROM public.feed_observations
          WHERE retention_expires_at > NOW()
            AND observed_at >= NOW() - INTERVAL '14 days'
            AND COALESCE(quality_flags_json->>'synthetic', 'false') <> 'true'
            AND COALESCE(quality_flags_json->>'synthetic_demo_only', 'false') <> 'true'
            AND data_scope NOT ILIKE '%synthetic%'
          GROUP BY source_id`,
      ]);

      const runBySource = new Map(runs.map((run) => [run.source_id, run]));
      const observationBySource = new Map(observations.map((row) => [row.source_id, row]));
      const generatedAt = now().toISOString();
      const sourceHealth = sources.map((source) => {
        const metrics = observationBySource.get(source.source_id) || {};
        const latestRun = runBySource.get(source.source_id) || null;
        return {
          source_id: source.source_id,
          platform: source.platform,
          connector: source.connector,
          enabled: source.enabled,
          policy_status: source.policy_status,
          policy_reviewed_on: source.policy_reviewed_on,
          retention_days: source.retention_days,
          observation_count_24h: Number(metrics.observation_count_24h || 0),
          ...assessSourceFreshness(
            source,
            metrics.latest_observation_at || null,
            metrics.observation_count_14d || 0,
            latestRun,
            new Date(generatedAt),
          ),
        };
      });
      const active = sourceHealth.filter((source) => source.enabled && source.authorized);
      const healthy = active.filter((source) => source.status === "healthy").length;

      return res.status(200).json({
        generated_at: generatedAt,
        window_days: 14,
        summary: {
          configured_sources: sourceHealth.length,
          authorized_sources: sourceHealth.filter((source) => source.authorized).length,
          enabled_sources: active.length,
          healthy_enabled_sources: healthy,
          observations_14d: sourceHealth.reduce((sum, source) => sum + source.observation_count_14d, 0),
        },
        sources: sourceHealth,
        limitations: [
          "Source availability is not proof of representative platform coverage.",
          "Freshness describes the most recent stored aggregate observation, not a real-time stream guarantee.",
          "Disabled, unapproved and synthetic sources are never counted as live social data.",
        ],
      });
    } catch (error) {
      console.error("feeds_status_query_failed", error?.message || "unknown error");
      return res.status(503).json({ error: "Feed status temporarily unavailable" });
    }
  };
}

export default createFeedsStatusHandler();
