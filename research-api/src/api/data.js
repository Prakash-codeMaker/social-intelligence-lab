import { neon } from "@neondatabase/serverless";

export default async function handler(req, res) {
  if (req.method !== "GET" && req.method !== "HEAD") {
    res.setHeader("Allow", "GET, HEAD");
    return res.status(405).json({ error: "Method not allowed" });
  }
  if (!process.env.DATABASE_URL) {
    return res.status(503).json({ error: "Research database is not configured" });
  }
  try {
    const sql = neon(process.env.DATABASE_URL);
    const rows = await sql`SELECT snapshot_id, release, generated_at, payload_gzip_base64, payload_sha256 FROM public.research_snapshots WHERE is_current = TRUE ORDER BY created_at DESC LIMIT 1`;
    if (!rows.length) return res.status(404).json({ error: "No published research snapshot" });
    const row = rows[0];
    res.setHeader("Cache-Control", "public, s-maxage=60, stale-while-revalidate=300");
    res.setHeader("X-Research-Snapshot", row.snapshot_id);
    res.setHeader("X-Content-Type-Options", "nosniff");
    return res.status(200).json({
      snapshot_id: row.snapshot_id,
      release: row.release,
      generated_at: row.generated_at,
      payload_sha256: row.payload_sha256,
      payload: row.payload_gzip_base64
    });
  } catch (error) {
    console.error("research_snapshot_query_failed", error?.message || "unknown error");
    return res.status(503).json({ error: "Research data temporarily unavailable" });
  }
}
