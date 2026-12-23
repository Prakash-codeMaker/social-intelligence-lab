const localQueues = new Map();

/**
 * Serializes report-version writes for one report.
 * Web Locks coordinate tabs on the same origin; the fallback only coordinates
 * callers sharing this module instance. Cross-device writers still require a
 * database-side atomic allocator.
 */
export async function withReportVersionLock(scope, task, lockManager = globalThis.navigator?.locks) {
  if (typeof scope !== "string" || !scope.trim()) {
    throw new TypeError("A report-version lock scope is required.");
  }
  if (typeof task !== "function") {
    throw new TypeError("A report-version lock task must be a function.");
  }
  if (lockManager && typeof lockManager.request === "function") {
    return lockManager.request(scope, { mode: "exclusive" }, task);
  }

  const previous = localQueues.get(scope) || Promise.resolve();
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const current = previous.then(() => gate);
  localQueues.set(scope, current);
  await previous;

  try {
    return await task();
  } finally {
    release();
    if (localQueues.get(scope) === current) localQueues.delete(scope);
  }
}
