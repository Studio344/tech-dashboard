/**
 * Stage 1 of the editorial quality plan (docs/09-editorial-quality-plan.md 4.2):
 * an entry without a real AI summary is in no listing, keeps its /e/ page, and
 * the surfaces it leaves behind (empty category, source, tag) do not break.
 */
import { describe, expect, it, vi } from "vitest";

const SNIPPET =
  "The release adds a streaming API for agents, lowers the price of cached input tokens and documents how existing applications migrate to the new endpoints.";
const PENDING_JA =
  "このエントリは example-blog の更新です。AI 要約未生成のため、後続の Worker run で更新されます。";
const PENDING_EN =
  "ai update from example-blog. AI summary not yet available; a future Worker run will refresh this entry.";

function fixture(id: string, overrides: Record<string, unknown> = {}) {
  return {
    id,
    source: "example-blog",
    sourceType: "blog",
    url: `https://example.com/posts/${id}/`,
    title: `Example platform ships agent streaming update ${id}`,
    titleJa: `エージェント向けストリーミング更新 ${id}`,
    titleEn: `Example platform ships agent streaming update ${id}`,
    summaryJa: "エージェント向けのストリーミングAPIを追加し、キャッシュ済み入力の料金を下げた。",
    summaryEn: "The update adds a streaming API for agents and lowers cached input pricing.",
    contentSnippet: SNIPPET,
    lang: "en",
    publishedAt: "2026-12-24T09:00:00.000Z",
    collectedAt: "2026-12-24T10:00:00.000Z",
    tags: ["agents", "streaming"],
    category: "claude",
    importance: 2,
    archiveTier: "hot",
    ...overrides,
  };
}

const READY_A = fixture("ready-a", { importance: 3 });
const READY_B = fixture("ready-b", { publishedAt: "2026-12-23T09:00:00.000Z" });
/** Newest entry of its category and source, with the highest stored importance. */
const PENDING = fixture("pending-titled", {
  summaryJa: PENDING_JA,
  summaryEn: PENDING_EN,
  importance: 3,
  publishedAt: "2026-12-25T09:00:00.000Z",
  collectedAt: "2026-12-25T09:30:00.000Z",
});
const TITLE_ECHO = fixture("pending-echo", {
  summaryJa: "エージェント向けストリーミング更新 pending-echo",
  summaryEn: "Example platform ships agent streaming update pending-echo",
});
const EMPTY = fixture("pending-empty", { summaryJa: "", summaryEn: "" });
/** The only entry of its category, source and tag: every surface it feeds runs dry. */
const LONE_PENDING = fixture("pending-lone", {
  source: "lone-source",
  category: "mcp",
  tags: ["lone-tag"],
  summaryJa: PENDING_JA,
  summaryEn: PENDING_EN,
});
const SYNTHETIC_TITLE = fixture("pending-synthetic", {
  title: "Example (example-blog) 関連アップデート",
  titleJa: "",
  titleEn: "",
  summaryJa: PENDING_JA,
  summaryEn: "",
});

const HELD_IDS = [PENDING.id, TITLE_ECHO.id, EMPTY.id, LONE_PENDING.id, SYNTHETIC_TITLE.id];

vi.mock("../data/index.json", () => ({
  default: {
    generatedAt: "2026-12-25T10:00:00.000Z",
    count: 7,
    entries: [PENDING, READY_A, READY_B, TITLE_ECHO, EMPTY, LONE_PENDING, SYNTHETIC_TITLE],
  },
}));
vi.mock("../web/src/lib/bodies.ts", () => ({
  hasRealBody: () => false,
}));

const data = await import("../web/src/lib/data.ts");
const { isDetailPageEntry, isListableEntry, isPublishableEntry } = await import(
  "../web/src/lib/entry-publication.ts"
);
const { collectAddressableDetailEntries } = await import(
  "../web/src/lib/detail-addressability.ts"
);
const { needsSummaryGeneration } = await import("../harness/pipeline/summary-quality.ts");

const ids = (entries: ReadonlyArray<{ id: string }>) => entries.map((entry) => entry.id);

describe("listing gate decision", () => {
  it("lists an entry with a real summary", () => {
    expect(isListableEntry(READY_A)).toBe(true);
    expect(isListableEntry(READY_B)).toBe(true);
  });

  it("withholds pending boilerplate, a title echo and an empty summary", () => {
    for (const held of [PENDING, TITLE_ECHO, EMPTY, LONE_PENDING, SYNTHETIC_TITLE]) {
      expect(isListableEntry(held), held.id).toBe(false);
    }
  });

  it("makes no exception for importance or age", () => {
    expect(isListableEntry({ ...PENDING, importance: 3 })).toBe(false);
    expect(
      isListableEntry({
        ...PENDING,
        publishedAt: "2026-01-01T00:00:00.000Z",
        collectedAt: "2026-01-01T00:00:00.000Z",
      }),
    ).toBe(false);
  });

  it("agrees with the summary queue on what has no summary", () => {
    // A held entry must be one the queue still wants to summarize, and a fully
    // summarized entry must be listed: the two decisions never strand an entry
    // that is both "done" for the queue and hidden from readers.
    for (const candidate of [READY_A, READY_B, PENDING, TITLE_ECHO, EMPTY, LONE_PENDING]) {
      expect(isListableEntry(candidate), candidate.id).toBe(!needsSummaryGeneration(candidate));
    }
  });

  it("lists an entry with one real summary and shows it in the other language as a fallback", () => {
    // Existing display rule (LL-074), unchanged: the English view falls back to
    // the Japanese summary with a language badge. The queue still regenerates
    // such an entry, so this is the one place the two decisions differ, and it
    // differs toward showing a real summary, never toward showing none.
    const jaOnly = { ...READY_A, summaryEn: "" };
    expect(isListableEntry(jaOnly)).toBe(true);
    expect(needsSummaryGeneration(jaOnly)).toBe(true);
    expect(data.summaryForLangWithFallback(jaOnly, "en")).toEqual({
      text: jaOnly.summaryJa,
      isFallback: true,
      fallbackLang: "ja",
    });
  });

  it("is the same decision the feeds use", () => {
    for (const candidate of [READY_A, PENDING, TITLE_ECHO, EMPTY, SYNTHETIC_TITLE]) {
      expect(isListableEntry(candidate)).toBe(isPublishableEntry(candidate));
    }
  });
});

describe("listings hold only summarized entries", () => {
  it("keeps held entries out of every listing collection", () => {
    const collections: Record<string, ReadonlyArray<{ id: string }>> = {
      ALL_ENTRIES: data.ALL_ENTRIES,
      MAIN_TIMELINE_ENTRIES: data.MAIN_TIMELINE_ENTRIES,
      PUBLISHABLE_ENTRIES: data.PUBLISHABLE_ENTRIES,
      KNOWLEDGE_ENTRIES: data.KNOWLEDGE_ENTRIES,
      ARXIV_ENTRIES: data.ARXIV_ENTRIES,
      RESEARCH_ENTRIES: data.RESEARCH_ENTRIES,
      latest: data.latest(50),
      "entriesFor(claude)": data.entriesFor("claude"),
      "entriesFor(mcp)": data.entriesFor("mcp"),
      "entriesForTagPage(agents)": data.entriesForTagPage("agents"),
      "entriesForTagPage(lone-tag)": data.entriesForTagPage("lone-tag"),
      ticker: data.selectTickerItems(data.ALL_ENTRIES),
      tickerDay: data.selectTickerDayEntries(data.ALL_ENTRIES, new Date("2026-12-25T12:00:00Z")).entries,
    };
    for (const [name, entries] of Object.entries(collections)) {
      for (const held of HELD_IDS) {
        expect(ids(entries), name).not.toContain(held);
      }
    }
    expect(ids(data.ALL_ENTRIES)).toEqual([READY_A.id, READY_B.id]);
    expect(ids(data.PUBLISHABLE_ENTRIES)).toEqual(ids(data.ALL_ENTRIES));
  });

  it("never picks a held entry for the Spotlight or the lead, even at importance 3", () => {
    expect(data.featured()?.id).toBe(READY_A.id);
    expect(data.leadEntry()?.id).toBe(READY_A.id);
  });

  it("never offers a held entry as related, same-source, same-tag or adjacent", () => {
    const ready = data.ALL_ENTRIES[0]!;
    const neighbours = [
      ...data.relatedEntries(ready, 20),
      ...data.entriesBySource(ready, 20),
      ...data.entriesByTag(ready, 20),
      ...Object.values(data.adjacentInCategory(ready)),
    ];
    expect(ids(neighbours.filter(Boolean) as Array<{ id: string }>)).toEqual(
      expect.arrayContaining([READY_B.id]),
    );
    for (const held of HELD_IDS) {
      expect(ids(neighbours.filter(Boolean) as Array<{ id: string }>)).not.toContain(held);
    }
  });

  it("counts only listed entries per category and tag", () => {
    expect(data.countByCategory()["claude"]).toBe(2);
    expect(data.countByCategory().mcp).toBe(0);
    expect(data.tagEntryCount("agents")).toBe(2);
    expect(data.tagEntryCount("lone-tag")).toBe(0);
    expect(ids(data.trendingTopicTags(20, new Date("2026-12-25T12:00:00Z")) as never)).not.toContain(
      "lone-tag",
    );
  });
});

describe("a summary-pending entry keeps its page", () => {
  const routed = () => ids(collectAddressableDetailEntries(data.DETAIL_PAGE_ENTRIES));

  it("builds a route for a held entry with a real title", () => {
    for (const held of [PENDING, TITLE_ECHO, EMPTY, LONE_PENDING]) {
      expect(isDetailPageEntry(held), held.id).toBe(true);
      expect(routed(), held.id).toContain(held.id);
    }
  });

  it("builds a route for every listed entry", () => {
    expect(routed()).toEqual(expect.arrayContaining(ids(data.ALL_ENTRIES)));
  });

  it("builds no route for a synthetic-title placeholder or a moving release alias", () => {
    expect(isDetailPageEntry(SYNTHETIC_TITLE)).toBe(false);
    expect(routed()).not.toContain(SYNTHETIC_TITLE.id);
    expect(
      isDetailPageEntry({
        ...READY_A,
        sourceType: "release",
        url: "https://github.com/zed-industries/zed/releases/tag/nightly",
      }),
    ).toBe(false);
  });

  it("still reports how many entries are waiting, which the listing can no longer show", () => {
    expect(data.fallbackMetrics(data.DETAIL_PAGE_ENTRIES)).toMatchObject({
      fallbackEntries: 4,
      realSummaryEntries: 2,
    });
    expect(data.fallbackMetrics(data.ALL_ENTRIES).fallbackEntries).toBe(0);
    expect(ids(data.PENDING_SUMMARY_ENTRIES)).toEqual(expect.arrayContaining(HELD_IDS));
  });
});

describe("surfaces left short by the gate do not break", () => {
  const pendingPage = () => data.DETAIL_PAGE_ENTRIES.find((entry) => entry.id === PENDING.id)!;
  const lonePage = () => data.DETAIL_PAGE_ENTRIES.find((entry) => entry.id === LONE_PENDING.id)!;

  it("renders an empty category, source and tag as empty instead of throwing", () => {
    expect(data.entriesFor("mcp")).toEqual([]);
    expect(data.sparkline("mcp")).toEqual([0, 0, 0, 0, 0, 0, 0]);
    expect(data.sparklineHeights("mcp")).toEqual([0, 0, 0, 0, 0, 0, 0]);
    expect(data.entriesForTagPage("lone-tag")).toEqual([]);
    expect(data.STATIC_TAG_PAGE_TAGS).not.toContain("lone-tag");
    expect(data.latestListedActivityForSource("lone-source")).toEqual({
      latestCollectedAt: undefined,
      latestPublishedAt: undefined,
    });
  });

  it("links a tag that only a held entry carries to search, not to a tag page", () => {
    expect(data.tagHref("lone-tag")).toBe("/search?q=lone-tag&tag=lone-tag");
  });

  it("gives a pending page its neighbours from the listing without listing itself", () => {
    const pending = pendingPage();
    expect(data.adjacentInCategory(pending)).toEqual({});
    expect(ids(data.relatedEntries(pending))).toEqual([READY_A.id, READY_B.id]);
    expect(ids(data.entriesBySource(pending))).toEqual([READY_A.id, READY_B.id]);
    expect(ids(data.entriesByTag(pending))).toEqual([READY_A.id, READY_B.id]);
    expect(data.categoryImportanceStanding(pending)).toEqual({ total: 2, sameOrHigher: 1 });
  });

  it("gives a pending page in an otherwise empty category empty rails and no average", () => {
    const lone = lonePage();
    expect(data.adjacentInCategory(lone)).toEqual({});
    expect(data.relatedEntries(lone)).toEqual([]);
    expect(data.entriesBySource(lone)).toEqual([]);
    expect(data.entriesByTag(lone)).toEqual([]);
    expect(data.categoryImportanceStanding(lone)).toEqual({ total: 0, sameOrHigher: 0 });
    expect(data.sourceImportanceStats(lone)).toEqual({ average: null, listedCount: 0 });
    expect(data.latestListedCollectedAtForEntry(lone)).toBe(lone.collectedAt);
  });
});
