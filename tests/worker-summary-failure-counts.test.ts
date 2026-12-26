import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  countSummaryFailures,
  isFinalSummaryDelivery,
  readSummaryFailures,
  SUMMARIZER_ISSUE_KEY,
  SUMMARY_FAILURE_RETENTION_MS,
  SUMMARY_QUEUE_MAX_RETRIES,
} from "../worker/src/summary-cooldown.ts";
import type { SummaryJob } from "../worker/src/summary-queue.ts";

// The dead-letter queue has no consumer, and its backlog is readable only with
// a Cloudflare token. The summarizer therefore records which failures were the
// last delivery, and publishes the counts in /health.

const NOW = Date.parse("2026-12-26T00:00:00.000Z");
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const at = (agoMs: number) => new Date(NOW - agoMs).toISOString();

function job(slug: string): SummaryJob {
  const url = `https://example.com/${slug}`;
  return {
    url,
    publisherContractFingerprint: `sha256:${"a".repeat(64)}`,
    entry: {
      id: slug,
      url,
      title: "Example Paper",
      category: "research",
      source: "arxiv-cs-ai",
      sourceType: "paper",
      contentSnippet:
        "The paper evaluates a new agent planning method across several benchmark environments and reports reliability improvements.",
    },
  };
}

/** A well-formed answer that the validators refuse: it copies the excerpt. */
const REJECTED = {
  titleJa: "エージェント計画手法の評価",
  summaryJa: "複数のベンチマーク環境で新しいエージェント計画手法を評価し、信頼性の向上を報告した。",
  summaryEn: job("x").entry.contentSnippet,
  importance: 2,
  extraTags: [],
};

async function createConsumer() {
  vi.resetModules();
  const { default: worker } = await import("../worker-summarizer/src/index.ts");
  const kv = new Map<string, string>();
  const env = {
    SUMMARY_CACHE: {
      get: vi.fn(async (key: string) => (kv.has(key) ? JSON.parse(kv.get(key)!) : null)),
      put: vi.fn(async (key: string, value: string) => void kv.set(key, value)),
      delete: vi.fn(async (key: string) => void kv.delete(key)),
    } as unknown as KVNamespace,
    ANTHROPIC_API_KEY: "sk-ant-test",
    SUMMARIZE_MODEL: "claude-sonnet-5-5",
  };
  const answer = { current: null as object | null };
  vi.stubGlobal("fetch", vi.fn(async () => {
    if (!answer.current) return new Response("bad request", { status: 400 });
    return Response.json({
      id: "msg_test",
      type: "message",
      role: "assistant",
      model: "claude-sonnet-5-5",
      content: [{ type: "text", text: JSON.stringify(answer.current), citations: null }],
      stop_reason: "end_turn",
      stop_sequence: null,
      usage: { input_tokens: 1, output_tokens: 1 },
    });
  }));
  async function deliver(body: SummaryJob, attempts: number) {
    const ack = vi.fn();
    const retry = vi.fn();
    await worker.queue!(
      { messages: [{ body, attempts, ack, retry }] } as unknown as MessageBatch<SummaryJob>,
      env,
      {} as ExecutionContext,
    );
    return retry.mock.calls.length === 1 ? "retry" : "ack";
  }
  const marker = () =>
    kv.has(SUMMARIZER_ISSUE_KEY) ? JSON.parse(kv.get(SUMMARIZER_ISSUE_KEY)!) as Record<string, unknown> : null;
  const health = async () =>
    (await worker.fetch!(new Request("https://summarizer.example/health"), env, {} as ExecutionContext)).json() as
      Promise<Record<string, unknown>>;
  return { answer, deliver, marker, health, env };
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

describe("the last delivery of a summary job", () => {
  it("is the one after max_retries redeliveries, as the consumer is configured", () => {
    const toml = readFileSync(new URL("../worker-summarizer/wrangler.toml", import.meta.url), "utf8");
    const consumer = toml.slice(toml.indexOf("[[queues.consumers]]"));
    expect(consumer).toMatch(/^dead_letter_queue = "tech-dashboard-summary-dlq"$/m);
    expect(Number(consumer.match(/^max_retries = (\d+)$/m)?.[1])).toBe(SUMMARY_QUEUE_MAX_RETRIES);

    expect(isFinalSummaryDelivery(SUMMARY_QUEUE_MAX_RETRIES)).toBe(false);
    expect(isFinalSummaryDelivery(SUMMARY_QUEUE_MAX_RETRIES + 1)).toBe(true);
  });
});

describe("countSummaryFailures", () => {
  it("counts each URL once by its latest failure, in three kinds that do not overlap", () => {
    const marker = {
      url: "https://example.com/a",
      status: "retry",
      deadLettered: true,
      at: at(MINUTE),
      recentFailures: [
        { url: "https://example.com/a", status: "retry", deadLettered: true, at: at(MINUTE) },
        { url: "https://example.com/b", status: "retry", at: at(2 * MINUTE) },
        { url: "https://example.com/c", status: "rejected", at: at(3 * HOUR) },
        { url: "https://example.com/d", status: "retry", deadLettered: true, at: at(5 * HOUR) },
      ],
    };
    expect(countSummaryFailures(marker, NOW)).toEqual({
      windowHours: 6, total: 4, retry: 1, rejected: 1, deadLettered: 2,
    });
    expect(countSummaryFailures(marker, NOW, 2 * HOUR)).toEqual({
      windowHours: 2, total: 2, retry: 1, rejected: 0, deadLettered: 1,
    });
  });

  it("is all zero for no marker, and ignores a flag that is not `true` or sits on a rejection", () => {
    const zero = { windowHours: 6, total: 0, retry: 0, rejected: 0, deadLettered: 0 };
    expect(countSummaryFailures(null, NOW)).toEqual(zero);
    expect(countSummaryFailures({ recentFailures: "x" }, NOW)).toEqual(zero);
    expect(countSummaryFailures({
      recentFailures: [
        { url: "https://example.com/a", status: "retry", deadLettered: "yes", at: at(MINUTE) },
        { url: "https://example.com/b", status: "rejected", deadLettered: true, at: at(MINUTE) },
      ],
    }, NOW)).toEqual({ windowHours: 6, total: 2, retry: 1, rejected: 1, deadLettered: 0 });
    expect(SUMMARY_FAILURE_RETENTION_MS).toBe(6 * HOUR);
  });
});

describe("the summarizer records the delivery that goes to the dead-letter queue", () => {
  it("marks a retry of the last delivery, and only that one", async () => {
    const consumer = await createConsumer();
    for (const attempts of [1, 2]) {
      expect(await consumer.deliver(job("a"), attempts)).toBe("retry");
      expect(consumer.marker()).not.toHaveProperty("deadLettered");
      expect(readSummaryFailures(consumer.marker(), NOW, HOUR)).toEqual([
        { url: job("a").url, status: "retry", at: at(0) },
      ]);
    }
    expect(await consumer.deliver(job("a"), 3)).toBe("retry");
    expect(consumer.marker()).toMatchObject({ status: "retry", deadLettered: true });
    expect(readSummaryFailures(consumer.marker(), NOW, HOUR)).toEqual([
      { url: job("a").url, status: "retry", at: at(0), deadLettered: true },
    ]);
    // One KV write per failure, as before.
    expect(consumer.env.SUMMARY_CACHE.put).toHaveBeenCalledTimes(3);
  });

  it("does not mark a rejection on the last delivery: it is acked", async () => {
    const consumer = await createConsumer();
    consumer.answer.current = REJECTED;
    expect(await consumer.deliver(job("a"), 3)).toBe("ack");
    expect(consumer.marker()).toMatchObject({ status: "rejected" });
    expect(consumer.marker()).not.toHaveProperty("deadLettered");
  });

  it("keeps the mark while other URLs fail, and drops it when the job is delivered again", async () => {
    const consumer = await createConsumer();
    await consumer.deliver(job("a"), 3);
    vi.setSystemTime(NOW + MINUTE);
    consumer.answer.current = REJECTED;
    await consumer.deliver(job("b"), 1);
    expect(countSummaryFailures(consumer.marker(), NOW + MINUTE)).toMatchObject({
      total: 2, retry: 0, rejected: 1, deadLettered: 1,
    });

    // The publisher enqueued it again after the cooldown: a first delivery.
    vi.setSystemTime(NOW + 3 * HOUR);
    consumer.answer.current = null;
    await consumer.deliver(job("a"), 1);
    expect(countSummaryFailures(consumer.marker(), NOW + 3 * HOUR)).toMatchObject({
      total: 2, retry: 1, rejected: 1, deadLettered: 0,
    });
  });

  it("publishes the counts in /health without the URLs", async () => {
    const consumer = await createConsumer();
    expect(await consumer.health()).toMatchObject({
      recentFailureCount: 0,
      recentFailures: { windowHours: 6, total: 0, retry: 0, rejected: 0, deadLettered: 0 },
    });

    await consumer.deliver(job("a"), 3);
    await consumer.deliver(job("b"), 1);
    consumer.answer.current = REJECTED;
    await consumer.deliver(job("c"), 1);

    const health = await consumer.health();
    expect(health).toMatchObject({
      recentFailureCount: 3,
      recentFailures: { windowHours: 6, total: 3, retry: 1, rejected: 1, deadLettered: 1 },
    });
    const published = JSON.stringify({ ...health, issue: null });
    for (const slug of ["a", "b"]) expect(published).not.toContain(job(slug).url);
  });
});
