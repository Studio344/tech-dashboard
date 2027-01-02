/**
 * tests/worker-editorial-stage2.test.ts
 *
 * The pure parts of editorial stage 2 (worker/src/editorial-stage2.ts), the
 * full-text fetch it reads its material with, the provenance check of its
 * stored fields, and what the article page takes from a stored record.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  ARTICLE_EXCERPT_MAX_CHARS,
  ARTICLE_FULL_TEXT_MAX_CHARS,
  fetchArticleExcerpt,
  fetchArticleFullText,
} from "../worker/src/article-excerpt.ts";
import {
  bodyCacheEditorialForPublisher,
  DEPLOYED_EDITORIAL_REVISION,
  isCurrentEditorialJob,
} from "../worker/src/body-cache.ts";
import { buildBodyPromptJa, type BodyPromptEntry } from "../worker/src/body-generate.ts";
import {
  buildAnalysisPrompt,
  buildStage2BodyPromptEn,
  buildStage2BodyPromptJa,
  buildVerificationPrompt,
  decideStage2,
  EDITORIAL_STAGE2_REVISION,
  editorialStage2Request,
  findUnsupportedTokens,
  fullTextShortDetail,
  isFullTextShort,
  parseAnalysis,
  parseStage2Body,
  parseVerification,
  readStage2Request,
  selectRelatedPastArticles,
  stage2FocusItems,
  stage2LengthPlan,
  stage2Sentences,
  STAGE2_MIN_FULL_TEXT_CHARS,
  validateEditorialFields,
} from "../worker/src/editorial-stage2.ts";
import { featureOutcomeReason } from "../worker/src/feature-outcomes.ts";
import { DEPLOYED_PUBLISHER_FINGERPRINT } from "../worker/src/publisher-contract.ts";
import { analysisForRecord, cardExpandedSummary, expandedSummaryForRecord } from "../web/src/lib/article-analysis.ts";

const entry: BodyPromptEntry = {
  title: "GLM-5.2 on Cloudflare Workers AI",
  titleJa: "Cloudflare Workers AI で GLM-5.2 を試す",
  titleEn: "Trying GLM-5.2 on Cloudflare Workers AI",
  category: "local-llm",
  source: "cloudflare-blog",
  sourceType: "blog",
  url: "https://example.com/glm-5-2",
  summaryJa: "Cloudflare Workers AI で GLM-5.2 を無料で試す手順を解説する。",
  summaryEn: "A walkthrough of running GLM-5.2 for free on Cloudflare Workers AI.",
  contentSnippet: "The source gives a step-by-step walkthrough for running GLM-5.2 on Cloudflare Workers AI.",
  tags: ["llm", "cloudflare", "glm"],
  publishedAt: "2026-06-27T10:00:00.000Z",
};
const FULL_TEXT =
  "Cloudflare announced that GLM-5.2 is available on Workers AI from June 27, 2026. The free tier includes 10,000 neurons per day. The context window is 128000 tokens and the price is $0.35 per million tokens.";

describe("which jobs ask for stage 2", () => {
  const base = {
    id: "new",
    title: "New",
    category: "local-llm",
    source: "cloudflare-blog",
    tags: ["llm", "cloudflare", "glm"],
    importance: 3,
    publishedAt: "2026-06-27T10:00:00.000Z",
  };
  const past = (id: string, over: Record<string, unknown> = {}) => ({
    id,
    title: `Title ${id}`,
    titleJa: `タイトル ${id}`,
    titleEn: `Title ${id}`,
    category: "local-llm",
    source: "other-source",
    tags: ["llm", "cloudflare"],
    importance: 2,
    summaryJa: "Cloudflare が Workers AI の対応モデルを拡充したと発表した。",
    summaryEn: "Cloudflare expanded the models available on Workers AI.",
    publishedAt: "2026-06-01T00:00:00.000Z",
    ...over,
  });

  it.each([1, 2])("is undefined for importance %i", (importance) => {
    expect(editorialStage2Request({ ...base, importance }, [past("a")])).toBeUndefined();
  });

  it("is a stage-2 block for importance 3, also when no past article is related", () => {
    expect(editorialStage2Request(base, [])).toEqual({ stage: 2, related: [] });
    expect(editorialStage2Request(base, [past("a")])?.related.map((item) => item.id)).toEqual(["a"]);
  });

  it("cites only older articles of the same category with a real summary and shared tags, at most three", () => {
    const candidates = [
      past("two-tags"),
      past("three-tags", { tags: ["llm", "cloudflare", "glm"], publishedAt: "2026-05-01T00:00:00.000Z" }),
      past("one-tag-same-source", { tags: ["llm"], source: "cloudflare-blog" }),
      past("newest-two-tags", { publishedAt: "2026-06-20T00:00:00.000Z" }),
      past("one-tag-other-source", { tags: ["llm"] }),
      past("other-category", { category: "tools" }),
      past("newer", { publishedAt: "2026-06-28T00:00:00.000Z" }),
      past("same-time", { publishedAt: base.publishedAt }),
      past("too-old", { publishedAt: "2025-12-01T00:00:00.000Z" }),
      past("no-summary", { summaryJa: "", summaryEn: "" }),
      past("no-date", { publishedAt: undefined }),
      { ...base },
    ];
    expect(selectRelatedPastArticles(base, candidates).map((item) => item.id)).toEqual([
      "three-tags", "newest-two-tags", "two-tags",
    ]);
    expect(selectRelatedPastArticles(base, candidates, 10).map((item) => item.id)).toEqual([
      "three-tags", "newest-two-tags", "two-tags", "one-tag-same-source",
    ]);
    expect(selectRelatedPastArticles({ ...base, publishedAt: undefined }, candidates)).toEqual([]);
  });

  it("reads the block of a Queue message without trusting its shape", () => {
    expect(readStage2Request(undefined)).toBeNull();
    expect(readStage2Request({ stage: 1, related: [] })).toBeNull();
    expect(readStage2Request({ stage: 2 })).toBeNull();
    const item = { id: "a", title: "t", summaryJa: "ja", summaryEn: "en" };
    expect(readStage2Request({ stage: 2, related: [item, { id: 1 }, null, item, item, item] })).toEqual({
      stage: 2,
      related: [item, item, item],
    });
  });

  it("runs only for a job of this build", () => {
    expect(isCurrentEditorialJob({ publisherContractFingerprint: DEPLOYED_PUBLISHER_FINGERPRINT })).toBe(true);
    expect(isCurrentEditorialJob({ publisherContractFingerprint: `sha256:${"e".repeat(64)}` })).toBe(false);
    expect(isCurrentEditorialJob({})).toBe(false);
  });
});

describe("full text too short for stage 2", () => {
  it.each([
    [0, 0, true],
    [STAGE2_MIN_FULL_TEXT_CHARS - 1, 0, true],
    [STAGE2_MIN_FULL_TEXT_CHARS, 0, false],
    // Long enough, and still no more than the excerpt the entry already has.
    [1_500, 1_500, true],
    [1_501, 1_500, false],
  ])("a full text of %i chars beside an excerpt of %i: short = %s", (fullTextChars, snippetChars, short) => {
    expect(isFullTextShort(fullTextChars, snippetChars)).toBe(short);
  });

  it.each([
    [0, "chars-0-299"],
    [299, "chars-0-299"],
    [300, "chars-300-599"],
    [899, "chars-600-899"],
    [900, "chars-900-1199"],
    [STAGE2_MIN_FULL_TEXT_CHARS - 1, "chars-900-1199"],
  ])("reports %i chars as the band %s, with the measured length", (fullTextChars, code) => {
    expect(fullTextShortDetail(fullTextChars, 0)).toEqual({ code, text: String(fullTextChars) });
  });

  it("says so when only the excerpt comparison stopped a long enough text", () => {
    expect(fullTextShortDetail(1_500, 1_500)).toEqual({
      code: "not-longer-than-snippet",
      text: "1500<=1500",
    });
  });

  it("reports codes the feature-outcome record counts as they are", () => {
    for (const chars of [0, 450, 1_199, 1_500]) {
      const { code } = fullTextShortDetail(chars, 1_500);
      expect(featureOutcomeReason(code)).toBe(code);
    }
  });
});

describe("stage-2 length bands", () => {
  it("reaches the plan's 1,200-2,000 JA chars for a long article and never asks for more", () => {
    for (const chars of [4_000, 12_000]) {
      const plan = stage2LengthPlan("a".repeat(chars), "en");
      expect([plan.jaMinChars, plan.jaMaxChars]).toEqual([1200, 2000]);
      expect(plan.enMaxWords).toBeLessThanOrEqual(900);
      expect([plan.minSections, plan.maxSections]).toEqual([7, 9]);
    }
    expect(stage2LengthPlan("あ".repeat(2_500), "ja").jaMaxChars).toBe(2000);
  });

  it("gives a shorter article a shorter body instead of padding (short-material rule)", () => {
    const plan = stage2LengthPlan("a".repeat(1_600), "en");
    expect([plan.jaMinChars, plan.jaMaxChars]).toEqual([480, 800]);
    expect([plan.enMinWords, plan.enMaxWords]).toEqual([150, 250]);
    expect([plan.minSections, plan.maxSections]).toEqual([3, 4]);
    // About 150-250 JA chars under a heading at every band.
    const sections = (chars: number) => {
      const p = stage2LengthPlan("a".repeat(chars), "en");
      return [p.jaMaxChars, p.minSections, p.maxSections];
    };
    expect(sections(2_000)).toEqual([1000, 4, 6]);
    expect(sections(2_800)).toEqual([1400, 6, 8]);
    expect(sections(3_600)).toEqual([1800, 7, 9]);
    expect(stage2LengthPlan("a".repeat(100), "en").jaMaxChars).toBe(600);
  });

  it("keeps the summary at 200-300 JA chars whatever the length", () => {
    for (const chars of [1_200, 12_000]) {
      const plan = stage2LengthPlan("a".repeat(chars), "en");
      expect([plan.summaryJaMinChars, plan.summaryJaMaxChars]).toEqual([200, 300]);
      expect([plan.summaryEnMinWords, plan.summaryEnMaxWords]).toEqual([80, 130]);
    }
  });
});

describe("stage-2 prompts", () => {
  it("the writing prompts carry the full text, the bands and the standard hard rules, and forbid analysis", () => {
    const text = `${FULL_TEXT} `.repeat(20).trim();
    const ja = buildStage2BodyPromptJa(entry, text);
    const en = buildStage2BodyPromptEn(entry, text);
    const plan = stage2LengthPlan(text, entry.lang);
    expect(ja).toContain(`本文 / Article text: ${text}`);
    expect(ja).toContain(`${plan.jaMinChars}〜${plan.jaMaxChars} 文字`);
    expect(ja).toContain("200〜300 文字");
    expect(ja).toContain("考察・評価・見通しを書かない");
    expect(en).toContain(`${plan.enMinWords}-${plan.enMaxWords} words`);
    expect(en).toContain("Write no analysis, evaluation or outlook.");
    for (const prompt of [ja, en]) {
      expect(prompt.indexOf("@@SUMMARY")).toBeLessThan(prompt.indexOf("@@BODY"));
      // The excerpt is not the material here.
      expect(prompt).not.toContain(entry.contentSnippet);
    }
    // Every hard rule of the standard prompt is in the stage-2 prompt too.
    const standard = buildBodyPromptJa(entry).split("\n");
    const rules = standard.slice(standard.findIndex((line) => line.startsWith("絶対条件")) + 1);
    const hardRules = rules.slice(0, rules.findIndex((line) => line === ""));
    expect(hardRules.length).toBeGreaterThan(0);
    for (const rule of hardRules) expect(ja).toContain(rule);
  });

  it("the analysis prompt allows the three things of the plan only and lists the past articles", () => {
    const related = [{
      id: "p1",
      title: "過去記事",
      summaryJa: "過去の要約。",
      summaryEn: "Past summary.",
      publishedAt: "2026-06-01T00:00:00.000Z",
    }];
    const prompt = buildAnalysisPrompt(entry, FULL_TEXT, related);
    expect(prompt).toContain("書いてよいのは次の 3 つだけです");
    expect(prompt).toContain("1. 読者にとって何が変わるか。");
    expect(prompt).toContain("2. これまでの経緯との関係。");
    expect(prompt).toContain("3. まだ分かっていないこと、注意点。");
    expect(prompt).toContain("将来の予測を断定しない");
    expect(prompt).toContain("他社や業界の動向についての一般論を書かない");
    expect(prompt).toContain("300〜500 文字");
    expect(prompt).toContain("[1] (2026-06-01) 過去記事 — 過去の要約。 / Past summary.");
    expect(buildAnalysisPrompt(entry, FULL_TEXT, [])).toMatch(/過去記事 \(このサイトに掲載済み\):\n\(none\)$/);
  });

  it("the verification prompt numbers every sentence and names the focus items", () => {
    const sentences = stage2Sentences({
      summaryJa: "要約です。",
      summaryEn: "A summary.",
      bodyJa: "## 見出し\n\n本文です。二文目です。",
      bodyEn: "## Heading\n\nA body. A second sentence.",
      analysisJa: "考察です。",
      analysisEn: "An analysis.",
    });
    const prompt = buildVerificationPrompt(entry, FULL_TEXT, [], sentences, [{ f: 1, token: "Vertex", n: 5 }]);
    expect(prompt).toContain(`SOURCE:\n`);
    expect(prompt).toContain(FULL_TEXT);
    expect(prompt).toContain("TEXT UNDER REVIEW (8 sentences):");
    expect(prompt).toContain("[1|summary-ja] 要約です。");
    expect(prompt).toContain("[4|body-ja] 二文目です。");
    expect(prompt).toContain("[8|analysis-en] An analysis.");
    expect(prompt).toContain('F1: "Vertex" in sentence 5');
    expect(prompt).toContain('"checked" must equal the number of sentences');
    expect(buildVerificationPrompt(entry, FULL_TEXT, [], sentences, [])).toMatch(/FOCUS ITEMS \(0\):\n\(none\)$/);
  });
});

describe("stage-2 answers", () => {
  it("splits a body answer at its markers", () => {
    expect(parseStage2Body("@@SUMMARY\n要約の一文目。\n要約の二文目。\n@@BODY\n## 見出し\n\n本文。")).toEqual({
      summary: "要約の一文目。 要約の二文目。",
      body: "## 見出し\n\n本文。",
    });
    expect(parseStage2Body("```\n@@SUMMARY\nS.\n@@BODY\nB.\n```")).toEqual({ summary: "S.", body: "B." });
  });

  // Reader request 2026-12-26: the article page lists the summary as three
  // points. The longer summary keeps its 200-300 chars and is asked for as
  // three sentences of prose; the page groups them, the record holds no marker.
  it("asks for the longer summary as three sentences of prose and stores no list marker", () => {
    const entry = {
      title: "Example 2.0 released",
      category: "llm-api",
      source: "example-blog",
      sourceType: "blog",
      url: "https://example.com/2",
      lang: "en",
    } as Parameters<typeof buildStage2BodyPromptJa>[0];
    const ja = buildStage2BodyPromptJa(entry, "a".repeat(2_000));
    const en = buildStage2BodyPromptEn(entry, "a".repeat(2_000));
    expect(ja).toContain("(要約。200〜300 文字、3 文の 1 段落。");
    expect(ja).toContain("見出し、箇条書き記号、改行は使わない。");
    expect(en).toContain("(Summary. 80-130 words, one paragraph of 3 sentences:");
    expect(en).toContain("No headings, no list markers, no line breaks.");

    expect(parseStage2Body("@@SUMMARY\n・要約の一文目。\n・要約の二文目。\n- 要約の三文目。\n@@BODY\n本文。")).toEqual({
      summary: "要約の一文目。 要約の二文目。 要約の三文目。",
      body: "本文。",
    });
    expect(parseStage2Body("@@SUMMARY\n・\n@@BODY\n本文。"), "a marker alone is an empty summary").toBeNull();
  });

  it.each([
    ["no markers", "本文だけ。"],
    ["no body", "@@SUMMARY\n要約。"],
    ["an empty summary", "@@SUMMARY\n\n@@BODY\n本文。"],
    ["a heading in the summary", "@@SUMMARY\n## 見出し\n要約。\n@@BODY\n本文。"],
  ])("rejects a body answer with %s", (_name, raw) => {
    expect(parseStage2Body(raw)).toBeNull();
  });

  it("reads an analysis and the past articles it names", () => {
    const raw = "@@ANALYSIS_JA\n一段落目。\n\n二段落目。\n@@ANALYSIS_EN\nFirst.\n\nSecond.\n@@PAST\n2, 1, 2, 7";
    expect(parseAnalysis(raw, 2)).toEqual({
      analysisJa: "一段落目。\n\n二段落目。",
      analysisEn: "First.\n\nSecond.",
      citedIndexes: [1, 0],
    });
    expect(parseAnalysis(raw.replace("2, 1, 2, 7", "none"), 2)?.citedIndexes).toEqual([]);
  });

  it.each([
    ["one language", "@@ANALYSIS_JA\n考察。\n@@PAST\nnone"],
    ["no past line", "@@ANALYSIS_JA\n考察。\n@@ANALYSIS_EN\nAnalysis."],
    ["a list", "@@ANALYSIS_JA\n- 考察。\n@@ANALYSIS_EN\nAnalysis.\n@@PAST\nnone"],
    ["a heading", "@@ANALYSIS_JA\n考察。\n@@ANALYSIS_EN\n## Analysis\nText.\n@@PAST\nnone"],
  ])("rejects an analysis with %s", (_name, raw) => {
    expect(parseAnalysis(raw, 0)).toBeNull();
  });
});

describe("names and numbers must be in the evidence", () => {
  it("accepts what the full text states, in either language", () => {
    expect(findUnsupportedTokens("Cloudflare は GLM-5.2 を Workers AI で提供する。無料枠は 10,000 ニューロンで、128000 トークンに対応する。", FULL_TEXT, "ja")).toEqual([]);
    expect(findUnsupportedTokens("Cloudflare's GLM-5.2 offers 10000 neurons. The price is $0.35.", FULL_TEXT, "en")).toEqual([]);
    // Full-width digits and letters are the same characters.
    expect(findUnsupportedTokens("ＧＬＭ-5.2 は １２８０００ トークン。", FULL_TEXT, "ja")).toEqual([]);
  });

  it("reports a name the evidence lacks", () => {
    expect(findUnsupportedTokens("Cloudflare と Vertex AI が GPT-5.5 を提供する。", FULL_TEXT, "ja")).toEqual(["Vertex", "GPT-5.5"]);
    expect(findUnsupportedTokens("It also runs on Vertex AI and competes with OpenAI.", FULL_TEXT, "en")).toEqual(["Vertex", "OpenAI"]);
  });

  it("reports a number the evidence lacks, as a number and not as a substring", () => {
    expect(findUnsupportedTokens("無料枠は 20000 ニューロン、価格は 0.5 ドル、2027 年に終了する。", FULL_TEXT, "ja")).toEqual(["20000", "0.5", "2027"]);
    // "28000" is inside "128000" as text, and is still not in the evidence.
    expect(findUnsupportedTokens("The window is 28000 tokens.", FULL_TEXT, "en")).toEqual(["28000"]);
  });

  it("leaves single digits, generic terms and ordinary English words alone", () => {
    expect(findUnsupportedTokens("3 つの点がある。API と SDK と LLM の話だ。", FULL_TEXT, "ja")).toEqual([]);
    expect(findUnsupportedTokens("However, developers may try it. Testing is cheap.", FULL_TEXT, "en")).toEqual([]);
  });

  it("makes focus items of the summary and body only, with the sentence they are in", () => {
    const sentences = stage2Sentences({
      summaryJa: "Cloudflare が発表した。",
      summaryEn: "Cloudflare announced it.",
      bodyJa: "Vertex でも動く。",
      bodyEn: "It costs $0.35. It ships in 2027.",
      analysisJa: "Bedrock との比較は示されていない。",
      analysisEn: "No comparison with Bedrock is given.",
    });
    expect(stage2FocusItems(sentences, FULL_TEXT)).toEqual([
      { f: 1, token: "Vertex", n: 3 },
      { f: 2, token: "2027", n: 5 },
    ]);
  });
});

describe("the verifier's answer", () => {
  const sentences = stage2Sentences({
    summaryJa: "要約。",
    summaryEn: "Summary.",
    bodyJa: "本文一。本文二。",
    bodyEn: "Body one. Body two.",
    analysisJa: "考察。",
    analysisEn: "Analysis.",
  });
  const focus = [{ f: 1, token: "Vertex", n: 3 }, { f: 2, token: "2027", n: 6 }];
  const answer = (over: Record<string, unknown> = {}) =>
    JSON.stringify({ checked: 8, unsupported: [], focus: [{ f: 1, supported: true }, { f: 2, supported: true }], ...over });

  it("has eight sentences in six sections to rule on", () => {
    expect(sentences.map((s) => [s.n, s.section])).toEqual([
      [1, "summary-ja"], [2, "summary-en"], [3, "body-ja"], [4, "body-ja"],
      [5, "body-en"], [6, "body-en"], [7, "analysis-ja"], [8, "analysis-en"],
    ]);
  });

  it("is read when it covers every sentence and every focus item", () => {
    expect(parseVerification(answer(), 8, 2)).toEqual({ unsupported: [], focusUnsupported: [] });
    expect(parseVerification(`Here it is:\n${answer({ unsupported: [{ n: 4, reason: "x" }, { n: 4, reason: "y" }] })}`, 8, 2))
      .toEqual({ unsupported: [4], focusUnsupported: [] });
    expect(parseVerification(answer({ focus: [{ f: 1, supported: false }, { f: 2, supported: true }] }), 8, 2))
      .toEqual({ unsupported: [], focusUnsupported: [1] });
  });

  it.each([
    ["text without JSON", "Everything is supported."],
    ["broken JSON", '{"checked": 8, "unsupported": ['],
    ["fewer sentences examined", answer({ checked: 7 })],
    ["no count", answer({ checked: undefined })],
    ["a sentence number out of range", answer({ unsupported: [{ n: 9 }] })],
    ["a focus item without a ruling", answer({ focus: [{ f: 1, supported: true }] })],
    ["a ruling that is not a boolean", answer({ focus: [{ f: 1, supported: "yes" }, { f: 2, supported: true }] })],
    ["no focus list", answer({ focus: undefined })],
  ])("is not a pass when it is %s", (_name, raw) => {
    expect(parseVerification(raw, 8, 2)).toBeNull();
  });

  it("applies the text when nothing is flagged", () => {
    expect(decideStage2(sentences, focus, { unsupported: [], focusUnsupported: [] })).toEqual({
      verdict: "applied",
      flagged: [],
      divergence: { tokenOnly: 2, verifierOnly: 0 },
    });
  });

  it("drops the analysis only when an analysis sentence is flagged", () => {
    expect(decideStage2(sentences, [], { unsupported: [8], focusUnsupported: [] })).toEqual({
      verdict: "no-analysis",
      flagged: [8],
      divergence: { tokenOnly: 0, verifierOnly: 0 },
    });
  });

  it.each([
    ["a summary sentence", { unsupported: [2], focusUnsupported: [] }, [2], { tokenOnly: 2, verifierOnly: 1 }],
    ["a body sentence along with an analysis sentence", { unsupported: [7, 4], focusUnsupported: [] }, [4, 7], { tokenOnly: 2, verifierOnly: 1 }],
    ["a focus item", { unsupported: [], focusUnsupported: [2] }, [6], { tokenOnly: 1, verifierOnly: 0 }],
  ])("falls back to the standard format when the verifier rejects %s", (_name, verification, flagged, divergence) => {
    expect(decideStage2(sentences, focus, verification)).toEqual({ verdict: "fallback", flagged, divergence });
  });
});

describe("stored stage-2 fields", () => {
  const fields = {
    summaryJa: "Cloudflare は GLM-5.2 を Workers AI で利用できるようにしたと発表した。無料枠の範囲で試せると説明されている。",
    summaryEn: "Cloudflare announced that GLM-5.2 is available on Workers AI. It can be tried within the free tier, the announcement says.",
    analysisJa: "既存の利用者は識別子の変更だけで試せる可能性がある。",
    analysisEn: "Existing users may be able to try it by changing an identifier.",
    analysisRelatedIds: ["a", "b", "c", "d"],
    verifierModel: "claude-opus-5-5",
  };

  it("keeps a complete set and caps the cited ids", () => {
    expect(validateEditorialFields(fields)).toEqual({ ...fields, analysisRelatedIds: ["a", "b", "c"] });
  });

  it("keeps or drops each pair as a pair", () => {
    const { analysisEn: _en, ...oneLanguage } = fields;
    expect(validateEditorialFields(oneLanguage)).toEqual({
      summaryJa: fields.summaryJa,
      summaryEn: fields.summaryEn,
      verifierModel: fields.verifierModel,
    });
    expect(validateEditorialFields({ ...fields, summaryEn: "" })).toBeNull();
    expect(validateEditorialFields({ ...fields, summaryJa: "あ".repeat(601) })).toBeNull();
  });

  it("is nothing without the model that checked it", () => {
    expect(validateEditorialFields({ ...fields, verifierModel: undefined })).toBeNull();
    expect(validateEditorialFields(null)).toBeNull();
  });

  it("reaches the publisher only with the revision of this very build", () => {
    const cached = {
      ...fields,
      editorialRevision: DEPLOYED_EDITORIAL_REVISION,
      publisherContractFingerprint: DEPLOYED_PUBLISHER_FINGERPRINT,
    };
    expect(DEPLOYED_EDITORIAL_REVISION).toBe(`${EDITORIAL_STAGE2_REVISION}@${DEPLOYED_PUBLISHER_FINGERPRINT}`);
    expect(bodyCacheEditorialForPublisher(cached, DEPLOYED_PUBLISHER_FINGERPRINT)?.analysisJa).toBe(fields.analysisJa);
    const other = `sha256:${"e".repeat(64)}`;
    expect(bodyCacheEditorialForPublisher({ ...cached, editorialRevision: undefined }, DEPLOYED_PUBLISHER_FINGERPRINT)).toBeNull();
    expect(bodyCacheEditorialForPublisher({ ...cached, editorialRevision: `${EDITORIAL_STAGE2_REVISION}@${other}` }, DEPLOYED_PUBLISHER_FINGERPRINT)).toBeNull();
    expect(bodyCacheEditorialForPublisher({ ...cached, publisherContractFingerprint: other }, DEPLOYED_PUBLISHER_FINGERPRINT)).toBeNull();
    expect(bodyCacheEditorialForPublisher({ ...cached, publisherContractFingerprint: other }, other)).toBeNull();
    expect(bodyCacheEditorialForPublisher(null, DEPLOYED_PUBLISHER_FINGERPRINT)).toBeNull();
  });
});

describe("full text of an article", () => {
  const paragraph = "This paragraph of the article explains one more detail of the announcement in a full sentence.";
  const page = (count: number) =>
    `<html><body><nav><p>Menu entry that is long enough to look like prose, but is navigation.</p></nav><article>${
      Array.from({ length: count }, (_, i) => `<p>${i + 1}. ${paragraph}</p>`).join("")
    }</article></body></html>`;
  const fetchPage = (html: string, type = "text/html") =>
    (async () => new Response(html, { status: 200, headers: { "content-type": type } })) as typeof fetch;

  it("returns the whole text where the excerpt stops at 900 chars", async () => {
    const fetchImpl = fetchPage(page(30));
    const full = await fetchArticleFullText("https://example.com/a", { fetchImpl });
    const excerpt = await fetchArticleExcerpt("https://example.com/a", { fetchImpl });
    expect(excerpt!.length).toBeLessThanOrEqual(ARTICLE_EXCERPT_MAX_CHARS);
    expect(full!.length).toBeGreaterThan(2_500);
    expect(full).toContain("30. This paragraph");
    expect(full).not.toContain("Menu entry");
    expect(full!.startsWith(excerpt!)).toBe(true);
  });

  it("cuts a very long article at the cap, on a sentence boundary", async () => {
    const full = await fetchArticleFullText("https://example.com/a", { fetchImpl: fetchPage(page(300)) });
    expect(ARTICLE_FULL_TEXT_MAX_CHARS).toBe(12_000);
    expect(full!.length).toBeLessThanOrEqual(12_000);
    expect(full!.length).toBeGreaterThan(11_800);
    expect(full!.endsWith(".")).toBe(true);
    const capped = await fetchArticleFullText("https://example.com/a", { fetchImpl: fetchPage(page(300)), max: 1_500 });
    expect(capped!.length).toBeLessThanOrEqual(1_500);
  });

  it("is null, never an error, when the page gives no text", async () => {
    expect(await fetchArticleFullText("https://example.com/a", { fetchImpl: fetchPage("{}", "application/json") })).toBeNull();
    expect(await fetchArticleFullText("https://example.com/a", { fetchImpl: fetchPage("<html><body></body></html>") })).toBeNull();
    expect(await fetchArticleFullText("https://example.com/a", {
      fetchImpl: (async () => new Response("no", { status: 500 })) as typeof fetch,
    })).toBeNull();
    expect(await fetchArticleFullText("https://example.com/a", {
      fetchImpl: (async () => { throw new Error("offline"); }) as typeof fetch,
    })).toBeNull();
    expect(await fetchArticleFullText("ftp://example.com/a")).toBeNull();
  });
});

describe("what the article page takes from a stored record", () => {
  const record = {
    bodyJa: "本文。",
    bodyEn: "Body.",
    summaryJa: "長い要約です。",
    summaryEn: "A longer summary.",
    analysisJa: "一段落目です。\n続きです。\n\n二段落目です。",
    analysisEn: "First paragraph.\n\nSecond paragraph.",
    analysisRelatedIds: ["a", "a", 3, "", "b"],
  };

  it("reads the analysis as paragraphs with the ids it cites", () => {
    expect(analysisForRecord(record)).toEqual({
      ja: ["一段落目です。 続きです。", "二段落目です。"],
      en: ["First paragraph.", "Second paragraph."],
      relatedIds: ["a", "b"],
    });
  });

  it("shows no analysis for a record without one, with one language of it, or with a cut-off text", () => {
    expect(analysisForRecord({ bodyJa: "本文。", bodyEn: "Body." })).toBeNull();
    expect(analysisForRecord(null)).toBeNull();
    expect(analysisForRecord({ ...record, analysisEn: undefined })).toBeNull();
    expect(analysisForRecord({ ...record, analysisEn: 5 })).toBeNull();
    expect(analysisForRecord({ ...record, analysisEn: "First paragraph that stops in the" })).toBeNull();
  });

  it("reads the longer summary only as a complete pair", () => {
    expect(expandedSummaryForRecord(record)).toEqual({ ja: "長い要約です。", en: "A longer summary." });
    expect(expandedSummaryForRecord({ ...record, summaryJa: "" })).toBeNull();
    expect(expandedSummaryForRecord({ bodyJa: "本文。", bodyEn: "Body." })).toBeNull();
  });

  it("a home card takes the longer summary only at importance 3 and only as a complete pair", () => {
    expect(cardExpandedSummary(3, record)).toEqual({ ja: "長い要約です。", en: "A longer summary." });
    expect(cardExpandedSummary(2, record)).toBeNull();
    expect(cardExpandedSummary(1, record)).toBeNull();
    expect(cardExpandedSummary(3, null)).toBeNull();
    expect(cardExpandedSummary(3, { ...record, summaryEn: "A longer summary that stops in the" })).toBeNull();
  });

  it("the card marks the longer summary and the stylesheet gives it more lines than a regular card", () => {
    const card = readFileSync(new URL("../web/src/components/HybridCard.astro", import.meta.url), "utf8");
    expect(card).toContain("cardExpandedSummary(importance, bodyForEntry(entry))");
    expect(card).toContain('data-summary-length={expandedSummary ? "long" : undefined}');
    const css = readFileSync(new URL("../web/src/styles/hybrid.css", import.meta.url), "utf8");
    const clamp = (pattern: RegExp): number => Number(css.match(pattern)?.[1]);
    const regular = clamp(/\n\.hd-sum \{[^}]*-webkit-line-clamp: (\d+);/);
    const longDesktop = clamp(/\n\.hd-card\[data-summary-length="long"\] \.hd-sum \{ -webkit-line-clamp: (\d+); \}/);
    const longPhone = clamp(/\n  \.hd-card\[data-summary-length="long"\] \.hd-sum \{ -webkit-line-clamp: (\d+); \}/);
    expect(regular).toBe(4);
    expect(longDesktop).toBeGreaterThan(regular);
    expect(longPhone).toBeGreaterThan(longDesktop);
  });

  it("the page renders the analysis apart from the body, under its own heading", () => {
    const page = readFileSync(new URL("../web/src/pages/e/[id].astro", import.meta.url), "utf8");
    const component = readFileSync(new URL("../web/src/components/ArticleAnalysis.astro", import.meta.url), "utf8");
    expect(component).toContain("data-article-analysis");
    expect(component).toMatch(/<h2[^>]*>[\s\S]*考察[\s\S]*<\/h2>/);
    // After the body, and only when the record has an analysis.
    expect(page).toMatch(/articleAnalysis\s*&&[\s\S]{0,80}<ArticleAnalysis/);
    const bodyAt = page.indexOf('<section class="ed-body">');
    expect(bodyAt).toBeGreaterThan(-1);
    expect(page.indexOf("<ArticleAnalysis")).toBeGreaterThan(bodyAt);
    // The disclosure (which carries data-body-source) closes the page, after
    // the body, the analysis and the related articles.
    expect(page.split('class="ed-disclaim"')).toHaveLength(2);
    expect(page.indexOf('class="ed-disclaim"')).toBeGreaterThan(page.indexOf("<ArticleAnalysis"));
    expect(page.indexOf('class="ed-disclaim"')).toBeGreaterThan(page.indexOf('class="ed-rel-block"'));
    expect(page.indexOf("data-body-source")).toBeGreaterThan(page.indexOf('class="ed-disclaim"'));
  });
});
