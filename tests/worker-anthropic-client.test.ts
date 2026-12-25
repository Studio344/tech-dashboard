/**
 * tests/worker-anthropic-client.test.ts
 *
 * Pins the Anthropic Claude API backend (worker/src/anthropic-client.ts), the
 * only LLM path: the ANTHROPIC_API_KEY requirement, claude-* model chains, the request shape the
 * current models require (no temperature, effort in output_config, server-side
 * refusal fallbacks), and the stop_reason guards that keep refusals and
 * truncated answers out of KV. Also exercises the body Queue consumer end to
 * end on the Anthropic path with a stubbed fetch.
 */
import { describe, expect, it, vi } from "vitest";
import AnthropicSdk from "@anthropic-ai/sdk";
import type Anthropic from "@anthropic-ai/sdk";
import {
  ANTHROPIC_API_KEY_MISSING,
  ANTHROPIC_FALLBACK_BETA,
  AnthropicAnswerError,
  DEFAULT_ANTHROPIC_MODEL,
  buildAnthropicRequest,
  callAnthropicText,
  describeAnthropicFailure,
  extractAnthropicResult,
  parseAnthropicEffort,
  parseModelChain,
  parsePositiveInt,
  readAnthropicKey,
  requireAnthropicKey,
} from "../worker/src/anthropic-client.ts";
import bodyWorker, { resolveBodyLlmConfig } from "../worker-body/src/index.ts";
import summarizerWorker, { resolveSummaryLlmConfig } from "../worker-summarizer/src/index.ts";
import { DEPLOYED_PUBLISHER_FINGERPRINT } from "../worker/src/publisher-contract.ts";
import type { BodyCacheEntry } from "../worker/src/body-cache.ts";

function message(
  overrides: Partial<Anthropic.Beta.Messages.BetaMessage> = {},
): Anthropic.Beta.Messages.BetaMessage {
  return {
    id: "msg_test",
    type: "message",
    role: "assistant",
    model: DEFAULT_ANTHROPIC_MODEL,
    content: [
      { type: "thinking", thinking: "", signature: "sig" },
      { type: "text", text: "Hello ", citations: null },
      { type: "text", text: "world.", citations: null },
    ],
    stop_reason: "end_turn",
    stop_sequence: null,
    stop_details: null,
    usage: { input_tokens: 10, output_tokens: 5 },
    ...overrides,
  } as unknown as Anthropic.Beta.Messages.BetaMessage;
}

/** The error `run` throws; fails the test when it does not throw. */
function caught(run: () => unknown): unknown {
  try {
    run();
  } catch (err) {
    return err;
  }
  throw new Error("expected the call to throw");
}

describe("ANTHROPIC_API_KEY", () => {
  it("reads a trimmed key and treats blank as missing", () => {
    expect(readAnthropicKey({ ANTHROPIC_API_KEY: " sk-ant-test " })).toBe("sk-ant-test");
    expect(readAnthropicKey({ ANTHROPIC_API_KEY: "   " })).toBeNull();
    expect(readAnthropicKey({})).toBeNull();
  });

  it("fails with an explicit setup error when the key is missing", () => {
    expect(requireAnthropicKey({ ANTHROPIC_API_KEY: "sk-ant-test" })).toBe("sk-ant-test");
    expect(() => requireAnthropicKey({})).toThrow(ANTHROPIC_API_KEY_MISSING);
    expect(() => requireAnthropicKey({ ANTHROPIC_API_KEY: "" })).toThrow(/wrangler secret put ANTHROPIC_API_KEY/);
  });
});

describe("parseModelChain", () => {
  it("builds the ordered chain, trimming and de-duplicating", () => {
    expect(parseModelChain("claude-opus-5-5", " claude-sonnet-5-5, claude-opus-5-5 ,,")).toEqual([
      "claude-opus-5-5",
      "claude-sonnet-5-5",
    ]);
    expect(parseModelChain("claude-opus-5-5", undefined)).toEqual(["claude-opus-5-5"]);
  });

  it("rejects non-Claude model ids instead of silently routing elsewhere", () => {
    expect(() => parseModelChain("gpt-5.6-sol", undefined)).toThrow(/only Anthropic Claude model ids/);
    expect(() => parseModelChain("claude-opus-5-5", "gpt-5.6-terra")).toThrow(/gpt-5\.6-terra/);
  });
});

describe("parsePositiveInt", () => {
  it("uses the fallback when unset and rejects invalid numbers", () => {
    expect(parsePositiveInt(undefined, 16000, "X")).toBe(16000);
    expect(parsePositiveInt("4000", 16000, "X")).toBe(4000);
    expect(() => parsePositiveInt("0", 16000, "X")).toThrow(/X must be a positive integer/);
    expect(() => parsePositiveInt("abc", 16000, "X")).toThrow(/X must be a positive integer/);
  });
});

describe("parseAnthropicEffort", () => {
  it("uses the fallback when unset and rejects unknown values loudly", () => {
    expect(parseAnthropicEffort(undefined, "medium")).toBe("medium");
    expect(parseAnthropicEffort(" ", "high")).toBe("high");
    expect(parseAnthropicEffort("xhigh", "medium")).toBe("xhigh");
    expect(() => parseAnthropicEffort("maximum", "medium")).toThrow(/Unsupported Anthropic effort/);
  });
});

describe("buildAnthropicRequest", () => {
  it("sends effort, refusal fallbacks and no sampling parameters", () => {
    const body = buildAnthropicRequest({
      model: DEFAULT_ANTHROPIC_MODEL,
      systemPrompt: "sys",
      userPrompt: "user",
      maxTokens: 16000,
      effort: "medium",
    });
    expect(body).toEqual({
      model: "claude-opus-5-5",
      max_tokens: 16000,
      system: "sys",
      messages: [{ role: "user", content: "user" }],
      output_config: { effort: "medium" },
      betas: [ANTHROPIC_FALLBACK_BETA],
      fallbacks: "default",
    });
    expect(body).not.toHaveProperty("temperature");
    expect(body).not.toHaveProperty("thinking");
  });
});

describe("extractAnthropicResult", () => {
  it("joins visible text blocks and reports the answering model with its usage", () => {
    expect(extractAnthropicResult(message({ model: "claude-opus-4-8" }))).toEqual({
      text: "Hello world.",
      model: "claude-opus-4-8",
      usage: {
        models: [
          {
            model: "claude-opus-4-8",
            inputTokens: 10,
            outputTokens: 5,
            cacheReadTokens: 0,
            cacheWriteTokens: 0,
          },
        ],
        thinkingTokens: null,
      },
    });
  });

  it("reports cached and thinking tokens", () => {
    const { usage } = extractAnthropicResult(
      message({
        usage: {
          input_tokens: 900,
          output_tokens: 700,
          cache_read_input_tokens: 40,
          cache_creation_input_tokens: 60,
          output_tokens_details: { thinking_tokens: 500 },
          // One run: the entry repeats the top level and may lack the model.
          iterations: [{ type: "message", model: null, input_tokens: 900, output_tokens: 700 }],
        },
      } as unknown as Partial<Anthropic.Beta.Messages.BetaMessage>),
    );
    expect(usage).toEqual({
      models: [
        {
          model: DEFAULT_ANTHROPIC_MODEL,
          inputTokens: 900,
          outputTokens: 700,
          cacheReadTokens: 40,
          cacheWriteTokens: 60,
        },
      ],
      thinkingTokens: 500,
    });
  });

  it("counts every model that ran when a refusal fallback answered", () => {
    // The top-level numbers describe only the answering model; the declined
    // model's tokens appear in usage.iterations alone.
    const { usage } = extractAnthropicResult(
      message({
        model: "claude-sonnet-5",
        usage: {
          input_tokens: 100,
          output_tokens: 400,
          cache_read_input_tokens: 800,
          cache_creation_input_tokens: 0,
          iterations: [
            {
              type: "message",
              model: "claude-sonnet-5-5",
              input_tokens: 900,
              output_tokens: 12,
              cache_read_input_tokens: 0,
              cache_creation_input_tokens: 0,
            },
            {
              type: "fallback_message",
              model: "claude-sonnet-5",
              input_tokens: 100,
              output_tokens: 400,
              cache_read_input_tokens: 800,
              cache_creation_input_tokens: 0,
            },
          ],
        },
      } as unknown as Partial<Anthropic.Beta.Messages.BetaMessage>),
    );
    expect(usage?.models).toEqual([
      {
        model: "claude-sonnet-5-5",
        inputTokens: 900,
        outputTokens: 12,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
      },
      {
        model: "claude-sonnet-5",
        inputTokens: 100,
        outputTokens: 400,
        cacheReadTokens: 800,
        cacheWriteTokens: 0,
      },
    ]);
  });

  it("does not credit the answering model with a declined run that names no model", () => {
    const { usage } = extractAnthropicResult(
      message({
        model: "claude-sonnet-5",
        usage: {
          input_tokens: 100,
          output_tokens: 400,
          iterations: [
            { type: "message", model: null, input_tokens: 900, output_tokens: 12 },
            { type: "fallback_message", model: "claude-sonnet-5", input_tokens: 100, output_tokens: 400 },
          ],
        },
      } as unknown as Partial<Anthropic.Beta.Messages.BetaMessage>),
    );
    expect(usage?.models.map((run) => [run.model, run.inputTokens])).toEqual([
      ["unknown", 900],
      ["claude-sonnet-5", 100],
    ]);
  });

  it.each([
    ["no usage", undefined],
    ["no input count", { output_tokens: 5 }],
    ["no output count", { input_tokens: 10 }],
    ["empty runs", { input_tokens: 10, output_tokens: 5, iterations: [null, null] }],
    ["runs that are not objects", { input_tokens: 10, output_tokens: 5, iterations: [10, 5] }],
    ["runs that are not a list", { input_tokens: 10, output_tokens: 5, iterations: "none" }],
  ])("returns the answer with unknown usage when the response carries %s", (_name, usage) => {
    const result = extractAnthropicResult(
      message({ usage } as unknown as Partial<Anthropic.Beta.Messages.BetaMessage>),
    );
    expect(result.text).toBe("Hello world.");
    expect(result.usage).toBeNull();
  });

  it("throws on a refusal and on a max_tokens truncation", () => {
    expect(() =>
      extractAnthropicResult(
        message({
          stop_reason: "refusal",
          stop_details: { type: "refusal", category: "cyber", explanation: null },
        } as unknown as Partial<Anthropic.Beta.Messages.BetaMessage>),
      ),
    ).toThrow(/anthropic refusal \(category=cyber\)/);
    expect(() => extractAnthropicResult(message({ stop_reason: "max_tokens" }))).toThrow(
      /truncated at max_tokens/,
    );
  });

  it("keeps the usage of a refused or truncated answer on the error", () => {
    const usage = {
      models: [
        {
          model: DEFAULT_ANTHROPIC_MODEL,
          inputTokens: 10,
          outputTokens: 5,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
        },
      ],
      thinkingTokens: null,
    };
    const refusal = caught(() =>
      extractAnthropicResult(
        message({
          stop_reason: "refusal",
          stop_details: { type: "refusal", category: "cyber", explanation: null },
        } as unknown as Partial<Anthropic.Beta.Messages.BetaMessage>),
      ),
    );
    expect(refusal).toBeInstanceOf(AnthropicAnswerError);
    expect(refusal).toMatchObject({ usage });
    expect(describeAnthropicFailure(refusal)).toBe("refusal:cyber");

    const truncated = caught(() => extractAnthropicResult(message({ stop_reason: "max_tokens" })));
    expect(truncated).toBeInstanceOf(AnthropicAnswerError);
    expect(truncated).toMatchObject({ usage });
    expect(describeAnthropicFailure(truncated)).toBe("max_tokens");
  });
});

describe("describeAnthropicFailure", () => {
  const request = {
    model: "claude-opus-5-5",
    systemPrompt: "s",
    userPrompt: "u",
    maxTokens: 100,
    effort: "low",
  } as const;

  async function failureOf(fetchImpl: typeof fetch, timeoutMs = 1000): Promise<string> {
    const client = new AnthropicSdk({ apiKey: "unused", authToken: null, fetch: fetchImpl, maxRetries: 0 });
    const error = await callAnthropicText(request, { anthropicKey: "unused", timeoutMs, client }).then(
      () => {
        throw new Error("the call was expected to fail");
      },
      (err: unknown) => err,
    );
    return describeAnthropicFailure(error);
  }

  it("names the HTTP status, a timeout and a lost connection of a real SDK call", async () => {
    await expect(
      failureOf(async () =>
        Response.json(
          { type: "error", error: { type: "overloaded_error", message: "Overloaded" } },
          { status: 529 },
        ),
      ),
    ).resolves.toBe("http-529");
    await expect(
      failureOf(
        (_url, init) =>
          new Promise((_resolve, reject) => {
            init?.signal?.addEventListener("abort", () =>
              reject(new DOMException("The operation was aborted.", "AbortError")),
            );
          }),
        20,
      ),
    ).resolves.toBe("timeout");
    await expect(
      failureOf(async () => {
        throw new TypeError("fetch failed");
      }),
    ).resolves.toBe("connection");
  });

  it("does not guess for an error that is not an API failure", () => {
    expect(describeAnthropicFailure(new Error("boom"))).toBe("other");
  });
});

describe("callAnthropicText", () => {
  it("passes the built request and per-call timeout to the client", async () => {
    const create = vi.fn(async () => message());
    const client = { beta: { messages: { create } } } as unknown as Pick<Anthropic, "beta">;
    const result = await callAnthropicText(
      { model: "claude-opus-5-5", systemPrompt: "s", userPrompt: "u", maxTokens: 100, effort: "low" },
      { anthropicKey: "unused", timeoutMs: 1234, client },
    );
    expect(result.text).toBe("Hello world.");
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({ model: "claude-opus-5-5", output_config: { effort: "low" } }),
      { timeout: 1234, maxRetries: 0 },
    );
  });
});

describe("consumer LLM config", () => {
  const kv = { get: async () => null, put: async () => {} } as unknown as KVNamespace;

  it("throws the setup error when the key is missing", () => {
    expect(() => resolveSummaryLlmConfig({ SUMMARY_CACHE: kv })).toThrow(ANTHROPIC_API_KEY_MISSING);
    expect(() => resolveBodyLlmConfig({ SUMMARY_CACHE: kv })).toThrow(ANTHROPIC_API_KEY_MISSING);
  });

  it("runs both consumers on Claude Opus 5.5 with their own budgets", () => {
    const summary = resolveSummaryLlmConfig({ SUMMARY_CACHE: kv, ANTHROPIC_API_KEY: "sk-ant-test" });
    expect(summary).toEqual({
      anthropicKey: "sk-ant-test",
      effort: "medium",
      chain: ["claude-opus-5-5"],
      maxTokens: 16000,
    });

    const body = resolveBodyLlmConfig({
      SUMMARY_CACHE: kv,
      ANTHROPIC_API_KEY: "sk-ant-test",
      BODY_EFFORT: "xhigh",
      BODY_MAX_TOKENS: "20000",
    });
    expect(body).toEqual({
      anthropicKey: "sk-ant-test",
      effort: "xhigh",
      chain: ["claude-opus-5-5"],
      maxTokens: 20000,
    });
  });

  it("rejects a leftover non-Claude model setting", () => {
    expect(() =>
      resolveSummaryLlmConfig({ SUMMARY_CACHE: kv, ANTHROPIC_API_KEY: "sk-ant-test", SUMMARIZE_MODEL: "gpt-5.6-sol" }),
    ).toThrow(/only Anthropic Claude model ids/);
  });

  it("reports the Anthropic provider on /health", async () => {
    const response = await summarizerWorker.fetch!(
      new Request("https://tech-dashboard-summarizer.example/health"),
      { SUMMARY_CACHE: kv, ANTHROPIC_API_KEY: "sk-ant-test" },
      {} as ExecutionContext,
    );
    expect(response.status).toBe(200);
    const health = (await response.json()) as Record<string, unknown>;
    expect(health).toMatchObject({
      ok: true,
      provider: "anthropic",
      model: "claude-opus-5-5",
      effort: "medium",
      anthropicSecretConfigured: true,
      configError: null,
    });
    expect(health).not.toHaveProperty("copilotSecretConfigured");
  });

  it("reports ok: false with the setup error on /health when the key is missing", async () => {
    for (const [worker, url] of [
      [summarizerWorker, "https://tech-dashboard-summarizer.example/health"],
      [bodyWorker, "https://tech-dashboard-body.example/health"],
    ] as const) {
      const response = await worker.fetch!(new Request(url), { SUMMARY_CACHE: kv } as never, {} as ExecutionContext);
      expect(response.status, url).toBe(503);
      await expect(response.json()).resolves.toMatchObject({
        ok: false,
        anthropicSecretConfigured: false,
        configError: ANTHROPIC_API_KEY_MISSING,
      });
    }
  });
});

describe("body Queue consumer on the Anthropic path", () => {
  const entry = {
    id: "anthropic-body-test",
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

  it("generates both bodies through the Messages API", async () => {
    const ack = vi.fn();
    const retry = vi.fn();
    const put = vi.fn(async (_key: string, _value: string) => {});
    const requests: Array<{ url: string; headers: Headers; body: Record<string, unknown> }> = [];
    const texts = [
      "GLM-5.2をCloudflare Workers AIで試す手順を記事に沿って説明する。".repeat(8),
      "The article walks through running GLM-5.2 on Cloudflare Workers AI. ".repeat(8),
    ];
    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const request = input instanceof Request ? input : new Request(input, init);
      const body = (await request.json()) as Record<string, unknown>;
      requests.push({ url: request.url, headers: request.headers, body });
      const text = texts[requests.length - 1];
      if (!text) throw new Error("unexpected model request");
      return Response.json(message({ content: [{ type: "text", text, citations: null }] } as never));
    });
    const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.stubGlobal("fetch", fetchMock);
    try {
      await bodyWorker.queue!(
        {
          messages: [{
            body: {
              url: entry.url,
              // An old fingerprint skips article chat, so exactly two calls run.
              publisherContractFingerprint: `sha256:${"e".repeat(64)}`,
              entry,
            },
            ack,
            retry,
          }],
        } as unknown as MessageBatch,
        {
          SUMMARY_CACHE: { get: async () => null, put } as unknown as KVNamespace,
          ANTHROPIC_API_KEY: "sk-ant-test",
        },
        {} as ExecutionContext,
      );
    } finally {
      vi.unstubAllGlobals();
      warning.mockRestore();
    }

    expect(retry).not.toHaveBeenCalled();
    expect(ack).toHaveBeenCalledOnce();
    expect(requests).toHaveLength(2);
    for (const request of requests) {
      expect(new URL(request.url).pathname).toBe("/v1/messages");
      // SDK 1.x sends the API key as a bearer credential.
      expect(request.headers.get("authorization")).toBe("Bearer sk-ant-test");
      expect(request.headers.get("anthropic-beta")).toContain(ANTHROPIC_FALLBACK_BETA);
      expect(request.body).toMatchObject({
        model: "claude-opus-5-5",
        max_tokens: 16000,
        output_config: { effort: "high" },
        fallbacks: "default",
      });
      expect(request.body).not.toHaveProperty("temperature");
    }
    const writes = put.mock.calls
      .filter(([key]) => key !== "body.issue.v1")
      .map(([, value]) => JSON.parse(value) as BodyCacheEntry);
    expect(writes).toHaveLength(1);
    expect(writes[0]?.model).toBe("claude-opus-5-5");
    expect(writes[0]?.bodyJa).toContain("GLM-5.2");
    expect(writes[0]?.bodyEn).toContain("GLM-5.2");
    expect(writes[0]?.publisherContractFingerprint).not.toBe(DEPLOYED_PUBLISHER_FINGERPRINT);
  });
});
