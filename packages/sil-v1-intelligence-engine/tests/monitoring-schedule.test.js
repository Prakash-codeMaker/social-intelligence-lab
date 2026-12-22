import test from "node:test";
import assert from "node:assert/strict";
import { monitoringScheduleKey, parseMonitoringSchedule } from "../src/monitoring-schedule.js";

test("daily schedule is due at its configured wall-clock minute in the configured timezone", () => {
  assert.equal(monitoringScheduleKey("daily@09:00 Asia/Kolkata", new Date("2026-12-23T03:30:00.000Z")),
    "daily:2026-12-23");
  assert.equal(monitoringScheduleKey("daily@09:00 Asia/Kolkata", new Date("2026-12-23T03:29:00.000Z")), null);
  assert.equal(monitoringScheduleKey("daily@09:00 Asia/Kolkata", new Date("2026-12-23T03:30:30.000Z")),
    "daily:2026-12-23");
  assert.equal(monitoringScheduleKey("daily@09:00 Asia/Kolkata", new Date("2026-12-23T03:36:00.000Z")),
    "daily:2026-12-23");
});

test("weekly schedules run only on the configured weekday", () => {
  assert.equal(monitoringScheduleKey("weekly@Mon-09:00 Asia/Kolkata", new Date("2026-12-28T03:30:00.000Z")),
    "weekly:2026-12-28");
  assert.equal(monitoringScheduleKey("weekly@Mon-09:00 Asia/Kolkata", new Date("2026-12-29T03:30:00.000Z")), null);
});

test("schedule parser rejects malformed times and unsupported specifications", () => {
  assert.throws(() => parseMonitoringSchedule("daily@25:00 Asia/Kolkata"), /Invalid monitoring schedule/);
  assert.throws(() => parseMonitoringSchedule("daily@09:00 Mars/Olympus"), /Invalid IANA timezone/);
  assert.throws(() => parseMonitoringSchedule("hourly Asia/Kolkata"), /Unsupported/);
});
