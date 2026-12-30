import { describe, expect, it } from "vitest";

import { archiveMonthBar } from "../web/src/lib/archive-month-bar.ts";

// Fixed counts: whether the published archive holds a month below 6% of the
// peak depends on the data, so the built page alone cannot cover the minimum.
describe("archive month bar", () => {
  it.each([
    ["the peak month", 1000, 100, 100, "100"],
    ["a month above the minimum", 552, 55, 55.2, "55.2"],
    ["the first width above the minimum", 65, 7, 6.5, "6.5"],
    ["a month exactly at the minimum", 60, 6, 6, "6"],
    ["a month just below the minimum", 54, 6, 5.4, "5.4"],
    ["a month far below the minimum", 12, 6, 1.2, "1.2"],
    ["a month below 1%", 4, 6, 0.4, "<1"],
    ["a month that rounds to 0%", 0.4, 6, 0, "<1"],
  ])("%s", (_label, count, barWidth, peakPercent, peakShareLabel) => {
    expect(archiveMonthBar(count, 1000)).toEqual({ barWidth, peakPercent, peakShareLabel });
  });

  it("does not claim a share for an empty month", () => {
    expect(archiveMonthBar(0, 1000).peakShareLabel).toBe("0");
  });
});
