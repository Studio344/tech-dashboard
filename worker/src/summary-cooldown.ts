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

export interface SummaryFailure {
  url: string;
  /** "retry": handed back to the Queue. "rejected": acked after validation. */
  status: "retry" | "rejected";
  at: string;
}

function parseFailure(value: unknown): SummaryFailure | null {
  if (!value || typeof value !== "object") return null;
  const { url, status, at } = value as Record<string, unknown>;
  if (typeof url !== "string" || typeof at !== "string") return null;
  if (status !== "retry" && status !== "rejected") return null;
  return Number.isFinite(Date.parse(at)) ? { url, status, at } : null;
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
