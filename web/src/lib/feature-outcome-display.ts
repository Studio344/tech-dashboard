/**
 * What became of the signed feature articles (editorial stage 2) that body
 * jobs asked for, as the status page shows it. Read from
 * `health.featureOutcomes` of data/index.json, which the Publisher copies from
 * the body consumer's record (worker/src/feature-outcomes.ts).
 *
 * `requested` grows by one each time a NEW body job goes out for an
 * importance-3 article, and only then: about two a day (13 such articles were
 * published in the 7 days to 2026-12-30). A week of zeros is therefore a week
 * without a new importance-3 article, not a broken record; a broken record is
 * an absent one, which reads as null here.
 */

export interface FeatureOutcomeReason {
  status: "fallback" | "skipped";
  /** The consumer's fixed code, e.g. `verification-rejected`. */
  reason: string;
  count: number;
}

export interface FeatureOutcomeDisplay {
  windowDays: number;
  requested: number;
  applied: number;
  fallback: number;
  skipped: number;
  /** Why articles got the standard format instead, most frequent first. */
  reasons: FeatureOutcomeReason[];
}

function count(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

// The codes featureOutcomeReason (worker/src/feature-outcomes.ts) lets through.
const REASON_KEY = /^(fallback|skipped):([a-z0-9][a-z0-9:-]{0,63})$/;

/** Null when the snapshot has no record or one of its counts cannot be read. */
export function featureOutcomeDisplay(value: unknown): FeatureOutcomeDisplay | null {
  if (!value || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  const windowHours = count(record.windowHours);
  const requested = count(record.requested);
  const applied = count(record.applied);
  const fallback = count(record.fallback);
  const skipped = count(record.skipped);
  if (!windowHours || requested === null || applied === null || fallback === null || skipped === null) {
    return null;
  }
  const listed = record.reasons && typeof record.reasons === "object"
    ? Object.entries(record.reasons as Record<string, unknown>)
    : [];
  const reasons: FeatureOutcomeReason[] = [];
  for (const [key, raw] of listed) {
    const match = REASON_KEY.exec(key);
    const times = count(raw);
    if (!match || !times) continue;
    reasons.push({ status: match[1] as FeatureOutcomeReason["status"], reason: match[2]!, count: times });
  }
  reasons.sort((a, b) =>
    b.count - a.count
    || (a.status < b.status ? -1 : a.status > b.status ? 1 : 0)
    || (a.reason < b.reason ? -1 : a.reason > b.reason ? 1 : 0));
  return {
    windowDays: Math.max(1, Math.round(windowHours / 24)),
    requested,
    applied,
    fallback,
    skipped,
    reasons,
  };
}
