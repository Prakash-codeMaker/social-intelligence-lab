import { handleSchedule } from "@vercel/schedules";
import { createIngestHandler } from "./ingest.js";

function captureResponse() {
  return {
    statusCode: 200,
    payload: null,
    setHeader() {},
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.payload = payload;
      return this;
    },
  };
}

/**
 * Private Vercel Schedule target. The schedule/v1beta trigger makes this
 * function unavailable through a public URL; handleSchedule validates that
 * invocations originate from Vercel's scheduler.
 */
export const POST = handleSchedule(async (metadata) => {
  const env = process.env;
  if (env.VERCEL_ENV !== "preview" || env.SIL_ENABLE_STAGING_SCHEDULE !== "true") {
    return;
  }

  const response = captureResponse();
  const handler = createIngestHandler({
    env,
    trustedSchedule: true,
    scheduleExecutionId: metadata.executionId,
  });
  await handler(
    { method: "GET", query: { mode: "scheduled" }, headers: {} },
    response,
  );

  if (response.statusCode >= 400) {
    const code = response.payload?.error || "staging_ingestion_failed";
    throw new Error("Staging feed refresh failed: " + code);
  }
  if (response.statusCode === 204) return;

  const result = response.payload || {};
  console.log("sil_staging_feed_refresh", JSON.stringify({
    schedule: metadata.name,
    scheduled_at: metadata.scheduledAt.toISOString(),
    status: result.status || "unknown",
    sources: Number(result.source_count || 0),
    runs: Number(result.run_count || 0),
    succeeded: Number(result.succeeded || 0),
    policy_held: Number(result.policy_held || 0),
    failed: Number(result.failed || 0),
  }));
});
