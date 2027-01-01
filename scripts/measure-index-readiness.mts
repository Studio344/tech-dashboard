/**
 * measure-index-readiness.mts — read-only measurement of what would become
 * indexable if the detail-page noindex were lifted, per index mode
 * (web/src/lib/detail-index-policy.ts DETAIL_INDEX_MODE).
 *
 * It reads the data of a git ref (default origin/main) with `git show`, so the
 * working tree is neither read nor written, and applies the SAME data-free
 * predicates the web build uses. The numbers in
 * docs/10-noindex-adsense-readiness.md come from this script.
 *
 * Usage:
 *   npm run index:readiness                 # origin/main, text report
 *   npm run index:readiness -- --ref HEAD   # another ref
 *   npm run index:readiness -- --json       # machine-readable
 */
import { execFileSync } from "node:child_process";
import { analysisForRecord, expandedSummaryForRecord } from "../web/src/lib/article-analysis.ts";
import { hasRenderableBody } from "../web/src/lib/body-quality.ts";
import { BODY_SHARD_PATHS, LEGACY_BODY_PATH, loadBodyStorage } from "../web/src/lib/body-shards.ts";
import {
  hasUsableDetailSummary,
  isAddressableDetailEntry,
} from "../web/src/lib/detail-addressability.ts";
import {
  DETAIL_INDEX_MODE,
  EDITORIAL_INDEX_MIN_ANALYSIS_JA_CHARS,
  EDITORIAL_INDEX_MIN_BODY_JA_CHARS,
  editorialIndexShortfalls,
  hasEditorialImage,
  isNonIndexableLane,
  type EditorialIndexShortfall,
} from "../web/src/lib/detail-index-policy.ts";
import { isDetailPageEntry, isPublishableEntry } from "../web/src/lib/entry-publication.ts";
import { withoutLowQualityImage } from "../web/src/lib/image-quality.ts";
import {
  buildPublicationGate,
  parsePublicationApprovalManifest,
} from "../web/src/lib/publication-gate.ts";
import { isArxivEntry } from "../web/src/lib/research-lane.ts";
import { hasMeaningfulSourceSnippet } from "../web/src/lib/source-snippet.ts";

interface StoredEntry {
  id: string;
  source: string;
  sourceType: "blog" | "release" | "changelog" | "paper" | "community";
  category: string;
  url: string;
  title: string;
  titleJa?: string;
  titleEn?: string;
  summaryJa?: string;
  summaryEn?: string;
  contentSnippet?: string;
  publishedAt: string | null;
  importance: 1 | 2 | 3;
  archiveTier?: "hot" | "warm" | "cold" | "dropped";
  clusterId?: string;
  image?: { src: string; source?: string };
}

interface StoredBody {
  bodyJa?: string;
  bodyEn?: string;
  summaryJa?: unknown;
  summaryEn?: unknown;
  analysisJa?: unknown;
  analysisEn?: unknown;
  analysisRelatedIds?: unknown;
  generatedAt?: string;
}

function argValue(name: string): string | null {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] ?? null : null;
}

const ref = argValue("--ref") ?? "origin/main";
const asJson = process.argv.includes("--json");

function show(path: string): string {
  return execFileSync("git", ["show", `${ref}:${path}`], {
    maxBuffer: 1 << 30,
    stdio: ["ignore", "pipe", "pipe"],
  }).toString("utf8");
}

function showJson<T>(path: string): T {
  return JSON.parse(show(path)) as T;
}

function listTree(dir: string): string[] {
  return execFileSync("git", ["ls-tree", "--name-only", ref, `${dir}/`])
    .toString("utf8")
    .split("\n")
    .filter(Boolean);
}

const refCommit = execFileSync("git", ["log", "-1", "--format=%h %cI", ref]).toString("utf8").trim();

const index = showJson<{
  generatedAt: string;
  entries: StoredEntry[];
  health?: { bodyStorageMode?: string };
}>("data/index.json");

// The site's own rule (bodies.ts): four ID-hash shards once migrated, the
// legacy file only before that. The frozen legacy file still holds bodies the
// site no longer shows, so the two must not be added together.
const dataFiles = new Set(listTree("data"));
const bodyFile = (path: string): unknown => (dataFiles.has(path) ? showJson<unknown>(path) : null);
const bodies = loadBodyStorage<StoredBody>(
  bodyFile(LEGACY_BODY_PATH),
  BODY_SHARD_PATHS.map(bodyFile),
).payload.bodies;

const gate = buildPublicationGate({
  manifest: parsePublicationApprovalManifest(showJson<unknown>("data/approved-entries.json")),
  now: index.generatedAt,
});

// The same two collections e/[id].astro builds routes from: hot index rows
// with a real title (DETAIL_PAGE_ENTRIES) and warm archive rows with a summary
// (ARCHIVE_WARM_ENTRIES). Hot wins on a shared id.
const pages = new Map<string, StoredEntry>();
for (const raw of index.entries) {
  const entry = withoutLowQualityImage(raw);
  if (!isDetailPageEntry(entry) || !isAddressableDetailEntry(entry)) continue;
  if (!pages.has(entry.id)) pages.set(entry.id, entry);
}
const hotPageCount = pages.size;
for (const path of listTree("data/archive")) {
  if (!/\/\d{4}-\d{2}\.json$/.test(path)) continue;
  for (const raw of showJson<{ entries: StoredEntry[] }>(path).entries) {
    if (raw.archiveTier !== "warm") continue;
    const entry = withoutLowQualityImage(raw);
    if (!isPublishableEntry(entry) || pages.has(entry.id)) continue;
    pages.set(entry.id, entry);
  }
}

/**
 * What a page carries, whatever the publication gate says about it:
 * - editorial: a verified stage-2 article that clears the "editorial" floors
 * - bodied: summary + current-format body (about 800 characters, no analysis)
 * - version-note: release/changelog lane (never indexed, with or without body)
 * - summary-only: an AI summary of about 100 characters and a link out
 * - summary-pending: title and source excerpt only
 */
type QualityClass =
  | "editorial"
  | "bodied"
  | "version-note"
  | "summary-only"
  | "summary-pending";

interface PageFacts {
  entry: StoredEntry;
  hot: boolean;
  released: boolean;
  summary: boolean;
  body: boolean;
  analysis: boolean;
  expandedSummary: boolean;
  image: boolean;
  multiSource: boolean;
  citesPastArticles: boolean;
  summaryJaChars: number;
  bodyJaChars: number;
  analysisJaChars: number;
  /** Japanese prose on the page: summary (expanded when present) + body + analysis. */
  proseJaChars: number;
  shortfalls: EditorialIndexShortfall[];
  /** Clears every "bodied"-mode criterion (meetsDetailIndexCriteria). */
  bodiedIndexable: boolean;
  /** Clears every "editorial"-mode criterion. */
  editorialIndexable: boolean;
  quality: QualityClass;
  generatedAt: string | null;
}

function chars(value: unknown): number {
  return typeof value === "string" ? [...value.trim()].length : 0;
}

let hotSeen = 0;
const facts: PageFacts[] = [...pages.values()].map((entry) => {
  const hot = hotSeen++ < hotPageCount;
  const stored = bodies[entry.id];
  const record = stored && hasRenderableBody(entry, stored) ? stored : null;
  const released = gate.isReleased(entry.id);
  const summary = hasUsableDetailSummary(entry);
  const analysis = analysisForRecord(record);
  const expanded = expandedSummaryForRecord(record);
  const tierOk = entry.archiveTier !== "cold" && entry.archiveTier !== "dropped";
  const bodiedIndexable = released && tierOk && !isNonIndexableLane(entry) && summary && record !== null;
  const shortfalls = editorialIndexShortfalls(entry, record);
  const editorialIndexable = bodiedIndexable && shortfalls.length === 0;
  const summaryJaChars = expanded ? chars(expanded.ja) : chars(entry.summaryJa);
  const bodyJaChars = record ? chars(record.bodyJa) : 0;
  const analysisJaChars = analysis ? chars(record?.analysisJa) : 0;
  let quality: QualityClass;
  if (!summary) quality = "summary-pending";
  else if (isNonIndexableLane(entry)) quality = "version-note";
  else if (record && shortfalls.length === 0) quality = "editorial";
  else if (record) quality = "bodied";
  else quality = "summary-only";
  return {
    entry,
    hot,
    released,
    summary,
    body: record !== null,
    analysis: analysis !== null,
    expandedSummary: expanded !== null,
    image: hasEditorialImage(entry),
    multiSource: typeof entry.clusterId === "string" && entry.clusterId.length > 0,
    citesPastArticles: (analysis?.relatedIds.length ?? 0) > 0,
    summaryJaChars,
    bodyJaChars,
    analysisJaChars,
    proseJaChars: (summary ? summaryJaChars : 0) + bodyJaChars + analysisJaChars,
    shortfalls,
    bodiedIndexable,
    editorialIndexable,
    quality,
    generatedAt: record?.generatedAt ?? null,
  };
});

function count(rows: readonly PageFacts[], predicate: (row: PageFacts) => boolean): number {
  return rows.reduce((sum, row) => sum + (predicate(row) ? 1 : 0), 0);
}

function percentile(values: readonly number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))]!;
}

function distribution(values: readonly number[]) {
  return {
    n: values.length,
    p10: percentile(values, 10),
    p25: percentile(values, 25),
    p50: percentile(values, 50),
    p75: percentile(values, 75),
    p90: percentile(values, 90),
    max: values.length ? Math.max(...values) : 0,
  };
}

function coverage(rows: readonly PageFacts[]) {
  return {
    pages: rows.length,
    summary: count(rows, (r) => r.summary),
    body: count(rows, (r) => r.body),
    analysis: count(rows, (r) => r.analysis),
    expandedSummary: count(rows, (r) => r.expandedSummary),
    image: count(rows, (r) => r.image),
    multiSource: count(rows, (r) => r.multiSource),
    citesPastArticles: count(rows, (r) => r.citesPastArticles),
    summaryBodyImage: count(rows, (r) => r.summary && r.body && r.image),
    bodiedIndexable: count(rows, (r) => r.bodiedIndexable),
    editorialIndexable: count(rows, (r) => r.editorialIndexable),
  };
}

function bucket(rows: readonly PageFacts[], edges: readonly number[]) {
  const labels = edges.map((edge, i) => (i === 0 ? `<${edge}` : `${edges[i - 1]}-${edge - 1}`));
  labels.push(`>=${edges[edges.length - 1]}`);
  const counts = labels.map(() => 0);
  for (const row of rows) {
    let slot = edges.findIndex((edge) => row.proseJaChars < edge);
    if (slot < 0) slot = edges.length;
    counts[slot]!++;
  }
  return Object.fromEntries(labels.map((label, i) => [label, counts[i]!]));
}

/** hasRealBody (web/src/lib/bodies.ts) on the data of `ref`. */
function hasStoredBody(entry: StoredEntry): boolean {
  return hasRenderableBody(entry, bodies[entry.id]);
}

/**
 * How many summarized entries a listing holds, and how many of those the body
 * condition of the listing gate (isListableEntry) withholds.
 */
function listingRow(entries: readonly StoredEntry[]) {
  const summarized = entries.filter((entry) => isPublishableEntry(entry));
  const withoutBody = summarized.filter((entry) => !hasStoredBody(entry));
  return {
    summarized: summarized.length,
    withoutBody: withoutBody.length,
    /** Of those, entries whose source excerpt is too thin for a body to ever be written. */
    withoutBodyAndExcerpt: withoutBody.filter((entry) => !hasMeaningfulSourceSnippet(entry)).length,
    listed: summarized.length - withoutBody.length,
  };
}

const now = Date.parse(index.generatedAt);
const DAY = 86_400_000;

const archivedRows = listTree("data/archive")
  .filter((path) => /\/\d{4}-\d{2}\.json$/.test(path))
  .map((path) => ({
    month: path.slice(-12, -5),
    entries: showJson<{ entries: StoredEntry[] }>(path).entries,
  }));
const isRecent = (days: number) => (entry: StoredEntry): boolean => withinDays(entry.publishedAt, days);
const ofImportance = (level: number) => (entry: StoredEntry): boolean => entry.importance === level;
const timeline = index.entries.filter((entry) => !isArxivEntry(entry));
const listingBodyGate: Record<string, ReturnType<typeof listingRow>> = {
  "live index": listingRow(index.entries),
  "timeline (no arXiv)": listingRow(timeline),
  "timeline page 1": listingRow(timeline.filter((entry) => isPublishableEntry(entry)).slice(0, 30)),
  "feeds (newest 100)": listingRow(index.entries.filter((entry) => isPublishableEntry(entry)).slice(0, 100)),
  "live importance 3": listingRow(index.entries.filter(ofImportance(3))),
  "live importance 2": listingRow(index.entries.filter(ofImportance(2))),
  "live importance 1": listingRow(index.entries.filter(ofImportance(1))),
  "last 1 day": listingRow(index.entries.filter(isRecent(1))),
  "last 1 day (no arXiv)": listingRow(timeline.filter(isRecent(1))),
  "last 1 day (no arXiv), 2": listingRow(timeline.filter(isRecent(1)).filter(ofImportance(2))),
  "last 2 days": listingRow(index.entries.filter(isRecent(2))),
  "last 7 days": listingRow(index.entries.filter(isRecent(7))),
  "last 7 days, imp. 3": listingRow(index.entries.filter(isRecent(7)).filter(ofImportance(3))),
  "last 7 days, imp. 2": listingRow(index.entries.filter(isRecent(7)).filter(ofImportance(2))),
  "last 7 days, imp. 1": listingRow(index.entries.filter(isRecent(7)).filter(ofImportance(1))),
  ...Object.fromEntries(
    [...new Set(index.entries.map((entry) => entry.category))].sort()
      .map((category) => [
        `category ${category}`,
        listingRow(index.entries.filter((entry) => entry.category === category)),
      ]),
  ),
  ...Object.fromEntries(archivedRows.map(({ month, entries }) => [`archive ${month}`, listingRow(entries)])),
  ...Object.fromEntries(
    (["hot", "warm", "cold"] as const).map((tier) => [
      `archive tier ${tier}`,
      listingRow(archivedRows.flatMap(({ entries }) => entries).filter((entry) => entry.archiveTier === tier)),
    ]),
  ),
};
function withinDays(iso: string | null, days: number): boolean {
  if (!iso) return false;
  const t = Date.parse(iso);
  return Number.isFinite(t) && now - t <= days * DAY && t <= now;
}

function byDay(rows: readonly PageFacts[], pick: (row: PageFacts) => string | null, days: number) {
  const out: Record<string, number> = {};
  for (let i = days - 1; i >= 0; i--) out[new Date(now - i * DAY).toISOString().slice(0, 10)] = 0;
  for (const row of rows) {
    const day = pick(row)?.slice(0, 10);
    if (day && day in out) out[day]!++;
  }
  return out;
}

const QUALITY_ORDER: readonly QualityClass[] = [
  "editorial",
  "bodied",
  "version-note",
  "summary-only",
  "summary-pending",
];

function countStringField(field: "analysisJa" | "summaryJa"): number {
  return Object.values(bodies).filter((record) => typeof record[field] === "string" && record[field] !== "").length;
}

const shortfallCounts: Record<string, number> = {};
const bodiedRows = facts.filter((r) => r.bodiedIndexable);
for (const row of bodiedRows) {
  for (const reason of row.shortfalls) shortfallCounts[reason] = (shortfallCounts[reason] ?? 0) + 1;
}

const editorialRows = facts.filter((r) => r.editorialIndexable);
const importance3 = facts.filter((r) => r.entry.importance === 3);

const report = {
  ref,
  refCommit,
  indexGeneratedAt: index.generatedAt,
  currentMode: DETAIL_INDEX_MODE,
  thresholds: {
    minBodyJaChars: EDITORIAL_INDEX_MIN_BODY_JA_CHARS,
    minAnalysisJaChars: EDITORIAL_INDEX_MIN_ANALYSIS_JA_CHARS,
  },
  pages: { total: facts.length, hot: count(facts, (r) => r.hot), warmArchiveOnly: count(facts, (r) => !r.hot) },
  coverage: {
    all: coverage(facts),
    hot: coverage(facts.filter((r) => r.hot)),
    warmArchiveOnly: coverage(facts.filter((r) => !r.hot)),
    importance3: coverage(importance3),
    importance2: coverage(facts.filter((r) => r.entry.importance === 2)),
    importance1: coverage(facts.filter((r) => r.entry.importance === 1)),
  },
  /** What the body condition of the listing gate withholds, per listing. */
  listingBodyGate,
  bySourceType: Object.fromEntries(
    ["blog", "community", "paper", "release", "changelog"].map((type) => [
      type,
      coverage(facts.filter((r) => r.entry.sourceType === type)),
    ]),
  ),
  /** What each page would be if every detail page were offered for indexing. */
  qualityIfAllIndexed: Object.fromEntries(
    QUALITY_ORDER.map((quality) => [quality, count(facts, (r) => r.quality === quality)]),
  ),
  /** The same classes, counting only pages the publication gate has released. */
  qualityOfReleased: Object.fromEntries(
    QUALITY_ORDER.map((quality) => [quality, count(facts, (r) => r.released && r.quality === quality)]),
  ),
  publicationGate: {
    dailyReleaseLimit: gate.dailyReleaseLimit,
    released: count(facts, (r) => r.released),
    held: count(facts, (r) => !r.released),
    heldWithBody: count(facts, (r) => !r.released && r.quality === "bodied"),
    heldImportance3WithBody: count(facts, (r) => !r.released && r.quality === "bodied" && r.entry.importance === 3),
    queued: gate.queuedIds().length,
  },
  /** Stored records carrying a stage-2 field at all, before any display check. */
  storedStage2Records: {
    bodyRecords: Object.keys(bodies).length,
    withAnalysisJa: countStringField("analysisJa"),
    withExpandedSummaryJa: countStringField("summaryJa"),
  },
  proseJaChars: {
    allPages: distribution(facts.map((r) => r.proseJaChars)),
    bodiedIndexable: distribution(bodiedRows.map((r) => r.proseJaChars)),
    editorialIndexable: distribution(editorialRows.map((r) => r.proseJaChars)),
    histogramAllPages: bucket(facts, [150, 300, 600, 1000, 1500, 2000]),
    histogramBodiedIndexable: bucket(bodiedRows, [150, 300, 600, 1000, 1500, 2000]),
  },
  bodyJaChars: {
    allBodied: distribution(facts.filter((r) => r.body).map((r) => r.bodyJaChars)),
    stage2: distribution(facts.filter((r) => r.analysis || r.expandedSummary).map((r) => r.bodyJaChars)),
  },
  analysisJaChars: distribution(facts.filter((r) => r.analysis).map((r) => r.analysisJaChars)),
  modes: {
    none: 0,
    editorial: editorialRows.length,
    bodied: bodiedRows.length,
  },
  /** Among "bodied"-indexable pages, why a page is not "editorial"-indexable. */
  editorialShortfallsAmongBodied: shortfallCounts,
  editorialIndexableEntries: editorialRows.map((r) => ({
    id: r.entry.id,
    source: r.entry.source,
    publishedAt: r.entry.publishedAt,
    titleJa: r.entry.titleJa ?? r.entry.title,
    bodyJaChars: r.bodyJaChars,
    analysisJaChars: r.analysisJaChars,
    citedPastArticles: r.citesPastArticles,
  })),
  /**
   * Editorial articles the publication gate still holds. "editorial" mode
   * indexes a page only after a person approves its id
   * (data/approved-entries.json), so these are the ids to review.
   */
  editorialAwaitingApproval: facts
    .filter((r) => r.quality === "editorial" && !r.released)
    .map((r) => ({ id: r.entry.id, publishedAt: r.entry.publishedAt, titleJa: r.entry.titleJa ?? r.entry.title })),
  pace: {
    importance3PublishedLast14d: count(importance3, (r) => withinDays(r.entry.publishedAt, 14)),
    importance3PublishedLast30d: count(importance3, (r) => withinDays(r.entry.publishedAt, 30)),
    importance3WithoutStage2: count(importance3, (r) => r.bodiedIndexable && !r.editorialIndexable),
    bodiesGeneratedPerDayLast14d: byDay(facts.filter((r) => r.body), (r) => r.generatedAt, 14),
    stage2GeneratedPerDayLast14d: byDay(facts.filter((r) => r.analysis || r.expandedSummary), (r) => r.generatedAt, 14),
    newPagesPublishedPerDayLast14d: byDay(facts, (r) => r.entry.publishedAt, 14),
  },
};

if (asJson) {
  console.log(JSON.stringify(report, null, 2));
} else {
  const pct = (n: number, d: number) => (d === 0 ? "-" : `${((n / d) * 100).toFixed(1)}%`);
  const line = (label: string, c: ReturnType<typeof coverage>) =>
    `${label.padEnd(18)} pages=${String(c.pages).padStart(5)}  summary=${pct(c.summary, c.pages)}  body=${pct(c.body, c.pages)}`
    + `  analysis=${pct(c.analysis, c.pages)}  image=${pct(c.image, c.pages)}  multiSource=${pct(c.multiSource, c.pages)}`
    + `  bodied-mode=${c.bodiedIndexable}  editorial-mode=${c.editorialIndexable}`;
  console.log(`ref ${ref} (${refCommit}), index generatedAt ${index.generatedAt}, current mode "${DETAIL_INDEX_MODE}"`);
  console.log(`detail pages: ${report.pages.total} (hot ${report.pages.hot}, warm archive only ${report.pages.warmArchiveOnly})`);
  for (const [label, c] of Object.entries(report.coverage)) console.log(line(label, c));
  for (const [label, c] of Object.entries(report.bySourceType)) console.log(line(`type:${label}`, c));
  console.log("listing body gate (summarized entries -> listed entries):");
  for (const [label, row] of Object.entries(report.listingBodyGate)) {
    console.log(
      `  ${label.padEnd(24)} ${String(row.summarized).padStart(5)} -> ${String(row.listed).padStart(5)}`
        + `  withheld=${row.withoutBody} (${pct(row.withoutBody, row.summarized)}), no usable excerpt=${row.withoutBodyAndExcerpt}`,
    );
  }
  console.log("quality if every detail page were indexed:", JSON.stringify(report.qualityIfAllIndexed));
  console.log("quality of gate-released pages:", JSON.stringify(report.qualityOfReleased));
  console.log("publication gate:", JSON.stringify(report.publicationGate));
  console.log("stored stage-2 records:", JSON.stringify(report.storedStage2Records));
  console.log("indexable pages per mode:", JSON.stringify(report.modes));
  console.log("editorial shortfalls among bodied-indexable:", JSON.stringify(report.editorialShortfallsAmongBodied));
  console.log("prose (ja chars) all pages:", JSON.stringify(report.proseJaChars.allPages));
  console.log("prose (ja chars) bodied-indexable:", JSON.stringify(report.proseJaChars.bodiedIndexable));
  console.log("prose (ja chars) editorial-indexable:", JSON.stringify(report.proseJaChars.editorialIndexable));
  console.log("prose histogram, all pages:", JSON.stringify(report.proseJaChars.histogramAllPages));
  console.log("prose histogram, bodied-indexable:", JSON.stringify(report.proseJaChars.histogramBodiedIndexable));
  console.log("bodyJa chars, all bodied:", JSON.stringify(report.bodyJaChars.allBodied));
  console.log("bodyJa chars, stage 2:", JSON.stringify(report.bodyJaChars.stage2));
  console.log("analysisJa chars:", JSON.stringify(report.analysisJaChars));
  console.log("pace:", JSON.stringify(report.pace, null, 1));
  console.log("editorial articles awaiting approval:");
  for (const e of report.editorialAwaitingApproval) {
    console.log(`  ${e.id} ${e.publishedAt?.slice(0, 10)} ${e.titleJa}`);
  }
  console.log("editorial-indexable entries:");
  for (const e of report.editorialIndexableEntries) {
    console.log(`  ${e.id} ${e.publishedAt?.slice(0, 10)} ${e.source} body=${e.bodyJaChars} analysis=${e.analysisJaChars} ${e.titleJa}`);
  }
}
