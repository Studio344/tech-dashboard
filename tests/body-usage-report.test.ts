/**
 * tests/body-usage-report.test.ts
 *
 * The body consumer's usage records (worker-body/src/usage-log.ts) as the
 * Diagnose Cloudflare report adds them up (scripts/summary-usage.mjs). The
 * record is built by the consumer's own function, so a change of its shape
 * that the report cannot read fails here.
 */
import { describe, expect, it } from "vitest";
// @ts-expect-error plain .mjs script without type declarations
import * as report from "../scripts/summary-usage.mjs";
import type { BodyJob } from "../worker/src/body-generate.ts";
import {
  BODY_USAGE_EVENT,
  buildBodyUsageRecord,
  type BodyCall,
  type BodyCallKind,
  type Stage2Report,
} from "../worker-body/src/usage-log.ts";

const WRITER = "claude-sonnet-5-5";
const VERIFIER = "claude-opus-5-5";

function call(
  kind: BodyCallKind,
  input: number,
  output: number,
  over: Partial<BodyCall> = {},
): BodyCall {
  const model = kind === "stage2-verify" ? VERIFIER : WRITER;
  return {
    kind,
    model,
    result: "accepted",
    reasons: [],
    usage: {
      models: [{ model, inputTokens: input, outputTokens: output, cacheReadTokens: 0, cacheWriteTokens: 0 }],
      thinkingTokens: 100,
    },
    ...over,
  };
}

function job(id: string): BodyJob {
  return { url: `https://example.com/${id}`, entry: { id, source: "example-source" } } as unknown as BodyJob;
}

function event(
  id: string,
  outcome: "stored" | "rejected" | "deferred" | "retry",
  calls: BodyCall[],
  stage2: Stage2Report,
  at = Date.parse("2026-12-25T10:00:00.000Z"),
) {
  return { timestamp: at, $metadata: { id }, source: buildBodyUsageRecord(job(id), 1, outcome, calls, stage2) };
}

const SKIPPED: Stage2Report = { status: "skipped", reason: "not-requested" };
const standard = () => [call("body-ja", 1500, 2500), call("body-en", 1500, 2000), call("chat", 1600, 900)];
const stage2Applied = () => [
  call("stage2-body-ja", 4000, 4000),
  call("stage2-body-en", 4000, 3500),
  call("stage2-analysis", 4200, 1500),
  call("stage2-verify", 7000, 1000),
  call("chat", 1600, 900),
];
const stage2Fallback = () => [
  call("stage2-body-ja", 4000, 4000, { result: "rejected", reasons: ["stage2:verification-rejected"] }),
  call("stage2-body-en", 4000, 3500, { result: "rejected", reasons: ["stage2:verification-rejected"] }),
  call("stage2-analysis", 4200, 1500, { result: "rejected", reasons: ["stage2:verification-rejected"] }),
  call("stage2-verify", 7000, 1000, { result: "rejected", reasons: ["stage2:verification-rejected"] }),
  ...standard(),
];

describe("body usage record", () => {
  it("has the event name the report filters on", () => {
    expect(BODY_USAGE_EVENT).toBe(report.BODY_USAGE_EVENT);
    expect(report.BODY_USAGE.event).toBe("body-usage.v1");
  });

  it("counts an accepted call as stored only when the delivery wrote its body", () => {
    const stored = buildBodyUsageRecord(job("a"), 1, "stored", standard(), SKIPPED);
    expect(stored.calls.map((c) => c.result)).toEqual(["stored", "stored", "stored"]);
    expect(stored.totalTokens).toBe(10_000);
    expect(stored.unstoredTokens).toBe(0);
    for (const outcome of ["retry", "deferred", "rejected"] as const) {
      const lost = buildBodyUsageRecord(job("a"), 2, outcome, standard(), SKIPPED);
      expect(lost.calls.map((c) => c.result)).toEqual(["unwritten", "unwritten", "unwritten"]);
      expect(lost.unstoredTokens).toBe(10_000);
      expect(lost.delivery).toBe(2);
    }
  });

  it("is read as a body record and not as a summary record", () => {
    const one = event("a", "stored", standard(), SKIPPED);
    expect(report.isUsageEvent(one)).toBe(true);
    expect(report.readUsageRecord(one, report.BODY_USAGE)?.url).toBe("https://example.com/a");
    expect(report.readUsageRecord(one)).toBeNull();
    expect(report.aggregateUsage([one]).records).toBe(0);
  });
});

describe("body usage in the report", () => {
  const events = [
    event("standard", "stored", standard(), SKIPPED),
    event("applied", "stored", stage2Applied(), {
      status: "applied", fullTextChars: 6000, sentences: 60, flagged: 0, divergence: { tokenOnly: 1, verifierOnly: 0 },
    }),
    event("fallback", "stored", stage2Fallback(), {
      status: "fallback", reason: "verification-rejected", fullTextChars: 6000, sentences: 60, flagged: 2,
    }),
    event("no-analysis", "stored", stage2Applied(), { status: "no-analysis", reason: "analysis-unsupported-tokens" }),
    event("retried", "retry", standard().slice(0, 2), SKIPPED),
  ];
  const usage = report.aggregateUsage(events, events.length, report.BODY_USAGE);

  it("adds up tokens by kind of call, so the cost of stage 2 and of the check can be read apart", () => {
    const byKind = Object.fromEntries(
      usage.callKinds.map((k: { callKind: string; calls: number; total: number }) => [k.callKind, [k.calls, k.total]]),
    );
    expect(byKind).toEqual({
      "body-ja": [3, 12_000],
      "body-en": [3, 10_500],
      chat: [4, 10_000],
      "stage2-body-ja": [3, 24_000],
      "stage2-body-en": [3, 22_500],
      "stage2-analysis": [3, 17_100],
      "stage2-verify": [3, 24_000],
    });
    expect(usage.tokens.total).toBe(120_100);
    expect(usage.models.map((m: { model: string; total: number }) => [m.model, m.total])).toEqual([
      [WRITER, 96_100],
      [VERIFIER, 24_000],
    ]);
    expect(usage.thinking).toEqual({ tokens: 2200, calls: 22 });
  });

  it("counts what became of stage 2, leaving out deliveries that did not ask for it", () => {
    expect(usage.stage2).toEqual([
      ["applied", 1],
      ["fallback (verification-rejected)", 1],
      ["no-analysis (analysis-unsupported-tokens)", 1],
    ]);
    expect(usage.outcomes).toEqual([["stored", 4], ["rejected", 0], ["deferred", 0], ["retry", 1]]);
    // The rejected stage-2 calls of the fallback and the whole retried delivery.
    expect(usage.notStored.tokens).toBe(29_200 + 7_500);
  });

  it("prints both blocks and a verdict that says it is about bodies", () => {
    const lines: string[] = report.formatUsage(usage, undefined);
    const text = lines.join("\n");
    expect(text).toContain("by kind of call:\n  stage2-body-ja: calls=3, total=24000, input=12000, output=12000, cache_read=0, cache_write=0");
    expect(text).toContain("  stage2-verify: calls=3, total=24000, input=21000, output=3000, cache_read=0, cache_write=0");
    expect(text).toContain("editorial stage 2, deliveries by result:\n  applied=1\n  fallback (verification-rejected)=1\n  no-analysis (analysis-unsupported-tokens)=1");
    expect(report.usageVerdict(usage, undefined)).toBe(
      "Body generation used 120100 tokens in 22 call(s): 36700 (30.6%) bought no stored body, and 1 of 5 entries got none.",
    );
  });

  it("says so when the window holds no body record", () => {
    const empty = report.aggregateUsage([], 0, report.BODY_USAGE);
    expect(report.usageVerdict(empty, undefined)).toBe(
      "Body generation usage: no usage record in the window; the number of body worker invocations is unknown.",
    );
    expect(report.usageVerdict(empty, [["success", 4]])).toContain("although the body worker was invoked 4 time(s)");
  });

  it("leaves the summary aggregate without the body-only fields", () => {
    const summary = report.aggregateUsage([]);
    expect(summary).not.toHaveProperty("callKinds");
    expect(summary).not.toHaveProperty("stage2");
    expect(summary).not.toHaveProperty("kind");
    expect(report.usageVerdict(summary, undefined)).toMatch(/^Summary generation usage: /);
  });
});
