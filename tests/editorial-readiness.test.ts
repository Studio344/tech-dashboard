import { describe, expect, it } from "vitest";
import {
  assessEditorialReadiness,
  summarizeEditorialReadiness,
  type EditorialReadinessEntry,
} from "../harness/pipeline/editorial-readiness.ts";
import { needsSummaryGeneration } from "../harness/pipeline/summary-quality.ts";

// docs/09-editorial-quality-plan.md: the Publisher measures what a publication
// gate would withhold before any entry is withheld.

const SNIPPET =
  "The release adds a streaming API for agents, lowers the price of cached input tokens and documents how existing applications migrate to the new endpoints.";

function entry(overrides: Partial<EditorialReadinessEntry> & { id: string }): EditorialReadinessEntry {
  return {
    url: `https://example.com/posts/${overrides.id}/`,
    title: `Example platform ships agent streaming update ${overrides.id}`,
    titleJa: `エージェント向けストリーミング更新 ${overrides.id}`,
    titleEn: `Example platform ships agent streaming update ${overrides.id}`,
    summaryJa: "エージェント向けのストリーミングAPIを追加し、キャッシュ済み入力の料金を下げた。",
    summaryEn: "The update adds a streaming API for agents and lowers cached input pricing.",
    contentSnippet: SNIPPET,
    source: "example-blog",
    sourceType: "blog",
    lang: "en",
    importance: 2,
    image: { src: "https://example.com/cover.png" },
    ...overrides,
  };
}

const PENDING = {
  summaryJa: "このエントリは example-blog の更新です。AI 要約未生成のため、後続の Worker run で更新されます。",
  summaryEn: "ai update from example-blog. AI summary not yet available; a future Worker run will refresh this entry.",
};

describe("editorial readiness of one entry", () => {
  it("is complete only with a real summary, a body and an image", () => {
    expect(assessEditorialReadiness(entry({ id: "a" }), true)).toEqual({
      summary: true,
      body: true,
      image: true,
      complete: true,
    });
    expect(assessEditorialReadiness(entry({ id: "a" }), false).complete).toBe(false);
    expect(assessEditorialReadiness(entry({ id: "a", image: undefined }), true)).toMatchObject({
      image: false,
      complete: false,
    });
    expect(assessEditorialReadiness(entry({ id: "a", image: { src: "  " } }), true).image).toBe(false);
  });

  it("treats the deterministic fallback and a title echo as no summary", () => {
    expect(assessEditorialReadiness(entry({ id: "a", ...PENDING }), true)).toMatchObject({
      summary: false,
      complete: false,
    });
    const echo = entry({ id: "b" });
    expect(assessEditorialReadiness({ ...echo, summaryJa: echo.titleJa }, true).summary).toBe(false);
    expect(assessEditorialReadiness(entry({ id: "c", summaryJa: "", summaryEn: "" }), true).summary).toBe(false);
  });

  it("agrees with the summary queue about what still needs a summary", () => {
    for (const candidate of [
      entry({ id: "a" }),
      entry({ id: "b", ...PENDING }),
      entry({ id: "c", summaryEn: "" }),
    ]) {
      expect(assessEditorialReadiness(candidate, false).summary).toBe(!needsSummaryGeneration(candidate));
    }
  });
});

describe("editorial readiness report", () => {
  const baseline = new Set(["old-ready", "old-pending", "old-thin"]);
  const context = {
    isBaselineEntry: (candidate: EditorialReadinessEntry) => baseline.has(candidate.id),
    bodyIds: new Set(["old-ready", "new-ready"]),
  };
  const thin = { title: "v1.2.3", titleJa: "v1.2.3", titleEn: "v1.2.3", contentSnippet: "" };
  const entries = [
    entry({ id: "old-ready", importance: 3 }),
    entry({ id: "old-pending", importance: 1, ...PENDING }),
    entry({ id: "old-thin", importance: 1, ...PENDING, ...thin }),
    entry({ id: "new-ready", importance: 2 }),
    entry({ id: "new-no-image", importance: 2, image: undefined }),
    entry({ id: "new-pending", importance: 1, ...PENDING }),
    entry({ id: "new-thin", importance: 1, ...PENDING, ...thin }),
  ];

  it("counts each part for all entries, per importance and for new entries", () => {
    const report = summarizeEditorialReadiness(entries, context);
    expect(report.stage).toBe("summary-gate");
    expect(report.all).toEqual({ total: 7, summaryReady: 3, bodyReady: 2, imageReady: 6, complete: 2 });
    expect(report.byImportance["3"]).toEqual({ total: 1, summaryReady: 1, bodyReady: 1, imageReady: 1, complete: 1 });
    expect(report.byImportance["2"]).toEqual({ total: 2, summaryReady: 2, bodyReady: 1, imageReady: 1, complete: 1 });
    expect(report.byImportance["1"]).toEqual({ total: 4, summaryReady: 0, bodyReady: 0, imageReady: 4, complete: 0 });
    expect(report.newEntries).toEqual({ total: 4, summaryReady: 2, bodyReady: 1, imageReady: 3, complete: 1 });
  });

  it("separates what a summary gate would hold from what is already published without a summary", () => {
    expect(summarizeEditorialReadiness(entries, context).gateShadow).toEqual({
      heldNewEntries: 2,
      heldNewEntriesWithoutGrounding: 1,
      publishedWithoutSummary: 2,
      publishedWithoutSummaryAndGrounding: 1,
    });
  });

  it("holds nothing when every new entry has a summary", () => {
    const ready = entries.filter((candidate) => !candidate.id.endsWith("pending") && !candidate.id.endsWith("thin"));
    expect(summarizeEditorialReadiness(ready, context).gateShadow).toEqual({
      heldNewEntries: 0,
      heldNewEntriesWithoutGrounding: 0,
      publishedWithoutSummary: 0,
      publishedWithoutSummaryAndGrounding: 0,
    });
  });

  it("reports the median length of real Japanese summaries only", () => {
    const sized = [
      entry({ id: "s1", summaryJa: "あ".repeat(40) + "を追加した。" }),
      entry({ id: "s2", summaryJa: "い".repeat(90) + "を変更した。" }),
      entry({ id: "s3", summaryJa: "う".repeat(140) + "を公開した。" }),
      entry({ id: "s4", ...PENDING }),
    ];
    expect(summarizeEditorialReadiness(sized, context).summaryJaMedianChars).toBe(96);
    expect(summarizeEditorialReadiness([sized[0]!, sized[1]!], context).summaryJaMedianChars).toBe(71);
  });

  it("returns zeroes and no median for an empty index", () => {
    const report = summarizeEditorialReadiness([], context);
    expect(report.all).toEqual({ total: 0, summaryReady: 0, bodyReady: 0, imageReady: 0, complete: 0 });
    expect(report.newEntries.total).toBe(0);
    expect(report.summaryJaMedianChars).toBeNull();
  });

  it("keeps counting when stored data holds an importance outside 1-3", () => {
    const odd = { ...entry({ id: "odd" }), importance: 0 as unknown as 1 };
    const report = summarizeEditorialReadiness([odd, entry({ id: "ok", importance: 3 })], context);
    expect(report.all.total).toBe(2);
    expect(report.byImportance["3"].total).toBe(1);
    expect(report.byImportance["1"].total + report.byImportance["2"].total).toBe(0);
  });
});
