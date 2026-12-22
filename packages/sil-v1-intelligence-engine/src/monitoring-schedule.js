const DAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

export function parseMonitoringSchedule(scheduleSpec) {
  const input = String(scheduleSpec ?? "").trim();
  const daily = input.match(/^daily@(\\d{2}:\\d{2})\\s+(.+)$/);
  const weekly = input.match(/^weekly@([A-Za-z]{3})-(\\d{2}:\\d{2})\\s+(.+)$/);
  const match = daily || weekly;
  if (!match) throw new TypeError("Unsupported monitoring schedule specification.");
  const cadence = daily ? "daily" : "weekly";
  const weekday = daily ? null : match[1];
  const time = daily ? match[1] : match[2];
  const timezone = daily ? match[2] : match[3];
  const [hour, minute] = time.split(":").map(Number);
  if (hour > 23 || minute > 59 || (weekday && !DAY_NAMES.includes(weekday))) {
    throw new TypeError("Invalid monitoring schedule time or weekday.");
  }
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: timezone }).format(new Date(0));
  } catch {
    throw new TypeError("Invalid IANA timezone in monitoring schedule.");
  }
  return { cadence, weekday, hour, minute, timezone };
}

export function monitoringScheduleKey(scheduleSpec, now = new Date()) {
  if (!(now instanceof Date) || Number.isNaN(now.getTime())) {
    throw new TypeError("Monitoring schedule requires a valid clock.");
  }
  const schedule = parseMonitoringSchedule(scheduleSpec);
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: schedule.timezone,
    year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", hourCycle: "h23",
    weekday: "short"
  }).formatToParts(now);
  const local = Object.fromEntries(parts.map(part => [part.type, part.value]));
  const localMinutes = Number(local.hour) * 60 + Number(local.minute);
  const scheduledMinutes = schedule.hour * 60 + schedule.minute;
  if (localMinutes < scheduledMinutes) return null;
  if (schedule.cadence === "weekly" && local.weekday !== schedule.weekday) return null;
  const dateKey = local.year + "-" + local.month + "-" + local.day;
  return schedule.cadence + ":" + dateKey;
}
