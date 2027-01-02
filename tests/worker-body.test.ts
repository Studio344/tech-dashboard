/**
 * tests/worker-body.test.ts
 *
 * Body-file Phase B (LL-115) unit tests for the body cache helpers and the
 * two-call plain-text body prompts. Cloudflare-runtime-free modules only.
 */
import { readFileSync } from "node:fs";
import { describe, it, expect, vi } from "vitest";
import {
  DEPLOYED_ARTICLE_CHAT_REVISION,
  bodyCacheChatForPublisher,
  bodyCacheEntryMatchesPublisherContract,
  bodyCacheKeyForUrl,
  isCurrentArticleChatJob,
  isBodyComplete,
  isGroundedBodyCacheEntry,
  type BodyCacheEntry,
} from "../worker/src/body-cache.ts";
import { validateArticleChat } from "../worker/src/article-chat.ts";
import { UNVERSIONED_JOB_FINGERPRINT } from "../worker/src/kv-cache.ts";
import { DEPLOYED_PUBLISHER_FINGERPRINT } from "../worker/src/publisher-contract.ts";
import {
  buildBodyPromptJa,
  buildBodyPromptEn,
  bodyLengthPlan,
  cleanBodyText,
  SECTION_HEADINGS_MIN_JA_CHARS,
  type BodyPromptEntry,
} from "../worker/src/body-generate.ts";
import bodyWorker, {
  BodyRejectedError,
  buildBodyCacheEntry,
  classifyBodyIssueScope,
  isBodyEntryComplete,
} from "../worker-body/src/index.ts";
import { BODY_USAGE_EVENT } from "../worker-body/src/usage-log.ts";

const entry: BodyPromptEntry = {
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

function mockIssueKv(issue: Record<string, unknown> | null): KVNamespace {
  return {
    get: async (_key: string, type?: string) =>
      type === "json" ? issue : issue === null ? null : JSON.stringify(issue),
  } as unknown as KVNamespace;
}

describe("bodyCacheKeyForUrl (LL-115)", () => {
  it("b: プレフィックスの sha256 キーを返す", async () => {
    const key = await bodyCacheKeyForUrl("https://example.com/x");
    expect(key.startsWith("b:")).toBe(true);
    expect(key.length).toBe(66); // "b:" + 64 hex chars
  });

  it("同じ URL は決定的に同じキー、別 URL は別キー", async () => {
    const a1 = await bodyCacheKeyForUrl("https://example.com/a");
    const a2 = await bodyCacheKeyForUrl("https://example.com/a");
    const b = await bodyCacheKeyForUrl("https://example.com/b");
    expect(a1).toBe(a2);
    expect(a1).not.toBe(b);
  });

  it("summary の s: キーと衝突しない", async () => {
    const key = await bodyCacheKeyForUrl("https://example.com/x");
    expect(key.startsWith("s:")).toBe(false);
  });
});

describe("isBodyComplete (LL-115)", () => {
  const base: BodyCacheEntry = { bodyJa: "あ".repeat(200), bodyEn: "a".repeat(200), model: "claude-opus-4.8", cachedAt: "" };
  it("両言語に本文があれば true", () => {
    expect(isBodyComplete(base)).toBe(true);
  });

  describe("body consumer cache provenance", () => {
    it("models an old binary echoing the new job fingerprint without code-origin chat provenance", () => {
      const oldChat = Array.from({ length: 6 }, (_, index) => ({
        s: index % 2 === 0 ? "a" as const : "b" as const,
        ja: index % 2 === 0 ? "博士、この記事はどうなるの？" : "ソラ、記事の範囲を確かめよう。",
        en: index % 2 === 0 ? "Doc, what does the article say?" : "Sora, let's check the article.",
      }));
      const cacheEntry: BodyCacheEntry = {
        bodyJa: "本文です。".repeat(50),
        bodyEn: "This is the body. ".repeat(50),
        chat: oldChat,
        model: "claude-opus-4.8",
        cachedAt: "2026-09-28T00:00:00.000Z",
        publisherContractFingerprint: DEPLOYED_PUBLISHER_FINGERPRINT,
      };

      expect(cacheEntry.publisherContractFingerprint).toBe(DEPLOYED_PUBLISHER_FINGERPRINT);
      expect(validateArticleChat(cacheEntry.chat)).toHaveLength(6);
      expect("articleChatRevision" in cacheEntry).toBe(false);
      expect(bodyCacheEntryMatchesPublisherContract(cacheEntry, DEPLOYED_PUBLISHER_FINGERPRINT)).toBe(true);
      expect(bodyCacheChatForPublisher(cacheEntry, DEPLOYED_PUBLISHER_FINGERPRINT)).toBeNull();
    });

    it("stamps accepted new chat with the compiled consumer revision, never a job field", () => {
      const chat = Array.from({ length: 6 }, (_, index) => ({
        s: index % 2 === 0 ? "a" as const : "b" as const,
        ja: index % 2 === 0 ? "ポコの質問です。" : "TECHガイドの回答です。",
        en: index % 2 === 0 ? "Poko asks about the article." : "TECH Guide answers from the article.",
      }));
      const job = {
        url: entry.url,
        publisherContractFingerprint: DEPLOYED_PUBLISHER_FINGERPRINT,
        articleChatRevision: "forged-by-job",
        entry: { ...entry, id: "new-binary" },
      };
      const current = buildBodyCacheEntry(
        job,
        "あ".repeat(200),
        "a".repeat(200),
        "claude-opus-4.8",
        "2026-09-28T00:00:00.000Z",
        chat,
      );

      expect(isCurrentArticleChatJob(job)).toBe(true);
      expect(DEPLOYED_ARTICLE_CHAT_REVISION).toContain(DEPLOYED_PUBLISHER_FINGERPRINT);
      expect(current.articleChatRevision).toBe(DEPLOYED_ARTICLE_CHAT_REVISION);
      expect(current.articleChatRevision).not.toBe(job.articleChatRevision);
      expect(bodyCacheChatForPublisher(current, DEPLOYED_PUBLISHER_FINGERPRINT)).toEqual(chat);
      expect(bodyCacheChatForPublisher({
        ...current,
        articleChatRevision: "old-prompt",
      }, DEPLOYED_PUBLISHER_FINGERPRINT)).toBeNull();
      expect(bodyCacheChatForPublisher({
        ...current,
        publisherContractFingerprint: `sha256:${"e".repeat(64)}`,
      }, DEPLOYED_PUBLISHER_FINGERPRINT)).toBeNull();
      expect(bodyCacheChatForPublisher({
        ...current,
        publisherContractFingerprint: undefined,
      }, DEPLOYED_PUBLISHER_FINGERPRINT)).toBeNull();
    });

    it.each([
      ["old", `sha256:${"e".repeat(64)}`],
      ["unversioned", undefined],
    ])("keeps %s job body prose but emits no new chat or revision", (_kind, fingerprint) => {
      const job = {
        url: entry.url,
        publisherContractFingerprint: fingerprint,
        entry: { ...entry, id: "old-job" },
      };
      const cacheEntry = buildBodyCacheEntry(
        job,
        "あ".repeat(200),
        "a".repeat(200),
        "claude-opus-4.8",
        "2026-09-28T00:00:00.000Z",
        Array.from({ length: 6 }, (_, index) => ({
          s: index % 2 === 0 ? "a" as const : "b" as const,
          ja: "旧会話です。",
          en: "Old chat.",
        })),
      );

      expect(isCurrentArticleChatJob(job)).toBe(false);
      expect(cacheEntry.bodyJa).toBe("あ".repeat(200));
      expect(cacheEntry.bodyEn).toBe("a".repeat(200));
      expect(cacheEntry.chat).toBeUndefined();
      expect(cacheEntry.articleChatRevision).toBeUndefined();
      expect(cacheEntry.publisherContractFingerprint).toBe(
        fingerprint ?? UNVERSIONED_JOB_FINGERPRINT,
      );
    });

    it("copies the publisher contract fingerprint from the job", () => {
      const fingerprint = `sha256:${"f".repeat(64)}`;
      const cacheEntry = buildBodyCacheEntry(
        {
          url: entry.url,
          publisherContractFingerprint: fingerprint,
          entry: { ...entry, id: "entry-1" },
        },
        "あ".repeat(200),
        "a".repeat(200),
        "claude-opus-4.8",
        "2026-07-13T00:00:00.000Z",
      );

      expect(cacheEntry.publisherContractFingerprint).toBe(fingerprint);
    });

    it("marks jobs from an unversioned producer as explicitly incompatible", () => {
      const cacheEntry = buildBodyCacheEntry(
        {
          url: entry.url,
          entry: { ...entry, id: "entry-1" },
        },
        "あ".repeat(200),
        "a".repeat(200),
        "claude-opus-4.8",
        "2026-07-13T00:00:00.000Z",
      );

      expect(cacheEntry.publisherContractFingerprint).toBe(
        UNVERSIONED_JOB_FINGERPRINT,
      );
    });
  });

  describe("body publisher contract compatibility", () => {
    const current = `sha256:${"d".repeat(64)}`;
    const previous = `sha256:${"e".repeat(64)}`;
    const base: BodyCacheEntry = {
      bodyJa: "あ".repeat(200),
      bodyEn: "a".repeat(200),
      model: "claude-opus-4.8",
      cachedAt: "",
    };

    it("accepts legacy and current entries but rejects explicit mismatches", () => {
      expect(bodyCacheEntryMatchesPublisherContract(base, current)).toBe(true);
      expect(
        bodyCacheEntryMatchesPublisherContract(
          { ...base, publisherContractFingerprint: current },
          current,
        ),
      ).toBe(true);
      expect(
        bodyCacheEntryMatchesPublisherContract(
          { ...base, publisherContractFingerprint: previous },
          current,
        ),
      ).toBe(false);
    });
  });
  it("片方が空なら false", () => {
    expect(isBodyComplete({ ...base, bodyEn: "" })).toBe(false);
    expect(isBodyComplete({ ...base, bodyJa: "  " })).toBe(false);
  });
  it("null / undefined は false", () => {
    expect(isBodyComplete(null)).toBe(false);
    expect(isBodyComplete(undefined)).toBe(false);
  });

  it("rejects a structurally complete body that contradicts material source facts", () => {
    const source = {
      title: "Cursor Start",
      contentSnippet:
        "Cursor Start is a new ₹649 monthly plan for developers in India with local pricing and UPI.",
    };
    expect(isGroundedBodyCacheEntry(source, {
      bodyJa: "Cursor Startはプロジェクト初期化を支援する新機能である。",
      bodyEn: "Cursor Start is a project initialization and onboarding feature.",
      model: "claude-opus-4.8",
      cachedAt: "2026-07-29T00:00:00.000Z",
    })).toBe(false);
    expect(isBodyEntryComplete(
      {
        bodyJa: "Cursor Startはプロジェクト初期化を支援する新機能である。".repeat(5),
        bodyEn: "Cursor Start is a project initialization and onboarding feature. ".repeat(4),
      },
      source,
    )).toBe(false);
  });
});

describe("body Queue consumer article chat rollout", () => {
  const chat = Array.from({ length: 6 }, (_, index) => ({
    s: index % 2 === 0 ? "a" as const : "b" as const,
    ja: index % 2 === 0 ? "ポコ、GLM-5.2の記事はどう読むの？" : "TECHガイドは記事の情報だけを説明する。",
    en: index % 2 === 0 ? "Poko asks what the GLM-5.2 article says." : "TECH Guide explains only the article.",
  }));

  async function consume(fingerprint: string | undefined) {
    const ack = vi.fn();
    const retry = vi.fn();
    const put = vi.fn(async (_key: string, _value: string) => {});
    const kv = {
      get: async () => null,
      put,
    } as unknown as KVNamespace;
    let modelCalls = 0;
    const fetchMock = vi.fn(async () => {
      modelCalls += 1;
      const content = [
        "GLM-5.2をCloudflare Workers AIで試す手順を記事に沿って説明する。".repeat(8),
        "The article walks through running GLM-5.2 on Cloudflare Workers AI. ".repeat(8),
        JSON.stringify(chat),
      ][modelCalls - 1];
      if (!content) throw new Error("unexpected model request");
      return Response.json({
        id: "msg_test",
        type: "message",
        role: "assistant",
        model: "claude-opus-5-5",
        content: [{ type: "text", text: content, citations: null }],
        stop_reason: "end_turn",
        stop_sequence: null,
        usage: { input_tokens: 1, output_tokens: 1 },
      });
    });
    const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.stubGlobal("fetch", fetchMock);
    try {
      await bodyWorker.queue!(
        {
          messages: [{
            body: {
              url: entry.url,
              publisherContractFingerprint: fingerprint,
              entry: { ...entry, id: "queue-chat-test" },
            },
            ack,
            retry,
          }],
        } as unknown as MessageBatch,
        {
          SUMMARY_CACHE: kv,
          ANTHROPIC_API_KEY: "sk-ant-test",
          BODY_MODEL: "claude-opus-5-5",
        },
        {} as ExecutionContext,
      );
      const writes = put.mock.calls.map(([, value]) => JSON.parse(value) as BodyCacheEntry);
      return { ack, retry, modelCalls, writes, warning: warning.mock.calls.map(([message]) => String(message)) };
    } finally {
      vi.unstubAllGlobals();
      warning.mockRestore();
    }
  }

  it.each([
    ["old", `sha256:${"e".repeat(64)}`],
    ["unversioned", undefined],
  ])("acknowledges %s jobs after both real bodies, without generating or storing Poko chat", async (_kind, fingerprint) => {
    const result = await consume(fingerprint);
    expect(result.ack).toHaveBeenCalledOnce();
    expect(result.retry).not.toHaveBeenCalled();
    expect(result.modelCalls).toBe(2);
    expect(result.writes).toHaveLength(1);
    expect(result.writes[0]?.bodyJa).toContain("GLM-5.2");
    expect(result.writes[0]?.bodyEn).toContain("GLM-5.2");
    expect(result.writes[0]?.chat).toBeUndefined();
    expect(result.writes[0]?.articleChatRevision).toBeUndefined();
    expect(result.warning.some((message) => message.includes("chat generation skipped"))).toBe(true);
  });

  it("generates exactly six bilingual turns for a current job and stamps its compiled revision", async () => {
    const result = await consume(DEPLOYED_PUBLISHER_FINGERPRINT);
    expect(result.ack).toHaveBeenCalledOnce();
    expect(result.retry).not.toHaveBeenCalled();
    expect(result.modelCalls).toBe(3);
    expect(result.writes).toHaveLength(1);
    expect(result.writes[0]?.chat).toEqual(chat);
    expect(result.writes[0]?.articleChatRevision).toBe(DEPLOYED_ARTICLE_CHAT_REVISION);
    expect(result.writes[0]?.publisherContractFingerprint).toBe(DEPLOYED_PUBLISHER_FINGERPRINT);
  });

  it("preserves Queue retry rather than acknowledging a failed old-job body", async () => {
    const ack = vi.fn();
    const retry = vi.fn();
    const put = vi.fn(async () => {});
    vi.stubGlobal("fetch", vi.fn(async () => {
      throw new Error("model unavailable");
    }));
    const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      await bodyWorker.queue!(
        { messages: [{
          body: {
            url: entry.url,
            publisherContractFingerprint: `sha256:${"e".repeat(64)}`,
            entry: { ...entry, id: "old-job-retry" },
          },
          ack,
          retry,
        }] } as unknown as MessageBatch,
        {
          SUMMARY_CACHE: {
            get: async () => null,
            put,
          } as unknown as KVNamespace,
          ANTHROPIC_API_KEY: "sk-ant-test",
          BODY_MODEL: "claude-opus-5-5",
        },
        {} as ExecutionContext,
      );
      expect(ack).not.toHaveBeenCalled();
      expect(retry).toHaveBeenCalledOnce();
      expect(put.mock.calls.every(([key]) => key === "body.issue.v1")).toBe(true);
    } finally {
      vi.unstubAllGlobals();
      warning.mockRestore();
    }
  });
});

// 2026-12-28: the body dead-letter queue held 9 messages and 6 more had moved
// there in 24 h. A job that the validators refuse was handed back to the Queue,
// made the same paid calls on each of its three deliveries and then went to a
// dead-letter queue nobody reads. The summarizer stopped doing this in #408.
describe("body Queue consumer: a job the validators refuse is acked, not retried into the DLQ", () => {
  const JA_COMPLETE = "GLM-5.2をCloudflare Workers AIで試す手順を記事に沿って説明する。".repeat(8);
  const EN_COMPLETE = "The article walks through running GLM-5.2 on Cloudflare Workers AI. ".repeat(8);
  // No terminal punctuation: the answer was cut off (looksCompleteBodyText).
  const JA_CUT_OFF = `${JA_COMPLETE}手順の続きは`;

  function answer(text: string): Response {
    return Response.json({
      id: "msg_test",
      type: "message",
      role: "assistant",
      model: "claude-sonnet-5-5",
      content: [{ type: "text", text, citations: null }],
      stop_reason: "end_turn",
      stop_sequence: null,
      usage: { input_tokens: 10, output_tokens: 20 },
    });
  }

  /** One delivery of `jobEntry`; `respond` answers the n-th model request (from 1). */
  async function deliver(
    jobEntry: BodyPromptEntry & { id: string },
    respond: (request: number) => Response,
    env: Record<string, string> = {},
  ) {
    const ack = vi.fn();
    const retry = vi.fn();
    const stored = new Map<string, string>();
    const kv = {
      get: async (key: string, type?: string) => {
        const value = stored.get(key);
        if (value === undefined) return null;
        return type === "json" ? JSON.parse(value) : value;
      },
      put: async (key: string, value: string) => {
        stored.set(key, value);
      },
      delete: async (key: string) => {
        stored.delete(key);
      },
    } as unknown as KVNamespace;
    let modelCalls = 0;
    vi.stubGlobal("fetch", vi.fn(async () => {
      modelCalls += 1;
      return respond(modelCalls);
    }));
    const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
    const logged = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      await bodyWorker.queue!(
        {
          messages: [{
            body: { url: jobEntry.url, publisherContractFingerprint: undefined, entry: jobEntry },
            attempts: 1,
            ack,
            retry,
          }],
        } as unknown as MessageBatch,
        { SUMMARY_CACHE: kv, ANTHROPIC_API_KEY: "sk-ant-test", BODY_MODEL: "claude-sonnet-5-5", ...env },
        {} as ExecutionContext,
      );
      const usage = logged.mock.calls
        .map(([record]) => record as { event?: string; outcome?: string; calls?: { result: string; reasons: string[] }[] })
        .filter((record) => record?.event === BODY_USAGE_EVENT);
      const issueText = stored.get("body.issue.v1");
      return {
        ack,
        retry,
        modelCalls,
        usage,
        issue: issueText ? JSON.parse(issueText) as Record<string, unknown> : null,
        bodyKeys: [...stored.keys()].filter((key) => key.startsWith("b:")),
        kv,
      };
    } finally {
      vi.unstubAllGlobals();
      warning.mockRestore();
      logged.mockRestore();
    }
  }

  it("acks a job whose source excerpt is too thin, without a single model call", async () => {
    const thin = { ...entry, id: "thin-source", contentSnippet: "" };
    const result = await deliver(thin, () => {
      throw new Error("no model request is expected");
    });
    expect(result.modelCalls).toBe(0);
    expect(result.ack).toHaveBeenCalledOnce();
    expect(result.retry).not.toHaveBeenCalled();
    expect(result.bodyKeys).toEqual([]);
    expect(result.issue).toMatchObject({
      ok: true,
      status: "rejected",
      scope: "entry",
      url: entry.url,
      error: `BodyRejectedError: insufficient source grounding for ${entry.url}`,
    });
    expect(result.usage).toHaveLength(1);
    expect(result.usage[0]?.outcome).toBe("rejected");
  });

  it("acks a job whose body is cut off on the only model of the chain, and stores no body", async () => {
    const result = await deliver(
      { ...entry, id: "cut-off" },
      (request) => answer(request === 1 ? JA_CUT_OFF : EN_COMPLETE),
    );
    // Japanese and English body: no chat is asked for after a refused body.
    expect(result.modelCalls).toBe(2);
    expect(result.ack).toHaveBeenCalledOnce();
    expect(result.retry).not.toHaveBeenCalled();
    expect(result.bodyKeys).toEqual([]);
    expect(result.issue).toMatchObject({
      ok: true,
      status: "rejected",
      error: "BodyRejectedError: truncated bodyJa (no terminal punctuation)",
    });
    expect(result.usage[0]?.outcome).toBe("rejected");
    // The tokens of both answers are on record as spent and not stored.
    expect(result.usage[0]?.calls?.map((call) => [call.result, call.reasons])).toEqual([
      ["rejected", ["truncated-body"]],
      ["rejected", ["truncated-body"]],
    ]);
  });

  it("acks a job whose answers are too short to be a body", async () => {
    const result = await deliver({ ...entry, id: "short" }, () => answer("短い。"));
    expect(result.modelCalls).toBe(1);
    expect(result.ack).toHaveBeenCalledOnce();
    expect(result.retry).not.toHaveBeenCalled();
    expect(result.issue).toMatchObject({ status: "rejected", scope: "entry" });
    expect(String(result.issue?.error)).toMatch(/^BodyRejectedError: empty\/short body \(\d+ chars\)$/);
  });

  it("still hands an API failure back to the Queue", async () => {
    const result = await deliver({ ...entry, id: "api-down" }, () =>
      Response.json({ type: "error", error: { type: "overloaded_error", message: "Overloaded" } }, { status: 529 }));
    expect(result.retry).toHaveBeenCalledOnce();
    expect(result.ack).not.toHaveBeenCalled();
    expect(result.issue).toMatchObject({ status: "retry" });
    expect(result.usage[0]?.outcome).toBe("retry");
  });

  it("keeps the Queue retry when one model of the chain failed at the API and another was refused", async () => {
    // First model: both bodies come back, the Japanese one cut off. Second
    // model: the API is down. A redelivery could succeed, so this is a retry.
    const result = await deliver(
      { ...entry, id: "mixed-chain" },
      (request) => {
        if (request === 1) return answer(JA_CUT_OFF);
        if (request === 2) return answer(EN_COMPLETE);
        return Response.json({ type: "error", error: { type: "overloaded_error", message: "Overloaded" } }, { status: 529 });
      },
      { BODY_MODEL_FALLBACKS: "claude-opus-5-5" },
    );
    expect(result.retry).toHaveBeenCalledOnce();
    expect(result.ack).not.toHaveBeenCalled();
    expect(result.issue).toMatchObject({ status: "retry" });
  });

  it("keeps the Queue retry when the refused model was the last of a chain whose first failed at the API", async () => {
    const result = await deliver(
      { ...entry, id: "mixed-chain-reversed" },
      (request) => {
        if (request === 1) {
          return Response.json({ type: "error", error: { type: "overloaded_error", message: "Overloaded" } }, { status: 529 });
        }
        return answer(request === 2 ? JA_CUT_OFF : EN_COMPLETE);
      },
      { BODY_MODEL_FALLBACKS: "claude-opus-5-5" },
    );
    expect(result.retry).toHaveBeenCalledOnce();
    expect(result.ack).not.toHaveBeenCalled();
    expect(result.issue).toMatchObject({
      status: "retry",
      error: "Error: truncated bodyJa (no terminal punctuation)",
    });
  });

  it("shows a rejected job in /health as a warning that does not fail the worker", async () => {
    const result = await deliver({ ...entry, id: "thin-health", contentSnippet: "" }, () => {
      throw new Error("no model request is expected");
    });
    const response = await bodyWorker.fetch!(
      new Request("https://tech-dashboard-body.example/health"),
      { SUMMARY_CACHE: result.kv, ANTHROPIC_API_KEY: "sk-ant-test" },
      {} as ExecutionContext,
    );
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      ok: true,
      recentIssue: true,
      issueSeverity: "warn",
      issueScope: "entry",
      issue: { status: "rejected", url: entry.url },
    });
  });

  it("names the error, so a log line tells a rejected job from a failed one", () => {
    const err = new BodyRejectedError("insufficient source grounding for https://example.com/x");
    expect(err).toBeInstanceOf(Error);
    expect(err.name).toBe("BodyRejectedError");
    expect(classifyBodyIssueScope(err)).toBe("entry");
  });
});

describe("body consumer health issue scope", () => {
  it("classifies content failures separately from runtime failures", () => {
    expect(classifyBodyIssueScope(new Error("empty/short body (0 chars)"))).toBe("entry");
    expect(classifyBodyIssueScope(new Error("incomplete or ungrounded body for https://example.com/x"))).toBe("entry");
    expect(classifyBodyIssueScope(new Error("insufficient source grounding for https://example.com/x"))).toBe("entry");
    expect(classifyBodyIssueScope(new Error("Claude API timeout"))).toBe("runtime");
  });

  it("keeps a repeated entry-specific failure visible without failing global health", async () => {
    const response = await bodyWorker.fetch!(
      new Request("https://tech-dashboard-body.example/health"),
      {
        SUMMARY_CACHE: mockIssueKv({
          status: "retry",
          at: new Date().toISOString(),
          url: "https://example.com/pathological-entry",
          repeatCount: 3,
          error: "Error: empty/short body (0 chars)",
        }),
        ANTHROPIC_API_KEY: "sk-ant-test",
      },
      {} as ExecutionContext,
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      ok: true,
      recentIssue: true,
      issueSeverity: "warn",
      issueScope: "entry",
    });
  });

  it("returns 503 for a repeated runtime failure", async () => {
    const response = await bodyWorker.fetch!(
      new Request("https://tech-dashboard-body.example/health"),
      {
        SUMMARY_CACHE: mockIssueKv({
          status: "retry",
          scope: "runtime",
          at: new Date().toISOString(),
          url: "https://example.com/runtime-failure",
          repeatCount: 3,
          error: "Error: Claude API timeout",
        }),
        ANTHROPIC_API_KEY: "sk-ant-test",
      },
      {} as ExecutionContext,
    );

    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toMatchObject({
      ok: false,
      issueSeverity: "error",
      issueScope: "runtime",
    });
  });

  it("fails closed with structured health when the cache binding is missing", async () => {
    const response = await bodyWorker.fetch!(
      new Request("https://tech-dashboard-body.example/health"),
      {
        SUMMARY_CACHE: undefined as unknown as KVNamespace,
        ANTHROPIC_API_KEY: "sk-ant-test",
      },
      {} as ExecutionContext,
    );

    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toMatchObject({
      ok: false,
      cacheBinding: false,
    });
  });
});

describe("buildBodyPromptJa / buildBodyPromptEn (LL-115)", () => {
  // The fixture excerpt is 127 chars -> the plan floors apply:
  // JA 180-300 chars / EN 80-130 words / no headings (under 400 JA chars).
  const richEntry = { ...entry, contentSnippet: "あ".repeat(600) };
  it("JA プロンプトは日本語本文・文字数・小項目の契約を含む", () => {
    const p = buildBodyPromptJa(richEntry);
    expect(p).toContain("日本語の解説本文");
    expect(p).toContain("540〜900 文字");
    // セクション見出しは「## 」行のみ許可し、他の Markdown は禁止のまま。
    expect(p).toContain("4〜5 個の小項目");
    expect(p).toContain("「## 」で始まる 16 文字以内の項目名の行");
    expect(p).toContain("1 つの小項目は 1〜2 段落、120〜200 文字を目安にする");
    expect(p).toContain("どの記事にも付けられる語だけの項目名を使わない");
    expect(p).toContain("記事情報に無い事実を項目名で述べない");
    expect(p).toContain("リスト記号 (- , *) や他の Markdown 記法");
  });

  it("書き出しで要点 (要約 3 点) を繰り返させない", () => {
    expect(buildBodyPromptJa(richEntry)).toContain(
      "リード文で「要点」の文をそのまま、または語順を入れ替えただけで繰り返さない",
    );
    expect(buildBodyPromptEn(richEntry)).toContain("Do not open by repeating or rewording the Key points");
  });

  it("小項目の数は本文の長さで決まり、400 文字未満の本文には見出しを付けない", () => {
    const sections = (chars: number) => {
      const plan = bodyLengthPlan({ ...entry, contentSnippet: "あ".repeat(chars) });
      return [plan.jaMaxChars, plan.minSections, plan.maxSections];
    };
    expect(sections(100)).toEqual([300, 0, 0]);
    expect(sections(240)).toEqual([380, 0, 0]);
    expect(sections(250)).toEqual([400, 2, 3]);
    expect(sections(375)).toEqual([600, 3, 4]);
    expect(sections(500)).toEqual([800, 4, 5]);
    expect(sections(900)).toEqual([900, 4, 5]);
    expect(SECTION_HEADINGS_MIN_JA_CHARS).toBe(400);
  });

  it("短い本文のプロンプトは見出しを求めない", () => {
    const p = buildBodyPromptJa(entry);
    expect(p).toContain("180〜300 文字");
    expect(p).toContain("見出しは付けない。短い段落 2〜3 個で書き");
    expect(p).not.toContain("個の小項目");
    const en = buildBodyPromptEn(entry);
    expect(en).toContain("Use no headings.");
    expect(en).not.toContain("short sections");
    // context が入っている
    expect(p).toContain("local-llm");
    expect(p).toContain("GLM-5.2");
    expect(p).toContain("Article text");
  });

  it("EN プロンプトは英語本文・語数・セクション見出し契約を含む", () => {
    const p = buildBodyPromptEn(richEntry);
    expect(p).toContain("English explainer body");
    expect(p).toContain("240-400 words");
    expect(p).toContain('beginning with "## " (max 8 words)');
    expect(p).toContain("4-5 short sections");
    expect(p).toContain("about 50-90 words");
    expect(p).toContain("plain text only");
    expect(p).toContain("local-llm");
    expect(p).toContain("Article text");
  });

  it("両プロンプトが提供文脈外の事実追加を禁止し、背景補完を指示しない", () => {
    const ja = buildBodyPromptJa(entry);
    const en = buildBodyPromptEn(entry);
    expect(ja).toContain("記事情報に無い事実を書かない");
    expect(ja).toContain("記事情報の外にある背景を補わない");
    expect(ja).not.toContain("関連する周辺ツール");
    expect(en).toContain("State no fact that is absent from the Article info block");
    expect(en).not.toContain("Add useful background");
    expect(en).not.toContain("adjacent tools, related industry moves");
    // Site audit: bodies quoted their own inputs ("抜粋では触れられていない",
    // "not detailed in the excerpt", "記事のタグには…") — the prompt now forbids
    // naming the material and no longer passes tags as facts.
    expect(ja).toContain("材料名やその有無・薄さに本文の中で触れない");
    expect(ja).toContain("タグは分類用のラベルであり事実ではない");
    expect(ja).not.toContain("タグ / Tags:");
    expect(ja).not.toContain("収集元の抜粋");
    expect(ja).not.toContain("既存の日本語要約");
    expect(en).toContain("Do not mention it, its parts, or their absence in the body");
    expect(en).toContain("Tags are classification labels, not facts");
  });

  it("要求分量は抜粋の長さに比例し、固定値ではない", () => {
    const thickSnippet = `${"x".repeat(700)} and a closing clause.`;
    const thin = buildBodyPromptJa({ ...entry, contentSnippet: "A short note about the release." });
    const thick = buildBodyPromptJa({ ...entry, contentSnippet: thickSnippet });
    expect(thin).toContain("180〜300 文字");
    expect(thick).toContain("540〜900 文字");
    expect(thick).toContain("4〜5 個の小項目");
    expect(buildBodyPromptEn({ ...entry, contentSnippet: thickSnippet }))
      .toContain("240-400 words");
  });

  it("fallback boilerplate の summary は context に含めない", () => {
    const fb: BodyPromptEntry = {
      ...entry,
      summaryJa: "このエントリは qiita-llm から収集した local-llm 領域の最新アップデートです。",
      summaryEn: "local-llm update from qiita-llm. AI summary not yet available; a future Worker run will refresh.",
    };
    const p = buildBodyPromptJa(fb);
    expect(p).not.toContain("このエントリは qiita-llm");
    expect(p).not.toContain("AI summary not yet available");
  });
});

describe("cleanBodyText (LL-115)", () => {
  it("コードフェンスを除去する", () => {
    expect(cleanBodyText("```\n本文です。\n```")).toBe("本文です。");
    expect(cleanBodyText("```markdown\nHello body.\n```")).toBe("Hello body.");
  });
  it("先頭の メタラベル を除去する", () => {
    expect(cleanBodyText("本文: これが本文。")).toBe("これが本文。");
    expect(cleanBodyText("Body: the article body.")).toBe("the article body.");
  });
  it("通常テキストはそのまま (trim のみ)", () => {
    expect(cleanBodyText("  普通の本文。  ")).toBe("普通の本文。");
  });
});

describe("scripts/backfill-bodies.mjs は worker の body contract から外れない", () => {
  const source = readFileSync("scripts/backfill-bodies.mjs", "utf8");

  it("抜粋をプロンプト entry に渡す", () => {
    // contextLines() (worker/src/body-generate.ts) が読む 10 フィールドのうち
    // contentSnippet だけが promptEntry から抜けていたため、この script が
    // 生成した本文はすべて "収集元の抜粋 / Source excerpt:" 行の無いプロンプト
    // から書かれていた。LL-117 の「worker と完全に同じ contract」を実際に成立
    // させるための決定論的ガード。
    expect(source).toContain("contentSnippet: e.contentSnippet,");
  });

  it("抜粋の無い entry では本文を生成しない", () => {
    expect(source).toContain(
      'import { hasSufficientBodySourceGrounding } from "../harness/pipeline/source-grounding.ts";',
    );
    expect(source).toContain("if (!hasSufficientBodySourceGrounding(e)) return false;");
  });
});
