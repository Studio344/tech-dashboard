import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  BODY_FAILURE_RETENTION_MS,
  BODY_ISSUE_KEY,
  BODY_QUEUE_MAX_RETRIES,
  countBodyFailures,
  isFinalBodyDelivery,
  readBodyFailures,
} from "../worker/src/body-failures.ts";
import {
  countSummaryFailures,
  SUMMARY_FAILURE_RETENTION_MS,
} from "../worker/src/summary-cooldown.ts";
import type { BodyJob } from "../worker/src/body-generate.ts";
import bodyWorker from "../worker-body/src/index.ts";

// A body job that the validators refuse is acked (BodyRejectedError), so it
// never reaches the dead-letter queue: nothing counted it. The consumer keeps
// the failures of the last six hours in its marker, and /health and the
// publisher's health.bodyFailures publish the counts, in the shape the
// summarizer already uses.

const NOW = Date.parse("2026-12-28T10:00:00.000Z");
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const at = (agoMs: number) => new Date(NOW - agoMs).toISOString();

const SNIPPET =
  "The source gives a step-by-step walkthrough for running GLM-5.2 on Cloudflare Workers AI, including setup and cost constraints.";
const JA_COMPLETE = "GLM-5.2をCloudflare Workers AIで試す手順を記事に沿って説明する。".repeat(8);
const EN_COMPLETE = "The article walks through running GLM-5.2 on Cloudflare Workers AI. ".repeat(8);

/** A job with enough source to write from, or with none (`thin`). */
function job(slug: string, thin = false): BodyJob {
  const url = `https://example.com/${slug}`;
  return {
    url,
    publisherContractFingerprint: undefined,
    entry: {
      id: slug,
      url,
      title: "GLM-5.2 on Cloudflare Workers AI",
      titleJa: "Cloudflare Workers AI で GLM-5.2 を試す",
      titleEn: "Trying GLM-5.2 on Cloudflare Workers AI",
      category: "local-llm",
      source: "qiita-llm",
      sourceType: "community",
      summaryJa: "Cloudflare Workers AI で GLM-5.2 を無料で試す手順を解説する。",
      summaryEn: "A walkthrough of running GLM-5.2 for free on Cloudflare Workers AI.",
      contentSnippet: thin ? "" : SNIPPET,
      tags: ["llm", "cloudflare", "glm"],
      publishedAt: "2026-12-27T10:00:00.000Z",
    },
  } as BodyJob;
}

type ModelMode = "down" | "ok";

function createConsumer() {
  const kv = new Map<string, string>();
  const bodyPutError = { current: null as Error | null };
  const env = {
    SUMMARY_CACHE: {
      get: vi.fn(async (key: string) => (kv.has(key) ? JSON.parse(kv.get(key)!) : null)),
      put: vi.fn(async (key: string, value: string) => {
        if (key.startsWith("b:") && bodyPutError.current) throw bodyPutError.current;
        kv.set(key, value);
      }),
      delete: vi.fn(async (key: string) => void kv.delete(key)),
    } as unknown as KVNamespace,
    ANTHROPIC_API_KEY: "sk-ant-test",
    BODY_MODEL: "claude-sonnet-5-5",
  };
  const model = { current: "down" as ModelMode, calls: 0 };
  vi.stubGlobal("fetch", vi.fn(async () => {
    model.calls += 1;
    if (model.current === "down") {
      return Response.json(
        { type: "error", error: { type: "overloaded_error", message: "Overloaded" } },
        { status: 529 },
      );
    }
    return Response.json({
      id: "msg_test",
      type: "message",
      role: "assistant",
      model: "claude-sonnet-5-5",
      // Japanese body first, English body second.
      content: [{ type: "text", text: model.calls % 2 === 1 ? JA_COMPLETE : EN_COMPLETE, citations: null }],
      stop_reason: "end_turn",
      stop_sequence: null,
      usage: { input_tokens: 10, output_tokens: 20 },
    });
  }));
  async function deliver(body: BodyJob, attempts = 1): Promise<"ack" | "retry"> {
    const ack = vi.fn();
    const retry = vi.fn();
    model.calls = 0;
    await bodyWorker.queue!(
      { messages: [{ body, attempts, ack, retry }] } as unknown as MessageBatch<BodyJob>,
      env,
      {} as ExecutionContext,
    );
    expect(ack.mock.calls.length + retry.mock.calls.length).toBe(1);
    return retry.mock.calls.length === 1 ? "retry" : "ack";
  }
  const marker = () =>
    kv.has(BODY_ISSUE_KEY) ? (JSON.parse(kv.get(BODY_ISSUE_KEY)!) as Record<string, unknown>) : null;
  const health = async () => {
    const response = await bodyWorker.fetch!(
      new Request("https://tech-dashboard-body.example/health"),
      env,
      {} as ExecutionContext,
    );
    return { status: response.status, body: (await response.json()) as Record<string, unknown> };
  };
  const issueWrites = () =>
    (env.SUMMARY_CACHE.put as unknown as ReturnType<typeof vi.fn>).mock.calls.filter(
      ([key]) => key === BODY_ISSUE_KEY,
    ).length;
  return { kv, model, bodyPutError, deliver, marker, health, issueWrites };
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

describe("the last delivery of a body job", () => {
  it("is the one after max_retries redeliveries, as the consumer is configured", () => {
    const toml = readFileSync(new URL("../worker-body/wrangler.toml", import.meta.url), "utf8");
    const consumer = toml.slice(toml.indexOf("[[queues.consumers]]"));
    expect(consumer).toMatch(/^dead_letter_queue = "tech-dashboard-body-dlq"$/m);
    expect(Number(consumer.match(/^max_retries = (\d+)$/m)?.[1])).toBe(BODY_QUEUE_MAX_RETRIES);

    expect(isFinalBodyDelivery(BODY_QUEUE_MAX_RETRIES)).toBe(false);
    expect(isFinalBodyDelivery(BODY_QUEUE_MAX_RETRIES + 1)).toBe(true);
  });
});

describe("countBodyFailures", () => {
  const marker = {
    url: "https://example.com/a",
    status: "rejected",
    at: at(MINUTE),
    recentFailures: [
      { url: "https://example.com/a", status: "rejected", at: at(MINUTE) },
      { url: "https://example.com/b", status: "retry", at: at(2 * MINUTE) },
      { url: "https://example.com/c", status: "retry", deadLettered: true, at: at(3 * MINUTE) },
      // An older record of a URL already listed: the latest one counts.
      { url: "https://example.com/a", status: "retry", deadLettered: true, at: at(HOUR) },
      // A rejection is acked, so it never reaches the dead-letter queue.
      { url: "https://example.com/d", status: "rejected", deadLettered: true, at: at(5 * HOUR) },
      { url: "https://example.com/too-old", status: "rejected", at: at(BODY_FAILURE_RETENTION_MS + 1) },
      { url: "https://example.com/unknown-status", status: "deferred", at: at(MINUTE) },
      { url: 7, status: "rejected", at: at(MINUTE) },
      null,
    ],
  };

  it("counts each URL once by its latest failure, in three kinds that do not overlap", () => {
    expect(countBodyFailures(marker, NOW)).toEqual({
      windowHours: 6,
      total: 4,
      retry: 1,
      rejected: 2,
      deadLettered: 1,
    });
    expect(readBodyFailures(marker, NOW).map(({ url }) => url)).toEqual([
      "https://example.com/a",
      "https://example.com/b",
      "https://example.com/c",
      "https://example.com/d",
    ]);
  });

  it("counts exactly as the summary counts do, over the same window", () => {
    expect(BODY_FAILURE_RETENTION_MS).toBe(SUMMARY_FAILURE_RETENTION_MS);
    expect(countBodyFailures(marker, NOW)).toEqual(countSummaryFailures(marker, NOW));
  });

  it("is all zeros for no marker and for a marker that is not a record", () => {
    const zero = { windowHours: 6, total: 0, retry: 0, rejected: 0, deadLettered: 0 };
    for (const value of [null, undefined, "text", 3, [], { recentFailures: "no list" }]) {
      expect(countBodyFailures(value, NOW)).toEqual(zero);
    }
  });
});

describe("the body consumer records its failures for the counts", () => {
  it("lists a rejected job, and /health counts it without giving the URL list away", async () => {
    const consumer = createConsumer();

    expect(await consumer.deliver(job("thin", true))).toBe("ack");

    expect(consumer.model.calls).toBe(0);
    expect(consumer.marker()).toMatchObject({
      status: "rejected",
      url: "https://example.com/thin",
      recentFailures: [{ url: "https://example.com/thin", status: "rejected", at: at(0) }],
    });
    // The list rides in the marker's own write.
    expect(consumer.issueWrites()).toBe(1);

    const { status, body } = await consumer.health();
    expect(status).toBe(200);
    expect(body.recentFailures).toEqual({ windowHours: 6, total: 1, retry: 0, rejected: 1, deadLettered: 0 });
    expect(body.issue).toMatchObject({ status: "rejected", url: "https://example.com/thin" });
    expect(body.issue).not.toHaveProperty("recentFailures");
    expect(body.issueSeverity).toBe("warn");
  });

  it("tells a retry that waits for a redelivery from one that went to the dead-letter queue", async () => {
    const consumer = createConsumer();

    expect(await consumer.deliver(job("waiting"), 1)).toBe("retry");
    expect(consumer.marker()?.recentFailures).toEqual([
      { url: "https://example.com/waiting", status: "retry", at: at(0) },
    ]);
    expect(consumer.marker()).not.toHaveProperty("deadLettered");

    vi.setSystemTime(NOW + MINUTE);
    expect(await consumer.deliver(job("dead"), BODY_QUEUE_MAX_RETRIES + 1)).toBe("retry");
    expect(consumer.marker()).toMatchObject({ status: "retry", deadLettered: true });
    expect(consumer.marker()?.recentFailures).toEqual([
      { url: "https://example.com/dead", status: "retry", at: at(-MINUTE), deadLettered: true },
      { url: "https://example.com/waiting", status: "retry", at: at(0) },
    ]);

    expect((await consumer.health()).body.recentFailures).toEqual({
      windowHours: 6, total: 2, retry: 1, rejected: 0, deadLettered: 1,
    });
  });

  it("keeps one record per URL, the latest, and drops records older than six hours", async () => {
    const consumer = createConsumer();

    expect(await consumer.deliver(job("same"), 1)).toBe("retry");
    expect(await consumer.deliver(job("other", true))).toBe("ack");
    vi.setSystemTime(NOW + 2 * MINUTE);
    expect(await consumer.deliver(job("same"), 2)).toBe("retry");
    expect(consumer.marker()?.recentFailures).toEqual([
      { url: "https://example.com/same", status: "retry", at: at(-2 * MINUTE) },
      { url: "https://example.com/other", status: "rejected", at: at(0) },
    ]);

    // Six hours and a minute after "other", "same" is 5h59m old: only it stays.
    vi.setSystemTime(NOW + BODY_FAILURE_RETENTION_MS + MINUTE);
    expect((await consumer.health()).body.recentFailures).toEqual({
      windowHours: 6, total: 1, retry: 1, rejected: 0, deadLettered: 0,
    });
    expect(await consumer.deliver(job("late", true))).toBe("ack");
    expect((consumer.marker()?.recentFailures as { url: string }[]).map(({ url }) => url)).toEqual([
      "https://example.com/late",
      "https://example.com/same",
    ]);
  });

  it("does not count a job deferred by the KV write cap as a failure, and keeps the list", async () => {
    const consumer = createConsumer();
    expect(await consumer.deliver(job("refused", true))).toBe("ack");

    consumer.model.current = "ok";
    consumer.bodyPutError.current = new Error("KV put() limit exceeded for the day.");
    vi.setSystemTime(NOW + MINUTE);
    expect(await consumer.deliver(job("capped"))).toBe("ack");

    expect(consumer.marker()).toMatchObject({ status: "deferred", url: "https://example.com/capped" });
    expect(consumer.marker()?.recentFailures).toEqual([
      { url: "https://example.com/refused", status: "rejected", at: at(0) },
    ]);
    expect((await consumer.health()).body.recentFailures).toEqual({
      windowHours: 6, total: 1, retry: 0, rejected: 1, deadLettered: 0,
    });
  });

  it("takes a stored body out of the list when it was the latest failure, and keeps the others", async () => {
    const consumer = createConsumer();
    expect(await consumer.deliver(job("refused", true))).toBe("ack");
    vi.setSystemTime(NOW + MINUTE);
    expect(await consumer.deliver(job("recovers"), 1)).toBe("retry");

    consumer.model.current = "ok";
    vi.setSystemTime(NOW + 3 * MINUTE);
    expect(await consumer.deliver(job("recovers"), 2)).toBe("ack");

    expect([...consumer.kv.keys()].filter((key) => key.startsWith("b:"))).toHaveLength(1);
    // Only the list is left: there is no latest failure any more.
    expect(consumer.marker()).toEqual({
      recentFailures: [{ url: "https://example.com/refused", status: "rejected", at: at(0) }],
    });
    const { status, body } = await consumer.health();
    expect(status).toBe(200);
    expect(body).toMatchObject({ ok: true, recentIssue: false, issueSeverity: "ok", issue: null });
    expect(body.recentFailures).toEqual({ windowHours: 6, total: 1, retry: 0, rejected: 1, deadLettered: 0 });
  });

  it("deletes the marker when the stored body was the only failure on record", async () => {
    const consumer = createConsumer();
    expect(await consumer.deliver(job("recovers"), 1)).toBe("retry");
    consumer.model.current = "ok";
    expect(await consumer.deliver(job("recovers"), 2)).toBe("ack");

    expect(consumer.marker()).toBeNull();
    expect((await consumer.health()).body.recentFailures).toEqual({
      windowHours: 6, total: 0, retry: 0, rejected: 0, deadLettered: 0,
    });
  });

  it("leaves the marker alone when another URL's body is stored, at no KV write", async () => {
    const consumer = createConsumer();
    expect(await consumer.deliver(job("refused", true))).toBe("ack");
    const before = consumer.marker();
    const writesBefore = consumer.issueWrites();

    consumer.model.current = "ok";
    expect(await consumer.deliver(job("unrelated"))).toBe("ack");

    expect(consumer.marker()).toEqual(before);
    expect(consumer.issueWrites()).toBe(writesBefore);
  });

  it("reads a marker written before the list existed as its one latest failure", async () => {
    const consumer = createConsumer();
    consumer.kv.set(BODY_ISSUE_KEY, JSON.stringify({
      ok: true,
      status: "rejected",
      scope: "entry",
      at: at(10 * MINUTE),
      url: "https://example.com/legacy",
      repeatCount: 1,
      error: "BodyRejectedError: insufficient source grounding for https://example.com/legacy",
    }));

    expect((await consumer.health()).body.recentFailures).toEqual({
      windowHours: 6, total: 1, retry: 0, rejected: 1, deadLettered: 0,
    });
    // The next failure carries it over into the list.
    expect(await consumer.deliver(job("next", true))).toBe("ack");
    expect(consumer.marker()?.recentFailures).toEqual([
      { url: "https://example.com/next", status: "rejected", at: at(0) },
      { url: "https://example.com/legacy", status: "rejected", at: at(10 * MINUTE) },
    ]);
  });
});
