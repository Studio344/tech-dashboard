import { describe, expect, it } from "vitest";

import {
  dailyBoardBaseDayKey,
  dailyBoardEmptyReason,
  dailyBoardScope,
  dailyDisplayCount,
  dailyEntryCount,
  pickDailyBoardRows,
  type DailyBoardPolicy,
} from "../web/src/lib/daily-summary.ts";

type Story = { id: string; source: string; lane: string; release?: string };
const policy = (overrides: Partial<DailyBoardPolicy<Story>> = {}): DailyBoardPolicy<Story> => ({
  sourceOf: (story) => story.source,
  releaseKeyOf: (story) => (story.release ? `${story.source}::${story.release}` : null),
  isMuted: (story) => story.lane === "local-llm",
  visibleLimit: 3,
  mutedLimit: 2,
  maxPerSource: 2,
  ...overrides,
});
const story = (id: string, lane = "llm", source = id, release?: string): Story => ({
  id,
  source,
  lane,
  release,
});
const ids = (rows: ReturnType<typeof pickDailyBoardRows<Story>>) =>
  rows.map((row) => `${row.dayKey}:${row.entry.id}${row.muted ? "(m)" : ""}`);

describe("pickDailyBoardRows", () => {
  it("keeps a full base day to itself", () => {
    const rows = pickDailyBoardRows(
      [
        { dayKey: "12-20", entries: [story("a"), story("b"), story("c"), story("d")] },
        { dayKey: "12-19", entries: [story("e")] },
      ],
      policy(),
    );
    expect(ids(rows)).toEqual(["12-20:a", "12-20:b", "12-20:c"]);
  });

  it("backfills older days when the base day only has muted-lane stories", () => {
    // 2026-12-20 regression: the only story of the day was in Local Models,
    // which the category filter hides by default, so the board showed nothing.
    const rows = pickDailyBoardRows(
      [
        { dayKey: "12-20", entries: [story("ollama", "local-llm")] },
        { dayKey: "12-19", entries: [story("x"), story("y")] },
        { dayKey: "12-18", entries: [story("z"), story("w")] },
      ],
      policy(),
    );
    expect(ids(rows)).toEqual(["12-20:ollama(m)", "12-19:x", "12-19:y", "12-18:z"]);
    expect(rows.filter((row) => !row.muted)).toHaveLength(3);
  });

  it("ranks the base day first and stops at the first day that fills the board", () => {
    const rows = pickDailyBoardRows(
      [
        { dayKey: "12-20", entries: [story("a")] },
        { dayKey: "12-19", entries: [story("b"), story("c"), story("m", "local-llm")] },
        { dayKey: "12-18", entries: [story("d")] },
      ],
      policy(),
    );
    expect(ids(rows)).toEqual(["12-20:a", "12-19:b", "12-19:c", "12-19:m(m)"]);
  });

  it("folds release siblings only within one day and caps rows per source", () => {
    const rows = pickDailyBoardRows(
      [
        {
          dayKey: "12-20",
          entries: [
            story("r1", "llm", "gh", "cli"),
            story("r2", "llm", "gh", "cli"),
            story("s1", "llm", "blog"),
          ],
        },
        {
          dayKey: "12-19",
          entries: [story("r3", "llm", "gh", "cli"), story("s2", "llm", "blog"), story("s3", "llm", "blog")],
        },
      ],
      policy({ visibleLimit: 5 }),
    );
    expect(ids(rows)).toEqual(["12-20:r1", "12-20:s1", "12-19:r3", "12-19:s2"]);
    expect(rows[0]!.siblingCount).toBe(1);
    expect(rows[2]!.siblingCount).toBe(0);
  });

  it("returns no rows only when the whole window is empty", () => {
    expect(pickDailyBoardRows([{ dayKey: "12-20", entries: [] }], policy())).toEqual([]);
  });
});

describe("dailyBoardScope", () => {
  it("reads 'today' only when every row is from the current day", () => {
    expect(dailyBoardScope(["12-20", "12-20"], "12-20", "12-20")).toBe("today");
    expect(dailyBoardScope(["12-20", "12-19"], "12-20", "12-20")).toBe("latest");
    expect(dailyBoardScope(["12-19"], "12-20", "12-19")).toBe("latest");
  });

  it("falls back to the base day when nothing is picked", () => {
    expect(dailyBoardScope([], "12-20", "12-20")).toBe("today");
    expect(dailyBoardScope([], "12-20", "12-19")).toBe("latest");
  });
});

describe("dailyEntryCount", () => {
  it("counts only entries in the requested day bucket", () => {
    const entries = [
      { day: "2026-07-15" },
      { day: "2026-07-15" },
      { day: "2026-07-14" },
    ];
    expect(dailyEntryCount(entries, "2026-07-15", (entry) => entry.day)).toBe(2);
  });
});

describe("dailyDisplayCount", () => {
  it("uses the live JST count for the partial current day", () => {
    expect(dailyDisplayCount("2026-07-15", "2026-07-15", 29, 2)).toBe(29);
  });

  it("keeps archive-backed statistics for completed days", () => {
    expect(dailyDisplayCount("2026-07-14", "2026-07-15", 24, 31)).toBe(31);
  });

  it("falls back to the live count when statistics are unavailable", () => {
    expect(dailyDisplayCount("2026-07-14", "2026-07-15", 24, undefined)).toBe(24);
  });
});

describe("dailyBoardBaseDayKey", () => {
  it("counts all current-day lanes while keeping the decision board Timeline-only", () => {
    const todayKey = "2026-07-15";
    const yesterdayKey = "2026-07-14";
    const entries = [
      { day: todayKey, lane: "timeline" },
      { day: todayKey, lane: "arxiv" },
      { day: yesterdayKey, lane: "timeline" },
    ];
    const boardEntries = entries.filter((entry) => entry.lane === "timeline");
    const activityToday = dailyEntryCount(entries, todayKey, (entry) => entry.day);
    const boardToday = dailyEntryCount(boardEntries, todayKey, (entry) => entry.day);
    const boardYesterday = dailyEntryCount(
      boardEntries,
      yesterdayKey,
      (entry) => entry.day,
    );

    expect(dailyDisplayCount(todayKey, todayKey, activityToday, 1)).toBe(2);
    expect(boardToday).toBe(1);
    expect(
      dailyBoardBaseDayKey(todayKey, yesterdayKey, boardToday, boardYesterday),
    ).toBe(todayKey);
  });

  it("uses the previous Timeline day when current activity exists only in other lanes", () => {
    expect(
      dailyBoardBaseDayKey("2026-07-15", "2026-07-14", 0, 3),
    ).toBe("2026-07-14");
  });

  it("keeps the current day when it has Timeline candidates", () => {
    expect(
      dailyBoardBaseDayKey("2026-07-15", "2026-07-14", 1, 3),
    ).toBe("2026-07-15");
  });
});

describe("dailyBoardEmptyReason", () => {
  it("returns null when a summarized story is ready", () => {
    expect(dailyBoardEmptyReason(4, 1)).toBeNull();
  });

  it("distinguishes pending summaries from an empty day", () => {
    expect(dailyBoardEmptyReason(4, 0)).toBe("summary-pending");
    expect(dailyBoardEmptyReason(0, 0)).toBe("no-entries");
  });

  it("says the stories are shown above when deduplication emptied the board", () => {
    // Every board-ready story is already in the Spotlight / Top 3.
    expect(dailyBoardEmptyReason(3, 0, 3)).toBe("shown-above");
    // The base day itself has no entries, but older ready stories were shown above.
    expect(dailyBoardEmptyReason(0, 0, 1)).toBe("shown-above");
    // Rows remain: no empty state, whatever was deduplicated.
    expect(dailyBoardEmptyReason(5, 2, 3)).toBeNull();
    // Nothing was deduplicated: the earlier reasons are unchanged.
    expect(dailyBoardEmptyReason(4, 0, 0)).toBe("summary-pending");
  });
});
