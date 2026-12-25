import { describe, expect, it } from "vitest";
import { mergeEntryEnrichment, withEstablishedIdentity } from "../harness/pipeline/entry-merge.ts";
import { needsSummaryGeneration } from "../harness/pipeline/summary-quality.ts";
import type { NormalizedEntry } from "../harness/types.ts";
import { applyDeterministicContentFallback } from "../worker/src/content-fallback.ts";

function entry(overrides: Partial<NormalizedEntry>): NormalizedEntry {
  return {
    id: "id-1",
    source: "anthropic-news",
    sourceType: "blog",
    url: "https://example.com/article",
    title: "Fresh title",
    titleJa: "",
    titleEn: "Fresh title",
    summaryJa: "",
    summaryEn: "",
    lang: "en",
    publishedAt: "2026-05-01T00:00:00.000Z",
    collectedAt: "2026-05-12T00:00:00.000Z",
    tags: ["claude"],
    category: "claude",
    importance: 2,
    ...overrides,
  };
}

describe("mergeEntryEnrichment", () => {
  it("記事抜粋と一緒に feedSnippet(収集時のフィード文)を引き継ぐ", () => {
    const fresh = entry({
      id: "fresh",
      contentSnippet: "Feed description re-collected this run.",
    });
    const previous = entry({
      id: "previous",
      contentSnippet: "Article prose fetched by the excerpt lane.",
      excerptOrigin: "article",
      feedSnippet: "Feed description seen at collection time.",
    });
    const merged = mergeEntryEnrichment(fresh, previous);
    expect(merged.contentSnippet).toBe("Article prose fetched by the excerpt lane.");
    expect(merged.excerptOrigin).toBe("article");
    expect(merged.feedSnippet).toBe("Feed description seen at collection time.");

    const primaryEnriched = mergeEntryEnrichment(previous, fresh);
    expect(primaryEnriched.feedSnippet).toBe("Feed description seen at collection time.");

    // Enriched before feedSnippet existed: the re-collected feed text heals it.
    const legacy = entry({
      id: "legacy",
      contentSnippet: "Article prose fetched before feedSnippet existed.",
      excerptOrigin: "article",
    });
    const healed = mergeEntryEnrichment(fresh, legacy);
    expect(healed.contentSnippet).toBe("Article prose fetched before feedSnippet existed.");
    expect(healed.feedSnippet).toBe("Feed description re-collected this run.");
    const healedPrimary = mergeEntryEnrichment(legacy, fresh);
    expect(healedPrimary.feedSnippet).toBe("Feed description re-collected this run.");
    // No feed-origin side available: stays unverifiable rather than inventing text.
    const stillLegacy = mergeEntryEnrichment(legacy, entry({ id: "also-article", contentSnippet: "prose", excerptOrigin: "article-unavailable" }));
    expect(stillLegacy.feedSnippet).toBeUndefined();

    const untouched = mergeEntryEnrichment(fresh, entry({ id: "plain", contentSnippet: "Older feed text." }));
    expect(untouched.contentSnippet).toBe("Feed description re-collected this run.");
    expect(untouched.feedSnippet).toBeUndefined();
  });

  it("fresh entry が選ばれても既存の本文・要約を保持する", () => {
    const fresh = entry({
      id: "fresh",
      collectedAt: "2026-05-12T01:00:00.000Z",
      summaryJa: "",
      summaryEn: "",
      bodyJa: "",
      bodyEn: "",
      tags: ["claude"],
      importance: 1,
    });
    const previous = entry({
      id: "previous",
      collectedAt: "2026-05-11T01:00:00.000Z",
      titleJa: "既存タイトル",
      summaryJa: "既存の日本語要約",
      summaryEn: "Existing English summary",
      bodyJa: "既存の長文本文",
      bodyEn: "Existing long body",
      tags: ["claude", "research"],
      importance: 3,
      image: { url: "https://example.com/og.png", source: "og" },
    });

    const merged = mergeEntryEnrichment(fresh, previous);

    expect(merged.id).toBe("fresh");
    expect(merged.summaryJa).toBe("既存の日本語要約");
    expect(merged.summaryEn).toBe("Existing English summary");
    expect(merged.bodyJa).toBe("既存の長文本文");
    expect(merged.bodyEn).toBe("Existing long body");
    expect(merged.titleJa).toBe("既存タイトル");
    expect(merged.tags).toEqual(["claude", "research"]);
    expect(merged.importance).toBe(3);
    expect(merged.image?.url).toBe("https://example.com/og.png");
  });

  it("fresh entry の値がある場合は上書きしない", () => {
    const fresh = entry({
      summaryJa: "新しい要約",
      summaryEn: "New summary",
      bodyJa: "新しい本文",
      bodyEn: "New body",
      importance: 2,
    });
    const previous = entry({
      summaryJa: "古い要約",
      summaryEn: "Old summary",
      bodyJa: "古い本文",
      bodyEn: "Old body",
      importance: 1,
    });

    const merged = mergeEntryEnrichment(fresh, previous);

    expect(merged.summaryJa).toBe("新しい要約");
    expect(merged.summaryEn).toBe("New summary");
    expect(merged.bodyJa).toBe("新しい本文");
    expect(merged.bodyEn).toBe("New body");
    expect(merged.importance).toBe(2);
  });

  it("normalizes aliases while merging fresh and cached tags", () => {
    const fresh = entry({
      tags: ["ai-agent", "prerelease", "benchmarks"],
    });
    const previous = entry({
      tags: ["ai-agents", "pre-release", "benchmark", "patch", "zed-editor"],
    });

    const merged = mergeEntryEnrichment(fresh, previous);

    expect(merged.tags).toEqual([
      "ai-agents",
      "benchmark",
      "patch-release",
      "pre-release",
      "zed",
    ]);
  });
});

describe("mergeEntryEnrichment — article excerpt", () => {
  it("keeps the fetched article excerpt when the feed re-collects the item", () => {
    const prior = entry({
      id: "prior",
      collectedAt: "2026-09-01T00:00:00.000Z",
      contentSnippet: "記事本文から抽出した長い抜粋".repeat(20),
      excerptOrigin: "article",
    });
    const fresh = entry({
      id: "fresh",
      collectedAt: "2026-09-01T01:00:00.000Z",
      contentSnippet: "短いフィード説明",
    });
    const merged = mergeEntryEnrichment(fresh, prior);
    expect(merged.id).toBe("fresh");
    expect(merged.contentSnippet).toBe(prior.contentSnippet);
    expect(merged.excerptOrigin).toBe("article");
  });

  it("keeps the one-shot unavailable marker so the lane does not retry hourly", () => {
    const prior = entry({ contentSnippet: "feed", excerptOrigin: "article-unavailable" });
    const fresh = entry({ collectedAt: "2026-09-01T01:00:00.000Z", contentSnippet: "feed again" });
    const merged = mergeEntryEnrichment(fresh, prior);
    expect(merged.excerptOrigin).toBe("article-unavailable");
    expect(merged.contentSnippet).toBe("feed");
  });

  it("prefers the primary's own article excerpt over a stale fallback marker", () => {
    const prior = entry({ contentSnippet: "feed", excerptOrigin: "article-unavailable" });
    const fresh = entry({ contentSnippet: "本文".repeat(300), excerptOrigin: "article" });
    const merged = mergeEntryEnrichment(fresh, prior);
    expect(merged.excerptOrigin).toBe("article");
    expect(merged.contentSnippet).toBe(fresh.contentSnippet);
  });
});

describe("mergeEntryEnrichment — stand-in text and stored summaries", () => {
  const TITLE = "Cursor Automations";
  const EXCERPT =
    "Cursor now supports automations for building always-on agents that run based on triggers and instructions you define.";
  const STORED_PAIR = {
    summaryJa: "トリガーに応じて動くエージェントを常駐させ、定型作業を人手なしで回せるようになった。",
    summaryEn: "Teams can leave routine work to agents that wake up on an event and finish the job unattended.",
  };
  const NEW_PAIR = {
    summaryJa: "起動条件の設定と実行履歴の確認が一つの画面にまとまった。",
    summaryEn: "Trigger settings and run history now share one screen.",
  };
  const PLAN = {
    title: "Cursor Start",
    titleEn: "Cursor Start",
    contentSnippet:
      "Cursor Start is a new ₹649 monthly plan for developers in India with local pricing and UPI.",
  };
  const SETUP_PAIR = {
    summaryJa: "Cursor Startはプロジェクト初期化を支援する新機能だ。",
    summaryEn: "Cursor Start is a project initialization and onboarding feature.",
  };

  function row(overrides: Partial<NormalizedEntry>): NormalizedEntry {
    return entry({
      source: "cursor-changelog",
      sourceType: "changelog",
      category: "cursor",
      title: TITLE,
      titleEn: TITLE,
      contentSnippet: EXCERPT,
      ...overrides,
    });
  }

  function stored(overrides: Partial<NormalizedEntry> = {}): NormalizedEntry {
    return row({ id: "stored", ...STORED_PAIR, ...overrides });
  }

  /** The live row as the publisher hands it over: blanks filled by the real template. */
  function live(overrides: Partial<NormalizedEntry> = {}): NormalizedEntry {
    return applyDeterministicContentFallback(
      row({ id: "live", collectedAt: "2026-12-25T00:00:00.000Z", ...overrides }),
    ).entry;
  }

  function summaries({ summaryJa, summaryEn }: NormalizedEntry) {
    return { summaryJa, summaryEn };
  }

  it("keeps a stored real pair when the returning row only has stand-in text", () => {
    const returning = live();
    expect(needsSummaryGeneration(returning)).toBe(true);

    const merged = mergeEntryEnrichment(returning, stored());

    expect(merged).toMatchObject({ ...returning, ...STORED_PAIR });
  });

  it("lets a new real pair replace the stored one", () => {
    expect(summaries(mergeEntryEnrichment(live(NEW_PAIR), stored()))).toEqual(NEW_PAIR);
  });

  it("fills blank summaries from the stored pair", () => {
    const blank = row({ id: "live", summaryJa: "", summaryEn: "" });
    expect(summaries(mergeEntryEnrichment(blank, stored()))).toEqual(STORED_PAIR);
  });

  it("takes a real pair from the live row when the archived stand-in row is preferred", () => {
    // pickArchiveContent prefers the archived row when only it has a real publication date.
    const archived = live({ id: "stored" });
    expect(summaries(mergeEntryEnrichment(archived, live(NEW_PAIR)))).toEqual(NEW_PAIR);
  });

  it.each([
    [
      "is contaminated",
      stored({
        summaryJa: `${STORED_PAIR.summaryJa} 희귀`,
        summaryEn: `What's changed: ${STORED_PAIR.summaryEn}`,
      }),
      live(),
    ],
    ["conflicts with the source", stored({ ...PLAN, ...SETUP_PAIR }), live(PLAN)],
  ])("does not bring back a stored pair that %s", (_reason, rejected, returning) => {
    expect(summaries(mergeEntryEnrichment(returning, rejected))).toEqual(summaries(returning));
  });

  it("judges the stored pair by the excerpt of the merged row, not by its old one", () => {
    const oldExcerpt = "Cursor Start walks a team through creating a project and its first settings.";
    const old = stored({ ...PLAN, contentSnippet: oldExcerpt, ...SETUP_PAIR });
    expect(needsSummaryGeneration(old)).toBe(false);

    const sameExcerpt = live({ ...PLAN, contentSnippet: oldExcerpt });
    expect(summaries(mergeEntryEnrichment(sameExcerpt, old))).toEqual(SETUP_PAIR);

    const newExcerpt = live(PLAN);
    expect(summaries(mergeEntryEnrichment(newExcerpt, old))).toEqual(summaries(newExcerpt));
  });

  it.each([
    ["copied from the source", EXCERPT],
    ["equal to the title", TITLE],
    ["contaminated", `What's changed: ${STORED_PAIR.summaryEn}`],
  ])("keeps the stored Japanese when its English is %s", (_reason, summaryEn) => {
    const returning = live();
    expect(summaries(mergeEntryEnrichment(returning, stored({ summaryEn })))).toEqual({
      summaryJa: STORED_PAIR.summaryJa,
      summaryEn: returning.summaryEn,
    });
  });

  it("does not hold a title-only English against the real Japanese next to it", () => {
    // "Cursor Start" alone names neither the plan nor India, which the source gate asks for.
    const summaryJa = "インドの開発者向けに月額₹649のプランが加わり、UPIでも支払える。";
    const returning = live(PLAN);
    const merged = mergeEntryEnrichment(returning, stored({ ...PLAN, summaryJa, summaryEn: PLAN.title }));
    expect(summaries(merged)).toEqual({ summaryJa, summaryEn: returning.summaryEn });
  });

  it("keeps a complete stored pair over new Japanese with a title-only English", () => {
    const returning = live({ summaryJa: NEW_PAIR.summaryJa });
    expect(returning.summaryEn).toBe(TITLE);
    expect(summaries(mergeEntryEnrichment(returning, stored()))).toEqual(STORED_PAIR);
  });

  it("lets a new one-language row replace a stored row in the same language", () => {
    const returning = live({ summaryJa: NEW_PAIR.summaryJa });
    const merged = mergeEntryEnrichment(returning, stored({ summaryEn: TITLE }));
    expect(summaries(merged)).toEqual({ summaryJa: NEW_PAIR.summaryJa, summaryEn: TITLE });
  });

  it("keeps both real texts when each row has a different language", () => {
    const returning = live({ summaryEn: NEW_PAIR.summaryEn });
    const merged = mergeEntryEnrichment(returning, stored({ summaryEn: TITLE }));
    expect(summaries(merged)).toEqual({
      summaryJa: STORED_PAIR.summaryJa,
      summaryEn: NEW_PAIR.summaryEn,
    });
  });

  it("keeps the current stand-in when the stored text is a stand-in too", () => {
    const returning = live();
    const sameTitle = live({ id: "stored" });
    expect(summaries(mergeEntryEnrichment(returning, sameTitle))).toEqual(summaries(returning));
  });

  it("does not mistake the echo of a former title for a summary", () => {
    const formerTitle = { title: "Automations in Cursor", titleEn: "Automations in Cursor" };
    const returning = live();

    const standIn = live({ id: "stored", ...formerTitle });
    expect(standIn.summaryEn).toBe(formerTitle.title);
    expect(summaries(mergeEntryEnrichment(returning, standIn))).toEqual(summaries(returning));

    const japaneseOnly = stored({ ...formerTitle, summaryEn: formerTitle.title });
    expect(summaries(mergeEntryEnrichment(returning, japaneseOnly))).toEqual({
      summaryJa: STORED_PAIR.summaryJa,
      summaryEn: returning.summaryEn,
    });
  });

  it.each([
    ["short", "新しいエージェント基盤の紹介"],
    ["longer than 140 characters", "長い題名の記事".repeat(25)],
  ])("keeps the stored pair of a row with a %s Japanese title", (_length, title) => {
    const japanese = { title, titleJa: title, titleEn: "", lang: "ja" as const };
    const returning = live(japanese);
    expect(returning.summaryJa.length).toBeLessThanOrEqual(140);
    expect(summaries(mergeEntryEnrichment(returning, stored(japanese)))).toEqual(STORED_PAIR);
  });

  it("keeps the stored pair when neither row has an excerpt", () => {
    const noExcerpt = { contentSnippet: undefined };
    expect(summaries(mergeEntryEnrichment(live(noExcerpt), stored(noExcerpt)))).toEqual(STORED_PAIR);
  });

  it.each([
    ["a real pair", stored()],
    ["stand-in text", live({ id: "stored" })],
    ["a contaminated pair", stored({ summaryJa: `${STORED_PAIR.summaryJa} 희귀` })],
    ["a pair that conflicts with the source", stored({ ...PLAN, ...SETUP_PAIR })],
    ["Japanese with a title-only English", stored({ summaryEn: TITLE })],
  ])("leaves %s of the prior row as it is when a freshly collected row is blank", (_kind, prior) => {
    const { title, titleEn, contentSnippet } = prior;
    const fresh = row({ id: "fresh", title, titleEn, contentSnippet });
    expect(summaries(mergeEntryEnrichment(fresh, prior))).toEqual(summaries(prior));
    expect(summaries(mergeEntryEnrichment(prior, fresh))).toEqual(summaries(prior));
  });
});

describe("withEstablishedIdentity", () => {
  it("同一 URL・別 source の勝者でも既存行の id/source/sourceType/category を保ち、内容は勝者を使う", () => {
    const established = entry({ id: "news-id", source: "openai-news", sourceType: "blog", category: "codex" });
    const winner = entry({
      id: "blog-id",
      source: "openai-blog",
      sourceType: "release",
      category: "tech-news",
      title: "Winner title",
      collectedAt: "2026-05-13T00:00:00.000Z",
      archiveTier: "warm",
    });
    expect(withEstablishedIdentity(winner, established)).toEqual({
      ...winner,
      id: "news-id",
      source: "openai-news",
      sourceType: "blog",
      category: "codex",
    });
  });

  it("同じ id ならそのまま返す", () => {
    const row = entry({ id: "same" });
    expect(withEstablishedIdentity(row, entry({ id: "same", category: "copilot" }))).toBe(row);
  });
});
