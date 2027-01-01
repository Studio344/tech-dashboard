/**
 * worker/src/enrichment-cap.ts
 *
 * The allowance that summary and body jobs share in one Publisher run
 * (ENRICHMENT_ENQUEUE_MAX_TOTAL), counted in summary jobs; a body counts as
 * six (bodyEnqueueAllowance in body-queue.ts). scripts/run-publisher.ts asks
 * for it once per run.
 */

/**
 * The standing allowance. Raised from 35 to 53 on 2027-01-02 by a decision of
 * the site owner, with no end date: at 35 a run sent five bodies at most, and
 * the articles that wait for a body grew by about 20 a day.
 *
 * Measured on main data from 2026-12-31 20:31 to 2027-01-01 18:31 UTC (22
 * hours): 84 bodies merged (about 92 a day), the number that waits went from
 * 132 to 151, so about 112 new ones a day. At 53 a run sends
 * floor((53 - summary jobs) / 6) bodies: eight with up to five summary jobs,
 * seven with six to eleven. At the same share of the hourly maximum that
 * arrived at 35 (92 of 120), that is about 128 to 147 a day.
 *
 * ENQUEUE_MAX_NEW keeps summary jobs at 35 a run, so a run sends
 * 35 + floor(18 / 6) = 38 jobs at most, one KV write each: 912 a day against
 * the 1,000 writes of the Free plan. A run sends no more bodies than wait, so
 * once the waiting ones are done the cost follows the new articles.
 */
export const ENRICHMENT_ENQUEUE_CAP = 53;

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
