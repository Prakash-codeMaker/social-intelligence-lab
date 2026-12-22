/**
 * Normalize a policy-review DATE returned by PostgreSQL/Vercel.
 * A SQL DATE may serialize as YYYY-MM-DD or ISO midnight.
 */
export function canonicalPolicyReviewDate(value) {
  if (typeof value !== "string") return null;
  const match = /^(\d{4}-\d{2}-\d{2})(?:T00:00:00(?:\.000)?Z)?$/.exec(value);
  if (!match) return null;
  const day = match[1];
  const date = new Date(day + "T00:00:00.000Z");
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== day) return null;
  return day;
}

export function isValidPolicyReviewDate(value) {
  return canonicalPolicyReviewDate(value) !== null;
}
