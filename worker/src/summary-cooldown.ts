/**
 * Record of the summary jobs that failed recently, shared by the summarizer
 * (writer) and the publisher (reader).
 *
 * It lives inside the existing `summarizer.issue.v1` marker: the free plan
 * allows 1,000 KV writes a day, so a failure must not cost a second write, and
 * the bridge lets the publisher read that key already.
 *
 * KV has no atomic update. Two consumers that fail at the same moment can lose
 * one record; that URL is then enqueued again without a cooldown.
 */
export const SUMMARIZER_ISSUE_KEY = "summarizer.issue.v1";
/** Longer than any sensible cooldown; the publisher applies the actual one. */
export const SUMMARY_FAILURE_RETENTION_MS = 6 * 60 * 60_000;
/** Bounds the marker; the publisher enqueues at most 35 jobs an hour. */
export const MAX_SUMMARY_FAILURES = 250;

/**
 * `max_retries` of the summary Queue consumer (worker-summarizer/wrangler.toml;
 * tests/worker-summary-failure-counts.test.ts keeps the two equal). Cloudflare
 * Queues delivers a message `max_retries + 1` times, then moves it to the
 * dead-letter queue.
 */
export const SUMMARY_QUEUE_MAX_RETRIES = 2;

/** True when a retry of this delivery sends the message to the dead-letter queue. */
export function isFinalSummaryDelivery(attempts: number): boolean {
  return attempts > SUMMARY_QUEUE_MAX_RETRIES;
}

export interface SummaryFailure {
  url: string;
  /** "retry": handed back to the Queue. "rejected": acked after validation. */
  status: "retry" | "rejected";
  at: string;
  /** A "retry" on the last delivery: the Queue moved the job to the dead-letter queue. */
  deadLettered?: true;
}

function parseFailure(value: unknown): SummaryFailure | null {
  if (!value || typeof value !== "object") return null;
  const { url, status, at, deadLettered } = value as Record<string, unknown>;
  if (typeof url !== "string" || typeof at !== "string") return null;
  if (status !== "retry" && status !== "rejected") return null;
  if (!Number.isFinite(Date.parse(at))) return null;
  return status === "retry" && deadLettered === true
    ? { url, status, at, deadLettered }
    : { url, status, at };
}

/**
 * How the summary jobs of the last `windowHours` failed, one count per URL by
 * its latest failure. The three kinds do not overlap: `retry` is waiting for a
 * redelivery, `deadLettered` used up its deliveries, `rejected` was acked.
 * Published in the summarizer's /health and in `health.summaryFailures` of
 * data/index.json, so the numbers can be read without a Cloudflare token.
 */
export interface SummaryFailureCounts {
  windowHours: number;
  total: number;
  retry: number;
  rejected: number;
  deadLettered: number;
}

export function countSummaryFailures(
  marker: unknown,
  nowMs: number,
  maxAgeMs: number = SUMMARY_FAILURE_RETENTION_MS,
): SummaryFailureCounts {
  const failures = readSummaryFailures(marker, nowMs, maxAgeMs);
  const deadLettered = failures.filter((failure) => failure.deadLettered).length;
  const rejected = failures.filter((failure) => failure.status === "rejected").length;
  return {
    windowHours: maxAgeMs / 3_600_000,
    total: failures.length,
    retry: failures.length - rejected - deadLettered,
    rejected,
    deadLettered,
  };
}

/**
 * Failures in the marker that are at most `maxAgeMs` old, one per URL. The
 * marker's own top-level failure counts too, so a marker written before
 * `recentFailures` existed still works.
 */
export function readSummaryFailures(
  marker: unknown,
  nowMs: number,
  maxAgeMs: number,
): SummaryFailure[] {
  const listed = (marker as { recentFailures?: unknown } | null)?.recentFailures;
  const byUrl = new Map<string, SummaryFailure>();
  for (const value of [marker, ...(Array.isArray(listed) ? listed : [])]) {
    const failure = parseFailure(value);
    if (!failure || nowMs - Date.parse(failure.at) > maxAgeMs || byUrl.has(failure.url)) continue;
    byUrl.set(failure.url, failure);
  }
  return [...byUrl.values()];
}
