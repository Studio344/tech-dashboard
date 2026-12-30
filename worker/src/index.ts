/**
 * Shared publisher runtime executed by the GitHub Actions Node job.
 *
 * The runtime collects sources, normalizes and dedupes entries, prepares
 * deferred Queue/KV effects, and commits the related data artifacts through
 * an immutable-snapshot CAS. The deployed Cloudflare harness is only the
 * OIDC-authenticated Free-plan bridge and does not execute this module.
 */
import { listSources } from "../../harness/registry.ts";
import { mergeEntryEnrichment, withEstablishedIdentity } from "../../harness/pipeline/entry-merge.ts";
import { normalize, restampEntryFromSource } from "../../harness/pipeline/normalize.ts";
import {
  evaluateKeywordFilter,
  keywordFilterEntryFromNormalized,
} from "../../harness/pipeline/source-filter.ts";
import { applyTags, normalizeTags } from "../../harness/pipeline/tag.ts";
import { fillMissingTitleEnEntries } from "../../harness/pipeline/title-en.ts";
import {
  hasKnownProductBodyRecordConflict,
  normalizeKnownProductNames,
} from "../../harness/pipeline/product-name.ts";
import {
  VERBATIM_COVERAGE_RATIO,
  VERBATIM_SHINGLE_CHARS,
  hasUsableGroundedBilingualSummary,
  hasForeignScriptContamination,
} from "../../harness/pipeline/summary-quality.ts";
import {
  hasSufficientBodySourceGrounding,
  hasSufficientSourceGrounding,
} from "../../harness/pipeline/source-grounding.ts";
import { canonicalUrlKey } from "../../harness/pipeline/url.ts";
import { summarizeEditorialReadiness } from "../../harness/pipeline/editorial-readiness.ts";
import { detectEventBundles } from "../../harness/pipeline/event-bundles.ts";
import { applyDeterministicContentFallback } from "./content-fallback.ts";
import { indexSizeWarning, toPublishedIndexEntry } from "./index-payload.ts";
import { selectIndexEntries } from "./source-selection.ts";
import {
  DEFAULT_OG_BUDGET_PER_RUN,
  enrichOgImages,
  OG_CACHE_KEY,
  type OgCacheBlob,
} from "./og-image.ts";
import {
  buildSummaryQueueTelemetry,
  needsGeneratedContent,
  isSummaryFromOtherContract,
  isUsableSummaryCacheEntry,
  roundRobinStart,
  selectSummaryJobBatch,
  selectSummaryLookupEntries,
  type SummaryJob,
  type SummaryJobBatch,
} from "./summary-queue.ts";
import {
  countSummaryFailures,
  readSummaryFailures,
  SUMMARIZER_ISSUE_KEY,
  type SummaryFailureCounts,
} from "./summary-cooldown.ts";
import { BODY_ISSUE_KEY, countBodyFailures, type BodyFailureCounts } from "./body-failures.ts";
import {
  countFeatureOutcomes,
  FEATURE_OUTCOME_KEY,
  type FeatureOutcomeCounts,
} from "./feature-outcomes.ts";
import { type BodyJob } from "./body-generate.ts";
import { editorialStage2Request } from "./editorial-stage2.ts";
import {
  bodyEnqueueAllowance,
  bodyJobForEntry,
  DEFAULT_BODY_RETENTION_DAYS,
  isBodyRetentionEligible,
  needsBody,
  nextBodyBacklogTrend,
  selectBodyPipelineJobs,
  type BodyPipelineSelection,
  bodyBoundExcerptPriority,
  type BodyBoundExcerptPriority,
} from "./body-queue.ts";
import {
  DEFAULT_BODY_BUDGET_TARGET_BYTES,
  LEGACY_BODY_BUDGET_TARGET_BYTES,
  bodyBudgetTarget,
  carryForwardBudgetEvictedIds,
  enforceShardedBodiesBudget,
  serializedByteLength,
  serializedShardByteLengths,
} from "./bodies-budget.ts";
import { validateArticleChat } from "./article-chat.ts";
import {
  bodyCacheChatForPublisher,
  bodyCacheEntryMatchesPublisherContract,
  editorialCacheFieldsForMerge,
  getBodyCacheEntries,
  isGroundedBodyCacheEntry,
  type BodyCacheEntry,
} from "./body-cache.ts";
import {
  bodiesPresentSet,
  buildCanonicalBodyAliases,
  mapCanonicalBodyIds,
  mergeBodiesWithGuards,
  parseBodies,
  pruneInvalidBodyRecords,
  readBodyStorage,
  reconcileBodyIdentity,
  isRealBody,
  type BodiesPayload,
  type NewBody,
} from "./bodies-file.ts";
import {
  BODY_SHARD_PATHS,
  BODY_SHARD_TARGET_BYTES,
  BODY_TOTAL_TARGET_BYTES,
  LEGACY_BODY_PATH,
  assertBodyStorageMode,
  serializeBodyShards,
  type BodyStorageMode,
} from "../../web/src/lib/body-shards.ts";
import {
  assertBodyShardDigests,
  bodyShardDigests,
} from "../../web/src/lib/body-shard-integrity.ts";
import {
  cacheMetadataMatchesPublisherContract,
  getCacheEntriesWithLegacyFallback,
  putCacheEntry,
  type CacheEntry,
} from "./kv-cache.ts";
import {
  assertPublisherContractContent,
  DEPLOYED_PUBLISHER_FINGERPRINT,
  PUBLISHER_CONTRACT_PATH,
} from "./publisher-contract.ts";
import type {
  KeyValueBinding,
  QueueBatchBinding,
} from "./runtime-bindings.ts";
import {
  buildArchiveIndexFile,
  buildArchiveMonthFile,
  groupArchiveEntries,
  promoteEvictedEvergreenEntries,
  reconcileArchiveMonths,
  synchronizeArchiveTagsFromLive,
  type ArchiveIndexFile,
  type ArchiveMonthFile,
} from "../../harness/publishers/archive-core.ts";
import { buildStatsPayloadFromArtifacts } from "../../harness/publishers/stats-core.ts";
import type { StatsPayload } from "../../harness/publishers/stats-core.ts";
import type {
  NormalizedEntry,
  CollectorRunResult,
  SourceDefinition,
} from "../../harness/types.ts";

export interface GithubRepositoryEnv {
  GH_TOKEN: string;
  GITHUB_OWNER: string;
  GITHUB_REPO: string;
  GITHUB_BRANCH: string;
}

export interface PublisherEnv extends GithubRepositoryEnv {
  SUMMARY_CACHE: KeyValueBinding;
  COPILOT_PAT: string;
  SUMMARIZE_MODEL: string;
  SUMMARIZE_MAX_NEW: string;
  SUMMARIZE_TIMEOUT_MS?: string;
  SUMMARIZE_CONCURRENCY?: string;
  // Optional Queue producer for the split summarizer Worker (LL-037).
  SUMMARY_QUEUE?: QueueBatchBinding<SummaryJob>;
  ENABLE_SUMMARY_QUEUE?: string;
  ENQUEUE_MAX_NEW?: string;
  // Shared per-run Queue allowance, counted in summary jobs. Summary jobs have
  // priority and body jobs use the remaining capacity, so combined generation
  // cost and KV writes stay bounded (bodyEnqueueAllowance in body-queue.ts).
  ENRICHMENT_ENQUEUE_MAX_TOTAL?: string;
  // How long a URL that failed in the summarizer (retried or rejected) stays
  // out of the Queue, so that the same failure is not paid for on every cron.
  SUMMARY_RETRY_COOLDOWN_MS?: string;
  // Max number of fallback entries to look up in KV per run. Entries past the
  // cap count as KV misses, so it must cover every entry waiting for a summary
  // (production value and reasoning: scripts/run-publisher.ts, LL-508). URLs in
  // the retry cooldown that do not fit are looked up on top of it.
  KV_LOOKUP_CAP?: string;
  // Max number of og:image lookup pages to fetch per run
  // (default DEFAULT_OG_BUDGET_PER_RUN in worker/src/og-image.ts).
  OG_BUDGET_PER_RUN?: string;
  // Optional Queue producer for the body Worker (body-file Phase B, LL-115).
  // When ENABLE_BODY_QUEUE !== "1" the whole body pipeline is a no-op, so the
  // collector can deploy this code safely before the body queue + worker exist.
  BODY_QUEUE?: QueueBatchBinding<BodyJob>;
  ENABLE_BODY_QUEUE?: string;
  // Max body jobs to enqueue per cron (consumer writes one `b:` KV per job,
  // bounded by the shared KV daily write budget, LL-043). In production the
  // shared allowance above is tighter, so raising this alone changes nothing.
  BODY_ENQUEUE_MAX_NEW?: string;
  BODY_RETENTION_DAYS?: string;
  // Max current body candidates to inspect per run. Previous-run jobs receive
  // a separate bounded lookup so generated bodies are merged promptly.
  BODY_LOOKUP_CAP?: string;
  /** Bounded per-run KV lookups for the chat backfill lane (default 120). */
  CHAT_LOOKUP_CAP?: string;
  /**
   * Bounded per-run article page fetches that replace thin feed excerpts with
   * article prose (worker/src/article-excerpt.ts; default 40, 0 disables).
   */
  ARTICLE_FETCH_CAP?: string;
  // Total operational limit across four shards (max 18MB, each <=9MB).
  BODY_BUDGET_TARGET_BYTES?: string;
}

export interface PublisherCommitFile {
  path: string;
  content: string;
}

export type PublisherCommitSink = (
  env: GithubRepositoryEnv,
  message: string,
  files: PublisherCommitFile[],
  expectedParentSha: string,
) => Promise<string | null>;

export interface RunHarnessOptions {
  batchOverride?: number;
  commitFiles?: PublisherCommitSink;
}

const INDEX_LIMIT = 2000;
// Legacy single-blob key. Read-only fallback during the per-URL migration
// (LL-038). New writes go through worker/src/kv-cache.ts (per-URL keys).
const CACHE_KEY = "cache.v1";
const DEFAULT_SUMMARIZE_TIMEOUT_MS = 25_000;
const DEFAULT_SUMMARIZE_CONCURRENCY = 4;
const DEFAULT_SUMMARY_RETRY_COOLDOWN_MS = 2 * 60 * 60_000;
export const SOURCE_BATCHES = 6;
// Retry on Copilot timeout doubles subrequest cost without meaningfully
// raising success rate (sonnet long-form responses just need wall-time,
// not another attempt). Single attempt keeps us within the 1000-subrequest
// per-invocation budget. See LL-034.
const SUMMARIZE_ATTEMPTS = 1;

export function sourceBatchIndexAt(nowMs: number): number {
  return Math.floor(nowMs / 3600_000) % SOURCE_BATCHES;
}

// R-026 data commit throttle (site-owner approval 2026-12-24). Every data
// commit on main triggers one full Cloudflare Pages build, so the Publisher
// keeps running hourly but spaces its commits. These two constants are the
// single source of truth: do not make them overridable through a
// workflow_dispatch input, a repository variable, or an env binding. Both must
// stay below the Worker Health data/index.json warning threshold (360 min).
// Lengthening the quiet interval needs a new explicit approval.
export const DATA_COMMIT_MIN_INTERVAL_MS = 2 * 60 * 60_000;
export const DATA_COMMIT_QUIET_INTERVAL_MS = 3 * 60 * 60_000;

export type DataCommitDecision =
  | "commit"
  | "no-changes"
  | "defer-min-interval"
  | "defer-no-new-entries";

/**
 * Decide whether this run may put its data on main. The interval is measured
 * from the previous data commit (the baseline data/index.json generatedAt) to
 * the generatedAt this run would commit.
 *
 *   - under 2h: never commit, even with new entries;
 *   - 2h or more with at least one entry URL the baseline does not have: commit;
 *   - no new entry: commit only at 3h or more, and only when something differs.
 *
 * A baseline without a usable timestamp (or one in the future) cannot be
 * throttled against, so such a run commits rather than deferring forever.
 * A deferred run must take the same zero-file path as "no-changes"; the next
 * run recomputes the withheld difference from the main baseline.
 */
export function decideDataCommit(input: {
  baselineGeneratedAtMs: number;
  nowMs: number;
  hasDataChanges: boolean;
  newEntryCount: number;
}): DataCommitDecision {
  if (!input.hasDataChanges) return "no-changes";
  const elapsedMs = input.nowMs - input.baselineGeneratedAtMs;
  if (!Number.isFinite(elapsedMs) || elapsedMs < 0) return "commit";
  if (elapsedMs < DATA_COMMIT_MIN_INTERVAL_MS) return "defer-min-interval";
  if (input.newEntryCount > 0) return "commit";
  return elapsedMs >= DATA_COMMIT_QUIET_INTERVAL_MS ? "commit" : "defer-no-new-entries";
}

/**
 * Source batches this run must collect. A run whose commit is deferred leaves
 * nothing on main, and the hourly rotation would not return to its batch for
 * six hours, so every run re-collects the batches of all hourly slots since
 * the previous data commit in addition to its own. Without this the throttle
 * would hold back whole source groups instead of only delaying a commit.
 *
 * `baselineBatchIndex` is the zero-based batch the baseline run reported; when
 * it matches the slot of the baseline generatedAt, that slot is already on
 * main and collection resumes from the following one. The result is ordered
 * oldest slot first and always ends with the natural batch of `nowMs`.
 */
export function sourceBatchIndexesSinceBaseline(input: {
  baselineGeneratedAtMs: number;
  baselineBatchIndex: number | null;
  nowMs: number;
}): number[] {
  const nowSlot = Math.floor(input.nowMs / 3600_000);
  const natural = nowSlot % SOURCE_BATCHES;
  if (!Number.isFinite(input.baselineGeneratedAtMs)) return [natural];
  let firstSlot = Math.floor(input.baselineGeneratedAtMs / 3600_000);
  if (input.baselineBatchIndex === firstSlot % SOURCE_BATCHES) firstSlot += 1;
  if (firstSlot > nowSlot) return [natural];
  if (nowSlot - firstSlot + 1 >= SOURCE_BATCHES) {
    return Array.from(
      { length: SOURCE_BATCHES },
      (_, offset) => (natural + 1 + offset) % SOURCE_BATCHES,
    );
  }
  const batches: number[] = [];
  for (let slot = firstSlot; slot <= nowSlot; slot++) batches.push(slot % SOURCE_BATCHES);
  return batches;
}

export function assertSafePublisherEntryCount(
  existingCount: number,
  finalCount: number,
): void {
  if (existingCount > 20 && finalCount < existingCount / 2) {
    throw new Error(
      `aborting publish: finalEntries (${finalCount}) collapsed from prior ${existingCount}; refusing to wipe data/index.json`,
    );
  }
}

/** Return epoch ms for sorting; nulls sort to end in descending order. */
function dateMs(iso: string | null): number {
  return iso ? new Date(iso).getTime() : -Infinity;
}

function entryUrlKey(entry: NormalizedEntry): string {
  return canonicalUrlKey(entry.url) ?? entry.url;
}

function preferEntry(current: NormalizedEntry | undefined, candidate: NormalizedEntry): NormalizedEntry {
  if (!current) return candidate;

  let preferred: NormalizedEntry;
  let fallback: NormalizedEntry;

  const candidateCollected = dateMs(candidate.collectedAt);
  const currentCollected = dateMs(current.collectedAt);
  if (candidateCollected !== currentCollected) {
    preferred = candidateCollected > currentCollected ? candidate : current;
    fallback = preferred === candidate ? current : candidate;
    return mergeEntryEnrichment(preferred, fallback);
  }

  if (candidate.importance !== current.importance) {
    preferred = candidate.importance > current.importance ? candidate : current;
    fallback = preferred === candidate ? current : candidate;
    return mergeEntryEnrichment(preferred, fallback);
  }

  preferred = dateMs(candidate.publishedAt) >= dateMs(current.publishedAt) ? candidate : current;
  fallback = preferred === candidate ? current : candidate;
  return mergeEntryEnrichment(preferred, fallback);
}

/**
 * The newer row supplies the content, but the row already in the map (the
 * published prior entry, or the first source collected this run) keeps its id
 * and source so /e/<id>/ stays put when two sources carry the same URL
 * (withEstablishedIdentity). The source-owned fields are then re-derived from
 * the kept source, exactly as the next run's prior restamp would, so the row
 * passes the data-schema category/filter gate for the source it now names.
 * If the kept source's filter rejects the new text, the row belongs to the
 * winning source after all and keeps that source's id (the previous
 * behaviour).
 */
function setPreferredEntry(
  byUrl: Map<string, NormalizedEntry>,
  entry: NormalizedEntry,
  sourceDefMap: ReadonlyMap<string, SourceDefinition>,
  referenceAt: string,
): void {
  const key = entryUrlKey(entry);
  const established = byUrl.get(key);
  const merged = preferEntry(established, entry);
  if (!established || merged.id === established.id) {
    byUrl.set(key, merged);
    return;
  }
  const kept = applyCurrentSourceRules(
    withEstablishedIdentity(merged, established),
    sourceDefMap.get(established.source),
    referenceAt,
  );
  byUrl.set(key, kept ?? merged);
}

/**
 * The URLs that failed in the summarizer within `cooldownMs`, kept out of this
 * run's enqueue. "retry" is a job handed back to the Queue, which redelivers it
 * or moves it to the DLQ; "rejected" is a job the summarizer acked because the
 * validators refused its summary, which only this publisher can enqueue again.
 */
export function recentRetryCooldownUrls(
  issue: unknown,
  nowMs: number,
  cooldownMs: number,
): Set<string> {
  if (cooldownMs <= 0) return new Set();
  return new Set(readSummaryFailures(issue, nowMs, cooldownMs).map(({ url }) => url));
}

/**
 * One read of the summarizer's failure marker: the URLs to keep out of this
 * run's enqueue, and the failure counts for `health.summaryFailures`. The
 * counts are null when the marker could not be read: unknown is not zero.
 */
async function readSummaryFailureMarker(
  env: PublisherEnv,
): Promise<{ cooldownUrls: Set<string>; failures: SummaryFailureCounts | null }> {
  const cooldownMs = Number(env.SUMMARY_RETRY_COOLDOWN_MS ?? DEFAULT_SUMMARY_RETRY_COOLDOWN_MS);
  try {
    const issue = await env.SUMMARY_CACHE.get<unknown>(SUMMARIZER_ISSUE_KEY, "json");
    const nowMs = Date.now();
    return {
      cooldownUrls: recentRetryCooldownUrls(issue, nowMs, Number.isFinite(cooldownMs) ? cooldownMs : 0),
      failures: countSummaryFailures(issue, nowMs),
    };
  } catch (err) {
    console.warn(`[worker] summarizer retry cooldown read failed: ${err}`);
    return { cooldownUrls: new Set(), failures: null };
  }
}

/**
 * How editorial stage 2 ended in the body jobs of the last seven days, per
 * reason, for `health.featureOutcomes`: why an importance-3 article got the
 * standard format instead of a feature is otherwise only in Workers Logs. One
 * KV read a run. Null when the record could not be read: unknown is not zero.
 */
async function readFeatureOutcomeCounts(env: PublisherEnv): Promise<FeatureOutcomeCounts | null> {
  try {
    const record = await env.SUMMARY_CACHE.get<unknown>(FEATURE_OUTCOME_KEY, "json");
    return countFeatureOutcomes(record, Date.now());
  } catch (err) {
    console.warn(`[worker] feature outcome record read failed: ${err}`);
    return null;
  }
}

/**
 * The body consumer's failure counts for `health.bodyFailures`, the body-side
 * twin of `health.summaryFailures`: a rejected body job is acked, so nothing
 * else says how many there are. One KV read a run. Null when the marker could
 * not be read: unknown is not zero.
 */
async function readBodyFailureCounts(env: PublisherEnv): Promise<BodyFailureCounts | null> {
  try {
    const issue = await env.SUMMARY_CACHE.get<unknown>(BODY_ISSUE_KEY, "json");
    return countBodyFailures(issue, Date.now());
  } catch (err) {
    console.warn(`[worker] body failure marker read failed: ${err}`);
    return null;
  }
}

function entryPassesCurrentSourceFilter(
  entry: NormalizedEntry,
  sourceDef: SourceDefinition | undefined,
): boolean {
  if (!sourceDef) return true;
  return evaluateKeywordFilter(keywordFilterEntryFromNormalized(entry), sourceDef, {
    allowLossyMissingInclude: true,
  }).keep;
}

export function applyCurrentSourceRules(
  entry: NormalizedEntry,
  sourceDef: SourceDefinition | undefined,
  referenceAt: string,
): NormalizedEntry | null {
  if (!sourceDef) return entry;
  const restamped = applyTags(restampEntryFromSource(entry, sourceDef, referenceAt));
  return entryPassesCurrentSourceFilter(restamped, sourceDef) ? restamped : null;
}

export function mergeFreshAndPriorEntries(
  fresh: readonly NormalizedEntry[],
  priorEntries: readonly NormalizedEntry[],
  sourceDefMap: ReadonlyMap<string, SourceDefinition>,
  referenceAt: string,
): { entries: NormalizedEntry[]; filteredPriorCount: number } {
  const filteredPrior = priorEntries
    .map((entry) => applyCurrentSourceRules(entry, sourceDefMap.get(entry.source), referenceAt))
    .filter((entry): entry is NormalizedEntry => entry !== null);
  const byUrl = new Map<string, NormalizedEntry>();
  for (const entry of filteredPrior) setPreferredEntry(byUrl, entry, sourceDefMap, referenceAt);
  for (const entry of fresh) setPreferredEntry(byUrl, entry, sourceDefMap, referenceAt);
  return {
    entries: [...byUrl.values()],
    filteredPriorCount: priorEntries.length - filteredPrior.length,
  };
}
const COPILOT_ENDPOINT = "https://api.githubcopilot.com/chat/completions";
const COPILOT_HEADERS = {
  "copilot-integration-id": "vscode-chat",
  "editor-version": "vscode/1.95.0",
  "editor-plugin-version": "copilot-chat/0.22.0",
  "openai-intent": "conversation-panel",
  "user-agent": "GitHubCopilotChat/0.22.0",
} as const;

export interface FileChange {
  path: string;
  content: string;
}

// ---------- GitHub Contents API helpers --------------------------------------

// A bare fetch() has no timeout. If GitHub (api.github.com / raw.githubusercontent.com)
// stalls, the request hangs until Cloudflare kills the whole invocation *without
// a catchable error* — so scheduled()'s catch never runs, no failure heartbeat is
// written, and the last "pre-publish" heartbeat goes stale, tripping the
// "cron appears stuck after pre-publish heartbeat" health alert (LL-111). Bound
// every GitHub call with an AbortController so a hang throws instead, letting the
// run fail cleanly (error heartbeat) and the next cron retry. The collectors
// already do this (rss/anthropic use an 8s timeout); the GitHub helpers did not.
const GITHUB_FETCH_TIMEOUT_MS = 15_000;
const GITHUB_FETCH_RETRIES = 2;

export async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs: number,
  label: string,
  fetchImpl: typeof fetch = fetch,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetchImpl(url, { ...init, signal: controller.signal });
  } catch (err) {
    if (controller.signal.aborted) {
      throw new Error(`${label} timeout after ${timeoutMs}ms`);
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

interface GhFetchOptions {
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  retries?: number;
  backoffMs?: (attempt: number) => number;
}

// GitHub fetch with timeout + retry on transient failures: a request that never
// got a response (timeout / network error) or a 429/5xx server error is retried.
// 4xx (incl. 404) is returned to the caller unretried because it is deterministic
// (auth, not-found). Retrying the Git Data API calls in ghCommitFiles is safe:
// blobs/trees are content-addressed, an orphaned commit is GC'd, and a ref PATCH
// to an already-applied sha is a no-op. This absorbs transient GitHub blips inside
// the same cron so they never produce an error heartbeat (no health flapping),
// while a persistent outage still throws once the retries are exhausted.
export async function ghFetch(
  url: string,
  init: RequestInit,
  label: string,
  options: GhFetchOptions = {},
): Promise<Response> {
  const timeoutMs = options.timeoutMs ?? GITHUB_FETCH_TIMEOUT_MS;
  const retries = options.retries ?? GITHUB_FETCH_RETRIES;
  const backoffMs = options.backoffMs ?? ((attempt) => attempt * 750);
  let lastErr: unknown;
  for (let attempt = 0; attempt <= retries; attempt++) {
    if (attempt > 0) await delayMs(backoffMs(attempt));
    try {
      const res = await fetchWithTimeout(url, init, timeoutMs, label, options.fetchImpl);
      if ((res.status === 429 || res.status >= 500) && attempt < retries) {
        lastErr = new Error(`${label} ${res.status}`);
        continue;
      }
      return res;
    } catch (err) {
      lastErr = err;
      if (attempt >= retries) throw err;
    }
  }
  throw lastErr ?? new Error(`${label} failed after ${retries} retries`);
}

async function ghGetFile(
  env: GithubRepositoryEnv,
  path: string,
  ref = env.GITHUB_BRANCH,
): Promise<{ content: string; sha: string } | null> {
  const url = `https://api.github.com/repos/${env.GITHUB_OWNER}/${env.GITHUB_REPO}/contents/${path}?ref=${encodeURIComponent(ref)}`;
  const res = await ghFetch(
    url,
    {
      headers: {
        authorization: `Bearer ${env.GH_TOKEN}`,
        accept: "application/vnd.github+json",
        "user-agent": "tech-dashboard-worker",
      },
    },
    `gh get ${path}`,
  );
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`gh get ${path} ${res.status}: ${await res.text()}`);
  const body = (await res.json()) as { content: string; sha: string; encoding: string };
  const content =
    body.encoding === "base64"
      ? new TextDecoder().decode(
          Uint8Array.from(atob(body.content.replace(/\n/g, "")), (c) => c.charCodeAt(0)),
        )
      : body.content;
  return { content, sha: body.sha };
}

async function verifyRepositoryPublisherContract(
  env: GithubRepositoryEnv,
  ref = env.GITHUB_BRANCH,
): Promise<string> {
  const contractFile = await ghGetFile(env, PUBLISHER_CONTRACT_PATH, ref);
  if (!contractFile) {
    throw new Error(`repository publisher contract is missing at ${ref}: ${PUBLISHER_CONTRACT_PATH}`);
  }
  return assertPublisherContractContent(contractFile.content);
}

// Raw baseline reads get a longer transient retry window than other GitHub
// calls. ghFetch's default (3 attempts over ~2.25s of backoff) was not
// enough for raw.githubusercontent.com `503 Backend.max_conn` bursts: the
// Publisher failed on data/archive/2026-07.json (2026-12-25 run
// 51727411793), data/archive/2024-06.json (2026-12-26 run 51947957011) and
// data/index.json (2026-12-26 run 51952110965), then succeeded on the next
// run each time. Five attempts over 32s of backoff ride out such a burst
// inside the same run; a 503 that persists through every attempt is still
// returned to the caller below and thrown as before, and 404 still means
// "absent" without retrying. Only this idempotent GET gets the longer
// window; writes keep the default.
export const GH_RAW_RETRY_DELAYS_MS = [2_000, 5_000, 10_000, 15_000] as const;

// Read a file from raw.githubusercontent.com (public repo, no auth, no
// redirect). Baseline reads pass an immutable commit SHA so the CDN cannot
// return an older branch snapshot while the final commit adopts a newer parent.
// This is cheaper in subrequest cost than the Contents API for large data files.
export async function ghGetFileRaw(
  env: GithubRepositoryEnv,
  path: string,
  ref: string,
  options: GhFetchOptions = {},
): Promise<{ content: string } | null> {
  const url = `https://raw.githubusercontent.com/${env.GITHUB_OWNER}/${env.GITHUB_REPO}/${ref}/${path}`;
  const res = await ghFetch(
    url,
    {
      headers: {
        "user-agent": "tech-dashboard-worker",
        "cache-control": "no-cache",
      },
    },
    `gh raw ${path}`,
    {
      ...options,
      retries: options.retries ?? GH_RAW_RETRY_DELAYS_MS.length,
      backoffMs:
        options.backoffMs ??
        ((attempt) =>
          GH_RAW_RETRY_DELAYS_MS[attempt - 1] ??
          GH_RAW_RETRY_DELAYS_MS[GH_RAW_RETRY_DELAYS_MS.length - 1]),
    },
  );
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`gh raw ${path} ${res.status}: ${await res.text()}`);
  return { content: await res.text() };
}

async function ghJson<T>(
  env: GithubRepositoryEnv,
  path: string,
  init?: RequestInit,
): Promise<T> {
  const url = `https://api.github.com/repos/${env.GITHUB_OWNER}/${env.GITHUB_REPO}${path}`;
  const res = await ghFetch(
    url,
    {
      ...init,
      headers: {
        authorization: `Bearer ${env.GH_TOKEN}`,
        accept: "application/vnd.github+json",
        "content-type": "application/json",
        "user-agent": "tech-dashboard-worker",
        ...(init?.headers ?? {}),
      },
    },
    `gh ${init?.method ?? "GET"} ${path}`,
  );
  if (!res.ok) throw new Error(`gh ${init?.method ?? "GET"} ${path} ${res.status}: ${await res.text()}`);
  return (await res.json()) as T;
}

export async function getRepositoryBranchHeadSha(
  env: GithubRepositoryEnv,
): Promise<string> {
  const ref = await ghJson<{ object?: { sha?: unknown } }>(
    env,
    `/git/ref/heads/${env.GITHUB_BRANCH}`,
  );
  const sha = ref.object?.sha;
  if (typeof sha !== "string" || sha.length === 0) {
    throw new Error(`repository branch ${env.GITHUB_BRANCH} returned an invalid head SHA`);
  }
  return sha;
}

export async function ghCommitFiles(
  env: GithubRepositoryEnv,
  message: string,
  changes: readonly FileChange[],
  expectedParentSha: string,
): Promise<string | null> {
  const headSha = await getRepositoryBranchHeadSha(env);
  if (headSha !== expectedParentSha) {
    throw new Error(
      `publisher snapshot changed: expected parent ${expectedParentSha}, found ${headSha}; refusing to publish stale data`,
    );
  }
  // Collection can span a main-branch merge. Re-check the marker at the exact
  // commit this data commit will parent so an obsolete runtime cannot publish
  // on top of a newer contract after passing only the start-of-run guard.
  await verifyRepositoryPublisherContract(env, headSha);
  if (changes.length === 0) return null;

  const headCommit = await ghJson<{ tree: { sha: string } }>(env, `/git/commits/${headSha}`);
  const tree = await ghJson<{ sha: string }>(env, "/git/trees", {
    method: "POST",
    body: JSON.stringify({
      base_tree: headCommit.tree.sha,
      tree: changes.map((change) => ({
        path: change.path,
        mode: "100644",
        type: "blob",
        content: change.content,
      })),
    }),
  });
  const commit = await ghJson<{ sha: string }>(env, "/git/commits", {
    method: "POST",
    body: JSON.stringify({
      message,
      tree: tree.sha,
      parents: [headSha],
      committer: {
        name: "tech-dashboard-worker",
        email: "bot@users.noreply.github.com",
      },
    }),
  });
  await ghJson(env, `/git/refs/heads/${env.GITHUB_BRANCH}`, {
    method: "PATCH",
    body: JSON.stringify({ sha: commit.sha, force: false }),
  });
  return commit.sha;
}

function stripGeneratedAt(json: string): string {
  return json.replace(/"generatedAt":\s*"[^"]+",?\n?/, "");
}

export function jsonContentDiffers(
  existingContent: string,
  nextContent: string,
  options: { ignoreGeneratedAt?: boolean } = {},
): boolean {
  const ignoreGeneratedAt = options.ignoreGeneratedAt ?? true;
  const existingComparable = ignoreGeneratedAt ? stripGeneratedAt(existingContent) : existingContent;
  const nextComparable = ignoreGeneratedAt ? stripGeneratedAt(nextContent) : nextContent;
  return existingComparable !== nextComparable;
}

export function shouldIgnoreGeneratedAtForPath(path: string): boolean {
  return path !== "data/archive/_index.json" && path !== "data/stats.json";
}

function stringifyJson(value: unknown): string {
  return JSON.stringify(value, null, 2) + "\n";
}

function parseJson<T>(path: string, content: string): T | null {
  try {
    return JSON.parse(content) as T;
  } catch (error) {
    console.warn(`[worker] invalid json ${path}: ${error}`);
    return null;
  }
}

export function parseBaselineJson<T>(
  path: string,
  file: { content: string } | null,
): T | null {
  if (!file) return null;
  try {
    return JSON.parse(file.content) as T;
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(`refusing to publish with invalid baseline ${path}: ${reason}`);
  }
}

export function assertHistoryBaselinePair(
  archiveIndexFile: { content: string } | null,
  statsFile: { content: string } | null,
): void {
  if (Boolean(archiveIndexFile) === Boolean(statsFile)) return;

  const missingPath = archiveIndexFile ? "data/stats.json" : "data/archive/_index.json";
  throw new Error(`refusing to publish: history baseline pair is incomplete; ${missingPath} is missing`);
}

function isJsonObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function assertArchiveIndexBaseline(
  value: unknown,
): asserts value is ArchiveIndexFile {
  const path = "data/archive/_index.json";
  if (!isJsonObject(value)) {
    throw new Error(`refusing to publish with invalid baseline ${path}: expected an object`);
  }
  if (typeof value.generatedAt !== "string" || value.generatedAt.length === 0) {
    throw new Error(`refusing to publish with invalid baseline ${path}: generatedAt must be a string`);
  }
  if (!Array.isArray(value.months) || !value.months.every((month) => typeof month === "string")) {
    throw new Error(`refusing to publish with invalid baseline ${path}: months must be a string array`);
  }
  if (!isJsonObject(value.perMonth)) {
    throw new Error(`refusing to publish with invalid baseline ${path}: perMonth must be an object`);
  }
  if (!Number.isInteger(value.totalEntries) || (value.totalEntries as number) < 0) {
    throw new Error(`refusing to publish with invalid baseline ${path}: totalEntries must be a non-negative integer`);
  }

  const monthPattern = /^\d{4}-\d{2}$/;
  const months = value.months as string[];
  const perMonth = value.perMonth as Record<string, unknown>;
  const indexedMonths = Object.keys(perMonth);
  if (
    months.some((month) => !monthPattern.test(month))
    || indexedMonths.some((month) => !monthPattern.test(month))
    || new Set(months).size !== months.length
  ) {
    throw new Error(`refusing to publish with invalid baseline ${path}: month keys must be unique YYYY-MM values`);
  }

  let totalEntries = 0;
  for (const month of indexedMonths) {
    const count = perMonth[month];
    if (!Number.isInteger(count) || (count as number) < 0) {
      throw new Error(`refusing to publish with invalid baseline ${path}: perMonth.${month} must be a non-negative integer`);
    }
    totalEntries += count as number;
  }

  const listed = [...months].sort();
  const counted = [...indexedMonths].sort();
  if (JSON.stringify(listed) !== JSON.stringify(counted)) {
    throw new Error(`refusing to publish with invalid baseline ${path}: months and perMonth keys must match`);
  }
  if (value.totalEntries !== totalEntries) {
    throw new Error(
      `refusing to publish with invalid baseline ${path}: totalEntries ${value.totalEntries} does not match perMonth total ${totalEntries}`,
    );
  }
}

export function parseArchiveIndexBaseline(
  file: { content: string } | null,
): ArchiveIndexFile | null {
  if (!file) return null;
  const value = parseBaselineJson<unknown>("data/archive/_index.json", file);
  assertArchiveIndexBaseline(value);
  return value;
}

export function assertArchiveMonthBaseline(
  month: string,
  archiveIndex: Pick<ArchiveIndexFile, "perMonth"> | null,
  existingFile: { content: string } | null,
): ArchiveMonthFile | null {
  const path = `data/archive/${month}.json`;
  const isIndexed = Object.hasOwn(archiveIndex?.perMonth ?? {}, month);
  const indexedCount = archiveIndex?.perMonth?.[month] ?? 0;
  if (isIndexed && !existingFile) {
    throw new Error(
      `refusing to publish: archive index records ${indexedCount} entries for ${month}, but ${path} is missing`,
    );
  }
  if (!existingFile) return null;

  const value = parseBaselineJson<unknown>(path, existingFile);
  if (!isJsonObject(value)) {
    throw new Error(`refusing to publish with invalid baseline ${path}: expected an object`);
  }
  if (typeof value.generatedAt !== "string" || value.generatedAt.length === 0) {
    throw new Error(`refusing to publish with invalid baseline ${path}: generatedAt must be a string`);
  }
  if (value.month !== month) {
    throw new Error(`refusing to publish with invalid baseline ${path}: month must equal ${month}`);
  }
  if (!Number.isInteger(value.count) || (value.count as number) < 0) {
    throw new Error(`refusing to publish with invalid baseline ${path}: count must be a non-negative integer`);
  }
  if (!Array.isArray(value.entries)) {
    throw new Error(`refusing to publish with invalid baseline ${path}: entries must be an array`);
  }
  if (value.count !== value.entries.length) {
    throw new Error(
      `refusing to publish with invalid baseline ${path}: count ${value.count} does not match entries length ${value.entries.length}`,
    );
  }
  if (isIndexed && indexedCount !== value.count) {
    throw new Error(
      `refusing to publish with invalid baseline ${path}: archive index count ${indexedCount} does not match month count ${value.count}`,
    );
  }

  return value as unknown as ArchiveMonthFile;
}

async function ghJsonChangeIfChanged(
  env: PublisherEnv,
  path: string,
  payload: unknown,
  existing: { content: string; sha?: string } | null,
): Promise<FileChange | null> {
  const content = stringifyJson(payload);
  if (
    existing &&
    !jsonContentDiffers(existing.content, content, {
      ignoreGeneratedAt: shouldIgnoreGeneratedAtForPath(path),
    })
  ) {
    return null;
  }
  return { path, content };
}

function entriesEqual(
  existingPayload: { entries?: NormalizedEntry[] } | null,
  nextEntries: readonly NormalizedEntry[],
): boolean {
  return JSON.stringify(existingPayload?.entries ?? []) === JSON.stringify(nextEntries);
}

export function selectArchiveUpdateEntries(
  existingPayload: { entries?: NormalizedEntry[] } | null,
  nextEntries: readonly NormalizedEntry[],
): NormalizedEntry[] {
  if (!existingPayload?.entries) return [...nextEntries];
  const existingByUrl = new Map(
    existingPayload.entries.map((entry) => [canonicalUrlKey(entry.url) ?? entry.url ?? entry.id, entry]),
  );
  return nextEntries.filter((entry) => {
    // Evergreen rows are always carried into the archive, even when the live
    // entry is byte-identical to last run. The change filter is an efficiency
    // optimisation built on "an unchanged entry's archive row is already
    // correct", which does not hold for evergreen: the row must own current
    // summaries before the caps evict the entry (promoteEvictedEvergreenEntries
    // can only flip the tier, it cannot invent a summary), and a stable entry
    // never changes, so it would never get another chance to supply them.
    if (entry.evergreen) return true;
    const key = canonicalUrlKey(entry.url) ?? entry.url ?? entry.id;
    return JSON.stringify(existingByUrl.get(key)) !== JSON.stringify(entry);
  });
}

export function selectArchiveInspectionMonths(
  archiveIndex: Pick<ArchiveIndexFile, "months" | "perMonth"> | null,
  incomingMonths: Iterable<string>,
): string[] {
  const months = new Set(incomingMonths);
  if (archiveIndex) {
    for (const month of archiveIndex.months ?? []) months.add(month);
    for (const month of Object.keys(archiveIndex.perMonth ?? {})) months.add(month);
  }
  return [...months].filter((month) => /^\d{4}-\d{2}$/.test(month)).sort();
}

function delayMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function publishHistoryFiles(
  env: PublisherEnv,
  archiveInputEntries: readonly NormalizedEntry[],
  liveEntries: readonly NormalizedEntry[],
  generatedAt: string,
  baselineRef: string,
): Promise<{
  archiveMonthsTouched: number;
  archiveFilesChanged: number;
  archiveIndexChanged: boolean;
  statsChanged: boolean;
  entriesArchived: number;
  entriesDropped: number;
  changes: FileChange[];
}> {
  // includeHot: true keeps current-month hot entries in the monthly archive
  // so byDay stats remain stable even after entries get evicted from the live
  // index by PER_SOURCE_CAP or age into `dropped`.
  const archiveIndexPath = "data/archive/_index.json";
  const statsPath = "data/stats.json";

  // Read archive _index + existing stats in parallel from the captured
  // baseline. The immutable SHA keeps Contents API and raw CDN reads coherent.
  const [archiveIndexFile, existingStatsRaw] = await Promise.all([
    ghGetFile(env, archiveIndexPath, baselineRef),
    ghGetFileRaw(env, statsPath, baselineRef),
  ]);
  assertHistoryBaselinePair(archiveIndexFile, existingStatsRaw);
  const archiveIndex = parseArchiveIndexBaseline(archiveIndexFile);
  const existingStats = parseBaselineJson<StatsPayload>(statsPath, existingStatsRaw);

  // A missing baseline requires one full bootstrap. Normal runs merge only
  // entries whose published index representation changed.
  const entriesToMerge = archiveIndex && existingStats ? archiveInputEntries : liveEntries;
  const { byMonth, stats } = groupArchiveEntries(entriesToMerge, { includeHot: true });

  // The Node publisher reads every archive month from the immutable baseline.
  // This keeps tag synchronization exact and lets stats rebuild from the final
  // live + archive corpus instead of inheriting drift from an old stats file.
  const inspectionMonths = selectArchiveInspectionMonths(archiveIndex, byMonth.keys());
  const existingInspectionFiles = await Promise.all(
    inspectionMonths.map((month) =>
      ghGetFileRaw(env, `data/archive/${month}.json`, baselineRef),
    ),
  );

  const monthFiles = new Map<string, ArchiveMonthFile>();
  const finalMonthFiles = new Map<string, ArchiveMonthFile>();
  const archiveEntriesForStats: NormalizedEntry[] = [];
  const changes: FileChange[] = [];
  let archiveFilesChanged = 0;

  const existingMonthByName = new Map<string, ArchiveMonthFile | null>();
  for (let i = 0; i < inspectionMonths.length; i++) {
    const month = inspectionMonths[i];
    const existingFile = existingInspectionFiles[i];
    const existingMonth = assertArchiveMonthBaseline(month, archiveIndex, existingFile);
    existingMonthByName.set(month, existingMonth);
  }
  const reconciledByMonth = reconcileArchiveMonths([
    ...inspectionMonths.flatMap((month) => {
      const existing = existingMonthByName.get(month);
      return existing ? [{ month, entries: existing.entries }] : [];
    }),
    ...[...byMonth.entries()].map(([month, entries]) => ({ month, entries })),
  ]);

  for (let i = 0; i < inspectionMonths.length; i++) {
    const month = inspectionMonths[i];
    const path = `data/archive/${month}.json`;
    const existingFile = existingInspectionFiles[i];
    const tagSync = synchronizeArchiveTagsFromLive(
      reconciledByMonth.get(month) ?? [],
      liveEntries,
    );
    // Evergreen rows the live-index caps just evicted would otherwise freeze at
    // tier "hot" and drop off every browsable surface (R-022).
    const tierPromotion = promoteEvictedEvergreenEntries(tagSync.entries, liveEntries);
    if (tierPromotion.changed > 0) {
      console.log(
        `[publisher] archive ${month}: promoted ${tierPromotion.changed} evicted evergreen entries to warm`,
      );
    }
    archiveEntriesForStats.push(...tierPromotion.entries);
    const mergedEntries = tierPromotion.entries;
    const monthPayload = buildArchiveMonthFile(month, mergedEntries, generatedAt);
    finalMonthFiles.set(month, monthPayload);

    const change = await ghJsonChangeIfChanged(env, path, monthPayload, existingFile ?? null);
    if (change) {
      changes.push(change);
      monthFiles.set(month, monthPayload);
      archiveFilesChanged++;
    }
  }

  // Rebuild archive _index only from month files validated against the same
  // immutable baseline. Never carry forward unverified counts.
  const indexInputs = [...finalMonthFiles.values()];
  const archiveIndexPayload = buildArchiveIndexFile(indexInputs, generatedAt);
  const archiveIndexChange = await ghJsonChangeIfChanged(env, archiveIndexPath, archiveIndexPayload, archiveIndexFile);
  if (archiveIndexChange) changes.push(archiveIndexChange);

  const statsPayload = buildStatsPayloadFromArtifacts(
    liveEntries,
    archiveEntriesForStats,
    generatedAt,
  );
  const statsChange = await ghJsonChangeIfChanged(env, statsPath, statsPayload, existingStatsRaw ?? null);
  if (statsChange) changes.push(statsChange);

  return {
    archiveMonthsTouched: monthFiles.size,
    archiveFilesChanged,
    archiveIndexChanged: archiveIndexChange !== null,
    statsChanged: statsChange !== null,
    entriesArchived: stats.entriesArchived,
    entriesDropped: stats.entriesDropped,
    changes,
  };
}

// ---------- Copilot token exchange ------------------------------------------

async function resolveCopilotToken(pat: string): Promise<string> {
  const res = await fetchWithTimeout(
    "https://api.github.com/copilot_internal/v2/token",
    {
      headers: {
        authorization: `token ${pat}`,
        "user-agent": COPILOT_HEADERS["user-agent"],
        "editor-version": COPILOT_HEADERS["editor-version"],
      },
    },
    GITHUB_FETCH_TIMEOUT_MS,
    "copilot token exchange",
  );
  if (!res.ok) throw new Error(`copilot token exchange ${res.status}: ${await res.text()}`);
  const body = (await res.json()) as { token: string };
  return body.token;
}

// ---------- Summarize -------------------------------------------------------

import { buildPrompt, buildQueuePrompt, parseResponse, type ParsedSummaryResponse } from "./prompt.ts";
import { DEFAULT_ARTICLE_FETCH_CAP, enrichThinExcerpts } from "./article-excerpt.ts";
// Re-export for unit tests (tests/worker-parse.test.ts).
// NOTE: bare `export ... from` would *only* create a module-level re-export
// and would NOT bring the symbols into this module's local scope, leading to
// `ReferenceError: buildPrompt is not defined` inside callCopilot at runtime
// (see LL-030). Always import first, then re-export.
export { buildPrompt, buildQueuePrompt, parseResponse };

async function callCopilot(
  token: string,
  model: string,
  e: NormalizedEntry,
  timeoutMs: number,
): Promise<CacheEntry> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(COPILOT_ENDPOINT, {
      method: "POST",
      signal: controller.signal,
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
        ...COPILOT_HEADERS,
      },
      body: JSON.stringify({
        model,
        temperature: 0.2,
        max_tokens: 2400,
        messages: [
          {
            role: "system",
            content:
              "あなたは技術記事を日本語と英語の両方で要約するエディターです。指示された JSON 形式のみを返してください。",
          },
          { role: "user", content: buildQueuePrompt(e) },
        ],
      }),
    });
    if (!res.ok) throw new Error(`copilot ${res.status}: ${(await res.text()).slice(0, 200)}`);
    const data = (await res.json()) as { choices?: Array<{ message?: { content?: string } }> };
    const parsed = applyHeadlinePolicy(e, parseResponse(data.choices?.[0]?.message?.content ?? ""));
    if (
      !parsed.titleJa ||
      !hasUsableGroundedBilingualSummary(e, {
        ...parsed,
        title: e.title,
        titleJa: parsed.titleJa || e.titleJa,
        titleEn: parsed.titleEn || e.titleEn,
      })
    ) {
      throw new Error(`model response failed source grounding for ${e.url}`);
    }
    return {
      ...parsed,
      model,
      cachedAt: new Date().toISOString(),
    };
  } catch (err) {
    if (controller.signal.aborted) {
      throw new Error(`copilot request timeout after ${timeoutMs}ms`);
    }
    throw err;
  } finally {
    clearTimeout(timeout);
  }
}

/**
 * Headline policy (site audit): a Japanese author's title is never rewritten
 * — titleJa is the original verbatim for lang=ja entries — and the model's
 * English headline is adopted only when it is a real headline (not a
 * truncated summary fragment) and free of foreign-script contamination.
 */
export function applyHeadlinePolicy(
  e: Pick<NormalizedEntry, "title" | "lang">,
  parsed: ParsedSummaryResponse,
): ParsedSummaryResponse {
  const original = (e.title ?? "").replace(/\s+/g, " ").trim();
  const titleJa = e.lang === "ja" && original ? original : parsed.titleJa;
  const candidateEn = (parsed.titleEn ?? "").replace(/\s+/g, " ").trim();
  const usableEn = candidateEn
    && candidateEn.length <= 160
    && !/[…]$|\.\.\.$/.test(candidateEn)
    && !hasForeignScriptContamination(candidateEn);
  const titleEn = e.lang === "en" && original ? original : usableEn ? candidateEn : "";
  return { ...parsed, titleJa, titleEn };
}

async function runWithConcurrency<T, R>(
  items: T[],
  fn: (item: T) => Promise<R>,
  concurrency: number,
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let idx = 0;
  async function worker() {
    while (true) {
      const i = idx++;
      if (i >= items.length) return;
      try {
        results[i] = await fn(items[i]!);
      } catch (err) {
        results[i] = err as R;
      }
    }
  }
  await Promise.all(Array.from({ length: concurrency }, () => worker()));
  return results;
}

function dedupeTags(tags: string[]): string[] {
  return normalizeTags(tags, 10);
}

// ---------- Pipeline ---------------------------------------------------------

async function runSource(
  source: SourceDefinition,
  collectedAt: string,
): Promise<{ result: CollectorRunResult; entries: NormalizedEntry[] }> {
  const start = Date.now();
  try {
    const raw = await source.collect(source);
    const entries = raw.map((r) => applyTags(normalize(r, source, collectedAt)));
    return {
      result: { sourceId: source.id, ok: true, count: entries.length, durationMs: Date.now() - start },
      entries,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return {
      result: {
        sourceId: source.id,
        ok: false,
        count: 0,
        durationMs: Date.now() - start,
        error: msg,
      },
      entries: [],
    };
  }
}

export async function runHarness(
  env: PublisherEnv,
  opts: RunHarnessOptions = {},
): Promise<{ changed: boolean; stats: Record<string, number> }> {
  const collectedAt = new Date().toISOString();
  // Exclude file-system-backed sources (e.g. user-opml reads data/user-opml.xml).
  const allSources = listSources().filter((s) => s.id !== "user-opml");

  // Rotate sources across six hourly batches. This lowers the peak collection
  // and parsing load from roughly fourteen to nine sources per invocation while
  // keeping each registry source on a predictable six-hour refresh cadence.
  const naturalBatch = sourceBatchIndexAt(Date.now());
  const batchIndex =
    opts.batchOverride !== undefined
      ? ((opts.batchOverride % SOURCE_BATCHES) + SOURCE_BATCHES) % SOURCE_BATCHES
      : naturalBatch;
  const naturalSources = allSources.filter((_, i) => i % SOURCE_BATCHES === batchIndex);
  console.log(`[worker] run ${collectedAt}, batch ${batchIndex + 1}/${SOURCE_BATCHES} (${naturalSources.length} of ${allSources.length} sources)${opts.batchOverride !== undefined ? " [forced]" : ""}`);
  const publisherSnapshotSha = await getRepositoryBranchHeadSha(env);
  const publisherContractFingerprint = await verifyRepositoryPublisherContract(
    env,
    publisherSnapshotSha,
  );
  await writeStartHeartbeat(env, {
    batchIndex: batchIndex + 1,
    batchTotal: SOURCE_BATCHES,
    sourcesAttempted: naturalSources.length,
    publisherContractFingerprint,
  });

  // 0) Read existing index FIRST so we can merge fresh entries from this batch
  //    with prior entries from the other batches (avoids losing data).
  //
  // CRITICAL (LL-040/LL-211): Use raw.githubusercontent.com because the
  // Contents API omits content for files >1MB, but pin every baseline read to
  // the captured commit SHA so branch CDN staleness cannot roll data backward.
  const existing = await ghGetFileRaw(env, "data/index.json", publisherSnapshotSha);
  // Pin all four shard reads to the SAME main SHA. Before the first atomic
  // shard commit, only the legacy sidecar exists. A partial shard set is
  // invalid; never fill its gaps with the frozen legacy snapshot.
  const existingShardFiles = await Promise.all(BODY_SHARD_PATHS.map((path) =>
    ghGetFileRaw(env, path, publisherSnapshotSha)
  ));
  const existingLegacyBody = existingShardFiles.every((file) => file === null)
    ? await ghGetFileRaw(env, LEGACY_BODY_PATH, publisherSnapshotSha)
    : null;
  const existingBodyStorage = readBodyStorage(
    existingLegacyBody?.content ?? null,
    existingShardFiles.map((file) => file?.content ?? null),
  );
  if (existingBodyStorage.mode === "legacy") {
    if (!existing) throw new Error("body shard migration requires the captured main index");
    const baseline = parseBaselineJson<{
      generatedAt?: unknown;
      count?: unknown;
      health?: Record<string, unknown>;
      entries?: Array<{ id?: unknown }>;
    }>(
      "data/index.json",
      existing,
    );
    if (!Array.isArray(baseline?.entries)
      || typeof baseline?.generatedAt !== "string"
      || !Number.isFinite(Date.parse(baseline.generatedAt))
      || baseline.count !== baseline.entries.length
      || !baseline.health || typeof baseline.health !== "object"
      || Array.isArray(baseline.health)
      || baseline.entries.some((entry) => typeof entry.id !== "string")
      || new Set(baseline.entries.map((entry) => entry.id)).size !== baseline.entries.length) {
      throw new Error("body shard migration requires a valid captured main index");
    }
    assertBodyStorageMode("legacy", baseline.health);
    const liveIds = new Set(baseline.entries.map((entry) => entry.id));
    for (const [id, record] of Object.entries(existingBodyStorage.payload.bodies)) {
      if (!liveIds.has(id) || !isRealBody(record)
        || (record.chat !== undefined && !validateArticleChat(record.chat))) {
        throw new Error(`body shard migration found an orphan or invalid record: ${id}`);
      }
    }
    const files = serializeBodyShards(existingBodyStorage.payload);
    const reassembled = readBodyStorage(null, files.map((file) => file.content)).payload;
    for (const [id, record] of Object.entries(existingBodyStorage.payload.bodies)) {
      if (JSON.stringify(reassembled.bodies[id]) !== JSON.stringify(record)) {
        throw new Error(`body shard migration changed the record for ${id}`);
      }
    }
    const sizes = serializedShardByteLengths(existingBodyStorage.payload);
    if (sizes.reduce((sum, size) => sum + size, 0) > BODY_TOTAL_TARGET_BYTES
      || sizes.some((size) => size > BODY_SHARD_TARGET_BYTES)) {
      throw new Error("lossless body shard migration exceeds the operational byte budget");
    }
    const migratedIndex = {
      ...baseline,
      health: {
        ...(baseline.health ?? {}),
        bodyStorageMode: "shards-v1",
        bodyShardBytes: sizes,
        bodyBudgetTargetBytes: BODY_TOTAL_TARGET_BYTES,
        bodyBudgetBytes: sizes.reduce((sum, size) => sum + size, 0),
        bodyShardDigests: bodyShardDigests(files.map((file) => file.content)),
        bodyBudgetPruned: 0,
        // Old 9MB exclusions are not evidence of eviction at the new 18MB
        // target. Re-admit them to normal bounded Queue selection next run.
        bodyBudgetEvictedIds: [],
      },
    };
    const commitSha = await (opts.commitFiles ?? ghCommitFiles)(
      env,
      `chore(data): migrate body storage ${collectedAt}`,
      [
        ...files,
        { path: "data/index.json", content: `${JSON.stringify(migratedIndex, null, 2)}\n` },
      ],
      publisherSnapshotSha,
    );
    console.log(
      `[worker] migrated ${reassembled.count} body records from ${publisherSnapshotSha}`
      + ` into four shards (${sizes.join(", ")} bytes), commit=${commitSha}`,
    );
    return {
      changed: true,
      stats: { finalEntries: baseline.entries.length, summarized: 0, errors: 0, enqueued: 0 },
    };
  }
  if (!existing) throw new Error("body shard snapshot requires the captured main index");
  const shardIndex = parseBaselineJson<{
    generatedAt?: unknown;
    health?: { bodyShardDigests?: unknown; batchIndex?: unknown };
  }>(
    "data/index.json",
    existing,
  );
  assertBodyStorageMode("shards-v1", shardIndex?.health);
  assertBodyShardDigests(
    existingShardFiles.map((file) => file!.content),
    shardIndex?.health?.bodyShardDigests,
  );
  // The previous data commit is the reference for both the commit throttle
  // and the batches this run has to re-collect (R-026).
  const baselineGeneratedAtMs = typeof shardIndex?.generatedAt === "string"
    ? Date.parse(shardIndex.generatedAt)
    : Number.NaN;
  const baselineBatchNumber = shardIndex?.health?.batchIndex;
  const collectBatchIndexes = opts.batchOverride !== undefined
    ? [batchIndex]
    : sourceBatchIndexesSinceBaseline({
        baselineGeneratedAtMs,
        baselineBatchIndex:
          typeof baselineBatchNumber === "number" && Number.isInteger(baselineBatchNumber)
            ? baselineBatchNumber - 1
            : null,
        nowMs: Date.parse(collectedAt),
      });
  const collectBatchSet = new Set(collectBatchIndexes);
  const sources = allSources.filter((_, i) => collectBatchSet.has(i % SOURCE_BATCHES));
  if (collectBatchIndexes.length > 1) {
    console.log(
      `[worker] collecting batches ${collectBatchIndexes.map((index) => index + 1).join(", ")} since the last data commit (${sources.length} of ${allSources.length} sources)`,
    );
  }
  let priorEntries: NormalizedEntry[] = [];
  let previousBodyPendingIds: string[] = [];
  let previousChatRepairIds: string[] = [];
  let previousBodyBudgetEvictedIds: string[] = [];
  let previousBodyBacklogTrend: unknown;
  if (existing?.content) {
    try {
      const parsed = JSON.parse(existing.content) as {
        entries?: NormalizedEntry[];
        health?: {
          bodyMergePendingIds?: unknown;
          chatRepairPendingIds?: unknown;
          bodyBudgetEvictedIds?: unknown;
          bodyBacklogTrend?: unknown;
        };
      };
      priorEntries = parsed.entries ?? [];
      previousBodyBacklogTrend = parsed.health?.bodyBacklogTrend;
      const pendingIds = parsed.health?.bodyMergePendingIds;
      if (Array.isArray(pendingIds)) {
        previousBodyPendingIds = [...new Set(
          pendingIds.filter((id): id is string => typeof id === "string" && id.trim().length > 0),
        )].slice(0, 100);
      }
      const chatRepairIds = parsed.health?.chatRepairPendingIds;
      if (Array.isArray(chatRepairIds)) {
        previousChatRepairIds = [...new Set(
          chatRepairIds.filter((id): id is string => typeof id === "string" && id.trim().length > 0),
        )].slice(0, 5);
      }
      // Body-budget enforcement (LL-411): entries budget enforcement has been
      // evicting are excluded from new generation candidates until they are
      // no longer live/retention-eligible, already have a body, or have been
      // promoted to a higher priority tier (see carryForwardBudgetEvictedIds
      // in bodies-budget.ts for the full persistence/promotion contract).
      // Without this, a deterministically lowest-priority entry would be
      // regenerated and evicted again -- wasted Queue/LLM work, and a Web
      // "queued" state that never resolves to either "ready" or an honest
      // "summary-only" state. This set is naturally bounded by the
      // retention-eligible-but-bodyless population, so it is not truncated
      // to an arbitrary count here (see carryForwardBudgetEvictedIds).
      const evictedIds = parsed.health?.bodyBudgetEvictedIds;
      if (Array.isArray(evictedIds)) {
        previousBodyBudgetEvictedIds = [...new Set(
          evictedIds.filter((id): id is string => typeof id === "string" && id.trim().length > 0),
        )];
      }
    } catch (err) {
      console.warn(`[worker] failed to parse existing index: ${err}`);
    }
  }

  // 1) Collect (only this batch's sources). Throttle to COLLECT_CONCURRENCY
  // simultaneous fetches so we don't hit Cloudflare Workers' simultaneous
  // outbound connection ceiling (~6) or burn the 1000-subrequest budget on
  // redirect chains compounded across parallel fetches. LL-035.
  const COLLECT_CONCURRENCY = 5;
  const settled = await runWithConcurrency(
    [...sources],
    (s) => runSource(s, collectedAt),
    COLLECT_CONCURRENCY,
  );
  const fresh = settled.flatMap((s) => s.entries);
  const okCount = settled.filter((s) => s.result.ok).length;
  console.log(`[worker] collect ok=${okCount}/${sources.length} fresh=${fresh.length} prior=${priorEntries.length}`);

  const sourceDefMap = new Map(listSources().map((s) => [s.id, s]));
  // 1.5) Reapply current source rules ONLY to prior merged entries before
  // canonical merge. Fresh entries already passed the current registry during
  // collection, often with a longer raw snippet than normalize() keeps in
  // contentSnippet; re-filtering the normalized fresh record can falsely drop
  // it after truncation.
  const { entries: qualityFiltered, filteredPriorCount: filteredByCurrentRules } =
    mergeFreshAndPriorEntries(fresh, priorEntries, sourceDefMap, collectedAt);
  if (filteredByCurrentRules > 0) {
    console.log(`[worker] source keyword filters removed ${filteredByCurrentRules} prior merged entries`);
  }

  // 2) Cap per source and per category, then newest-first up to INDEX_LIMIT.
  //    Each source's newest posts take a bounded share of its cap ahead of the
  //    importance-ranked pick (source-selection.ts).
  const indexSelection = selectIndexEntries(qualityFiltered, sourceDefMap, {
    nowMs: Date.now(),
    indexLimit: INDEX_LIMIT,
  });
  const sorted = indexSelection.entries;
  for (const row of indexSelection.stats.categoryCapped) {
    console.log(`[worker] category cap: ${row.category} ${row.before} → ${row.after}`);
  }
  if (indexSelection.stats.freshRescued > 0) {
    console.log(
      `[worker] fresh lane kept ${indexSelection.stats.freshRescued} new posts the scored pick would have dropped: ${JSON.stringify(indexSelection.stats.freshRescuedBySource)}`,
    );
  }

  // 2.5) Article excerpt lane (bounded): feed descriptions are usually 100-300
  //      chars, which pins the excerpt-proportional body band at ~330 JA chars.
  //      Fetch the article page for thin excerpts and replace contentSnippet
  //      with real article prose (capped at the shared 900), keeping the feed
  //      text in feedSnippet. Runs on the LIVE set (after the per-source /
  //      category caps and INDEX_LIMIT) so its body-batch selection sees the
  //      same population runBodyPipeline will. Order: this run's body batch
  //      first (selected here on the pipeline's own inputs, minus entries
  //      whose body already sits in KV, and PINNED into runBodyPipeline
  //      below), then this run's new entries, then the unlockable backlog
  //      (summarized but too thin for a body), then prior entries
  //      newest-first. Every attempt is marked on the entry so failures are
  //      never retried hourly; failures keep the feed excerpt. Runs BEFORE
  //      summarize/body so both are generated from the richer material.
  const priorUrlKeys = new Set(priorEntries.map((entry) => entryUrlKey(entry)));
  const articleFetchCap = Math.max(
    0,
    Number(env.ARTICLE_FETCH_CAP ?? DEFAULT_ARTICLE_FETCH_CAP),
  );
  // One clock for the lane's body-batch selection and the pipeline's, so the
  // round-robin window cannot straddle an hour between the two calls.
  const bodySelectionNowMs = Date.now();
  // The publish payload drops this tier (contentReady filter below), so a
  // fetch spent here would be thrown away — and re-attempted every hour for
  // rows that keep being re-tiered as dropped.
  const liveForBodies = sorted.filter((entry) => entry.archiveTier !== "dropped");
  const bodyRetentionDays = Math.max(
    1,
    Number(env.BODY_RETENTION_DAYS ?? DEFAULT_BODY_RETENTION_DAYS),
  );
  const retainedEarly = liveForBodies.filter((entry) =>
    isBodyRetentionEligible(entry, bodySelectionNowMs, bodyRetentionDays),
  );
  const earlyBodyAliases = buildCanonicalBodyAliases(priorEntries, retainedEarly);
  // Identity conflicts stop the run before any Queue work. The same pure
  // reconciliation runs again on the final entries before shard writes.
  const earlyBodyIdentity = reconcileBodyIdentity(
    existingBodyStorage.payload,
    earlyBodyAliases,
    new Set(retainedEarly.map((entry) => entry.id)),
    collectedAt,
    priorEntries,
    retainedEarly,
  );
  let bodyBound: BodyBoundExcerptPriority = { rank: new Map(), bodyBatchIds: [], bodyBatchJobs: [] };
  // KV records already looked up for the pinned batch (reused by
  // runBodyPipeline so the pre-lookup costs no extra bridge requests).
  let prefetchedBodyLookup: { hits: Map<string, BodyCacheEntry> } | undefined;
  if (env.ENABLE_BODY_QUEUE === "1") {
    try {
      const presentEarly = bodiesPresentSet(
        pruneInvalidBodyRecords(
          earlyBodyIdentity.payload,
          retainedEarly,
          new Date(bodySelectionNowMs).toISOString(),
        ).payload,
      );
      bodyBound = bodyBoundExcerptPriority(liveForBodies, presentEarly, {
        lookupCap: Math.max(0, Number(env.BODY_LOOKUP_CAP ?? 10)),
        previousPendingIds: mapCanonicalBodyIds(previousBodyPendingIds, earlyBodyAliases),
        excludeBudgetEvictedIds: mapCanonicalBodyIds(previousBodyBudgetEvictedIds, earlyBodyAliases),
        retentionDays: bodyRetentionDays,
        nowMs: bodySelectionNowMs,
        publisherContractFingerprint,
      });
      // A pinned entry whose body already sits in KV (generated by the
      // consumer, not yet merged) is merged this run, not regenerated:
      // fetching its article would change nothing, so it leaves rank 0 but
      // stays pinned for the merge. Only the HITS are handed to the pipeline;
      // a miss is re-read there, because the consumer may write the record
      // while this run is still fetching articles and summarizing.
      if (bodyBound.bodyBatchJobs.length > 0) {
        try {
          const hits = await getBodyCacheEntries(
            env.SUMMARY_CACHE,
            bodyBound.bodyBatchJobs.map((job) => job.url),
          );
          prefetchedBodyLookup = { hits };
          for (const job of bodyBound.bodyBatchJobs) {
            if (isUsableBodyCacheEntry(job, hits.get(job.url), publisherContractFingerprint)) {
              bodyBound.rank.delete(job.entry.id);
            }
          }
        } catch (error) {
          // Priority and pin stay in effect; only the KV-hit skip and the read
          // reuse are lost, and runBodyPipeline reads these urls itself.
          console.warn(
            `[worker] article excerpt body-batch KV pre-lookup skipped: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      }
    } catch (error) {
      console.warn(
        `[worker] article excerpt priority disabled: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
  const excerptStats = await enrichThinExcerpts(liveForBodies, {
    cap: Number.isFinite(articleFetchCap) ? articleFetchCap : DEFAULT_ARTICLE_FETCH_CAP,
    isPrior: (entry) => priorUrlKeys.has(entryUrlKey(entry)),
    priority: (entry) => bodyBound.rank.get(entry.id),
  });
  console.log(
    `[worker] article excerpts: candidates=${excerptStats.candidates} attempted=${excerptStats.attempted}`
      + ` bodyBatch=${excerptStats.prioritized}/${bodyBound.bodyBatchIds.length} unlockable=${excerptStats.unlockable}`
      + ` enriched=${excerptStats.enriched} unavailable=${excerptStats.unavailable} deferred=${excerptStats.deferred}`,
  );

  const model = env.SUMMARIZE_MODEL || "claude-sonnet-5";
  const maxNew = Number(env.SUMMARIZE_MAX_NEW || "25");
  const inlineSummarizeEnabled = maxNew > 0;

  // 3) Resolve Copilot token only for legacy inline summarization. Queue
  // summarization is handled by worker-summarizer, whose /health verifies its
  // own COPILOT_PAT. Skipping this exchange saves one external subrequest from
  // the already tight harness Free-plan budget.
  let token: string | null = null;
  let copilotError: string | null = null;
  const copilotOk = inlineSummarizeEnabled ? false : true;
  let inlineCopilotOk = copilotOk;
  if (inlineSummarizeEnabled && env.COPILOT_PAT) {
    try {
      token = await resolveCopilotToken(env.COPILOT_PAT);
      inlineCopilotOk = true;
    } catch (err) {
      copilotError = err instanceof Error ? err.message : String(err);
      console.warn(`[worker] copilot token exchange failed: ${copilotError}`);
    }
  } else if (inlineSummarizeEnabled) {
    copilotError = "COPILOT_PAT not configured";
  }

  // 4) Summarize — apply KV cache, budget new calls.
  //    Cache stored as a single JSON blob keyed by URL to avoid
  //    hundreds of sequential KV gets (each ~30ms, which exhausts the
  //    Worker wall-time budget of ~30s).
  const summarizeTimeoutMs = Number(env.SUMMARIZE_TIMEOUT_MS || String(DEFAULT_SUMMARIZE_TIMEOUT_MS));
  const summarizeConcurrency = Math.max(
    1,
    Number(env.SUMMARIZE_CONCURRENCY || String(DEFAULT_SUMMARIZE_CONCURRENCY)),
  );
  // Per-URL KV (LL-038/042). We only read KV for entries that might need a
  // cache update — entries already carrying a real AI summary are skipped.
  //
  // Root-cause fix (2026-05-24): the earlier cap of 60 (LL-042 follow-up)
  // caused a permanent blind-spot. Entries at positions 60+ were never
  // KV-checked, never entered `lookedUpUrls`, and summary job selection
  // incorrectly treated them as "has real summary — skip". Result: a growing
  // tail (484 entries, 400+ permanently stuck) that never got enqueued.
  //
  // The cap was then kept low for the Worker subrequest limit and left to the
  // round-robin window. That stopped working once most runs were deferred
  // (R-026): a deferred run drops the summaries it reads back, so the run that
  // commits has to read all of them (LL-508).
  const KV_LOOKUP_CAP = Math.max(
    1,
    Number(env.KV_LOOKUP_CAP ?? "20"),
  );
  const summarySelectionNowMs = Date.now();
  const allFallback = sorted.filter(needsGeneratedContent);
  const { cooldownUrls: summaryRetryCooldownUrls, failures: summaryFailures } =
    await readSummaryFailureMarker(env);
  if (summaryFailures && summaryFailures.total > 0) {
    console.log(
      `[worker] summary failures in the last ${summaryFailures.windowHours}h: retry=${summaryFailures.retry} rejected=${summaryFailures.rejected} deadLettered=${summaryFailures.deadLettered}`,
    );
  }
  const bodyFailures = await readBodyFailureCounts(env);
  const featureOutcomes = await readFeatureOutcomeCounts(env);
  if (featureOutcomes && featureOutcomes.requested > 0) {
    console.log(
      `[worker] feature outcomes in the last ${featureOutcomes.windowHours}h: requested=${featureOutcomes.requested} applied=${featureOutcomes.applied} fallback=${featureOutcomes.fallback} skipped=${featureOutcomes.skipped} reasons=${JSON.stringify(featureOutcomes.reasons)}`,
    );
  }
  if (bodyFailures && bodyFailures.total > 0) {
    console.log(
      `[worker] body failures in the last ${bodyFailures.windowHours}h: retry=${bodyFailures.retry} rejected=${bodyFailures.rejected} deadLettered=${bodyFailures.deadLettered}`,
    );
  }
  // Cooling URLs keep their places in this window. Other entries in their
  // place would turn up more stored summaries, and the Queue slots that saves
  // would go to body jobs, which cost more than a summary.
  const lookupSelection = selectSummaryLookupEntries(sorted, KV_LOOKUP_CAP, {
    nowMs: summarySelectionNowMs,
  });
  const needsKvLookup = lookupSelection.entries;
  // lookedUpUrls: URLs we actually issued KV.get for.
  //   Absent from set  → real AI summary exists; do not enqueue.
  //   Present but no hitsByUrl hit → KV miss; MUST enqueue, unless cooling.
  //
  // Cooling URLs outside the capped window are looked up on top of it: a Queue
  // retry may have stored the summary since the failure, and it must not wait
  // for the cooldown to end before it is merged.
  const windowUrls = new Set(needsKvLookup.map((e) => e.url));
  const coolingFallback = allFallback.filter((e) => summaryRetryCooldownUrls.has(e.url));
  const lookedUpUrls = new Set([...windowUrls, ...coolingFallback.map((e) => e.url)]);
  // uncheckedFallbackUrls: fallback entries skipped this run because
  // allFallback.length > KV_LOOKUP_CAP. We know they're fallbacks (no real
  // summary) even without a KV read, so summary job selection treats them
  // the same as KV-miss entries. If their summary is already in KV, that job
  // is a duplicate.
  const uncheckedFallbackUrls = new Set(
    allFallback.filter((e) => !lookedUpUrls.has(e.url)).map((e) => e.url),
  );
  const hitsByUrl = await getCacheEntriesWithLegacyFallback(
    env.SUMMARY_CACHE,
    [...lookedUpUrls],
    CACHE_KEY,
  );
  // Without the cooldown, each of these would have taken a Queue slot.
  const mergedOutsideWindow = coolingFallback.filter(
    (e) =>
      !windowUrls.has(e.url) &&
      isUsableSummaryCacheEntry(hitsByUrl.get(e.url), e, publisherContractFingerprint),
  ).length;
  // Stored summaries that only another contract fingerprint keeps out: what a
  // release costs this run in jobs sent again (isSummaryFromOtherContract).
  const summaryContractStaleCount = allFallback.filter(
    (e) =>
      lookedUpUrls.has(e.url) &&
      isSummaryFromOtherContract(hitsByUrl.get(e.url), e, publisherContractFingerprint),
  ).length;
  if (summaryContractStaleCount > 0) {
    console.log(
      `[worker] ${summaryContractStaleCount} stored summar${summaryContractStaleCount === 1 ? "y was" : "ies were"} written under another publisher contract and will be generated again`,
    );
  }
  if (summaryRetryCooldownUrls.size > 0) {
    console.log(
      `[worker] summary retry cooldown active for ${summaryRetryCooldownUrls.size} url(s), ${coolingFallback.length} without a summary in the index`,
    );
  }
  console.log(
    `[worker] cache lookups ${needsKvLookup.length} / ${sorted.length} (fallback total=${allFallback.length}, unchecked=${uncheckedFallbackUrls.size}, cap=${KV_LOOKUP_CAP}, priorityOffset=${lookupSelection.startIndex})`,
  );

  const needsSummary: NormalizedEntry[] = [];
  const afterCache: NormalizedEntry[] = [];
  for (const e of sorted) {
    const rawHit = hitsByUrl.get(e.url);
    const hit =
      rawHit &&
      isUsableSummaryCacheEntry(
        rawHit,
        e,
        publisherContractFingerprint,
      )
        ? rawHit
        : undefined;
    const cachedTitleJa = e.lang === "ja" && e.title ? e.title : (hit?.titleJa || e.titleJa);
    if (hit && cachedTitleJa && hit.summaryJa && hit.summaryEn) {
      afterCache.push({
        ...e,
        titleJa: cachedTitleJa,
        titleEn: hit.titleEn || e.titleEn,
        summaryJa: hit.summaryJa,
        summaryEn: hit.summaryEn,
        bodyJa: hit.bodyJa || e.bodyJa || "",
        bodyEn: hit.bodyEn || e.bodyEn || "",
        importance: cacheMetadataMatchesPublisherContract(
          hit,
          publisherContractFingerprint,
        )
          ? hit.importance
          : e.importance,
        tags: cacheMetadataMatchesPublisherContract(
          hit,
          publisherContractFingerprint,
        )
          ? dedupeTags([...e.tags, ...hit.extraTags])
          : e.tags,
      });
    } else if (!hit && !needsGeneratedContent(e)) {
      // Skipped KV lookup; entry already has a real summary from a prior run.
      afterCache.push(e);
    } else {
      if (hasSufficientSourceGrounding(e)) needsSummary.push(e);
      afterCache.push(e);
    }
  }

  let summarized = 0;
  let errors = 0;
  if (token && needsSummary.length > 0) {
    const budget = needsSummary.slice(0, maxNew);
    console.log(`[worker] summarize ${budget.length} / ${needsSummary.length} (model=${model})`);
    const results = await runWithConcurrency(
      budget,
      async (e) => {
        for (let attempt = 1; attempt <= SUMMARIZE_ATTEMPTS; attempt++) {
          try {
            const r = await callCopilot(token!, model, e, summarizeTimeoutMs);
            // Per-URL KV write (LL-038). Independent per entry so parallel
            // workers never clobber each other.
            const versioned = {
              ...r,
              publisherContractFingerprint,
            };
            await putCacheEntry(env.SUMMARY_CACHE, e.url, versioned);
            return { url: e.url, entry: versioned, ok: true as const };
          } catch (err) {
            if (attempt < SUMMARIZE_ATTEMPTS) {
              console.warn(`[worker] summarize retry ${e.url}: ${err}`);
              await delayMs(500 * attempt);
              continue;
            }
            errors++;
            console.warn(`[worker] summarize err ${e.url}: ${err}`);
            return { url: e.url, ok: false as const };
          }
        }
        return { url: e.url, ok: false as const };
      },
      summarizeConcurrency,
    );
    const byUrl = new Map(
      results.flatMap((result) =>
        result.ok ? [[result.url, result.entry] as const] : [],
      ),
    );
    summarized = byUrl.size;
    for (let i = 0; i < afterCache.length; i++) {
      const e = afterCache[i]!;
      const r = byUrl.get(e.url);
      if (r) {
        afterCache[i] = {
          ...e,
          titleJa: e.lang === "ja" && e.title ? e.title : (r.titleJa || e.titleJa),
          titleEn: r.titleEn || e.titleEn,
          summaryJa: r.summaryJa,
          summaryEn: r.summaryEn || e.summaryEn,
          bodyJa: r.bodyJa || e.bodyJa || "",
          bodyEn: r.bodyEn || e.bodyEn || "",
          importance: r.importance,
          tags: dedupeTags([...e.tags, ...r.extraTags]),
        };
      }
    }
  } else if (inlineSummarizeEnabled && !token) {
    console.warn("[worker] no Copilot token — skipping summarization");
  }

  // 4.5) OG image enrichment (worker/src/og-image.ts): drop placeholder
  //      thumbnails, derive YouTube thumbnails, resolve GitHub Releases to the
  //      repository social card, and fetch og:image for the rest. Cached in KV
  //      under "og.v1" as a single blob; failures are typed and retried on a
  //      back-off schedule. Capped per run and per host.
  const ogBudgetRaw = Number(env.OG_BUDGET_PER_RUN ?? DEFAULT_OG_BUDGET_PER_RUN);
  if (!Number.isFinite(ogBudgetRaw) || ogBudgetRaw < 0) {
    throw new Error(`OG_BUDGET_PER_RUN must be a non-negative number, got ${JSON.stringify(env.OG_BUDGET_PER_RUN)}`);
  }
  const ogBlob = (await env.SUMMARY_CACHE.get<OgCacheBlob>(OG_CACHE_KEY, "json")) ?? {};
  const ogLane = await enrichOgImages(afterCache, ogBlob, {
    budget: ogBudgetRaw,
    now: new Date(),
  });
  afterCache.splice(0, afterCache.length, ...ogLane.entries);
  const ogFound = ogLane.stats.newHits;
  if (ogLane.blobChanged) {
    try {
      await env.SUMMARY_CACHE.put(OG_CACHE_KEY, JSON.stringify(ogBlob));
    } catch (err) {
      // LL-043: KV writes have a 1000/day free-tier cap. Swallow this
      // particular failure so the publish + Queue enqueue path still
      // completes — the OG blob can refresh on a later cron when the
      // daily allowance resets at UTC midnight.
      console.warn(`[worker] og kv put skipped: ${err}`);
    }
  }
  console.log(
    `[worker] og: cached=${Object.keys(ogBlob).length}, fetched=${ogLane.stats.fetched}/${ogBudgetRaw}, new hits=${ogFound}, failures=${JSON.stringify(ogLane.stats.failures)}, stripped=${ogLane.stats.stripped}, youtube=${ogLane.stats.youtube}, deferred=${ogLane.stats.deferred}`,
  );

  const failedSources = settled.filter((s) => !s.result.ok).map((s) => s.result.sourceId);
  const queueCap = Math.max(1, Number(env.ENQUEUE_MAX_NEW ?? 30));
  const queueEnabled = env.ENABLE_SUMMARY_QUEUE === "1";
  const queueMode = queueEnabled ? (env.SUMMARY_QUEUE ? "enabled" : "missing-binding") : "disabled";

  // 5) Build payload (cap newest entries; dropped tier is retained only in reports)
  let summaryFallbacks = 0;
  let bodyFallbacks = 0;
  let summaryGroundingRejected = 0;
  let summaryVerbatimRejected = 0;
  const contentReady = afterCache.map((entry) => {
    const result = applyDeterministicContentFallback(entry);
    summaryGroundingRejected += result.summaryGroundingRejected;
    summaryVerbatimRejected += result.summaryVerbatimRejected;
    summaryFallbacks += result.summaryFallbacks;
    bodyFallbacks += result.bodyFallbacks;
    return result.entry;
  });
  if (summaryGroundingRejected > 0) {
    console.warn(
      `[worker] rejected ${summaryGroundingRejected} materially ungrounded summaries before publish`,
    );
  }
  if (summaryVerbatimRejected > 0) {
    console.warn(
      `[worker] rejected ${summaryVerbatimRejected} summaries that reused the source excerpt verbatim (shingle=${VERBATIM_SHINGLE_CHARS}, ratio=${VERBATIM_COVERAGE_RATIO}); they are re-queued for regeneration`,
    );
  }
  const retainedEntries = contentReady.filter((entry) => entry.archiveTier !== "dropped");
  const cappedEntries = retainedEntries.slice(0, INDEX_LIMIT);
  const titleEnCompletion = fillMissingTitleEnEntries(cappedEntries);
  const finalEntries = titleEnCompletion.entries.map((entry) =>
    normalizeKnownProductNames(entry)
  );
  if (titleEnCompletion.counts.totalUpdated > 0) {
    console.log(
      `[worker] completed titleEn derived=${titleEnCompletion.counts.fromSummaryEn}, corrected=${titleEnCompletion.counts.correctedDerivedTitles}`,
    );
  }
  const fallbackTotal = finalEntries.filter(needsGeneratedContent).length;
  const fallbackPercent = finalEntries.length === 0 ? 0 : Math.round((fallbackTotal / finalEntries.length) * 100);
  const summaryQueueBatch = selectSummaryJobBatch(
    finalEntries,
    hitsByUrl,
    lookedUpUrls,
    queueCap,
    uncheckedFallbackUrls,
    {
      nowMs: summarySelectionNowMs,
      skipUrls: summaryRetryCooldownUrls,
      publisherContractFingerprint,
    },
  );
  // Select, send, and persist summary Queue telemetry from the same finalized
  // entry population. Recomputing candidates after an earlier send mixed two
  // stages and produced impossible snapshots such as 7 sends / 6 candidates.
  const summaryEnqueued = await enqueueSummaryJobBatch(env, summaryQueueBatch);
  const summaryQueueTelemetry = buildSummaryQueueTelemetry(
    summaryQueueBatch,
    summaryEnqueued,
    queueEnabled && Boolean(env.SUMMARY_QUEUE),
  );
  if (summaryEnqueued > 0) {
    console.log(`[worker] enqueued ${summaryEnqueued} summary jobs (final-entry snapshot)`);
  }
  await writeHeartbeat(
    env,
    {
      batchIndex: batchIndex + 1,
      batchTotal: SOURCE_BATCHES,
      sourcesAttempted: sources.length,
      sourcesOk: settled.filter((s) => s.result.ok).length,
      sourcesFailed: failedSources,
      copilotOk: inlineCopilotOk,
      fallbackPercent,
      queueMode,
      queueCap,
      ...summaryQueueTelemetry,
      kvLookupCount: needsKvLookup.length,
      kvLookupCap: KV_LOOKUP_CAP,
      summaryContractStaleCount,
      publisherContractFingerprint,
    },
    false,
    summaryEnqueued,
    fallbackTotal,
    "pre-publish",
  );
  // Merge generated bodies into the sharded storage and enqueue body-less
  // entries. Summary jobs keep priority within the
  // shared Queue allowance; body jobs consume only the unused capacity.
  // Identity transfers are persisted even if the Queue is unavailable.
  const bodyGeneratedAt = new Date().toISOString();
  const configuredBodyEnqueueCap = Math.max(
    0,
    Number(env.BODY_ENQUEUE_MAX_NEW ?? 10),
  );
  const totalEnrichmentEnqueueCap = Math.max(
    0,
    Number(env.ENRICHMENT_ENQUEUE_MAX_TOTAL ?? queueCap),
  );
  const effectiveBodyEnqueueCap = bodyEnqueueAllowance(
    totalEnrichmentEnqueueCap,
    summaryEnqueued,
    configuredBodyEnqueueCap,
    // A slot freed by the cooldown must not buy a body generation instead.
    summaryQueueBatch.cooldownCount + mergedOutsideWindow,
  );
  const bodyPipeline = await runBodyPipeline(
    env,
    finalEntries,
    null,
    bodyGeneratedAt,
    publisherContractFingerprint,
    {
      existingBodyPayload: existingBodyStorage.payload,
      existingStorageMode: existingBodyStorage.mode,
      previousEntries: priorEntries,
      previousPendingIds: previousBodyPendingIds,
      previousChatRepairIds,
      previousBudgetEvictedIds: previousBodyBudgetEvictedIds,
      enqueueCap: effectiveBodyEnqueueCap,
      preferredCandidateIds: bodyBound.bodyBatchIds,
      nowMs: bodySelectionNowMs,
      prefetchedBodyLookup,
    },
  );
  const nextShardFiles = bodyPipeline.health.bodyQueueMode === "enabled" || bodyPipeline.changed
    ? serializeBodyShards(bodyPipeline.payload)
    : [];
  const bodyShardChanges = nextShardFiles
    .filter((file, index) =>
        !existingShardFiles[index]
        || jsonContentDiffers(existingShardFiles[index]!.content, file.content)
      );
  const changedShardContents = new Map(bodyShardChanges.map((file) => [file.path, file.content]));
  const committedShardContents = BODY_SHARD_PATHS.map((path, index) =>
    changedShardContents.get(path) ?? existingShardFiles[index]!.content
  );
  // How much of the lane's body batch actually got a body job this run.
  const pinnedIdSet = new Set(bodyBound.bodyBatchIds);
  const excerptBodyBatchEnqueued = (bodyPipeline.health.bodyMergePendingIds ?? []).filter((id) =>
    pinnedIdSet.has(id),
  ).length;
  console.log(
    `[worker] article excerpt body batch: pinned=${bodyBound.bodyBatchIds.length}`
      + ` fetched=${excerptStats.prioritized} enqueued=${excerptBodyBatchEnqueued}`,
  );
  // Publication gate (docs/09-editorial-quality-plan.md): report what is in
  // place for each article and what the summary gate withholds from the Web
  // listings. The Publisher withholds nothing: every entry stays in the index.
  const editorialReadiness = summarizeEditorialReadiness(finalEntries, {
    isBaselineEntry: (entry) => priorUrlKeys.has(entryUrlKey(entry)),
    bodyIds: bodiesPresentSet(bodyPipeline.payload),
  });
  console.log(
    `[worker] editorial readiness (${editorialReadiness.stage}): new=${editorialReadiness.newEntries.total}`
      + ` newSummaryReady=${editorialReadiness.newEntries.summaryReady}`
      + ` heldNew=${editorialReadiness.gateShadow.heldNewEntries}`
      + ` heldNewWithoutGrounding=${editorialReadiness.gateShadow.heldNewEntriesWithoutGrounding}`
      + ` complete=${editorialReadiness.all.complete}/${editorialReadiness.all.total}`
      + ` completeWithRealImage=${editorialReadiness.all.completeWithRealImage}`
      + ` realImage=${editorialReadiness.all.imageReady} coverCard=${editorialReadiness.all.coverCardReady}`,
  );
  // Stage 3 shadow (docs/09-editorial-quality-plan.md 5.3): list the articles
  // that report the same thing. Nothing is merged; every entry stays as it is.
  const eventBundles = detectEventBundles(finalEntries, Date.now());
  console.log(
    `[worker] event bundles (${eventBundles.stage}): compared=${eventBundles.compared}`
      + ` bundles=${eventBundles.bundles} duplicate=${eventBundles.duplicateBundles}`
      + ` sameEvent=${eventBundles.sameEventBundles} surplus=${eventBundles.surplusEntries}`
      + ` oversize=${eventBundles.oversizeGroups}`,
  );
  const lastRunAt = new Date().toISOString();
  const health = {
    lastRunAt,
    batchIndex: batchIndex + 1,
    batchTotal: SOURCE_BATCHES,
    sourcesAttempted: sources.length,
    sourcesOk: settled.filter((s) => s.result.ok).length,
    sourcesFailed: failedSources,
    summarized,
    summarizeErrors: errors,
    summaryFallbacks,
    bodyFallbacks,
    fallbackTotal,
    fallbackPercent,
    editorialReadiness,
    eventBundles,
    // Absent, not zero, when the summarizer's marker could not be read.
    ...(summaryFailures ? { summaryFailures } : {}),
    // The same for the body consumer's marker.
    ...(bodyFailures ? { bodyFailures } : {}),
    // The same for the body consumer's feature-outcome record.
    ...(featureOutcomes ? { featureOutcomes } : {}),
    kvLookupCap: KV_LOOKUP_CAP,
    kvLookupCount: needsKvLookup.length,
    summaryContractStaleCount,
    queueMode,
    queueCap,
    ...summaryQueueTelemetry,
    copilotOk: inlineCopilotOk,
    copilotError,
    ogCached: Object.keys(ogBlob).length,
    ogNewHits: ogFound,
    excerptFetchCandidates: excerptStats.candidates,
    excerptFetchAttempted: excerptStats.attempted,
    excerptFetched: excerptStats.enriched,
    excerptFetchUnavailable: excerptStats.unavailable,
    excerptFetchDeferred: excerptStats.deferred,
    excerptFetchPrioritized: excerptStats.prioritized,
    excerptFetchUnlockable: excerptStats.unlockable,
    excerptBodyBatchPinned: bodyBound.bodyBatchIds.length,
    excerptBodyBatchEnqueued,
    publisherContractFingerprint,
    ...bodyPipeline.health,
    bodyShardDigests: bodyShardDigests(committedShardContents),
    enrichmentEnqueueCap: totalEnrichmentEnqueueCap,
    enrichmentEnqueued: summaryEnqueued + bodyPipeline.enqueued,
    enrichmentRemaining: Math.max(
      0,
      totalEnrichmentEnqueueCap - summaryEnqueued - bodyPipeline.enqueued,
    ),
    // Only while bodies are generated: a paused queue reports no backlog, and
    // that zero would read as a day on which every waiting article got a body.
    ...(bodyPipeline.health.bodyQueueMode === "enabled"
      ? {
          bodyBacklogTrend: nextBodyBacklogTrend(previousBodyBacklogTrend, {
            at: lastRunAt,
            backlog: bodyPipeline.health.bodyBacklog,
            merged: bodyPipeline.health.bodyMerged,
          }),
        }
      : {}),
  };
  // Body-file architecture (LL-115): the long-form body is NOT stored in
  // data/index.json. It lives in the four body shards. Body fields are blanked
  // regardless of what the cache merge produced, so a stale `s:` cache hit
  // carrying a legacy body can never re-bloat the index (LL-073, LL-112).
  // `finalEntries` keeps its shape for archive/stats (archive compacts body
  // away anyway).
  const indexEntries = finalEntries.map(toPublishedIndexEntry);
  const payload = {
    generatedAt: new Date().toISOString(),
    count: indexEntries.length,
    health,
    entries: indexEntries,
  };
  const json = JSON.stringify(payload, null, 2) + "\n";
  const indexBytes = new TextEncoder().encode(json).byteLength;
  console.log(
    `[worker] payload ready entries=${finalEntries.length}, fallback=${fallbackTotal}, summaryFallbacks=${summaryFallbacks}, bodyFallbacks=${bodyFallbacks}, bytes=${indexBytes}`,
  );
  const sizeWarning = indexSizeWarning(indexBytes);
  // GitHub Actions only reads an annotation at the start of a line: no prefix.
  if (sizeWarning) console.log(`::warning::${sizeWarning}`);

  // 6) Compare with existing index.json on GitHub (already loaded at step 0).
  const existingJson = existing?.content ?? "";
  const existingPayload = existing ? parseJson<{ entries?: NormalizedEntry[] }>("data/index.json", existing.content) : null;
  const existingCount = existingPayload?.entries?.length ?? 0;
  // SAFEGUARD (LL-032): never publish a data/index.json that drops more than
  // half of the entries that were live in the prior commit. A sudden collapse
  // almost always means an upstream read failure (e.g. ghGetFile null) — not a
  // legitimate edit — and silently overwriting main with an empty index has
  // catastrophic blast radius (loss of all live entries + archive integrity).
  // Abort the run and let the next cron retry instead.
  try {
    assertSafePublisherEntryCount(existingCount, finalEntries.length);
  } catch (error) {
    const err = error instanceof Error ? error : new Error(String(error));
    console.error(`[worker] ${err.message}`);
    await writeFailureHeartbeat(env, err, "collapse-guard");
    throw err;
  }
  const hasEntryChanges = !entriesEqual(existingPayload, indexEntries);
  const archiveUpdateEntries = selectArchiveUpdateEntries(existingPayload, indexEntries);
  const indexUnchanged = !jsonContentDiffers(existingJson, json);
  const bodiesChanged = bodyShardChanges.length > 0;
  const baselineUrls = new Set((existingPayload?.entries ?? []).map((entry) => entry.url));
  const newEntryCount = indexEntries.filter((entry) => !baselineUrls.has(entry.url)).length;
  const dataCommitDecision = decideDataCommit({
    baselineGeneratedAtMs,
    nowMs: Date.parse(payload.generatedAt),
    hasDataChanges: !indexUnchanged || bodiesChanged,
    newEntryCount,
  });
  // R-026: a deferred run is handled exactly like a run without data changes
  // (zero-file final snapshot CAS, effects flush, checked heartbeat). Nothing
  // it computed is persisted on main, so the next run rebuilds the withheld
  // difference from the main baseline, the KV caches and re-collected batches.
  const noDataChanges = dataCommitDecision !== "commit";
  const message = `chore(data): update tech dashboard ${payload.generatedAt}`;
  // Compare ignoring `generatedAt` timestamp so unchanged runs don't churn commits.
  // Queue enqueue already happened from the finalized entry snapshot above because
  // cache state (some entries are still fallbacks) is independent of whether
  // the index payload changed. The commit sink still runs with zero files so
  // effect-only runs must pass the same final snapshot CAS before effects can
  // be persisted. Body-file (LL-115): also commit when only
  // one or more body shards changed (or the legacy source was first migrated).
  const historyStats = !noDataChanges && hasEntryChanges
    ? await publishHistoryFiles(
        env,
        archiveUpdateEntries,
        finalEntries,
        payload.generatedAt,
        publisherSnapshotSha,
      )
    : {
        archiveMonthsTouched: 0,
        archiveFilesChanged: 0,
        archiveIndexChanged: false,
        statsChanged: false,
        entriesArchived: 0,
        entriesDropped: 0,
        changes: [],
      };
  if (!noDataChanges && !hasEntryChanges) {
    console.log("[worker] entries unchanged; skip archive/stats refresh");
  }

  // 7) Commit to GitHub. Use one Git Data API commit so index/archive/stats/
  // body shards stay in sync. Only include index.json when its content actually
  // changed (avoid churning generatedAt on a bodies-only update); always
  // include only shards whose records changed, all four on first migration.
  const commitFiles = noDataChanges ? [] : [...historyStats.changes];
  if (!noDataChanges && !indexUnchanged) {
    commitFiles.push({ path: "data/index.json", content: json });
  }
  if (!noDataChanges) commitFiles.push(...bodyShardChanges);
  const commitSha = await (opts.commitFiles ?? ghCommitFiles)(
    env,
    message,
    commitFiles,
    publisherSnapshotSha,
  );
  if (noDataChanges) {
    console.log(
      dataCommitDecision === "no-changes"
        ? "[worker] no data changes; snapshot verified"
        : `[worker] data commit deferred (${dataCommitDecision}): ${Math.round((Date.parse(payload.generatedAt) - baselineGeneratedAtMs) / 60_000)}m since the last data commit, new entries=${newEntryCount}; snapshot verified`,
    );
    await writeHeartbeat(env, health, false, summaryEnqueued, fallbackTotal);
    return {
      changed: false,
      stats: {
        finalEntries: finalEntries.length,
        summarized,
        errors,
        enqueued: summaryEnqueued,
      },
    };
  }
  console.log(`[worker] committed ${commitFiles.map((f) => f.path).join(", ")} (${finalEntries.length} entries)`);
  console.log(
    `[worker] history archiveChanged=${historyStats.archiveFilesChanged}, statsChanged=${historyStats.statsChanged}, bodiesMerged=${bodyPipeline.health.bodyMerged}, bodyEnqueued=${bodyPipeline.enqueued}, commit=${commitSha}`,
  );

  // 8) Record the final-entry enqueue result in the published heartbeat.
  const enqueued = summaryEnqueued;
  await writeHeartbeat(env, health, true, enqueued, fallbackTotal);

  return {
    changed: true,
    stats: {
      finalEntries: finalEntries.length,
      summarized,
      errors,
      ogFound,
      failed: failedSources.length,
      archived: historyStats.entriesArchived,
      dropped: historyStats.entriesDropped,
      archiveFilesChanged: historyStats.archiveFilesChanged,
      statsChanged: historyStats.statsChanged ? 1 : 0,
      enqueued,
    },
  };
}

const HEARTBEAT_KEY = "heartbeat.v1";
const HEALTH_STALE_MS = 150 * 60_000;
const HEALTH_STARTED_STUCK_MS = 10 * 60_000;
const HEALTH_PREPUBLISH_STUCK_MS = 30 * 60_000;
const HEALTH_ERROR_FRESH_MS = 6 * 60 * 60_000;

type HarnessHeartbeatStatus = "started" | "pre-publish" | "published" | "checked" | "aborted" | "error";

export interface HeartbeatHealthSnapshot {
  batchIndex: number;
  batchTotal: number;
  sourcesOk: number;
  sourcesAttempted: number;
  sourcesFailed: string[];
  copilotOk: boolean;
  fallbackPercent?: number;
  queueMode?: string;
  queueCap?: number;
  enqueueCandidates?: number;
  summaryQueueSnapshotStage?: string;
  summaryQueueBacklog?: number;
  summaryQueueEnqueued?: number;
  summaryQueueDrainEstimateHours?: number;
  summaryQueueStartIndex?: number;
  summaryQueueCooldownCount?: number;
  kvLookupCount?: number;
  kvLookupCap?: number;
  /** Stored summaries that only another contract fingerprint kept out of this run. */
  summaryContractStaleCount?: number;
  bodyQueueMode?: string;
  bodyBacklog?: number;
  bodyEnqueueCandidates?: number;
  bodyEnqueueCap?: number;
  bodyEnqueued?: number;
  bodyLookupCount?: number;
  /** KV lookups made by the chat backfill lane (CHAT_LOOKUP_CAP). */
  chatLookupCount?: number;
  chatCompatibilityRejected?: number;
  chatRepairBlocked?: number;
  chatRepairCandidates?: number;
  chatRepairEnqueued?: number;
  chatRepairPendingIds?: string[];
  bodyMerged?: number;
  bodyPruned?: number;
  bodyQueueDrainEstimateHours?: number;
  bodyMergePendingIds?: string[];
  enrichmentEnqueueCap?: number;
  enrichmentEnqueued?: number;
  enrichmentRemaining?: number;
  publisherContractFingerprint?: string;
}

export function buildHeartbeatPayload(
  health: HeartbeatHealthSnapshot,
  changed: boolean,
  summaryEnqueued: number,
  fallbackTotal: number,
  status: HarnessHeartbeatStatus,
  now = new Date(),
): Record<string, unknown> {
  return {
    ok: status !== "aborted" && status !== "error",
    status,
    lastCronAt: now.toISOString(),
    changed,
    enqueued: summaryEnqueued,
    fallbackTotal,
    batchIndex: health.batchIndex,
    batchTotal: health.batchTotal,
    sourcesOk: health.sourcesOk,
    sourcesAttempted: health.sourcesAttempted,
    sourcesFailed: health.sourcesFailed,
    copilotOk: health.copilotOk,
    fallbackPercent: health.fallbackPercent,
    queueMode: health.queueMode,
    queueCap: health.queueCap,
    enqueueCandidates: health.enqueueCandidates,
    summaryQueueSnapshotStage: health.summaryQueueSnapshotStage,
    summaryQueueBacklog: health.summaryQueueBacklog,
    summaryQueueEnqueued: health.summaryQueueEnqueued,
    summaryQueueDrainEstimateHours: health.summaryQueueDrainEstimateHours,
    summaryQueueStartIndex: health.summaryQueueStartIndex,
    summaryQueueCooldownCount: health.summaryQueueCooldownCount,
    kvLookupCount: health.kvLookupCount,
    kvLookupCap: health.kvLookupCap,
    summaryContractStaleCount: health.summaryContractStaleCount,
    bodyQueueMode: health.bodyQueueMode,
    bodyBacklog: health.bodyBacklog,
    bodyEnqueueCandidates: health.bodyEnqueueCandidates,
    bodyEnqueueCap: health.bodyEnqueueCap,
    bodyEnqueued: health.bodyEnqueued,
    bodyLookupCount: health.bodyLookupCount,
    chatLookupCount: health.chatLookupCount,
    chatCompatibilityRejected: health.chatCompatibilityRejected,
    chatRepairBlocked: health.chatRepairBlocked,
    chatRepairCandidates: health.chatRepairCandidates,
    chatRepairEnqueued: health.chatRepairEnqueued,
    chatRepairPendingIds: health.chatRepairPendingIds ?? [],
    bodyMerged: health.bodyMerged,
    bodyPruned: health.bodyPruned,
    bodyQueueDrainEstimateHours: health.bodyQueueDrainEstimateHours,
    bodyMergePendingIds: health.bodyMergePendingIds ?? [],
    enrichmentEnqueueCap: health.enrichmentEnqueueCap,
    enrichmentEnqueued: health.enrichmentEnqueued,
    enrichmentRemaining: health.enrichmentRemaining,
    publisherContractFingerprint:
      health.publisherContractFingerprint ?? DEPLOYED_PUBLISHER_FINGERPRINT,
  };
}

function errorSummary(err: unknown): string {
  const text = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
  return text.slice(0, 500);
}

/**
 * Write a lightweight heartbeat to KV on every cron run (even no-op). This
 * lets the /health endpoint report "last cron checked N minutes ago" even when
 * no data changed and data/index.json wasn't committed (LL: worker reliability).
 */
async function writeHeartbeat(
  env: PublisherEnv,
  health: HeartbeatHealthSnapshot,
  changed: boolean,
  summaryEnqueued: number,
  fallbackTotal: number,
  status: HarnessHeartbeatStatus = changed ? "published" : "checked",
): Promise<void> {
  try {
    const hb = buildHeartbeatPayload(
      health,
      changed,
      summaryEnqueued,
      fallbackTotal,
      status,
    );
    // 7-day TTL: if Worker stops running, the heartbeat expires naturally.
    await env.SUMMARY_CACHE.put(HEARTBEAT_KEY, JSON.stringify(hb), {
      expirationTtl: 7 * 24 * 3600,
    });
  } catch (err) {
    // Best-effort; never fail the cron over a heartbeat write error.
    console.warn("[worker] heartbeat write failed:", err);
  }
}

async function writeStartHeartbeat(
  env: PublisherEnv,
  run: {
    batchIndex: number;
    batchTotal: number;
    sourcesAttempted: number;
    publisherContractFingerprint: string;
  },
): Promise<void> {
  try {
    const hb = {
      ok: true,
      status: "started",
      lastCronAt: new Date().toISOString(),
      batchIndex: run.batchIndex,
      batchTotal: run.batchTotal,
      sourcesAttempted: run.sourcesAttempted,
      publisherContractFingerprint: run.publisherContractFingerprint,
    };
    await env.SUMMARY_CACHE.put(HEARTBEAT_KEY, JSON.stringify(hb), {
      expirationTtl: 7 * 24 * 3600,
    });
  } catch (err) {
    console.warn("[worker] start heartbeat write failed:", err);
  }
}

async function writeFailureHeartbeat(
  env: PublisherEnv,
  err: unknown,
  trigger: "scheduled" | "manual-run" | "collapse-guard",
): Promise<void> {
  try {
    const now = new Date().toISOString();
    const existing = (await env.SUMMARY_CACHE.get<Record<string, unknown>>(HEARTBEAT_KEY, "json")) ?? {};
    const previousFailureCount =
      typeof existing.failureCount === "number" && Number.isFinite(existing.failureCount)
        ? existing.failureCount
        : 0;
    const hb = {
      ...existing,
      ok: false,
      status: trigger === "collapse-guard" ? "aborted" : "error",
      lastCronAt: now,
      lastErrorAt: now,
      lastError: errorSummary(err),
      lastErrorTrigger: trigger,
      failureCount: previousFailureCount + 1,
      publisherContractFingerprint: DEPLOYED_PUBLISHER_FINGERPRINT,
    };
    await env.SUMMARY_CACHE.put(HEARTBEAT_KEY, JSON.stringify(hb), {
      expirationTtl: 7 * 24 * 3600,
    });
  } catch (heartbeatErr) {
    console.warn("[worker] failure heartbeat write failed:", heartbeatErr);
  }
}

export function evaluateHarnessHealth(
  hb: Record<string, unknown> | null,
  nowMs = Date.now(),
): { ok: boolean; status: "ok" | "warn" | "error"; errors: string[]; warnings: string[]; ageSeconds?: number } {
  if (!hb) {
    return {
      ok: false,
      status: "error",
      errors: ["no heartbeat yet; cron has not run since deployment"],
      warnings: [],
    };
  }

  const errors: string[] = [];
  const warnings: string[] = [];
  const lastCronAt = typeof hb.lastCronAt === "string" ? hb.lastCronAt : "";
  const lastCronMs = Date.parse(lastCronAt);
  const ageMs = Number.isFinite(lastCronMs) ? Math.max(0, nowMs - lastCronMs) : Number.POSITIVE_INFINITY;
  const ageSeconds = Number.isFinite(ageMs) ? Math.round(ageMs / 1000) : undefined;
  const status = typeof hb.status === "string" ? hb.status : "unknown";

  if (!Number.isFinite(lastCronMs)) {
    errors.push("heartbeat is missing a valid lastCronAt");
  } else if (ageMs > HEALTH_STALE_MS) {
    errors.push(`cron heartbeat is stale (${Math.round(ageMs / 60_000)}m old)`);
  }

  if (status === "started") {
    if (Number.isFinite(ageMs) && ageMs > HEALTH_STARTED_STUCK_MS) {
      errors.push(`cron appears stuck after start heartbeat (${Math.round(ageMs / 60_000)}m old)`);
    } else if (errors.length === 0) {
      warnings.push("cron run is still in progress");
    }
    return {
      ok: errors.length === 0,
      status: errors.length > 0 ? "error" : "warn",
      errors,
      warnings,
      ageSeconds,
    };
  }

  if (status === "error" || status === "aborted") {
    const lastErrorAt = typeof hb.lastErrorAt === "string" ? Date.parse(hb.lastErrorAt) : Number.NaN;
    const errorAgeMs = Number.isFinite(lastErrorAt) ? nowMs - lastErrorAt : 0;
    if (!Number.isFinite(lastErrorAt) || errorAgeMs <= HEALTH_ERROR_FRESH_MS) {
      errors.push(typeof hb.lastError === "string" ? hb.lastError : `last cron status is ${status}`);
    }
  }

  if (status === "pre-publish" && Number.isFinite(ageMs) && ageMs > HEALTH_PREPUBLISH_STUCK_MS) {
    errors.push(`cron appears stuck after pre-publish heartbeat (${Math.round(ageMs / 60_000)}m old)`);
  }

  if (hb.queueMode !== "enabled") {
    errors.push(`summary queue is ${String(hb.queueMode ?? "unknown")}`);
  }

  if (hb.copilotOk === false) {
    warnings.push("Copilot token exchange failed; summaries may not refresh");
  }

  const sourcesAttempted =
    typeof hb.sourcesAttempted === "number" && Number.isFinite(hb.sourcesAttempted) ? hb.sourcesAttempted : 0;
  const sourcesOk = typeof hb.sourcesOk === "number" && Number.isFinite(hb.sourcesOk) ? hb.sourcesOk : 0;
  const sourcesFailed = Array.isArray(hb.sourcesFailed) ? hb.sourcesFailed.length : 0;
  if (sourcesAttempted > 0 && sourcesOk === 0) {
    errors.push("all source collection attempts failed");
  } else if (sourcesFailed > 0) {
    warnings.push(`${sourcesFailed} source collection error(s) in the latest batch`);
  }

  const fallbackPercent =
    typeof hb.fallbackPercent === "number" && Number.isFinite(hb.fallbackPercent) ? hb.fallbackPercent : 0;
  if (fallbackPercent >= 25) {
    warnings.push(`summary fallback rate is high (${fallbackPercent}%)`);
  }

  return {
    ok: errors.length === 0,
    status: errors.length > 0 ? "error" : warnings.length > 0 ? "warn" : "ok",
    errors,
    warnings,
    ageSeconds,
  };
}

/**
 * Send one preselected final-entry batch to SUMMARY_QUEUE. Returns the number
 * actually enqueued without recomputing or clamping the candidate population.
 * No-op when disabled or when the queue binding is missing.
 */
async function enqueueSummaryJobBatch(
  env: PublisherEnv,
  batch: SummaryJobBatch,
): Promise<number> {
  if (env.ENABLE_SUMMARY_QUEUE !== "1") return 0;
  if (!env.SUMMARY_QUEUE) {
    console.warn("[worker] ENABLE_SUMMARY_QUEUE=1 but SUMMARY_QUEUE binding missing");
    return 0;
  }
  const candidates = batch.jobs;
  if (batch.eligibleCount > 0) {
    console.log(
      `[worker] summary queue candidates=${batch.eligibleCount}, enqueue=${candidates.length}, start=${batch.startIndex}, estimatedDrainHours=${batch.drainEstimateHours}`,
    );
  }

  // Queue.sendBatch caps at 100 messages and 256 KB per call. Chunk so the
  // producer can keep sending large backfill waves without hitting
  // "Payload Too Large".
  if (candidates.length === 0) return 0;
  const CHUNK = 100;
  for (let i = 0; i < candidates.length; i += CHUNK) {
    const slice = candidates.slice(i, i + CHUNK);
    try {
      await env.SUMMARY_QUEUE.sendBatch(slice.map((body) => ({ body })));
    } catch (err) {
      console.warn(`[worker] summary queue enqueue skipped: ${err}`);
      return i;
    }
  }
  return candidates.length;
}

// ---------- Body pipeline (body-file Phase B, LL-115) -----------------------

export interface BodyPipelineResult {
  /** Final in-memory union; the Publisher writes only changed ID-hash shards. */
  payload: BodiesPayload;
  changed: boolean;
  enqueued: number;
  health: {
    bodyQueueMode: string;
    bodyEnqueueCap: number;
    bodyEnqueueCandidates: number;
    bodyEnqueued: number;
    bodyBacklog: number;
    bodyQueueDrainEstimateHours: number;
    bodyLookupCount: number;
    /** KV lookups made by the chat backfill lane (CHAT_LOOKUP_CAP). */
    chatLookupCount: number;
    /** Cache chats rejected by provenance or structure; never published. */
    chatCompatibilityRejected: number;
    /** Rejected cache chats that cannot be regenerated from source context. */
    chatRepairBlocked: number;
    /** Repairable missing chats seen in this run's bounded KV lookup window. */
    chatRepairCandidates: number;
    /** Bounded body jobs reserved to regenerate missing or rejected chats. */
    chatRepairEnqueued: number;
    chatRepairPendingIds: string[];
    bodyPendingLookupCount: number;
    bodyMergePendingIds: string[];
    bodyMerged: number;
    bodyPruned: number;
    bodiesTotal: number;
    bodyRetentionDays: number;
    bodyRetentionEligible: number;
    /** Operational size target for data/bodies.json (LL-411). */
    bodyBudgetTargetBytes: number;
    /** Exact serialized byte length of the committed bodies.json this run. */
    bodyBudgetBytes: number;
    bodyShardBytes: number[];
    bodyStorageMode: BodyStorageMode;
    /** Records pruned this run for being over the byte budget (separate from
     * bodyPruned, which counts not-live / product-conflict pruning). */
    bodyBudgetPruned: number;
    /** Ids pruned by budget this run; read back next run to avoid
     * regenerating a body that would just be evicted again. */
    bodyBudgetEvictedIds: string[];
  };
}

function isUsableBodyCacheEntry(
  job: BodyJob,
  candidate: BodyCacheEntry | undefined,
  publisherContractFingerprint: string,
): boolean {
  return (
    bodyCacheEntryMatchesPublisherContract(
      candidate,
      publisherContractFingerprint,
    ) &&
    isGroundedBodyCacheEntry(job.entry, candidate) &&
    !hasKnownProductBodyRecordConflict(job.entry, candidate)
  );
}

function canRegenerateChat(entry: NormalizedEntry): boolean {
  return (
    hasSufficientBodySourceGrounding(entry) &&
    hasUsableGroundedBilingualSummary(entry, entry)
  );
}

export function selectBodyJobsToEnqueue(
  selection: Pick<
    BodyPipelineSelection,
    "pendingJobs" | "candidateJobs"
  >,
  hits: ReadonlyMap<string, BodyCacheEntry>,
  publisherContractFingerprint: string,
  enqueueCap: number,
): BodyJob[] {
  const rejectedPending = selection.pendingJobs.filter((job) => {
    const hit = hits.get(job.url);
    return Boolean(
      hit &&
      !isUsableBodyCacheEntry(
        job,
        hit,
        publisherContractFingerprint,
      )
    );
  });
  const missingCandidates = selection.candidateJobs.filter((job) =>
    !isUsableBodyCacheEntry(
      job,
      hits.get(job.url),
      publisherContractFingerprint,
    )
  );
  const unique = new Map<string, BodyJob>();
  for (const job of [...rejectedPending, ...missingCandidates]) {
    if (!unique.has(job.entry.id)) unique.set(job.entry.id, job);
  }
  return [...unique.values()].slice(
    0,
    Math.max(0, Math.floor(enqueueCap)),
  );
}

/**
 * Body-file pipeline (LL-115). Runs after the index payload is built:
 *   1. Merge newly generated bodies (`b:` KV) into data/bodies.json and prune
 *      bodies whose entry is no longer live.
 *   2. Enqueue live entries that have a real summary but no body yet.
 *
 * Queue lookup/enqueue is gated behind ENABLE_BODY_QUEUE. Canonical ID
 * inheritance is not: a conflict must stop the publish, and a safe transfer
 * must reach the shards even when the Queue is unavailable.
 */
export async function runBodyPipeline(
  env: PublisherEnv,
  liveEntries: readonly NormalizedEntry[],
  existingBodiesContent: string | null,
  generatedAt: string,
  publisherContractFingerprint: string,
  options: {
    existingBodyPayload?: BodiesPayload;
    existingStorageMode?: BodyStorageMode;
    previousEntries?: readonly NormalizedEntry[];
    previousPendingIds?: readonly string[];
    previousChatRepairIds?: readonly string[];
    previousBudgetEvictedIds?: readonly string[];
    enqueueCap?: number;
    /** The article excerpt lane's body batch (bodyBoundExcerptPriority); enqueued first. */
    preferredCandidateIds?: readonly string[];
    /** Shared selection clock (same round-robin window as the lane's selection). */
    nowMs?: number;
    /**
     * `b:` KV records the article excerpt lane already read for its pinned
     * batch. Only hits are reused: a record found before the lane is still
     * the same record now, while a miss may have been written by the body
     * consumer since, so misses are read again here.
     */
    prefetchedBodyLookup?: { hits: ReadonlyMap<string, BodyCacheEntry> };
  } = {},
): Promise<BodyPipelineResult> {
  const retentionDays = Math.max(
    1,
    Number(env.BODY_RETENTION_DAYS ?? DEFAULT_BODY_RETENTION_DAYS),
  );
  const referenceMs = Date.parse(generatedAt);
  const retentionNowMs =
    options.nowMs ?? (Number.isFinite(referenceMs) ? referenceMs : Date.now());
  const retainedEntries = liveEntries.filter((entry) =>
    isBodyRetentionEligible(
      entry,
      retentionNowMs,
      retentionDays,
    ),
  );
  const budgetTargetBytes = bodyBudgetTarget(
    env.BODY_BUDGET_TARGET_BYTES,
    DEFAULT_BODY_BUDGET_TARGET_BYTES,
  );
  const parsedExistingForFallback = options.existingBodyPayload ?? parseBodies(existingBodiesContent);
  const bodyAliases = buildCanonicalBodyAliases(options.previousEntries ?? [], retainedEntries);
  const bodyIdentity = reconcileBodyIdentity(
    parsedExistingForFallback,
    bodyAliases,
    new Set(retainedEntries.map((entry) => entry.id)),
    generatedAt,
    options.previousEntries,
    retainedEntries,
  );
  const previousPendingIds = mapCanonicalBodyIds(options.previousPendingIds ?? [], bodyAliases);
  const previousChatRepairIds = mapCanonicalBodyIds(options.previousChatRepairIds ?? [], bodyAliases);
  const previousBudgetEvictedIds = mapCanonicalBodyIds(options.previousBudgetEvictedIds ?? [], bodyAliases);
  const existingStorageMode = options.existingStorageMode ?? "legacy";
  const disabled = (mode: string): BodyPipelineResult => {
    const budget = bodyIdentity.changed && existingStorageMode === "shards-v1"
      ? enforceShardedBodiesBudget(bodyIdentity.payload, retainedEntries, budgetTargetBytes)
      : null;
    const payload = budget?.payload ?? bodyIdentity.payload;
    const shardBytes = existingStorageMode === "shards-v1"
      ? serializedShardByteLengths(payload)
      : [];
    const bytes = existingStorageMode === "shards-v1"
      ? shardBytes.reduce((total, size) => total + size, 0)
      : serializedByteLength(payload);
    return {
      payload,
      changed: bodyIdentity.changed || Boolean(budget?.changed),
      enqueued: 0,
      health: {
        bodyQueueMode: mode,
        bodyEnqueueCap: 0,
        bodyEnqueueCandidates: 0,
        bodyEnqueued: 0,
        bodyBacklog: 0,
        bodyQueueDrainEstimateHours: 0,
        bodyLookupCount: 0,
        chatLookupCount: 0,
        chatCompatibilityRejected: 0,
        chatRepairBlocked: 0,
        chatRepairCandidates: 0,
        chatRepairEnqueued: 0,
        chatRepairPendingIds: [],
        bodyPendingLookupCount: 0,
        bodyMergePendingIds: [],
        bodyMerged: 0,
        bodyPruned: bodyIdentity.pruned,
        bodiesTotal: payload.count,
        bodyRetentionDays: retentionDays,
        bodyRetentionEligible: retainedEntries.length,
        bodyBudgetTargetBytes: existingStorageMode === "legacy"
          ? LEGACY_BODY_BUDGET_TARGET_BYTES
          : budgetTargetBytes,
        bodyBudgetBytes: bytes,
        bodyShardBytes: shardBytes,
        bodyStorageMode: existingStorageMode,
        bodyBudgetPruned: budget?.prunedIds.length ?? 0,
        bodyBudgetEvictedIds: carryForwardBudgetEvictedIds(
          previousBudgetEvictedIds,
          retainedEntries,
          bodiesPresentSet(payload),
          budget?.prunedIds ?? [],
        ),
      },
    };
  };

  if (env.ENABLE_BODY_QUEUE !== "1") return disabled("disabled");
  if (!env.BODY_QUEUE) {
    console.warn("[worker] ENABLE_BODY_QUEUE=1 but BODY_QUEUE binding missing");
    return disabled("missing-binding");
  }

  try {
    const parsedBodies = bodyIdentity.payload;
    const sanitizedBodies = pruneInvalidBodyRecords(
      parsedBodies,
      retainedEntries,
      generatedAt,
    );
    const existingBodies = sanitizedBodies.payload;
    const present = bodiesPresentSet(existingBodies);
    const retainedEntriesById = new Map(retainedEntries.map((entry) => [entry.id, entry]));
    const retainedIds = new Set(retainedEntries.map((e) => e.id));

    // Current candidates still use one selection for lookup and enqueue
    // (LL-116). Jobs emitted by the previous Publisher run get one priority
    // lookup first, so completed Queue work is folded into bodies.json before
    // the round-robin window advances. A pending miss is not carried again.
    // Entries the previous run's budget enforcement evicted are excluded from
    // new candidates (LL-411) so a deterministically lowest-priority record
    // does not get regenerated only to be evicted again this run.
    const lookupCap = Math.max(0, Number(env.BODY_LOOKUP_CAP ?? 10));
    const configuredEnqueueCap = Math.max(0, Number(env.BODY_ENQUEUE_MAX_NEW ?? 10));
    const enqueueCap = Math.min(
      configuredEnqueueCap,
      Math.max(0, Math.floor(options.enqueueCap ?? configuredEnqueueCap)),
    );
    const selection = selectBodyPipelineJobs(
      retainedEntries,
      present,
      previousPendingIds,
      lookupCap,
      {
        publisherContractFingerprint,
        excludeBudgetEvictedIds: previousBudgetEvictedIds,
        preferredCandidateIds: options.preferredCandidateIds ?? [],
        ...(options.nowMs !== undefined ? { nowMs: options.nowMs } : {}),
      },
    );

    // 1) Merge: read `b:` KV for the selected entries and fold any freshly
    //    generated bodies into bodies.json (prune happens in mergeBodies).
    const prefetched = options.prefetchedBodyLookup;
    const urlsToRead = selection.lookupJobs
      .map((j) => j.url)
      .filter((url) => !(prefetched?.hits.has(url) ?? false));
    const freshHits = urlsToRead.length
      ? await getBodyCacheEntries(env.SUMMARY_CACHE, urlsToRead)
      : new Map<string, BodyCacheEntry>();
    const hits = new Map<string, BodyCacheEntry>(freshHits);
    for (const job of selection.lookupJobs) {
      const pre = prefetched?.hits.get(job.url);
      if (pre && !hits.has(job.url)) hits.set(job.url, pre);
    }
    const newBodies: NewBody[] = [];
    const normalCacheMissingChat: BodyJob[] = [];
    let chatCompatibilityRejected = 0;
    for (const job of selection.lookupJobs) {
      const candidate = hits.get(job.url);
      const hit = isUsableBodyCacheEntry(
        job,
        candidate,
        publisherContractFingerprint,
      )
        ? candidate
        : undefined;
      if (hit) {
        const chat = bodyCacheChatForPublisher(hit, publisherContractFingerprint);
        if (hit.chat && !chat) chatCompatibilityRejected += 1;
        if (!chat) normalCacheMissingChat.push(job);
        newBodies.push({
          id: job.entry.id,
          bodyJa: hit.bodyJa,
          bodyEn: hit.bodyEn,
          ...(chat ? {
            chat,
            publisherContractFingerprint: hit.publisherContractFingerprint,
            articleChatRevision: hit.articleChatRevision,
          } : {}),
          // Stage-2 fields (editorial-stage2.ts) travel with their provenance;
          // mergeBodies decides whether this build may store them.
          ...editorialCacheFieldsForMerge(hit),
          model: hit.model,
          cachedAt: hit.cachedAt,
        });
      }
    }
    // 1a) Chat backfill lane (bounded): entries whose bodies.json record is a
    //     real body but has no article chat yet. The local backfill
    //     (scripts/backfill-article-chats.mts) writes body+chat entries into
    //     the same `b:` KV keys for the pre-feature corpus; this lane reads
    //     them back so mergeBodies grafts ONLY the chat onto the existing
    //     record and the published prose never churns. Once every record has
    //     a chat the candidate set is empty and the lane costs nothing.
    // Default 120: the backfilled corpus is ~1,000 chats, so the catch-up
    // completes within a working day of hourly runs; once every record has a
    // chat the candidate set is empty and the lane costs nothing. Reads only
    // (LL-043 budgets writes), so the higher cap is safe.
    const chatLookupCap = Math.max(0, Number(env.CHAT_LOOKUP_CAP ?? 120));
    // Counted separately from bodyLookupCount: the telemetry invariant
    // (tests/data-schema.test.ts) is bodyMerged <= bodyLookupCount +
    // chatLookupCount, since chat grafts also increment mergeBodies' added.
    let chatLookupCount = 0;
    const chatRepairCandidates: BodyJob[] = [];
    const previousChatRepairSet = new Set(previousChatRepairIds);
    if (chatLookupCap > 0) {
      const alreadyLookedUp = new Set(selection.lookupJobs.map((job) => job.entry.id));
      const missingChat = retainedEntries
        .filter((entry) => {
          if (alreadyLookedUp.has(entry.id)) return false;
          const record = existingBodies.bodies[entry.id];
          return Boolean(record && isRealBody(record) && !validateArticleChat(record.chat));
        })
        .sort((a, b) =>
          String(a.publishedAt ?? a.collectedAt ?? "").localeCompare(
            String(b.publishedAt ?? b.collectedAt ?? ""),
          ),
        );
      const pendingChat = missingChat.filter((entry) => previousChatRepairSet.has(entry.id));
      const others = missingChat.filter((entry) => !previousChatRepairSet.has(entry.id));
      const start = roundRobinStart(retentionNowMs, others.length, chatLookupCap);
      const chatCandidates = [
        ...pendingChat.slice(0, chatLookupCap),
        ...Array.from(
          { length: Math.min(others.length, Math.max(0, chatLookupCap - pendingChat.length)) },
          (_, offset) => others[(start + offset) % others.length]!,
        ),
      ];
      chatLookupCount = chatCandidates.length;
      if (chatCandidates.length > 0) {
        const chatHits = await getBodyCacheEntries(
          env.SUMMARY_CACHE,
          chatCandidates.map((entry) => entry.url),
        );
        for (const entry of chatCandidates) {
          const hit = chatHits.get(entry.url);
          const chat = bodyCacheChatForPublisher(hit, publisherContractFingerprint);
          if (hit?.chat && !chat) chatCompatibilityRejected += 1;
          const job = bodyJobForEntry(entry, publisherContractFingerprint);
          if (hit && isUsableBodyCacheEntry(job, hit, publisherContractFingerprint) && chat) {
            newBodies.push({
              id: entry.id,
              bodyJa: hit.bodyJa,
              bodyEn: hit.bodyEn,
              chat,
              publisherContractFingerprint: hit.publisherContractFingerprint,
              articleChatRevision: hit.articleChatRevision,
              model: hit.model,
              cachedAt: hit.cachedAt,
            });
          } else if (hit || !previousChatRepairSet.has(entry.id)) {
            // A pending miss gets one lookup before returning to the normal
            // round-robin window; an incompatible hit is retried immediately.
            chatRepairCandidates.push(job);
          }
        }
      }
    }

    const merge = mergeBodiesWithGuards(
      existingBodies,
      newBodies,
      retainedIds,
      generatedAt,
      retainedEntries,
    );

    // 1b) Enforce the operational byte budget (LL-411): a separate layer on
    //     top of isBodyRetentionEligible. An entry can be boolean-eligible
    //     (evergreen/importance>=2/recent) yet still get pruned here if the
    //     merged payload is over budget and it is the deterministic
    //     lowest-priority record present. Evergreen is pruned LAST (highest
    //     priority) but is NOT exempt: if every lower tier has already been
    //     removed and the payload is still over budget, evergreen is pruned
    //     too, as a last resort (LL-411 follow-up 2).
    const budget = enforceShardedBodiesBudget(merge.payload, retainedEntries, budgetTargetBytes);

    // 2) Missing chats get the shared body Queue slots that new bodies leave
    //    empty, five at most. An article without a body comes first: a repair
    //    costs a whole body job and adds a chat to a page that already has its
    //    body, while the other page has only a summary (measured 2026-12-26:
    //    5 of the 35 slots of the last eight runs went to repairs with about
    //    290 articles waiting for a body). These are ordinary body jobs: the
    //    consumer writes a fresh body+chat cache, but mergeBodies keeps
    //    already-published prose intact. This is bounded even if an old
    //    consumer overwrites the same KV key.
    let chatRepairBlocked = 0;
    const repairableJobs = [...new Map(
      [...chatRepairCandidates, ...normalCacheMissingChat].map((job) => [job.entry.id, job]),
    ).values()]
      .filter((job) => {
        const record = budget.payload.bodies[job.entry.id];
        if (!isRealBody(record) || validateArticleChat(record.chat)) return false;
        const entry = retainedEntriesById.get(job.entry.id);
        if (!entry || !canRegenerateChat(entry)) {
          chatRepairBlocked += 1;
          return false;
        }
        return true;
      })
      // Chats the last repair did not fix go last. With two slots, two chats that
      // fail every time would block all the others.
      .sort((a, b) =>
        Number(previousChatRepairSet.has(a.entry.id)) - Number(previousChatRepairSet.has(b.entry.id)));
    const newBodyJobs = selectBodyJobsToEnqueue(
      selection,
      hits,
      publisherContractFingerprint,
      enqueueCap,
    );
    const repairSlots = Math.max(0, enqueueCap - newBodyJobs.length);
    const repairJobs = repairableJobs.slice(0, Math.min(5, repairSlots));
    // Stage 2 is asked for on NEW bodies of importance-3 entries only. Chat
    // repair jobs stay standard jobs: their prose is discarded on merge, so a
    // stage-2 run for them would be paid for and thrown away.
    const bodyJobs = newBodyJobs.slice(0, enqueueCap - repairJobs.length).map((job) => {
      const entry = retainedEntriesById.get(job.entry.id);
      const editorial = entry ? editorialStage2Request(entry, liveEntries) : undefined;
      return editorial ? { ...job, editorial } : job;
    });
    const toEnqueue = [...bodyJobs, ...repairJobs];
    let enqueued = 0;
    if (toEnqueue.length > 0) {
      const CHUNK = 100;
      for (let i = 0; i < toEnqueue.length; i += CHUNK) {
        const slice = toEnqueue.slice(i, i + CHUNK);
        try {
          await env.BODY_QUEUE.sendBatch(slice.map((body) => ({ body })));
          enqueued += slice.length;
        } catch (err) {
          console.warn(`[worker] body queue enqueue skipped: ${err}`);
          break;
        }
      }
    }
    const totalPruned = bodyIdentity.pruned + sanitizedBodies.pruned + merge.pruned;
    if (chatCompatibilityRejected || chatRepairBlocked) {
      console.warn(
        `[worker] chat cache compatibility: rejected=${chatCompatibilityRejected}, unrepairable=${chatRepairBlocked}, repairJobs=${repairJobs.length}`,
      );
    }
    if (selection.eligibleCount > 0 || sanitizedBodies.changed || merge.changed || budget.changed) {
      console.log(
        `[worker] body pipeline: backlog=${selection.eligibleCount}, pendingLookup=${selection.pendingJobs.length}, candidateLookup=${selection.candidateJobs.length}, chatLookup=${chatLookupCount}, chatRepair=${repairJobs.length}, merged=${merge.added}, pruned=${totalPruned}, budgetPruned=${budget.prunedIds.length}, budgetBytes=${budget.bytes}/${budgetTargetBytes}, enqueue=${enqueued}, enqueueCap=${enqueueCap}`,
      );
    }

    const finalBodiesPresent = bodiesPresentSet(budget.payload);
    const remainingBacklog = retainedEntries.filter((entry) =>
      needsBody(entry, finalBodiesPresent)
    ).length;
    const persistedBudgetEvictedIds = carryForwardBudgetEvictedIds(
      previousBudgetEvictedIds,
      retainedEntries,
      finalBodiesPresent,
      budget.prunedIds,
    );
    return {
      payload: budget.payload,
      changed: bodyIdentity.changed || sanitizedBodies.changed || merge.changed || budget.changed,
      enqueued,
      health: {
        bodyQueueMode: "enabled",
        bodyEnqueueCap: enqueueCap,
        bodyEnqueueCandidates: toEnqueue.length,
        bodyEnqueued: enqueued,
        bodyBacklog: remainingBacklog,
        bodyQueueDrainEstimateHours: enqueueCap > 0
          ? Math.ceil(remainingBacklog / enqueueCap)
          : 0,
        bodyLookupCount: selection.lookupJobs.length,
        chatLookupCount,
        chatCompatibilityRejected,
        chatRepairBlocked,
        chatRepairCandidates: repairableJobs.length,
        chatRepairEnqueued: Math.max(0, enqueued - bodyJobs.length),
        chatRepairPendingIds: toEnqueue.slice(0, enqueued)
          .filter((job) => repairJobs.includes(job))
          .map((job) => job.entry.id),
        bodyPendingLookupCount: selection.pendingJobs.length,
        bodyMergePendingIds: bodyJobs.slice(0, enqueued).map((job) => job.entry.id),
        bodyMerged: merge.added,
        bodyPruned: totalPruned,
        bodiesTotal: budget.payload.count,
        bodyRetentionDays: retentionDays,
        bodyRetentionEligible: retainedEntries.length,
        bodyBudgetTargetBytes: budgetTargetBytes,
        bodyBudgetBytes: budget.bytes,
        bodyShardBytes: budget.fileBytes,
        bodyStorageMode: "shards-v1",
        bodyBudgetPruned: budget.prunedIds.length,
        bodyBudgetEvictedIds: persistedBudgetEvictedIds,
      },
    };
  } catch (err) {
    console.warn(`[worker] body pipeline error (non-fatal): ${err}`);
    return disabled("error");
  }
}

// ---------- Worker entry points ---------------------------------------------

export default {
  // Await runHarness directly: the scheduled handler itself can use the full
  // cron wall-time budget. ctx.waitUntil is bounded to a short window after
  // invocation end, which previously cancelled mid-collection (LL-033).
  async scheduled(
    _event: ScheduledController,
    env: PublisherEnv,
    _ctx: ExecutionContext,
  ): Promise<void> {
    try {
      await runHarness(env);
    } catch (err) {
      const stack = err instanceof Error && err.stack ? err.stack : String(err);
      console.error("[worker] fatal:", stack);
      await writeFailureHeartbeat(env, err, "scheduled");
      throw err;
    }
  },

  // Manual trigger: `curl -X POST https://<worker>.workers.dev/run -H "x-trigger-token: ..."`
  // Returns 202 immediately; the harness runs in background via ctx.waitUntil.
  async fetch(req: Request, env: PublisherEnv, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(req.url);
    if (url.pathname === "/run" && req.method === "POST") {
      const authHeader = req.headers.get("x-trigger-token");
      if (!authHeader || authHeader !== env.GH_TOKEN) {
        return new Response("unauthorized", { status: 401 });
      }
      ctx.waitUntil(
        runHarness(env).catch(async (err) => {
          console.error("[worker] manual run fatal:", err);
          await writeFailureHeartbeat(env, err, "manual-run");
        }),
      );
      return Response.json({ ok: true, status: "accepted", note: "running in background; check git log" }, { status: 202 });
    }
    // Option B diagnostic: probe Worker -> Copilot connectivity with full
    // timing/header capture. Returns observations as JSON so we can compare
    // to local curl behavior without relying on tail timing.
    //   curl -X POST https://<worker>/diag/copilot -H "x-trigger-token: ..."
    if (url.pathname === "/diag/copilot" && req.method === "POST") {
      const authHeader = req.headers.get("x-trigger-token");
      if (!authHeader || authHeader !== env.GH_TOKEN) {
        return new Response("unauthorized", { status: 401 });
      }
      const observations: Record<string, unknown> = {};
      // Query param ?big=1 sends a max_tokens=2400 bilingual prompt to mimic
      // the real summarize workload.
      const big = url.searchParams.get("big") === "1";
      try {
        const tExchangeStart = Date.now();
        const token = await resolveCopilotToken(env.COPILOT_PAT);
        observations.tokenExchangeMs = Date.now() - tExchangeStart;
        observations.tokenLength = token.length;
        observations.mode = big ? "big(2400)" : "min(10)";
        // Single chat completion to measure E2E reachability.
        const controller = new AbortController();
        const timeoutMs = 28_000;
        const timer = setTimeout(() => controller.abort("timeout"), timeoutMs);
        const tFetchStart = Date.now();
        try {
          const body = big
            ? {
                model: env.SUMMARIZE_MODEL || "claude-sonnet-5",
                temperature: 0.2,
                max_tokens: 2400,
                messages: [
                  {
                    role: "system",
                    content:
                      "あなたは技術記事を日本語と英語の両方で要約するエディターです。指示された JSON 形式のみを返してください。",
                  },
                  {
                    role: "user",
                    content:
                      '以下の記事を日英二言語で要約。JSON: {"titleJa":"...","summaryJa":"...","summaryEn":"...","bodyJa":"...(約400字)","bodyEn":"...(about 400 words)","importance":1,"extraTags":[]}\n\nタイトル: Claude Opus 4.7 announcement\n本文: Anthropic released Claude Opus 4.7 with improvements to coding, reasoning, and tool use. The model achieves state-of-the-art on SWE-bench, supports 1M context, and includes new capabilities for agentic workflows.',
                  },
                ],
              }
            : {
                model: env.SUMMARIZE_MODEL || "claude-sonnet-5",
                max_tokens: 10,
                messages: [{ role: "user", content: "Reply with exactly: OK" }],
              };
          const res = await fetch(COPILOT_ENDPOINT, {
            method: "POST",
            signal: controller.signal,
            headers: {
              authorization: `Bearer ${token}`,
              "content-type": "application/json",
              ...COPILOT_HEADERS,
            },
            body: JSON.stringify(body),
          });
          observations.fetchMs = Date.now() - tFetchStart;
          observations.status = res.status;
          observations.statusText = res.statusText;
          observations.responseHeaders = Object.fromEntries(res.headers.entries());
          const text = await res.text();
          observations.bodyPreview = text.slice(0, 300);
        } catch (err) {
          observations.fetchMs = Date.now() - tFetchStart;
          observations.fetchError = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
          observations.aborted = controller.signal.aborted;
          observations.abortReason = controller.signal.aborted ? String(controller.signal.reason) : null;
        } finally {
          clearTimeout(timer);
        }
      } catch (err) {
        observations.tokenExchangeError =
          err instanceof Error ? `${err.name}: ${err.message}` : String(err);
      }
      return Response.json(observations, { status: 200 });
    }
    // Option B diagnostic: time each source in the current batch (or all
    // sources with ?all=1) and return per-source ok/duration/count/error.
    // Lets us see whether collection alone is busting wall-time/subrequest
    // budget and which source(s) are responsible.
    //   curl -X POST https://<worker>/diag/collect -H "x-trigger-token: ..."
    if (url.pathname === "/diag/collect" && req.method === "POST") {
      const authHeader = req.headers.get("x-trigger-token");
      if (!authHeader || authHeader !== env.GH_TOKEN) {
        return new Response("unauthorized", { status: 401 });
      }
      const all = url.searchParams.get("all") === "1";
      const onlyId = url.searchParams.get("only");
      const allSources = listSources().filter((s) => s.id !== "user-opml");
      const batchIndex = sourceBatchIndexAt(Date.now());
      const sources = onlyId
        ? allSources.filter((s) => s.id === onlyId)
        : all
        ? allSources
        : allSources.filter((_, i) => i % SOURCE_BATCHES === batchIndex);
      const collectedAt = new Date().toISOString();
      const tStart = Date.now();
      const settled = await Promise.all(
        sources.map(async (s) => {
          const t = Date.now();
          try {
            const raw = await s.collect(s);
            return {
              id: s.id,
              ok: true as const,
              count: raw.length,
              durationMs: Date.now() - t,
            };
          } catch (err) {
            return {
              id: s.id,
              ok: false as const,
              durationMs: Date.now() - t,
              error: err instanceof Error ? `${err.name}: ${err.message}` : String(err),
            };
          }
        }),
      );
      const totalMs = Date.now() - tStart;
      const okCount = settled.filter((r) => r.ok).length;
      const totalEntries = settled.reduce((acc, r) => acc + (r.ok ? r.count : 0), 0);
      return Response.json(
        {
          collectedAt,
          batchIndex: batchIndex + 1,
          mode: all ? "all" : "current-batch",
          sourceCount: sources.length,
          okCount,
          totalEntries,
          totalMs,
          slowest: [...settled].sort((a, b) => b.durationMs - a.durationMs).slice(0, 5),
          failed: settled.filter((r) => !r.ok),
          all: settled,
        },
        { status: 200 },
      );
    }
    // Force-run a specific batch (or natural batch) with AWAIT, so the HTTP
    // response blocks until the harness completes (no waitUntil cancellation).
    // Use to recover sources from batches that were lost during outage.
    //   curl -X POST "https://<worker>/diag/run-batch?batch=3" \
    //     -H "x-trigger-token: ..." --max-time 180
    // Subrequest profiling is on by default; append `&profile=0` to disable.
    // Response includes `fetchProfile` with total subrequests, byHost,
    // byBucket (host + first path segment), slowest URLs, and errors.
    if (url.pathname === "/diag/run-batch" && req.method === "POST") {
      const authHeader = req.headers.get("x-trigger-token");
      if (!authHeader || authHeader !== env.GH_TOKEN) {
        return new Response("unauthorized", { status: 401 });
      }
      const batchParam = url.searchParams.get("batch");
      const batchOverride = batchParam !== null ? Number(batchParam) : undefined;
      if (batchOverride !== undefined && !Number.isInteger(batchOverride)) {
        return new Response("invalid batch param", { status: 400 });
      }
      const profile = url.searchParams.get("profile") !== "0";
      const t = Date.now();

      // Wrap globalThis.fetch to count subrequests by host + path-prefix so we
      // can see where the 1000-per-invocation budget is being spent. LL-036.
      const originalFetch = globalThis.fetch;
      const fetchLog: Array<{ url: string; method: string; status: number; ms: number }> = [];
      if (profile) {
        const wrapped: typeof fetch = async (input, init) => {
          const start = Date.now();
          const reqUrl =
            typeof input === "string"
              ? input
              : input instanceof URL
                ? input.toString()
                : (input as Request).url;
          const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
          try {
            const res = await originalFetch(input as RequestInfo, init);
            fetchLog.push({ url: reqUrl, method, status: res.status, ms: Date.now() - start });
            return res;
          } catch (err) {
            fetchLog.push({ url: reqUrl, method, status: -1, ms: Date.now() - start });
            throw err;
          }
        };
        (globalThis as { fetch: typeof fetch }).fetch = wrapped;
      }

      const buildProfile = () => {
        const byHost = new Map<string, number>();
        const byBucket = new Map<string, number>();
        for (const e of fetchLog) {
          let host = e.url;
          let bucket = e.url;
          try {
            const u = new URL(e.url);
            host = u.host;
            const seg = u.pathname.split("/").filter(Boolean)[0] ?? "";
            bucket = `${u.host}/${seg}`;
          } catch {}
          byHost.set(host, (byHost.get(host) ?? 0) + 1);
          byBucket.set(bucket, (byBucket.get(bucket) ?? 0) + 1);
        }
        const sortDesc = (m: Map<string, number>) =>
          [...m.entries()].sort((a, b) => b[1] - a[1]).map(([k, v]) => ({ key: k, count: v }));
        return {
          total: fetchLog.length,
          byHost: sortDesc(byHost),
          byBucket: sortDesc(byBucket).slice(0, 30),
          slowest: [...fetchLog].sort((a, b) => b.ms - a.ms).slice(0, 20),
          errors: fetchLog.filter((e) => e.status < 0 || e.status >= 500).slice(0, 30),
        };
      };

      try {
        const result = await runHarness(env, { batchOverride });
        return Response.json(
          {
            ok: true,
            batchOverride,
            elapsedMs: Date.now() - t,
            ...result,
            ...(profile ? { fetchProfile: buildProfile() } : {}),
          },
          { status: 200 },
        );
      } catch (err) {
        return Response.json(
          {
            ok: false,
            batchOverride,
            elapsedMs: Date.now() - t,
            error: err instanceof Error ? `${err.name}: ${err.message}` : String(err),
            ...(profile ? { fetchProfile: buildProfile() } : {}),
          },
          { status: 500 },
        );
      } finally {
        if (profile) {
          (globalThis as { fetch: typeof fetch }).fetch = originalFetch;
        }
      }
    }
    // Public health endpoint — exposes cron heartbeat for the status page.
    // No auth required; the response contains only operational metrics.
    //   curl https://tech-dashboard-harness.himiyosh.workers.dev/health
    if (url.pathname === "/health" && req.method === "GET") {
      const hb = await env.SUMMARY_CACHE.get(HEARTBEAT_KEY, "json") as Record<string, unknown> | null;
      const health = evaluateHarnessHealth(hb);
      const body = JSON.stringify({
        ...(hb ?? {}),
        ...health,
        ...(health.errors[0] ? { error: health.errors[0] } : {}),
      });
      return new Response(body, {
        status: health.ok ? 200 : 503,
        headers: {
          "content-type": "application/json;charset=UTF-8",
          "access-control-allow-origin": "*",
          "cache-control": "no-store",
        },
      });
    }
    return new Response(
      "tech-dashboard harness worker. POST /run (auth: x-trigger-token) to trigger.",
      { status: 200 },
    );
  },
} satisfies ExportedHandler<PublisherEnv>;
