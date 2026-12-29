/**
 * Record of what became of editorial stage 2 (the signed feature article,
 * feature-article.ts) in the body jobs that asked for it, shared by the body
 * consumer (writer) and the publisher (reader).
 *
 * Before this record the reason an importance-3 article got the standard
 * format instead of a feature existed only in Workers Logs (`stage2` of the
 * body-usage record). Here it is kept in KV as one line per article, and
 * published as counts per reason in the body consumer's /health and in
 * `health.featureOutcomes` of data/index.json, so it can be read without a
 * Cloudflare token.
 *
 * Cost: one KV read and one KV write per body job that asked for stage 2
 * (importance-3 entries only, a few a day). Jobs that did not ask write
 * nothing.
 *
 * KV has no atomic update. Two consumers that finish at the same moment
 * (max_concurrency = 2) can lose one record, so a count can be one short.
 */

export const FEATURE_OUTCOME_KEY = "body.feature-outcomes.v1";
/** The window of the counts. */
export const FEATURE_OUTCOME_RETENTION_MS = 7 * 24 * 60 * 60_000;
/** The key's KV TTL: a day past the window, so a quiet week still reads as a readable empty record. */
export const FEATURE_OUTCOME_TTL_SECONDS = 8 * 24 * 60 * 60;
/** Bounds the record; stage 2 is tried on importance-3 entries only. */
export const MAX_FEATURE_OUTCOMES = 200;

/**
 * "applied": the feature article was stored. "fallback": stage 2 was started
 * and the article got the standard format. "skipped": the job asked for
 * stage 2 and this delivery did not start it.
 */
export type FeatureOutcomeStatus = "applied" | "fallback" | "skipped";

export interface FeatureOutcome {
  url: string;
  status: FeatureOutcomeStatus;
  /** Why it fell back or was skipped; absent for "applied". */
  reason?: string;
  at: string;
}

/** What the body consumer reports about stage 2 (Stage2Report in worker-body/src/usage-log.ts). */
export interface FeatureStage2Report {
  status: string;
  reason?: string;
}

/**
 * A reason as a counter key. The consumer's reasons are fixed codes
 * (`full-text-short`, `unusable-feature-ja:body-length`,
 * `call-failed:http-529`, ...). Anything that is not such a short code is
 * counted as "other", so that free text can never become a counter of its own.
 */
export function featureOutcomeReason(reason: string | undefined): string {
  const text = (reason ?? "").trim();
  if (!text) return "unspecified";
  return /^[a-z0-9][a-z0-9:-]{0,63}$/.test(text) ? text : "other";
}

/**
 * The line to record for one delivery, or null when there is nothing to
 * record: the job did not ask for stage 2 (not an importance-3 entry).
 */
export function featureOutcomeFrom(
  url: string,
  stage2: FeatureStage2Report,
  at: string,
): FeatureOutcome | null {
  if (stage2.status === "applied") return { url, status: "applied", at };
  if (stage2.status === "fallback") {
    return { url, status: "fallback", reason: featureOutcomeReason(stage2.reason), at };
  }
  if (stage2.status !== "skipped" || stage2.reason === "not-requested") return null;
  return { url, status: "skipped", reason: featureOutcomeReason(stage2.reason), at };
}

function parseOutcome(value: unknown): FeatureOutcome | null {
  if (!value || typeof value !== "object") return null;
  const { url, status, reason, at } = value as Record<string, unknown>;
  if (typeof url !== "string" || typeof at !== "string") return null;
  if (!Number.isFinite(Date.parse(at))) return null;
  if (status === "applied") return { url, status, at };
  if (status !== "fallback" && status !== "skipped") return null;
  return { url, status, reason: featureOutcomeReason(typeof reason === "string" ? reason : undefined), at };
}

/** Outcomes in the record that are at most `maxAgeMs` old, newest first, one per URL. */
export function readFeatureOutcomes(
  record: unknown,
  nowMs: number,
  maxAgeMs: number = FEATURE_OUTCOME_RETENTION_MS,
): FeatureOutcome[] {
  const listed = (record as { recent?: unknown } | null)?.recent;
  const byUrl = new Map<string, FeatureOutcome>();
  for (const value of Array.isArray(listed) ? listed : []) {
    const outcome = parseOutcome(value);
    if (!outcome || nowMs - Date.parse(outcome.at) > maxAgeMs || byUrl.has(outcome.url)) continue;
    byUrl.set(outcome.url, outcome);
  }
  return [...byUrl.values()];
}

/**
 * The record with `outcome` added, one line per URL, newest first.
 *
 * A "skipped" line never replaces a line of the same URL: a Queue redelivery
 * skips stage 2 (`skipped:redelivery`), and the reason the first delivery fell
 * back is the one worth keeping.
 */
export function withFeatureOutcome(
  record: unknown,
  outcome: FeatureOutcome,
  nowMs: number,
): { recent: FeatureOutcome[] } {
  const kept = readFeatureOutcomes(record, nowMs);
  if (outcome.status === "skipped" && kept.some((existing) => existing.url === outcome.url)) {
    return { recent: kept };
  }
  return {
    recent: [outcome, ...kept.filter((existing) => existing.url !== outcome.url)].slice(
      0,
      MAX_FEATURE_OUTCOMES,
    ),
  };
}

/**
 * How stage 2 ended for the articles of the last `windowHours`, one count per
 * URL by its latest line. `reasons` holds one counter per `status:reason` of
 * the fallbacks and skips, keys in alphabetical order; `applied` has none.
 */
export interface FeatureOutcomeCounts {
  windowHours: number;
  /** Body jobs that asked for stage 2. */
  requested: number;
  applied: number;
  fallback: number;
  skipped: number;
  reasons: Record<string, number>;
}

export function countFeatureOutcomes(
  record: unknown,
  nowMs: number,
  maxAgeMs: number = FEATURE_OUTCOME_RETENTION_MS,
): FeatureOutcomeCounts {
  const outcomes = readFeatureOutcomes(record, nowMs, maxAgeMs);
  const counts = new Map<string, number>();
  for (const outcome of outcomes) {
    if (outcome.status === "applied") continue;
    const key = `${outcome.status}:${outcome.reason ?? "unspecified"}`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const by = (status: FeatureOutcomeStatus) =>
    outcomes.filter((outcome) => outcome.status === status).length;
  return {
    windowHours: maxAgeMs / 3_600_000,
    requested: outcomes.length,
    applied: by("applied"),
    fallback: by("fallback"),
    skipped: by("skipped"),
    reasons: Object.fromEntries([...counts.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))),
  };
}
