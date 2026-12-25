import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { bodyEnqueueAllowance } from "../worker/src/body-queue.ts";
import { recentRetryCooldownUrls } from "../worker/src/index.ts";
import { cacheKeyForUrl, type CacheEntry } from "../worker/src/kv-cache.ts";
import {
  MAX_SUMMARY_FAILURES,
  SUMMARIZER_ISSUE_KEY,
  SUMMARY_FAILURE_RETENTION_MS,
} from "../worker/src/summary-cooldown.ts";
import type { SummaryJob } from "../worker/src/summary-queue.ts";

// Big bets 07, stage 2: do not pay for the same summary again and again.

const NOW = Date.parse("2026-12-24T03:00:00.000Z");
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const FINGERPRINT = `sha256:${"a".repeat(64)}`;
const CAP_ERROR = "KV put() limit exceeded for the day.";

const GOOD = {
  titleJa: "エージェント計画手法の評価",
  summaryJa: "複数のベンチマーク環境で新しいエージェント計画手法を評価し、信頼性の向上を報告した。",
  summaryEn: "Researchers tested a new way for agents to plan and saw steadier results.",
  importance: 2,
  extraTags: [],
};
/** Well formed, but the validators refuse a summary that copies the excerpt. */
const SNIPPET =
  "The paper evaluates a new agent planning method across several benchmark environments and reports reliability improvements.";
const REJECTED = { ...GOOD, summaryEn: SNIPPET };

function job(slug: string): SummaryJob {
  const url = `https://example.com/${slug}`;
  return {
    url,
    publisherContractFingerprint: FINGERPRINT,
    entry: {
      id: slug,
      url,
      title: "Example Paper",
      category: "research",
      source: "arxiv-cs-ai",
      sourceType: "paper",
      contentSnippet: SNIPPET,
    },
  };
}

function stored(overrides: Partial<CacheEntry> = {}): CacheEntry {
  return {
    ...GOOD,
    importance: 2,
    bodyJa: "",
    bodyEn: "",
    model: "claude-sonnet-5-5",
    cachedAt: new Date(NOW - HOUR).toISOString(),
    publisherContractFingerprint: FINGERPRINT,
    ...overrides,
  };
}

interface Marker {
  status?: string;
  url?: string;
  recentFailures?: Array<{ url: string; status: string; at: string }>;
}

/** One consumer isolate: module state starts fresh with every call. */
async function createConsumer() {
  vi.resetModules();
  const { default: worker } = await import("../worker-summarizer/src/index.ts");
  const kv = new Map<string, string>();
  const state = { putError: null as string | null, getError: null as string | null };
  const put = vi.fn(async (key: string, value: string, _options?: { expirationTtl?: number }) => {
    if (state.putError) throw new Error(state.putError);
    kv.set(key, value);
  });
  const env = {
    SUMMARY_CACHE: {
      get: vi.fn(async (key: string) => {
        if (state.getError) throw new Error(state.getError);
        return kv.has(key) ? JSON.parse(kv.get(key)!) : null;
      }),
      put,
      delete: vi.fn(async (key: string) => void kv.delete(key)),
    } as unknown as KVNamespace,
    ANTHROPIC_API_KEY: "sk-ant-test",
    SUMMARIZE_MODEL: "claude-sonnet-5-5",
  };
  const answers = { current: GOOD as object | null };
  const api = vi.fn(async () => {
    if (!answers.current) return new Response("bad request", { status: 400 });
    return Response.json({
      id: "msg_test",
      type: "message",
      role: "assistant",
      model: "claude-sonnet-5-5",
      content: [{ type: "text", text: JSON.stringify(answers.current), citations: null }],
      stop_reason: "end_turn",
      stop_sequence: null,
      usage: { input_tokens: 1, output_tokens: 1 },
    });
  });
  vi.stubGlobal("fetch", api);
  async function deliver(body: SummaryJob) {
    const ack = vi.fn();
    const retry = vi.fn();
    const before = api.mock.calls.length;
    vi.mocked(console.log).mockClear();
    await worker.queue!(
      { messages: [{ body, ack, retry }] } as unknown as MessageBatch<SummaryJob>,
      env,
      {} as ExecutionContext,
    );
    const generated = api.mock.calls.length - before;
    expect(ack.mock.calls.length + retry.mock.calls.length).toBe(1);
    // Every delivery leaves one usage record, also one that generated nothing.
    const records = vi.mocked(console.log).mock.calls.flat().filter((logged) => typeof logged === "object");
    expect(records).toMatchObject([{ url: body.url, callCount: generated }]);
    return { settled: ack.mock.calls.length === 1 ? "ack" : "retry", generated };
  }
  const marker = () =>
    kv.has(SUMMARIZER_ISSUE_KEY)
      ? (JSON.parse(kv.get(SUMMARIZER_ISSUE_KEY)!) as Marker)
      : null;
  return { worker, env, kv, put, state, answers, deliver, marker };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("summarizer checks KV before it generates", () => {
  it("acks a job whose summary is already stored, without a Claude call or a KV write", async () => {
    const consumer = await createConsumer();
    const key = await cacheKeyForUrl(job("a").url);
    consumer.kv.set(key, JSON.stringify(stored()));

    expect(await consumer.deliver(job("a"))).toEqual({ settled: "ack", generated: 0 });
    expect(consumer.put).not.toHaveBeenCalled();
    expect(JSON.parse(consumer.kv.get(key)!)).toEqual(stored());
  });

  it("generates once when the same job is queued twice", async () => {
    const consumer = await createConsumer();
    expect(await consumer.deliver(job("a"))).toEqual({ settled: "ack", generated: 1 });
    expect(await consumer.deliver(job("a"))).toEqual({ settled: "ack", generated: 0 });
  });

  it.each([
    ["another publisher contract", { publisherContractFingerprint: `sha256:${"b".repeat(64)}` }],
    ["a summary the validators refuse", { summaryEn: SNIPPET }],
    ["the deterministic fallback", { model: "deterministic-fallback" }],
    ["an empty Japanese title", { titleJa: "" }],
  ])("still generates when KV holds %s, which the publisher would not use", async (_name, overrides) => {
    const consumer = await createConsumer();
    consumer.kv.set(await cacheKeyForUrl(job("a").url), JSON.stringify(stored(overrides)));
    expect(await consumer.deliver(job("a"))).toEqual({ settled: "ack", generated: 1 });
  });

  it("does not generate when KV cannot be read, and leaves the job to the Queue", async () => {
    const consumer = await createConsumer();
    consumer.state.getError = "KV GET failed: 500";
    expect(await consumer.deliver(job("a"))).toEqual({ settled: "retry", generated: 0 });
  });
});

describe("summarizer stops generating once the daily KV write cap is reached", () => {
  it("pays for one summary, then acks without generating until 00:00 UTC", async () => {
    const consumer = await createConsumer();
    consumer.state.putError = CAP_ERROR;
    expect(await consumer.deliver(job("a"))).toEqual({ settled: "ack", generated: 1 });
    expect(await consumer.deliver(job("a"))).toEqual({ settled: "ack", generated: 0 });
    expect(await consumer.deliver(job("b"))).toEqual({ settled: "ack", generated: 0 });

    vi.setSystemTime(Date.parse("2026-12-24T23:59:59.000Z"));
    expect(await consumer.deliver(job("a"))).toEqual({ settled: "ack", generated: 0 });

    vi.setSystemTime(Date.parse("2026-12-25T00:00:00.000Z"));
    consumer.state.putError = null;
    expect(await consumer.deliver(job("a"))).toEqual({ settled: "ack", generated: 1 });
    expect(consumer.kv.has(await cacheKeyForUrl(job("a").url))).toBe(true);
  });

  it("learns about the cap from a failed issue marker too", async () => {
    const consumer = await createConsumer();
    consumer.answers.current = REJECTED;
    consumer.state.putError = CAP_ERROR;
    expect((await consumer.deliver(job("a"))).generated).toBe(2);
    expect((await consumer.deliver(job("b"))).generated).toBe(0);
  });

  it("learns about the cap from the marker that a success updates", async () => {
    const consumer = await createConsumer();
    consumer.answers.current = REJECTED;
    await consumer.deliver(job("a"));
    await consumer.deliver(job("b"));
    consumer.answers.current = GOOD;
    // The summary of "b" is the last write that KV takes today.
    const key = await cacheKeyForUrl(job("b").url);
    consumer.put.mockImplementation(async (written: string, value: string) => {
      if (written !== key) throw new Error(CAP_ERROR);
      consumer.kv.set(written, value);
    });
    expect(await consumer.deliver(job("b"))).toEqual({ settled: "ack", generated: 1 });
    expect((await consumer.deliver(job("c"))).generated).toBe(0);
  });

  it("pauses when only the summary write fails, and does not call the job a failure", async () => {
    const consumer = await createConsumer();
    const key = await cacheKeyForUrl(job("a").url);
    consumer.put.mockImplementation(async (written: string, value: string) => {
      if (written === key) throw new Error(CAP_ERROR);
      consumer.kv.set(written, value);
    });
    await consumer.deliver(job("a"));
    expect(consumer.marker()).toMatchObject({ status: "deferred", recentFailures: [] });
    expect((await consumer.deliver(job("b"))).generated).toBe(0);
  });

  it("waits minutes, not a day, when the cap error arrives just after the reset", async () => {
    const consumer = await createConsumer();
    vi.setSystemTime(Date.parse("2026-12-25T00:00:20.000Z"));
    consumer.state.putError = CAP_ERROR;
    expect((await consumer.deliver(job("a"))).generated).toBe(1);
    expect((await consumer.deliver(job("a"))).generated).toBe(0);
    vi.setSystemTime(Date.parse("2026-12-25T00:10:20.000Z"));
    expect((await consumer.deliver(job("a"))).generated).toBe(1);
  });

  it("does not treat another KV write error as the daily cap", async () => {
    const consumer = await createConsumer();
    consumer.state.putError = "KV PUT failed: 429 Too Many Requests";
    expect(await consumer.deliver(job("a"))).toEqual({ settled: "retry", generated: 1 });
    expect((await consumer.deliver(job("b"))).generated).toBe(1);
  });

  it("does not take a rejected article for the cap because its URL quotes the cap error", async () => {
    const consumer = await createConsumer();
    consumer.answers.current = REJECTED;
    // The feed chooses the URL, and the RSS collector keeps it as it is.
    await consumer.deliver(job(CAP_ERROR));
    expect(consumer.marker()).toMatchObject({ status: "rejected", url: job(CAP_ERROR).url });
    expect((await consumer.deliver(job("b"))).generated).toBe(2);
  });
});

describe("the 2 hour cooldown covers every recent failure, not only the latest", () => {
  it("keeps each failed URL, newest first, with one KV write per failure", async () => {
    const consumer = await createConsumer();
    consumer.answers.current = REJECTED;
    for (const slug of ["a", "b", "c"]) {
      await consumer.deliver(job(slug));
      vi.setSystemTime(Date.now() + MINUTE);
    }
    expect(consumer.put).toHaveBeenCalledTimes(3);
    expect(consumer.marker()).toMatchObject({ status: "rejected", url: job("c").url });
    expect(consumer.marker()!.recentFailures!.map(({ url }) => url)).toEqual(
      ["c", "b", "a"].map((slug) => job(slug).url),
    );
    expect(recentRetryCooldownUrls(consumer.marker(), Date.now(), 2 * HOUR)).toEqual(
      new Set(["c", "b", "a"].map((slug) => job(slug).url)),
    );
  });

  it("records an API failure like a rejection and lists a repeated URL once", async () => {
    const consumer = await createConsumer();
    consumer.answers.current = null;
    expect((await consumer.deliver(job("a"))).settled).toBe("retry");
    vi.setSystemTime(NOW + 2 * MINUTE);
    await consumer.deliver(job("a"));
    expect(consumer.marker()!.recentFailures).toEqual([
      { url: job("a").url, status: "retry", at: new Date(NOW + 2 * MINUTE).toISOString() },
    ]);
  });

  it("drops only the URL that succeeded", async () => {
    const consumer = await createConsumer();
    consumer.answers.current = REJECTED;
    await consumer.deliver(job("a"));
    await consumer.deliver(job("b"));
    consumer.answers.current = GOOD;
    await consumer.deliver(job("b"));
    expect(consumer.marker()!.status).toBeUndefined();
    expect(recentRetryCooldownUrls(consumer.marker(), NOW, 2 * HOUR)).toEqual(new Set([job("a").url]));

    const alone = await createConsumer();
    alone.answers.current = REJECTED;
    await alone.deliver(job("a"));
    alone.answers.current = GOOD;
    await alone.deliver(job("a"));
    expect(alone.marker()).toBeNull();
  });

  it("clears the failure of a job whose summary turns out to be stored", async () => {
    const consumer = await createConsumer();
    consumer.answers.current = REJECTED;
    await consumer.deliver(job("a"));
    consumer.kv.set(await cacheKeyForUrl(job("a").url), JSON.stringify(stored()));
    expect((await consumer.deliver(job("a"))).generated).toBe(0);
    expect(consumer.marker()).toBeNull();
  });

  it("lets every version of the marker expire", async () => {
    const consumer = await createConsumer();
    consumer.answers.current = REJECTED;
    await consumer.deliver(job("a"));
    await consumer.deliver(job("b"));
    consumer.answers.current = GOOD;
    await consumer.deliver(job("b"));
    const writes = consumer.put.mock.calls.filter(([key]) => key === SUMMARIZER_ISSUE_KEY);
    expect(writes).toHaveLength(3);
    for (const [, , options] of writes) {
      expect(options).toEqual({ expirationTtl: SUMMARY_FAILURE_RETENTION_MS / 1000 });
    }
  });

  it("carries over the marker of the previous version and drops old or surplus records", async () => {
    const consumer = await createConsumer();
    consumer.answers.current = REJECTED;
    consumer.kv.set(SUMMARIZER_ISSUE_KEY, JSON.stringify({
      status: "retry",
      url: job("old-format").url,
      at: new Date(NOW - MINUTE).toISOString(),
      recentFailures: [
        { url: job("expired").url, status: "retry", at: new Date(NOW - SUMMARY_FAILURE_RETENTION_MS - 1).toISOString() },
        ...Array.from({ length: MAX_SUMMARY_FAILURES + 5 }, (_, i) => ({
          url: job(`many-${i}`).url,
          status: "rejected",
          at: new Date(NOW - 2 * MINUTE).toISOString(),
        })),
      ],
    }));
    await consumer.deliver(job("new"));
    const urls = consumer.marker()!.recentFailures!.map(({ url }) => url);
    expect(urls).toHaveLength(MAX_SUMMARY_FAILURES);
    expect(urls.slice(0, 2)).toEqual([job("new").url, job("old-format").url]);
    expect(urls).not.toContain(job("expired").url);
  });

  it("applies the cooldown per URL and ignores malformed records", () => {
    const at = (ms: number) => new Date(ms).toISOString();
    const issue = {
      status: "deferred",
      url: "https://example.com/deferred",
      at: at(NOW),
      recentFailures: [
        { url: "https://example.com/recent", status: "rejected", at: at(NOW - HOUR) },
        { url: "https://example.com/old", status: "retry", at: at(NOW - 2 * HOUR - 1) },
        { url: "https://example.com/deferred", status: "deferred", at: at(NOW) },
        { url: "https://example.com/bad-date", status: "retry", at: "soon" },
        { status: "retry", at: at(NOW) },
        null,
        "x",
      ],
    };
    expect(recentRetryCooldownUrls(issue, NOW, 2 * HOUR)).toEqual(
      new Set(["https://example.com/recent"]),
    );
    expect(recentRetryCooldownUrls(issue, NOW, 0).size).toBe(0);
    expect(recentRetryCooldownUrls({ recentFailures: "x" }, NOW, 2 * HOUR).size).toBe(0);
  });

  it("shows the number of recent failures on /health, not the list", async () => {
    const consumer = await createConsumer();
    consumer.answers.current = REJECTED;
    await consumer.deliver(job("a"));
    await consumer.deliver(job("b"));
    const response = await consumer.worker.fetch!(
      new Request("https://summarizer.example/health") as never,
      consumer.env,
      {} as ExecutionContext,
    );
    const health = (await response.json()) as { issue: Marker; recentFailureCount: number };
    expect(health.recentFailureCount).toBe(2);
    expect(health.issue).toMatchObject({ status: "rejected", url: job("b").url });
    expect(health.issue.recentFailures).toBeUndefined();
  });
});

describe("cooling summaries do not turn into extra body jobs", () => {
  it("gives the body lane the same slots as if the cooling jobs had been sent", () => {
    // 35 shared slots, 10 eligible summaries, 8 of them cooling.
    expect(bodyEnqueueAllowance(35, 2, 35, 8)).toBe(bodyEnqueueAllowance(35, 10, 35));
    expect(bodyEnqueueAllowance(35, 35, 35, 20)).toBe(0);
    // Without cooling jobs: 33 free slots pay for five bodies.
    expect(bodyEnqueueAllowance(35, 2, 10, 0)).toBe(5);
  });
});
