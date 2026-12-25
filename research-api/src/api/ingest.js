import { createNeonIngestStore, createScheduledRunId, runEnabledSources } from "../lib/ingest-runner.js";
import { collectSource } from "../lib/feed-engine.js";
import { isAuthorizedIngestRequest } from "../lib/ingest-auth.js";

export const config = { maxDuration: 60 };

const MOCK_SOURCE_ID = "sil_staging_mock_fixture";

function createMockCollector() {
  return async (_source, { now }) => {
    const observedAt = now.toISOString();
    const day = observedAt.slice(0, 10);
    return {
      request_count: 0,
      records_scanned: 3,
      observations: [{
        segment_key: "mock:staging-smoke",
        segment_label: "Synthetic staging smoke test",
        metric_key: "synthetic_signal_sample_count",
        metric_value: 3,
        unit: "signals",
        period_start: day,
        period_end: day,
        observed_at: observedAt,
        sample_size: 3,
        data_scope: "synthetic_staging_fixture_not_platform_observation",
        quality_flags: {
          synthetic: true,
          network_requests: 0,
          raw_content_persisted: false,
        },
        source_endpoint: "mock://social-intelligence-lab/staging-smoke",
      }],
    };
  };
}

export function createIngestHandler({
  neonClient = null,
  env = process.env,
  collectReal = collectSource,
  now = () => new Date(),
  trustedSchedule = false,
  scheduleExecutionId = null,
} = {}) {
  return async function handler(req, res) {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");

    if (req.method !== "GET" && req.method !== "POST") {
      res.setHeader("Allow", "GET, POST");
      return res.status(405).json({ error: "Method not allowed" });
    }

    const isPreview = env.VERCEL_ENV === "preview";
    const wantsScheduled = req.method === "GET" && req.query?.mode === "scheduled";
    const stagingScheduleEnabled = trustedSchedule === true &&
      wantsScheduled &&
      isPreview &&
      env.SIL_ENABLE_STAGING_SCHEDULE === "true";
    const wantsMock = (
      (req.method === "POST" && req.body?.mode === "mock") ||
      (req.method === "GET" && req.query?.mode === "mock")
    );

    // The schedule exists on all Vercel environments, but is deliberately a
    // no-op outside Preview. It can never activate live ingestion in Production.
    if (wantsScheduled && !isPreview) {
      return res.status(204).json({ status: "skipped", reason: "Staging schedule is Preview-only." });
    }
    if (wantsScheduled && !stagingScheduleEnabled) {
      return res.status(204).json({ status: "skipped", reason: "Scheduled ingestion is callable only by the private staging schedule when its Preview gate is enabled." });
    }
    // Vercel's project-level SSO protects the Preview deployment. This GET path
    // exists only so an authenticated Vercel operator can trigger a synthetic run
    // through the protected preview-fetch interface, which cannot send headers.
    const ssoProtectedPreviewMock = isPreview &&
      req.method === "GET" &&
      req.query?.mode === "mock" &&
      env.INGEST_MOCK_MODE === "true";

    const secret = env.INGEST_CRON_SECRET || env.CRON_SECRET;
    if (!secret && !stagingScheduleEnabled) {
      return res.status(503).json({ error: "Ingestion authentication is not configured" });
    }
    if (!stagingScheduleEnabled && !isAuthorizedIngestRequest(req, secret) && !ssoProtectedPreviewMock) {
      return res.status(401).json({ error: "Unauthorized" });
    }

    if (isPreview && !wantsMock && !stagingScheduleEnabled) {
      return res.status(403).json({ error: "Preview ingestion is restricted to authenticated mock mode or explicitly enabled staging schedules." });
    }
    if (wantsMock && (!isPreview || env.INGEST_MOCK_MODE !== "true")) {
      return res.status(403).json({ error: "Mock ingestion is not enabled for this environment." });
    }

    const databaseUrl = env.FEED_DATABASE_URL || env.DATABASE_WRITE_URL;
    if (!databaseUrl) {
      return res.status(503).json({ error: "Feed writer database is not configured" });
    }
    if (stagingScheduleEnabled) {
      let databaseHost = null;
      try {
        const parsed = new URL(databaseUrl);
        if (parsed.protocol === "postgres:" || parsed.protocol === "postgresql:") {
          databaseHost = parsed.hostname.toLowerCase();
        }
      } catch { /* Fail closed below when the configured URL cannot be parsed. */ }
      const pinnedHost = String(env.STAGING_DATABASE_HOST || "").trim().toLowerCase();
      if (!pinnedHost || !databaseHost || databaseHost !== pinnedHost) {
        return res.status(503).json({ error: "Scheduled ingestion requires an exact staging database host pin." });
      }
    }

    try {
      const client = neonClient || (await import("@neondatabase/serverless")).neon;
      const sql = client(databaseUrl);
      let sources;

      if (wantsMock) {
        const fixtureRows = await sql`SELECT
            source_id, platform, connector, base_url, terms_url, enabled,
            policy_acknowledged, policy_reviewed_on::text AS policy_reviewed_on, policy_status, retention_days,
            config_json
          FROM public.feed_sources
          WHERE source_id = ${MOCK_SOURCE_ID}
          LIMIT 1`;
        if (!fixtureRows.length) {
          return res.status(503).json({ error: "Staging mock fixture is not configured" });
        }
        // The database fixture remains disabled; only this in-memory copy is enabled.
        sources = fixtureRows.map((source) => ({ ...source, enabled: true }));
      } else {
        sources = await sql`SELECT
            source_id, platform, connector, base_url, terms_url, enabled,
            policy_acknowledged, policy_reviewed_on::text AS policy_reviewed_on, policy_status, retention_days,
            config_json
          FROM public.feed_sources
          WHERE enabled = TRUE
          ORDER BY source_id`;
      }

      const store = createNeonIngestStore(sql);
      const runs = await runEnabledSources({
        sources,
        store,
        collect: wantsMock ? createMockCollector() : collectReal,
        now: now(),
        runIdForSource: stagingScheduleEnabled && scheduleExecutionId
          ? (source) => createScheduledRunId(scheduleExecutionId, source.source_id)
          : null,
      });

      const failed = runs.filter((run) => run.status === "failed").length;
      const dailyLimited = runs.filter((run) => run.status === "daily_limit_reached").length;
      const held = runs.filter((run) => run.status === "policy_hold").length;
      return res.status(200).json({
        status: failed ? "partial_failure" : held ? "policy_hold" : dailyLimited === runs.length && runs.length > 0 ? "daily_limit_reached" : "ok",
        mode: wantsMock ? "mock" : "live",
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
  };
}

export default createIngestHandler();
