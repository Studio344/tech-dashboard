/**
 * tech-dashboard-summarizer — Cloudflare Worker Queue consumer.
 *
 * Receives one entry per invocation from the SUMMARY_QUEUE producer
 * (tech-dashboard-harness). For each message:
 *   0. Ack without generating when KV already holds a summary the publisher
 *      would use, or when the daily KV write cap is known to be reached.
 *   1. Call the Anthropic Claude API (worker/src/anthropic-client.ts) with the
 *      compact bilingual summary prompt. The key is the ANTHROPIC_API_KEY
 *      secret; without it the job fails with an explicit setup error.
 *   2. If the response is incomplete, retry once with a compact recovery prompt.
 *   3. Parse the response and write it into SUMMARY_CACHE KV under the entry URL.
 *   4. Log one usage record with the tokens and the result of every Claude call
 *      (usage-log.ts), whatever the outcome.
 *
 * Why a separate Worker (LL-037):
 *   The harness Worker hit Cloudflare's default 30 s/invocation CPU cap when
 *   running summarize alongside publishHistoryFiles. Splitting summarize into
 *   its own Queue consumer gives summary generation an isolated retry and
 *   timeout budget.
 *
 * Failure handling:
 *   - API timeout / error / missing key: throw -> Cloudflare Queues retries
 *     with exponential backoff (max_retries=2, see wrangler.toml).
 *   - Incomplete model output: retry once in-process, telling the model what
 *     the validators rejected. If the output is still empty or unparseable,
 *     hand the message back to Cloudflare Queues.
 *   - A well-formed summary that the validators still reject: ack and record a
 *     "rejected" issue with the reason codes. The publisher re-enqueues the
 *     entry on a later run; redelivery and the DLQ add nothing for it.
 *   - Every retry and rejection is added to the marker's recentFailures list;
 *     the publisher keeps those URLs out of the Queue for its cooldown.
 *   - KV daily write cap: ack, and stop generating in this isolate until the
 *     cap resets at 00:00 UTC, because nothing generated could be stored.
 *   - After max_retries, message goes to the DLQ for manual triage.
 */
import type { NormalizedEntry } from "../../harness/types.ts";
import {
  findVerbatimSourceReuse,
  hasUsableBilingualSummary,
  hasUsableGroundedBilingualSummary,
} from "../../harness/pipeline/summary-quality.ts";
import {
  findSummaryGroundingIssues,
  hasSufficientSourceGrounding,
} from "../../harness/pipeline/source-grounding.ts";
import { buildSummaryPrompt, parseResponse } from "../../worker/src/prompt.ts";
import { isUsableSummaryCacheEntry, type SummaryJob } from "../../worker/src/summary-queue.ts";
import {
  countSummaryFailures,
  isFinalSummaryDelivery,
  MAX_SUMMARY_FAILURES,
  readSummaryFailures,
  SUMMARIZER_ISSUE_KEY as ISSUE_KEY,
  SUMMARY_FAILURE_RETENTION_MS,
} from "../../worker/src/summary-cooldown.ts";
import {
  type CacheEntry,
  getCacheEntry,
  putCacheEntry,
  UNVERSIONED_JOB_FINGERPRINT,
} from "../../worker/src/kv-cache.ts";
import {
  AnthropicAnswerError,
  callAnthropicText,
  DEFAULT_ANTHROPIC_MODEL,
  describeAnthropicFailure,
  type AnthropicEffort,
  type AnthropicUsage,
  parseAnthropicEffort,
  parseModelChain,
  parsePositiveInt,
  readAnthropicKey,
  requireAnthropicKey,
  ANTHROPIC_API_KEY_MISSING,
} from "../../worker/src/anthropic-client.ts";
import { buildSummaryUsageRecord, type SummaryCall, type SummaryOutcome } from "./usage-log.ts";

interface Env {
  SUMMARY_CACHE: KVNamespace;
  /** Secret (`wrangler secret put ANTHROPIC_API_KEY`). Required. */
  ANTHROPIC_API_KEY?: string;
  /** Claude model id (default claude-opus-5-5). */
  SUMMARIZE_MODEL?: string;
  /** Comma-separated ordered fallback Claude models tried when a call errors
   * or the output stays incomplete. See parseModelChain. */
  SUMMARIZE_MODEL_FALLBACKS?: string;
  /** low | medium | high | xhigh | max (default medium). */
  SUMMARIZE_EFFORT?: string;
  SUMMARIZE_TIMEOUT_MS?: string;
  /** Covers thinking + answer (default 16000). */
  SUMMARIZE_MAX_TOKENS?: string;
}

const SYSTEM_PROMPT =
  "You are a bilingual technical editor. Always return only the JSON object the user requested. Do not include code fences, prose preface, or commentary. Use natural Japanese for *Ja fields and native English for *En fields.";

export type { SummaryJob } from "../../worker/src/summary-queue.ts";

const DEFAULT_TIMEOUT_MS = 120_000;
// max_tokens covers thinking + the visible answer on current Claude models.
const DEFAULT_MAX_TOKENS = 16_000;
const DEFAULT_EFFORT: AnthropicEffort = "medium";
const ISSUE_TTL_SECONDS = SUMMARY_FAILURE_RETENTION_MS / 1000;
const RECENT_ISSUE_MS = 60 * 60_000;
const ERROR_REPEAT_THRESHOLD = 3;
type IssueScope = "entry" | "runtime";
const RECOVERY_TIMEOUT_MS = 90_000;

const DAY_MS = 24 * 60 * 60_000;
const WRITE_CAP_RESET_GRACE_MS = 10 * 60_000;
/**
 * No generation before this time, because KV refused a write for the day.
 * Isolate memory on purpose: once the cap is reached no marker can be written
 * to KV. A new isolate starts at 0 and pays for a generation to find out, or
 * for two when they overlap.
 */
let generationPausedUntilMs = 0;

/** Never an IncompleteSummaryError: its text holds the URL, which the feed chose. */
function isKvWriteCapError(err: unknown): boolean {
  return (
    !(err instanceof IncompleteSummaryError) &&
    issueSummary(err).includes("KV put() limit exceeded")
  );
}

/** Pause until the cap resets at 00:00 UTC; briefly if it should just have. */
function pauseGenerationForWriteCap(nowMs: number): void {
  const dayStart = Math.floor(nowMs / DAY_MS) * DAY_MS;
  generationPausedUntilMs =
    nowMs - dayStart < WRITE_CAP_RESET_GRACE_MS
      ? nowMs + WRITE_CAP_RESET_GRACE_MS
      : dayStart + DAY_MS;
}

async function callModel(
  config: SummaryLlmConfig,
  model: string,
  prompt: string,
  timeoutMs: number,
): Promise<{ entry: CacheEntry; usage: AnthropicUsage | null }> {
  const result = await callAnthropicText(
    {
      model,
      systemPrompt: SYSTEM_PROMPT,
      userPrompt: prompt,
      maxTokens: config.maxTokens,
      effort: config.effort,
    },
    { anthropicKey: config.anthropicKey, timeoutMs },
  );
  return {
    entry: {
      ...parseResponse(result.text),
      // The model that actually answered (differs after a refusal fallback).
      model: result.model,
      cachedAt: new Date().toISOString(),
    },
    usage: result.usage,
  };
}

export function isCompleteCacheEntry(entry: CacheEntry): boolean {
  return Boolean(
    entry.titleJa.trim() &&
      entry.summaryJa.trim() &&
      entry.summaryEn.trim() &&
      entry.bodyJa.trim() &&
      entry.bodyEn.trim(),
  );
}

/**
 * The dashboard publishes a real (non-fallback) entry from the SUMMARY alone:
 * a Japanese title plus a JA and EN summary. The long bilingual body is shown
 * only on the article detail page and is acceptable as a deterministic fallback
 * until a real one is generated. So the queue consumer must persist an entry as
 * soon as the summary is complete — discarding a perfectly good summary because
 * the (longest, most truncation-prone) body field came back empty was the main
 * generation bottleneck: most fallback entries had NO KV summary at all and
 * stayed boilerplate forever (LL-104).
 */
export function isSummaryComplete(
  entry: CacheEntry,
  source: Partial<NormalizedEntry> = {},
): boolean {
  return Boolean(
    entry.titleJa.trim() &&
      hasUsableGroundedBilingualSummary(source, validatedSummaryFields(entry, source)),
  );
}

function validatedSummaryFields(entry: CacheEntry, source: Partial<NormalizedEntry>) {
  return {
    ...entry,
    title: source.title,
    titleJa: entry.titleJa || source.titleJa,
    titleEn: source.titleEn,
  };
}

const REQUIRED_SUMMARY_FIELDS = ["titleJa", "summaryJa", "summaryEn"] as const;

/**
 * Why an answer failed isSummaryComplete, as stable codes for the issue marker
 * and for the recovery prompt. `missing-*` means the model returned no usable
 * JSON for that field (empty or unparseable output). Every other code means a
 * well-formed summary was rejected by a validator.
 */
export function describeSummaryRejection(
  entry: CacheEntry,
  source: Partial<NormalizedEntry> = {},
): string[] {
  const missing = REQUIRED_SUMMARY_FIELDS.filter((field) => !entry[field].trim());
  if (missing.length > 0) return missing.map((field) => `missing-${field}`);
  const generated = validatedSummaryFields(entry, source);
  const reasons = [
    ...(hasUsableBilingualSummary(generated) ? [] : ["unusable-summary-text"]),
    ...findSummaryGroundingIssues(source, generated).map((issue) => `${issue.code}:${issue.field}`),
    ...findVerbatimSourceReuse(source, generated).map((issue) => `${issue.code}:${issue.field}`),
  ];
  return reasons.length > 0 ? reasons : ["unclassified"];
}

const REJECTION_GUIDANCE: ReadonlyArray<readonly [prefix: string, guidance: string]> = [
  [
    "missing-",
    "The previous answer was empty or was not one parseable JSON object with non-empty titleJa, summaryJa and summaryEn.",
  ],
  [
    "unusable-summary-text",
    "A summary was a placeholder, only repeated the title, or contained feed boilerplate or a script other than Japanese and English.",
  ],
  [
    "commercial-plan-conflict",
    "The source describes a paid plan or pricing. Both summaries must name the plan or pricing, the market the plan targets when the source names one, and a price, payment method or cost detail from the source.",
  ],
  [
    "platform-expansion-conflict",
    "The source describes an existing product expanding to another platform. Both summaries must name that platform and present it as an expansion, not as a first launch.",
  ],
  [
    "verbatim-source-reuse",
    "A summary reproduced the source excerpt. Rewrite it in your own words.",
  ],
];

/**
 * The summary prompt plus what the validators rejected in the previous answer.
 * Repeating the identical prompt after a validator rejection asked the model
 * the same question again without telling it what was wrong.
 */
export function buildRecoveryPrompt(prompt: string, reasons: readonly string[]): string {
  const guidance = REJECTION_GUIDANCE.filter(([prefix]) =>
    reasons.some((reason) => reason.startsWith(prefix))
  ).map(([, text]) => `- ${text}`);
  if (guidance.length === 0) return prompt;
  return [
    prompt,
    ``,
    `Your previous answer was rejected by the automated validator (${reasons.join(", ")}):`,
    ...guidance,
    `Return a corrected JSON object that stays within the facts of the source.`,
  ].join("\n");
}

/**
 * The answer never satisfied isSummaryComplete. `validatorRejected` separates a
 * well-formed summary that the validators refused (the same entry tends to fail
 * the same way again) from an empty or unparseable output (transient).
 */
export class IncompleteSummaryError extends Error {
  readonly reasons: readonly string[];
  readonly validatorRejected: boolean;

  constructor(url: string, reasons: readonly string[]) {
    super(`incomplete summary for ${url} (${reasons.join(", ")})`);
    this.reasons = reasons;
    this.validatorRejected = !reasons.some((reason) => reason.startsWith("missing-"));
  }
}

export interface SummaryLlmConfig {
  anthropicKey: string;
  effort: AnthropicEffort;
  chain: string[];
  maxTokens: number;
}

/** Settings shared by the queue path and /health; never touches the key. */
function resolveSummarySettings(env: Env): Omit<SummaryLlmConfig, "anthropicKey"> {
  return {
    effort: parseAnthropicEffort(env.SUMMARIZE_EFFORT, DEFAULT_EFFORT),
    chain: parseModelChain(
      env.SUMMARIZE_MODEL || DEFAULT_ANTHROPIC_MODEL,
      env.SUMMARIZE_MODEL_FALLBACKS,
    ),
    maxTokens: parsePositiveInt(env.SUMMARIZE_MAX_TOKENS, DEFAULT_MAX_TOKENS, "SUMMARIZE_MAX_TOKENS"),
  };
}

/**
 * Claude API settings for one job. Throws the explicit setup error when the
 * ANTHROPIC_API_KEY secret is missing, and on any invalid model / effort /
 * token setting, so a misconfiguration fails visibly instead of silently.
 */
export function resolveSummaryLlmConfig(env: Env): SummaryLlmConfig {
  return { anthropicKey: requireAnthropicKey(env), ...resolveSummarySettings(env) };
}

/** Adds every Claude call to `calls`, so that the caller has them after a throw. */
async function processJob(env: Env, job: SummaryJob, calls: SummaryCall[]): Promise<void> {
  // Per-URL KV (LL-038): single KV.put per entry, no read-modify-write.
  // Each key is independent so parallel consumer invocations can never clobber
  // each other's writes.

  const config = resolveSummaryLlmConfig(env);
  const { chain } = config;
  const timeoutMs = Number(env.SUMMARIZE_TIMEOUT_MS ?? DEFAULT_TIMEOUT_MS);
  if (!hasSufficientSourceGrounding(job.entry)) {
    throw new Error(`insufficient source grounding for ${job.url}`);
  }

  // The publisher checks KV for a bounded window only, and the same URL can be
  // queued twice before the first job is done, so check again before paying. A
  // failed read throws: without KV the new summary could not be stored either.
  const stored = await getCacheEntry(env.SUMMARY_CACHE, job.url);
  if (isUsableSummaryCacheEntry(stored, job.entry, job.publisherContractFingerprint)) {
    console.log(`[summarizer] skip ${job.url}: a usable summary is already stored`);
    await clearIssue(env, job.url);
    return;
  }

  // Summary-only prompt (LL-106). the Claude fallback emits opaque reasoning
  // tokens that count against max_tokens; asking for a long bilingual body in
  // the same call exhausts the budget and the chat endpoint returns
  // {"choices":[]} (empty) -> "incomplete summary" -> ZERO summaries written.
  // We request only title + JA/EN summary so reasoning + answer fit. Long-form
  // body generation is handled by the separate body-file pipeline.
  //
  // One attempt per model in the configured chain; a single-model chain keeps
  // the historical same-model retry so behavior without fallbacks is
  // unchanged. Later attempts use the tighter recovery timeout: they exist to
  // rescue the entry, not to double the invocation's worst-case wall time.
  const attempts = chain.length === 1 ? [chain[0]!, chain[0]!] : chain;
  const summaryPrompt = buildSummaryPrompt(job.entry);
  let entry: CacheEntry | undefined;
  let rejection: string[] = [];
  let lastError: unknown;
  for (const [attemptIndex, attemptModel] of attempts.entries()) {
    if (attemptIndex > 0) {
      console.warn(
        `[summarizer] attempt ${attemptIndex + 1}/${attempts.length} (${attemptModel}) for ${job.url}: previous output was incomplete or failed`,
      );
    }
    try {
      const answer = await callModel(
        config,
        attemptModel,
        // After a rejected answer, say what was rejected. After an API error
        // there is nothing to report, so the plain prompt is sent again.
        buildRecoveryPrompt(summaryPrompt, rejection),
        attemptIndex === 0 ? timeoutMs : Math.min(timeoutMs, RECOVERY_TIMEOUT_MS),
      );
      entry = answer.entry;
      if (isSummaryComplete(entry, job.entry)) {
        calls.push({ model: attemptModel, result: "accepted", reasons: [], usage: answer.usage });
        break;
      }
      rejection = describeSummaryRejection(entry, job.entry);
      calls.push({ model: attemptModel, result: "rejected", reasons: rejection, usage: answer.usage });
    } catch (err) {
      // A per-model API failure (unsupported model, 4xx/5xx, timeout) advances
      // the chain instead of failing the job: that is what the fallbacks are
      // for. If every model errored, rethrow the last error below so Queue
      // retry semantics stay exactly as before.
      lastError = err;
      entry = undefined;
      rejection = [];
      calls.push({
        model: attemptModel,
        result: "failed",
        reasons: [describeAnthropicFailure(err)],
        usage: err instanceof AnthropicAnswerError ? err.usage : null,
      });
    }
  }
  if (!entry) throw lastError ?? new Error(`all summary models failed for ${job.url}`);

  // Persist as soon as the summary is complete, even if the long-form body is
  // still missing after all recovery attempts. The collector merges entries on
  // title+summaryJa+summaryEn and fills bodies deterministically; throwing away
  // a complete summary because the body truncated left most fallback entries
  // with no KV summary at all and was the real "stuck summaries" cause (LL-104).
  if (!isSummaryComplete(entry, job.entry)) {
    throw new IncompleteSummaryError(job.url, describeSummaryRejection(entry, job.entry));
  }

  await putCacheEntry(env.SUMMARY_CACHE, job.url, {
    ...entry,
    publisherContractFingerprint:
      job.publisherContractFingerprint ?? UNVERSIONED_JOB_FINGERPRINT,
  });
  await clearIssue(env, job.url);
}

function issueSummary(err: unknown): string {
  const text = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
  return text.slice(0, 500);
}

function classifyIssueScope(err: unknown): IssueScope {
  return issueSummary(err).toLowerCase().includes("incomplete summary for ")
    ? "entry"
    : "runtime";
}

function issueScopeFromRecord(issue: Record<string, unknown> | null): IssueScope {
  if (issue?.scope === "entry" || issue?.scope === "runtime") return issue.scope;
  return classifyIssueScope(issue?.error ?? "");
}

async function writeIssue(
  env: Env,
  status: "retry" | "deferred" | "rejected",
  job: SummaryJob,
  err: unknown,
  /** The Queue's delivery count; a retry of the last one goes to the dead-letter queue. */
  attempts = 1,
): Promise<void> {
  try {
    const deadLettered = status === "retry" && isFinalSummaryDelivery(attempts);
    const existing = await env.SUMMARY_CACHE.get<Record<string, unknown>>(ISSUE_KEY, "json");
    const scope = classifyIssueScope(err);
    const sameIssue =
      existing?.status === status &&
      existing?.url === job.url &&
      issueScopeFromRecord(existing) === scope;
    const repeatCount =
      sameIssue && typeof existing?.repeatCount === "number" && Number.isFinite(existing.repeatCount)
        ? existing.repeatCount + 1
        : 1;
    const nowMs = Date.now();
    const at = new Date(nowMs).toISOString();
    const recentFailures = [
      ...(status === "deferred"
        ? []
        : [{ url: job.url, status, at, ...(deadLettered ? { deadLettered } : {}) }]),
      ...readSummaryFailures(existing, nowMs, SUMMARY_FAILURE_RETENTION_MS).filter(
        ({ url }) => url !== job.url,
      ),
    ].slice(0, MAX_SUMMARY_FAILURES);
    await env.SUMMARY_CACHE.put(
      ISSUE_KEY,
      JSON.stringify({
        ok: status === "deferred" || scope === "entry" || repeatCount < ERROR_REPEAT_THRESHOLD,
        status,
        ...(deadLettered ? { deadLettered } : {}),
        scope,
        at,
        url: job.url,
        source: job.entry.source,
        category: job.entry.category,
        repeatCount,
        error: issueSummary(err),
        recentFailures,
      }),
      { expirationTtl: ISSUE_TTL_SECONDS },
    );
  } catch (issueErr) {
    if (isKvWriteCapError(issueErr)) pauseGenerationForWriteCap(Date.now());
    console.warn("[summarizer] issue heartbeat write failed:", issueErr);
  }
}

async function clearIssue(env: Env, url: string): Promise<void> {
  try {
    const existing = await env.SUMMARY_CACHE.get<Record<string, unknown>>(ISSUE_KEY, "json");
    // Any other success leaves the marker alone: the publisher looks cooling
    // URLs up in KV anyway, so a stale record only costs one read.
    if (existing?.url !== url) return;
    const recentFailures = readSummaryFailures(
      existing,
      Date.now(),
      SUMMARY_FAILURE_RETENTION_MS,
    ).filter((failure) => failure.url !== url);
    if (recentFailures.length === 0) {
      await env.SUMMARY_CACHE.delete(ISSUE_KEY);
    } else {
      await env.SUMMARY_CACHE.put(ISSUE_KEY, JSON.stringify({ recentFailures }), {
        expirationTtl: ISSUE_TTL_SECONDS,
      });
    }
  } catch (issueErr) {
    if (isKvWriteCapError(issueErr)) pauseGenerationForWriteCap(Date.now());
    console.warn("[summarizer] issue heartbeat clear failed:", issueErr);
  }
}

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    if (url.pathname === "/health" && req.method === "GET") {
      const cache = env.SUMMARY_CACHE;
      const cacheBinding = Boolean(cache);
      const marker = cache
        ? await cache.get<Record<string, unknown>>(ISSUE_KEY, "json")
        : null;
      // Counts only: the URLs stay in KV. `recentFailureCount` is `total`,
      // kept under its old name for the production monitor.
      const recentFailures = countSummaryFailures(marker, Date.now());
      const recentFailureCount = recentFailures.total;
      // The latest failure only; a marker without one just carries the list.
      const { recentFailures: _list, ...latest } = marker ?? {};
      const issue = Object.keys(latest).length > 0 ? latest : null;
      const issueAt = typeof issue?.at === "string" ? Date.parse(issue.at) : Number.NaN;
      const recentIssue = Number.isFinite(issueAt) && Date.now() - issueAt <= RECENT_ISSUE_MS;
      const issueStatus = typeof issue?.status === "string" ? issue.status : null;
      const issueScope = issueScopeFromRecord(issue);
      const repeatCount =
        typeof issue?.repeatCount === "number" && Number.isFinite(issue.repeatCount)
          ? issue.repeatCount
          : recentIssue && issueStatus === "retry"
          ? 1
          : 0;
      const issueSeverity =
        recentIssue &&
        issueStatus === "retry" &&
        issueScope === "runtime" &&
        repeatCount >= ERROR_REPEAT_THRESHOLD
          ? "error"
          : recentIssue
          ? "warn"
          : "ok";
      const anthropicSecretConfigured = readAnthropicKey(env) !== null;
      let settings: ReturnType<typeof resolveSummarySettings> | null = null;
      let configError: string | null = null;
      try {
        settings = resolveSummarySettings(env);
      } catch (err) {
        configError = err instanceof Error ? err.message : String(err);
      }
      const ok =
        cacheBinding && anthropicSecretConfigured && settings !== null && issueSeverity !== "error";
      return Response.json(
        {
          ok,
          role: "queue-consumer",
          provider: "anthropic",
          model: settings?.chain[0] ?? null,
          modelFallbacks: settings?.chain.slice(1) ?? [],
          effort: settings?.effort ?? null,
          timeoutMs: Number(env.SUMMARIZE_TIMEOUT_MS ?? DEFAULT_TIMEOUT_MS),
          maxTokens: settings?.maxTokens ?? null,
          cacheBinding,
          anthropicSecretConfigured,
          configError: configError ?? (anthropicSecretConfigured ? null : ANTHROPIC_API_KEY_MISSING),
          recentIssue,
          issueSeverity,
          issueScope,
          recentFailureCount,
          recentFailures,
          issue,
        },
        {
          status: ok ? 200 : 503,
          headers: {
            "access-control-allow-origin": "*",
            "cache-control": "no-store",
          },
        },
      );
    }
    return new Response("tech-dashboard summarizer worker. Queue consumer is active.", {
      status: 200,
      headers: { "content-type": "text/plain;charset=UTF-8" },
    });
  },

  async queue(batch: MessageBatch<SummaryJob>, env: Env): Promise<void> {
    for (const msg of batch.messages) {
      const calls: SummaryCall[] = [];
      let outcome: SummaryOutcome;
      try {
        if (Date.now() < generationPausedUntilMs) {
          console.warn(
            `[summarizer] ack ${msg.body.url}: daily KV write cap reached, not generating before ${new Date(generationPausedUntilMs).toISOString()}`,
          );
          outcome = "paused";
        } else {
          await processJob(env, msg.body, calls);
          outcome = "stored";
        }
        msg.ack();
      } catch (err) {
        const summary = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
        // LL-043: KV daily write cap (1000/day on free tier) returns
        // "KV put() limit exceeded for the day". Retrying just burns through
        // max_retries and pushes the message to the DLQ — which is exactly
        // what we don't want for a transient daily-rate problem. Ack instead;
        // the next cron run after UTC midnight will re-enqueue any still-
        // fallback entry. The runs before that enqueue it too, so stop
        // generating until then.
        if (isKvWriteCapError(err)) {
          pauseGenerationForWriteCap(Date.now());
          console.warn(`[summarizer] ack ${msg.body.url}: daily KV write cap reached, will retry tomorrow`);
          await writeIssue(env, "deferred", msg.body, summary);
          msg.ack();
          outcome = "deferred";
        } else if (err instanceof IncompleteSummaryError && err.validatorRejected) {
          // Every in-process attempt returned a well-formed summary that the
          // validators refused, the last one after being told why. Redelivery
          // repeats the same calls against the same source and validators, and
          // the DLQ has no consumer (measured 2026-12-23: 72 messages reached
          // it in 24 h against 3 successful deletes). Ack instead: the
          // publisher re-enqueues the entry while it still lacks a summary,
          // after the cooldown it applies to every URL in the issue marker.
          console.warn(`[summarizer] ack ${msg.body.url}: ${summary}; left to the publisher's next enqueue`);
          await writeIssue(env, "rejected", msg.body, summary);
          msg.ack();
          outcome = "rejected";
        } else {
          console.warn(`[summarizer] retry ${msg.body.url}: ${summary}`);
          await writeIssue(env, "retry", msg.body, summary, msg.attempts);
          msg.retry();
          outcome = "retry";
        }
      }
      // After the ack or retry, so that logging cannot change either.
      console.log(buildSummaryUsageRecord(msg.body, msg.attempts, outcome, calls));
    }
  },
} satisfies ExportedHandler<Env, SummaryJob>;
