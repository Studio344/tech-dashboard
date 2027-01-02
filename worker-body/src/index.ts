/**
 * tech-dashboard-body — Cloudflare Worker Queue consumer (body-file Phase B, LL-115).
 *
 * Receives one entry per invocation from the BODY_QUEUE producer
 * (tech-dashboard-harness). For each message:
 *   1. Generate the Japanese body and the English body as TWO SEPARATE
 *      plain-text calls to the Anthropic Claude API (claude-opus-5-5 by
 *      default, worker/src/anthropic-client.ts). The key is the
 *      ANTHROPIC_API_KEY secret; without it the job fails with an explicit
 *      setup error.
 *   2. Write { bodyJa, bodyEn, model, cachedAt } to the SUMMARY_CACHE KV
 *      namespace under a `b:` per-URL key.
 *   3. Log one usage record with the tokens and the result of every Claude
 *      call (usage-log.ts), whatever the outcome.
 *
 * A NEW body job of an importance-3 entry asks for editorial stage 2
 * (worker/src/editorial-stage2.ts, on with BODY_EDITORIAL_STAGE2=1): the
 * article's full text is fetched and a signed feature article in Japanese
 * (worker/src/feature-article.ts, by one of the AI writers of
 * worker/src/writers.ts) plus the English body and summary are written from
 * it, then checked sentence by sentence by another model. When any of that
 * fails, the job continues with step 1 as usual.
 *
 * Why a separate Worker (mirrors the summarizer, LL-037/LL-108):
 *   Body generation is the heaviest LLM work (two long opus calls per entry).
 *   Keeping it in its own Queue consumer (a) leaves the finally-stable
 *   summarizer untouched, (b) gives body jobs an independent timeout/retry
 *   budget, and (c) isolates body throughput tuning from summaries.
 *
 * Why two single-language calls (LL-106/LL-115):
 *   Asking a reasoning model for both long bodies in one JSON response risks
 *   the reasoning-loop-empties failure. Two plain-text single-language calls
 *   each finish cleanly (verified by live API probe).
 *
 * Failure handling: API timeout/error/missing key -> throw -> Cloudflare Queues
 * retries with backoff; KV daily write cap -> ack and retry tomorrow (LL-043);
 * persistent failure -> DLQ. A job whose source is too thin, or whose answers
 * the validators refused (BodyRejectedError) -> ack and record a "rejected"
 * issue: redelivery repeats the same paid calls against the same source and
 * validators, and the publisher enqueues the entry again while it still lacks
 * a body. Every retry and rejection is added to the marker's recentFailures
 * list (worker/src/body-failures.ts); /health and the publisher's
 * `health.bodyFailures` count them. Unlike the summarizer (LL-504), this
 * consumer does not read KV before it generates, and it keeps generating
 * after the write cap.
 */
import {
  type BodyJob,
  type EditorialStage2Request,
  buildBodyPromptEn,
  buildBodyPromptJa,
  cleanBodyText,
} from "../../worker/src/body-generate.ts";
import { fetchArticleFullText } from "../../worker/src/article-excerpt.ts";
import {
  buildStage2BodyPromptEn,
  decideStage2,
  fullTextShortDetail,
  isFullTextShort,
  parseStage2Body,
  parseVerification,
  readStage2Request,
  validateEditorialFields,
  VERIFIER_SYSTEM_PROMPT,
  type EditorialFields,
  type Stage2Decision,
} from "../../worker/src/editorial-stage2.ts";
import {
  buildFeaturePromptJa,
  buildFeatureVerificationPrompt,
  featureFocusItems,
  featureLengthPlan,
  featureRejectionDetails,
  featureSentences,
  featureSourceCount,
  featureSummaryText,
  misattributedFacts,
  parseFeature,
  parseUncitedFacts,
  withSourceNumbers,
  type FeatureDraft,
  type ParsedFeature,
} from "../../worker/src/feature-article.ts";
import { assignWriter } from "../../worker/src/writers.ts";
import {
  buildBodyUsageRecord,
  type BodyCall,
  type BodyCallKind,
  type BodyOutcome,
  type Stage2Report,
} from "./usage-log.ts";
import {
  hasMaterialBodyGroundingConflict,
  hasSufficientBodySourceGrounding,
  type SourceGroundingInput,
} from "../../harness/pipeline/source-grounding.ts";
import {
  DEPLOYED_ARTICLE_CHAT_REVISION,
  DEPLOYED_EDITORIAL_REVISION,
  isCurrentArticleChatJob,
  isCurrentEditorialJob,
  type BodyCacheEntry,
  putBodyCacheEntry,
} from "../../worker/src/body-cache.ts";
import { looksCompleteBodyText } from "../../worker/src/bodies-file.ts";
import {
  BODY_FAILURE_RETENTION_MS,
  BODY_ISSUE_KEY as ISSUE_KEY,
  countBodyFailures,
  isFinalBodyDelivery,
  MAX_BODY_FAILURES,
  readBodyFailures,
} from "../../worker/src/body-failures.ts";
import {
  countFeatureOutcomes,
  FEATURE_OUTCOME_KEY,
  FEATURE_OUTCOME_TTL_SECONDS,
  featureOutcomeFrom,
  type FeatureOutcomeDetail,
  withFeatureOutcome,
} from "../../worker/src/feature-outcomes.ts";
import { UNVERSIONED_JOB_FINGERPRINT } from "../../worker/src/kv-cache.ts";
import { DEPLOYED_PUBLISHER_FINGERPRINT } from "../../worker/src/publisher-contract.ts";
import {
  ANTHROPIC_API_KEY_MISSING,
  AnthropicAnswerError,
  callAnthropicText,
  DEFAULT_ANTHROPIC_MODEL,
  describeAnthropicFailure,
  type AnthropicEffort,
  parseAnthropicEffort,
  parseModelChain,
  parsePositiveInt,
  readAnthropicKey,
  requireAnthropicKey,
} from "../../worker/src/anthropic-client.ts";
import {
  buildArticleChatPrompt,
  chatGroundingText,
  parseArticleChat,
  validateArticleChat,
  type ArticleChatTurn,
} from "../../worker/src/article-chat.ts";

interface Env {
  SUMMARY_CACHE: KVNamespace;
  /** Secret (`wrangler secret put ANTHROPIC_API_KEY`). Required. */
  ANTHROPIC_API_KEY?: string;
  /** Claude model id (default claude-opus-5-5). */
  BODY_MODEL?: string;
  /** Comma-separated ordered fallback Claude models tried when a call errors. */
  BODY_MODEL_FALLBACKS?: string;
  /** low | medium | high | xhigh | max (default high). */
  BODY_EFFORT?: string;
  BODY_TIMEOUT_MS?: string;
  /** Covers thinking + answer (default 16000). */
  BODY_MAX_TOKENS?: string;
  /** "1" turns editorial stage 2 on for importance-3 jobs; anything else is off. */
  BODY_EDITORIAL_STAGE2?: string;
  /** Claude model of the independent check. Must write none of the text. */
  BODY_VERIFY_MODEL?: string;
  /** low | medium | high | xhigh | max (default medium). */
  BODY_VERIFY_EFFORT?: string;
  /**
   * How many feature articles (stage 2) may be STARTED per calendar month
   * (UTC); default 60. "0" starts none: every job gets the standard format.
   */
  BODY_FEATURE_MONTHLY_CAP?: string;
}

const BODY_SYSTEM_PROMPT =
  "You are a professional technology editor. Return only the plain-text body the user requested — no JSON, no code fences, no preamble.";

const DEFAULT_TIMEOUT_MS = 180_000;
// max_tokens covers thinking + the visible answer on current Claude models.
const DEFAULT_MAX_TOKENS = 16_000;
const DEFAULT_EFFORT: AnthropicEffort = "high";
const DEFAULT_VERIFY_EFFORT: AnthropicEffort = "medium";
/**
 * The monthly ceiling of feature attempts. The cost estimate of the format
 * (docs/09-editorial-quality-plan.md 6.6) is made for 40-60 importance-3
 * articles a month; this is what keeps a busier month inside it.
 */
const DEFAULT_FEATURE_MONTHLY_CAP = 60;
const FEATURE_COUNT_KEY_PREFIX = "body.feature-count.v1:";
/** Longer than any month, so a counter outlives the month it counts. */
const FEATURE_COUNT_TTL_SECONDS = 40 * 86_400;
const ISSUE_TTL_SECONDS = BODY_FAILURE_RETENTION_MS / 1000;
const RECENT_ISSUE_MS = 60 * 60_000;
const ERROR_REPEAT_THRESHOLD = 3;
type IssueScope = "entry" | "runtime";
// A body must be at least this many characters to count as real (guards against
// a near-empty response slipping through as "complete").
const MIN_BODY_CHARS = 120;

/**
 * The job cannot get a body from this delivery for a reason that redelivery
 * does not change: the source excerpt is too thin to write from, or every
 * model of the chain answered and a validator refused the answer (too short,
 * cut off, or in conflict with the source). The Queue handler acks these
 * instead of retrying them into the dead-letter queue, which has no consumer
 * (measured 2026-12-28: 9 messages in it, 6 of them moved there in 24 h).
 * An API error, a refusal or a max_tokens cut-off is not one of these and is
 * still retried.
 */
export class BodyRejectedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BodyRejectedError";
  }
}

/** Every Claude call of one delivery and what became of stage 2, for the usage record. */
interface JobTrace {
  calls: BodyCall[];
  stage2: Stage2Report;
}

function newTrace(): JobTrace {
  return { calls: [], stage2: { status: "skipped", reason: "not-requested" } };
}

/** An answer came back and is not used: its tokens are spent all the same. */
function reject(call: BodyCall, reason: string): void {
  call.result = "rejected";
  call.reasons = [reason];
}

/**
 * One Claude call, added to the trace whether it answers or fails. Throws what
 * the API client throws (error, refusal, truncation).
 */
async function callTracked(
  config: BodyLlmConfig,
  trace: JobTrace,
  kind: BodyCallKind,
  model: string,
  prompt: string,
  timeoutMs: number,
  overrides: { systemPrompt?: string; effort?: AnthropicEffort } = {},
): Promise<{ text: string; call: BodyCall }> {
  try {
    const result = await callAnthropicText(
      {
        model,
        systemPrompt: overrides.systemPrompt ?? BODY_SYSTEM_PROMPT,
        userPrompt: prompt,
        maxTokens: config.maxTokens,
        effort: overrides.effort ?? config.effort,
      },
      { anthropicKey: config.anthropicKey, timeoutMs },
    );
    const call: BodyCall = { kind, model, result: "accepted", reasons: [], usage: result.usage };
    trace.calls.push(call);
    return { text: result.text, call };
  } catch (err) {
    trace.calls.push({
      kind,
      model,
      result: "failed",
      reasons: [describeAnthropicFailure(err)],
      usage: err instanceof AnthropicAnswerError ? err.usage : null,
    });
    throw err;
  }
}

/**
 * One plain-text Claude call. Returns the cleaned body string and throws on an
 * API error, refusal, truncation or a near-empty answer, so the model chain /
 * Cloudflare Queues retry takes over instead of persisting a bad body.
 */
async function callBodyModel(
  config: BodyLlmConfig,
  trace: JobTrace,
  kind: BodyCallKind,
  model: string,
  prompt: string,
  timeoutMs: number,
): Promise<{ text: string; call: BodyCall }> {
  const { text, call } = await callTracked(config, trace, kind, model, prompt, timeoutMs);
  const content = cleanBodyText(text);
  if (content.length < MIN_BODY_CHARS) {
    reject(call, "short-body");
    throw new BodyRejectedError(`empty/short body (${content.length} chars)`);
  }
  return { text: content, call };
}

export function isBodyEntryComplete(
  entry: { bodyJa: string; bodyEn: string },
  source?: SourceGroundingInput,
): boolean {
  const structurallyComplete = Boolean(
    entry.bodyJa.trim().length >= MIN_BODY_CHARS &&
    entry.bodyEn.trim().length >= MIN_BODY_CHARS,
  );
  if (!structurallyComplete) return false;
  if (!source) return true;
  return (
    hasSufficientBodySourceGrounding(source) &&
    !hasMaterialBodyGroundingConflict(source, entry)
  );
}

export function buildBodyCacheEntry(
  job: BodyJob,
  bodyJa: string,
  bodyEn: string,
  model: string,
  cachedAt = new Date().toISOString(),
  chat?: ArticleChatTurn[],
  editorial?: EditorialFields,
): BodyCacheEntry {
  const acceptedChat = isCurrentArticleChatJob(job) ? validateArticleChat(chat) : null;
  const acceptedEditorial = isCurrentEditorialJob(job) ? validateEditorialFields(editorial) : null;
  return {
    bodyJa,
    bodyEn,
    ...(acceptedChat ? { chat: acceptedChat, articleChatRevision: DEPLOYED_ARTICLE_CHAT_REVISION } : {}),
    ...(acceptedEditorial
      ? { ...acceptedEditorial, editorialRevision: DEPLOYED_EDITORIAL_REVISION }
      : {}),
    model,
    cachedAt,
    publisherContractFingerprint:
      job.publisherContractFingerprint ?? UNVERSIONED_JOB_FINGERPRINT,
  };
}

/**
 * Best-effort article chat (worker/src/article-chat.ts). One bilingual JSON
 * call on the SAME model that produced the bodies. Every failure mode —
 * API error, malformed JSON, wrong structure, grounding conflict — returns
 * undefined instead of throwing: the chat is presentation garnish and must
 * never fail, retry, or DLQ a job whose bodies already succeeded.
 */
async function generateArticleChat(
  config: BodyLlmConfig,
  trace: JobTrace,
  model: string,
  job: BodyJob,
  timeoutMs: number,
): Promise<ArticleChatTurn[] | undefined> {
  try {
    const { text: raw, call } = await callBodyModel(
      config, trace, "chat", model, buildArticleChatPrompt(job.entry), timeoutMs,
    );
    const turns = parseArticleChat(raw);
    if (!turns) {
      reject(call, "chat-structure");
      console.warn(`[body] chat discarded for ${job.url}: structural contract not met`);
      return undefined;
    }
    const text = chatGroundingText(turns);
    if (hasMaterialBodyGroundingConflict(job.entry, { bodyJa: text.ja, bodyEn: text.en })) {
      reject(call, "chat-grounding-conflict");
      console.warn(`[body] chat discarded for ${job.url}: grounding conflict`);
      return undefined;
    }
    return turns;
  } catch (err) {
    console.warn(
      `[body] chat generation failed for ${job.url}: ${err instanceof Error ? err.message : String(err)}`,
    );
    return undefined;
  }
}

export interface BodyLlmConfig {
  anthropicKey: string;
  effort: AnthropicEffort;
  chain: string[];
  maxTokens: number;
  /** Absent: editorial stage 2 is off and every job gets the standard format. */
  stage2?: { verifyModel: string; verifyEffort: AnthropicEffort; monthlyCap: number };
}

/** A whole number of 0 or more; anything else is a typo and throws like one. */
function parseMonthlyCap(value: string | undefined): number {
  const text = value?.trim() ?? "";
  if (text === "") return DEFAULT_FEATURE_MONTHLY_CAP;
  if (!/^\d{1,6}$/.test(text)) {
    throw new Error(`BODY_FEATURE_MONTHLY_CAP must be a whole number of 0 or more (got "${text}").`);
  }
  return Number(text);
}

/**
 * Stage 2 is on only with BODY_EDITORIAL_STAGE2=1, and then needs a verifier
 * model that writes none of the text: the check is independent only when
 * another model makes it. A missing or shared model throws, as a typo in any
 * other setting does, instead of running the check with the writing model.
 */
function resolveStage2Settings(env: Env, chain: readonly string[]): BodyLlmConfig["stage2"] {
  if (env.BODY_EDITORIAL_STAGE2?.trim() !== "1") return undefined;
  const verifyModel = parseModelChain(env.BODY_VERIFY_MODEL ?? "", undefined)[0];
  if (!verifyModel) {
    throw new Error("BODY_EDITORIAL_STAGE2=1 requires BODY_VERIFY_MODEL (a Claude model id).");
  }
  if (chain.includes(verifyModel)) {
    throw new Error(
      `BODY_VERIFY_MODEL "${verifyModel}" also writes bodies (BODY_MODEL / BODY_MODEL_FALLBACKS). The independent check needs a different model.`,
    );
  }
  return {
    verifyModel,
    verifyEffort: parseAnthropicEffort(env.BODY_VERIFY_EFFORT, DEFAULT_VERIFY_EFFORT),
    monthlyCap: parseMonthlyCap(env.BODY_FEATURE_MONTHLY_CAP),
  };
}

/** Settings shared by the queue path and /health; never touches the key. */
function resolveBodySettings(env: Env): Omit<BodyLlmConfig, "anthropicKey"> {
  const chain = parseModelChain(env.BODY_MODEL || DEFAULT_ANTHROPIC_MODEL, env.BODY_MODEL_FALLBACKS);
  const stage2 = resolveStage2Settings(env, chain);
  return {
    effort: parseAnthropicEffort(env.BODY_EFFORT, DEFAULT_EFFORT),
    chain,
    maxTokens: parsePositiveInt(env.BODY_MAX_TOKENS, DEFAULT_MAX_TOKENS, "BODY_MAX_TOKENS"),
    ...(stage2 ? { stage2 } : {}),
  };
}

/**
 * Claude API settings for one job. Throws the explicit setup error when the
 * ANTHROPIC_API_KEY secret is missing, and on any invalid model / effort /
 * token setting.
 */
export function resolveBodyLlmConfig(env: Env): BodyLlmConfig {
  return { anthropicKey: requireAnthropicKey(env), ...resolveBodySettings(env) };
}

interface Stage2Text {
  bodyJa: string;
  bodyEn: string;
  editorial: EditorialFields;
}

/**
 * Editorial stage 2 for one importance-3 job: a signed feature article in
 * Japanese (worker/src/feature-article.ts) and the stage-2 English body and
 * summary, all from the article's full text, then the independent check of
 * every sentence. Returns null when the article must get the standard format
 * instead, and says why in `trace.stage2`. Never throws: whatever goes wrong
 * here, the caller still owes the article a body.
 *
 * Cost bound: at most three calls (article, English, check), each capped by
 * BODY_MAX_TOKENS, once per enqueue, and at most BODY_FEATURE_MONTHLY_CAP
 * attempts a month.
 */
async function tryStage2(
  config: BodyLlmConfig,
  stage2: NonNullable<BodyLlmConfig["stage2"]>,
  trace: JobTrace,
  model: string,
  job: BodyJob,
  request: EditorialStage2Request,
  timeoutMs: number,
  kv: KVNamespace,
): Promise<Stage2Text | null> {
  const own: BodyCall[] = [];
  const fallback = (reason: string, extra: Partial<Stage2Report> = {}): null => {
    for (const call of own) if (call.result === "accepted") reject(call, `stage2:${reason}`);
    trace.stage2 = { status: "fallback", reason, ...extra };
    console.warn(`[body] stage 2 fell back to the standard format for ${job.url}: ${reason}`);
    return null;
  };

  const fullText = await fetchArticleFullText(job.url);
  if (!fullText) return fallback("full-text-unavailable");
  const fullTextChars = fullText.length;
  const snippetChars = job.entry.contentSnippet?.trim().length ?? 0;
  if (isFullTextShort(fullTextChars, snippetChars)) {
    return fallback("full-text-short", {
      fullTextChars,
      details: [fullTextShortDetail(fullTextChars, snippetChars)],
    });
  }

  // The byline is decided from the entry, before any text exists.
  const writer = assignWriter(job.entry);
  const related = request.related;
  const base = { fullTextChars, writer: writer.id };

  // The monthly ceiling, claimed before the first paid call. A counter that
  // cannot be read or written is not a free pass: the article gets the
  // standard format.
  try {
    if (!(await claimFeatureSlot(kv, stage2.monthlyCap))) return fallback("feature-monthly-cap", base);
  } catch (err) {
    console.warn(`[body] feature counter failed for ${job.url}:`, err);
    return fallback("feature-budget-unavailable", base);
  }

  let feature: ParsedFeature;
  let english: { summary: string; body: string };
  try {
    const ja = await callTracked(
      config, trace, "feature-ja", model,
      buildFeaturePromptJa(job.entry, fullText, related, writer), timeoutMs,
    );
    own.push(ja.call);
    const parsedJa = parseFeature(
      ja.text, featureLengthPlan(fullText, job.entry.lang), featureSourceCount(related),
    );
    if (!parsedJa.ok) {
      return fallback(`unusable-feature-ja:${parsedJa.reason}`, {
        ...base,
        ...(parsedJa.detail ? { details: [parsedJa.detail] } : {}),
      });
    }
    if (!looksCompleteBodyText(parsedJa.feature.body, "ja")) {
      return fallback("unusable-feature-ja:truncated", base);
    }
    feature = parsedJa.feature;

    // The English text keeps the stage-2 form: body and summary, facts only.
    const en = await callTracked(
      config, trace, "stage2-body-en", model, buildStage2BodyPromptEn(job.entry, fullText), timeoutMs,
    );
    own.push(en.call);
    const parsedEn = parseStage2Body(en.text);
    const bodyEn = parsedEn ? cleanBodyText(parsedEn.body) : "";
    if (
      !parsedEn ||
      bodyEn.length < MIN_BODY_CHARS ||
      !looksCompleteBodyText(bodyEn, "en") ||
      !looksCompleteBodyText(parsedEn.summary, "en")
    ) {
      return fallback("unusable-stage2-body-en", base);
    }
    english = { summary: parsedEn.summary, body: bodyEn };
  } catch (err) {
    return fallback(`call-failed:${describeAnthropicFailure(err)}`, base);
  }
  const draft: FeatureDraft = {
    points: feature.points,
    bodyJa: feature.body,
    summaryEn: english.summary,
    bodyEn: english.body,
  };
  const editorial: EditorialFields = {
    summaryJa: featureSummaryText(feature.points),
    summaryEn: english.summary,
    verifierModel: stage2.verifyModel,
    writer: writer.id,
    // Every past article of the job, in the order of its source numbers.
    ...(related.length > 0 ? { sourceRelatedIds: related.map((item) => item.id) } : {}),
  };
  // The checks the standard format has to pass as well, before paying for more.
  if (hasMaterialBodyGroundingConflict(job.entry, draft)) {
    return fallback("grounding-conflict", base);
  }
  if (validateEditorialFields(editorial)?.writer !== writer.id) {
    return fallback("unusable-summary", base);
  }

  // Independent check: another model, in a call that shares nothing with the
  // writing calls, rules on every sentence of the article and of the English
  // text. An answer that cannot be read is not a pass, and commentary is not
  // exempt: one unsupported sentence of any kind sends the whole article back
  // to the standard format.
  const sentences = featureSentences(draft);
  const focus = featureFocusItems(sentences, job.entry, fullText, related);
  let decision: Stage2Decision;
  let rejected: FeatureOutcomeDetail[];
  let bodyJa: string;
  let sourceNumbersAdded: number;
  try {
    const { text, call } = await callTracked(
      config, trace, "stage2-verify", stage2.verifyModel,
      buildFeatureVerificationPrompt(job.entry, fullText, related, writer, sentences, focus), timeoutMs,
      { systemPrompt: VERIFIER_SYSTEM_PROMPT, effort: stage2.verifyEffort },
    );
    own.push(call);
    const verification = parseVerification(text, sentences.length, focus.length);
    const uncited = verification && parseUncitedFacts(text, sentences, featureSourceCount(related));
    if (!verification || !uncited) {
      return fallback("verification-unreadable", { ...base, sentences: sentences.length });
    }
    // A fact that only lacks its source number gets it, unless the number would
    // name a source that does not hold the fact's names and numbers.
    const misattributed = misattributedFacts(uncited, sentences, job.entry, fullText, related);
    decision = decideStage2(sentences, focus, {
      ...verification,
      unsupported: [...new Set([...verification.unsupported, ...misattributed])],
    });
    rejected = featureRejectionDetails(sentences, focus, verification, text, misattributed);
    bodyJa = withSourceNumbers(draft.bodyJa, sentences, uncited);
    sourceNumbersAdded = uncited.length;
  } catch (err) {
    return fallback(`verification-failed:${describeAnthropicFailure(err)}`, {
      ...base,
      sentences: sentences.length,
    });
  }
  const measured = {
    ...base,
    sentences: sentences.length,
    flagged: decision.flagged.length,
    divergence: decision.divergence,
  };
  if (decision.verdict !== "applied") {
    return fallback("verification-rejected", { ...measured, details: rejected });
  }
  trace.stage2 = {
    status: "applied",
    ...measured,
    ...(sourceNumbersAdded > 0 ? { sourceNumbersAdded } : {}),
  };
  return { bodyJa, bodyEn: draft.bodyEn, editorial };
}

/**
 * Takes one of this month's feature slots, or says there is none left. Counts
 * attempts, not published articles: a rejected article was paid for as well.
 * Two deliveries running at once can both read the same count; with
 * max_concurrency=2 that lets a month end at most one over the cap.
 */
async function claimFeatureSlot(kv: KVNamespace, cap: number, now = new Date()): Promise<boolean> {
  if (cap <= 0) return false;
  const key = FEATURE_COUNT_KEY_PREFIX + now.toISOString().slice(0, 7);
  const stored = await kv.get(key);
  const used = stored === null ? 0 : Number(stored);
  if (!Number.isInteger(used) || used < 0 || used >= cap) return false;
  await kv.put(key, String(used + 1), { expirationTtl: FEATURE_COUNT_TTL_SECONDS });
  return true;
}

/** The job's stage-2 request when this delivery may run it; otherwise the reason it may not. */
function stage2RequestFor(
  config: BodyLlmConfig,
  job: BodyJob,
  delivery: number,
): { request: EditorialStage2Request } | { skipped: string } {
  const request = readStage2Request(job.editorial);
  if (!request) return { skipped: "not-requested" };
  if (!config.stage2) return { skipped: "disabled" };
  if (!isCurrentEditorialJob(job)) return { skipped: "job-fingerprint-mismatch" };
  // A redelivery repeats the whole job. Stage 2 is tried once per enqueue, so
  // that a failing article cannot multiply its cost through Queue retries.
  if (delivery > 1) return { skipped: "redelivery" };
  return { request };
}

async function processJob(env: Env, job: BodyJob, trace: JobTrace, delivery: number): Promise<void> {
  const config = resolveBodyLlmConfig(env);
  const { chain } = config;
  const timeoutMs = Number(env.BODY_TIMEOUT_MS ?? DEFAULT_TIMEOUT_MS);
  if (!hasSufficientBodySourceGrounding(job.entry)) {
    throw new BodyRejectedError(`insufficient source grounding for ${job.url}`);
  }
  const stage2Plan = stage2RequestFor(config, job, delivery);
  let stage2Request = "request" in stage2Plan ? stage2Plan.request : null;
  if ("skipped" in stage2Plan) trace.stage2 = { status: "skipped", reason: stage2Plan.skipped };
  const canGenerateChat = isCurrentArticleChatJob(job);
  if (!canGenerateChat) {
    console.warn("[body] chat generation skipped: job fingerprint differs from compiled consumer");
  }

  // Two separate single-language calls (LL-115). Sequential so API pressure
  // stays moderate (max_concurrency also caps parallel invocations). Each call is I/O-bound (no Worker CPU cost, LL-115).
  //
  // Both languages come from the SAME model: mixing models inside one bilingual
  // entry would give the two halves different styles and failure modes. A
  // model-level failure on either call advances the whole pair to the next
  // model in the chain; if every model fails, the last error propagates so
  // Cloudflare Queues retry/DLQ semantics stay exactly as before.
  let entry: BodyCacheEntry | undefined;
  let lastError: unknown;
  // Whether a model of the chain failed for a reason a redelivery could change
  // (API error, refusal, max_tokens). One such failure keeps the Queue retry.
  let sawRuntimeFailure = false;
  for (const [attemptIndex, attemptModel] of chain.entries()) {
    if (attemptIndex > 0) {
      console.warn(
        `[body] fallback ${attemptIndex + 1}/${chain.length} (${attemptModel}) for ${job.url}: previous model failed`,
      );
    }
    const attemptStart = trace.calls.length;
    try {
      // Stage 2 first, once: on the first model of the chain only, and when it
      // returns nothing the standard format below takes over on the same model.
      let stage2Text: Stage2Text | null = null;
      if (stage2Request && config.stage2) {
        const request = stage2Request;
        stage2Request = null;
        stage2Text = await tryStage2(
          config, config.stage2, trace, attemptModel, job, request, timeoutMs, env.SUMMARY_CACHE,
        );
      }
      let bodyJa: string;
      let bodyEn: string;
      if (stage2Text) {
        ({ bodyJa, bodyEn } = stage2Text);
      } else {
        const ja = await callBodyModel(config, trace, "body-ja", attemptModel, buildBodyPromptJa(job.entry), timeoutMs);
        const en = await callBodyModel(config, trace, "body-en", attemptModel, buildBodyPromptEn(job.entry), timeoutMs);
        // A max_tokens-truncated body must never be persisted: the 2026-08-29
        // audit found 16.9% of the indexed corpus cut mid-word by the old opus
        // config. Throwing advances the model chain / Queue retry instead.
        if (!looksCompleteBodyText(ja.text, "ja")) {
          reject(ja.call, "truncated-body");
          reject(en.call, "truncated-body");
          throw new BodyRejectedError("truncated bodyJa (no terminal punctuation)");
        }
        if (!looksCompleteBodyText(en.text, "en")) {
          reject(ja.call, "truncated-body");
          reject(en.call, "truncated-body");
          throw new BodyRejectedError("truncated bodyEn (no terminal punctuation)");
        }
        bodyJa = ja.text;
        bodyEn = en.text;
      }
      const chat = canGenerateChat
        ? await generateArticleChat(config, trace, attemptModel, job, timeoutMs)
        : undefined;
      entry = buildBodyCacheEntry(
        job, bodyJa, bodyEn, attemptModel, new Date().toISOString(), chat, stage2Text?.editorial,
      );
      break;
    } catch (err) {
      lastError = err;
      if (!(err instanceof BodyRejectedError)) sawRuntimeFailure = true;
      // What this model did answer is discarded with the attempt.
      for (const call of trace.calls.slice(attemptStart)) {
        if (call.result === "accepted") reject(call, "attempt-failed");
      }
    }
  }
  if (!entry) {
    // Rejected only when every model answered and was refused by a validator.
    // After a mixed chain the same message goes back to the Queue as before.
    if (lastError instanceof BodyRejectedError && sawRuntimeFailure) {
      throw new Error(lastError.message);
    }
    throw lastError ?? new Error(`all body models failed for ${job.url}`);
  }
  if (!isBodyEntryComplete(entry, job.entry)) {
    for (const call of trace.calls) if (call.result === "accepted") reject(call, "ungrounded-body");
    throw new BodyRejectedError(`incomplete or ungrounded body for ${job.url}`);
  }
  await putBodyCacheEntry(env.SUMMARY_CACHE, job.url, entry);
  await clearIssue(env, job.url);
}

function issueSummary(err: unknown): string {
  const text = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
  return text.slice(0, 500);
}

export function classifyBodyIssueScope(err: unknown): IssueScope {
  const summary = issueSummary(err).toLowerCase();
  return summary.includes("incomplete or ungrounded body for ")
    || summary.includes("insufficient source grounding for ")
    || /empty\/short body \(\d+ chars\)/.test(summary)
    ? "entry"
    : "runtime";
}

function issueScopeFromRecord(issue: Record<string, unknown> | null): IssueScope {
  if (issue?.scope === "entry" || issue?.scope === "runtime") return issue.scope;
  return classifyBodyIssueScope(issue?.error ?? "");
}

async function writeIssue(
  env: Env,
  status: "retry" | "deferred" | "rejected",
  job: BodyJob,
  err: unknown,
  /** The Queue's delivery count; a retry of the last one goes to the dead-letter queue. */
  attempts = 1,
): Promise<void> {
  try {
    const deadLettered = status === "retry" && isFinalBodyDelivery(attempts);
    const existing = await env.SUMMARY_CACHE.get<Record<string, unknown>>(ISSUE_KEY, "json");
    const scope = classifyBodyIssueScope(err);
    const sameIssue =
      existing?.status === status
      && existing?.url === job.url
      && issueScopeFromRecord(existing) === scope;
    const repeatCount =
      sameIssue && typeof existing?.repeatCount === "number" && Number.isFinite(existing.repeatCount)
        ? existing.repeatCount + 1
        : 1;
    const nowMs = Date.now();
    const at = new Date(nowMs).toISOString();
    // In the same write as the marker, so that counting failures costs no KV
    // write of its own. A deferred job (KV write cap) is not a failed job.
    const recentFailures = [
      ...(status === "deferred"
        ? []
        : [{ url: job.url, status, at, ...(deadLettered ? { deadLettered } : {}) }]),
      ...readBodyFailures(existing, nowMs).filter(({ url }) => url !== job.url),
    ].slice(0, MAX_BODY_FAILURES);
    await env.SUMMARY_CACHE.put(
      ISSUE_KEY,
      JSON.stringify({
        ok: status !== "retry" || scope === "entry" || repeatCount < ERROR_REPEAT_THRESHOLD,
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
    console.warn("[body] issue heartbeat write failed:", issueErr);
  }
}

async function clearIssue(env: Env, url: string): Promise<void> {
  try {
    const existing = await env.SUMMARY_CACHE.get<Record<string, unknown>>(ISSUE_KEY, "json");
    // Any other success leaves the marker alone, as in the summarizer: taking
    // one URL out of the list would cost a KV write per stored body. A URL
    // that failed and was stored later is therefore counted until its record
    // is six hours old, unless it was the latest failure.
    if (existing?.url !== url) return;
    const recentFailures = readBodyFailures(existing, Date.now()).filter(
      (failure) => failure.url !== url,
    );
    if (recentFailures.length === 0) {
      await env.SUMMARY_CACHE.delete(ISSUE_KEY);
    } else {
      // The latest failure is solved; the others stay on record.
      await env.SUMMARY_CACHE.put(ISSUE_KEY, JSON.stringify({ recentFailures }), {
        expirationTtl: ISSUE_TTL_SECONDS,
      });
    }
  } catch (issueErr) {
    console.warn("[body] issue heartbeat clear failed:", issueErr);
  }
}

/**
 * Adds what became of stage 2 in this delivery to the feature-outcome record
 * (worker/src/feature-outcomes.ts). Nothing is read or written for a job that
 * did not ask for stage 2. Never throws: the record is a measurement, and the
 * delivery is already acked or handed back when this runs.
 */
async function recordFeatureOutcome(env: Env, url: string, stage2: Stage2Report): Promise<void> {
  const nowMs = Date.now();
  const outcome = featureOutcomeFrom(url, stage2, new Date(nowMs).toISOString());
  if (!outcome) return;
  try {
    const existing = await env.SUMMARY_CACHE.get<unknown>(FEATURE_OUTCOME_KEY, "json");
    await env.SUMMARY_CACHE.put(
      FEATURE_OUTCOME_KEY,
      JSON.stringify(withFeatureOutcome(existing, outcome, nowMs)),
      { expirationTtl: FEATURE_OUTCOME_TTL_SECONDS },
    );
  } catch (err) {
    console.warn(`[body] feature outcome record failed for ${url}:`, err);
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
      // Counts only: the URLs stay in KV. The same shape as the summarizer's
      // /health and as `health.bodyFailures` of data/index.json.
      const recentFailures = countBodyFailures(marker, Date.now());
      // How stage 2 ended in the last seven days, per reason. Null when the
      // record could not be read: unknown is not zero.
      let featureOutcomes: ReturnType<typeof countFeatureOutcomes> | null = null;
      if (cache) {
        try {
          featureOutcomes = countFeatureOutcomes(
            await cache.get<unknown>(FEATURE_OUTCOME_KEY, "json"),
            Date.now(),
          );
        } catch (err) {
          console.warn("[body] feature outcome record read failed:", err);
        }
      }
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
        recentIssue
        && issueStatus === "retry"
        && issueScope === "runtime"
        && repeatCount >= ERROR_REPEAT_THRESHOLD
          ? "error"
          : recentIssue
          ? "warn"
          : "ok";
      const anthropicSecretConfigured = readAnthropicKey(env) !== null;
      let settings: ReturnType<typeof resolveBodySettings> | null = null;
      let configError: string | null = null;
      try {
        settings = resolveBodySettings(env);
      } catch (err) {
        configError = err instanceof Error ? err.message : String(err);
      }
      const ok =
        cacheBinding && anthropicSecretConfigured && settings !== null && issueSeverity !== "error";
      return Response.json(
        {
          ok,
          role: "body-queue-consumer",
          provider: "anthropic",
          model: settings?.chain[0] ?? null,
          modelFallbacks: settings?.chain.slice(1) ?? [],
          publisherContractFingerprint: DEPLOYED_PUBLISHER_FINGERPRINT,
          articleChatRevision: DEPLOYED_ARTICLE_CHAT_REVISION,
          effort: settings?.effort ?? null,
          timeoutMs: Number(env.BODY_TIMEOUT_MS ?? DEFAULT_TIMEOUT_MS),
          maxTokens: settings?.maxTokens ?? null,
          editorialStage2: settings?.stage2
            ? { ...settings.stage2, revision: DEPLOYED_EDITORIAL_REVISION }
            : null,
          cacheBinding,
          anthropicSecretConfigured,
          configError: configError ?? (anthropicSecretConfigured ? null : ANTHROPIC_API_KEY_MISSING),
          recentIssue,
          issueSeverity,
          issueScope,
          recentFailures,
          featureOutcomes,
          issue,
        },
        {
          status: ok ? 200 : 503,
          headers: { "access-control-allow-origin": "*", "cache-control": "no-store" },
        },
      );
    }
    return new Response("tech-dashboard body worker. Queue consumer is active.", {
      status: 200,
      headers: { "content-type": "text/plain;charset=UTF-8" },
    });
  },

  async queue(batch: MessageBatch<BodyJob>, env: Env): Promise<void> {
    for (const msg of batch.messages) {
      const trace = newTrace();
      let outcome: BodyOutcome;
      try {
        await processJob(env, msg.body, trace, msg.attempts ?? 1);
        msg.ack();
        outcome = "stored";
      } catch (err) {
        const summary = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
        // The same condition as the branch below, which stays as it was.
        outcome = summary.includes("KV put() limit exceeded") ? "deferred" : "retry";
        // LL-043: KV daily write cap -> ack and let the next cron re-enqueue.
        if (summary.includes("KV put() limit exceeded")) {
          console.warn(`[body] ack ${msg.body.url}: daily KV write cap reached, will retry tomorrow`);
          await writeIssue(env, "deferred", msg.body, summary);
          msg.ack();
        } else if (err instanceof BodyRejectedError) {
          // The source is too thin, or every model answered and a validator
          // refused the answer. A redelivery makes the same calls against the
          // same source and validators and then moves the message to the DLQ.
          // Ack instead: the publisher enqueues the entry again on a later run
          // while it still lacks a body.
          console.warn(`[body] ack ${msg.body.url}: ${summary}; left to the publisher's next enqueue`);
          await writeIssue(env, "rejected", msg.body, summary);
          msg.ack();
          outcome = "rejected";
        } else {
          console.warn(`[body] retry ${msg.body.url}: ${summary}`);
          await writeIssue(env, "retry", msg.body, summary, msg.attempts);
          msg.retry();
        }
      }
      // After the ack or retry, so that logging cannot change either.
      console.log(buildBodyUsageRecord(msg.body, msg.attempts ?? 1, outcome, trace.calls, trace.stage2));
      await recordFeatureOutcome(env, msg.body.url, trace.stage2);
    }
  },
} satisfies ExportedHandler<Env, BodyJob>;
