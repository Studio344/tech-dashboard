import { describe, expect, it } from "vitest";
import { REGISTRY } from "../harness/registry.ts";
import { normalize, restampEntryFromSource } from "../harness/pipeline/normalize.ts";
import type { NormalizedEntry, SourceDefinition } from "../harness/types.ts";
import { knowledgeEligibility } from "../web/src/lib/knowledge-eligibility.ts";
import { applyCurrentSourceRules, mergeFreshAndPriorEntries } from "../worker/src/index.ts";

function baseEntry(overrides: Partial<NormalizedEntry>): NormalizedEntry {
  return {
    id: "entry-1",
    source: "hn-ai",
    sourceType: "community",
    url: "https://example.com/story",
    title: "Show HN: Example",
    titleJa: "",
    titleEn: "Show HN: Example",
    summaryJa: "pending",
    summaryEn: "pending",
    lang: "en",
    publishedAt: "2026-06-29T00:00:00.000Z",
    collectedAt: "2026-06-29T01:00:00.000Z",
    tags: ["community"],
    category: "research",
    importance: 1,
    archiveTier: "hot",
    ...overrides,
  };
}

describe("applyCurrentSourceRules", () => {
  it("restamps stale prior hn-ai entries to the current registry category", () => {
    const stale = baseEntry({
      source: "hn-ai",
      title: "Show HN: InsForge – Open-source Heroku for coding agents",
      titleEn: "Show HN: InsForge – Open-source Heroku for coding agents",
      category: "research",
      summaryEn: "Open-source platform for coding agents",
    });
    const next = applyCurrentSourceRules(stale, REGISTRY["hn-ai"], "2026-06-30T00:00:00.000Z");
    expect(next).not.toBeNull();
    expect(next?.category).toBe("tech-news");
    expect(next?.sourceType).toBe("community");
  });

  it("drops stale prior entries that fail the current shared tech-news filters", () => {
    const stale = baseEntry({
      source: "the-verge",
      sourceType: "blog",
      title: "Sony’s AI Camera Assistant is exactly as bad as it looks",
      titleEn: "Sony’s AI Camera Assistant is exactly as bad as it looks",
      url: "https://www.theverge.com/story",
      category: "tech-news",
      tags: ["verge", "news"],
    });
    const next = applyCurrentSourceRules(stale, REGISTRY["the-verge"], "2026-06-30T00:00:00.000Z");
    expect(next).toBeNull();
  });

  it("drops the actual Logitech G Cloud story from prior entries without trusting generated summaries or tags", () => {
    const stale = baseEntry({
      id: "4c103fe22f21c8e9",
      source: "the-verge",
      sourceType: "blog",
      title: "Logitech’s handheld plans are on ice — don’t expect a G Cloud 2 soon",
      titleEn: "Logitech’s handheld plans are on ice — don’t expect a G Cloud 2 soon",
      url: "https://www.theverge.com/games/971651/logitech-handheld-business-g-cloud-robin-piispanen-interview",
      category: "tech-news",
      summaryJa: "AIクラウドと開発者インフラに関する生成要約。",
      summaryEn: "A generated summary mentioning AI cloud and developer infrastructure.",
      tags: ["ai", "cloud", "developer", "gaming"],
    });

    expect(applyCurrentSourceRules(stale, REGISTRY["the-verge"], "2026-07-29T00:00:00.000Z")).toBeNull();
  });

  it("preserves non-title prior entries on unverified missing-include but still drops title-scope misses and excludes", () => {
    const nonTitleSource: SourceDefinition = {
      ...REGISTRY["google-cloud-blog"],
      includeKeywords: ["developer tool"],
      excludeKeywords: ["weekly roundup"],
      keywordFilterScope: undefined,
    };
    const nonTitlePrior = baseEntry({
      id: "prior-non-title",
      source: "non-title-blog",
      sourceType: "blog",
      title: "Neutral platform recap",
      titleEn: "Neutral platform recap",
      url: "https://cloud.google.com/blog/products/example",
      category: "gemini",
      tags: ["google-cloud"],
      contentSnippet: "",
    });
    const kept = applyCurrentSourceRules(nonTitlePrior, nonTitleSource, "2026-06-30T00:00:00.000Z");
    expect(kept).not.toBeNull();
    expect(kept?.category).toBe("gemini");

    const titleScopePrior = baseEntry({
      id: "prior-title-scope",
      source: "hn-ai",
      title: "Who is hiring this month?",
      titleEn: "Who is hiring this month?",
      url: "https://news.ycombinator.com/item?id=42",
      category: "tech-news",
      summaryEn: "",
      contentSnippet: "",
      tags: ["hackernews"],
    });
    expect(applyCurrentSourceRules(titleScopePrior, REGISTRY["hn-ai"], "2026-06-30T00:00:00.000Z")).toBeNull();

    const excludedPrior = baseEntry({
      id: "prior-exclude",
      source: "non-title-blog",
      sourceType: "blog",
      title: "Weekly roundup for retail teams",
      titleEn: "Weekly roundup for retail teams",
      url: "https://cloud.google.com/blog/products/example-roundup",
      category: "gemini",
      tags: ["google-cloud"],
    });
    expect(applyCurrentSourceRules(excludedPrior, nonTitleSource, "2026-06-30T00:00:00.000Z")).toBeNull();
  });

  it("evaluates populated prior contentSnippet values for include, exclude, and lossy missing-include decisions", () => {
    const source: SourceDefinition = {
      ...REGISTRY["google-cloud-blog"],
      includeKeywords: ["developer tool"],
      excludeKeywords: ["weekly roundup"],
      keywordFilterScope: undefined,
    };
    const included = baseEntry({
      id: "prior-snippet-include",
      source: "google-cloud-blog",
      title: "Neutral platform recap",
      titleEn: "Neutral platform recap",
      category: "gemini",
      contentSnippet: "A developer tool for evaluating agent workflows.",
    });
    const excluded = baseEntry({
      id: "prior-snippet-exclude",
      source: "google-cloud-blog",
      title: "Neutral platform recap",
      titleEn: "Neutral platform recap",
      category: "gemini",
      contentSnippet: "A weekly roundup for retail teams.",
    });
    const unverified = baseEntry({
      id: "prior-snippet-unverified",
      source: "google-cloud-blog",
      title: "Neutral platform recap",
      titleEn: "Neutral platform recap",
      category: "gemini",
      contentSnippet: "A general infrastructure overview without the configured include phrase.",
    });

    expect(applyCurrentSourceRules(included, source, "2026-06-30T00:00:00.000Z")).not.toBeNull();
    expect(applyCurrentSourceRules(excluded, source, "2026-06-30T00:00:00.000Z")).toBeNull();
    expect(applyCurrentSourceRules(unverified, source, "2026-06-30T00:00:00.000Z")).not.toBeNull();
  });

  it("preserves lossy Knowledge exclusions while allowing durable raw evidence to recover", () => {
    const source = REGISTRY["google-cloud-blog"];
    const excluded = baseEntry({
      id: "prior-knowledge-excluded",
      source: "google-cloud-blog",
      sourceType: "blog",
      title: "Future-proofing data integrity: Quantum-safe digital signatures in Cloud KMS",
      titleEn: "Future-proofing data integrity: Quantum-safe digital signatures in Cloud KMS",
      category: "gemini",
      evergreen: true,
      knowledgeEligible: false,
      contentSnippet:
        "The persisted context was compacted before the availability evidence.",
    });
    const durable = baseEntry({
      id: "prior-knowledge-durable",
      source: "google-cloud-blog",
      sourceType: "blog",
      title: "Automate your agent development lifecycle using any coding agent",
      titleEn: "Automate your agent development lifecycle using any coding agent",
      category: "gemini",
      evergreen: true,
      knowledgeEligible: false,
      contentSnippet:
        "A practical walkthrough for building production-ready agents.",
    });

    expect(
      applyCurrentSourceRules(
        excluded,
        source,
        "2026-07-30T00:00:00.000Z",
      )?.knowledgeEligible,
    ).toBe(false);
    expect(
      applyCurrentSourceRules(
        durable,
        source,
        "2026-07-30T00:00:00.000Z",
      )?.knowledgeEligible,
    ).toBeUndefined();
  });

  it("reapplies current filters only to prior merged entries, not already-filtered fresh ones", () => {
    const sourceDefs = new Map(Object.values(REGISTRY).map((source) => [source.id, source]));
    const fresh = baseEntry({
      id: "fresh-1",
      source: "techcrunch",
      sourceType: "blog",
      title: "Fresh entry whose validating keyword lived past the raw-snippet truncation boundary",
      titleEn: "Fresh entry whose validating keyword lived past the raw-snippet truncation boundary",
      url: "https://techcrunch.com/fresh-long-snippet",
      category: "tech-news",
      tags: ["techcrunch", "news"],
      contentSnippet: "x".repeat(280),
    });
    const priorNoise = baseEntry({
      id: "prior-noise",
      source: "the-verge",
      sourceType: "blog",
      title: "Sony’s AI Camera Assistant is exactly as bad as it looks",
      titleEn: "Sony’s AI Camera Assistant is exactly as bad as it looks",
      url: "https://www.theverge.com/story",
      category: "tech-news",
      tags: ["verge", "news"],
    });
    const priorStale = baseEntry({
      id: "prior-stale",
      source: "hn-ai",
      title: "Show HN: InsForge – Open-source Heroku for coding agents",
      titleEn: "Show HN: InsForge – Open-source Heroku for coding agents",
      url: "https://news.ycombinator.com/item?id=1",
      category: "research",
      summaryEn: "Open-source platform for coding agents",
    });

    const merged = mergeFreshAndPriorEntries(
      [fresh],
      [priorNoise, priorStale],
      sourceDefs,
      "2026-06-30T00:00:00.000Z",
    );

    expect(merged.filteredPriorCount).toBe(1);
    expect(merged.entries.map((entry) => entry.id).sort()).toEqual(["fresh-1", "prior-stale"]);
    expect(merged.entries.find((entry) => entry.id === "fresh-1")?.url).toBe(fresh.url);
    expect(merged.entries.find((entry) => entry.id === "prior-stale")?.category).toBe("tech-news");
  });

  it("keeps a fresh broad-evergreen stamp reproducible after canonical merge", () => {
    const source = REGISTRY["google-cloud-blog"];
    const url =
      "https://cloud.google.com/blog/products/data-analytics/conversational-analytics-in-google-data-cloud-in-q326/";
    const fresh = normalize(
      {
        externalId: url,
        url,
        title: "Bringing Conversational Analytics to your entire data ecosystem",
        contentSnippet:
          `${"Enterprise architecture and governance context. ".repeat(8)}The API is now generally available.`,
        publishedAt: "2026-07-28T17:30:00.000Z",
      },
      source,
      "2026-07-30T10:00:00.000Z",
    );
    const prior = baseEntry({
      id: fresh.id,
      source: "google-cloud-blog",
      sourceType: "blog",
      url,
      title: fresh.title,
      titleEn: fresh.title,
      category: "gemini",
      evergreen: true,
      contentSnippet: "Older compact context without the availability phrase.",
      collectedAt: "2026-07-29T10:00:00.000Z",
    });

    const merged = mergeFreshAndPriorEntries(
      [fresh],
      [prior],
      new Map([[source.id, source]]),
      "2026-07-30T10:00:00.000Z",
    ).entries[0]!;

    expect(merged.knowledgeEligible).toBe(false);
    expect(knowledgeEligibility({
      source: merged.source,
      title: merged.title,
      contentSnippet: merged.contentSnippet,
      evergreen: merged.evergreen,
    })).toEqual({ eligible: false, reason: "availability-context" });
  });
});

describe("mergeFreshAndPriorEntries keeps the published id when another source carries the same URL", () => {
  const sourceDefs = new Map(Object.values(REGISTRY).map((source) => [source.id, source]));
  const url = "https://openai.com/index/introducing-example-model/";

  function collected(
    sourceId: string,
    collectedAt: string,
    title: string,
    snippet: string,
    entryUrl = url,
  ): NormalizedEntry {
    return normalize(
      { externalId: entryUrl, url: entryUrl, title, contentSnippet: snippet, publishedAt: "2026-12-20T17:00:00.000Z" },
      REGISTRY[sourceId]!,
      collectedAt,
    );
  }

  it("keeps the prior id/source when a newer collection comes from the other source", () => {
    const prior = {
      ...collected("openai-news", "2026-12-23T10:00:00.000Z", "Introducing Example Model", "Old feed text about Codex."),
      summaryJa: "既存の要約",
      summaryEn: "Existing summary",
    };
    const fresh = collected("openai-blog", "2026-12-24T10:00:00.000Z", "Introducing Example Model (updated)", "New feed text about Codex.");
    expect(fresh.id).not.toBe(prior.id);

    const { entries } = mergeFreshAndPriorEntries([fresh], [prior], sourceDefs, "2026-12-24T10:00:00.000Z");

    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      id: prior.id,
      source: "openai-news",
      title: "Introducing Example Model (updated)",
      collectedAt: "2026-12-24T10:00:00.000Z",
      summaryJa: "既存の要約",
      summaryEn: "Existing summary",
    });
  });

  it("keeps the prior id/source when the other source's copy is older", () => {
    const prior = collected("openai-blog", "2026-12-24T10:00:00.000Z", "Introducing Example Model", "Feed text about Codex.");
    const fresh = collected("openai-news", "2026-12-23T10:00:00.000Z", "Introducing Example Model", "Feed text about Codex.");

    const { entries } = mergeFreshAndPriorEntries([fresh], [prior], sourceDefs, "2026-12-24T10:00:00.000Z");

    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ id: prior.id, source: "openai-blog" });
  });

  it("stays on the first id across alternating runs (no flip-flop)", () => {
    let published = mergeFreshAndPriorEntries(
      [collected("openai-news", "2026-12-24T01:00:00.000Z", "Introducing Example Model", "Feed text about Codex.")],
      [],
      sourceDefs,
      "2026-12-24T01:00:00.000Z",
    ).entries;
    const firstId = published[0]!.id;
    for (const [hour, sourceId] of [[2, "openai-blog"], [3, "openai-news"], [4, "openai-blog"]] as const) {
      const at = `2026-12-24T0${hour}:00:00.000Z`;
      published = mergeFreshAndPriorEntries(
        [collected(sourceId, at, "Introducing Example Model", "Feed text about Codex.")],
        published,
        sourceDefs,
        at,
      ).entries;
      expect(published.map((entry) => entry.id)).toEqual([firstId]);
      expect(published[0]!.source).toBe("openai-news");
      expect(published[0]!.collectedAt).toBe(at);
    }
  });

  it("names a URL once when both feeds bring it in one run, and keeps that id in any later order", () => {
    const at = (hour: number) => `2026-12-24T0${hour}:00:00.000Z`;
    const feed = (sourceId: string, hour: number) =>
      collected(sourceId, at(hour), "Introducing Example Model", "Feed text about Codex.");
    const firstId = feed("openai-news", 1).id;

    let published: NormalizedEntry[] = [];
    for (const [hour, sourceIds] of [
      [1, ["openai-news", "openai-blog"]],
      [2, ["openai-blog"]],
      [3, ["openai-blog", "openai-news"]],
      [4, ["openai-news"]],
    ] as const) {
      published = mergeFreshAndPriorEntries(
        sourceIds.map((sourceId) => feed(sourceId, hour)),
        published,
        sourceDefs,
        at(hour),
      ).entries;
      expect(published.map((entry) => entry.id)).toEqual([firstId]);
    }
  });

  it("keeps the prior id when the same source changes the form of the URL", () => {
    const prior = collected("openai-news", "2026-12-23T10:00:00.000Z", "Introducing Example Model", "Feed text about Codex.");
    const fresh = collected(
      "openai-news",
      "2026-12-24T10:00:00.000Z",
      "Introducing Example Model",
      "Feed text about Codex.",
      `${url}?utm_source=rss`,
    );
    expect(fresh.id).not.toBe(prior.id);

    const { entries } = mergeFreshAndPriorEntries([fresh], [prior], sourceDefs, "2026-12-24T10:00:00.000Z");

    expect(entries.map((entry) => entry.id)).toEqual([prior.id]);
  });

  it("keeps the prior id/source when that source has left the registry", () => {
    const remaining = new Map([...sourceDefs].filter(([id]) => id !== "openai-blog"));
    const prior = collected("openai-blog", "2026-12-23T10:00:00.000Z", "Introducing Example Model", "Feed text about Codex.");
    const fresh = collected("openai-news", "2026-12-24T10:00:00.000Z", "Introducing Example Model", "Feed text about Codex.");

    const { entries } = mergeFreshAndPriorEntries([fresh], [prior], remaining, "2026-12-24T10:00:00.000Z");

    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ id: prior.id, source: "openai-blog" });
  });

  it("changes to the other source's id once the prior row's own source rejects it", () => {
    // The id does move here; `npm run redirects:refresh` finds the old one in the history.
    const qiitaUrl = "https://qiita.com/someone/items/fedcba9876543210fedc";
    const title = "社内勉強会の議事録まとめ";
    const prior = collected("qiita-vscode", "2026-12-23T00:00:00.000Z", title, title, qiitaUrl);
    const fresh = collected("qiita-copilot", "2026-12-24T00:00:00.000Z", title, title, qiitaUrl);

    const { entries, filteredPriorCount } = mergeFreshAndPriorEntries(
      [fresh], [prior], sourceDefs, "2026-12-24T00:00:00.000Z",
    );

    expect(filteredPriorCount).toBe(1);
    expect(entries.map((entry) => entry.id)).toEqual([fresh.id]);
  });

  it("re-derives category from the kept source so the row stays consistent with its source", () => {
    const qiitaUrl = "https://qiita.com/someone/items/0123456789abcdef0123";
    const qiita = (sourceId: string, collectedAt: string, title: string) =>
      normalize(
        { externalId: qiitaUrl, url: qiitaUrl, title, contentSnippet: title, publishedAt: "2026-12-20T00:00:00.000Z" },
        REGISTRY[sourceId]!,
        collectedAt,
      );
    const prior = qiita("qiita-vscode", "2026-12-23T00:00:00.000Z", "VS Code で GitHub Copilot を使う");
    const fresh = qiita("qiita-copilot", "2026-12-24T00:00:00.000Z", "VS Code で GitHub Copilot を使う");
    const referenceAt = "2026-12-24T00:00:00.000Z";

    const { entries } = mergeFreshAndPriorEntries([fresh], [prior], sourceDefs, referenceAt);

    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ id: prior.id, source: "qiita-vscode" });
    // Same invariant tests/data-schema.test.ts enforces on published data.
    expect(entries[0]!.category).toBe(
      restampEntryFromSource(entries[0]!, REGISTRY["qiita-vscode"]!, referenceAt).category,
    );
  });

  it("falls back to the winning source when the kept source's filter rejects the new text", () => {
    const qiitaUrl = "https://qiita.com/someone/items/fedcba9876543210fedc";
    const qiita = (sourceId: string, collectedAt: string, title: string) =>
      normalize(
        { externalId: qiitaUrl, url: qiitaUrl, title, contentSnippet: title, publishedAt: "2026-12-20T00:00:00.000Z" },
        REGISTRY[sourceId]!,
        collectedAt,
      );
    const prior = qiita("qiita-vscode", "2026-12-23T00:00:00.000Z", "VS Code の設定メモ");
    const fresh = qiita("qiita-copilot", "2026-12-24T00:00:00.000Z", "社内勉強会の議事録まとめ");

    const { entries } = mergeFreshAndPriorEntries([fresh], [prior], sourceDefs, "2026-12-24T00:00:00.000Z");

    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ id: fresh.id, source: "qiita-copilot", title: "社内勉強会の議事録まとめ" });
  });

  it("leaves same-source merges untouched", () => {
    const prior = collected("openai-news", "2026-12-23T10:00:00.000Z", "Introducing Example Model", "Feed text about Codex.");
    const fresh = collected("openai-news", "2026-12-24T10:00:00.000Z", "Introducing Example Model v2", "Feed text about Codex.");
    expect(fresh.id).toBe(prior.id);

    const { entries } = mergeFreshAndPriorEntries([fresh], [prior], sourceDefs, "2026-12-24T10:00:00.000Z");

    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ id: prior.id, title: "Introducing Example Model v2" });
  });
});
