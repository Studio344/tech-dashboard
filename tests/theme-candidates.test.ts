import { describe, expect, it } from "vitest";
import {
  THEME_CANDIDATE_RULES,
  findThemeCandidates,
  independentVoicesOf,
  isThemeEligibleEntry,
  materialForTopic,
  publisherOf,
  titleTerms,
  type ThemeSourceEntry,
} from "../scripts/lib/theme-candidates.ts";

const NOW = Date.parse("2026-12-25T00:00:00Z");
let nextId = 0;

function entry(
  source: string,
  title: string,
  publishedAt: string,
  overrides: Partial<ThemeSourceEntry> = {},
): ThemeSourceEntry {
  nextId += 1;
  return {
    id: nextId.toString(16).padStart(16, "0"),
    source,
    sourceType: "blog",
    url: `https://example.com/${nextId}`,
    title,
    titleEn: title,
    summaryEn: "A summary.",
    publishedAt,
    importance: 2,
    ...overrides,
  };
}

/** One event: the vendor, an unaffiliated vendor and the press within two days. */
function launch(): ThemeSourceEntry[] {
  return [
    entry("openai-news", "Introducing Zephyrine for long-running research", "2026-12-21T10:00:00Z", { importance: 3 }),
    entry("aws-news", "Zephyrine is available on Bedrock", "2026-12-21T18:00:00Z"),
    entry("techcrunch", "OpenAI wants partners for Zephyrine, an unreleased model", "2026-12-22T09:00:00Z"),
  ];
}

describe("theme candidates", () => {
  it("counts independence per organisation, not per feed", () => {
    expect(publisherOf("openai-news")).toBe("openai");
    expect(publisherOf("openai-blog")).toBe("openai");
    expect(publisherOf("github-blog-ai")).toBe("microsoft");
    expect(publisherOf("microsoft-foundry")).toBe("microsoft");
    expect(publisherOf("zenn-claude")).toBe("zenn");
    expect(publisherOf("qiita-llm")).toBe("qiita");
    expect(publisherOf("techcrunch")).toBe("techcrunch");
  });

  it("takes names from a title and drops sentence-case filler", () => {
    expect(titleTerms("OpenAI wants partners for GPT-Ada, a powerful unreleased AI model")).toEqual([
      "openai",
      "gpt-ada",
    ]);
    // A capitalised first word is kept: whether a term can define an event is
    // decided by how many titles carry it and by who published them.
    expect(titleTerms("Popular to-do app Things now works with ChatGPT and Claude")).toEqual([
      "popular",
      "things",
      "chatgpt",
      "claude",
    ]);
    expect(titleTerms("Introducing the 2026 update")).toEqual([]);
    expect(titleTerms("")).toEqual([]);
  });

  it("finds an event reported by three publishers including the press", () => {
    const candidates = findThemeCandidates(launch(), { now: NOW, windowDays: 14 });
    expect(candidates).toHaveLength(1);
    expect(candidates[0]!.terms).toContain("zephyrine");
    expect(candidates[0]!.publishers).toEqual(["amazon", "openai", "techcrunch"]);
    expect(candidates[0]!.thirdPartyPublishers).toEqual(["techcrunch"]);
    expect(candidates[0]!.maxImportance).toBe(3);
    expect(candidates[0]!.entries.map((e) => e.source)).toEqual(["openai-news", "aws-news", "techcrunch"]);
    expect(candidates[0]!.independentVoices).toEqual(["amazon", "openai", "techcrunch"]);
  });

  it("rejects an event without a third-party report", () => {
    const vendorsOnly = [
      entry("openai-news", "Introducing Zephyrine", "2026-12-21T10:00:00Z"),
      entry("microsoft-source", "Zephyrine joins Microsoft Foundry", "2026-12-21T18:00:00Z"),
      entry("aws-news", "Zephyrine is available on Bedrock", "2026-12-22T09:00:00Z"),
    ];
    expect(findThemeCandidates(vendorsOnly, { now: NOW, windowDays: 14 })).toEqual([]);
  });

  it("rejects two feeds of one organisation plus the press (two publishers)", () => {
    const twoVoices = [
      entry("openai-news", "Introducing Zephyrine", "2026-12-21T10:00:00Z"),
      entry("openai-blog", "How we built Zephyrine", "2026-12-21T18:00:00Z"),
      entry("techcrunch", "OpenAI ships Zephyrine", "2026-12-22T09:00:00Z"),
    ];
    expect(findThemeCandidates(twoVoices, { now: NOW, windowDays: 14 })).toEqual([]);
  });

  it("counts Microsoft and OpenAI as one voice when both report an event", () => {
    expect(independentVoicesOf(["microsoft", "openai", "techcrunch"])).toEqual(["microsoft+openai", "techcrunch"]);
    // Each still counts on its own when the other is absent.
    expect(independentVoicesOf(["amazon", "microsoft", "techcrunch"])).toEqual(["amazon", "microsoft", "techcrunch"]);
    expect(independentVoicesOf(["amazon", "openai", "techcrunch"])).toEqual(["amazon", "openai", "techcrunch"]);
    expect(independentVoicesOf([])).toEqual([]);

    // The GPT-Ada shape on real data: the vendor, its partner's availability
    // announcement and one press report are two voices, not three.
    const partnerEcho = [
      entry("openai-news", "Introducing Zephyrine for long-running research", "2026-12-21T10:00:00Z"),
      entry("microsoft-foundry", "Zephyrine joins Microsoft Foundry", "2026-12-21T18:00:00Z"),
      entry("techcrunch", "OpenAI wants partners for Zephyrine, an unreleased model", "2026-12-22T09:00:00Z"),
    ];
    expect(findThemeCandidates(partnerEcho, { now: NOW, windowDays: 14 })).toEqual([]);
    const material = materialForTopic(partnerEcho, "zephyrine");
    expect(material.publishers).toEqual(["microsoft", "openai", "techcrunch"]);
    expect(material.independentVoices).toEqual(["microsoft+openai", "techcrunch"]);
    expect(material.meetsEntryConditions).toBe(false);
    expect(material.unmet).toEqual(["2 independent publishers, needs 3"]);

    // GitHub is Microsoft, so it is not independent of OpenAI either.
    const viaGithub = [
      partnerEcho[0]!,
      entry("github-blog-ai", "Zephyrine in GitHub Copilot", "2026-12-21T12:00:00Z"),
      partnerEcho[2]!,
    ];
    expect(findThemeCandidates(viaGithub, { now: NOW, windowDays: 14 })).toEqual([]);

    // Every Microsoft-owned feed is the same voice, with or without OpenAI.
    const microsoftFeeds = [
      entry("microsoft-source", "Zephyrine joins Microsoft Foundry", "2026-12-21T10:00:00Z"),
      entry("github-blog-ai", "Zephyrine in GitHub Copilot", "2026-12-21T12:00:00Z"),
      entry("vscode-blog", "Zephyrine in VS Code", "2026-12-21T14:00:00Z"),
      entry("techcrunch", "Microsoft ships Zephyrine everywhere", "2026-12-22T09:00:00Z"),
    ];
    expect(findThemeCandidates(microsoftFeeds, { now: NOW, windowDays: 14 })).toEqual([]);
    expect(materialForTopic(microsoftFeeds, "zephyrine").independentVoices).toEqual(["microsoft", "techcrunch"]);

    // A third voice that is neither of them completes the count.
    const withThird = [...partnerEcho, entry("the-verge", "Zephyrine runs for hours", "2026-12-22T12:00:00Z")];
    const candidates = findThemeCandidates(withThird, { now: NOW, windowDays: 14 });
    expect(candidates).toHaveLength(1);
    expect(candidates[0]!.independentVoices).toEqual(["microsoft+openai", "techcrunch", "the-verge"]);
  });

  it("lists community posts as material without counting them as publishers", () => {
    // The false positives of the first run on real data: one author's post on
    // Zenn and Qiita plus an unrelated press headline sharing a word, and five
    // how-tos naming one product next to a single press article.
    const howTos = [
      entry("zenn-claude", "Testing Zephyrine prompts that stop hallucination", "2026-12-24T01:00:00Z"),
      entry("qiita-claude", "Testing Zephyrine prompts that stop hallucination", "2026-12-24T01:30:00Z"),
      entry("zenn-llm", "Running Zephyrine on a Mac", "2026-12-24T01:40:00Z"),
      entry("techcrunch", "A to-do app adds Zephyrine support", "2026-12-24T02:00:00Z"),
    ];
    expect(findThemeCandidates(howTos, { now: NOW, windowDays: 14 })).toEqual([]);

    const withCommunity = [
      ...launch(),
      entry("qiita-llm", "What changes when Zephyrine runs for hours", "2026-12-23T09:00:00Z"),
    ];
    const candidates = findThemeCandidates(withCommunity, { now: NOW, windowDays: 14 });
    expect(candidates).toHaveLength(1);
    expect(candidates[0]!.entries).toHaveLength(4);
    expect(candidates[0]!.publishers).toEqual(["amazon", "openai", "techcrunch"]);
  });

  it("counts a cross-posted article once", () => {
    const crossPost = [
      entry("openai-news", "Introducing Zephyrine", "2026-12-21T10:00:00Z"),
      entry("aws-news", "Introducing Zephyrine", "2026-12-21T11:00:00Z"),
      entry("techcrunch", "OpenAI ships Zephyrine", "2026-12-22T09:00:00Z"),
    ];
    expect(findThemeCandidates(crossPost, { now: NOW, windowDays: 14 })).toEqual([]);
  });

  it("does not let a release, a paper or an aggregator stand in for a report", () => {
    expect(isThemeEligibleEntry(entry("ollama-releases", "Zephyrine v1", "2026-12-21T10:00:00Z", { sourceType: "release" }))).toBe(false);
    expect(isThemeEligibleEntry(entry("arxiv-cs-cl", "Zephyrine", "2026-12-21T10:00:00Z", { sourceType: "paper" }))).toBe(false);
    expect(isThemeEligibleEntry(entry("hn-ai", "Zephyrine", "2026-12-21T10:00:00Z", { sourceType: "community" }))).toBe(false);
    expect(isThemeEligibleEntry(entry("techcrunch", "Zephyrine", null as unknown as string))).toBe(false);

    const padded = [
      ...launch().slice(0, 2),
      entry("ollama-releases", "Zephyrine v1.0.0", "2026-12-22T09:00:00Z", { sourceType: "release" }),
      entry("hn-ai", "Zephyrine discussion", "2026-12-22T10:00:00Z", { sourceType: "community" }),
    ];
    expect(findThemeCandidates(padded, { now: NOW, windowDays: 14 })).toEqual([]);
  });

  it("splits reports further apart than one event allows", () => {
    const spread = [
      entry("openai-news", "Introducing Zephyrine", "2026-12-10T10:00:00Z"),
      entry("aws-news", "Zephyrine is available on Bedrock", "2026-12-16T10:00:00Z"),
      entry("techcrunch", "OpenAI ships Zephyrine", "2026-12-22T09:00:00Z"),
    ];
    expect(findThemeCandidates(spread, { now: NOW, windowDays: 30 })).toEqual([]);
  });

  it("ignores a term too common to define an event, and an event outside the window", () => {
    const common = Array.from({ length: THEME_CANDIDATE_RULES.maxTermTitles + 1 }, (_, i) =>
      entry(
        ["openai-news", "microsoft-source", "techcrunch", "the-verge"][i % 4]!,
        `Report ${i} about Zephyrine`,
        `2026-12-2${i % 4}T0${i % 9}:00:00Z`,
      ));
    expect(findThemeCandidates(common, { now: NOW, windowDays: 14 })).toEqual([]);

    expect(findThemeCandidates(launch(), { now: NOW, windowDays: 2 })).toEqual([]);
    expect(findThemeCandidates([], { now: NOW, windowDays: 14 })).toEqual([]);
  });

  it("folds one event found under two terms into one candidate", () => {
    const twoNames = [
      entry("openai-news", "Introducing Zephyrine Quartzline", "2026-12-21T10:00:00Z"),
      entry("aws-news", "Zephyrine Quartzline is available on Bedrock", "2026-12-21T18:00:00Z"),
      entry("techcrunch", "OpenAI ships Zephyrine Quartzline", "2026-12-22T09:00:00Z"),
    ];
    const candidates = findThemeCandidates(twoNames, { now: NOW, windowDays: 14 });
    expect(candidates).toHaveLength(1);
    expect(candidates[0]!.terms).toEqual(["quartzline", "zephyrine"]);
    expect(candidates[0]!.entries).toHaveLength(3);
  });

  it("lists the material for a named topic and says which condition is unmet", () => {
    const corpus = [
      entry("openai-news", "Introducing Borealis", "2026-12-21T10:00:00Z"),
      entry("techcrunch", "OpenAI ships a world model", "2026-12-21T12:00:00Z", { summaryEn: "Borealis generates worlds." }),
      ...launch(),
    ];
    const borealis = materialForTopic(corpus, "borealis");
    expect(borealis.entries.map((e) => e.source)).toEqual(["openai-news", "techcrunch"]);
    expect(borealis.meetsEntryConditions).toBe(false);
    expect(borealis.unmet).toEqual(["2 independent publishers, needs 3"]);

    expect(materialForTopic(corpus, "Zephyrine").meetsEntryConditions).toBe(true);
    expect(materialForTopic(corpus, "nonexistent").unmet).toEqual(["no article names this topic"]);
    expect(() => materialForTopic(corpus, "  ")).toThrow(/THEME_TOPIC_EMPTY/);
  });
});
