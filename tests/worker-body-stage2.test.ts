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

const STAGE2_JA = [
  "@@SUMMARY",
  "Cloudflare は GLM-5.2 を Workers AI で利用できるようにしたと発表した。Worker から既存の AI バインディングで呼び出せ、別のアカウントや API キーは不要とされる。無料枠は 1 日あたり 10000 ニューロンで、超過分は Workers AI の標準料金で課金されると説明されている。",
  "@@BODY",
  "## GLM-5.2 の提供開始",
  "",
  "Cloudflare は GLM-5.2 を Workers AI で提供すると発表した。Worker から既存の AI バインディングで呼び出せると説明されている。",
  "",
  "## 無料枠と料金",
  "",
  "無料枠は 1 日あたり 10000 ニューロンとされ、超過分は標準料金で課金される。コンテキストウィンドウは 128000 トークンで、関数呼び出しとストリーミングに対応すると説明されている。",
  "",
  "## 公表されていない点",
  "",
  "レイテンシの数値は公表されていない。ファインチューニングへの対応時期も示されていない。",
].join("\n");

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

const ANALYSIS = [
  "@@ANALYSIS_JA",
  "Workers AI を既に使っている開発者は、モデルの識別子を変えるだけで GLM-5.2 を試せる可能性がある。無料枠の範囲で検証できる点は、導入の判断材料になりそうだ。",
  "",
  "一方で、レイテンシの数値は示されておらず、応答速度が要件を満たすかは実際に試すまで分からない。利用上限が今後変わる可能性にも注意が必要だ。",
  "@@ANALYSIS_EN",
  "Developers who already use Workers AI may be able to try GLM-5.2 by changing only the model identifier. Testing within the free tier could inform an adoption decision.",
  "",
  "However, no latency figures are given, so whether response times meet a requirement is unknown until tested. Usage limits may also change later.",
  "@@PAST",
  "1",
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
  | "stage2-body-ja" | "stage2-body-en" | "stage2-analysis" | "stage2-verify"
  | "body-ja" | "body-en" | "chat";

interface Scenario {
  /** undefined: a normal page. null: HTTP 404. */
  articleHtml?: string | null;
  /** Answers by call kind; a function gets the prompt. An Error is thrown as a network failure. */
  answers?: Partial<Record<CallKind, string | Error | ((prompt: string) => string)>>;
  env?: Record<string, string>;
  job?: Partial<BodyJob>;
  attempts?: number;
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
  if (prompt.includes("@@ANALYSIS_JA")) return "stage2-analysis";
  if (prompt.includes("@@SUMMARY")) {
    return prompt.startsWith("You are a professional technology editor") ? "stage2-body-en" : "stage2-body-ja";
  }
  if (prompt === buildBodyPromptJa(entry)) return "body-ja";
  if (prompt === buildBodyPromptEn(entry)) return "body-en";
  if (prompt === buildArticleChatPrompt(entry)) return "chat";
  throw new Error("unexpected prompt");
}

async function deliver(scenario: Scenario = {}) {
  const ack = vi.fn();
  const retry = vi.fn();
  const put = vi.fn(async (_key: string, _value: string) => {});
  const calls: { kind: CallKind; model: string; prompt: string; effort: string }[] = [];
  const pageFetches: string[] = [];
  const defaults: Record<CallKind, string | ((prompt: string) => string)> = {
    "stage2-body-ja": STAGE2_JA,
    "stage2-body-en": STAGE2_EN,
    "stage2-analysis": ANALYSIS,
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
    };
    const prompt = body.messages[0]!.content;
    const kind = classify(body.system, prompt);
    calls.push({ kind, model: body.model, prompt, effort: body.output_config.effort });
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
        SUMMARY_CACHE: { get: async () => null, put, delete: async () => {} } as unknown as KVNamespace,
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
      record: records[0] as {
        event: string; url: string; entryId: string; source: string; delivery: number; outcome: string;
        stage2: { status: string; reason?: string; fullTextChars?: number; sentences?: number; flagged?: number; divergence?: { tokenOnly: number; verifierOnly: number } };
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
  it("writes body, longer summary and analysis from the full text and has another model check every sentence", async () => {
    const result = await deliver();
    expect(result.ack).toHaveBeenCalledOnce();
    expect(result.retry).not.toHaveBeenCalled();
    expect(result.pageFetches).toEqual([entry.url]);
    expect(result.kinds).toEqual(["stage2-body-ja", "stage2-body-en", "stage2-analysis", "stage2-verify", "chat"]);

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
    // Every sentence of all six sections is in front of the verifier.
    const sections = new Set([...verify.prompt.matchAll(/^\[\d+\|([a-z-]+)\] /gm)].map((m) => m[1]));
    expect(sections).toEqual(new Set(["summary-ja", "summary-en", "body-ja", "body-en", "analysis-ja", "analysis-en"]));
    expect(verify.prompt).toContain(RELATED[0]!.summaryEn);

    expect(result.writes).toHaveLength(1);
    const stored = result.writes[0]!;
    expect(stored.model).toBe(WRITER);
    expect(stored.verifierModel).toBe(VERIFIER);
    expect(stored.editorialRevision).toBe(DEPLOYED_EDITORIAL_REVISION);
    expect(stored.bodyJa).toContain("## 無料枠と料金");
    expect(stored.bodyJa).not.toContain("@@");
    expect(stored.bodyEn).toContain("## Free tier and billing");
    expect(stored.summaryJa).toContain("10000 ニューロン");
    expect(stored.summaryEn).toContain("10000 neurons");
    // The analysis is its own field and is not part of the body.
    expect(stored.analysisJa).toContain("可能性がある");
    expect(stored.analysisEn).toContain("may be able to");
    expect(stored.bodyJa).not.toContain("判断材料");
    expect(stored.analysisRelatedIds).toEqual(["past-1"]);
    expect(stored.chat).toHaveLength(6);

    expect(result.record.stage2.status).toBe("applied");
    expect(result.record.stage2.reason).toBeUndefined();
    expect(result.record.stage2.fullTextChars).toBeGreaterThanOrEqual(1200);
    expect(result.record.stage2.sentences).toBe(sections.size > 0 ? [...verify.prompt.matchAll(/^\[\d+\|/gm)].length : 0);
    expect(result.record.stage2.flagged).toBe(0);
    expect(result.record.stage2.divergence).toEqual({ tokenOnly: 0, verifierOnly: 0 });
  });

  it("publishes without the analysis when the verifier flags an analysis sentence", async () => {
    const result = await deliver({
      answers: { "stage2-verify": (prompt) => verifierAnswer(prompt, { flagSections: ["analysis-en"] }) },
    });
    expect(result.ack).toHaveBeenCalledOnce();
    expect(result.kinds).toEqual(["stage2-body-ja", "stage2-body-en", "stage2-analysis", "stage2-verify", "chat"]);
    const stored = result.writes[0]!;
    expect(stored.summaryJa).toBeTruthy();
    expect(stored.bodyJa).toContain("## 無料枠と料金");
    expect(stored.analysisJa).toBeUndefined();
    expect(stored.analysisEn).toBeUndefined();
    expect(stored.analysisRelatedIds).toBeUndefined();
    expect(stored.editorialRevision).toBe(DEPLOYED_EDITORIAL_REVISION);
    expect(result.record.stage2).toMatchObject({
      status: "no-analysis",
      reason: "analysis-verification-rejected",
      flagged: 1,
    });
    const analysisCall = result.record.calls.find((call) => call.kind === "stage2-analysis")!;
    expect(analysisCall.result).toBe("rejected");
    expect(analysisCall.reasons).toEqual(["stage2:analysis-verification-rejected"]);
  });

  it("drops an analysis that names something found in neither the source nor the cited past articles, before the verifier sees it", async () => {
    const result = await deliver({
      answers: {
        "stage2-analysis": ANALYSIS.replace("Workers AI may be able", "Workers AI and Vertex AI may be able"),
      },
    });
    const verify = result.calls.find((call) => call.kind === "stage2-verify")!;
    expect(verify.prompt).not.toContain("analysis-ja");
    expect(verify.prompt).not.toContain("Vertex");
    const stored = result.writes[0]!;
    expect(stored.analysisJa).toBeUndefined();
    expect(stored.summaryEn).toBeTruthy();
    expect(result.record.stage2).toMatchObject({ status: "no-analysis", reason: "analysis-unsupported-tokens" });
  });

  it("keeps the article when the analysis call fails or cannot be parsed", async () => {
    const failed = await deliver({ answers: { "stage2-analysis": new Error("connection reset") } });
    expect(failed.ack).toHaveBeenCalledOnce();
    expect(failed.writes[0]!.analysisJa).toBeUndefined();
    expect(failed.writes[0]!.summaryJa).toBeTruthy();
    expect(failed.record.stage2.status).toBe("no-analysis");
    expect(failed.record.stage2.reason).toMatch(/^analysis-call-failed:/);

    const unparseable = await deliver({ answers: { "stage2-analysis": "考察です。" } });
    expect(unparseable.writes[0]!.analysisJa).toBeUndefined();
    expect(unparseable.record.stage2).toMatchObject({ status: "no-analysis", reason: "analysis-unparseable" });
  });

  it("falls back to the standard format when the verifier flags a body sentence", async () => {
    const result = await deliver({
      answers: { "stage2-verify": (prompt) => verifierAnswer(prompt, { flagSections: ["body-ja"] }) },
    });
    expect(result.ack).toHaveBeenCalledOnce();
    expect(result.kinds).toEqual([
      "stage2-body-ja", "stage2-body-en", "stage2-analysis", "stage2-verify", "body-ja", "body-en", "chat",
    ]);
    const stored = result.writes[0]!;
    expect(stored.bodyJa).toBe(STANDARD_JA.trim());
    expect(stored.summaryJa).toBeUndefined();
    expect(stored.analysisJa).toBeUndefined();
    expect(stored.editorialRevision).toBeUndefined();
    expect(stored.verifierModel).toBeUndefined();
    expect(result.record.stage2).toMatchObject({ status: "fallback", reason: "verification-rejected", flagged: 1 });
    expect(result.record.stage2.divergence).toEqual({ tokenOnly: 0, verifierOnly: 1 });
    // The stage-2 answers were paid for and not stored.
    const stage2Calls = result.record.calls.filter((call) => call.kind.startsWith("stage2"));
    expect(stage2Calls.map((call) => call.result)).toEqual(["rejected", "rejected", "rejected", "rejected"]);
    expect(result.record.calls.filter((call) => !call.kind.startsWith("stage2")).map((call) => call.result))
      .toEqual(["stored", "stored", "stored"]);
    expect(result.record.unstoredTokens).toBe(4 * 1200);
    expect(result.record.totalTokens).toBe(7 * 1200);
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
    expect(result.kinds).toEqual(["stage2-body-ja", "stage2-body-en", "body-ja", "body-en", "chat"]);
    expect(result.record.stage2).toMatchObject({ status: "fallback", reason: "unusable-stage2-body-en" });
    expect(result.writes[0]!.editorialRevision).toBeUndefined();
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
    expect(result.record.callCount).toBe(5);
    expect(result.record.calls.map((call) => [call.kind, call.model, call.result])).toEqual([
      ["stage2-body-ja", WRITER, "stored"],
      ["stage2-body-en", WRITER, "stored"],
      ["stage2-analysis", WRITER, "stored"],
      ["stage2-verify", VERIFIER, "stored"],
      ["chat", WRITER, "stored"],
    ]);
    expect(result.record.unstoredTokens).toBe(0);
  });

  it("logs a retried delivery with what it spent and nothing counted as stored", async () => {
    const result = await deliver({
      job: { editorial: undefined },
      answers: { "body-en": "The article walks through running GLM-5.2 on Cloudflare Workers AI and then stops mid".repeat(3) },
    });
    expect(result.ack).not.toHaveBeenCalled();
    expect(result.retry).toHaveBeenCalledOnce();
    expect(result.recordCount).toBe(1);
    expect(result.record.outcome).toBe("retry");
    expect(result.record.calls.map((call) => [call.kind, call.result, call.reasons])).toEqual([
      ["body-ja", "rejected", ["truncated-body"]],
      ["body-en", "rejected", ["truncated-body"]],
    ]);
    expect(result.record.unstoredTokens).toBe(result.record.totalTokens);
    expect(result.record.totalTokens).toBe(2400);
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
