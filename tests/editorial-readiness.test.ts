import { readFileSync } from "node:fs";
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
  it("is complete only with a real summary, a body and an image or the site's cover card", () => {
    expect(assessEditorialReadiness(entry({ id: "a" }), true)).toEqual({
      summary: true,
      body: true,
      image: true,
      coverCard: false,
      complete: true,
      completeWithRealImage: true,
    });
    expect(assessEditorialReadiness(entry({ id: "a" }), false)).toMatchObject({
      complete: false,
      completeWithRealImage: false,
    });
    // No stored picture: the cover card takes its place. The real-image
    // definition of before 2026-12-29 still says "not complete".
    expect(assessEditorialReadiness(entry({ id: "a", image: undefined }), true)).toEqual({
      summary: true,
      body: true,
      image: false,
      coverCard: true,
      complete: true,
      completeWithRealImage: false,
    });
    expect(assessEditorialReadiness(entry({ id: "a", image: { src: "  " } }), true)).toMatchObject({
      image: false,
      coverCard: true,
    });
  });

  it("counts no cover card for an entry with a picture, without a title, or without a body", () => {
    // A picture: the card is not what the reader sees.
    expect(assessEditorialReadiness(entry({ id: "a" }), true).coverCard).toBe(false);
    // No title in any language: there is nothing to print on the cover.
    const untitled = entry({ id: "a", image: undefined, title: "", titleJa: "  ", titleEn: null });
    expect(assessEditorialReadiness(untitled, true)).toMatchObject({
      image: false,
      coverCard: false,
      complete: false,
      completeWithRealImage: false,
    });
    // A cover card does not stand in for a body or a summary.
    expect(assessEditorialReadiness(entry({ id: "a", image: undefined }), false).complete).toBe(false);
    expect(assessEditorialReadiness(entry({ id: "a", image: undefined, ...PENDING }), true).complete).toBe(false);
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
    expect(report.completeImageBasis).toBe("image-or-cover-card");
    expect(report.all).toEqual({
      total: 7, summaryReady: 3, bodyReady: 2,
      imageReady: 6, coverCardReady: 1, imageOrCoverReady: 7,
      complete: 2, completeWithRealImage: 2,
    });
    expect(report.byImportance["3"]).toEqual({
      total: 1, summaryReady: 1, bodyReady: 1,
      imageReady: 1, coverCardReady: 0, imageOrCoverReady: 1,
      complete: 1, completeWithRealImage: 1,
    });
    expect(report.byImportance["2"]).toEqual({
      total: 2, summaryReady: 2, bodyReady: 1,
      imageReady: 1, coverCardReady: 1, imageOrCoverReady: 2,
      complete: 1, completeWithRealImage: 1,
    });
    expect(report.byImportance["1"]).toEqual({
      total: 4, summaryReady: 0, bodyReady: 0,
      imageReady: 4, coverCardReady: 0, imageOrCoverReady: 4,
      complete: 0, completeWithRealImage: 0,
    });
    expect(report.newEntries).toEqual({
      total: 4, summaryReady: 2, bodyReady: 1,
      imageReady: 3, coverCardReady: 1, imageOrCoverReady: 4,
      complete: 1, completeWithRealImage: 1,
    });
  });

  // The two image rates stay apart: an entry without a stored picture adds to
  // `complete` through its cover card and never to the real-image counts.
  it("records the real-image rate and the cover-card rate side by side", () => {
    const withBodies = { ...context, bodyIds: new Set(["photo", "cover", "untitled"]) };
    const untitled = { image: undefined, title: " ", titleJa: "", titleEn: null };
    const report = summarizeEditorialReadiness(
      [
        entry({ id: "photo", importance: 3 }),
        entry({ id: "cover", importance: 3, image: undefined }),
        entry({ id: "cover-no-body", importance: 3, image: null }),
        // Its summary is real (it does not echo a title), but no card can be drawn.
        entry({ id: "untitled", importance: 3, ...untitled }),
      ],
      withBodies,
    );
    expect(report.byImportance["3"]).toEqual({
      total: 4, summaryReady: 4, bodyReady: 3,
      imageReady: 1, coverCardReady: 2, imageOrCoverReady: 3,
      complete: 2, completeWithRealImage: 1,
    });
    const bucket = report.all;
    expect(bucket.imageOrCoverReady).toBe(bucket.imageReady + bucket.coverCardReady);
    expect(bucket.completeWithRealImage).toBeLessThanOrEqual(bucket.complete);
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
    expect(report.all).toEqual({
      total: 0, summaryReady: 0, bodyReady: 0,
      imageReady: 0, coverCardReady: 0, imageOrCoverReady: 0,
      complete: 0, completeWithRealImage: 0,
    });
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

// The cover-card count stands on what the site draws for an entry without a
// picture. If a page stopped drawing it, the count would name a card that no
// reader sees: these keep the measurement and the display together.
describe("the cover card the count refers to", () => {
  const source = (path: string) => readFileSync(new URL(`../web/src/${path}`, import.meta.url), "utf8");

  // Site owner, 2027-01-02: own drawings on every surface. No card may go back
  // to a picture that its source shares.
  it("is this site's own drawing on every card, whatever picture its source shares", () => {
    for (const path of ["components/HybridCard.astro", "components/EntryCard.astro", "components/KnowledgeCard.astro"]) {
      expect(source(path), path).toMatch(/<img\s+src=\{entryCardArt\(entry\)\}\s+alt=""/);
    }
    const home = source("pages/index.astro");
    expect(home).toMatch(/<img\s+src=\{entryCardArt\(feat\)\}\s+alt=""/);
    expect(home).toMatch(/<img\s+src=\{entryCardArt\(e\)\}\s+alt=""/);
    const article = source("pages/e/[id].astro");
    expect(article).toMatch(/<img src=\{entryCardArt\(r\)\} alt=""/);
    expect(article).toContain("articleSocialImage(entryShareArt(entry).key,");
    for (const path of ["components/HybridCard.astro", "components/EntryCard.astro", "components/KnowledgeCard.astro", "pages/index.astro", "pages/e/[id].astro"]) {
      expect(source(path), path).not.toMatch(/\bimage(?:\?|!)?\.src\b/);
    }
  });

  it("gives way to a drawing in the article hero for every entry, whatever picture its source shares", () => {
    const page = source("pages/e/[id].astro");
    const opening = page.slice(page.indexOf('id="ed-hero"'), page.indexOf('<article class="entry-detail"'));
    expect(opening).toContain('<div class="hd-drawing" aria-hidden="true" set:html={heroDrawing} />');
    expect(opening).toContain("イメージ図");
    expect(opening).not.toMatch(/entry\.image|<picture|url\(/);
    expect(page).not.toContain("hasHeroPhoto");
  });
});
