/**
 * og:image lane for the Publisher run (runHarness, step 4.5).
 *
 * For entries without a usable thumbnail this lane, in order:
 *   1. drops known placeholder images (web/src/lib/image-quality.ts) so the
 *      stored corpus converges on what the web loaders already render;
 *   2. derives YouTube thumbnails from the video id (no fetch);
 *   3. resolves GitHub Releases entries to the repository's own og:image
 *      (social card) instead of the release author's avatar, one fetch per
 *      repository shared by every release of it;
 *   4. fetches the share image the page declares in its <head>
 *      (SHARE_IMAGE_META_KEYS: og:image first, twitter:image fallback) for the
 *      rest, bounded per run and per host, and records typed failures in the
 *      KV `og.v1` blob with a retry time instead of never retrying.
 *
 * The fetch identifies itself honestly (no browser UA spoofing) and treats
 * 401/403/429/451 as "blocked" with a long back-off instead of working
 * around it.
 */
import type { ImageRef, NormalizedEntry } from "../../harness/types.ts";
import { normalizeMediaUrl } from "../../harness/pipeline/url.ts";
import { isLowQualityImageSrc } from "../../web/src/lib/image-quality.ts";

export const OG_CACHE_KEY = "og.v1";

/**
 * Default per-run fetch budget. The Publisher runs hourly (24 runs/day) on
 * GitHub Actions, so 24 fetches/run is ~576/day: enough to clear the measured
 * backlog (~510 imageless entries, 2026-12-10) in about a day, while the worst
 * case (every fetch hits the timeout) stays at 24 / OG_FETCH_CONCURRENCY *
 * OG_FETCH_TIMEOUT_MS = 30s per run. The KV write count is unchanged: the
 * whole blob is still written at most once per run.
 */
export const DEFAULT_OG_BUDGET_PER_RUN = 24;
export const OG_FETCH_CONCURRENCY = 4;
export const OG_FETCH_TIMEOUT_MS = 5000;
/** Politeness cap so one site never takes a whole run's budget. */
export const OG_MAX_FETCHES_PER_HOST = 4;
const OG_READ_LIMIT_BYTES = 65536;
const OG_USER_AGENT = "Mozilla/5.0 (compatible; tech-dashboard-bot/0.1)";

export type OgFailureKind =
  | "blocked" // 401/403/429/451: the site refuses automated access
  | "timeout" // no complete response within OG_FETCH_TIMEOUT_MS
  | "no-image" // page fetched, but no og:image / twitter:image (or not HTML)
  | "low-quality" // og:image is a known placeholder (logo, avatar, banner)
  | "http-error" // any other non-2xx status
  | "network"; // DNS/TLS/connection failure

export interface OgCacheRecord {
  /** Resolved image URL, or null when the last attempt failed. */
  src: string | null;
  checkedAt: string;
  /** Absent on successes and on records written before failure kinds existed. */
  failure?: OgFailureKind;
  /** Consecutive failed attempts; drives the retry back-off. */
  attempts?: number;
  /** HTTP status of the failed response, when there was one. */
  status?: number;
}

export type OgCacheBlob = Record<string, OgCacheRecord>;

export type OgFetchResult =
  | { ok: true; src: string }
  | { ok: false; failure: OgFailureKind; status?: number };

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

/** First retry delay per failure kind; doubles per consecutive failure. */
export const OG_RETRY_BASE_MS: Readonly<Record<OgFailureKind | "legacy", number>> = {
  timeout: 6 * HOUR_MS,
  network: 12 * HOUR_MS,
  "http-error": DAY_MS,
  // Pre-kind records (`{ src: null }` only) were never retried; make them due.
  legacy: DAY_MS,
  blocked: 7 * DAY_MS,
  "no-image": 7 * DAY_MS,
  "low-quality": 30 * DAY_MS,
};
export const OG_RETRY_MAX_MS = 30 * DAY_MS;

const BLOCKED_STATUSES = new Set([401, 403, 429, 451]);

// ---------- URL helpers -------------------------------------------------------

const YOUTUBE_ID_RE = /^[A-Za-z0-9_-]{11}$/;

/** Video id from youtube.com watch/shorts/embed/live URLs and youtu.be links. */
export function youtubeVideoId(url: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  const host = parsed.hostname.toLowerCase().replace(/^(?:www\.|m\.)/, "");
  let candidate: string | null = null;
  if (host === "youtu.be") {
    candidate = parsed.pathname.split("/")[1] ?? null;
  } else if (host === "youtube.com" || host === "youtube-nocookie.com") {
    if (parsed.pathname === "/watch") {
      candidate = parsed.searchParams.get("v");
    } else {
      const m = parsed.pathname.match(/^\/(?:shorts|embed|live|v)\/([^/]+)/);
      candidate = m?.[1] ?? null;
    }
  }
  return candidate && YOUTUBE_ID_RE.test(candidate) ? candidate : null;
}

/** hqdefault exists for every video (480x360); maxresdefault does not. */
export function youtubeThumbnailUrl(videoId: string): string {
  return `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`;
}

const GITHUB_RELEASE_RE = /^https?:\/\/(?:www\.)?github\.com\/([A-Za-z0-9-]+)\/([A-Za-z0-9_.-]+)\/releases(?:[/?#]|$)/i;

/** `https://github.com/{owner}/{repo}` for a GitHub Releases URL, else null. */
export function githubRepoUrlForRelease(url: string): string | null {
  const m = url.match(GITHUB_RELEASE_RE);
  if (!m) return null;
  return `https://github.com/${m[1]}/${m[2]}`;
}

/** Hosts whose article pages only ever expose the site logo as og:image. */
const LOGO_ONLY_HOST_RE = /^(?:[a-z0-9-]+\.)?arxiv\.org$/i;

/**
 * The page whose og:image represents this entry (also the og.v1 key), or
 * null when fetching is pointless. GitHub Releases use the repository page.
 */
export function ogLookupUrl(entryUrl: string): string | null {
  const repo = githubRepoUrlForRelease(entryUrl);
  if (repo) return repo;
  let parsed: URL;
  try {
    parsed = new URL(entryUrl);
  } catch {
    return null;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
  if (LOGO_ONLY_HOST_RE.test(parsed.hostname)) return null;
  return entryUrl;
}

// ---------- Retry schedule ----------------------------------------------------

/** Epoch ms when a failed record may be fetched again; null for successes. */
export function ogRetryAtMs(record: OgCacheRecord): number | null {
  if (record.src) return null;
  const checkedAt = Date.parse(record.checkedAt);
  // An unreadable timestamp must not pin the URL forever: retry now.
  if (!Number.isFinite(checkedAt)) return 0;
  const base = OG_RETRY_BASE_MS[record.failure ?? "legacy"];
  const attempts = Math.max(1, record.attempts ?? 1);
  const delay = Math.min(base * 2 ** (attempts - 1), OG_RETRY_MAX_MS);
  return checkedAt + delay;
}

export function isOgRetryDue(record: OgCacheRecord, nowMs: number): boolean {
  const at = ogRetryAtMs(record);
  return at !== null && at <= nowMs;
}

// ---------- Fetch ------------------------------------------------------------

const META_TAG_RE = /<meta\b[^>]*>/gi;
// name = "double" | 'single' | unquoted. A quoted value ends at ITS quote, so
// an apostrophe inside a double-quoted URL stays part of the URL.
const META_ATTR_RE = /([^\s"'<>/=]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/g;

function metaAttributes(tag: string): Map<string, string> {
  const attrs = new Map<string, string>();
  for (const m of tag.matchAll(META_ATTR_RE)) {
    const name = m[1]!.toLowerCase();
    // The first occurrence wins, as it does in an HTML parser.
    if (!attrs.has(name)) attrs.set(name, m[2] ?? m[3] ?? m[4] ?? "");
  }
  return attrs;
}

/**
 * `content` of the first <meta> whose `property` (preferred) or `name` is
 * `prop`, compared without case. Attribute values may be double-quoted,
 * single-quoted or unquoted, in either order. Null when there is none or its
 * content is empty.
 */
export function matchMetaContent(html: string, prop: string): string | null {
  const wanted = prop.toLowerCase();
  let byName: string | null = null;
  for (const m of html.matchAll(META_TAG_RE)) {
    const attrs = metaAttributes(m[0]);
    const content = attrs.get("content")?.trim();
    if (!content) continue;
    if (attrs.get("property")?.trim().toLowerCase() === wanted) return content;
    if (byName === null && attrs.get("name")?.trim().toLowerCase() === wanted) byName = content;
  }
  return byName;
}

/**
 * The share-image tags a publisher's <head> may declare, in the order they are
 * tried. All of them name the page's own social card: `og:image:secure_url`
 * and `og:image:url` are the structured spellings of `og:image`, and
 * `twitter:image:src` is the older spelling of `twitter:image`. Images inside
 * the article body are deliberately not read.
 */
export const SHARE_IMAGE_META_KEYS = [
  "og:image",
  "og:image:secure_url",
  "og:image:url",
  "twitter:image",
  "twitter:image:src",
] as const;

function absoluteHttpUrl(src: string, base: string): string | null {
  try {
    const url = new URL(normalizeMediaUrl(src), base);
    return url.protocol === "http:" || url.protocol === "https:" ? url.toString() : null;
  } catch {
    return null;
  }
}

async function readPrefix(body: ReadableStream<Uint8Array>, limit: number): Promise<string> {
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (total < limit) {
      const { value, done } = await reader.read();
      if (done) break;
      chunks.push(value);
      total += value.byteLength;
    }
  } finally {
    // Stop the download once the <head> prefix is read. A cancel failure on
    // an already-closed stream carries no information for the caller.
    await reader.cancel().catch(() => undefined);
  }
  const buf = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    buf.set(c, offset);
    offset += c.byteLength;
  }
  return new TextDecoder("utf-8", { fatal: false, ignoreBOM: false }).decode(buf);
}

/**
 * Fetch `url` (first 64 KB, OG_FETCH_TIMEOUT_MS covering headers and body)
 * and classify the outcome. Never throws.
 */
export async function fetchOgImage(
  url: string,
  fetchImpl: typeof fetch = fetch,
  timeoutMs: number = OG_FETCH_TIMEOUT_MS,
): Promise<OgFetchResult> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetchImpl(url, {
      headers: {
        "user-agent": OG_USER_AGENT,
        accept: "text/html,application/xhtml+xml",
      },
      redirect: "follow",
      signal: ctrl.signal,
    });
    if (BLOCKED_STATUSES.has(res.status)) {
      await res.body?.cancel().catch(() => undefined);
      return { ok: false, failure: "blocked", status: res.status };
    }
    if (!res.ok) {
      await res.body?.cancel().catch(() => undefined);
      return { ok: false, failure: "http-error", status: res.status };
    }
    const contentType = res.headers.get("content-type");
    if (!res.body || (contentType !== null && !/html/i.test(contentType))) {
      await res.body?.cancel().catch(() => undefined);
      return { ok: false, failure: "no-image" };
    }
    const html = await readPrefix(res.body, OG_READ_LIMIT_BYTES);
    // The first declared share image that is a real http(s) URL and not a
    // known placeholder. A page whose only declared images are placeholders
    // stays "low-quality" (30-day back-off) rather than "no-image".
    let sawPlaceholder = false;
    for (const key of SHARE_IMAGE_META_KEYS) {
      const declared = matchMetaContent(html, key);
      const src = declared ? absoluteHttpUrl(declared, res.url || url) : null;
      if (!src) continue;
      if (isLowQualityImageSrc(src)) {
        sawPlaceholder = true;
        continue;
      }
      return { ok: true, src };
    }
    return { ok: false, failure: sawPlaceholder ? "low-quality" : "no-image" };
  } catch {
    // fetch rejects for aborts, DNS/TLS/connection errors and stream errors;
    // our own abort signal is the only timeout source.
    return { ok: false, failure: ctrl.signal.aborted ? "timeout" : "network" };
  } finally {
    clearTimeout(timer);
  }
}

// ---------- Lane -------------------------------------------------------------

export interface OgEnrichmentOptions {
  budget: number;
  now: Date;
  fetchImpl?: typeof fetch;
  concurrency?: number;
  perHostCap?: number;
  timeoutMs?: number;
}

export interface OgEnrichmentStats {
  /** Placeholder images removed from stored entries this run. */
  stripped: number;
  /** YouTube thumbnails derived from the video id. */
  youtube: number;
  /** Entries filled from an og.v1 hit recorded on an earlier run. */
  cacheApplied: number;
  /** Lookup pages fetched this run. */
  fetched: number;
  /** Fetches this run that produced a usable image. */
  newHits: number;
  /** Fetches this run that failed, by kind. */
  failures: Partial<Record<OgFailureKind, number>>;
  /** Imageless lookups still waiting (not yet due, or over budget/host cap). */
  deferred: number;
}

export interface OgEnrichmentResult {
  entries: NormalizedEntry[];
  /** True when `blob` was modified and should be written back. */
  blobChanged: boolean;
  stats: OgEnrichmentStats;
}

function ogImage(src: string, alt: string, source: ImageRef["source"]): ImageRef {
  return { src, alt, width: 0, height: 0, source };
}

async function runBounded<T>(items: readonly T[], fn: (item: T) => Promise<void>, concurrency: number): Promise<void> {
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const item = items[next++]!;
      await fn(item);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(concurrency, items.length)) }, worker));
}

/**
 * Apply the og:image lane to `entries`. Mutates `blob` in place (the caller
 * persists it when `blobChanged`); never mutates the entry objects.
 */
export async function enrichOgImages(
  entries: readonly NormalizedEntry[],
  blob: OgCacheBlob,
  options: OgEnrichmentOptions,
): Promise<OgEnrichmentResult> {
  const nowMs = options.now.getTime();
  const stats: OgEnrichmentStats = {
    stripped: 0,
    youtube: 0,
    cacheApplied: 0,
    fetched: 0,
    newHits: 0,
    failures: {},
    deferred: 0,
  };
  let blobChanged = false;

  // 1-3) Strip placeholders, derive YouTube thumbnails, apply cached hits.
  const out: NormalizedEntry[] = entries.map((entry) => {
    let e = entry;
    if (e.image && isLowQualityImageSrc(e.image.src)) {
      const { image: _placeholder, ...rest } = e;
      e = rest;
      stats.stripped++;
    }
    if (e.image) return e;
    const videoId = youtubeVideoId(e.url);
    if (videoId) {
      stats.youtube++;
      return { ...e, image: ogImage(youtubeThumbnailUrl(videoId), e.title, "media") };
    }
    const key = ogLookupUrl(e.url);
    const cached = key ? blob[key] : undefined;
    if (key && cached?.src) {
      const src = normalizeMediaUrl(cached.src);
      if (isLowQualityImageSrc(src)) {
        // Hit recorded before the placeholder rules existed: keep it out and
        // schedule it like a low-quality result found now (no refetch today).
        blob[key] = { src: null, checkedAt: options.now.toISOString(), failure: "low-quality", attempts: 1 };
        blobChanged = true;
        return e;
      }
      if (src !== cached.src) {
        blob[key] = { ...cached, src };
        blobChanged = true;
      }
      stats.cacheApplied++;
      return { ...e, image: ogImage(src, e.title, "og") };
    }
    return e;
  });

  // 4) Pick due lookups: never-checked first (entry order), then due retries
  //    oldest first; bounded by the run budget and a per-host cap.
  const fresh: string[] = [];
  const retries: Array<{ key: string; at: number }> = [];
  const seen = new Set<string>();
  for (const e of out) {
    if (e.image) continue;
    const key = ogLookupUrl(e.url);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    const record = blob[key];
    if (!record) {
      fresh.push(key);
      continue;
    }
    const at = ogRetryAtMs(record);
    if (at !== null && at <= nowMs) retries.push({ key, at });
    else stats.deferred++;
  }
  retries.sort((a, b) => a.at - b.at);
  const ordered = [...fresh, ...retries.map((r) => r.key)];
  const budget = Math.max(0, Math.floor(options.budget));
  const perHostCap = options.perHostCap ?? OG_MAX_FETCHES_PER_HOST;
  const perHost = new Map<string, number>();
  const targets: string[] = [];
  for (const key of ordered) {
    const host = new URL(key).hostname.toLowerCase();
    const used = perHost.get(host) ?? 0;
    if (targets.length >= budget || used >= perHostCap) {
      stats.deferred++;
      continue;
    }
    perHost.set(host, used + 1);
    targets.push(key);
  }

  // 5) Fetch and record typed outcomes.
  const hits = new Map<string, string>();
  if (targets.length > 0) {
    blobChanged = true;
    await runBounded(
      targets,
      async (key) => {
        const result = await fetchOgImage(key, options.fetchImpl ?? fetch, options.timeoutMs ?? OG_FETCH_TIMEOUT_MS);
        const checkedAt = options.now.toISOString();
        stats.fetched++;
        if (result.ok) {
          blob[key] = { src: result.src, checkedAt };
          hits.set(key, result.src);
          stats.newHits++;
          return;
        }
        const previous = blob[key];
        const attempts = previous && !previous.src ? Math.max(1, previous.attempts ?? 1) + 1 : 1;
        blob[key] = {
          src: null,
          checkedAt,
          failure: result.failure,
          attempts,
          ...(result.status !== undefined ? { status: result.status } : {}),
        };
        stats.failures[result.failure] = (stats.failures[result.failure] ?? 0) + 1;
      },
      options.concurrency ?? OG_FETCH_CONCURRENCY,
    );
  }

  // 6) Apply this run's hits to every entry sharing the lookup page.
  const final = hits.size === 0
    ? out
    : out.map((e) => {
      if (e.image) return e;
      const key = ogLookupUrl(e.url);
      const src = key ? hits.get(key) : undefined;
      return src ? { ...e, image: ogImage(src, e.title, "og") } : e;
    });

  return { entries: final, blobChanged, stats };
}
