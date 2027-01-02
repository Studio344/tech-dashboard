/**
 * tests/ai-writers.test.ts
 *
 * The feature format (signed long-read articles by the AI writers): the writer
 * definitions, the writing prompt, the deterministic parse, the verification
 * prompt, what the site shows, and the display kill switch. The consumer flow
 * (calls, fallback, monthly cap) is in tests/worker-body-stage2.test.ts.
 */
import { readFileSync, statSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { BodyPromptEntry, RelatedPastArticle } from "../worker/src/body-generate.ts";
import { validateEditorialFields } from "../worker/src/editorial-stage2.ts";
import {
  buildFeaturePromptJa,
  buildFeatureVerificationPrompt,
  citedSourceNumbers,
  featureFocusItems,
  featureLengthPlan,
  featureSentences,
  featureSectionChars,
  featureSourceCount,
  featureSummaryText,
  FEATURE_HARD_RULES,
  FEATURE_JA_HARD_MAX_CHARS,
  misattributedFacts,
  parseFeature,
  parseUncitedFacts,
  withoutCitations,
  withSourceNumbers,
} from "../worker/src/feature-article.ts";
import {
  assignWriter,
  ILLUSTRATION_RULES,
  isWriterId,
  writerBylineJa,
  WRITER_IDS,
  WRITERS,
} from "../worker/src/writers.ts";
import {
  AI_WRITERS,
  AI_WRITERS_PATH,
  AI_WRITER_PROFILES,
  aiWriterAvatar,
  aiWriterById,
  aiWriterProfilePath,
  aiWritersDisplayPolicy,
  featureForRecord,
  ILLUSTRATION_CAPTION_JA,
  illustrationForEntry,
  isFeatureHidden,
  isFeatureRecord,
  renderWithSourceLinks,
  topicWriterForEntry,
  withoutSourceNumbers,
} from "../web/src/lib/ai-writers.ts";
import illustrationManifest from "../web/src/lib/ai-illustrations.json";
import { bodyForEntryIn, visibleBodyForEntryIn, type BodyRecord } from "../web/src/lib/bodies.ts";
import { editorialIndexShortfalls } from "../web/src/lib/detail-index-policy.ts";
import { SITEMAP_STATIC_PATHS } from "../web/src/lib/route-inventory.ts";
import { summaryPoints } from "../web/src/lib/summary-points.ts";

const entry: BodyPromptEntry & { id: string } = {
  id: "feature-entry",
  title: "GLM-5.2 on Cloudflare Workers AI",
  titleJa: "Cloudflare Workers AI で GLM-5.2 を試す",
  titleEn: "Trying GLM-5.2 on Cloudflare Workers AI",
  category: "local-llm",
  source: "qiita-llm",
  sourceType: "community",
  url: "https://example.com/glm-5-2",
  summaryJa: "Cloudflare Workers AI で GLM-5.2 を無料で試す手順を解説する。",
  summaryEn: "A walkthrough of running GLM-5.2 for free on Cloudflare Workers AI.",
  contentSnippet:
    "The source gives a step-by-step walkthrough for running GLM-5.2 on Cloudflare Workers AI, including setup and cost constraints.",
  tags: ["llm", "cloudflare", "glm"],
  publishedAt: "2026-06-27T10:00:00.000Z",
};

const FULL_TEXT = [
  "Cloudflare announced that GLM-5.2 is now available on Workers AI, its serverless inference platform, starting on June 27, 2026.",
  "The model can be called from a Worker through the existing AI binding, and no separate account or API key is required for developers.",
  "According to the announcement, the free tier includes 10000 neurons per day, and requests beyond that allowance are billed at the standard Workers AI rate.",
  "GLM-5.2 supports a context window of 128000 tokens and offers function calling, JSON mode, and streaming responses from the first day.",
  "The company did not publish latency figures for GLM-5.2, and it did not say when fine-tuning support will be added to the platform.",
  "Cloudflare recommends testing the model with small prompts first, because long prompts consume the daily free allowance much faster.",
].join("\n\n");

const RELATED: RelatedPastArticle[] = [{
  id: "past-1",
  title: "Workers AI に新しいモデルが追加",
  summaryJa: "Cloudflare が Workers AI の対応モデルを拡充した。",
  summaryEn: "Cloudflare expanded the models available on Workers AI.",
  publishedAt: "2026-05-01T00:00:00.000Z",
}];

const POINTS = [
  "Cloudflare は GLM-5.2 を Workers AI で利用できるようにしたと発表しました。",
  "無料枠は 1 日あたり 10000 ニューロンで、超過分は標準料金で課金されます。",
  "レイテンシの数値とファインチューニングの対応時期は公表されていません。",
];

const BODY = [
  "## GLM-5.2 の提供開始",
  "",
  "Cloudflare は GLM-5.2 を Workers AI で利用できるようにしたと発表しました[1]。Worker から既存の AI バインディングで呼び出せ、別のアカウントや API キーは要らないと説明されています[1]。Workers AI の対応モデルは以前から拡充されてきました[2]。編集部としては、新しい手続きを増やさずに選択肢だけを増やす進め方だと見ています。",
  "",
  "## 無料枠と料金の仕組み",
  "",
  "無料枠は 1 日あたり 10000 ニューロンで、超過分は Workers AI の標準料金で課金されます[1]。コンテキストウィンドウは 128000 トークンで、関数呼び出しとストリーミングに対応すると説明されています[1]。長いプロンプトは無料枠を速く消費するため、小さなプロンプトから試すことが勧められています[1]。筆者は、この注意書きが料金の仕組みを理解するいちばんの手がかりになると考えます。入力が長いほど消費が増えるのであれば、検証の段階で入力の長さを決めておくことが費用の見通しにつながるのではないでしょうか。",
  "",
  "## まだ示されていない点",
  "",
  "レイテンシの数値は公表されておらず、ファインチューニングへの対応時期も示されていません[1]。応答速度が要件を満たすかどうかは、数値が示されるまで判断できないかもしれません。編集部としては、料金ページの更新と上限の変更を続けて確かめる必要があると考えます。この点は、試す手間が小さいことを示す材料だと筆者は見ています。",
].join("\n");

const RAW = ["@@SUMMARY", ...POINTS, "@@BODY", BODY].join("\n");
const PLAN = featureLengthPlan(FULL_TEXT, "en");
const SOURCES = featureSourceCount(RELATED);

function rejection(raw: string, sourceCount = SOURCES): string {
  const parsed = parseFeature(raw, PLAN, sourceCount);
  return parsed.ok ? "ok" : parsed.reason;
}

describe("AI writers: definitions", () => {
  it("defines the three writers with their bylines", () => {
    expect(WRITER_IDS).toEqual(["fukamachi", "kairo", "machida"]);
    // The name alone: a byline carries no role beside it.
    expect(writerBylineJa(WRITERS.fukamachi)).toBe("文: 深町レン");
    expect(writerBylineJa(WRITERS.kairo)).toBe("文: 回路ミナ");
    expect(writerBylineJa(WRITERS.machida)).toBe("文: 待田ソウ");
    for (const id of WRITER_IDS) {
      expect(writerBylineJa(WRITERS[id])).not.toContain(WRITERS[id].roleJa);
      expect(writerBylineJa(WRITERS[id])).not.toMatch(/担当|主筆|解説|検証|[（(]/);
    }
  });

  it("records an illustration style per writer and the rules every style obeys", () => {
    expect(WRITERS.fukamachi.illustration.labelJa).toBe("版画風");
    expect(WRITERS.kairo.illustration.labelJa).toBe("等角図解風");
    expect(WRITERS.machida.illustration.labelJa).toBe("切り絵風");
    const rules = ILLUSTRATION_RULES.join("\n");
    for (const word of ["写真風にしない", "実在の人物", "実在の製品", "ロゴ", "文字"]) {
      expect(rules).toContain(word);
    }
  });

  it("gives a writer a stance, a voice and commentary wording, and no biography", () => {
    for (const id of WRITER_IDS) {
      const writer = WRITERS[id];
      expect(writer.roleJa.startsWith("AI編集部")).toBe(true);
      expect(writer.stance).toContain("型");
      expect(writer.voice.length).toBeGreaterThanOrEqual(3);
      expect(writer.commentaryMarkers).toContain("編集部としては");
      expect(Object.keys(writer).sort()).toEqual(
        ["commentaryMarkers", "id", "illustration", "nameEn", "nameJa", "roleEn", "roleJa", "stance", "voice"],
      );
      // A stance is a tradition in the abstract: no "〜氏", no quoted title.
      expect(`${writer.stance}${writer.voice.join("")}`).not.toMatch(/氏|さん|『|新聞|誌の/);
    }
  });

  it("assigns the writer from the entry alone", () => {
    expect(assignWriter({ category: "local-llm", sourceType: "community", tags: [] }).id).toBe("kairo");
    expect(assignWriter({ category: "news", sourceType: "release" }).id).toBe("kairo");
    expect(assignWriter({ category: "news", sourceType: "changelog", tags: ["llm"] }).id).toBe("kairo");
    expect(assignWriter({ category: "claude", sourceType: "blog", tags: ["security"] }).id).toBe("machida");
    expect(assignWriter({ category: "research", sourceType: "paper" }).id).toBe("machida");
    expect(assignWriter({ category: "news", sourceType: "blog", tags: ["benchmark"] }).id).toBe("machida");
    expect(assignWriter({ category: "news", sourceType: "blog", tags: ["funding"] }).id).toBe("fukamachi");
    expect(assignWriter({ category: "news", sourceType: "blog" }).id).toBe("fukamachi");
  });

  it("knows a writer id from anything else", () => {
    expect(isWriterId("kairo")).toBe(true);
    for (const value of ["", "Kairo", "toString", "constructor", null, 1, undefined]) {
      expect(isWriterId(value)).toBe(false);
    }
  });

  it("keeps the site's copy of the display fields in step with the worker's", () => {
    expect(Object.keys(AI_WRITERS)).toEqual(WRITER_IDS);
    for (const id of WRITER_IDS) {
      const worker = WRITERS[id];
      expect(AI_WRITERS[id]).toEqual({
        id,
        nameJa: worker.nameJa,
        nameEn: worker.nameEn,
        illustrationStyleJa: worker.illustration.labelJa,
        illustrationStyleEn: worker.illustration.labelEn,
      });
      // The role is told to the model only; the site has no copy of it to show.
      expect(JSON.stringify(AI_WRITERS[id])).not.toContain(worker.roleJa);
      expect(JSON.stringify(AI_WRITERS[id])).not.toContain(worker.roleEn);
      expect(writerBylineJa(worker)).toBe(`文: ${AI_WRITERS[id].nameJa}`);
    }
  });
});

describe("feature article: length plan and prompt", () => {
  it("scales the band with the material and tops out at 3,500-4,500", () => {
    expect(featureLengthPlan("x".repeat(8000), "en")).toMatchObject({
      jaMinChars: 3500, jaMaxChars: 4500, minSections: 7, maxSections: 9,
    });
    expect(featureLengthPlan("あ".repeat(3750), "ja")).toMatchObject({ jaMinChars: 3500, jaMaxChars: 4500 });
    expect(featureLengthPlan("x".repeat(4000), "en")).toMatchObject({
      jaMaxChars: 3000, minSections: 5, maxSections: 7,
    });
    expect(featureLengthPlan("x".repeat(200), "en")).toMatchObject({
      jaMaxChars: 1200, minSections: 3, maxSections: 4,
    });
  });

  it("writes as the assigned writer, from the material only", () => {
    const prompt = buildFeaturePromptJa(entry, FULL_TEXT, RELATED, WRITERS.machida);
    expect(prompt).toContain("書き手「待田ソウ」(AI編集部・検証)");
    expect(prompt).toContain(WRITERS.machida.stance);
    for (const line of WRITERS.machida.voice) expect(prompt).toContain(line);
    for (const rule of FEATURE_HARD_RULES) expect(prompt).toContain(rule);
    expect(prompt).toContain("以下の「記事情報」と「過去記事」だけを材料に");
    expect(prompt).toContain("@@SUMMARY\n(要点を 3 行。");
    expect(prompt).toContain(`(本文。${PLAN.jaMinChars}〜${PLAN.jaMaxChars} 文字。)`);
    expect(prompt).toContain("[2] (2026-05-01) Workers AI に新しいモデルが追加");
    expect(prompt).toContain(FULL_TEXT.slice(0, 80));
  });

  // 2026-12-29: the first article of the format was 5,729 characters by
  // parseFeature's count against a 3,500-4,500 band. The band alone, stated
  // once in the output format, did not hold the writing model to it.
  it("states the band as a limit, with the size of a section and what is discarded", () => {
    const prompt = buildFeaturePromptJa(entry, "x".repeat(8000), RELATED, WRITERS.machida);
    expect(prompt).toContain("(本文。3500〜4500 文字。)");
    expect(prompt).toContain("本文の分量 (守れなかった出力は破棄されます):");
    expect(prompt).toContain("本文は見出し行を含めて 4500 文字以内に収める。これは目安ではなく上限である。");
    expect(prompt).toContain(`${FEATURE_JA_HARD_MAX_CHARS} 文字を超えた本文は、内容が正しくても破棄されます。`);
    expect(prompt).toContain("1 つのセクションは 500 文字前後までにする。");
    expect(prompt).toContain("7〜9 個のセクションに分け");
    expect(prompt).toContain("1 つのセクションは 2〜3 段落にし、1 段落は 2〜4 文、200 文字以内にする。");
    expect(prompt).toContain("文を足すのではなく、重複する説明と重要度の低い事実から削る");
    // The limit comes before the material, which is the long part of the prompt.
    expect(prompt.indexOf("本文の分量")).toBeLessThan(prompt.indexOf("記事情報 (出典番号 [1]):"));
  });

  it("sizes a section from the band of the article, so a short source is not told 500", () => {
    expect(featureSectionChars(featureLengthPlan("x".repeat(8000), "en"))).toBe(500);
    expect(featureSectionChars(featureLengthPlan("x".repeat(4000), "en"))).toBe(430);
    expect(featureSectionChars(featureLengthPlan("x".repeat(200), "en"))).toBe(300);
    const short = buildFeaturePromptJa(entry, "x".repeat(200), [], WRITERS.kairo);
    expect(short).toContain("本文は見出し行を含めて 1200 文字以内に収める。");
    expect(short).toContain("1 つのセクションは 300 文字前後までにする。");
  });

  it("tells the writer to weave commentary into the flow and to mark fact and view apart", () => {
    const prompt = buildFeaturePromptJa(entry, FULL_TEXT, [], WRITERS.kairo);
    expect(prompt).toContain("本文の流れの中で織り込む");
    expect(prompt).toContain("観点ごとの項目や箇条書きに分けない");
    expect(prompt).toContain("事実を述べた文には、根拠の出典番号を文末の句点の直前に付ける");
    expect(prompt).toContain("考察・感想・展望の文には出典番号を付けず");
    expect(prompt).toContain("「編集部としては」");
    expect(prompt).toContain("過去記事 (このサイトに掲載済み。番号がそのまま出典番号):\n(none)");
  });

  it("forbids invented experience, invented opinions and real names as models", () => {
    const rules = FEATURE_HARD_RULES.join("\n");
    expect(rules).toContain("書き手に経歴や体験を持たせない");
    expect(rules).toContain("「使ってみた」");
    expect(rules).toContain("材料に無い反応や評判を作らない");
    expect(rules).toContain("誰の意見かと出典番号を添えて");
    expect(rules).toContain("実在の書き手・評論家・媒体の名前を、文体の手本としても比較としても出さない");
    expect(rules).toContain("分量を満たすために内容を作らない");
  });
});

describe("feature article: parse and deterministic checks", () => {
  it("accepts a well-formed article", () => {
    const parsed = parseFeature(RAW, PLAN, SOURCES);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.feature.points).toEqual(POINTS);
    expect(parsed.feature.body).toBe(BODY);
    expect(parsed.feature.cited).toEqual([1, 2]);
    expect(featureSummaryText(parsed.feature.points)).toBe(POINTS.join(""));
  });

  it("accepts an answer wrapped in a code fence", () => {
    expect(rejection("```\n" + RAW + "\n```")).toBe("ok");
  });

  it.each([
    ["markers", BODY],
    ["markers", RAW + "\n@@EXTRA\nmore"],
    ["summary-points", RAW.replace(POINTS[2]! + "\n", "")],
    ["summary-points", RAW.replace(POINTS[0]!, "発表しました。無料です。")],
    ["summary-points", RAW.replace(POINTS[1]!, "無料枠は 1 日あたり 10000 ニューロン")],
    ["body-length", ["@@SUMMARY", ...POINTS, "@@BODY", BODY.slice(0, 200)].join("\n")],
    ["body-length", RAW + "\n\n" + "編集部としては、長すぎると考えます。".repeat(400)],
    ["sections", RAW.replace("## 無料枠と料金の仕組み\n\n", "").replace("## まだ示されていない点\n\n", "")],
    ["list-markup", RAW.replace("無料枠は 1 日あたり 10000 ニューロンで、超過分は Workers AI", "- 無料枠は 1 日あたり 10000 ニューロンで、超過分は Workers AI")],
    ["citation-out-of-range", RAW.replace("拡充されてきました[2]", "拡充されてきました[3]")],
    ["citations-missing", RAW.replaceAll("[1]", "[2]")],
    ["experience-claim", RAW.replace("編集部としては、新しい手続き", "実際に試したところ、新しい手続き")],
    ["experience-claim", RAW.replace("筆者は、この注意書きが", "筆者の経験では、この注意書きが")],
  ])("rejects %s", (reason, raw) => {
    expect(rejection(raw)).toBe(reason);
  });

  // 2026-12-31: one of the two articles tried in a week was lost to the form of
  // its points. What is only layout is put right; the words stay as written.
  const withPoints = (...lines: string[]) => ["@@SUMMARY", ...lines, "@@BODY", BODY].join("\n");

  it.each([
    ["all on one line", [POINTS.join("")]],
    ["two on one line", [POINTS[0]! + POINTS[1]!, POINTS[2]!]],
    ["without the 。 of finished sentences", POINTS.map((point) => point.slice(0, -1))],
    ["as a numbered list with source numbers", POINTS.map((point, i) => `${i + 1}. ${point.slice(0, -1)}[1]。`)],
  ])("reads three sentences written %s as the three points", (_name, lines) => {
    const parsed = parseFeature(withPoints(...lines), PLAN, SOURCES);
    expect(parsed.ok && parsed.feature.points).toEqual(POINTS);
  });

  it("takes a sentence that quotes a whole sentence as one point", () => {
    const quoting = "Cloudflare は「追加の手続きは要りません。」と発表の中で説明しています。";
    const parsed = parseFeature(withPoints(quoting, POINTS[1]!, POINTS[2]!), PLAN, SOURCES);
    expect(parsed.ok && parsed.feature.points).toEqual([quoting, POINTS[1], POINTS[2]]);
    // The page lists the stored paragraph as the same three points.
    if (parsed.ok) expect(summaryPoints(featureSummaryText(parsed.feature.points), "ja")).toHaveLength(3);
  });

  it.each([
    ["too-few", [POINTS[0]!, POINTS[1]!]],
    ["too-many", [...POINTS, "開発者は既存のコードのまま利用を始められると説明されています。"]],
    ["unfinished", [POINTS[0]!, "無料枠は 1 日あたり 10000 ニューロン", POINTS[2]!]],
    ["two-sentences", ["発表しました。無料です。", POINTS[1]!, POINTS[2]!]],
    ["too-short", ["発表しました。", POINTS[1]!, POINTS[2]!]],
    ["too-long", ["あ".repeat(160) + "。", POINTS[1]!, POINTS[2]!]],
    ["heading", ["## 要点の見出しです。", POINTS[1]!, POINTS[2]!]],
  ])("still rejects points that are %s, and says so", (code, lines) => {
    expect(parseFeature(withPoints(...lines), PLAN, SOURCES)).toMatchObject({
      ok: false, reason: "summary-points", detail: { code },
    });
  });

  it("tells the writer how a point ends and what discards the article", () => {
    const prompt = buildFeaturePromptJa(entry, FULL_TEXT, RELATED, WRITERS.machida);
    expect(prompt).toContain("各行は「。」で終え、行の途中に「。」「！」「？」を置かない");
    expect(prompt).toContain("2 文を含む行がある要点は、本文が正しくても記事ごと破棄されます");
  });

  // The count is the body without source numbers and whitespace, headings
  // included (what parseFeature measures). BODY is padded with a sentence of
  // commentary, then with single characters, to land on an exact count.
  function rawOfLength(chars: number): string {
    const count = (text: string) => withoutCitations(text).replace(/\s+/g, "").length;
    const filler = "編集部としては、この点を続けて確かめたいと考えます。";
    let body = BODY;
    while (count(body) + filler.length <= chars) body += filler;
    const last = body.lastIndexOf("。");
    body = body.slice(0, last) + "あ".repeat(chars - count(body)) + body.slice(last);
    expect(count(body)).toBe(chars);
    return ["@@SUMMARY", ...POINTS, "@@BODY", body].join("\n");
  }

  it("stores nothing longer than 5,000 characters, whatever the band", () => {
    expect(FEATURE_JA_HARD_MAX_CHARS).toBe(5000);
    expect(rejection(rawOfLength(4500))).toBe("ok");
    expect(rejection(rawOfLength(5000))).toBe("ok");
    expect(rejection(rawOfLength(5001))).toBe("body-length");
    // The length of the article that prompted the limit (2026-12-28, by this count).
    expect(rejection(rawOfLength(5729))).toBe("body-length");
  });

  it("rejects a citation of a past article when there is none", () => {
    expect(rejection(RAW, 1)).toBe("citation-out-of-range");
  });

  it("rejects an article with too few numbered sentences", () => {
    const sparse = RAW.replaceAll("[1]", "").replaceAll("[2]", "")
      .replace("発表しました。Worker から", "発表しました[1]。Worker から");
    expect(rejection(sparse)).toBe("citations-missing");
  });

  it("rejects an article that words every view as a fact", () => {
    const flat = RAW
      .replaceAll("編集部としては、", "")
      .replaceAll("筆者は、", "")
      .replace("進め方だと見ています。", "進め方です。")
      .replace("手がかりになると考えます。", "手がかりになります。")
      .replace("つながるのではないでしょうか。", "つながります。")
      .replace("判断できないかもしれません。", "判断できません。")
      .replace("必要があると考えます。", "必要があります。")
      .replace("材料だと筆者は見ています。", "材料です。");
    expect(rejection(flat)).toBe("no-commentary");
  });

  it("reads and strips source numbers", () => {
    expect(citedSourceNumbers("a[2]。b[1]。c[2]。")).toEqual([2, 1]);
    expect(withoutCitations("a[2]。b[12]。c[123]")).toBe("a。b。c[123]");
  });
});

describe("feature article: independent verification", () => {
  const draft = {
    points: POINTS,
    bodyJa: BODY,
    summaryEn: "Cloudflare announced that GLM-5.2 is available on Workers AI. The free tier includes 10000 neurons per day.",
    bodyEn: "## GLM-5.2 arrives\n\nCloudflare announced that GLM-5.2 is now available on Workers AI. The model can be called from a Worker through the existing AI binding.",
  };
  const sentences = featureSentences(draft);

  it("numbers every sentence of the article and of the English text", () => {
    expect(sentences.map((s) => s.n)).toEqual(sentences.map((_, index) => index + 1));
    expect(sentences.filter((s) => s.section === "feature-summary-ja").map((s) => s.text)).toEqual(POINTS);
    const article = sentences.filter((s) => s.section === "feature-ja");
    expect(article.length).toBeGreaterThanOrEqual(12);
    // Commentary is checked too, not only the numbered facts.
    expect(article.some((s) => s.text.includes("編集部としては"))).toBe(true);
    expect(article.some((s) => s.text.includes("[1]"))).toBe(true);
    expect(sentences.some((s) => s.section === "summary-en")).toBe(true);
    expect(sentences.some((s) => s.section === "body-en")).toBe(true);
  });

  it("raises names and numbers the material does not hold", () => {
    expect(featureFocusItems(sentences, entry, FULL_TEXT, RELATED)).toEqual([]);
    const invented = featureSentences({
      ...draft,
      bodyJa: BODY.replace("128000 トークン", "512000 トークン"),
    });
    const items = featureFocusItems(invented, entry, FULL_TEXT, RELATED);
    expect(items.map((item) => item.token)).toContain("512000");
  });

  it("asks the verifier to rule on facts and commentary as what they are", () => {
    const prompt = buildFeatureVerificationPrompt(entry, FULL_TEXT, RELATED, WRITERS.kairo, sentences, []);
    expect(prompt).toContain("byline: 文: 回路ミナ;");
    expect(prompt).not.toContain("AI編集部・技術解説");
    expect(prompt).toContain("A FACT sentence ends with a source number");
    expect(prompt).toContain("A COMMENTARY sentence has no source number");
    expect(prompt).toContain("an unsourced fact");
    expect(prompt).toContain("it claims first-hand experience");
    expect(prompt).toContain("it invents an opinion, reaction or quotation and attributes it to someone");
    expect(prompt).toContain("it names a real author, critic or publication");
    expect(prompt).toContain("it states a future outcome as certain");
    expect(prompt).toContain(`TEXT UNDER REVIEW (${sentences.length} sentences):`);
    expect(prompt).toContain("[1|feature-summary-ja] " + POINTS[0]);
    expect(prompt).toContain("|feature-ja] ");
    expect(prompt).toContain("[2] (2026-05-01) Workers AI に新しいモデルが追加");
    expect(prompt).toContain("FOCUS ITEMS (0):\n(none)");
  });
});

// Most features of the first week were rejected for facts that were true and
// only lacked their number (measured 2027-01-02: the writer numbered the last
// sentence of a paragraph). The verifier names the source, the code adds it.
describe("feature article: facts that only lack their source number", () => {
  const PARAGRAPH = [
    "## 無料枠",
    "",
    "GLM-5.2 は Workers AI で使えます。無料枠は 10000 ニューロンです。超過分は標準料金です[1]。編集部としては、試しやすい条件だと見ています。",
    "",
    "対応モデルは拡充されてきました。Cloudflare は「小さく試してほしい。」と勧めています。",
  ].join("\n");
  const sentences = featureSentences({
    points: POINTS,
    bodyJa: PARAGRAPH,
    summaryEn: "A model is available.",
    bodyEn: "It can be called from a Worker.",
  });
  const n = (start: string) => sentences.find((s) => s.section === "feature-ja" && s.text.startsWith(start))!.n;
  const answer = (uncited?: unknown) =>
    JSON.stringify({ checked: sentences.length, unsupported: [], ...(uncited === undefined ? {} : { uncited }), focus: [] });
  const SOURCES = featureSourceCount(RELATED);

  it("adds the number in front of the final punctuation and changes nothing else", () => {
    const facts = parseUncitedFacts(
      answer([
        { n: n("GLM-5.2"), source: 1 },
        { n: n("無料枠"), source: 1 },
        { n: n("対応モデル"), source: 2 },
      ]),
      sentences,
      SOURCES,
    )!;
    const numbered = withSourceNumbers(PARAGRAPH, sentences, facts);
    expect(numbered).toContain(
      "GLM-5.2 は Workers AI で使えます[1]。無料枠は 10000 ニューロンです[1]。超過分は標準料金です[1]。編集部としては、試しやすい条件だと見ています。",
    );
    expect(numbered).toContain("対応モデルは拡充されてきました[2]。");
    expect(withoutCitations(numbered)).toBe(withoutCitations(PARAGRAPH));
  });

  it("puts the number after a quotation the sentence split cut in two", () => {
    for (const start of ["Cloudflare は「", "」と勧めて"]) {
      expect(withSourceNumbers(PARAGRAPH, sentences, [{ n: n(start), source: 1 }]))
        .toContain("Cloudflare は「小さく試してほしい。」と勧めています[1]。");
    }
  });

  it("leaves an article without such facts as it is, and refuses sentences of another text", () => {
    expect(withSourceNumbers(PARAGRAPH, sentences, [])).toBe(PARAGRAPH);
    expect(() => withSourceNumbers(BODY, sentences, [{ n: n("無料枠"), source: 1 }])).toThrow(/not those of the article/);
  });

  it("reads an answer without the list as having none", () => {
    expect(parseUncitedFacts(answer(), sentences, SOURCES)).toEqual([]);
    expect(parseUncitedFacts(answer([]), sentences, SOURCES)).toEqual([]);
  });

  it.each<[string, unknown]>([
    ["is not a list", "none"],
    ["names a source the article was not given", [{ n: n("無料枠"), source: 3 }]],
    ["names no source", [{ n: n("無料枠") }]],
    ["names a sentence that does not exist", [{ n: 999, source: 1 }]],
    ["names a sentence that has a number already", [{ n: n("超過分"), source: 1 }]],
    ["names a point", [{ n: 1, source: 1 }]],
    ["names a sentence of the English text", [{ n: sentences.length, source: 1 }]],
    ["names two sources for one sentence", [{ n: n("無料枠"), source: 1 }, { n: n("無料枠"), source: 2 }]],
    ["holds something else", [null]],
  ])("does not trust a list that %s", (_name, uncited) => {
    expect(parseUncitedFacts(answer(uncited), sentences, SOURCES)).toBeNull();
  });

  it("finds a number that would point to a source without the fact's figures", () => {
    const facts = [{ n: n("無料枠"), source: 2 }, { n: n("対応モデル"), source: 2 }];
    expect(misattributedFacts(facts, sentences, entry, FULL_TEXT, RELATED)).toEqual([n("無料枠")]);
    expect(misattributedFacts([{ n: n("無料枠"), source: 1 }], sentences, entry, FULL_TEXT, RELATED)).toEqual([]);
  });

  it("asks the writer for a number on every fact and the verifier for the source of a missing one", () => {
    expect(buildFeaturePromptJa(entry, FULL_TEXT, RELATED, WRITERS.kairo)).toContain("段落ごとではなく、文ごとに付ける");
    const prompt = buildFeatureVerificationPrompt(entry, FULL_TEXT, RELATED, WRITERS.kairo, sentences, []);
    expect(prompt).toContain("Hold it to the same standard as a FACT sentence.");
    expect(prompt).toContain('"uncited": [{"n": <sentence number>, "source": <source number>}]');
  });
});

describe("feature article: stored fields", () => {
  const base = { summaryJa: POINTS.join(""), summaryEn: "An English summary.", verifierModel: "claude-opus-5-5" };

  it("keeps a known writer and its source ids", () => {
    expect(validateEditorialFields({ ...base, writer: "machida", sourceRelatedIds: ["a", "b"] })).toMatchObject({
      writer: "machida",
      sourceRelatedIds: ["a", "b"],
    });
  });

  it("drops an unknown writer, and source ids without a writer", () => {
    const unknown = validateEditorialFields({ ...base, writer: "someone", sourceRelatedIds: ["a"] });
    expect(unknown).not.toBeNull();
    expect(unknown).not.toHaveProperty("writer");
    expect(unknown).not.toHaveProperty("sourceRelatedIds");
    expect(validateEditorialFields({ ...base, sourceRelatedIds: ["a"] })).not.toHaveProperty("sourceRelatedIds");
  });

  it("drops malformed source ids and keeps the writer", () => {
    for (const sourceRelatedIds of [["a", ""], ["a", 1], ["a", "b", "c", "d"], "a"]) {
      const fields = validateEditorialFields({ ...base, writer: "kairo", sourceRelatedIds });
      expect(fields?.writer).toBe("kairo");
      expect(fields).not.toHaveProperty("sourceRelatedIds");
    }
  });

  it("leaves a record without the feature fields as it was", () => {
    const fields = validateEditorialFields(base);
    expect(fields).toMatchObject(base);
    expect(fields).not.toHaveProperty("writer");
  });
});

describe("feature article: display", () => {
  const record = { writer: "kairo", sourceRelatedIds: ["past-1"], bodyJa: BODY };

  it("is a feature only for a known writer", () => {
    expect(isFeatureRecord(record)).toBe(true);
    expect(isFeatureRecord({ bodyJa: BODY })).toBe(false);
    expect(isFeatureRecord({ writer: "nobody", bodyJa: BODY })).toBe(false);
    expect(isFeatureRecord(null)).toBe(false);
    expect(featureForRecord({ bodyJa: BODY })).toBeNull();
    expect(aiWriterById("toString")).toBeNull();
  });

  it("resolves the byline and the sources the text uses", () => {
    const feature = featureForRecord(record)!;
    expect(feature.writer.nameJa).toBe("回路ミナ");
    expect(aiWriterProfilePath(feature.writer)).toBe("/writers/#kairo");
    expect(feature).toMatchObject({ relatedIds: ["past-1"], sourceCount: 2, cited: [1, 2] });
    // Without stored past ids, [2] names nothing and is not listed.
    expect(featureForRecord({ writer: "kairo", bodyJa: BODY })).toMatchObject({ sourceCount: 1, cited: [1] });
  });

  it("links source numbers and escapes the text between them", () => {
    const escape = (text: string) => text.replace(/</g, "&lt;");
    expect(renderWithSourceLinks("a<b[1]。c[2]。d[9]。", 2, escape)).toBe(
      'a&lt;b<sup class="ed-cite"><a href="#src-1" aria-label="出典 1">[1]</a></sup>。' +
        'c<sup class="ed-cite"><a href="#src-2" aria-label="出典 2">[2]</a></sup>。d[9]。',
    );
    expect(renderWithSourceLinks("番号なし。", 2, escape)).toBe("番号なし。");
    expect(withoutSourceNumbers("見出し[1]")).toBe("見出し");
  });

  it("shows the stored summary as three points", () => {
    expect(summaryPoints(featureSummaryText(POINTS), "ja")).toEqual(POINTS);
  });

  it("ships no generated illustration and shows only a well-formed local one", () => {
    expect(illustrationManifest).toEqual({ illustrations: {} });
    expect(ILLUSTRATION_CAPTION_JA).toBe("画像: AI生成（イメージ）");
    const good = { src: "/illustrations/abc.webp", altJa: "積み重なる層の抽象図", altEn: "Abstract stacked layers", width: 1200, height: 675 };
    expect(illustrationForEntry("x", { illustrations: { x: good } })).toEqual(good);
    expect(illustrationForEntry("y", { illustrations: { x: good } })).toBeNull();
    for (const bad of [
      { ...good, src: "https://example.com/a.webp" },
      { ...good, src: "/illustrations/../secret.png" },
      { ...good, src: "/illustrations/a.svg" },
      { ...good, altJa: " " },
      { ...good, altEn: undefined },
      { ...good, width: 100 },
      { ...good, height: "675" },
      null,
    ]) {
      expect(illustrationForEntry("x", { illustrations: { x: bad } })).toBeNull();
    }
    expect(illustrationForEntry("toString", { illustrations: {} })).toBeNull();
    expect(illustrationForEntry("x", null)).toBeNull();
  });

  it("lays the page out as byline, summary, body, sources and the disclaimer last", () => {
    const page = readFileSync("web/src/pages/e/[id].astro", "utf8");
    const order = [
      "data-article-writer=",
      '<span class="ai-badge" data-ai-badge>AI</span>',
      "ed-tldr-list",
      "<ArticleIllustration",
      "<ArticleSources",
      'class="ed-disclaim"',
    ].map((marker) => page.indexOf(marker));
    expect(order.every((index) => index > 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    // The badge sits inside the byline, so a byline never shows without it.
    expect(page).toMatch(/data-article-writer=\{feature\.writer\.id\}>\s*<span class="ai-badge" data-ai-badge>AI<\/span>/);
    expect(page).toContain("By the AI newsroom");
    // The disclosure says what the writer is and how to read the numbers.
    expect(page).toContain("実在の人物ではありません");
    // Analysis cards are for older records only: a feature shows none.
    expect(page).toContain("showsBody && feature && !heroPhoto");
  });

  it("signs with avatar, name and AI badge, with no role beside the name", () => {
    const page = readFileSync("web/src/pages/e/[id].astro", "utf8");
    const start = page.indexOf('<p class="ed-writer"');
    const byline = page.slice(start, page.indexOf("</p>", start));
    expect(start).toBeGreaterThan(0);
    // Avatar and name are one link to the writer on the writers' page.
    expect(byline).toMatch(
      /<a class="ed-writer-link" href=\{aiWriterProfilePath\(feature\.writer\)\} data-article-writer-link>\s*<WriterAvatar writer=\{feature\.writer\} size=\{96\} display=\{40\} loading="eager" \/>\s*<span class="ed-writer-name i18n-ja">\{feature\.writer\.nameJa\}<\/span>/,
    );
    expect(byline).toContain('<span class="ai-badge" data-ai-badge>AI</span>');
    // Nothing else: no role, no "〜担当", no bracketed note after the name.
    expect(byline).not.toMatch(/role|担当|主筆|AI編集部|（/);
    expect(page).not.toMatch(/roleJa|roleEn|aiWriterBylineJa/);
    const lib = readFileSync("web/src/lib/ai-writers.ts", "utf8");
    expect(lib).not.toMatch(/roleJa|roleEn|AI編集部・|担当/);
    // The badge is first in the markup and CSS shows it after the name.
    expect(page).toMatch(/\.ed-writer-link \{\s*order: 0;/);
    // The avatar is 40px; the profile link is a 44px touch target (2026-12-27 review).
    expect(page).toMatch(/\.ed-writer-link \{[^}]*min-height: 44px;/);
    expect(page).toContain(".ed-writer .ai-badge { order: 1; }");
  });

  it("names the site, not the writer, as the author in structured data", () => {
    const page = readFileSync("web/src/pages/e/[id].astro", "utf8");
    // The author of the JSON-LD is fixed in structured-data.ts (covered by
    // tests/web-structured-data.test.ts); the page has no way to pass a writer.
    const start = page.indexOf("buildArticleJsonLd({");
    const call = page.slice(start, page.indexOf("});", start));
    expect(start).toBeGreaterThan(0);
    expect(call).not.toMatch(/feature|writer|author/i);
    const structured = readFileSync("web/src/lib/structured-data.ts", "utf8");
    expect(structured).not.toMatch(/ai-writers|深町|回路ミナ|待田/);
  });

  it("lists sources in Japanese with fact/commentary guidance and the caption on the illustration", () => {
    const sources = readFileSync("web/src/components/ArticleSources.astro", "utf8");
    expect(sources).toContain("data-article-sources");
    expect(sources).toContain("番号のある文は、その出典に基づく事実の説明です。番号のない文は書き手の考察・感想です。");
    expect(sources).toContain("id={sourceAnchorId(item.n)}");
    const illustration = readFileSync("web/src/components/ArticleIllustration.astro", "utf8");
    expect(illustration).toContain("ILLUSTRATION_CAPTION_JA");
    expect(illustration).toContain("data-article-illustration");
  });
});

describe("feature article: display kill switch", () => {
  const source = {
    id: "feature-entry",
    title: entry.title,
    contentSnippet: entry.contentSnippet,
  };
  const bodyEn = "## GLM-5.2 arrives\n\n" + FULL_TEXT;
  const feature: BodyRecord = { bodyJa: BODY, bodyEn, writer: "kairo", sourceRelatedIds: ["past-1"] } as BodyRecord;
  const legacy: BodyRecord = { bodyJa: withoutCitations(BODY), bodyEn } as BodyRecord;
  const records = { "feature-entry": feature, "legacy-entry": legacy };
  const legacySource = { ...source, id: "legacy-entry" };

  it("shows everything by default and on an unknown value", () => {
    expect(aiWritersDisplayPolicy({})).toEqual({ enabled: true, hiddenIds: new Set() });
    for (const value of ["", "on", "1", "true", "offf", "disable"]) {
      expect(aiWritersDisplayPolicy({ AI_WRITERS_DISPLAY: value }).enabled).toBe(true);
    }
  });

  it("turns off on the documented words, whatever the case", () => {
    for (const value of ["off", "OFF", " Off ", "0", "false", "no", "stop"]) {
      expect(aiWritersDisplayPolicy({ AI_WRITERS_DISPLAY: value }).enabled).toBe(false);
    }
  });

  it("reads the ids to hide", () => {
    const policy = aiWritersDisplayPolicy({ AI_WRITERS_HIDE_IDS: " a1, b2\nc3 ,," });
    expect(policy.enabled).toBe(true);
    expect([...policy.hiddenIds]).toEqual(["a1", "b2", "c3"]);
  });

  it("the fixtures are bodies the site would render", () => {
    expect(bodyForEntryIn(source, records)).toBe(feature);
    expect(bodyForEntryIn(legacySource, records)).toBe(legacy);
  });

  it("hides every feature article when off, and never a legacy record", () => {
    const off = aiWritersDisplayPolicy({ AI_WRITERS_DISPLAY: "off" });
    expect(visibleBodyForEntryIn(source, records, off)).toBeNull();
    expect(visibleBodyForEntryIn(legacySource, records, off)).toBe(legacy);
    expect(isFeatureHidden("legacy-entry", legacy, off)).toBe(false);
    const on = aiWritersDisplayPolicy({});
    expect(visibleBodyForEntryIn(source, records, on)).toBe(feature);
  });

  it("hides one article by id and leaves the others", () => {
    const policy = aiWritersDisplayPolicy({ AI_WRITERS_HIDE_IDS: "feature-entry,legacy-entry" });
    expect(visibleBodyForEntryIn(source, records, policy)).toBeNull();
    // An id in the list hides a feature article only.
    expect(visibleBodyForEntryIn(legacySource, records, policy)).toBe(legacy);
    const other = aiWritersDisplayPolicy({ AI_WRITERS_HIDE_IDS: "someone-else" });
    expect(visibleBodyForEntryIn(source, records, other)).toBe(feature);
  });
});

describe("AI writers: the writer whose topics an article falls under", () => {
  const page = readFileSync("web/src/pages/e/[id].astro", "utf8");
  const CATEGORIES = [
    "claude", "copilot", "codex", "cursor", "local-llm", "mcp", "agent-fw", "vscode",
    "research", "news", "gemini", "openai", "unknown-lane",
  ];
  const SOURCE_TYPES = ["blog", "release", "changelog", "paper", "community"] as const;
  const TAG_SETS: string[][] = [
    [], ["llm"], ["funding"], ["benchmark"], ["security"], ["cybersecurity"], ["vulnerability"],
    ["ai-safety"], ["legal"], ["privacy"], ["evaluation"], ["llm", "privacy"], ["Security"],
  ];

  it("names the writer the worker would sign the article with", () => {
    for (const category of CATEGORIES) {
      for (const sourceType of SOURCE_TYPES) {
        for (const tags of TAG_SETS) {
          const entry = { category, sourceType, tags };
          expect(topicWriterForEntry(entry).id, JSON.stringify(entry)).toBe(assignWriter(entry).id);
        }
        expect(topicWriterForEntry({ category, sourceType }).id).toBe(assignWriter({ category, sourceType }).id);
      }
    }
  });

  it("follows the genres of the writers' page, the same way every time", () => {
    const mcp = { category: "mcp", sourceType: "community", tags: ["mcp"] };
    expect(topicWriterForEntry(mcp)).toBe(AI_WRITERS.kairo);
    expect(topicWriterForEntry(mcp)).toBe(topicWriterForEntry({ ...mcp }));
    expect(topicWriterForEntry({ category: "research", sourceType: "paper" })).toBe(AI_WRITERS.machida);
    expect(topicWriterForEntry({ category: "mcp", sourceType: "community", tags: ["security"] })).toBe(AI_WRITERS.machida);
    expect(topicWriterForEntry({ category: "news", sourceType: "blog", tags: ["funding"] })).toBe(AI_WRITERS.fukamachi);
  });

  it("shows it only on an article that is not a feature, and never with the switch off", () => {
    expect(page).toContain(
      "const topicWriter = showsBody && !feature && aiWritersDisplayPolicy().enabled\n  ? topicWriterForEntry(entry)",
    );
  });

  it("labels the name as the topic's writer, with avatar, AI badge and a link to the writers' page", () => {
    const start = page.indexOf('<p class="ed-desk"');
    const block = page.slice(start, page.indexOf("</p>", start));
    expect(start).toBeGreaterThan(page.indexOf('<p class="ed-writer"'));
    // The badge is inside, so the name never shows without it.
    expect(block).toMatch(/data-article-topic-writer=\{topicWriter\.id\}>\s*<span class="ai-badge" data-ai-badge>AI<\/span>/);
    expect(block).toContain("href={aiWriterProfilePath(topicWriter)}");
    expect(block).toContain('<WriterAvatar writer={topicWriter} size={96} display={24} loading="eager" />');
    expect(block).toContain('<span class="ed-desk-label">分野担当</span>');
    expect(block).toContain('<span class="ed-desk-label">Covers this topic</span>');
    // Not a byline: nothing says the writer wrote the article.
    expect(block).not.toMatch(/文[:：]|執筆|著者|\bBy\b|Written/);
    // It comes before the source credit and is a separate element from it.
    expect(page.indexOf('<div class="ed-byline">')).toBeGreaterThan(start);
    expect(block).not.toContain("ed-credit");
  });

  it("says in the tooltip and in the note at the end that the writer did not write the article", () => {
    expect(page).toContain("この記事の本文は${topicWriter.nameJa}が書いたものではありません。");
    expect(page).toContain("${topicWriter.nameEn} did not write this article.");
    expect(page).toContain("実在の人物ではなく、この記事の書き手でも元記事の著者でもありません。");
    expect(page).toContain("not a real person, not the writer of this article, and not the author of the source.");
    expect(page).toContain("${disclosureScopeJa}${topicWriterDisclosureJa}正確性は");
    expect(page).toContain("${disclosureScopeEn}${topicWriterDisclosureEn} Verify accuracy");
    const writers = readFileSync("web/src/pages/writers.astro", "utf8");
    expect(writers).toContain("そのライターが書いた記事という意味ではありません。");
    expect(writers).toContain("which does not mean that writer wrote it.");
  });

  it("keeps the row as tall as the source credit, with a 44px target", () => {
    expect(page).toMatch(/\.ed-desk \{[^}]*font-size: 12\.5px; line-height: 20px;/);
    expect(page).toMatch(/\.ed-desk-link::after \{[^}]*height: 44px;/);
    expect(page).toContain(".ed-desk .ai-badge { order: 1; padding: 0 6px; line-height: 20px; }");
    expect(page).toContain(".ed-desk :global(.writer-avatar) { width: 20px; height: 20px; }");
  });
});

describe("article page: the day of publication in the title panel", () => {
  const page = readFileSync("web/src/pages/e/[id].astro", "utf8");

  it("shows the labelled day among the labels above the title, once", () => {
    const kicker = page.slice(page.indexOf('<div class="hd-kicker">'), page.indexOf('<h1 class="ed-title'));
    expect(kicker).toMatch(
      /<span class="hd-published" data-article-published>\s*<span class="i18n-ja">公開<\/span>\s*<span class="i18n-en" lang="en">Published<\/span>\s*<time class="ed-published" datetime=\{entry\.publishedAt\}>\s*<span class="mono">\{fmtDay\(entry\.publishedAt\)\}<\/span>/,
    );
    expect(kicker).toContain("data-relative-time");
    expect(page.match(/class="ed-published"/g)).toHaveLength(1);
    expect(page).not.toContain("ed-byline-date");
    // The time of day stays in "Article details".
    expect(page).toContain('<dd class="v"><time datetime={entry.publishedAt}>{fmtDate(entry.publishedAt)}</time></dd>');
  });

  it("formats the day in Japan time", () => {
    expect(page).toMatch(/function fmtDay\(iso: string\): string \{[^}]*timeZone: "Asia\/Tokyo", year: "numeric", month: "2-digit", day: "2-digit",\s*\}/);
  });

  it("fits three lines of labels into the thumbnail's 50px on a phone, without the relative time", () => {
    const phone = page.slice(page.indexOf("@media (max-width: 820px)"));
    expect(phone).toMatch(/\.hd-ahero-photo \.hd-kicker \{\s*min-height: 50px;\s*align-content: center;\s*line-height: 14px;/);
    expect(phone).toContain(".hd-published .ed-rel { display: none; }");
  });
});

describe("feature article: index policy", () => {
  const image = { id: "feature-entry", image: null } as unknown as Parameters<typeof editorialIndexShortfalls>[0];
  const expanded = { summaryJa: POINTS.join(""), summaryEn: "An English summary. It has two sentences.", verifierModel: "claude-opus-5-5" };

  it("asks a feature for a longer body instead of a separate analysis", () => {
    const short = editorialIndexShortfalls(image, { ...expanded, writer: "kairo", bodyJa: "あ".repeat(1100) });
    expect(short).toContain("short-body");
    expect(short).not.toContain("no-analysis");
    const long = editorialIndexShortfalls(image, { ...expanded, writer: "kairo", bodyJa: "あ".repeat(1300) });
    expect(long).not.toContain("short-body");
    expect(long).not.toContain("no-analysis");
  });

  it("still asks an older record for its analysis", () => {
    const legacy = editorialIndexShortfalls(image, { ...expanded, bodyJa: "あ".repeat(1300) });
    expect(legacy).toContain("no-analysis");
    expect(legacy).not.toContain("short-body");
  });
});

describe("AI writers: avatars", () => {
  const FILES = { fukamachi: "fukamachi-ren", kairo: "kairo-mina", machida: "machida-sou" } as const;

  it("ships a small file of each size for every writer", () => {
    for (const id of WRITER_IDS) {
      for (const [size, maxBytes] of [[320, 40_000], [96, 8_000]] as const) {
        const avatar = aiWriterAvatar(AI_WRITERS[id], size);
        expect(avatar.src).toBe(`/avatars/${FILES[id]}-${size}.webp`);
        const file = readFileSync(`web/public${avatar.src}`);
        // A WebP file (RIFF....WEBP), far below the 400-860 KB originals.
        expect(file.subarray(0, 4).toString("latin1")).toBe("RIFF");
        expect(file.subarray(8, 12).toString("latin1")).toBe("WEBP");
        expect(statSync(`web/public${avatar.src}`).size).toBeLessThan(maxBytes);
      }
    }
  });

  it("says in the alt text that the picture is an AI writer's avatar, an illustration", () => {
    expect(aiWriterAvatar(AI_WRITERS.fukamachi, 96)).toMatchObject({
      altJa: "AIライター「深町レン」のアバター（版画風のイラスト）",
      altEn: "Avatar of the AI writer Ren Fukamachi (woodcut print illustration)",
    });
    for (const id of WRITER_IDS) {
      const avatar = aiWriterAvatar(AI_WRITERS[id], 320);
      expect(avatar.altJa).toContain("AIライター");
      expect(avatar.altJa).toContain(AI_WRITERS[id].nameJa);
      expect(avatar.altJa).toContain("イラスト");
      expect(avatar.altEn).toContain("AI writer");
      expect(avatar.altEn).toContain("illustration");
      expect(`${avatar.altJa}${avatar.altEn}`).not.toMatch(/写真|photo|portrait/i);
    }
  });

  it("renders one image per language with its own alt text", () => {
    const component = readFileSync("web/src/components/WriterAvatar.astro", "utf8");
    expect(component).toMatch(/class="i18n-ja"\s+src=\{avatar\.src\}\s+alt=\{avatar\.altJa\}/);
    expect(component).toMatch(/class="i18n-en"\s+lang="en"\s+src=\{avatar\.src\}\s+alt=\{avatar\.altEn\}/);
    expect(component).toContain("data-writer-avatar={writer.id}");
  });
});

describe("AI writers: the writers' page", () => {
  const page = readFileSync("web/src/pages/writers.astro", "utf8");
  // Everything the page can say about a writer, in both languages.
  const profileText = (id: (typeof WRITER_IDS)[number]) => {
    const profile = AI_WRITER_PROFILES[id];
    return {
      ja: [profile.leadJa, ...profile.genresJa, profile.traitsJa, profile.styleJa, ...profile.themesJa, profile.schoolJa].join("\n"),
      en: [profile.leadEn, ...profile.genresEn, profile.traitsEn, profile.styleEn, ...profile.themesEn, profile.schoolEn].join("\n"),
    };
  };

  it("has a profile for every writer, complete in both languages", () => {
    expect(Object.keys(AI_WRITER_PROFILES)).toEqual(WRITER_IDS);
    for (const id of WRITER_IDS) {
      const profile = AI_WRITER_PROFILES[id];
      for (const text of [
        profile.leadJa, profile.leadEn, profile.traitsJa, profile.traitsEn,
        profile.styleJa, profile.styleEn, profile.schoolJa, profile.schoolEn,
      ]) {
        expect(text.trim().length).toBeGreaterThan(10);
      }
      for (const list of [profile.genresJa, profile.genresEn, profile.themesJa, profile.themesEn]) {
        expect(list.length).toBeGreaterThanOrEqual(3);
        expect(list.every((item) => item.trim().length > 0)).toBe(true);
      }
      expect(profile.genresEn.length).toBe(profile.genresJa.length);
      expect(profile.themesEn.length).toBe(profile.themesJa.length);
    }
  });

  it("keeps the profile in step with the writer's stance and voice", () => {
    // The tradition is the worker's stance, in the abstract ("〜に連なる型").
    expect(AI_WRITER_PROFILES.fukamachi.schoolJa).toContain("通史");
    expect(AI_WRITER_PROFILES.kairo.schoolJa).toContain("技術解説書");
    expect(AI_WRITER_PROFILES.machida.schoolJa).toContain("校閲");
    for (const id of WRITER_IDS) {
      expect(AI_WRITER_PROFILES[id].schoolJa).toMatch(/に連なる型$/);
      expect(WRITERS[id].stance).toContain("に連なる型");
    }
    // The written style is the one the prompt asks for.
    expect(WRITERS.fukamachi.voice[0]).toContain("常体");
    expect(AI_WRITER_PROFILES.fukamachi.styleJa).toContain("常体");
    expect(WRITERS.kairo.voice[0]).toContain("です・ます体");
    expect(AI_WRITER_PROFILES.kairo.styleJa).toContain("です・ます体");
    expect(WRITERS.machida.voice[0]).toContain("常体");
    expect(AI_WRITER_PROFILES.machida.styleJa).toContain("常体");
  });

  it("gives a writer no biography and names no real author or publication", () => {
    for (const id of WRITER_IDS) {
      const { ja, en } = profileText(id);
      // No career, no former employer, no first-hand experience.
      expect(ja).not.toMatch(/経歴|前職|出身|歴任|勤務|在籍|入社|卒業|年目|歳|受賞|経験し|体験し|使ってみ|取材し|インタビューし/);
      expect(en).not.toMatch(/\b(?:career|formerly|previously|worked at|years? of experience|graduated|born|award|interviewed|tested|tried)\b/i);
      // A tradition in the abstract: no "〜氏", no quoted title, no outlet.
      expect(ja).not.toMatch(/氏|さん|『|新聞|誌の|通信社/);
      expect(en).not.toMatch(/\b(?:Mr|Ms|Mrs|Dr)\.|Times|Journal|Magazine|Post\b/);
    }
  });

  it("shows avatar, name, genres, approach, style and themes of each writer", () => {
    expect(page).toContain("AI_WRITER_PROFILES[id]");
    expect(page).toContain("<article id={writer.id}");
    expect(page).toContain("<WriterAvatar writer={writer} size={320} display={112} />");
    expect(page).toContain("{writer.nameJa}");
    expect(page).toContain("{writer.nameEn}");
    for (const [fact, label, field] of [
      ["genres", "得意ジャンル", "profile.genresJa"],
      ["traits", "特徴", "profile.traitsJa"],
      ["style", "文体", "profile.styleJa"],
      ["themes", "よく書くテーマ", "profile.themesJa"],
      ["school", "書き方の型", "profile.schoolJa"],
    ]) {
      expect(page).toContain(`data-writer-fact="${fact}"`);
      expect(page).toContain(`<span class="i18n-ja">${label}</span>`);
      expect(page).toContain(field);
      expect(page).toContain(field.replace(/Ja$/, "En"));
    }
    // The role that was once beside the name is not on this page either.
    expect(page).not.toMatch(/roleJa|roleEn|AI編集部・|主筆/);
  });

  it("says the writers are AI, have no biography, and follow abstracted traditions", () => {
    // Every name carries the badge.
    expect(page).toMatch(/<span class="ai-badge" data-ai-badge>\s*<span class="i18n-ja">AI ライター<\/span>/);
    expect(page).toContain("data-writers-disclosure");
    for (const text of [
      "いずれも AI です",
      "実在の人物ではありません",
      "経歴や前職はなく",
      "写真ではなく、実在の人物に似せたものでもありません",
      "流派の型として抽象化して取り入れたものです",
      "実在の人物名や媒体名は、書き手の設定にも記事にも使っていません",
      "None of them is a real person",
      "not as an imitation of any one person",
      "No real person and no publication is named",
    ]) {
      expect(page).toContain(text);
    }
    expect(page).toContain('href="/editorial-policy/#ai-writers"');
  });

  it("is reachable: from a byline, from the menu, from the policy page, and from the sitemap", () => {
    expect(AI_WRITERS_PATH).toBe("/writers/");
    for (const id of WRITER_IDS) {
      expect(aiWriterProfilePath(AI_WRITERS[id])).toBe(`/writers/#${id}`);
    }
    expect(page).toContain("canonicalPath={AI_WRITERS_PATH}");
    expect(page).toContain('pageKey="writers"');
    const article = readFileSync("web/src/pages/e/[id].astro", "utf8");
    expect(article).toContain("href={aiWriterProfilePath(feature.writer)}");
    const portal = readFileSync("web/src/layouts/Portal.astro", "utf8");
    expect(portal).toMatch(/\{ href: "\/writers", key: "writers", label: "Writers", /);
    const policy = readFileSync("web/src/pages/editorial-policy.astro", "utf8");
    expect(policy).toContain('<a href="/writers/">AI ライター紹介</a>');
    expect(policy).toContain('<a href="/writers/">The AI writers</a>');
    expect(policy).not.toContain("AI編集部・主筆");
    expect(SITEMAP_STATIC_PATHS).toContain("/writers/");
  });
});
