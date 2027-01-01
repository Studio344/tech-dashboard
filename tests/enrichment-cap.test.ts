import { describe, expect, it } from "vitest";
import { bodyEnqueueAllowance } from "../worker/src/body-queue.ts";
import {
  BACKLOG_DRAIN_ENRICHMENT_ENQUEUE_CAP,
  BACKLOG_DRAIN_UNTIL,
  ENRICHMENT_ENQUEUE_CAP,
  enrichmentEnqueueCapAt,
} from "../worker/src/enrichment-cap.ts";

// The larger allowance was approved on 2026-12-26 for two to three days. It
// must end by itself: nobody has to remember to set it back. The standing
// allowance it falls back to was raised from 35 to 53 on 2027-01-02, for good.
describe("shared enrichment allowance: 65 until the end of 2026-12-29 JST, then the standing 53", () => {
  const untilMs = Date.parse("2026-12-29T23:59:59+09:00");

  it("keeps the approved numbers and the approved end", () => {
    expect(ENRICHMENT_ENQUEUE_CAP).toBe(53);
    expect(BACKLOG_DRAIN_ENRICHMENT_ENQUEUE_CAP).toBe(65);
    expect(BACKLOG_DRAIN_UNTIL).toBe("2026-12-29T23:59:59+09:00");
    expect(new Date(untilMs).toISOString()).toBe("2026-12-29T14:59:59.000Z");
  });

  it("gives 65 up to the end", () => {
    expect(enrichmentEnqueueCapAt(Date.parse("2026-12-26T18:00:00+09:00"))).toBe(65);
    expect(enrichmentEnqueueCapAt(Date.parse("2026-12-29T23:00:00+09:00"))).toBe(65);
    expect(enrichmentEnqueueCapAt(untilMs)).toBe(65);
  });

  it("gives the standing 53 from the first millisecond after the end", () => {
    expect(enrichmentEnqueueCapAt(untilMs + 1)).toBe(53);
    // The first hourly run of 2026-12-30 JST.
    expect(enrichmentEnqueueCapAt(Date.parse("2026-12-30T00:01:00+09:00"))).toBe(53);
    expect(enrichmentEnqueueCapAt(Date.parse("2027-06-01T00:00:00Z"))).toBe(53);
  });

  it("has no end date for the standing 53", () => {
    for (const at of ["2027-01-02T12:00:00+09:00", "2028-01-01T00:00:00Z", "2035-01-01T00:00:00Z"]) {
      expect(enrichmentEnqueueCapAt(Date.parse(at))).toBe(53);
    }
  });

  it("gives the standing 53 for a time that cannot be read", () => {
    for (const nowMs of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      expect(enrichmentEnqueueCapAt(nowMs)).toBe(53);
    }
  });

  it("sends up to ten bodies a run at 65, and five at most next to a full run of summaries", () => {
    expect(bodyEnqueueAllowance(65, 0, 35)).toBe(10);
    expect(bodyEnqueueAllowance(65, 6, 35)).toBe(9);
    expect(bodyEnqueueAllowance(65, 35, 35)).toBe(5);
    // The same runs at 35, the standing allowance until 2027-01-02.
    expect(bodyEnqueueAllowance(35, 6, 35)).toBe(4);
    expect(bodyEnqueueAllowance(35, 35, 35)).toBe(0);
  });

  it("sends up to eight bodies a run at 53, and three next to a full run of summaries", () => {
    expect(bodyEnqueueAllowance(ENRICHMENT_ENQUEUE_CAP, 0, 35)).toBe(8);
    expect(bodyEnqueueAllowance(ENRICHMENT_ENQUEUE_CAP, 5, 35)).toBe(8);
    expect(bodyEnqueueAllowance(ENRICHMENT_ENQUEUE_CAP, 6, 35)).toBe(7);
    expect(bodyEnqueueAllowance(ENRICHMENT_ENQUEUE_CAP, 11, 35)).toBe(7);
    expect(bodyEnqueueAllowance(ENRICHMENT_ENQUEUE_CAP, 12, 35)).toBe(6);
    expect(bodyEnqueueAllowance(ENRICHMENT_ENQUEUE_CAP, 35, 35)).toBe(3);
  });

  it("stays within 53 summary jobs' worth and 38 KV writes a run at the standing allowance", () => {
    for (let summaryJobs = 0; summaryJobs <= 35; summaryJobs++) {
      const bodyJobs = bodyEnqueueAllowance(ENRICHMENT_ENQUEUE_CAP, summaryJobs, 35);
      expect(summaryJobs + 6 * bodyJobs).toBeLessThanOrEqual(53);
      // One KV write per job; 38 an hour are 912 of the 1,000 a day.
      expect(summaryJobs + bodyJobs).toBeLessThanOrEqual(38);
    }
  });

  it("stays within 65 summary jobs' worth and 40 KV writes a run", () => {
    // ENQUEUE_MAX_NEW keeps the summary jobs of one run at 35.
    for (let summaryJobs = 0; summaryJobs <= 35; summaryJobs++) {
      const bodyJobs = bodyEnqueueAllowance(BACKLOG_DRAIN_ENRICHMENT_ENQUEUE_CAP, summaryJobs, 35);
      expect(summaryJobs + 6 * bodyJobs).toBeLessThanOrEqual(65);
      // One KV write per job; 40 an hour are 960 of the 1,000 a day.
      expect(summaryJobs + bodyJobs).toBeLessThanOrEqual(40);
    }
  });
});
