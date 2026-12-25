import { createHash } from "node:crypto";
import { canonicalPolicyReviewDate } from "./policy-date.js";

export const MAX_RETENTION_DAYS = 30;
export const TERMS = Object.freeze({
  mastodon_trends: "https://docs.joinmastodon.org/methods/trends/",
  bluesky_search: "https://support.bsky.social/about/support/tos",
  youtube_search: "https://developers.google.com/youtube/terms/api-services-terms-of-service",
});
const SOURCES = Object.freeze({
  mastodon_trends: { platform: "Mastodon", host: "mastodon.social" },
  bluesky_search: { platform: "Bluesky", host: "public.api.bsky.app" },
  youtube_search: { platform: "YouTube", host: "youtube.googleapis.com" },
});
const MAX_RESPONSE_BYTES = 8_000_000;
const MAX_PAGES_PER_RUN = 5;

export class FeedError extends Error {
  constructor(code, message) { super(message); this.name = "FeedError"; this.code = code; }
}

export function hashKey(value) {
  return createHash("sha256").update(String(value).trim().toLowerCase()).digest("hex").slice(0, 24);
}

function safeInt(value) {
  const n = Number(value);
  return Number.isSafeInteger(n) && n >= 0 ? n : null;
}

function dayFromEpoch(value) {
  const n = safeInt(value);
  if (n === null) return null;
  const date = new Date(n * 1000);
  return Number.isNaN(date.getTime()) ? null : date.toISOString().slice(0, 10);
}

export function validateSourcePolicy(source) {
  const rule = SOURCES[source?.connector];
  if (!rule || source.platform !== rule.platform) {
    throw new FeedError("unsupported_connector", "Unsupported hosted feed connector.");
  }

  if (source.policy_status !== "reviewed_public_api_aggregate_only") {
    throw new FeedError("policy_hold", "The source must be marked as reviewed for aggregate public API access.");
  }

  const reviewedOn = canonicalPolicyReviewDate(source.policy_reviewed_on);
  if (source.policy_acknowledged !== true || !reviewedOn) {
    throw new FeedError(
      "policy_hold",
      "A recorded operator acknowledgement and valid policy-review date are required."
    );
  }

  const review = source.config_json?.policy_review;
  if (!review || typeof review !== "object" || Array.isArray(review)) {
    throw new FeedError("policy_review_missing", "The source policy review record is missing.");
  }

  const nestedReviewedOn = canonicalPolicyReviewDate(review.reviewed_on);
  if (nestedReviewedOn !== reviewedOn) {
    throw new FeedError("policy_review_date_mismatch", "The source policy review date does not match the acknowledged review date.");
  }

  if (typeof review.scope !== "string" || !review.scope.trim()) {
    throw new FeedError("policy_review_scope_missing", "The reviewed source scope must be recorded.");
  }

  if (source.terms_url !== TERMS[source.connector] || review.terms_url !== source.terms_url) {
    throw new FeedError("terms_url_mismatch", "Terms URL must match the connector's reviewed documentation in both policy records.");
  }

  return { reviewedOn, scope: review.scope.trim() };
}

export function validateSourceTarget(source) {
  const rule = SOURCES[source?.connector];
  if (!rule || source.platform !== rule.platform) {
    throw new FeedError("unsupported_connector", "Unsupported hosted feed connector.");
  }
  validateSourcePolicy(source);

  let base;
  try { base = new URL(source.base_url); } catch { throw new FeedError("invalid_source_url", "Source URL is invalid."); }
  if (base.protocol !== "https:" || base.hostname.toLowerCase() !== rule.host || (base.port && base.port !== "443") ||
      base.username || base.password || (base.pathname !== "/" && base.pathname !== "") || base.search || base.hash) {
    throw new FeedError("source_host_not_allowlisted", "Source host failed the fixed HTTPS allowlist.");
  }
  if (!Number.isInteger(source.retention_days) || source.retention_days < 1 || source.retention_days > MAX_RETENTION_DAYS) {
    throw new FeedError("invalid_retention", "Retention must be between 1 and 30 days.");
  }
  return { baseUrl: `https://${rule.host}` };
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function getJson(url, options = {}) {
  const parsed = new URL(url);
  if (parsed.protocol !== "https:" || !Object.values(SOURCES).some((s) => s.host === parsed.hostname)) {
    throw new FeedError("unsafe_request_target", "Request target failed the HTTPS host allowlist.");
  }
  const attempts = Math.max(1, Math.min(Number(options.retryAttempts) || 2, 2));
  for (let attempt = 0; attempt < attempts; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), Math.min(8_000, Math.max(1_000, options.timeoutMs || 8_000)));
    try {
      const response = await (options.fetchImpl || fetch)(url, {
        method: "GET", redirect: "error", signal: controller.signal,
        headers: {
          Accept: "application/json",
          "User-Agent": options.userAgent || "SocialIntelligenceLab/2.3 (aggregate research client)",
          ...(options.headers || {}),
        },
      });
      if ((response.status === 429 || response.status >= 500) && attempt + 1 < attempts) {
        const retry = Math.min(2_000, Math.max(250, Number(response.headers.get("retry-after")) * 1000 || 750));
        await (options.sleep || sleep)(retry);
        continue;
      }
      if (!response.ok) throw new FeedError(`http_${response.status}`, `Source API returned HTTP ${response.status}.`);
      const bytes = await response.arrayBuffer();
      if (bytes.byteLength > MAX_RESPONSE_BYTES) throw new FeedError("response_too_large", "Source response exceeded 8 MB.");
      try { return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)); }
      catch { throw new FeedError("invalid_json", "Source API returned invalid JSON."); }
    } catch (error) {
      if (error instanceof FeedError) throw error;
      if (attempt + 1 >= attempts) throw new FeedError(error?.name === "AbortError" ? "request_timeout" : "network_error", "Source API request failed after bounded retries.");
      await (options.sleep || sleep)(350 * (attempt + 1));
    } finally { clearTimeout(timer); }
  }
  throw new FeedError("external_api_error", "Source API request failed.");
}

export async function collectMastodon(source, options = {}) {
  const { baseUrl } = validateSourceTarget(source);
  const limit = Math.max(1, Math.min(Number(source.config_json?.limit) || 20, 20));
  const endpoint = `${baseUrl}/api/v1/trends/tags?limit=${limit}`;
  const data = await getJson(endpoint, options);
  if (!Array.isArray(data)) throw new FeedError("unexpected_response_shape", "Mastodon response was not an array.");
  const observedAt = (options.now || new Date()).toISOString();
  const observations = [];
  const seen = new Set();
  for (const tagItem of data.slice(0, limit)) {
    if (typeof tagItem?.name !== "string" || !tagItem.name.trim() || tagItem.name.length > 100) continue;
    const tag = tagItem.name.trim().replace(/^#+/, "");
    const segmentKey = `tag:${hashKey(tag)}`;
    for (const point of (Array.isArray(tagItem.history) ? tagItem.history.slice(0, 14) : [])) {
      const day = dayFromEpoch(point?.day);
      if (!day) continue;
      const accounts = safeInt(point.accounts);
      for (const [metricKey, value, unit] of [["mastodon_tag_uses", safeInt(point.uses), "uses"], ["mastodon_tag_accounts", accounts, "accounts"]]) {
        const key = `${segmentKey}|${metricKey}|${day}`;
        if (value === null || seen.has(key)) continue;
        seen.add(key);
        observations.push({ segment_key: segmentKey, segment_label: `#${tag}`, metric_key: metricKey, metric_value: value, unit,
          period_start: day, period_end: day, observed_at: observedAt, sample_size: accounts,
          data_scope: "single_instance_trending_tag_history",
          quality_flags: { instance_algorithm_selected_trends: true, history_is_instance_reported: true }, source_endpoint: endpoint });
      }
    }
  }
  return { request_count: 1, records_scanned: data.length, observations };
}

function utcDay(now) {
  const d = new Date(now); d.setUTCHours(0, 0, 0, 0); d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
}

export async function collectBluesky(source, options = {}) {
  const { baseUrl } = validateSourceTarget(source);
  const queries = Array.isArray(source.config_json?.queries) ? source.config_json.queries.filter((q) => q?.enabled === true) : [];
  if (!queries.length) return { request_count: 0, records_scanned: 0, observations: [], noEnabledQueries: true };
  if (queries.length > 10 || queries.some((q) => typeof q.q !== "string" || !q.q.trim() || q.q.length > 256 || typeof q.label !== "string" || !q.label.trim() || q.label.length > 120)) {
    throw new FeedError("invalid_query_config", "Enabled Bluesky queries are invalid or exceed the 10-query limit.");
  }
  const now = options.now || new Date();
  const day = utcDay(now);
  const until = new Date(`${day}T00:00:00.000Z`); until.setUTCDate(until.getUTCDate() + 1);
  const endpoint = `${baseUrl}/xrpc/app.bsky.feed.searchPosts`;
  const observations = [];
  let requests = 0;
  let scanned = 0;
  let pageBudget = MAX_PAGES_PER_RUN;
  for (let i = 0; i < queries.length && pageBudget > 0; i++) {
    const query = queries[i];
    const pageLimit = Math.min(pageBudget, Math.max(1, Math.ceil(pageBudget / (queries.length - i))));
    const uris = new Set();
    const authorIds = new Set(); // in-memory only; never persisted or logged
    let cursor = null;
    let pages = 0;
    do {
      if (requests > 0) await (options.sleep || sleep)(1_000);
      const url = new URL(endpoint);
      url.searchParams.set("q", query.q);
      url.searchParams.set("since", day);
      url.searchParams.set("until", until.toISOString().slice(0, 10));
      url.searchParams.set("sort", "latest");
      url.searchParams.set("limit", "100");
      if (cursor) url.searchParams.set("cursor", cursor);
      const payload = await getJson(url.toString(), options);
      requests++; pages++;
      if (!Array.isArray(payload?.posts)) throw new FeedError("unexpected_response_shape", "Bluesky response did not include posts.");
      for (const post of payload.posts) {
        if (typeof post?.uri !== "string" || uris.has(post.uri)) continue;
        uris.add(post.uri);
        if (typeof post.author?.did === "string") authorIds.add(post.author.did);
      }
      cursor = typeof payload.cursor === "string" && payload.cursor ? payload.cursor : null;
    } while (cursor && pages < pageLimit);
    pageBudget -= pages;
    scanned += uris.size;
    const segmentKey = `query:${hashKey(query.q)}`;
    const common = { truncated_at_page_cap: Boolean(cursor), pages_read: pages, indexed_time_window_is_one_utc_day: true, post_created_at_used_as_period: false };
    observations.push(
      { segment_key: segmentKey, segment_label: query.label.trim(), metric_key: "bluesky_search_indexed_hit_sample_count", metric_value: uris.size, unit: "search hits",
        period_start: day, period_end: day, observed_at: now.toISOString(), sample_size: uris.size, data_scope: "public_search_index_time_window_sample_not_platform_total",
        quality_flags: { ...common, post_text_persisted: false, account_identifiers_persisted: false }, source_endpoint: endpoint },
      { segment_key: segmentKey, segment_label: query.label.trim(), metric_key: "bluesky_search_unique_author_sample_count", metric_value: authorIds.size, unit: "accounts",
        period_start: day, period_end: day, observed_at: now.toISOString(), sample_size: uris.size, data_scope: "distinct_authors_in_public_search_index_time_window_sample_not_platform_total",
        quality_flags: { ...common, author_ids_counted_in_memory_only: true }, source_endpoint: endpoint },
    );
  }
  return { request_count: requests, records_scanned: scanned, observations };
}

export async function collectYouTube(source, options = {}) {
  const { baseUrl } = validateSourceTarget(source);
  const env = options.env || process.env;
  const apiKey = env.YOUTUBE_API_KEY;
  if (typeof apiKey !== "string" || !apiKey.trim()) {
    throw new FeedError("credential_missing", "YouTube public API key is not configured.");
  }

  const queries = Array.isArray(source.config_json?.queries)
    ? source.config_json.queries.filter((query) => query?.enabled === true)
    : [];
  if (!queries.length) {
    return { request_count: 0, records_scanned: 0, observations: [], noEnabledQueries: true };
  }
  if (queries.length > 5 || queries.some((query) =>
    typeof query.q !== "string" || !query.q.trim() || query.q.length > 200 ||
    typeof query.label !== "string" || !query.label.trim() || query.label.length > 120
  )) {
    throw new FeedError("invalid_query_config", "Enabled YouTube queries are invalid or exceed the five-query limit.");
  }

  const now = options.now || new Date();
  const windowEnd = new Date(now);
  windowEnd.setUTCHours(0, 0, 0, 0);
  const windowStart = new Date(windowEnd);
  windowStart.setUTCDate(windowStart.getUTCDate() - 1);
  const observations = [];
  let requests = 0;
  let scanned = 0;
  const headers = { "X-Goog-Api-Key": apiKey.trim() };
  const searchEndpoint = "https://youtube.googleapis.com/youtube/v3/search";
  const videosEndpoint = "https://youtube.googleapis.com/youtube/v3/videos";

  for (let index = 0; index < queries.length; index++) {
    const query = queries[index];
    if (index > 0) await (options.sleep || sleep)(250);

    const searchUrl = new URL(searchEndpoint);
    searchUrl.searchParams.set("part", "snippet");
    searchUrl.searchParams.set("type", "video");
    searchUrl.searchParams.set("order", "date");
    searchUrl.searchParams.set("maxResults", "50");
    searchUrl.searchParams.set("q", query.q.trim());
    searchUrl.searchParams.set("publishedAfter", windowStart.toISOString());
    searchUrl.searchParams.set("publishedBefore", windowEnd.toISOString());

    const search = await getJson(searchUrl.toString(), { ...options, headers });
    requests++;
    if (!Array.isArray(search?.items)) {
      throw new FeedError("unexpected_response_shape", "YouTube search response did not include an items array.");
    }

    const videoIds = [...new Set(search.items
      .map((item) => item?.id?.videoId)
      .filter((id) => typeof id === "string" && /^[A-Za-z0-9_-]{6,20}$/.test(id)))].slice(0, 50);
    scanned += search.items.length;

    let statistics = [];
    if (videoIds.length) {
      const videosUrl = new URL(videosEndpoint);
      videosUrl.searchParams.set("part", "statistics");
      videosUrl.searchParams.set("id", videoIds.join(","));
      const videoPayload = await getJson(videosUrl.toString(), { ...options, headers });
      requests++;
      if (!Array.isArray(videoPayload?.items)) {
        throw new FeedError("unexpected_response_shape", "YouTube videos response did not include an items array.");
      }
      statistics = videoPayload.items.map((item) => item?.statistics || {});
    }

    const totals = statistics.reduce((sum, item) => ({
      views: sum.views + (safeInt(item.viewCount) || 0),
      likes: sum.likes + (safeInt(item.likeCount) || 0),
      comments: sum.comments + (safeInt(item.commentCount) || 0),
    }), { views: 0, likes: 0, comments: 0 });
    const day = windowStart.toISOString().slice(0, 10);
    const segmentKey = `query:${hashKey(query.q)}`;
    const commonFlags = {
      search_page_truncated: Boolean(search.nextPageToken),
      search_pages_read: 1,
      video_ids_persisted: false,
      video_metadata_persisted: false,
      text_or_transcripts_persisted: false,
      statistics_returned_for: statistics.length,
      statistics_missing_for: Math.max(0, videoIds.length - statistics.length),
      api_key_in_url: false,
    };
    const scope = "public_youtube_search_result_sample_not_platform_total";
    const observedAt = now.toISOString();
    const sampleSize = videoIds.length;
    const metrics = [
      ["youtube_search_video_sample_count", sampleSize, "videos"],
      ["youtube_search_sample_views_sum", totals.views, "views"],
      ["youtube_search_sample_likes_sum", totals.likes, "likes"],
      ["youtube_search_sample_comments_sum", totals.comments, "comments"],
    ];
    for (const [metricKey, metricValue, unit] of metrics) {
      observations.push({
        segment_key: segmentKey,
        segment_label: query.label.trim(),
        metric_key: metricKey,
        metric_value: metricValue,
        unit,
        period_start: day,
        period_end: day,
        observed_at: observedAt,
        sample_size: sampleSize,
        data_scope: scope,
        quality_flags: commonFlags,
        source_endpoint: metricKey === "youtube_search_video_sample_count" ? searchEndpoint : videosEndpoint,
      });
    }
  }

  return { request_count: requests, records_scanned: scanned, observations };
}

export async function collectSource(source, options = {}) {
  if (source.connector === "mastodon_trends") return collectMastodon(source, options);
  if (source.connector === "bluesky_search") return collectBluesky(source, options);
  if (source.connector === "youtube_search") return collectYouTube(source, options);
  throw new FeedError("unsupported_connector", "Connector is not implemented.");
}
