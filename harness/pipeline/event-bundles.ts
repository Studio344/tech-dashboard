/**
 * Event bundles: articles that report the same thing (stage 3 of
 * docs/09-editorial-quality-plan.md, section 5).
 *
 * This is the one shared detector the plan asks for. It decides nothing about
 * what a reader sees: the Publisher reports its result in `health.eventBundles`
 * (the shadow period of section 5.3) and every entry stays in the index. It
 * writes no text and calls no model.
 *
 * Two kinds of pair, both limited to articles published within 72 hours of
 * each other:
 *   - "duplicate": title similarity >= 0.7 (the same article posted twice,
 *     section 5.2 step 1).
 *   - "sameEvent": title similarity >= 0.5 and at least two shared names or
 *     numbers (section 5.3; with the time window that is all three signals).
 * Section 5.3 allows any two of its three signals. "Within 72 hours" plus
 * "two shared names" alone is not used: nearly every pair of articles of one
 * product category shares the product's name words, so that pair of signals
 * bundles unrelated articles.
 *
 * A "duplicate" means the same article. A source that writes about other
 * publishers' articles (press, a link blog, an aggregator) can carry the
 * original's title on a post of its own, so the same title on such a source and
 * on a different source is a "sameEvent" pair, never a "duplicate" (measured
 * 2026-12-30: 1 of 17 duplicate bundles in the index was a link-blog post
 * about the original).
 *
 * Pure: no data artifact and no Node or Worker API.
 */

export const EVENT_BUNDLE_RULES = {
  duplicateTitleSimilarity: 0.7,
  sameEventTitleSimilarity: 0.5,
  sameEventSharedTerms: 2,
  windowHours: 72,
  maxBundleSize: 5,
  /** Only articles published this recently are compared. */
  lookbackDays: 7,
  /** Bundles listed in the report; the counts cover all of them. */
  maxListed: 20,
} as const;

export interface EventBundleEntry {
  id: string;
  url: string;
  title: string;
  source: string;
  sourceType: string;
  /** An entry without a readable date is never compared. */
  publishedAt: string | null;
}

export type EventBundleKind = "duplicate" | "sameEvent";

export interface EventBundle {
  kind: EventBundleKind;
  /** Lowest title similarity among the pairs that formed the bundle. */
  minSimilarity: number;
  /** Members, earliest first. */
  entries: Array<{ id: string; source: string; title: string; publishedAt: string }>;
}

export interface EventBundleReport {
  /** Fixed while the detector only reports. */
  stage: "shadow";
  rules: typeof EVENT_BUNDLE_RULES;
  /** Articles compared (inside the lookback window, releases excluded). */
  compared: number;
  bundles: number;
  duplicateBundles: number;
  sameEventBundles: number;
  /** Articles that are a member of a bundle. */
  bundledEntries: number;
  /** bundledEntries minus bundles: cards a reader would no longer see twice. */
  surplusEntries: number;
  /** Groups that grew past maxBundleSize and were therefore not bundled. */
  oversizeGroups: number;
  listed: EventBundle[];
}

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

/** Dotted version tokens, e.g. "v1.2.3", "5.6". */
const VERSION_TOKEN_RE = /\bv?\d+(?:\.\d+)+\b/gi;
/** Latin names of 3+ characters and numbers of 2+ digits (with decimals). */
const TERM_RE = /[a-z][a-z0-9+#-]{2,}|\d+(?:\.\d+)+|\d{2,}/g;
/** Words too common in this site's titles to identify an event. */
const COMMON_TERMS = new Set([
  "the", "and", "for", "with", "from", "how", "what", "why", "new", "now", "your", "you", "are", "can",
  "using", "use", "via", "into", "that", "this", "its", "not", "all", "more", "about",
  "claude", "code", "codex", "copilot", "github", "openai", "anthropic", "gemini", "google", "mcp",
  "llm", "agent", "agents", "model", "models", "api", "cli", "vscode",
]);

/**
 * Sources whose articles are about other publishers' articles: the press, a
 * link blog and an aggregator. Community platforms where authors cross-post
 * their own article (Zenn, Qiita) are not in it.
 */
const COVERAGE_SOURCES: ReadonlySet<string> = new Set([
  "ars-technica", "techcrunch", "the-verge", "simonw-blog", "hn-ai",
]);

/** True when one of two different sources reports on what others publish. */
function isCoveragePair(a: EventBundleEntry, b: EventBundleEntry): boolean {
  return a.source !== b.source && (COVERAGE_SOURCES.has(a.source) || COVERAGE_SOURCES.has(b.source));
}

function normalizeTitle(title: string): string {
  return title.normalize("NFKC").toLowerCase();
}

function bigrams(title: string): Set<string> {
  const compact = normalizeTitle(title).replace(/[\s\p{P}\p{S}]+/gu, "");
  const out = new Set<string>();
  for (let i = 0; i < compact.length - 1; i += 1) out.add(compact.slice(i, i + 2));
  return out;
}

function overlap(a: ReadonlySet<string>, b: ReadonlySet<string>): number {
  const [small, large] = a.size <= b.size ? [a, b] : [b, a];
  let shared = 0;
  for (const item of small) if (large.has(item)) shared += 1;
  return shared;
}

/** Jaccard coefficient of the titles' character bigrams, 0..1. */
export function titleSimilarity(a: string, b: string): number {
  const left = bigrams(a);
  const right = bigrams(b);
  if (left.size === 0 || right.size === 0) return 0;
  const shared = overlap(left, right);
  return shared / (left.size + right.size - shared);
}

function terms(title: string): Set<string> {
  const out = new Set<string>();
  for (const term of normalizeTitle(title).match(TERM_RE) ?? []) {
    if (!COMMON_TERMS.has(term)) out.add(term);
  }
  return out;
}

function versions(title: string): Set<string> {
  return new Set((normalizeTitle(title).match(VERSION_TOKEN_RE) ?? []).map((token) => token.replace(/^v/, "")));
}

function isReleaseFeedEntry(entry: EventBundleEntry): boolean {
  return entry.sourceType === "release" || entry.sourceType === "changelog";
}

interface Prepared {
  entry: EventBundleEntry;
  publishedMs: number;
  bigrams: Set<string>;
  terms: Set<string>;
  versions: Set<string>;
}

/** The kind of pair two articles form, or null. Exported for tests. */
export function eventPairKind(
  a: EventBundleEntry,
  b: EventBundleEntry,
): { kind: EventBundleKind; similarity: number } | null {
  const pa = prepare(a);
  const pb = prepare(b);
  return pa && pb ? pairKind(pa, pb) : null;
}

function prepare(entry: EventBundleEntry): Prepared | null {
  const publishedMs = entry.publishedAt ? Date.parse(entry.publishedAt) : Number.NaN;
  if (!Number.isFinite(publishedMs) || isReleaseFeedEntry(entry)) return null;
  // Titles are prepared only for the dated, non-release articles; the caller
  // drops the ones outside its window before comparing.
  return {
    entry,
    publishedMs,
    bigrams: bigrams(entry.title),
    terms: terms(entry.title),
    versions: versions(entry.title),
  };
}

function pairKind(a: Prepared, b: Prepared): { kind: EventBundleKind; similarity: number } | null {
  if (a.entry.id === b.entry.id || a.entry.url === b.entry.url) return null;
  if (Math.abs(a.publishedMs - b.publishedMs) > EVENT_BUNDLE_RULES.windowHours * HOUR_MS) return null;
  if (a.bigrams.size === 0 || b.bigrams.size === 0) return null;
  // Titles that name different versions are different events however alike
  // they read ("X 1.2 released" / "X 1.3 released").
  if (a.versions.size > 0 && b.versions.size > 0 && overlap(a.versions, b.versions) === 0) return null;
  const shared = overlap(a.bigrams, b.bigrams);
  const similarity = shared / (a.bigrams.size + b.bigrams.size - shared);
  if (similarity >= EVENT_BUNDLE_RULES.duplicateTitleSimilarity) {
    // The original's title on a post about it is a second report, not a copy.
    return { kind: isCoveragePair(a.entry, b.entry) ? "sameEvent" : "duplicate", similarity };
  }
  if (
    similarity >= EVENT_BUNDLE_RULES.sameEventTitleSimilarity
    && overlap(a.terms, b.terms) >= EVENT_BUNDLE_RULES.sameEventSharedTerms
  ) {
    return { kind: "sameEvent", similarity };
  }
  return null;
}

/**
 * Bundles among the articles published in the lookback window before `nowMs`.
 * A group that would exceed maxBundleSize is counted in `oversizeGroups` and
 * not bundled (section 5.3).
 */
export function detectEventBundles(entries: readonly EventBundleEntry[], nowMs: number): EventBundleReport {
  const since = nowMs - EVENT_BUNDLE_RULES.lookbackDays * DAY_MS;
  const prepared = entries
    .map(prepare)
    .filter((item): item is Prepared => item !== null && item.publishedMs >= since)
    .sort((a, b) => a.publishedMs - b.publishedMs || a.entry.id.localeCompare(b.entry.id));

  // Every pair joins the two articles' groups; a group remembers its weakest link.
  interface Group { members: Prepared[]; minSimilarity: number; allDuplicate: boolean }
  const groupOf = new Map<Prepared, Group>();
  const windowMs = EVENT_BUNDLE_RULES.windowHours * HOUR_MS;
  prepared.forEach((earlier, position) => {
    for (const later of prepared.slice(position + 1)) {
      if (later.publishedMs - earlier.publishedMs > windowMs) break;
      const pair = pairKind(earlier, later);
      if (!pair) continue;
      const group = groupOf.get(earlier) ?? { members: [earlier], minSimilarity: 1, allDuplicate: true };
      const other = groupOf.get(later) ?? { members: [later], minSimilarity: 1, allDuplicate: true };
      if (other !== group) group.members.push(...other.members);
      group.minSimilarity = Math.min(group.minSimilarity, other.minSimilarity, pair.similarity);
      group.allDuplicate = group.allDuplicate && other.allDuplicate && pair.kind === "duplicate";
      for (const member of group.members) groupOf.set(member, group);
    }
  });

  const bundles: Array<EventBundle & { newestMs: number }> = [];
  let oversizeGroups = 0;
  for (const group of new Set(groupOf.values())) {
    if (group.members.length > EVENT_BUNDLE_RULES.maxBundleSize) {
      oversizeGroups += 1;
      continue;
    }
    const members = [...group.members].sort((a, b) => a.publishedMs - b.publishedMs || a.entry.id.localeCompare(b.entry.id));
    bundles.push({
      kind: group.allDuplicate ? "duplicate" : "sameEvent",
      minSimilarity: Math.round(group.minSimilarity * 100) / 100,
      entries: members.map(({ entry, publishedMs }) => ({
        id: entry.id,
        source: entry.source,
        title: entry.title,
        publishedAt: new Date(publishedMs).toISOString(),
      })),
      newestMs: Math.max(...members.map((member) => member.publishedMs)),
    });
  }
  // Newest bundle first, so the listed ones are the ones a person can still check.
  bundles.sort((a, b) => b.newestMs - a.newestMs);

  const bundledEntries = bundles.reduce((sum, bundle) => sum + bundle.entries.length, 0);
  return {
    stage: "shadow",
    rules: EVENT_BUNDLE_RULES,
    compared: prepared.length,
    bundles: bundles.length,
    duplicateBundles: bundles.filter((bundle) => bundle.kind === "duplicate").length,
    sameEventBundles: bundles.filter((bundle) => bundle.kind === "sameEvent").length,
    bundledEntries,
    surplusEntries: bundledEntries - bundles.length,
    oversizeGroups,
    listed: bundles.slice(0, EVENT_BUNDLE_RULES.maxListed).map(({ newestMs: _newestMs, ...bundle }) => bundle),
  };
}
