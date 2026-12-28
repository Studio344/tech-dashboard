/**
 * Record of the body jobs that failed recently, shared by the body consumer
 * (writer) and the publisher (reader). The body-side twin of
 * summary-cooldown.ts, with the same record shape and the same counts, so that
 * `health.bodyFailures` reads like `health.summaryFailures`.
 *
 * It lives inside the existing `body.issue.v1` marker, which the consumer
 * already writes on every failure: the list costs no KV write of its own.
 *
 * Unlike the summary list, the publisher applies no cooldown from it. It only
 * counts: a rejected body job is acked, and nothing but this record says how
 * often that happens (the dead-letter queue shows retries only).
 *
 * KV has no atomic update. Two consumers that fail at the same moment
 * (max_concurrency = 2) can lose one record, so a count can be one short.
 */
import {
  countSummaryFailures,
  readSummaryFailures,
  type SummaryFailure,
  type SummaryFailureCounts,
} from "./summary-cooldown.ts";

export const BODY_ISSUE_KEY = "body.issue.v1";
/** As long as the marker lives (its KV TTL), and the window of the counts. */
export const BODY_FAILURE_RETENTION_MS = 6 * 60 * 60_000;
/** Bounds the marker, as MAX_SUMMARY_FAILURES does; body jobs are far fewer. */
export const MAX_BODY_FAILURES = 250;

/**
 * `max_retries` of the body Queue consumer (worker-body/wrangler.toml;
 * tests/worker-body-failure-counts.test.ts keeps the two equal). Cloudflare
 * Queues delivers a message `max_retries + 1` times, then moves it to the
 * dead-letter queue.
 */
export const BODY_QUEUE_MAX_RETRIES = 2;

/** True when a retry of this delivery sends the message to the dead-letter queue. */
export function isFinalBodyDelivery(attempts: number): boolean {
  return attempts > BODY_QUEUE_MAX_RETRIES;
}

/** "retry": handed back to the Queue. "rejected": acked after validation. */
export type BodyFailure = SummaryFailure;

/**
 * How the body jobs of the last `windowHours` failed, one count per URL by its
 * latest failure: `retry` waits for a redelivery, `deadLettered` used up its
 * deliveries, `rejected` was acked. Published in the body consumer's /health
 * and in `health.bodyFailures` of data/index.json.
 */
export type BodyFailureCounts = SummaryFailureCounts;

/** Failures in the marker that are at most `maxAgeMs` old, one per URL. */
export function readBodyFailures(
  marker: unknown,
  nowMs: number,
  maxAgeMs: number = BODY_FAILURE_RETENTION_MS,
): BodyFailure[] {
  return readSummaryFailures(marker, nowMs, maxAgeMs);
}

export function countBodyFailures(
  marker: unknown,
  nowMs: number,
  maxAgeMs: number = BODY_FAILURE_RETENTION_MS,
): BodyFailureCounts {
  return countSummaryFailures(marker, nowMs, maxAgeMs);
}
