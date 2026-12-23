import { handleSchedule } from "@vercel/schedules";
import { runStagingMonitoring } from "../lib/runner.js";

export const POST = handleSchedule(async (metadata) => {
  const summary = await runStagingMonitoring({ env: process.env, argv: [] });
  console.log(JSON.stringify({
    schedule_name: metadata.name,
    execution_id: metadata.executionId,
    scheduled_at: metadata.scheduledAt.toISOString(),
    summary
  }));
});
