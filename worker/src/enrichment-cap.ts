/**
 * worker/src/enrichment-cap.ts
 *
 * The allowance that summary and body jobs share in one Publisher run
 * (ENRICHMENT_ENQUEUE_MAX_TOTAL), counted in summary jobs; a body counts as
 * six (bodyEnqueueAllowance in body-queue.ts). scripts/run-publisher.ts asks
 * for it once per run.
 */

/** The standing allowance. */
export const ENRICHMENT_ENQUEUE_CAP = 35;

/**
 * Temporary: a larger allowance to work off the articles that wait for a body.
 * Approved by the site owner on 2026-12-26 for two to three days, at about 44
 * US dollars for the bodies that wait.
 *
 * Measured on 2026-12-26: about 294 articles wait, and their number falls by
 * about 1.8 an hour, which is about 160 hours. A run with six summary jobs
 * sends floor((35 - 6) / 6) = 4 bodies at 35 and floor((65 - 6) / 6) = 9 at 65,
 * so the number falls by about 1.8 + 5 = 6.8 an hour, which is about 44 hours.
 *
 * The extra is spent on waiting articles only: a run sends no more bodies than
 * wait, so it costs nothing once they are done. Each job is one KV write. A run
 * sends 35 + 5 = 40 jobs at most, 960 a day against the 1,000 writes of the Free
 * plan, and about 6 + 9 = 15 on a usual run.
 */
export const BACKLOG_DRAIN_ENRICHMENT_ENQUEUE_CAP = 65;

/**
 * The last moment of the larger allowance. Every later run gets the standing
 * one again, without a release or a change by hand.
 *
 * 2026-12-29 23:59 JST is 78 hours after the evening of 2026-12-26 (JST), the
 * earliest the release can go out, so the 44 hours fit in even when the release
 * goes out a day later. It is also the end of the three days that were approved.
 */
export const BACKLOG_DRAIN_UNTIL = "2026-12-29T23:59:59+09:00";

const BACKLOG_DRAIN_UNTIL_MS = Date.parse(BACKLOG_DRAIN_UNTIL);

/** The shared allowance for a run that starts at `nowMs`. */
export function enrichmentEnqueueCapAt(nowMs: number): number {
  // A time that cannot be read gets the standing allowance, never the larger one.
  return Number.isFinite(nowMs) && nowMs <= BACKLOG_DRAIN_UNTIL_MS
    ? BACKLOG_DRAIN_ENRICHMENT_ENQUEUE_CAP
    : ENRICHMENT_ENQUEUE_CAP;
}
