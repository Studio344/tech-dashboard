/**
 * tests/worker-summary-usage.test.ts
 *
 * Pins the usage record of the summary Queue consumer
 * (worker-summarizer/src/usage-log.ts): one record per Queue delivery with the
 * tokens and the result of every Claude call, including calls that end in an
 * error, and no extra model call or KV access. Runs the real consumer and SDK
 * with a stubbed fetch, and reads the records with the real usage report.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
// @ts-expect-error plain ESM script without type declarations
import { aggregateUsage } from "../scripts/summary-usage.mjs";

const job = {
  url: "https://cursor.com/changelog/cursor-start",
  entry: {
    id: "plan-entry",
    url: "https://cursor.com/changelog/cursor-start",
    title: "Cursor Start",
    category: "cursor" as const,
    source: "cursor-changelog",
    sourceType: "changelog" as const,
    contentSnippet:
      "We're introducing Cursor Start, a new ₹649 monthly plan for developers in India, making daily agentic development accessible and payment easy with local pricing and UPI.",
  },
};

/** Passes the validators for `job`. */
const GROUNDED = JSON.stringify({
  titleJa: "インド向け料金プラン「Cursor Start」",
  summaryJa: "Cursorはインドの開発者向けに月額₹649のCursor Startプランを開始し、UPIと現地価格に対応した。",
  summaryEn:
    "Cursor launched the Cursor Start plan for developers in India at ₹649 per month with local pricing and UPI payments.",
  importance: 2,
  extraTags: [],
});

/** Well-formed, but the validators refuse it: it drops the plan and its price. */
const CONTRADICTED = JSON.stringify({
  titleJa: "Cursor Start",
  summaryJa: "Cursorに新機能「Cursor Start」が追加され、プロジェクトの初期セットアップや起動フローが改善された。",
  summaryEn: "Cursor introduced Cursor Start, a feature streamlining project initialization and onboarding flows.",
  importance: 1,
  extraTags: [],
});

const PLAN_CONFLICT = ["commercial-plan-conflict:summaryJa", "commercial-plan-conflict:summaryEn"];
const KV_CAP = "KV put() limit exceeded for the day.";

function answer(
  text: string,
  usage: { input_tokens: number; output_tokens: number; iterations?: unknown[] },
  overrides: Record<string, unknown> = {},
): Response {
  return Response.json({
    id: "msg_test",
    type: "message",
    role: "assistant",
    model: "claude-sonnet-5-5",
    content: [{ type: "text", text, citations: null }],
    stop_reason: "end_turn",
    stop_sequence: null,
    usage,
    ...overrides,
  });
}

function overloaded(): Response {
  return Response.json(
    { type: "error", error: { type: "overloaded_error", message: "Overloaded" } },
    { status: 529 },
  );
}

function usageOf(inputTokens: number, outputTokens: number) {
  return {
    models: [
      { model: "claude-sonnet-5-5", inputTokens, outputTokens, cacheReadTokens: 0, cacheWriteTokens: 0 },
    ],
    thinkingTokens: null,
  };
}

/** A new consumer isolate: the pause after the KV write cap is module state. */
async function startIsolate() {
  vi.resetModules();
  return (await import("../worker-summarizer/src/index.ts")).default;
}

/** Delivers `messages` copies of the job, by default to a new isolate, and returns what it did. */
async function deliver(
  responses: Response[],
  options: {
    isolate?: Awaited<ReturnType<typeof startIsolate>>;
    /** The summary that KV holds for the job already. */
    stored?: object;
    apiKey?: string | null;
    delivery?: number;
    messages?: number;
    /** Batches that the isolate handles at the same time. */
    batches?: number;
    kvError?: string;
  } = {},
) {
  const worker = options.isolate ?? (await startIsolate());
  const get = vi.fn(async (key: string) => (key.startsWith("s:") ? (options.stored ?? null) : null));
  const put = vi.fn(async (_key: string, _value: string) => {
    if (options.kvError) throw new Error(options.kvError);
  });
  const fetchMock = vi.fn(async () => {
    const response = responses[fetchMock.mock.calls.length - 1];
    if (!response) throw new Error("unexpected model request");
    return response;
  });
  const steps: string[] = [];
  const records: Record<string, unknown>[] = [];
  vi.spyOn(console, "log").mockImplementation((record) => {
    // The consumer's other messages are text.
    if (typeof record === "string") return;
    steps.push("log");
    records.push(record);
  });
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.stubGlobal("fetch", fetchMock);

  const message = {
    body: job,
    attempts: options.delivery ?? 1,
    ack: () => steps.push("ack"),
    retry: () => steps.push("retry"),
  };
  const batch = { messages: Array.from({ length: options.messages ?? 1 }, () => message) };
  const env = {
    SUMMARY_CACHE: { get, put, delete: vi.fn(async () => undefined) } as unknown as KVNamespace,
    SUMMARIZE_MODEL: "claude-sonnet-5-5",
    ...(options.apiKey === null ? {} : { ANTHROPIC_API_KEY: options.apiKey ?? "sk-ant-test" }),
  };
  await Promise.all(
    Array.from({ length: options.batches ?? 1 }, () =>
      worker.queue!(batch as unknown as MessageBatch, env, {} as ExecutionContext),
    ),
  );

  return {
    steps,
    records,
    modelCalls: fetchMock.mock.calls.length,
    kvReads: get.mock.calls.map(([key]) => key),
    kvWrites: put.mock.calls.map(([key]) => key),
    kvValues: put.mock.calls.map(([, value]) => JSON.parse(value) as Record<string, unknown>),
  };
}

/** One delivery for every outcome; each model answer costs 1500 tokens. */
async function deliverEveryOutcome() {
  const usage = { input_tokens: 1000, output_tokens: 500 };
  const capped = await startIsolate();
  return [
    { outcome: "stored", ...(await deliver([answer(CONTRADICTED, usage), answer(GROUNDED, usage)])) },
    { outcome: "rejected", ...(await deliver([answer(CONTRADICTED, usage), answer(CONTRADICTED, usage)])) },
    { outcome: "deferred", ...(await deliver([answer(GROUNDED, usage)], { isolate: capped, kvError: KV_CAP })) },
    { outcome: "paused", ...(await deliver([], { isolate: capped })) },
    { outcome: "retry", ...(await deliver([overloaded(), overloaded()])) },
  ];
}

beforeEach(() => {
  // The pause ends at 00:00 UTC, so no test may run across it.
  vi.useFakeTimers({ toFake: ["Date"], now: Date.parse("2026-12-24T03:00:00.000Z") });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("summary usage record", () => {
  it("records the tokens and the outcome of a stored summary", async () => {
    const { records } = await deliver([answer(GROUNDED, { input_tokens: 1200, output_tokens: 800 })]);

    expect(records).toEqual([
      {
        event: "summary-usage.v1",
        url: job.url,
        entryId: "plan-entry",
        source: "cursor-changelog",
        delivery: 1,
        outcome: "stored",
        callCount: 1,
        totalTokens: 2000,
        unstoredTokens: 0,
        calls: [
          { model: "claude-sonnet-5-5", result: "stored", reasons: [], usage: usageOf(1200, 800) },
        ],
      },
    ]);
  });

  it("adds no model call and no KV access, and logs last, whatever the outcome", async () => {
    const summary = expect.stringMatching(/^s:/);
    const issue = "summarizer.issue.v1";
    // The consumer reads the stored summary and the issue marker for itself.
    const kvReads = [summary, issue];
    expect(await deliverEveryOutcome()).toMatchObject([
      { outcome: "stored", steps: ["ack", "log"], modelCalls: 2, kvReads, kvWrites: [summary] },
      { outcome: "rejected", steps: ["ack", "log"], modelCalls: 2, kvReads, kvWrites: [issue] },
      { outcome: "deferred", steps: ["ack", "log"], modelCalls: 1, kvReads, kvWrites: [summary, issue] },
      { outcome: "paused", steps: ["ack", "log"], modelCalls: 0, kvReads: [], kvWrites: [] },
      { outcome: "retry", steps: ["retry", "log"], modelCalls: 2, kvReads, kvWrites: [issue] },
    ]);
  });

  it("records a delivery acked without generating after the daily KV write cap", async () => {
    const isolate = await startIsolate();
    await deliver([answer(GROUNDED, { input_tokens: 1200, output_tokens: 800 })], { isolate, kvError: KV_CAP });
    const { records } = await deliver([], { isolate, delivery: 2 });

    expect(records).toEqual([
      {
        event: "summary-usage.v1",
        url: job.url,
        entryId: "plan-entry",
        source: "cursor-changelog",
        delivery: 2,
        outcome: "paused",
        callCount: 0,
        totalTokens: 0,
        unstoredTokens: 0,
        calls: [],
      },
    ]);
  });

  it("records a job whose summary is in KV already as stored without a call", async () => {
    const stored = {
      ...JSON.parse(GROUNDED),
      bodyJa: "",
      bodyEn: "",
      model: "claude-sonnet-5-5",
      cachedAt: "2026-12-24T02:00:00.000Z",
    };
    const { steps, records, modelCalls, kvWrites } = await deliver([], { stored });

    expect({ steps, modelCalls, kvWrites }).toEqual({ steps: ["ack", "log"], modelCalls: 0, kvWrites: [] });
    expect(records).toMatchObject([
      { outcome: "stored", callCount: 0, totalTokens: 0, unstoredTokens: 0, calls: [] },
    ]);
  });

  it("logs records of every outcome that the usage report reads and adds up", async () => {
    const deliveries = await deliverEveryOutcome();
    const records = deliveries.flatMap((delivery) => delivery.records);
    // Workers Logs hands a logged object back as JSON inside an event.
    const events = records.map((record) => ({ source: JSON.parse(JSON.stringify(record)) }));

    expect(aggregateUsage(events)).toMatchObject({
      unreadable: 0,
      records: 5,
      outcomes: [["stored", 1], ["rejected", 1], ["deferred", 1], ["paused", 1], ["retry", 1]],
      results: [["stored", 1], ["unwritten", 1], ["rejected", 3], ["failed", 2]],
      tokens: { total: 7500 },
      notStored: { tokens: 6000 },
    });
    const sumOf = (field: string) => records.reduce((sum, record) => sum + Number(record[field]), 0);
    expect(sumOf("totalTokens")).toBe(7500);
    expect(sumOf("unstoredTokens")).toBe(6000);
  });

  it("counts a rejected first answer as not stored when the second one is stored", async () => {
    const { records } = await deliver([
      answer(CONTRADICTED, { input_tokens: 1000, output_tokens: 500 }),
      answer(GROUNDED, { input_tokens: 1100, output_tokens: 600 }),
    ]);

    expect(records).toMatchObject([
      {
        outcome: "stored",
        callCount: 2,
        totalTokens: 3200,
        unstoredTokens: 1500,
        calls: [
          { result: "rejected", reasons: PLAN_CONFLICT, usage: usageOf(1000, 500) },
          { result: "stored", reasons: [], usage: usageOf(1100, 600) },
        ],
      },
    ]);
  });

  it("keeps the tokens of a truncated answer and reports an API error as unknown usage", async () => {
    const { records } = await deliver(
      [answer("{", { input_tokens: 1000, output_tokens: 16000 }, { stop_reason: "max_tokens" }), overloaded()],
      { delivery: 3 },
    );

    expect(records).toMatchObject([
      {
        delivery: 3,
        outcome: "retry",
        callCount: 2,
        totalTokens: 17000,
        unstoredTokens: 17000,
        calls: [
          { result: "failed", reasons: ["max_tokens"], usage: usageOf(1000, 16000) },
          { result: "failed", reasons: ["http-529"], usage: null },
        ],
      },
    ]);
  });

  it("adds up every model that ran with its cached tokens and stores the one that answered", async () => {
    const { records, kvValues } = await deliver([
      answer(
        GROUNDED,
        {
          input_tokens: 100,
          output_tokens: 400,
          iterations: [
            { type: "message", model: "claude-sonnet-5-5", input_tokens: 900, output_tokens: 12 },
            {
              type: "fallback_message",
              model: "claude-sonnet-5",
              input_tokens: 100,
              output_tokens: 400,
              cache_read_input_tokens: 3000,
              cache_creation_input_tokens: 50000,
            },
          ],
        },
        { model: "claude-sonnet-5" },
      ),
    ]);

    expect(records).toMatchObject([{ outcome: "stored", callCount: 1, totalTokens: 54412, unstoredTokens: 0 }]);
    expect(kvValues).toMatchObject([{ model: "claude-sonnet-5" }]);
  });

  it.each([
    { kvError: KV_CAP, outcome: "deferred" },
    { kvError: "KV PUT failed: 500", outcome: "retry" },
  ])("counts an accepted summary as not stored after $kvError", async ({ kvError, outcome }) => {
    const { records } = await deliver([answer(GROUNDED, { input_tokens: 1200, output_tokens: 800 })], { kvError });

    expect(records).toMatchObject([
      { outcome, totalTokens: 2000, unstoredTokens: 2000, calls: [{ result: "unwritten", reasons: [] }] },
    ]);
  });

  it("records a delivery that fails before any model call", async () => {
    const { modelCalls, records } = await deliver([], { apiKey: null });

    expect(modelCalls).toBe(0);
    expect(records).toMatchObject([
      { outcome: "retry", callCount: 0, totalTokens: 0, unstoredTokens: 0, calls: [] },
    ]);
  });

  it("keeps the calls of two messages in one batch apart", async () => {
    const { records } = await deliver(
      [
        answer(GROUNDED, { input_tokens: 100, output_tokens: 10 }),
        answer(GROUNDED, { input_tokens: 200, output_tokens: 20 }),
      ],
      { messages: 2 },
    );

    expect(records).toMatchObject([
      { callCount: 1, totalTokens: 110 },
      { callCount: 1, totalTokens: 220 },
    ]);
  });

  it("keeps the calls of two deliveries that one isolate handles at the same time apart", async () => {
    const { records } = await deliver(
      Array.from({ length: 4 }, () => answer(CONTRADICTED, { input_tokens: 100, output_tokens: 10 })),
      { batches: 2 },
    );

    const own = { outcome: "rejected", callCount: 2, totalTokens: 220 };
    expect(records).toMatchObject([own, own]);
  });
});
