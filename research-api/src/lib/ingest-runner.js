import { createHash, randomUUID } from "node:crypto";
import { FeedError, validateSourceTarget } from "./feed-engine.js";
import { canonicalPolicyReviewDate } from "./policy-date.js";

/**
 * Deterministic UUIDv8 for an individual source within one scheduled execution.
 * This lets duplicate deliveries of the same Vercel execution share one run key.
 */
export function createScheduledRunId(executionId, sourceId) {
  if (typeof executionId !== "string" || !executionId.trim() ||
      typeof sourceId !== "string" || !sourceId.trim()) {
    throw new TypeError("executionId and sourceId are required");
  }
  const hex = createHash("sha256")
    .update("sil-scheduled-feed-run:")
    .update(executionId.trim())
    .update(":")
    .update(sourceId.trim())
    .digest("hex")
    .slice(0, 32)
    .split("");
  hex[12] = "8";
  hex[16] = (parseInt(hex[16], 16) & 0x3 | 0x8).toString(16);
  const value = hex.join("");
  return [
    value.slice(0, 8),
    value.slice(8, 12),
    value.slice(12, 16),
    value.slice(16, 20),
    value.slice(20),
  ].join("-");
}

const POLICY_CODES = new Set([
  "policy_hold",
  "policy_review_missing",
  "policy_review_date_mismatch",
  "policy_review_scope_missing",
  "terms_url_mismatch",
]);

function safeError(error) {
  if (error instanceof FeedError) {
    return { code: error.code, message: error.message };
  }
  const sqlState = typeof error?.code === "string" && /^[0-9A-Z]{5}$/.test(error.code) ? error.code : null;
  return { code: sqlState || "collector_error", message: "The collector or persistence step failed; detailed error omitted." };
}

export async function processSourceRun({
  source,
  store,
  collect,
  now = new Date(),
  runId = randomUUID(),
  skipIfAlreadyExists = false,
}) {
  if (!source || !store || typeof collect !== "function") {
    throw new TypeError("source, store and collect are required");
  }

  const dailyLimit = Number(source.config_json?.policy_review?.limits?.daily_runs);
  if (Number.isSafeInteger(dailyLimit) && dailyLimit > 0 && typeof store.countRunsToday === "function") {
    const runCount = await store.countRunsToday(source.source_id, now);
    if (runCount >= dailyLimit) {
      return {
        source_id: source.source_id,
        status: "daily_limit_reached",
        daily_limit: dailyLimit,
      };
    }
  }

  const startedAt = now.toISOString();
  const created = await store.createRun({
    runId,
    sourceId: source.source_id,
    startedAt,
  });
  if (skipIfAlreadyExists && created === false) {
    return {
      source_id: source.source_id,
      run_id: runId,
      status: "duplicate_run_skipped",
      request_count: 0,
      records_scanned: 0,
      observations_written: 0,
    };
  }

  let collected = { request_count: 0, records_scanned: 0, observations: [] };

  try {
    validateSourceTarget(source);
    collected = await collect(source, { now });
    const observationsWritten = await store.writeObservations(source, collected, now);
    const status = collected.noEnabledQueries ? "no_enabled_queries" : "succeeded";

    await store.completeRun({
      runId,
      completedAt: now.toISOString(),
      status,
      requestCount: collected.request_count || 0,
      recordsScanned: collected.records_scanned || 0,
      observationsWritten,
      errorCode: null,
      errorMessage: null,
    });

    return {
      source_id: source.source_id,
      run_id: runId,
      status,
      request_count: collected.request_count || 0,
      records_scanned: collected.records_scanned || 0,
      observations_written: observationsWritten,
    };
  } catch (error) {
    const policyHold = POLICY_CODES.has(error?.code);
    const safe = safeError(error);
    await store.completeRun({
      runId,
      completedAt: now.toISOString(),
      status: policyHold ? "policy_hold" : "failed",
      requestCount: collected.request_count || 0,
      recordsScanned: collected.records_scanned || 0,
      observationsWritten: 0,
      errorCode: safe.code,
      errorMessage: safe.message,
    });

    return {
      source_id: source.source_id,
      run_id: runId,
      status: policyHold ? "policy_hold" : "failed",
      request_count: collected.request_count || 0,
      records_scanned: collected.records_scanned || 0,
      observations_written: 0,
      error: safe,
    };
  }
}

export async function runEnabledSources({ sources, store, collect, now = new Date(), runIdForSource = null }) {
  if (!Array.isArray(sources)) throw new TypeError("sources must be an array");
  const results = [];
  for (const source of sources) {
    if (source?.enabled !== true) continue;
    results.push(await processSourceRun({
      source,
      store,
      collect,
      now,
      runId: typeof runIdForSource === "function" ? runIdForSource(source) : undefined,
      skipIfAlreadyExists: typeof runIdForSource === "function",
    }));
  }
  return results;
}

/**
 * Neon HTTP store. Observations are written in one INSERT statement per source
 * so a failed batch cannot leave a partially inserted set for that source.
 */
export function createNeonIngestStore(sql) {
  if (typeof sql !== "function") throw new TypeError("sql client is required");

  return {
    async countRunsToday(sourceId, now) {
      const dayStart = new Date(Date.UTC(
        now.getUTCFullYear(),
        now.getUTCMonth(),
        now.getUTCDate()
      )).toISOString();
      const rows = await sql`SELECT COUNT(*)::int AS run_count
        FROM public.feed_runs
        WHERE source_id = ${sourceId}
          AND started_at >= ${dayStart}
          AND status <> 'policy_hold'`;
      return Number(rows[0]?.run_count || 0);
    },

    async createRun({ runId, sourceId, startedAt }) {
      const inserted = await sql`INSERT INTO public.feed_runs (run_id, source_id, started_at, status)
        VALUES (${runId}, ${sourceId}, ${startedAt}, 'running')
        ON CONFLICT (run_id) DO NOTHING
        RETURNING run_id`;
      return inserted.length > 0;
    },

    async completeRun(run) {
      await sql`UPDATE public.feed_runs
        SET completed_at = ${run.completedAt},
            status = ${run.status},
            request_count = ${run.requestCount},
            records_scanned = ${run.recordsScanned},
            observations_written = ${run.observationsWritten},
            error_code = ${run.errorCode},
            error_message = ${run.errorMessage},
            diagnostics_json = ${JSON.stringify({ network_requests: run.requestCount, raw_content_persisted: false })}::jsonb
        WHERE run_id = ${run.runId}`;
    },

    async writeObservations(source, collected, now) {
      const observations = collected?.observations || [];
      if (!Array.isArray(observations)) throw new FeedError("invalid_observation_batch", "Collector returned an invalid observation batch.");
      if (!observations.length) return 0;

      const retentionDays = Math.max(1, Math.min(Number(source.retention_days) || 30, 30));
      const expiresAt = new Date(now.getTime() + retentionDays * 24 * 60 * 60 * 1000).toISOString();
      const rows = observations.map((obs) => {
        if (
          typeof obs.segment_key !== "string" || !obs.segment_key ||
          typeof obs.segment_label !== "string" || !obs.segment_label ||
          typeof obs.metric_key !== "string" || !obs.metric_key ||
          typeof obs.metric_value !== "number" ||
          !Number.isFinite(obs.metric_value) || obs.metric_value < 0 ||
          typeof obs.unit !== "string" || !obs.unit ||
          !canonicalPolicyReviewDate(obs.period_start) ||
          !canonicalPolicyReviewDate(obs.period_end) ||
          obs.period_end < obs.period_start ||
          typeof obs.observed_at !== "string" || Number.isNaN(Date.parse(obs.observed_at)) ||
          typeof obs.data_scope !== "string" || !obs.data_scope ||
          typeof obs.source_endpoint !== "string" || !obs.source_endpoint
        ) {
          throw new FeedError("invalid_observation", "Collector returned an incomplete or invalid aggregate observation.");
        }
        const sampleSize = obs.sample_size == null ? null : Number(obs.sample_size);
        if (sampleSize !== null && (!Number.isSafeInteger(sampleSize) || sampleSize < 0)) {
          throw new FeedError("invalid_observation", "Collector returned an invalid sample size.");
        }
        return {
          observation_id: randomUUID(),
          source_id: source.source_id,
          platform: source.platform,
          segment_key: obs.segment_key,
          segment_label: obs.segment_label,
          metric_key: obs.metric_key,
          metric_value: obs.metric_value,
          unit: obs.unit,
          period_start: obs.period_start,
          period_end: obs.period_end,
          observed_at: obs.observed_at,
          sample_size: sampleSize,
          data_scope: obs.data_scope,
          quality_flags_json: obs.quality_flags || {},
          source_endpoint: obs.source_endpoint,
          terms_url: source.terms_url,
          retention_expires_at: expiresAt,
        };
      });

      const inserted = await sql`INSERT INTO public.feed_observations (
          observation_id, source_id, platform, segment_key, segment_label, metric_key,
          metric_value, unit, period_start, period_end, observed_at, sample_size,
          data_scope, quality_flags_json, source_endpoint, terms_url, retention_expires_at
        )
        SELECT
          incoming.observation_id, incoming.source_id, incoming.platform,
          incoming.segment_key, incoming.segment_label, incoming.metric_key,
          incoming.metric_value, incoming.unit, incoming.period_start, incoming.period_end,
          incoming.observed_at, incoming.sample_size, incoming.data_scope,
          incoming.quality_flags_json, incoming.source_endpoint, incoming.terms_url,
          incoming.retention_expires_at
        FROM jsonb_to_recordset(${JSON.stringify(rows)}::jsonb) AS incoming(
          observation_id uuid, source_id text, platform text, segment_key text,
          segment_label text, metric_key text, metric_value double precision, unit text,
          period_start date, period_end date, observed_at timestamptz, sample_size integer,
          data_scope text, quality_flags_json jsonb, source_endpoint text, terms_url text,
          retention_expires_at timestamptz
        )
        ON CONFLICT (source_id, segment_key, metric_key, period_start)
        DO UPDATE SET
          segment_label = EXCLUDED.segment_label,
          metric_value = EXCLUDED.metric_value,
          period_end = EXCLUDED.period_end,
          observed_at = EXCLUDED.observed_at,
          sample_size = EXCLUDED.sample_size,
          data_scope = EXCLUDED.data_scope,
          quality_flags_json = EXCLUDED.quality_flags_json,
          source_endpoint = EXCLUDED.source_endpoint,
          terms_url = EXCLUDED.terms_url,
          retention_expires_at = EXCLUDED.retention_expires_at
        WHERE EXCLUDED.observed_at > public.feed_observations.observed_at
        RETURNING observation_id`;

      return inserted.length;
    },
  };
}
