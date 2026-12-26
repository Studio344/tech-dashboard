/**
 * web/src/lib/bodies.ts
 *
 * Long-form bodies live in four ID-hash JSON shards after migration. Until
 * the first atomic Publisher migration, the frozen data/bodies.json supplies
 * the same article detail routes. A partial shard set fails the build.
 *
 * Bodies are generated separately (Phase B: a dedicated cloud worker using
 * opus-4.8). Entries without a body simply have no key here and the detail page
 * falls back to the summary-first "AI summary digest + read original" view.
 */
import bodiesJson from "../../../data/bodies.json";
import indexJson from "../../../data/index.json";
import {
  BODY_SHARD_PATHS,
  assertBodyStorageMode,
  loadBodyStorage,
} from "./body-shards.ts";
import { assertBodyShardDigests } from "./body-shard-integrity.ts";
import {
  hasMeaningfulSourceSnippet,
  type SourceSnippetInput,
} from "./source-snippet.ts";
import { isRealBodyRecord } from "./body-quality.ts";
import {
  aiWritersDisplayPolicy,
  isFeatureHidden,
  type AiWritersDisplayPolicy,
} from "./ai-writers.ts";

export interface BodyRecord {
  bodyJa: string;
  bodyEn: string;
  /** Optional article chat; validated by article-chat.ts before rendering. */
  chat?: unknown;
  /** Stage-2 fields (importance 3); read through article-analysis.ts only. */
  summaryJa?: unknown;
  summaryEn?: unknown;
  analysisJa?: unknown;
  analysisEn?: unknown;
  analysisRelatedIds?: unknown;
  /** Feature format (signed article by an AI writer); read through ai-writers.ts only. */
  writer?: unknown;
  sourceRelatedIds?: unknown;
  model?: string;
  generatedAt?: string;
}

export type ArticleBodyState = "ready" | "queued" | "waiting" | "summary-only";

const shardImports = import.meta.glob<string>("../../../data/bodies-*.json", {
  eager: true,
  query: "?raw",
  import: "default",
});
const shardPaths = new Set(BODY_SHARD_PATHS.map((path) => `../../../${path}`));
for (const path of Object.keys(shardImports)) {
  if (!shardPaths.has(path)) throw new Error(`unexpected body shard: ${path}`);
}
const shardContents = BODY_SHARD_PATHS.map((path) => shardImports[`../../../${path}`] ?? null);
const shardValues = shardContents.map((content, index) => {
  if (content === null) return null;
  try {
    return JSON.parse(content) as unknown;
  } catch {
    throw new Error(`invalid body storage JSON at ${BODY_SHARD_PATHS[index]}`);
  }
});
const { mode: BODIES_STORAGE_MODE, payload: data } = loadBodyStorage<BodyRecord>(
  bodiesJson,
  shardValues,
);
const index = indexJson as { health?: { bodyShardDigests?: unknown; bodyStorageMode?: unknown } };
assertBodyStorageMode(BODIES_STORAGE_MODE, index.health);
if (BODIES_STORAGE_MODE === "shards-v1") {
  assertBodyShardDigests(
    shardContents.map((content) => content!),
    index.health?.bodyShardDigests,
  );
}
export { BODIES_STORAGE_MODE };

export const BODIES: Readonly<Record<string, BodyRecord>> = data.bodies;
export const BODIES_GENERATED_AT = data.generatedAt;
export const BODIES_COUNT = data.count;

/** The minimum an entry must carry for its stored body to be renderable. */
export type BodySourceEntry = SourceSnippetInput & { id: string };

/**
 * Returns the real long-form body for an entry, or null when there is no
 * renderable body: missing, empty, legacy deterministic filler, OR generated
 * from a source that cannot support it.
 *
 * The record-shape rule lives in body-quality.ts, which imports no data
 * artifact, so route policy (detail-indexability.ts), unit tests, and the
 * Playwright publisher spec all apply the identical predicate without loading
 * the multi-megabyte data/bodies.json.
 *
 * The source-grounding rule is the load-bearing addition. 65 already-published
 * /e/ pages hold a body that was generated while the pipeline let a descriptive
 * TITLE alone stand in for source text; 53 of those entries have an entirely
 * empty contentSnippet, so the prose asserts facts no source supplied. The
 * pipeline now refuses to generate them and prunes the stored records, but that
 * needs a publisher run and this build does not - so the guard runs here too
 * and those pages stop rendering prose on the very next deploy.
 *
 * The ENTRY - not just its id - is required on purpose. A call site that only
 * had the id could render a body without ever presenting the source it is
 * supposed to be grounded in; making the source a required argument means the
 * type checker rejects that instead of silently skipping the guard.
 */
export function bodyForEntryIn(
  entry: BodySourceEntry,
  records: Readonly<Record<string, BodyRecord>>,
): BodyRecord | null {
  const record: BodyRecord | undefined = records[entry.id];
  if (!record || !isRealBodyRecord(record)) return null;
  if (!hasMeaningfulSourceSnippet(entry)) return null;
  return record;
}

/**
 * The display kill switch of the feature format (ai-writers.ts), read once
 * from the environment of the build. It is applied here, at the one door every
 * consumer of a stored body goes through, so the article page, the cards, the
 * robots meta and sitemap.xml all agree: a hidden feature article is, for the
 * whole site, an entry without a body.
 */
const AI_WRITERS_DISPLAY_POLICY = aiWritersDisplayPolicy();

/** bodyForEntryIn, minus a feature article the switch `policy` keeps off the site. */
export function visibleBodyForEntryIn(
  entry: BodySourceEntry,
  records: Readonly<Record<string, BodyRecord>>,
  policy: AiWritersDisplayPolicy,
): BodyRecord | null {
  const record = bodyForEntryIn(entry, records);
  return record && isFeatureHidden(entry.id, record, policy) ? null : record;
}

export function bodyForEntry(entry: BodySourceEntry): BodyRecord | null {
  return visibleBodyForEntryIn(entry, BODIES, AI_WRITERS_DISPLAY_POLICY);
}

/**
 * True when the entry has a feature article that the switch keeps off the
 * site. Its page must not say a body is "queued" or "waiting": none is coming
 * while the switch is on.
 */
export function isFeatureWithheld(entry: BodySourceEntry): boolean {
  return bodyForEntryIn(entry, BODIES) !== null && bodyForEntry(entry) === null;
}

/**
 * "queued" promises the reader that a body is on its way. An entry without a
 * usable source excerpt is no longer enqueued at all, so claiming it is queued
 * would be false - and WORKER_HEALTH.bodyMergePendingIds can still carry such
 * an id from the last run before the change. Report summary-only for those.
 */
export function articleBodyState(
  entry: BodySourceEntry,
  body: BodyRecord | null,
  pendingIds: readonly string[] = [],
  waiting?: BodyWaitingFacts,
): ArticleBodyState {
  if (body) return "ready";
  if (!hasMeaningfulSourceSnippet(entry)) return "summary-only";
  if (pendingIds.includes(entry.id)) return "queued";
  return waiting && isWaitingForBody(entry, waiting) ? "waiting" : "summary-only";
}

/** What the page knows about the body queue, from the entry and index health. */
export interface BodyWaitingFacts {
  /** health.bodyQueueMode === "enabled": bodies are being generated at all. */
  queueEnabled: boolean;
  /**
   * The entry is one of the live index entries. The Publisher generates bodies
   * for those only; an article that has moved to the monthly archive keeps its
   * page but is never sent to generation again.
   */
  inLiveIndex: boolean;
  /** The entry has a generated summary in both languages (the body is written from them). */
  hasBilingualSummary: boolean;
  importance: number;
  evergreen?: boolean;
  /** publishedAt, or collectedAt when it is missing. */
  publishedAt: string;
  /** The clock of the data: index generatedAt. */
  now: string;
  /** health.bodyRetentionDays. */
  retentionDays: number;
  /** health.bodyBudgetEvictedIds: bodies the storage budget removed and keeps out. */
  budgetEvictedIds: readonly string[];
}

/**
 * "waiting" says a body has not been generated yet and the article is one the
 * Publisher will send to generation when its turn comes. It restates the
 * Publisher's own conditions (worker/src/body-queue.ts: needsBody,
 * isBodyRetentionEligible, the budget exclusion) from what the page has. The
 * Publisher also checks the summary against the source, which the page cannot;
 * on the data of 2026-12-26 the two disagree on 1 of 294 articles. The page
 * therefore names no time and no place in the queue. Anything unknown or
 * unparseable reads as not waiting, so the page never promises more than
 * "summary only".
 */
export function isWaitingForBody(entry: BodySourceEntry, facts: BodyWaitingFacts): boolean {
  if (!facts.queueEnabled || !facts.inLiveIndex || !facts.hasBilingualSummary) return false;
  if (!hasMeaningfulSourceSnippet(entry)) return false;
  if (facts.budgetEvictedIds.includes(entry.id)) return false;
  if (facts.evergreen === true || facts.importance >= 2) return true;
  const publishedMs = Date.parse(facts.publishedAt);
  const nowMs = Date.parse(facts.now);
  if (!Number.isFinite(publishedMs) || !Number.isFinite(nowMs) || !(facts.retentionDays > 0)) return false;
  return publishedMs >= nowMs - facts.retentionDays * 86_400_000;
}

/** True when the entry has a real, renderable, source-grounded body. */
export function hasRealBody(entry: BodySourceEntry): boolean {
  return bodyForEntry(entry) !== null;
}
