import { timingSafeEqual } from "node:crypto";

export function isAuthorizedIngestRequest(req, secret) {
  if (typeof secret !== "string" || secret.length === 0) return false;
  const header = req?.headers?.authorization;
  if (typeof header !== "string" || !header.startsWith("Bearer ")) return false;

  const supplied = Buffer.from(header.slice(7));
  const expected = Buffer.from(secret);
  return supplied.length === expected.length && timingSafeEqual(supplied, expected);
}
