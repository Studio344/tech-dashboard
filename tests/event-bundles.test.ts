/**
 * Stage 3 shadow of docs/09-editorial-quality-plan.md (section 5): the shared
 * detector of articles that report the same thing.
 */
import { describe, expect, it } from "vitest";
import {
  EVENT_BUNDLE_RULES,
  detectEventBundles,
  eventPairKind,
  titleSimilarity,
  type EventBundleEntry,
} from "../harness/pipeline/event-bundles.ts";

const NOW = Date.parse("2026-12-26T00:00:00Z");
const HOUR = 3_600_000;

let seq = 0;
function entry(title: string, hoursAgo: number, over: Partial<EventBundleEntry> = {}): EventBundleEntry {
  seq += 1;
  return {
    id: `id${String(seq).padStart(4, "0")}`,
    url: `https://example.com/${seq}`,
    title,
    source: `source-${seq}`,
    sourceType: "blog",
    publishedAt: new Date(NOW - hoursAgo * HOUR).toISOString(),
    ...over,
  };
}

describe("titleSimilarity", () => {
  it("is 1 for the same title, whatever the spacing, case and width", () => {
    expect(titleSimilarity("Claude Code 入門", "ｃｌａｕｄｅ　ｃｏｄｅ入門")).toBe(1);
  });

  it("is 0 for an empty or one-character title", () => {
    expect(titleSimilarity("", "Claude Code")).toBe(0);
    expect(titleSimilarity("a", "a")).toBe(0);
  });

  it("falls with the share of differing text", () => {
    const close = titleSimilarity("Joint statement from Anthropic and OpenAI", "Joint statement from OpenAI and Anthropic");
    const far = titleSimilarity("Joint statement from Anthropic and OpenAI", "写真のポートフォリオサイトをAIで作った話");
    expect(close).toBeGreaterThanOrEqual(EVENT_BUNDLE_RULES.duplicateTitleSimilarity);
    expect(far).toBeLessThan(0.1);
  });
});

describe("eventPairKind", () => {
  it("calls the same title posted on two sites within 72 hours a duplicate", () => {
    const a = entry("ノートPCで動く日本法特化の4Bモデル「XLaw-JP-4B」を公開しました", 30);
    const b = entry("ノートPCで動く日本法特化の4Bモデル「XLaw-JP-4B」を公開しました", 29);
    expect(eventPairKind(a, b)).toEqual({ kind: "duplicate", similarity: 1 });
  });

  it("does not pair the same title outside the 72 hour window, and pairs it at the boundary", () => {
    const title = "Bringing real-time security oversight to AI agents";
    expect(eventPairKind(entry(title, 100), entry(title, 100 - 72))?.kind).toBe("duplicate");
    expect(eventPairKind(entry(title, 100), entry(title, 100 - 73))).toBeNull();
  });

  it("needs two shared names or numbers for a looser title match", () => {
    const official = entry("Introducing Sandcastle Runtime 2048 for enterprise teams", 10);
    const report = entry("Sandcastle Runtime 2048 for enterprise: first look", 8);
    const pair = eventPairKind(official, report);
    expect(pair?.kind).toBe("sameEvent");
    expect(pair!.similarity).toBeGreaterThanOrEqual(EVENT_BUNDLE_RULES.sameEventTitleSimilarity);
    expect(pair!.similarity).toBeLessThan(EVENT_BUNDLE_RULES.duplicateTitleSimilarity);

    // The same closeness without two identifying names is not a pair: words
    // every article of a category carries (Claude, Code, ...) do not count.
    const one = entry("Claude Codeを使って経理の業務を効率化した話", 10);
    const other = entry("Claude Codeを使って開発を効率化した話をまとめます", 8);
    expect(titleSimilarity(one.title, other.title)).toBeGreaterThanOrEqual(EVENT_BUNDLE_RULES.sameEventTitleSimilarity);
    expect(titleSimilarity(one.title, other.title)).toBeLessThan(EVENT_BUNDLE_RULES.duplicateTitleSimilarity);
    expect(eventPairKind(one, other)).toBeNull();
  });

  it("never pairs release feed entries or titles that name different versions", () => {
    const release = { sourceType: "release" };
    expect(eventPairKind(entry("Zed Editor Releases v1.16.2", 5, release), entry("Zed Editor Releases v1.16.2", 4, release))).toBeNull();
    expect(eventPairKind(entry("Widget 1.2 がリリースされました", 5), entry("Widget 1.3 がリリースされました", 4))).toBeNull();
    expect(eventPairKind(entry("Widget 1.2 がリリースされました", 5), entry("Widget 1.2 がリリースされました", 4))?.kind).toBe("duplicate");
  });

  it("calls the original's title on a press or link-blog post the same event, not a duplicate", () => {
    // Found in the index on 2026-12-30: the link blog's post about the article.
    const title = "Investigating three real-world incidents in our cybersecurity evaluations";
    const original = entry(title, 30, { source: "anthropic-news" });
    const linkBlog = entry(title, 7, { source: "simonw-blog" });
    expect(eventPairKind(original, linkBlog)).toEqual({ kind: "sameEvent", similarity: 1 });
    expect(eventPairKind(linkBlog, original)?.kind).toBe("sameEvent");
    expect(eventPairKind(original, entry(title, 7, { source: "techcrunch" }))?.kind).toBe("sameEvent");
    // The same source listing one post twice is still a duplicate.
    expect(eventPairKind(linkBlog, entry(title, 5, { source: "simonw-blog" }))?.kind).toBe("duplicate");
    // Authors cross-posting on community platforms and one publisher's two blogs stay duplicates.
    expect(eventPairKind(entry(title, 9, { source: "zenn-mcp" }), entry(title, 8, { source: "qiita-mcp" }))?.kind).toBe("duplicate");
    expect(eventPairKind(entry(title, 9, { source: "google-keyword" }), entry(title, 8, { source: "google-deepmind" }))?.kind).toBe("duplicate");
  });

  it("does not pair an article with itself, the same URL, or an entry without a readable date", () => {
    const a = entry("Bringing real-time security oversight to AI agents", 5);
    expect(eventPairKind(a, a)).toBeNull();
    expect(eventPairKind(a, { ...a, id: "other" })).toBeNull();
    expect(eventPairKind(a, entry(a.title, 5, { publishedAt: "not a date" }))).toBeNull();
  });
});

describe("detectEventBundles", () => {
  it("reports nothing for no entries", () => {
    expect(detectEventBundles([], NOW)).toMatchObject({
      stage: "shadow", compared: 0, bundles: 0, bundledEntries: 0, surplusEntries: 0, oversizeGroups: 0, listed: [],
    });
  });

  it("groups duplicates, counts the surplus and lists members earliest first", () => {
    const title = "Pushing the frontier of natural conversations with Gemini Live";
    const late = entry(title, 2, { source: "google-deepmind" });
    const early = entry(title, 3, { source: "google-keyword" });
    const report = detectEventBundles([late, entry("写真のポートフォリオサイトをAIで作った話", 2), early], NOW);
    expect(report).toMatchObject({
      compared: 3, bundles: 1, duplicateBundles: 1, sameEventBundles: 0, bundledEntries: 2, surplusEntries: 1,
    });
    expect(report.listed).toEqual([{
      kind: "duplicate",
      minSimilarity: 1,
      entries: [
        { id: early.id, source: "google-keyword", title, publishedAt: early.publishedAt },
        { id: late.id, source: "google-deepmind", title, publishedAt: late.publishedAt },
      ],
    }]);
  });

  it("counts a bundle of an article and a post about it as sameEvent", () => {
    const title = "Investigating three real-world incidents in our cybersecurity evaluations";
    const report = detectEventBundles([
      entry(title, 30, { source: "anthropic-news" }), entry(title, 7, { source: "simonw-blog" }),
    ], NOW);
    expect(report).toMatchObject({ bundles: 1, duplicateBundles: 0, sameEventBundles: 1, bundledEntries: 2 });
    expect(report.listed[0].kind).toBe("sameEvent");
  });

  it("ignores articles older than the lookback window and release feed entries", () => {
    const title = "Bringing real-time security oversight to AI agents";
    const old = EVENT_BUNDLE_RULES.lookbackDays * 24 + 1;
    const report = detectEventBundles([
      entry(title, old), entry(title, old - 1),
      entry("Zed v1.16.2", 3, { sourceType: "changelog" }), entry("Zed v1.16.2", 2, { sourceType: "changelog" }),
    ], NOW);
    // Only the one article inside the window that is not a release is compared.
    expect(report).toMatchObject({ compared: 1, bundles: 0 });
  });

  it("does not bundle a group larger than five articles and counts it", () => {
    const title = "同じタイトルの記事が六つの場所に同時に投稿された場合の扱い";
    const six = Array.from({ length: EVENT_BUNDLE_RULES.maxBundleSize + 1 }, (_, i) => entry(title, 10 - i));
    expect(detectEventBundles(six, NOW)).toMatchObject({ bundles: 0, bundledEntries: 0, oversizeGroups: 1, listed: [] });
    expect(detectEventBundles(six.slice(1), NOW)).toMatchObject({ bundles: 1, bundledEntries: 5, surplusEntries: 4, oversizeGroups: 0 });
  });

  it("lists at most twenty bundles, newest first, while the counts cover all", () => {
    const entries = Array.from({ length: EVENT_BUNDLE_RULES.maxListed + 3 }, (_, i) => {
      // Twenty characters no other group uses, so groups never pair up.
      const title = Array.from({ length: 20 }, (_, k) => String.fromCharCode(0x4e00 + i * 40 + k)).join("");
      return [entry(title, 100 - i), entry(title, 100 - i - 0.5)];
    }).flat();
    const report = detectEventBundles(entries, NOW);
    expect(report.bundles).toBe(EVENT_BUNDLE_RULES.maxListed + 3);
    expect(report.listed).toHaveLength(EVENT_BUNDLE_RULES.maxListed);
    const newest = report.listed.map((bundle) => bundle.entries[1].publishedAt);
    expect(newest).toEqual([...newest].sort().reverse());
  });

  it("is a shadow: the input entries are not changed", () => {
    const title = "Bringing real-time security oversight to AI agents";
    const entries = [entry(title, 3), entry(title, 2)];
    const before = JSON.stringify(entries);
    detectEventBundles(entries, NOW);
    expect(JSON.stringify(entries)).toBe(before);
  });
});
