/**
 * morning-digest.ts — picks what /digest/ shows: the major updates of the last
 * complete day in Japan time.
 *
 * The rules and the measurements behind them are in
 * docs/08-morning-digest-design.md. This module imports no data artifact: the
 * unit suite also runs inside the Publisher reconcile, so every rule has to be
 * testable without the data that run is about to publish.
 */
import { isDefaultMutedCategory } from "./category-visibility.ts";
import { canonicalArchiveSearchKey } from "./cold-archive-search-core.ts";
import { hasUsableDetailSummary } from "./detail-addressability.ts";
import type { NormalizedEntry } from "./entry-types.ts";
import { isOffTopicForHero } from "./hero-relevance.ts";
import type { MajorUpdateEvent } from "./major-update-ledger.ts";
import { decisionTopicKey } from "./ranking.ts";
import { classifyReleaseTitleSignal, effectiveImportance } from "./release-signal.ts";
import { timelinePagePath } from "./route-inventory.ts";
import { SOURCE_META, sourceAuthority, type SourceAuthorityKind } from "./source-meta.ts";

/** "Read first" slots. */
export const DIGEST_LEAD_LIMIT = 3;
/** "Also worth checking" rows. */
export const DIGEST_MORE_LIMIT = 7;
/** Rows one source may fill, so a 15-post changelog day stays one voice among others. */
export const DIGEST_MAX_PER_SOURCE = 2;
/** A late story older than this is an import of old news, not something that arrived late. */
export const DIGEST_LATE_MAX_AGE_DAYS = 7;
/** Whoever reads in the morning has seen what was on the site by this hour. */
export const DIGEST_EDITION_HOUR_JST = 6;
/** A day with fewer rows than this also lists the days before it. */
export const DIGEST_QUIET_DAY_ROWS = 5;
export const DIGEST_CATCH_UP_DAYS = 3;
export const DIGEST_CATCH_UP_LIMIT = 5;

export interface DigestItem {
  entry: NormalizedEntry;
  /** Publication day in Japan time, YYYY-MM-DD. */
  dayKey: string;
  /** Other articles about the same story, merged into this row. */
  related: NormalizedEntry[];
}

export interface MorningDigest {
  /** The day the page is about, YYYY-MM-DD in Japan time. */
  dayKey: string;
  /** Every article published that day, including those the digest leaves out. */
  publishedCount: number;
  /** How many of them cannot be judged yet, because their summary is not ready. */
  pendingCount: number;
  lead: DigestItem[];
  /** High stories from earlier days that missed the previous morning's page. */
  late: DigestItem[];
  more: DigestItem[];
  /** Dated rows from the days before, only when the day itself was quiet. */
  catchUp: DigestItem[];
}

/** The ledger fields the digest reads. `observedAt` = first seen on this site. */
export type DigestLedgerEvent = Pick<
  MajorUpdateEvent,
  "id" | "url" | "title" | "topicKey" | "observedAt"
>;

export interface MorningDigestInput {
  /** Timeline articles without the arXiv lane, in any order. */
  entries: readonly NormalizedEntry[];
  events: readonly DigestLedgerEvent[];
  /** Snapshot time of the data. The build clock is deliberately not used. */
  generatedAt: string;
  /** `isLowSignalRelease` from data.ts, passed in to keep this module data-free. */
  isLowSignalRelease: (entry: NormalizedEntry) => boolean;
}

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
const JST_OFFSET_MS = 9 * HOUR_MS;

/** YYYY-MM-DD in Japan, which has no daylight saving, so a fixed offset is exact. */
export function jstDayKey(timeMs: number): string {
  return new Date(timeMs + JST_OFFSET_MS).toISOString().slice(0, 10);
}

function shiftDay(dayKey: string, days: number): string {
  return new Date(Date.parse(`${dayKey}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);
}

/**
 * The last day that had already ended when the data was generated. Using the
 * data time instead of the build time means a stalled Publisher shows an older,
 * dated page and never claims that a day without data had no news.
 */
export function digestDayKey(generatedAt: string): string {
  const snapshotTime = Date.parse(generatedAt);
  if (!Number.isFinite(snapshotTime)) {
    throw new Error(`Invalid morning-digest snapshot time: ${generatedAt}`);
  }
  return shiftDay(jstDayKey(snapshotTime), -1);
}

function publishedDay(entry: NormalizedEntry): string | null {
  const time = Date.parse(entry.publishedAt);
  return Number.isFinite(time) ? jstDayKey(time) : null;
}

/** Section indexes that the Anthropic collector stores as if they were articles. */
const LISTING_PAGE_RE =
  /^https:\/\/www\.anthropic\.com\/news\/(?:announcements|features|policy|safeguards|security)\/?(?:[?#]|$)/i;

const isHigh = (entry: NormalizedEntry): boolean => effectiveImportance(entry) === 3;

/** The digest only carries articles whose summary has landed. */
const isPending = (entry: NormalizedEntry): boolean =>
  entry.archiveTier === "dropped" || !hasUsableDetailSummary(entry);

function isMajorCandidate(entry: NormalizedEntry): boolean {
  return effectiveImportance(entry) >= 2
    && (isHigh(entry) || !isDefaultMutedCategory(entry.category))
    && !isPending(entry)
    && !isOffTopicForHero(entry)
    && !LISTING_PAGE_RE.test(entry.url);
}

/** A release whose headline is a product name and a version number. */
function isVersionBump(entry: NormalizedEntry): boolean {
  return entry.sourceType === "release" && classifyReleaseTitleSignal(entry.title) !== "none";
}

const CORE_SOURCES: ReadonlySet<string> = new Set(
  SOURCE_META.filter((source) => source.tier === 1).map((source) => source.id),
);

/**
 * A version bump that is news only to users of that tool. OpenHands ships one
 * almost every day; a VS Code release, from a core source, concerns most readers.
 */
function isRoutineBump(entry: NormalizedEntry): boolean {
  return isVersionBump(entry) && !CORE_SOURCES.has(entry.source);
}

// ---------------------------------------------------------------------------
// Same story
// ---------------------------------------------------------------------------

/** Words before a number that do not name a product: "Top 10", "Java 2.0", "December 14". */
const GENERIC_VERSION_WORDS = new Set([
  "about", "across", "all", "and", "article", "at", "by", "chapter", "cohort", "day", "docker",
  "ec", "episode", "face", "first", "for", "from", "fy", "how", "in", "issue", "java", "last",
  "lesson", "level", "macos", "my", "next", "no", "node", "of", "on", "our", "over", "part",
  "phase", "python", "releases", "round", "season", "section", "series", "serve", "stage", "step",
  "the", "these", "tier", "to", "top", "try", "ubuntu", "under", "version", "vol", "week", "what",
  "when", "where", "which", "why", "windows", "with", "your",
  "january", "february", "march", "april", "may", "june", "july", "august", "september",
  "october", "november", "december",
  "jan", "feb", "mar", "apr", "jun", "jul", "aug", "sep", "sept", "oct", "nov", "dec",
]);
/** The end of the pattern refuses parts of a longer number: "1,000", "2.5x", "95.9%". */
const NAMED_VERSION_RE =
  /(?<![A-Za-z0-9])([A-Za-z][A-Za-z+#]+)[\s\u2010-\u2015-]{0,2}v?(\d+(?:\.\d+)*)(?![A-Za-z0-9%]|[.,]\d)/gu;
const COUNTER_AFTER_NUMBER_RE = /^\s?[つ個選件倍年月日分秒時人社本回種章話名点割万億]/u;

/**
 * "name version" pairs in a source title, e.g. "code 1.150" for both "Visual
 * Studio Code 1.150" and "VS Code 1.150 速報". Whole numbers count only after a
 * capitalised name ("Nano Banana 3") and never as a quantity ("3つの使い方").
 */
export function namedVersionKeys(title: string): string[] {
  const text = title.normalize("NFKC");
  const keys = new Set<string>();
  for (const match of text.matchAll(NAMED_VERSION_RE)) {
    const name = match[1]!;
    const version = match[2]!;
    if (GENERIC_VERSION_WORDS.has(name.toLowerCase())) continue;
    if (!version.includes(".")) {
      const rest = text.slice(match.index + match[0].length);
      if (!/^[A-Z]/.test(name) || version.length > 2 || COUNTER_AFTER_NUMBER_RE.test(rest)) continue;
    }
    keys.add(`${name.toLowerCase()} ${version}`);
  }
  return [...keys];
}

function headlineKey(title: string): string {
  return title.normalize("NFKC").toLowerCase().replace(/[^\p{Letter}\p{Number}]+/gu, "");
}

/** One announcement posted twice, as opposed to two articles about it. */
export function isSameHeadline(left: NormalizedEntry, right: NormalizedEntry): boolean {
  return headlineKey(left.title) === headlineKey(right.title);
}

/** Keys of the announcement itself. Sharing one always means the same story. */
function announcementKeys(title: string, topicKey: string | null): string[] {
  const headline = headlineKey(title);
  return [
    ...(headline ? [`headline:${headline}`] : []),
    ...(topicKey ? [`topic:${topicKey}`] : []),
  ];
}

const entryAnnouncementKeys = (entry: NormalizedEntry): string[] =>
  announcementKeys(entry.title, decisionTopicKey(entry));

/**
 * Keys of what an article is about: weaker evidence than a shared announcement.
 * Only the first version in a headline counts. The later ones are mostly there
 * for comparison ("Composer 2.5, on a par with Opus 4.7").
 */
function subjectKeys(entry: NormalizedEntry): string[] {
  return [
    ...namedVersionKeys(entry.title).slice(0, 1).map((key) => `version:${key}`),
    ...(isVersionBump(entry) ? [`series:${entry.source}`] : []),
  ];
}

interface Story {
  item: DigestItem;
  /** What the articles in the row announce and what they are about. */
  keys: Set<string>;
}

const announcesLaunch = (keys: Iterable<string>): boolean =>
  [...keys].some((key) => key.startsWith("topic:"));

/**
 * The listed story that `entry` belongs to. A shared announcement decides. What
 * an article is about never hides a High story, and it settles nothing once two
 * launches are involved: "Gemini 4 Live" and "Gemini 4 Neon" share a number.
 */
function findStory(stories: readonly Story[], entry: NormalizedEntry): Story | undefined {
  const storiesWith = (keys: readonly string[]) =>
    stories.filter((story) => keys.some((key) => story.keys.has(key)));
  const announcement = entryAnnouncementKeys(entry);
  const [announced] = storiesWith(announcement);
  if (announced || isHigh(entry)) return announced;

  const similar = storiesWith(subjectKeys(entry));
  const launches = similar.filter((story) => announcesLaunch(story.keys));
  if (launches.length + Number(announcesLaunch(announcement)) > 1) return undefined;
  return launches[0] ?? similar[0];
}

// ---------------------------------------------------------------------------
// Ranking
// ---------------------------------------------------------------------------

/**
 * What a headline says when something ships, opens up or is going away. The bare
 * "introduce", "deprecate" and "retire" are left out: they mostly follow "How to".
 */
const CHANGE_HEADLINE_RE =
  /\b(?:announc(?:e|es|ed|ing)|introduc(?:es|ed|ing)|launch(?:es|ed|ing)?|releas(?:es|ed|ing)|unveil(?:s|ed|ing)?|(?:now|generally) available|now in|(?:private|public|technical) preview|deprecat(?:es|ed|ing|ion)|retir(?:es|ed|ing))\b|\(preview\)/i;

/**
 * A maker saying that its product changed, as opposed to an essay. Half of all
 * days have nothing above importance 2; there this decides what comes first.
 * Every official source writes in English, so the wording list is English too.
 */
function isOfficialChange(entry: NormalizedEntry): boolean {
  return sourceAuthority(entry.source, entry.sourceType).kind === "official"
    && !isRoutineBump(entry)
    && (namedVersionKeys(entry.title).length > 0 || CHANGE_HEADLINE_RE.test(entry.title));
}

/**
 * Who tells the story, closest to the facts first. The home score is not used
 * here: it puts community posts above the press, and it favours recent articles,
 * while on a finished day the hour says nothing about how much a story matters.
 */
const AUTHORITY_ORDER: Record<SourceAuthorityKind, number> = {
  official: 0, paper: 1, news: 2, community: 3, source: 4, aggregator: 5,
};
const authorityOrder = (entry: NormalizedEntry): number =>
  AUTHORITY_ORDER[sourceAuthority(entry.source, entry.sourceType).kind];

/** A line in a list of changes, as opposed to an article that explains one. */
const isChangeLine = (entry: NormalizedEntry): boolean =>
  entry.sourceType === "release" || entry.sourceType === "changelog";

/** The order of every list on the page. */
function compareEntries(left: NormalizedEntry, right: NormalizedEntry): number {
  return effectiveImportance(right) - effectiveImportance(left)
    || Number(isOfficialChange(right)) - Number(isOfficialChange(left))
    || authorityOrder(left) - authorityOrder(right)
    || Number(isChangeLine(left)) - Number(isChangeLine(right))
    || Date.parse(right.publishedAt) - Date.parse(left.publishedAt)
    || left.id.localeCompare(right.id);
}

/**
 * One row per story, in the order of the articles. The first article of a story
 * stands for it and the later ones become `related`, so pass the ranked list.
 */
function groupStories(articles: readonly NormalizedEntry[]): Story[] {
  const stories: Story[] = [];
  for (const entry of articles) {
    const keys = [...entryAnnouncementKeys(entry), ...subjectKeys(entry)];
    const story = findStory(stories, entry);
    if (story) {
      story.item.related.push(entry);
      keys.forEach((key) => story.keys.add(key));
    } else {
      stories.push({
        item: { entry, dayKey: publishedDay(entry)!, related: [] },
        keys: new Set(keys),
      });
    }
  }
  return stories;
}

// ---------------------------------------------------------------------------
// Sections
// ---------------------------------------------------------------------------

/**
 * Three stories from different sources, plain version bumps only when nothing
 * else is left. Both are weighed between stories of the same importance, so they
 * never put a lesser story above a High one.
 */
function pickLead(rows: readonly DigestItem[]): DigestItem[] {
  const picked = new Set<DigestItem>();
  const addsVariety = (item: DigestItem): boolean => !isRoutineBump(item.entry)
    && ![...picked].some((other) => other.entry.source === item.entry.source);
  for (const importance of [3, 2]) {
    const pool = rows.filter((item) => effectiveImportance(item.entry) === importance);
    for (const accepts of [addsVariety, () => true]) {
      for (const item of pool) {
        if (picked.size < DIGEST_LEAD_LIMIT && !picked.has(item) && accepts(item)) picked.add(item);
      }
    }
  }
  return rows.filter((item) => picked.has(item));
}

/** Next rows in rank order. The limits never apply to a High story. */
function pickRest(
  rows: readonly DigestItem[],
  lead: readonly DigestItem[],
  limit: number,
): DigestItem[] {
  const perSource = new Map<string, number>();
  const count = (item: DigestItem) =>
    perSource.set(item.entry.source, (perSource.get(item.entry.source) ?? 0) + 1);
  lead.forEach(count);
  const rest: DigestItem[] = [];
  for (const item of rows) {
    if (lead.includes(item)) continue;
    const full = rest.length >= limit
      || (perSource.get(item.entry.source) ?? 0) >= DIGEST_MAX_PER_SOURCE;
    if (full && !isHigh(item.entry)) continue;
    count(item);
    rest.push(item);
  }
  return rest;
}

/**
 * High stories published earlier that first appeared on the site after the
 * previous morning's page. Consecutive windows touch without overlapping, so
 * whoever opens every page after the edition hour meets every High story.
 */
function findLateArrivals(
  { entries, events }: Pick<MorningDigestInput, "entries" | "events">,
  dayKey: string,
  isCandidate: (entry: NormalizedEntry) => boolean,
): NormalizedEntry[] {
  const windowStart = Date.parse(`${dayKey}T00:00:00+09:00`) + DIGEST_EDITION_HOUR_JST * HOUR_MS;
  const oldestDay = shiftDay(dayKey, -DIGEST_LATE_MAX_AGE_DAYS);
  const entryById = new Map(entries.map((entry) => [entry.id, entry]));
  // The publisher may give a re-collected article a new id; its address stays.
  const entryByUrl = new Map(entries.map((entry) => [canonicalArchiveSearchKey(entry.url), entry]));

  const alreadyTold = new Set<string>();
  const arrivals = new Set<NormalizedEntry>();
  for (const event of events) {
    const observedTime = Date.parse(event.observedAt);
    if (observedTime < windowStart) {
      announcementKeys(event.title, event.topicKey).forEach((key) => alreadyTold.add(key));
      continue;
    }
    if (observedTime >= windowStart + DAY_MS) continue;
    const entry = entryById.get(event.id) ?? entryByUrl.get(canonicalArchiveSearchKey(event.url));
    const day = entry && publishedDay(entry);
    if (!day || day >= dayKey || day < oldestDay) continue;
    if (isHigh(entry) && isCandidate(entry)) arrivals.add(entry);
  }
  return [...arrivals]
    .filter((entry) => !entryAnnouncementKeys(entry).some((key) => alreadyTold.has(key)))
    .sort(compareEntries);
}

export function buildMorningDigest(input: MorningDigestInput): MorningDigest {
  const { entries, generatedAt, isLowSignalRelease } = input;
  const dayKey = digestDayKey(generatedAt);
  const isCandidate = (entry: NormalizedEntry): boolean =>
    isMajorCandidate(entry) && !isLowSignalRelease(entry);

  const dayEntries = entries.filter((entry) => publishedDay(entry) === dayKey);
  const candidates = dayEntries.filter(isCandidate).sort(compareEntries);
  // A late twin joins the High story of the day; the day's lesser articles join
  // the late story they are about. Either way the page tells it once.
  const stories = groupStories([
    ...candidates.filter(isHigh),
    ...findLateArrivals(input, dayKey, isCandidate),
    ...candidates.filter((entry) => !isHigh(entry)),
  ]);
  const rows = stories.map((story) => story.item);
  const dayRows = rows.filter((item) => item.dayKey === dayKey);
  const late = rows.filter((item) => item.dayKey !== dayKey);
  const lead = pickLead(dayRows);
  const more = pickRest(dayRows, lead, DIGEST_MORE_LIMIT);

  let catchUp: DigestItem[] = [];
  if (lead.length + more.length < DIGEST_QUIET_DAY_ROWS) {
    const oldestDay = shiftDay(dayKey, -DIGEST_CATCH_UP_DAYS);
    const earlier = entries.filter((entry) => {
      const day = publishedDay(entry);
      // Rows that a limit left out count as told too: they are a click away
      // through the link to the full day.
      return day !== null && day >= oldestDay && day < dayKey
        && isCandidate(entry) && !findStory(stories, entry);
    });
    const earlierRows = groupStories(earlier.sort(compareEntries)).map((story) => story.item);
    // Every High story was on the page of its own day, so here the limit is firm.
    catchUp = pickRest(earlierRows, [], DIGEST_CATCH_UP_LIMIT).slice(0, DIGEST_CATCH_UP_LIMIT);
  }

  return {
    dayKey,
    publishedCount: dayEntries.length,
    pendingCount: dayEntries.filter(isPending).length,
    lead,
    late,
    more,
    catchUp,
  };
}

// ---------------------------------------------------------------------------
// Around the sections
// ---------------------------------------------------------------------------

/** What the day had and how much of it the page shows, for the page heading. */
export function digestCountText(
  digest: Pick<MorningDigest, "publishedCount" | "pendingCount" | "lead" | "more">,
): { ja: string; en: string } {
  const pending = digest.pendingCount;
  const ready = digest.publishedCount - pending;
  const picked = digest.lead.length + digest.more.length;
  if (digest.publishedCount === 0) {
    // An empty day can also mean that nothing was collected from it yet.
    return { ja: "この日の記事は、まだ届いていません。", en: "No articles from that day have arrived so far." };
  }
  if (ready === 0) {
    return {
      ja: `この日に公開された記事${pending}件は、要約を準備中です。`,
      en: pending === 1
        ? "The one article published that day is still being summarized."
        : `The ${pending} articles published that day are still being summarized.`,
    };
  }
  const count = picked > 0 && picked < ready
    ? {
      ja: `この日に公開された記事${ready}件から${picked}件を選びました。`,
      en: `${picked} picked from the ${ready} articles published that day.`,
    }
    : {
      ja: `この日に公開された記事は${ready}件です。`,
      en: `${ready} ${ready === 1 ? "article was" : "articles were"} published that day.`,
    };
  if (pending === 0) return count;
  return {
    ja: `${count.ja}ほかに${pending}件が要約を準備中です。`,
    en: `${count.en} ${pending} more ${pending === 1 ? "is" : "are"} still being summarized.`,
  };
}

/**
 * Where the timeline lists that day: the page holding the first article it shows,
 * at the day heading. Articles in a lane that is muted by default are hidden
 * there, and a page with nothing else for the day has no visible heading.
 * `entries` must be the timeline itself, in display order.
 */
export function digestDayHref(
  entries: readonly NormalizedEntry[],
  dayKey: string,
  pageSize: number,
): string | null {
  const position = entries.findIndex((entry) =>
    publishedDay(entry) === dayKey && !isDefaultMutedCategory(entry.category));
  if (position < 0) return null;
  const page = Math.floor(position / pageSize) + 1;
  return `${page > 1 ? timelinePagePath(page) : "/"}#hd-day-${dayKey}`;
}
