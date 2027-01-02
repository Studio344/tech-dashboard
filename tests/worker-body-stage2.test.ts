/**
 * tests/worker-body-stage2.test.ts
 *
 * The body Queue consumer with editorial stage 2 (importance 3 only) and the
 * body-usage.v1 record (stage 0b). Every Claude call and the article page are
 * stubbed through global fetch; the stub answers by what the prompt asks for,
 * so a test also proves WHICH calls a delivery makes.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildArticleChatPrompt } from "../worker/src/article-chat.ts";
import {
  DEPLOYED_EDITORIAL_REVISION,
  type BodyCacheEntry,
} from "../worker/src/body-cache.ts";
import {
  buildBodyPromptEn,
  buildBodyPromptJa,
  type BodyJob,
  type BodyPromptEntry,
} from "../worker/src/body-generate.ts";
import { VERIFIER_SYSTEM_PROMPT } from "../worker/src/editorial-stage2.ts";
import { DEPLOYED_PUBLISHER_FINGERPRINT } from "../worker/src/publisher-contract.ts";
import bodyWorker from "../worker-body/src/index.ts";
import { BODY_USAGE_EVENT } from "../worker-body/src/usage-log.ts";

const WRITER = "claude-sonnet-5-5";
const VERIFIER = "claude-opus-5-5";

const entry: BodyPromptEntry & { id: string } = {
  id: "stage2-entry",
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

const ARTICLE_PARAGRAPHS = [
  "Cloudflare announced that GLM-5.2 is now available on Workers AI, its serverless inference platform, starting on June 27, 2026.",
  "The model can be called from a Worker through the existing AI binding, and no separate account or API key is required for developers.",
  "According to the announcement, the free tier includes 10000 neurons per day, and requests beyond that allowance are billed at the standard Workers AI rate.",
  "GLM-5.2 supports a context window of 128000 tokens and offers function calling, JSON mode, and streaming responses from the first day.",
  "Cloudflare says the model runs in more than 180 cities, so requests are served from a location close to the user who makes them.",
  "The walkthrough in the post shows how to create a Worker with Wrangler, add the AI binding to the configuration file, and send a first prompt.",
  "The company did not publish latency figures for GLM-5.2, and it did not say when fine-tuning support will be added to the platform.",
  "Developers who already use other models on Workers AI can switch by changing the model identifier in their code, the post explains.",
  "The announcement also notes that usage limits may change after the launch period, and that the pricing page will be updated when they do.",
  "Cloudflare recommends testing the model with small prompts first, because long prompts consume the daily free allowance much faster.",
];
const ARTICLE_HTML = `<html><body><article>${ARTICLE_PARAGRAPHS.map((p) => `<p>${p}</p>`).join("")}</article></body></html>`;
const SHORT_ARTICLE_HTML = `<html><body><article>${ARTICLE_PARAGRAPHS.slice(0, 3).map((p) => `<p>${p}</p>`).join("")}</article></body></html>`;

const FEATURE_POINTS = [
  "Cloudflare は GLM-5.2 を Workers AI で利用できるようにしたと発表しました。",
  "無料枠は 1 日あたり 10000 ニューロンで、超過分は標準料金で課金されます。",
  "レイテンシの数値とファインチューニングの対応時期は公表されていません。",
];

// The entry is a local-llm article, so the technical explainer writes it
// (です・ます体). Facts end with a source number; commentary has none and is
// worded as a view.
const FEATURE_JA = [
  "@@SUMMARY",
  ...FEATURE_POINTS,
  "@@BODY",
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
  "レイテンシの数値は公表されておらず、ファインチューニングへの対応時期も示されていません[1]。利用上限は提供開始後に変わる可能性があるとも説明されています[1]。応答速度が要件を満たすかどうかは、数値が示されるまで判断できないかもしれません。編集部としては、料金ページの更新と上限の変更を続けて確かめる必要があると考えます。開発者が既に他のモデルを使っている場合は、モデルの識別子を変えるだけで切り替えられると説明されています[1]。この点は、試す手間が小さいことを示す材料だと筆者は見ています。",
].join("\n");

/** The same article with every view reworded as a plain statement. */
const FEATURE_JA_VIEWS_AS_FACTS = FEATURE_JA
  .replaceAll("編集部としては、", "")
  .replaceAll("筆者は、", "")
  .replace("進め方だと見ています。", "進め方です。")
  .replace("手がかりになると考えます。", "手がかりになります。")
  .replace("つながるのではないでしょうか。", "つながります。")
  .replace("判断できないかもしれません。", "判断できません。")
  .replace("必要があると考えます。", "必要があります。")
  .replace("材料だと筆者は見ています。", "材料です。");

const STAGE2_EN = [
  "@@SUMMARY",
  "Cloudflare announced that GLM-5.2 is available on Workers AI. The model can be called from a Worker through the existing AI binding without a separate account or API key. The free tier includes 10000 neurons per day, and further requests are billed at the standard Workers AI rate.",
  "@@BODY",
  "## GLM-5.2 arrives",
  "",
  "Cloudflare announced that GLM-5.2 is available on Workers AI. The announcement says it can be called from a Worker through the existing AI binding.",
  "",
  "## Free tier and billing",
  "",
  "The free tier includes 10000 neurons per day, and requests beyond it are billed at the standard rate. The model supports a context window of 128000 tokens, function calling and streaming.",
  "",
  "## What was not published",
  "",
  "The company did not publish latency figures. It also did not say when fine-tuning support will be added.",
].join("\n");

const STANDARD_JA = "GLM-5.2をCloudflare Workers AIで試す手順を記事に沿って説明する。".repeat(8);
const STANDARD_EN = "The article walks through running GLM-5.2 on Cloudflare Workers AI. ".repeat(8);
const CHAT = Array.from({ length: 6 }, (_, index) => ({
  s: index % 2 === 0 ? ("a" as const) : ("b" as const),
  ja: index % 2 === 0 ? "ポコ、GLM-5.2の記事はどう読むの？" : "TECHガイドは記事の情報だけを説明する。",
  en: index % 2 === 0 ? "Poko asks what the GLM-5.2 article says." : "TECH Guide explains only the article.",
}));

const RELATED = [{
  id: "past-1",
  title: "Workers AI に新しいモデルが追加",
  summaryJa: "Cloudflare が Workers AI の対応モデルを拡充した。",
  summaryEn: "Cloudflare expanded the models available on Workers AI.",
  publishedAt: "2026-05-01T00:00:00.000Z",
}];

type CallKind =
  | "feature-ja" | "stage2-body-en" | "stage2-verify"
  | "body-ja" | "body-en" | "chat";

const FEATURE_COUNT_KEY = /^body\.feature-count\.v1:\d{4}-\d{2}$/;
const OUTCOME_KEY = "body.feature-outcomes.v1";

interface Scenario {
  /** undefined: a normal page. null: HTTP 404. */
  articleHtml?: string | null;
  /** Answers by call kind; a function gets the prompt. An Error is thrown as a network failure. */
  answers?: Partial<Record<CallKind, string | Error | ((prompt: string) => string)>>;
  env?: Record<string, string>;
  job?: Partial<BodyJob>;
  attempts?: number;
  /** What KV holds as this month's count of feature attempts; an Error makes the read fail. */
  featureCount?: string | Error;
  /** What KV holds as the feature-outcome record; an Error makes the read fail. */
  outcomeRecord?: unknown;
  /** Makes the write of the feature-outcome record fail. */
  outcomeWriteError?: Error;
}

/** A verifier answer for the prompt: every sentence examined, the given sections flagged. */
function verifierAnswer(
  prompt: string,
  options: { flagSections?: string[]; focusSupported?: boolean } = {},
): string {
  const sentences = [...prompt.matchAll(/^\[(\d+)\|([a-z-]+)\] /gm)].map((m) => ({ n: Number(m[1]), section: m[2]! }));
  const focus = [...prompt.matchAll(/^F(\d+): /gm)].map((m) => Number(m[1]));
  return JSON.stringify({
    checked: sentences.length,
    unsupported: sentences
      .filter((s) => (options.flagSections ?? []).includes(s.section))
      .slice(0, 1)
      .map((s) => ({ n: s.n, reason: "not in the source" })),
    focus: focus.map((f) => ({ f, supported: options.focusSupported ?? true })),
  });
}

function classify(system: string, prompt: string): CallKind {
  if (system === VERIFIER_SYSTEM_PROMPT) return "stage2-verify";
  if (prompt.includes("@@SUMMARY")) {
    if (prompt.startsWith("You are a professional technology editor")) return "stage2-body-en";
    // The only Japanese stage-2 call is the signed article; a prompt of the
    // retired body or analysis calls would not carry a byline.
    if (prompt.includes("AI編集部の書き手")) return "feature-ja";
  }
  if (prompt === buildBodyPromptJa(entry)) return "body-ja";
  if (prompt === buildBodyPromptEn(entry)) return "body-en";
  if (prompt === buildArticleChatPrompt(entry)) return "chat";
  throw new Error("unexpected prompt");
}

async function deliver(scenario: Scenario = {}) {
  const ack = vi.fn();
  const retry = vi.fn();
  const put = vi.fn(async (key: string, _value: string, _options?: { expirationTtl?: number }) => {
    if (key === OUTCOME_KEY && scenario.outcomeWriteError) throw scenario.outcomeWriteError;
  });
  const get = vi.fn(async (key: string) => {
    if (key === OUTCOME_KEY) {
      if (scenario.outcomeRecord instanceof Error) throw scenario.outcomeRecord;
      return scenario.outcomeRecord ?? null;
    }
    if (!FEATURE_COUNT_KEY.test(key)) return null;
    if (scenario.featureCount instanceof Error) throw scenario.featureCount;
    return scenario.featureCount ?? null;
  });
  const calls: { kind: CallKind; model: string; prompt: string; effort: string; maxTokens: number }[] = [];
  const pageFetches: string[] = [];
  const defaults: Record<CallKind, string | ((prompt: string) => string)> = {
    "feature-ja": FEATURE_JA,
    "stage2-body-en": STAGE2_EN,
    "stage2-verify": (prompt) => verifierAnswer(prompt),
    "body-ja": STANDARD_JA,
    "body-en": STANDARD_EN,
    chat: JSON.stringify(CHAT),
  };
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (!url.includes("api.anthropic.com")) {
      pageFetches.push(url);
      if (scenario.articleHtml === null) return new Response("not found", { status: 404 });
      return new Response(scenario.articleHtml ?? ARTICLE_HTML, {
        status: 200,
        headers: { "content-type": "text/html; charset=utf-8" },
      });
    }
    const body = JSON.parse(String(init?.body)) as {
      model: string;
      system: string;
      messages: { content: string }[];
      output_config: { effort: string };
      max_tokens: number;
    };
    const prompt = body.messages[0]!.content;
    const kind = classify(body.system, prompt);
    calls.push({ kind, model: body.model, prompt, effort: body.output_config.effort, maxTokens: body.max_tokens });
    const answer = scenario.answers?.[kind] ?? defaults[kind];
    if (answer instanceof Error) throw answer;
    return Response.json({
      id: "msg_test",
      type: "message",
      role: "assistant",
      model: body.model,
      content: [{ type: "text", text: typeof answer === "function" ? answer(prompt) : answer, citations: null }],
      stop_reason: "end_turn",
      stop_sequence: null,
      usage: { input_tokens: 1000, output_tokens: 200 },
    });
  });
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  vi.stubGlobal("fetch", fetchMock);
  try {
    await bodyWorker.queue!(
      {
        messages: [{
          body: {
            url: entry.url,
            publisherContractFingerprint: DEPLOYED_PUBLISHER_FINGERPRINT,
            entry,
            editorial: { stage: 2, related: RELATED },
            ...scenario.job,
          },
          attempts: scenario.attempts ?? 1,
          ack,
          retry,
        }],
      } as unknown as MessageBatch<BodyJob>,
      {
        SUMMARY_CACHE: { get, put, delete: async () => {} } as unknown as KVNamespace,
        ANTHROPIC_API_KEY: "sk-ant-test",
        BODY_MODEL: WRITER,
        BODY_EDITORIAL_STAGE2: "1",
        BODY_VERIFY_MODEL: VERIFIER,
        ...scenario.env,
      },
      {} as ExecutionContext,
    );
    const writes = put.mock.calls
      .filter(([key]) => key.startsWith("b:"))
      .map(([, value]) => JSON.parse(value) as BodyCacheEntry);
    const records = log.mock.calls
      .map(([value]) => value as Record<string, unknown>)
      .filter((value) => value && typeof value === "object" && value.event === BODY_USAGE_EVENT);
    return {
      ack,
      retry,
      calls,
      kinds: calls.map((call) => call.kind),
      pageFetches,
      writes,
      /** Writes of this month's count of feature attempts: [value, ttl]. */
      featureCountWrites: put.mock.calls
        .filter(([key]) => FEATURE_COUNT_KEY.test(key))
        .map(([, value, options]) => [value, options?.expirationTtl] as const),
      /** Reads and writes of the feature-outcome record: the written lines and the TTL. */
      outcomeReads: get.mock.calls.filter(([key]) => key === OUTCOME_KEY).length,
      outcomeWrites: put.mock.calls
        .filter(([key]) => key === OUTCOME_KEY)
        .map(([, value, options]) => ({
          recent: (JSON.parse(value) as { recent: { url: string; status: string; reason?: string; at: string }[] }).recent,
          ttl: options?.expirationTtl,
        })),
      record: records[0] as {
        event: string; url: string; entryId: string; source: string; delivery: number; outcome: string;
        stage2: { status: string; reason?: string; writer?: string; fullTextChars?: number; sentences?: number; flagged?: number; divergence?: { tokenOnly: number; verifierOnly: number } };
        callCount: number; totalTokens: number; unstoredTokens: number;
        calls: { kind: string; model: string; result: string; reasons: string[]; usage: unknown }[];
      },
      recordCount: records.length,
    };
  } finally {
    vi.unstubAllGlobals();
    warn.mockRestore();
    log.mockRestore();
  }
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("editorial stage 2 in the body consumer (importance-3 jobs)", () => {
  it("writes a signed feature article and the English text from the full text and has another model check every sentence", async () => {
    const result = await deliver();
    expect(result.ack).toHaveBeenCalledOnce();
    expect(result.retry).not.toHaveBeenCalled();
    expect(result.pageFetches).toEqual([entry.url]);
    // Three stage-2 calls, no more: the article, the English text, the check.
    expect(result.kinds).toEqual(["feature-ja", "stage2-body-en", "stage2-verify", "chat"]);
    // Every call is capped by BODY_MAX_TOKENS (thinking included).
    expect(result.calls.every((call) => call.maxTokens === 16_000)).toBe(true);

    // The writing calls use the body model; the check uses the other model,
    // its own system prompt, and shares no call with the writers.
    const verify = result.calls.find((call) => call.kind === "stage2-verify")!;
    expect(verify.model).toBe(VERIFIER);
    expect(verify.effort).toBe("medium");
    expect(result.calls.filter((call) => call.kind !== "stage2-verify").every((call) => call.model === WRITER)).toBe(true);
    // The material is the full text, not the 900-char excerpt.
    for (const call of result.calls.filter((c) => c.kind.startsWith("stage2"))) {
      expect(call.prompt).toContain(ARTICLE_PARAGRAPHS[9]);
    }
    // Every sentence of all four sections is in front of the verifier, the
    // commentary included, each with its source number where it has one.
    const sections = new Set([...verify.prompt.matchAll(/^\[\d+\|([a-z-]+)\] /gm)].map((m) => m[1]));
    expect(sections).toEqual(new Set(["feature-summary-ja", "feature-ja", "summary-en", "body-en"]));
    expect(verify.prompt).toMatch(/^\[\d+\|feature-ja\] 編集部としては、新しい手続きを増やさずに/m);
    expect(verify.prompt).toMatch(/^\[\d+\|feature-ja\] .+以前から拡充されてきました\[2\]。$/m);
    expect(verify.prompt).toContain(`[2] (2026-05-01) ${RELATED[0]!.title}`);
    expect(verify.prompt).toContain(RELATED[0]!.summaryEn);
    // The writing prompt names the writer; the model does not choose one.
    const feature = result.calls.find((call) => call.kind === "feature-ja")!;
    expect(feature.prompt).toContain("回路ミナ");
    expect(feature.prompt).not.toMatch(/深町レン|待田ソウ/);

    expect(result.writes).toHaveLength(1);
    const stored = result.writes[0]!;
    expect(stored.model).toBe(WRITER);
    expect(stored.verifierModel).toBe(VERIFIER);
    expect(stored.editorialRevision).toBe(DEPLOYED_EDITORIAL_REVISION);
    expect(stored.writer).toBe("kairo");
    expect(stored.sourceRelatedIds).toEqual(["past-1"]);
    expect(stored.bodyJa).toContain("## 無料枠と料金の仕組み");
    expect(stored.bodyJa).not.toContain("@@");
    expect(stored.bodyEn).toContain("## Free tier and billing");
    // The three points, one sentence each, stored as one paragraph.
    expect(stored.summaryJa).toBe(FEATURE_POINTS.join(""));
    expect(stored.summaryEn).toContain("10000 neurons");
    // Commentary is part of the article: sourced facts and the writer's view
    // stand in the same text, and no separate analysis is stored.
    expect(stored.bodyJa).toContain("発表しました[1]。");
    expect(stored.bodyJa).toContain("編集部としては、新しい手続きを増やさずに");
    expect(stored.analysisJa).toBeUndefined();
    expect(stored.analysisEn).toBeUndefined();
    expect(stored.analysisRelatedIds).toBeUndefined();
    expect(stored.chat).toHaveLength(6);
    // One feature slot of the month was taken, before the first call.
    expect(result.featureCountWrites).toEqual([["1", 40 * 86_400]]);

    expect(result.record.stage2.status).toBe("applied");
    expect(result.record.stage2.writer).toBe("kairo");
    expect(result.record.stage2.reason).toBeUndefined();
    expect(result.record.stage2.fullTextChars).toBeGreaterThanOrEqual(1200);
    expect(result.record.stage2.sentences).toBe(sections.size > 0 ? [...verify.prompt.matchAll(/^\[\d+\|/gm)].length : 0);
    expect(result.record.stage2.flagged).toBe(0);
    expect(result.record.stage2.divergence).toEqual({ tokenOnly: 0, verifierOnly: 0 });
  });

  // A true fact without its number used to send the whole article back.
  const WITHOUT_NUMBER = FEATURE_JA.replace("と発表しました[1]。Worker", "と発表しました。Worker");
  const uncitedAnswer = (source: number, flag = false) => (prompt: string) => {
    const n = Number(/^\[(\d+)\|feature-ja\] Cloudflare は GLM-5\.2 を/m.exec(prompt)![1]);
    return JSON.stringify({
      ...JSON.parse(verifierAnswer(prompt)),
      ...(flag ? { unsupported: [{ n, reason: "not in the source" }] } : {}),
      uncited: [{ n, source }],
    });
  };

  it("adds the source number the verifier names to a fact that only lacks it, at no extra call", async () => {
    const result = await deliver({
      answers: { "feature-ja": WITHOUT_NUMBER, "stage2-verify": uncitedAnswer(1) },
    });
    expect(result.kinds).toEqual(["feature-ja", "stage2-body-en", "stage2-verify", "chat"]);
    const stored = result.writes[0]!;
    expect(stored.writer).toBe("kairo");
    expect(stored.bodyJa).toBe(FEATURE_JA.split("@@BODY\n")[1]);
    expect(result.record.stage2).toMatchObject({ status: "applied", flagged: 0, sourceNumbersAdded: 1 });
    expect(result.outcomeWrites[0]!.recent[0]).toMatchObject({ status: "applied", sourceNumbersAdded: 1 });
  });

  it.each([
    ["the verifier also finds it unsupported", uncitedAnswer(1, true), "verification-rejected", "view-ja:verifier"],
    ["the named source does not hold its names", uncitedAnswer(2), "verification-rejected", "view-ja:source"],
    ["the named source does not exist", uncitedAnswer(9), "verification-unreadable", undefined],
  ])("still falls back when %s", async (_name, verify, reason, code) => {
    const result = await deliver({ answers: { "feature-ja": WITHOUT_NUMBER, "stage2-verify": verify } });
    expect(result.writes[0]!.bodyJa).toBe(STANDARD_JA.trim());
    expect(result.writes[0]!.writer).toBeUndefined();
    expect(result.record.stage2).toMatchObject({ status: "fallback", reason });
    expect(result.outcomeWrites[0]!.recent[0]).toMatchObject({
      reason, ...(code ? { details: [{ code }] } : {}),
    });
  });

  it.each([
    ["a sentence of the article, commentary included", "feature-ja"],
    ["one of the three points", "feature-summary-ja"],
    ["a sentence of the English body", "body-en"],
  ])("falls back to the standard format when the verifier flags %s", async (_name, section) => {
    const result = await deliver({
      answers: { "stage2-verify": (prompt) => verifierAnswer(prompt, { flagSections: [section] }) },
    });
    expect(result.ack).toHaveBeenCalledOnce();
    expect(result.kinds).toEqual([
      "feature-ja", "stage2-body-en", "stage2-verify", "body-ja", "body-en", "chat",
    ]);
    // Nothing of the feature article is published: no text, no byline, no
    // source list, no sign that it was ever checked.
    const stored = result.writes[0]!;
    expect(stored.bodyJa).toBe(STANDARD_JA.trim());
    expect(stored.bodyEn).toBe(STANDARD_EN.trim());
    expect(Object.keys(stored).sort()).toEqual(
      ["articleChatRevision", "bodyEn", "bodyJa", "cachedAt", "chat", "model", "publisherContractFingerprint"],
    );
    expect(result.record.stage2).toMatchObject({
      status: "fallback", reason: "verification-rejected", flagged: 1, writer: "kairo",
    });
    expect(result.record.stage2.divergence).toEqual({ tokenOnly: 0, verifierOnly: 1 });
    // The stage-2 answers were paid for and not stored.
    const stage2Calls = result.record.calls.filter((call) => /^(feature|stage2)/.test(call.kind));
    expect(stage2Calls.map((call) => [call.kind, call.result, call.reasons])).toEqual([
      ["feature-ja", "rejected", ["stage2:verification-rejected"]],
      ["stage2-body-en", "rejected", ["stage2:verification-rejected"]],
      ["stage2-verify", "rejected", ["stage2:verification-rejected"]],
    ]);
    expect(result.record.calls.filter((call) => !/^(feature|stage2)/.test(call.kind)).map((call) => call.result))
      .toEqual(["stored", "stored", "stored"]);
    expect(result.record.unstoredTokens).toBe(3 * 1200);
    expect(result.record.totalTokens).toBe(6 * 1200);
  });

  it.each([
    ["claims first-hand experience", FEATURE_JA.replace("筆者は、この注意書きが", "手元で試してみたところ、筆者は、この注意書きが"), "experience-claim"],
    ["cites a source number that does not exist", FEATURE_JA.replace("拡充されてきました[2]", "拡充されてきました[3]"), "citation-out-of-range"],
    ["carries no source numbers", FEATURE_JA.replace(/\[\d\]/g, ""), "citations-missing"],
    ["has no sentence worded as the writer's view", FEATURE_JA_VIEWS_AS_FACTS, "no-commentary"],
    ["lists its points as fewer than three sentences", FEATURE_JA.replace(`${FEATURE_POINTS[2]}\n`, ""), "summary-points"],
    ["splits the text into list items", FEATURE_JA.replace("無料枠は 1 日あたり 10000 ニューロンで、超過分は Workers AI", "- 無料枠は 1 日あたり 10000 ニューロンで、超過分は Workers AI"), "list-markup"],
    ["is far shorter than its band", FEATURE_JA.split("\n").slice(0, 8).join("\n"), "body-length"],
    // 26 characters x 190 = 4,940 on top of the fixture: over the 5,000 limit.
    ["is longer than 5,000 characters", FEATURE_JA + "編集部としては、この点を続けて確かめたいと考えます。".repeat(190), "body-length"],
    ["lacks its markers", STANDARD_JA, "markers"],
  ])("rejects an article that %s before any further call is paid for", async (_name, answer, reason) => {
    const result = await deliver({ answers: { "feature-ja": answer } });
    expect(result.ack).toHaveBeenCalledOnce();
    // Neither the English text nor the verifier is called for it.
    expect(result.kinds).toEqual(["feature-ja", "body-ja", "body-en", "chat"]);
    expect(result.record.stage2).toMatchObject({ status: "fallback", reason: `unusable-feature-ja:${reason}`, writer: "kairo" });
    expect(result.writes[0]!.bodyJa).toBe(STANDARD_JA.trim());
    expect(result.writes[0]!.writer).toBeUndefined();
    expect(result.writes[0]!.editorialRevision).toBeUndefined();
  });

  it("makes a name the full text lacks a focus item, and falls back when the verifier rules it unsupported", async () => {
    const withName = STAGE2_EN.replace("is available on Workers AI. The announcement says", "is available on Workers AI and Vertex AI. The announcement says");
    const rejected = await deliver({
      answers: {
        "stage2-body-en": withName,
        "stage2-verify": (prompt) => verifierAnswer(prompt, { focusSupported: false }),
      },
    });
    const verify = rejected.calls.find((call) => call.kind === "stage2-verify")!;
    expect(verify.prompt).toMatch(/^F1: "Vertex" in sentence \d+$/m);
    expect(rejected.record.stage2).toMatchObject({ status: "fallback", reason: "verification-rejected", flagged: 1 });
    expect(rejected.writes[0]!.summaryJa).toBeUndefined();

    // A focus item is not a verdict: when the verifier finds it supported the
    // text is kept, and the disagreement is only counted.
    const kept = await deliver({ answers: { "stage2-body-en": withName } });
    expect(kept.record.stage2.status).toBe("applied");
    expect(kept.record.stage2.divergence).toEqual({ tokenOnly: 1, verifierOnly: 0 });
  });

  it.each([
    ["not JSON", "All sentences look supported."],
    ["a count that does not cover every sentence", JSON.stringify({ checked: 3, unsupported: [], focus: [] })],
  ])("does not treat an unreadable verification (%s) as a pass", async (_name, answer) => {
    const result = await deliver({ answers: { "stage2-verify": answer } });
    expect(result.kinds.slice(-3)).toEqual(["body-ja", "body-en", "chat"]);
    expect(result.writes[0]!.summaryJa).toBeUndefined();
    expect(result.writes[0]!.editorialRevision).toBeUndefined();
    expect(result.record.stage2).toMatchObject({ status: "fallback", reason: "verification-unreadable" });
  });

  it("falls back when the verifier call fails", async () => {
    const result = await deliver({ answers: { "stage2-verify": new Error("connection reset") } });
    expect(result.ack).toHaveBeenCalledOnce();
    expect(result.writes[0]!.bodyJa).toBe(STANDARD_JA.trim());
    expect(result.record.stage2.status).toBe("fallback");
    expect(result.record.stage2.reason).toMatch(/^verification-failed:/);
  });

  it.each([
    ["the page cannot be read", null, "full-text-unavailable"],
    ["the full text is short", SHORT_ARTICLE_HTML, "full-text-short"],
  ])("keeps the current format when %s, without any stage-2 call", async (_name, articleHtml, reason) => {
    const result = await deliver({ articleHtml });
    expect(result.ack).toHaveBeenCalledOnce();
    expect(result.kinds).toEqual(["body-ja", "body-en", "chat"]);
    expect(result.writes[0]!.bodyJa).toBe(STANDARD_JA.trim());
    expect(result.writes[0]!.summaryJa).toBeUndefined();
    expect(result.record.stage2).toMatchObject({ status: "fallback", reason });
  });

  it("falls back when a stage-2 body answer lacks its markers", async () => {
    const result = await deliver({ answers: { "stage2-body-en": STANDARD_EN } });
    expect(result.kinds).toEqual(["feature-ja", "stage2-body-en", "body-ja", "body-en", "chat"]);
    expect(result.record.stage2).toMatchObject({ status: "fallback", reason: "unusable-stage2-body-en" });
    expect(result.writes[0]!.editorialRevision).toBeUndefined();
    expect(result.writes[0]!.writer).toBeUndefined();
  });

  it("falls back when the article call fails, and still owes the article a body", async () => {
    const result = await deliver({ answers: { "feature-ja": new Error("connection reset") } });
    expect(result.ack).toHaveBeenCalledOnce();
    expect(result.kinds).toEqual(["feature-ja", "body-ja", "body-en", "chat"]);
    expect(result.writes[0]!.bodyJa).toBe(STANDARD_JA.trim());
    expect(result.record.stage2.reason).toMatch(/^call-failed:/);
  });
});

describe("the monthly ceiling of feature articles (cost control)", () => {
  it("counts an attempt from the count KV holds, and keeps the counter past the month's end", async () => {
    const result = await deliver({ featureCount: "41" });
    expect(result.record.stage2.status).toBe("applied");
    expect(result.featureCountWrites).toEqual([["42", 40 * 86_400]]);
  });

  it("counts an attempt that is rejected as well: it was paid for", async () => {
    const result = await deliver({
      answers: { "stage2-verify": (prompt) => verifierAnswer(prompt, { flagSections: ["feature-ja"] }) },
    });
    expect(result.record.stage2.status).toBe("fallback");
    expect(result.featureCountWrites).toEqual([["1", 40 * 86_400]]);
  });

  it("takes no slot when the full text cannot be used, since nothing is paid for then", async () => {
    const result = await deliver({ articleHtml: null });
    expect(result.featureCountWrites).toEqual([]);
  });

  it.each([
    ["the month's count has reached the default of 60", { featureCount: "60" }],
    ["the count has reached a lower BODY_FEATURE_MONTHLY_CAP", { featureCount: "5", env: { BODY_FEATURE_MONTHLY_CAP: "5" } }],
    ["BODY_FEATURE_MONTHLY_CAP is 0 (no feature articles at all)", { env: { BODY_FEATURE_MONTHLY_CAP: "0" } }],
    ["the stored count is not a number", { featureCount: "many" }],
  ])("gives the standard format without a stage-2 call when %s", async (_name, scenario) => {
    const result = await deliver(scenario);
    expect(result.ack).toHaveBeenCalledOnce();
    expect(result.kinds).toEqual(["body-ja", "body-en", "chat"]);
    expect(result.featureCountWrites).toEqual([]);
    expect(result.writes[0]!.bodyJa).toBe(STANDARD_JA.trim());
    expect(result.writes[0]!.writer).toBeUndefined();
    expect(result.record.stage2).toMatchObject({ status: "fallback", reason: "feature-monthly-cap" });
  });

  it("does not treat an unreadable counter as a free pass", async () => {
    const result = await deliver({ featureCount: new Error("KV unavailable") });
    expect(result.ack).toHaveBeenCalledOnce();
    expect(result.kinds).toEqual(["body-ja", "body-en", "chat"]);
    expect(result.record.stage2).toMatchObject({ status: "fallback", reason: "feature-budget-unavailable" });
  });

  it.each(["-1", "1.5", "sixty"])("refuses a BODY_FEATURE_MONTHLY_CAP of %s as it does any other typo", async (cap) => {
    const result = await deliver({ env: { BODY_FEATURE_MONTHLY_CAP: cap } });
    expect(result.kinds).toEqual([]);
    expect(result.ack).not.toHaveBeenCalled();
    expect(result.retry).toHaveBeenCalledOnce();
  });
});

describe("editorial stage 2 is not run when it must not be", () => {
  it("leaves a job without the request (importance 2 and below, chat repair) exactly as before", async () => {
    const result = await deliver({ job: { editorial: undefined } });
    expect(result.pageFetches).toEqual([]);
    expect(result.kinds).toEqual(["body-ja", "body-en", "chat"]);
    expect(result.calls.every((call) => call.model === WRITER)).toBe(true);
    const stored = result.writes[0]!;
    expect(Object.keys(stored).sort()).toEqual(
      ["articleChatRevision", "bodyEn", "bodyJa", "cachedAt", "chat", "model", "publisherContractFingerprint"],
    );
    expect(result.record.stage2).toEqual({ status: "skipped", reason: "not-requested" });
  });

  it("is off unless BODY_EDITORIAL_STAGE2 is 1, and then needs no verifier model", async () => {
    const result = await deliver({ env: { BODY_EDITORIAL_STAGE2: "0", BODY_VERIFY_MODEL: "" } });
    expect(result.ack).toHaveBeenCalledOnce();
    expect(result.pageFetches).toEqual([]);
    expect(result.kinds).toEqual(["body-ja", "body-en", "chat"]);
    expect(result.record.stage2).toEqual({ status: "skipped", reason: "disabled" });
  });

  it("is not repeated on a redelivery, so a failing article cannot multiply its cost", async () => {
    const result = await deliver({ attempts: 2 });
    expect(result.pageFetches).toEqual([]);
    expect(result.kinds).toEqual(["body-ja", "body-en", "chat"]);
    expect(result.record.delivery).toBe(2);
    expect(result.record.stage2).toEqual({ status: "skipped", reason: "redelivery" });
  });

  it("is not run for a job enqueued by another build of the publisher", async () => {
    const result = await deliver({ job: { publisherContractFingerprint: `sha256:${"e".repeat(64)}` } });
    expect(result.pageFetches).toEqual([]);
    expect(result.kinds).toEqual(["body-ja", "body-en"]);
    expect(result.writes[0]!.editorialRevision).toBeUndefined();
    expect(result.record.stage2).toEqual({ status: "skipped", reason: "job-fingerprint-mismatch" });
  });

  it("ignores a malformed request block", async () => {
    const result = await deliver({ job: { editorial: { stage: 3, related: [] } as never } });
    expect(result.kinds).toEqual(["body-ja", "body-en", "chat"]);
    expect(result.record.stage2).toEqual({ status: "skipped", reason: "not-requested" });
  });

  it.each([
    ["the verifier model is the writing model", { BODY_VERIFY_MODEL: WRITER }],
    ["the verifier model is one of the writing fallbacks", { BODY_MODEL_FALLBACKS: VERIFIER }],
    ["no verifier model is set", { BODY_VERIFY_MODEL: "" }],
  ])("refuses to run at all when %s: the check would not be independent", async (_name, env) => {
    const result = await deliver({ env });
    expect(result.kinds).toEqual([]);
    expect(result.ack).not.toHaveBeenCalled();
    expect(result.retry).toHaveBeenCalledOnce();
    expect(result.writes).toEqual([]);
  });

  it("reports the stage-2 settings, or the configuration error, on /health", async () => {
    const kv = { get: async () => null } as unknown as KVNamespace;
    const on = await bodyWorker.fetch!(
      new Request("https://body.example/health") as never,
      { SUMMARY_CACHE: kv, ANTHROPIC_API_KEY: "k", BODY_MODEL: WRITER, BODY_EDITORIAL_STAGE2: "1", BODY_VERIFY_MODEL: VERIFIER },
      {} as ExecutionContext,
    );
    expect(on.status).toBe(200);
    expect(((await on.json()) as { editorialStage2: unknown }).editorialStage2).toEqual({
      verifyModel: VERIFIER,
      verifyEffort: "medium",
      monthlyCap: 60,
      revision: DEPLOYED_EDITORIAL_REVISION,
    });

    const off = await bodyWorker.fetch!(
      new Request("https://body.example/health") as never,
      { SUMMARY_CACHE: kv, ANTHROPIC_API_KEY: "k", BODY_MODEL: WRITER },
      {} as ExecutionContext,
    );
    expect(((await off.json()) as { editorialStage2: unknown }).editorialStage2).toBeNull();

    const broken = await bodyWorker.fetch!(
      new Request("https://body.example/health") as never,
      { SUMMARY_CACHE: kv, ANTHROPIC_API_KEY: "k", BODY_MODEL: WRITER, BODY_EDITORIAL_STAGE2: "1", BODY_VERIFY_MODEL: WRITER },
      {} as ExecutionContext,
    );
    expect(broken.status).toBe(503);
    expect(((await broken.json()) as { configError: string }).configError).toContain("different model");
  });
});

// Why an importance-3 article got the standard format was in Workers Logs
// only. The consumer now keeps one line per article in KV
// (worker/src/feature-outcomes.ts), and /health counts the lines per reason.
describe("the feature-outcome record of the body consumer", () => {
  const line = (result: Awaited<ReturnType<typeof deliver>>) => {
    expect(result.outcomeWrites).toHaveLength(1);
    expect(result.outcomeWrites[0]!.ttl).toBe(8 * 86_400);
    expect(result.outcomeWrites[0]!.recent).toHaveLength(1);
    const { at, ...rest } = result.outcomeWrites[0]!.recent[0]!;
    expect(Number.isFinite(Date.parse(at))).toBe(true);
    return rest;
  };

  it("records an applied feature article", async () => {
    expect(line(await deliver())).toEqual({ url: entry.url, status: "applied" });
  });

  it.each<[string, Scenario, string]>([
    ["the page cannot be read", { articleHtml: null }, "full-text-unavailable"],
    ["the month's ceiling is reached", { featureCount: "60" }, "feature-monthly-cap"],
    ["the counter cannot be read", { featureCount: new Error("KV unavailable") }, "feature-budget-unavailable"],
    ["the article breaks a rule of the format", { answers: { "feature-ja": STANDARD_JA } }, "unusable-feature-ja:markers"],
    ["the English text is unusable", { answers: { "stage2-body-en": STANDARD_EN } }, "unusable-stage2-body-en"],
    ["the check cannot be read", { answers: { "stage2-verify": "All sentences look supported." } }, "verification-unreadable"],
  ])("records the reason of the fallback when %s", async (_name, scenario, reason) => {
    const result = await deliver(scenario);
    // The line says what the usage record says: one reason, from one place.
    expect(result.record.stage2).toMatchObject({ status: "fallback", reason });
    expect(line(result)).toEqual({ url: entry.url, status: "fallback", reason });
  });

  // `full-text-short` alone cannot tell a page just under the threshold from
  // one that could not be read as prose. The line says how short it was; the
  // length is measured before any call, so the record costs nothing.
  it("records how short the full text was when it is too short", async () => {
    const result = await deliver({ articleHtml: SHORT_ARTICLE_HTML });
    const { fullTextChars } = result.record.stage2;
    expect(fullTextChars).toBeGreaterThanOrEqual(300);
    expect(fullTextChars).toBeLessThan(600);
    expect(result.record.stage2).toMatchObject({ status: "fallback", reason: "full-text-short" });
    expect(line(result)).toEqual({
      url: entry.url,
      status: "fallback",
      reason: "full-text-short",
      details: [{ code: "chars-300-599", text: String(fullTextChars) }],
    });
    expect(result.kinds).toEqual(["body-ja", "body-en", "chat"]);
  });

  // `verification-rejected` alone cannot tell a correct rejection from a false
  // alarm. The line says which sentence, who objected and why, at no extra call.
  it.each([
    ["a sourced fact", "feature-ja", "fact-ja:verifier"],
    ["one of the points", "feature-summary-ja", "point-ja:verifier"],
    ["a sentence of the English body", "body-en", "text-en:verifier"],
  ])("records the sentence and the reason when the independent check rejects %s", async (_name, section, code) => {
    const result = await deliver({
      answers: { "stage2-verify": (prompt) => verifierAnswer(prompt, { flagSections: [section] }) },
    });
    const verify = result.calls.find((call) => call.kind === "stage2-verify")!;
    expect(result.calls.filter((call) => call.kind === "stage2-verify")).toHaveLength(1);
    const text = new RegExp(`^\\[\\d+\\|${section}\\] (.+)$`, "m").exec(verify.prompt)![1];
    expect(line(result)).toEqual({
      url: entry.url,
      status: "fallback",
      reason: "verification-rejected",
      details: [{ code, text, note: "not in the source" }],
    });
  });

  it("tells a rejected view apart, and a name both checks missed in the source", async () => {
    const view = await deliver({
      answers: {
        "stage2-verify": (prompt) => {
          const n = Number(/^\[(\d+)\|feature-ja\] 編集部としては/m.exec(prompt)![1]);
          return JSON.stringify({ ...JSON.parse(verifierAnswer(prompt)), unsupported: [{ n }] });
        },
      },
    });
    // The verifier gave no reason: none is made up.
    expect(line(view)).toMatchObject({ details: [{ code: "view-ja:verifier" }] });
    expect(view.outcomeWrites[0]!.recent[0]).not.toHaveProperty("details.0.note");

    const name = await deliver({
      answers: {
        "stage2-body-en": STAGE2_EN.replace("is available on Workers AI. The announcement says", "is available on Workers AI and Vertex AI. The announcement says"),
        "stage2-verify": (prompt) => verifierAnswer(prompt, { focusSupported: false }),
      },
    });
    expect(line(name)).toMatchObject({ reason: "verification-rejected", details: [{ code: "text-en:token" }] });
  });

  it("records what was wrong with the points of an article", async () => {
    const result = await deliver({
      answers: { "feature-ja": FEATURE_JA.replace(FEATURE_POINTS[1]!, "無料枠は 1 日あたり 10000 ニューロン") },
    });
    expect(line(result)).toEqual({
      url: entry.url,
      status: "fallback",
      reason: "unusable-feature-ja:summary-points",
      details: [{ code: "unfinished", text: "無料枠は 1 日あたり 10000 ニューロン" }],
    });
  });

  it("records a failed call under the code of the failure, not under its text", async () => {
    const result = await deliver({ answers: { "feature-ja": new Error("connection reset by peer at 10.0.0.1") } });
    const recorded = line(result);
    expect(recorded.reason).toBe(result.record.stage2.reason);
    expect(recorded.reason).toMatch(/^call-failed:[a-z0-9-]+$/);
  });

  it.each<[string, Scenario, string]>([
    ["stage 2 is switched off", { env: { BODY_EDITORIAL_STAGE2: "0", BODY_VERIFY_MODEL: "" } }, "disabled"],
    ["another build of the publisher enqueued the job", { job: { publisherContractFingerprint: `sha256:${"e".repeat(64)}` } }, "job-fingerprint-mismatch"],
    ["the delivery is a redelivery of an article without a line", { attempts: 2 }, "redelivery"],
  ])("records a skip when %s", async (_name, scenario, reason) => {
    expect(line(await deliver(scenario))).toEqual({ url: entry.url, status: "skipped", reason });
  });

  it("neither reads nor writes the record for a job that did not ask for stage 2", async () => {
    for (const job of [{ editorial: undefined }, { editorial: { stage: 3, related: [] } as never }]) {
      const result = await deliver({ job });
      expect(result.record.stage2).toEqual({ status: "skipped", reason: "not-requested" });
      expect(result.outcomeReads).toBe(0);
      expect(result.outcomeWrites).toEqual([]);
    }
  });

  it("keeps the lines of other articles, and the first delivery's reason across a redelivery", async () => {
    const at = new Date(Date.now() - 3_600_000).toISOString();
    const other = { url: "https://example.com/other", status: "fallback", reason: "full-text-short", at };
    const added = await deliver({ outcomeRecord: { recent: [other] } });
    expect(added.outcomeWrites[0]!.recent).toEqual([
      { url: entry.url, status: "applied", at: expect.any(String) },
      other,
    ]);

    const first = { url: entry.url, status: "fallback", reason: "verification-rejected", at };
    const redelivered = await deliver({ attempts: 2, outcomeRecord: { recent: [first, other] } });
    expect(redelivered.record.stage2).toEqual({ status: "skipped", reason: "redelivery" });
    expect(redelivered.outcomeWrites[0]!.recent).toEqual([first, other]);
  });

  it.each<[string, Scenario]>([
    ["read", { outcomeRecord: new Error("KV GET failed") }],
    ["written", { outcomeWriteError: new Error("KV put() limit exceeded") }],
  ])("stores the body and acks all the same when the record cannot be %s", async (_name, scenario) => {
    const result = await deliver(scenario);
    expect(result.ack).toHaveBeenCalledOnce();
    expect(result.retry).not.toHaveBeenCalled();
    expect(result.writes).toHaveLength(1);
    expect(result.writes[0]!.writer).toBeDefined();
    expect(result.record.outcome).toBe("stored");
    expect(result.recordCount).toBe(1);
  });

  it("counts the lines per reason on /health, and says null when the record cannot be read", async () => {
    const at = new Date(Date.now() - 3_600_000).toISOString();
    const recent = [
      { url: "https://example.com/a", status: "applied", at },
      { url: "https://example.com/b", status: "fallback", reason: "full-text-unavailable", at },
      { url: "https://example.com/c", status: "fallback", reason: "full-text-unavailable", at },
      { url: "https://example.com/d", status: "fallback", reason: "verification-rejected", at },
      { url: "https://example.com/e", status: "skipped", reason: "redelivery", at },
    ];
    const health = async (get: (key: string) => Promise<unknown>) => {
      const response = await bodyWorker.fetch!(
        new Request("https://body.example/health") as never,
        { SUMMARY_CACHE: { get } as unknown as KVNamespace, ANTHROPIC_API_KEY: "k", BODY_MODEL: WRITER },
        {} as ExecutionContext,
      );
      return { status: response.status, body: (await response.json()) as { featureOutcomes: unknown } };
    };

    const counted = await health(async (key) => (key === OUTCOME_KEY ? { recent } : null));
    expect(counted.status).toBe(200);
    expect(counted.body.featureOutcomes).toEqual({
      windowHours: 168,
      requested: 5,
      applied: 1,
      fallback: 3,
      skipped: 1,
      reasons: {
        "fallback:full-text-unavailable": 2,
        "fallback:verification-rejected": 1,
        "skipped:redelivery": 1,
      },
    });
    // Counts only: the URLs stay in KV.
    expect(JSON.stringify(counted.body)).not.toContain("example.com");

    const empty = await health(async () => null);
    expect(empty.body.featureOutcomes).toEqual({
      windowHours: 168, requested: 0, applied: 0, fallback: 0, skipped: 0, reasons: {},
    });

    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const unreadable = await health(async (key) => {
        if (key === OUTCOME_KEY) throw new Error("KV GET failed");
        return null;
      });
      // Unknown is not zero, and the worker's own health does not depend on it.
      expect(unreadable.status).toBe(200);
      expect(unreadable.body.featureOutcomes).toBeNull();
    } finally {
      warn.mockRestore();
    }
  });
});

describe("body usage record (stage 0b)", () => {
  it("logs one record per delivery with the tokens of every call of a standard job", async () => {
    const result = await deliver({ job: { editorial: undefined } });
    expect(result.recordCount).toBe(1);
    expect(result.record).toMatchObject({
      event: "body-usage.v1",
      url: entry.url,
      entryId: entry.id,
      source: entry.source,
      delivery: 1,
      outcome: "stored",
      callCount: 3,
      totalTokens: 3600,
      unstoredTokens: 0,
    });
    expect(result.record.calls.map((call) => [call.kind, call.model, call.result])).toEqual([
      ["body-ja", WRITER, "stored"],
      ["body-en", WRITER, "stored"],
      ["chat", WRITER, "stored"],
    ]);
    expect(result.record.calls[0]!.usage).toEqual({
      models: [{ model: WRITER, inputTokens: 1000, outputTokens: 200, cacheReadTokens: 0, cacheWriteTokens: 0 }],
      thinkingTokens: null,
    });
    // The record carries no generated text and no prompt.
    expect(JSON.stringify(result.record)).not.toContain("GLM-5.2を");
  });

  it("names the verifier's tokens apart from the writers' in a stage-2 delivery", async () => {
    const result = await deliver();
    expect(result.record.callCount).toBe(4);
    expect(result.record.calls.map((call) => [call.kind, call.model, call.result])).toEqual([
      ["feature-ja", WRITER, "stored"],
      ["stage2-body-en", WRITER, "stored"],
      ["stage2-verify", VERIFIER, "stored"],
      ["chat", WRITER, "stored"],
    ]);
    expect(result.record.unstoredTokens).toBe(0);
  });

  // Since 2026-12-28 a cut-off body is acked as "rejected" instead of being
  // retried into the dead-letter queue (BodyRejectedError). What it spent is
  // logged exactly as before.
  it("logs a rejected delivery with what it spent and nothing counted as stored", async () => {
    const result = await deliver({
      job: { editorial: undefined },
      answers: { "body-en": "The article walks through running GLM-5.2 on Cloudflare Workers AI and then stops mid".repeat(3) },
    });
    expect(result.ack).toHaveBeenCalledOnce();
    expect(result.retry).not.toHaveBeenCalled();
    expect(result.recordCount).toBe(1);
    expect(result.record.outcome).toBe("rejected");
    expect(result.record.calls.map((call) => [call.kind, call.result, call.reasons])).toEqual([
      ["body-ja", "rejected", ["truncated-body"]],
      ["body-en", "rejected", ["truncated-body"]],
    ]);
    expect(result.record.unstoredTokens).toBe(result.record.totalTokens);
    expect(result.record.totalTokens).toBe(2400);
  });

  it("logs a retried delivery with what it spent and nothing counted as stored", async () => {
    const result = await deliver({
      job: { editorial: undefined },
      answers: { "body-en": new Error("connection reset") },
    });
    expect(result.ack).not.toHaveBeenCalled();
    expect(result.retry).toHaveBeenCalledOnce();
    expect(result.recordCount).toBe(1);
    expect(result.record.outcome).toBe("retry");
    expect(result.record.calls.map((call) => [call.kind, call.result, call.reasons])).toEqual([
      ["body-ja", "rejected", ["attempt-failed"]],
      ["body-en", "failed", ["connection"]],
    ]);
    expect(result.record.unstoredTokens).toBe(result.record.totalTokens);
    expect(result.record.totalTokens).toBe(1200);
  });

  it("records a failed call without usage", async () => {
    const result = await deliver({
      job: { editorial: undefined },
      answers: { "body-ja": new Error("connection reset") },
    });
    expect(result.retry).toHaveBeenCalledOnce();
    expect(result.record.outcome).toBe("retry");
    expect(result.record.calls).toHaveLength(1);
    expect(result.record.calls[0]).toMatchObject({ kind: "body-ja", result: "failed", usage: null });
    expect(result.record.totalTokens).toBe(0);
  });
});
