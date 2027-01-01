/**
 * worker/src/body-queue.ts
 *
 * Body job selection for the body-file architecture (LL-115). Mirrors
 * summary-queue.ts but simpler: a live entry is eligible for body generation
 * when it (a) already has a real bilingual SUMMARY (the body uses the summary as
 * context, and only publishable entries surface anywhere worth a long body) and
 * (b) does NOT yet have a real body in data/bodies.json.
 *
 * Selection mirrors the summary queue's fairness model (LL-076/LL-101):
 *   - the newest importance-3 entry collected in the last week first, then
 *   - reserve part of the cap for the NEWEST eligible entries, those of
 *     importance 2 and up from the last three days ahead of the others, then
 *   - fill the rest with a cap-sized round-robin window over the backlog.
 * More is looked up this way than one run may send (bodyEnqueueAllowance, eight
 * bodies at most in production). The misses go out in this order, so older
 * articles wait for as long as about eight new ones arrive every hour.
 *
 * Cloudflare-type-free so it can be unit-tested directly.
 */
import type { NormalizedEntry } from "../../harness/types.ts";
import { hasUsableBilingualSummary, hasUsableGroundedBilingualSummary } from "../../harness/pipeline/summary-quality.ts";
import { hasSufficientBodySourceGrounding } from "../../harness/pipeline/source-grounding.ts";
import { type BodyJob } from "./body-generate.ts";
import { roundRobinStart } from "./summary-queue.ts";

export interface BodyJobBatch {
  jobs: BodyJob[];
  eligibleCount: number;
  startIndex: number;
  drainEstimateHours: number;
}

export interface BodyJobSelectionOpts {
  nowMs?: number;
  publisherContractFingerprint?: string;
  excludeEntryIds?: ReadonlySet<string>;
}

export interface BodyPipelineSelection {
  pendingJobs: BodyJob[];
  candidateJobs: BodyJob[];
  lookupJobs: BodyJob[];
  eligibleCount: number;
  drainEstimateHours: number;
}

export const DEFAULT_BODY_RETENTION_DAYS = 30;

/**
 * How far back, and how many per run, importance-3 articles go ahead of newer
 * ones. The days are counted from `collectedAt` (the last run in which a
 * source listed the article), not from the publication date.
 */
const IMPORTANT_FIRST_DAYS = 7;
const IMPORTANT_FIRST_PER_RUN = 1;

/**
 * How long after publication an article of importance 2 and up goes ahead of
 * newer importance-1 ones in the newest-first slots. An article is listed only
 * once it has a body, so a slot decides who appears first. Measured 2026-12-31:
 * from 2026-12-29 21:32 UTC on, nine importance-1 bodies were made while 25 to
 * 74 importance-2 articles of the last three days waited for theirs.
 */
const FRESH_FIRST_DAYS = 3;

/**
 * Whether an importance-3 entry is inside the window of the priority slot.
 * By `collectedAt`: an article that sources still list a week after its
 * publication date, or that a source lists late, was passed over when the
 * window was counted from `publishedAt` (measured 2026-12-28 on data/index.json
 * and the four body shards: 10 importance-3 entries without a body, 0 of them
 * published and 9 collected in the last 7 days). An entry without a usable
 * `collectedAt` falls back to `publishedAt`.
 */
function isRecentlyCollectedImportant(
  entry: Pick<NormalizedEntry, "importance" | "publishedAt" | "collectedAt">,
  sinceMs: number,
): boolean {
  if ((entry.importance ?? 1) < 3) return false;
  return (dateMs(entry.collectedAt) || dateMs(entry.publishedAt)) >= sinceMs;
}

/** Parse an ISO timestamp to epoch ms, or 0 when missing/invalid. Exported so
 * bodies-budget.ts can rank entries by the same recency semantics used here
 * (publishedAt falling back to collectedAt). */
export function dateMs(value: string | null | undefined): number {
  if (!value) return 0;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : 0;
}

export function bodyJobForEntry(
  entry: NormalizedEntry,
  publisherContractFingerprint?: string,
): BodyJob {
  return {
    url: entry.url,
    publisherContractFingerprint,
    entry: {
      id: entry.id,
      url: entry.url,
      title: entry.title,
      titleJa: entry.titleJa,
      titleEn: entry.titleEn,
      summaryJa: entry.summaryJa,
      summaryEn: entry.summaryEn,
      contentSnippet: entry.contentSnippet,
      lang: entry.lang,
      category: entry.category,
      source: entry.source,
      sourceType: entry.sourceType,
      tags: entry.tags,
      publishedAt: entry.publishedAt,
    },
  };
}

/**
 * Long-form bodies are retained for durable knowledge, important items, and
 * recent articles. Older low-importance news remains fully usable through its
 * bilingual summary and original-source link without growing bodies.json
 * without bound.
 */
export function isBodyRetentionEligible(
  entry: Pick<NormalizedEntry, "evergreen" | "importance" | "publishedAt" | "collectedAt">,
  nowMs = Date.now(),
  retentionDays = DEFAULT_BODY_RETENTION_DAYS,
): boolean {
  if (entry.evergreen === true || (entry.importance ?? 1) >= 2) return true;
  const entryMs = dateMs(entry.publishedAt) || dateMs(entry.collectedAt);
  if (entryMs <= 0) return false;
  return entryMs >= nowMs - Math.max(1, retentionDays) * 86_400_000;
}

/**
 * An entry needs a body when it has a real summary (so it's publishable and the
 * body has context) but no real body yet. `bodiesPresent` is the set of entry
 * ids that already have a real body in data/bodies.json.
 */
export function needsBody(
  entry: Pick<
    NormalizedEntry,
    | "id"
    | "title"
    | "titleJa"
    | "titleEn"
    | "summaryJa"
    | "summaryEn"
    | "contentSnippet"
    | "source"
    | "sourceType"
    | "url"
    | "lang"
  >,
  bodiesPresent: ReadonlySet<string>,
): boolean {
  if (bodiesPresent.has(entry.id)) return false;
  // The body gate is stricter than the summary gate: a body needs the source
  // EXCERPT, not just a descriptive title (see
  // hasSufficientBodySourceGrounding). Without this the collector keeps
  // enqueueing entries that worker-body then rejects with "insufficient source
  // grounding", burning two retries each before the DLQ.
  return (
    hasSufficientBodySourceGrounding(entry) &&
    hasUsableGroundedBilingualSummary(entry, entry)
  );
}

export function selectBodyJobBatch(
  entries: readonly NormalizedEntry[],
  bodiesPresent: ReadonlySet<string>,
  cap: number,
  opts: BodyJobSelectionOpts = {},
): BodyJobBatch {
  const safeCap = Math.max(0, Math.floor(cap));
  const allEligible = entries.filter((entry) => needsBody(entry, bodiesPresent));
  const eligible = opts.excludeEntryIds?.size
    ? allEligible.filter((entry) => !opts.excludeEntryIds!.has(entry.id))
    : allEligible;
  if (eligible.length === 0 || safeCap === 0) {
    return {
      jobs: [],
      eligibleCount: allEligible.length,
      startIndex: 0,
      drainEstimateHours: safeCap > 0 ? Math.ceil(allEligible.length / safeCap) : 0,
    };
  }

  const jobs: BodyJob[] = [];
  const seen = new Set<string>();
  const pushJob = (entry: NormalizedEntry) => {
    if (seen.has(entry.url) || jobs.length >= safeCap) return;
    seen.add(entry.url);
    jobs.push(bodyJobForEntry(entry, opts.publisherContractFingerprint));
  };

  const byNewest = [...eligible].sort((a, b) => dateMs(b.publishedAt) - dateMs(a.publishedAt));

  // The newest importance-3 article collected in the last week goes first.
  // Only eight bodies at most go out per run (five when the figures below
  // were measured) and the misses are sent in this order, so without this an importance-3 article waits behind every newer
  // article of any importance (measured 2026-12-26: 5 of 12 from the last 7
  // days had a body). The order stays newest publication first, so an article
  // published this week still goes ahead of an older one that is still listed.
  // One per run: an article whose generation keeps failing comes back every
  // other run, and must not take more than this one slot with it. The slot is
  // one of the `safeCap` jobs, never an extra one.
  const importantSinceMs = (opts.nowMs ?? Date.now()) - IMPORTANT_FIRST_DAYS * 86_400_000;
  byNewest
    .filter((entry) => isRecentlyCollectedImportant(entry, importantSinceMs))
    .slice(0, IMPORTANT_FIRST_PER_RUN)
    .forEach(pushJob);

  // Reserve half the cap for the newest eligible entries, so that fresh articles
  // come first, then fill it with a round-robin window over the rest. Within
  // the half, fresh articles of importance 2 and up precede everything else;
  // the number of jobs stays the same.
  const freshSinceMs = (opts.nowMs ?? Date.now()) - FRESH_FIRST_DAYS * 86_400_000;
  const isFreshFirst = (entry: NormalizedEntry) =>
    (entry.importance ?? 1) >= 2 && dateMs(entry.publishedAt) >= freshSinceMs;
  const recentFirst = [
    ...byNewest.filter(isFreshFirst),
    ...byNewest.filter((entry) => !isFreshFirst(entry)),
  ];
  const recentSlots = Math.floor(safeCap / 2);
  if (recentSlots > 0) {
    let recentTaken = 0;
    for (const entry of recentFirst) {
      if (recentTaken >= recentSlots || jobs.length >= safeCap) break;
      const before = jobs.length;
      pushJob(entry);
      if (jobs.length > before) recentTaken += 1;
    }
  }

  const startIndex = roundRobinStart(opts.nowMs ?? Date.now(), eligible.length, safeCap);
  for (let i = 0; i < eligible.length && jobs.length < safeCap; i++) {
    pushJob(eligible[(startIndex + i) % eligible.length]!);
  }

  const drainEstimateHours = Math.ceil(allEligible.length / safeCap);
  return { jobs, eligibleCount: allEligible.length, startIndex, drainEstimateHours };
}

/**
 * What one body job costs, in summary jobs. It makes three model calls (JA, EN,
 * chat) with longer answers. Estimated from the character counts of the prompts
 * and published text of 458 bodies (2026-12-25): 5.3 on average, 5.8 at p90, 6.6
 * at most. Thinking tokens are not in it, because nothing records them.
 */
const BODY_JOB_COST_IN_SUMMARY_JOBS = 6;

/**
 * Summary and body jobs share one per-run allowance, counted in summary jobs.
 * Summary jobs keep priority and body jobs may use the unused part, so by the
 * estimate above a run with bodies costs no more than one full of summaries. The
 * KV write quota both consumers share (one write per job) stays covered too.
 * `summaryCooling` counts summary jobs that the retry cooldown kept out of the
 * Queue. They keep their slots, so that a skipped summary does not buy a body
 * instead.
 */
export function bodyEnqueueAllowance(
  totalCap: number,
  summaryEnqueued: number,
  configuredBodyCap: number,
  summaryCooling = 0,
): number {
  const safeTotal = Math.max(0, Math.floor(totalCap));
  const safeSummary =
    Math.max(0, Math.floor(summaryEnqueued)) + Math.max(0, Math.floor(summaryCooling));
  const safeBody = Math.max(0, Math.floor(configuredBodyCap));
  const unused = Math.max(0, safeTotal - safeSummary);
  return Math.min(safeBody, Math.floor(unused / BODY_JOB_COST_IN_SUMMARY_JOBS));
}

/** What one Publisher run that committed saw: when, how many wait, how many it merged. */
export interface BodyBacklogSample {
  at: string;
  backlog: number;
  merged: number;
}

/** How far back the samples reach; a day evens out the hours with few new articles. */
const BODY_BACKLOG_TREND_MS = 24 * 3_600_000;
const BODY_BACKLOG_TREND_MAX_SAMPLES = 48;

function isBodyBacklogSample(value: unknown): value is BodyBacklogSample {
  const sample = value as Partial<BodyBacklogSample> | null;
  return (
    typeof sample?.at === "string" &&
    Number.isFinite(Date.parse(sample.at)) &&
    Number.isSafeInteger(sample.backlog) && sample.backlog! >= 0 &&
    Number.isSafeInteger(sample.merged) && sample.merged! >= 0
  );
}

/**
 * The samples of the last day, ending with this run's. The site reads from
 * them how many articles newly came to wait for a body (web/src/lib/
 * queue-health.ts, bodyNetDrain): the waiting count alone does not show it,
 * because merged bodies lower it at the same time. `previous` comes from the
 * committed index and is not trusted: what is not a sample, is older than a
 * day or is not earlier than this run is left out.
 */
export function nextBodyBacklogTrend(
  previous: unknown,
  sample: BodyBacklogSample,
): BodyBacklogSample[] {
  const atMs = Date.parse(sample.at);
  const kept = (Array.isArray(previous) ? previous : [])
    .filter(isBodyBacklogSample)
    .filter((earlier) => {
      const earlierMs = Date.parse(earlier.at);
      return earlierMs < atMs && earlierMs >= atMs - BODY_BACKLOG_TREND_MS;
    })
    .map(({ at, backlog, merged }) => ({ at, backlog, merged }))
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  return [...kept, sample].slice(-BODY_BACKLOG_TREND_MAX_SAMPLES);
}

export interface BodyBoundExcerptPriorityOpts extends BodyPipelineSelectionOpts {
  /** BODY_LOOKUP_CAP — the same cap runBodyPipeline hands to selectBodyPipelineJobs. */
  lookupCap: number;
  /** health.bodyMergePendingIds from the previous run (already generated; not re-enqueued). */
  previousPendingIds: readonly string[];
  /** BODY_RETENTION_DAYS — the gate runBodyPipeline applies before any selection. */
  retentionDays?: number;
}

export interface BodyBoundExcerptPriority {
  /** entry id -> rank (0 = this run's body batch, 1 = unlockable); unranked = default lane order. */
  rank: Map<string, number>;
  /**
   * The body batch in selection order. runBodyPipeline must receive it as
   * preferredCandidateIds so the entries the lane enriched are the entries
   * that get enqueued — the batch is pinned, not re-predicted.
   */
  bodyBatchIds: string[];
  /** The same batch as jobs (for the caller's KV pre-lookup). */
  bodyBatchJobs: BodyJob[];
}

/**
 * Selects, before the article excerpt lane runs, the entries whose excerpt
 * must be rich NOW, so bodies are generated from article prose instead of the
 * 100-300 char feed description that pins the excerpt-proportional body band
 * at ~330 JA chars:
 *
 *   rank 0 — the body batch: selectBodyPipelineJobs on the pipeline's own
 *            inputs (retention-eligible entries, the committed bodies.json
 *            after pruneInvalidBodyRecords, previous pending ids, lookupCap,
 *            budget-evicted exclusions, one shared nowMs). The caller pins
 *            this batch into runBodyPipeline (preferredCandidateIds), so the
 *            enriched entries are the ones enqueued rather than a prediction
 *            that drifts with caps, windows or the lane's own enrichment.
 *            Pinned is not identical to enqueued: an entry whose body is
 *            already in KV is merged instead (the caller drops those from
 *            rank 0), and the per-run enqueue cap can still truncate the
 *            batch. health.excerptBodyBatchPinned / excerptBodyBatchEnqueued
 *            report both numbers.
 *   rank 1 — retention-eligible entries with a real bilingual summary but no
 *            body, whose feed excerpt fails hasSufficientBodySourceGrounding
 *            (too thin for a body); newest first. Enrichment is what can make
 *            them body-eligible. Checked with the summary-text gate
 *            (hasUsableBilingualSummary), not the source-grounded one: a thin
 *            excerpt is exactly what makes the grounded gate fail here.
 *
 * Entries outside body retention (they can never be enqueued), entries with a
 * body, previous-run pending ids and budget-evicted ids are not ranked.
 */
export function bodyBoundExcerptPriority(
  entries: readonly NormalizedEntry[],
  bodiesPresent: ReadonlySet<string>,
  opts: BodyBoundExcerptPriorityOpts,
): BodyBoundExcerptPriority {
  const { lookupCap, previousPendingIds, retentionDays = DEFAULT_BODY_RETENTION_DAYS, ...selectionOpts } = opts;
  const nowMs = selectionOpts.nowMs ?? Date.now();
  const retained = entries.filter((entry) => isBodyRetentionEligible(entry, nowMs, retentionDays));
  const selection = selectBodyPipelineJobs(retained, bodiesPresent, previousPendingIds, lookupCap, {
    ...selectionOpts,
    nowMs,
  });
  const rank = new Map<string, number>();
  const bodyBatchIds = selection.candidateJobs.map((job) => job.entry.id);
  for (const id of bodyBatchIds) rank.set(id, 0);
  const skip = new Set<string>([...previousPendingIds, ...(selectionOpts.excludeBudgetEvictedIds ?? [])]);
  const unlockable = retained
    .filter(
      (entry) =>
        !rank.has(entry.id) &&
        !bodiesPresent.has(entry.id) &&
        !skip.has(entry.id) &&
        hasUsableBilingualSummary(entry) &&
        !hasSufficientBodySourceGrounding(entry),
    )
    .sort((a, b) => dateMs(b.publishedAt) - dateMs(a.publishedAt));
  for (const entry of unlockable) rank.set(entry.id, 1);
  return { rank, bodyBatchIds, bodyBatchJobs: selection.candidateJobs };
}

export function bodyBacklogAfterMerge(eligibleCount: number, mergedCount: number): number {
  return Math.max(0, Math.floor(eligibleCount) - Math.max(0, Math.floor(mergedCount)));
}

export interface BodyPipelineSelectionOpts
  extends Omit<BodyJobSelectionOpts, "excludeEntryIds"> {
  /**
   * Entry ids the body-budget enforcer has been evicting
   * (health.bodyBudgetEvictedIds). Unlike previousPendingIds (a genuine
   * one-hop lookback), this is a PERSISTENT, carried-forward set: see
   * carryForwardBudgetEvictedIds() in bodies-budget.ts, which keeps an id
   * excluded across runs until it is no longer live/retention-eligible, has
   * a real body, or is promoted out of the lowest priority tier -- writing
   * back only "this run's fresh prunes" here would silently forget ids that
   * are still excluded and reintroduce the exact waste loop this option
   * exists to prevent (LL-411 follow-up).
   * Excluded from new-candidate selection so an entry that is deterministically
   * the lowest-priority record present does not get regenerated only to be
   * evicted again next run -- which would both waste Queue/LLM work and make
   * the Web "queued" state a repeating, never-resolving false promise.
   */
  excludeBudgetEvictedIds?: readonly string[];
  /**
   * Candidate ids to enqueue first, in order (the article excerpt lane's
   * body batch, bodyBoundExcerptPriority). Each must still pass needsBody and
   * not be pending/excluded; the round-robin window only fills what is left.
   */
  preferredCandidateIds?: readonly string[];
}

/**
 * Look up the jobs enqueued by the previous publisher run before selecting new
 * candidates. A previous miss receives one priority lookup only; it is excluded
 * from the current candidate window so it cannot consume both lookup slots.
 */
export function selectBodyPipelineJobs(
  entries: readonly NormalizedEntry[],
  bodiesPresent: ReadonlySet<string>,
  previousPendingIds: readonly string[],
  lookupCap: number,
  opts: BodyPipelineSelectionOpts = {},
): BodyPipelineSelection {
  const { excludeBudgetEvictedIds, preferredCandidateIds, ...jobOpts } = opts;
  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  const pendingJobs: BodyJob[] = [];
  const pendingIds = new Set<string>();
  const safeLookupCap = Math.max(0, Math.floor(lookupCap));
  for (const id of previousPendingIds) {
    if (pendingJobs.length >= safeLookupCap || pendingIds.has(id)) continue;
    const entry = byId.get(id);
    if (!entry || !needsBody(entry, bodiesPresent)) continue;
    pendingIds.add(id);
    pendingJobs.push(bodyJobForEntry(entry, jobOpts.publisherContractFingerprint));
  }

  const remainingCandidateCap = Math.max(0, safeLookupCap - pendingJobs.length);
  const excludeIds = new Set(pendingIds);
  for (const id of excludeBudgetEvictedIds ?? []) excludeIds.add(id);

  // Pinned candidates first: the article excerpt lane enriched exactly these
  // entries earlier in the run, so enqueueing them now is what turns the
  // richer excerpt into a longer body in the same run. Built from the current
  // entry objects (which carry the enriched contentSnippet), gated by
  // needsBody, and never duplicated by the round-robin fill.
  const preferredJobs: BodyJob[] = [];
  for (const id of preferredCandidateIds ?? []) {
    if (preferredJobs.length >= remainingCandidateCap || excludeIds.has(id)) continue;
    const entry = byId.get(id);
    if (!entry || !needsBody(entry, bodiesPresent)) continue;
    excludeIds.add(id);
    preferredJobs.push(bodyJobForEntry(entry, jobOpts.publisherContractFingerprint));
  }
  const candidates = selectBodyJobBatch(
    entries,
    bodiesPresent,
    Math.max(0, remainingCandidateCap - preferredJobs.length),
    {
      ...jobOpts,
      excludeEntryIds: excludeIds,
    },
  );
  const candidateJobs = [...preferredJobs, ...candidates.jobs];

  return {
    pendingJobs,
    candidateJobs,
    lookupJobs: [...pendingJobs, ...candidateJobs],
    eligibleCount: candidates.eligibleCount,
    // Drain estimate over the full candidate window, not the part left after
    // the pinned jobs (which would read 0 when the pin fills the window).
    drainEstimateHours:
      remainingCandidateCap > 0 ? Math.ceil(candidates.eligibleCount / remainingCandidateCap) : 0,
  };
}
