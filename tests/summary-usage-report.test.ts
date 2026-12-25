/**
 * tests/summary-usage-report.test.ts
 *
 * Pins the aggregation of the summarizer's `summary-usage.v1` log records
 * (scripts/summary-usage.mjs): where a record is read from in a telemetry
 * event, which tokens count as spent without a stored summary, and that
 * unreadable, missing or incomplete data is named instead of looking like a
 * clean result.
 */
import { describe, expect, it } from "vitest";
// @ts-expect-error plain ESM script without type declarations
import * as usage from "../scripts/summary-usage.mjs";

const SONNET = "claude-sonnet-5-5";
const FALLBACK = "claude-sonnet-5";

type ModelTokens = {
  model: string;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
};
type Call = {
  model: string;
  result: "stored" | "unwritten" | "rejected" | "failed";
  reasons: string[];
  usage: null | { thinkingTokens: number | null; models: ModelTokens[] };
};

function tokens(model: string, input: number, output: number, cacheRead = 0, cacheWrite = 0): ModelTokens {
  return {
    model,
    inputTokens: input,
    outputTokens: output,
    cacheReadTokens: cacheRead,
    cacheWriteTokens: cacheWrite,
  };
}

function call(
  result: Call["result"],
  reasons: string[],
  thinkingTokens: number | null,
  ...models: ModelTokens[]
): Call {
  return { model: SONNET, result, reasons, usage: models.length > 0 ? { thinkingTokens, models } : null };
}

/** The fields the report reads. The consumer's own test covers the full record. */
function record(url: string, delivery: number, outcome: string, calls: Call[]) {
  return { event: "summary-usage.v1", url, delivery, outcome, calls };
}

const A = "https://example.com/a";
const B = "https://example.com/b";
const C = "https://example.com/c";
const D = "https://example.com/d";
const E = "https://example.com/e";

const oneRecord = record(A, 1, "stored", [call("stored", [], 200, tokens(SONNET, 1200, 400))]);

describe("readUsageRecord", () => {
  const json = JSON.stringify(oneRecord);

  it.each([
    ["source as an object", { source: oneRecord }],
    ["source as a JSON string", { source: json }],
    ["source.message as an object", { source: { message: oneRecord } }],
    ["source.message as a JSON string", { source: { message: json } }],
    ["$metadata.message as a JSON string", { source: {}, $metadata: { message: json } }],
  ])("reads the record from %s", (_place, event) => {
    expect(usage.readUsageRecord(event)).toEqual(oneRecord);
    expect(usage.isUsageEvent(event)).toBe(true);
  });

  it.each([
    ["a JSON string that was cut off", json.slice(0, 120)],
    ["calls that are not a list", { ...oneRecord, calls: "cut" }],
    ["an outcome outside the contract", { ...oneRecord, outcome: "published" }],
    ["token counts that are not numbers", {
      ...oneRecord,
      calls: [{ ...oneRecord.calls[0], usage: { thinkingTokens: null, models: [{ model: SONNET, inputTokens: "1200" }] } }],
    }],
  ])("recognizes %s as a usage event it cannot read", (_problem, source) => {
    expect(usage.readUsageRecord({ source })).toBeNull();
    expect(usage.isUsageEvent({ source })).toBe(true);
  });

  it("leaves other log events alone", () => {
    for (const event of [{ source: { message: `[summarizer] retry ${A}: Error: Claude API timeout` } }, undefined]) {
      expect(usage.readUsageRecord(event)).toBeNull();
      expect(usage.isUsageEvent(event)).toBe(false);
    }
  });
});

/** A telemetry event; the record itself carries no time, the event does. */
function logEvent(at: string, source: unknown) {
  return { timestamp: Date.parse(at), $metadata: { id: at, level: "info" }, source };
}

// Two UTC days, deliberately out of order. Token totals per call, by hand:
//   a 12-24T22:00  rejected 1500, stored 1600
//   b 12-24T23:00  timeout (no usage), max_tokens 17000
//   b 12-24T23:03  redelivery: rejected 1650 and 1400
//   b 12-25T01:00  enqueued again: rejected 1200 and 1400
//   c 12-25T02:00  stored after a fallback: 900 (declined model) + 1350 (fallback)
//   e 12-25T02:30  its summary was in KV already: no call
//   a 12-25T03:00  stored again: 1500
//   d 12-25T04:00  valid but not written to KV: 1350
//   d 12-25T04:30  enqueued again, paused after the KV write cap: no call
const FIXTURE = [
  logEvent("2026-12-25T03:00:00Z", record(A, 1, "stored", [
    call("stored", [], 100, tokens(SONNET, 1000, 300, 200)),
  ])),
  logEvent("2026-12-24T22:00:00Z", record(A, 1, "stored", [
    call("rejected", ["commercial-plan-conflict:summaryJa", "commercial-plan-conflict:summaryEn"], 300, tokens(SONNET, 1000, 500)),
    call("stored", [], 200, tokens(SONNET, 1200, 400)),
  ])),
  logEvent("2026-12-25T01:00:00Z", record(B, 1, "rejected", [
    call("rejected", ["missing-summaryJa"], 50, tokens(SONNET, 1100, 100)),
    call("rejected", ["verbatim-source-reuse:summaryEn"], 100, tokens(SONNET, 1000, 400)),
  ])),
  logEvent("2026-12-24T23:00:00Z", record(B, 1, "retry", [
    call("failed", ["timeout"], null),
    call("failed", ["max_tokens"], 15900, tokens(SONNET, 1000, 16000)),
  ])),
  logEvent("2026-12-24T23:03:00Z", record(B, 2, "rejected", [
    call("rejected", ["verbatim-source-reuse:summaryEn"], null, tokens(SONNET, 1000, 500, 100, 50)),
    call("rejected", ["verbatim-source-reuse:summaryEn"], 100, tokens(SONNET, 1100, 300)),
  ])),
  logEvent("2026-12-25T04:30:00Z", record(D, 1, "paused", [])),
  logEvent("2026-12-25T04:00:00Z", record(D, 1, "deferred", [
    call("unwritten", [], 100, tokens(SONNET, 1000, 350)),
  ])),
  logEvent("2026-12-25T02:00:00Z", record(C, 1, "stored", [
    call("stored", [], 250, tokens(SONNET, 900, 0), tokens(FALLBACK, 900, 450)),
  ])),
  logEvent("2026-12-25T02:30:00Z", record(E, 1, "stored", [])),
];
const BROKEN = logEvent("2026-12-25T05:00:00Z", { event: "summary-usage.v1", url: A });

describe("aggregateUsage", () => {
  it("adds up deliveries, calls and tokens by result, model, day, reason and entry", () => {
    expect(usage.aggregateUsage(FIXTURE)).toEqual({
      matched: 9,
      unreadable: 0,
      records: 9,
      from: Date.parse("2026-12-24T22:00:00Z"),
      to: Date.parse("2026-12-25T04:30:00Z"),
      entries: 5,
      storedEntries: 3,
      outcomes: [["stored", 4], ["rejected", 2], ["deferred", 1], ["paused", 1], ["retry", 1]],
      calls: 11,
      results: [["stored", 3], ["unwritten", 1], ["rejected", 5], ["failed", 2]],
      tokens: { inputTokens: 11200, outputTokens: 19300, cacheReadTokens: 300, cacheWriteTokens: 50, total: 30850 },
      thinking: { tokens: 17100, calls: 9 },
      notStored: { calls: 8, tokens: 25500 },
      storedAgain: { calls: 1, tokens: 1500 },
      unknownUsage: { calls: 1, reasons: [["timeout", 1]] },
      models: [
        { model: SONNET, runs: 10, inputTokens: 10300, outputTokens: 18850, cacheReadTokens: 300, cacheWriteTokens: 50, total: 29500 },
        { model: FALLBACK, runs: 1, inputTokens: 900, outputTokens: 450, cacheReadTokens: 0, cacheWriteTokens: 0, total: 1350 },
      ],
      days: [
        { day: "2026-12-24", calls: 6, tokens: 23150, notStored: 21550 },
        { day: "2026-12-25", calls: 5, tokens: 7700, notStored: 3950 },
      ],
      reasons: [
        ["verbatim-source-reuse:summaryEn", 3],
        ["commercial-plan-conflict:summaryEn", 1],
        ["commercial-plan-conflict:summaryJa", 1],
        ["max_tokens", 1],
        ["missing-summaryJa", 1],
        ["timeout", 1],
      ],
      topEntries: [
        { url: B, tokens: 22650, calls: 6, deliveries: 3, enqueues: 2, last: "rejected" },
        { url: A, tokens: 1500, calls: 1, deliveries: 2, enqueues: 2, last: "stored" },
        { url: D, tokens: 1350, calls: 1, deliveries: 2, enqueues: 2, last: "paused" },
      ],
    });
  });

  it("counts events it cannot read and keeps the number the API matched", () => {
    expect(usage.aggregateUsage([...FIXTURE, BROKEN], 12)).toMatchObject({
      matched: 12,
      unreadable: 1,
      records: 9,
      tokens: { total: 30850 },
    });
  });

  it("counts a call without usage as unknown unless the API refused it, which is not billed", () => {
    const events = [
      logEvent("2026-12-25T06:00:00Z", record(D, 1, "retry", [
        call("failed", ["http-529"], null),
        call("failed", ["connection"], null),
      ])),
      logEvent("2026-12-25T07:00:00Z", record(D, 2, "stored", [call("stored", [], null)])),
    ];
    expect(usage.aggregateUsage(events).unknownUsage).toEqual({ calls: 2, reasons: [["connection", 1]] });
  });

  it.each([
    ["failed before any model call", "retry", 0],
    ["was paused after the KV write cap", "paused", 0],
    ["found its summary in KV", "stored", 1],
  ])("counts a delivery that %s without inventing tokens", (_what, outcome, storedEntries) => {
    const events = [logEvent("2026-12-25T06:00:00Z", record(D, 1, outcome, []))];
    expect(usage.aggregateUsage(events)).toMatchObject({
      records: 1,
      entries: 1,
      storedEntries,
      calls: 0,
      tokens: { total: 0 },
      thinking: { tokens: 0, calls: 0 },
      days: [{ day: "2026-12-25", calls: 0, tokens: 0, notStored: 0 }],
      topEntries: [],
    });
  });

  it("counts a stored call after a skipped generation as stored again, but not the reverse", () => {
    const skipped = record(A, 1, "stored", []);
    const storedAgain = (earlier: unknown, later: unknown) =>
      usage.aggregateUsage([logEvent("2026-12-25T06:00:00Z", earlier), logEvent("2026-12-25T07:00:00Z", later)]).storedAgain;
    expect(storedAgain(skipped, oneRecord)).toEqual({ calls: 1, tokens: 1600 });
    expect(storedAgain(oneRecord, skipped)).toEqual({ calls: 0, tokens: 0 });
  });

  it("lists only the ten entries that spent the most without a stored summary", () => {
    const events = Array.from({ length: 12 }, (_, i) =>
      logEvent("2026-12-25T06:00:00Z", record(`https://example.com/n${i}`, 1, "rejected", [
        call("rejected", ["unusable-summary-text"], null, tokens(SONNET, 100 + i, 0)),
      ])));
    const { topEntries } = usage.aggregateUsage(events);
    expect(topEntries).toHaveLength(10);
    expect(topEntries[0]).toMatchObject({ url: "https://example.com/n11", tokens: 111 });
    expect(topEntries[9]).toMatchObject({ url: "https://example.com/n2", tokens: 102 });
  });
});

// Summarizer invocations by status, as the diagnosis reads them from GraphQL.
const ALL_ENDED_WELL = [["success", 9]];

const SENTENCE =
  "Summary generation used 30850 tokens in 11 call(s): 25500 (82.7%) bought no stored summary, and 2 of 5 entries got none.";
const UNKNOWN =
  "UNKNOWN: 1 call(s) reported no usage (timeout=1) but may have been billed, so the real total can be higher.";
const UNLOGGED =
  "UNLOGGED: summarizer invocations ended as exceededResources=2. A Queue delivery among them may have no record, and its tokens are then missing.";

describe("usage report text", () => {
  it("prints every total of the window", () => {
    expect(usage.formatUsage(usage.aggregateUsage(FIXTURE), ALL_ENDED_WELL)).toEqual([
      UNKNOWN,
      "records=9 (one per Queue delivery) from 2026-12-24T22:00 to 2026-12-25T04:30 UTC, calls=11",
      "entries=5 (stored=3, not stored=2)",
      "deliveries by outcome: stored=4, rejected=2, deferred=1, paused=1, retry=1",
      "calls by result: stored=3, unwritten=1, rejected=5, failed=2",
      "tokens: total=30850, input=11200, output=19300, cache_read=300, cache_write=50",
      "thinking: 17100 of the output tokens, reported for the answering run of 9 call(s)",
      "tokens of calls not stored: 25500 of 30850 (82.7%) in 8 call(s)",
      "stored again for an entry already stored in the window: 1 call(s), 1500 tokens",
      "by model:",
      "  claude-sonnet-5-5: runs=10, total=29500, input=10300, output=18850, cache_read=300, cache_write=50",
      "  claude-sonnet-5: runs=1, total=1350, input=900, output=450, cache_read=0, cache_write=0",
      "by day (UTC, the first and the last day can be partial):",
      "  2026-12-24: calls=6, tokens=23150, not stored=21550 (93.1%)",
      "  2026-12-25: calls=5, tokens=7700, not stored=3950 (51.3%)",
      "reasons of calls not stored:",
      "  verbatim-source-reuse:summaryEn=3",
      "  commercial-plan-conflict:summaryEn=1",
      "  commercial-plan-conflict:summaryJa=1",
      "  max_tokens=1",
      "  missing-summaryJa=1",
      "  timeout=1",
      "entries by tokens of calls not stored (top 10):",
      "  tokens=22650, calls=6, deliveries=3, enqueues=2, last=rejected, https://example.com/b",
      "  tokens=1500, calls=1, deliveries=2, enqueues=2, last=stored, https://example.com/a",
      "  tokens=1350, calls=1, deliveries=2, enqueues=2, last=paused, https://example.com/d",
    ]);
  });

  it("sums the window up in one verdict and adds only the gaps there are", () => {
    expect(usage.usageVerdict(usage.aggregateUsage(FIXTURE), ALL_ENDED_WELL)).toBe(`${SENTENCE} ${UNKNOWN}`);
    expect(usage.usageVerdict(usage.aggregateUsage([logEvent("2026-12-25T06:00:00Z", oneRecord)]), ALL_ENDED_WELL)).toBe(
      "Summary generation used 1600 tokens in 1 call(s): 0 (0.0%) bought no stored summary, and 0 of 1 entries got none.",
    );
  });

  it("omits what was not reported and never divides by zero", () => {
    const report = (calls: Call[]) =>
      usage.formatUsage(usage.aggregateUsage([logEvent("2026-12-25T06:00:00Z", record(D, 1, "retry", calls))]), ALL_ENDED_WELL);
    const failed = report([call("failed", ["http-529"], null)]);
    expect(failed).toContain("tokens of calls not stored: 0 of 0 (n/a) in 1 call(s)");
    expect(failed.join("\n")).not.toMatch(/UNKNOWN|thinking|by model|NaN|undefined/);
    // A delivery that failed before any model call: no empty lists either.
    expect(report([])).toEqual([
      "records=1 (one per Queue delivery) from 2026-12-25T06:00 to 2026-12-25T06:00 UTC, calls=0",
      "entries=1 (stored=0, not stored=1)",
      "deliveries by outcome: stored=0, rejected=0, deferred=0, paused=0, retry=1",
      "calls by result: stored=0, unwritten=0, rejected=0, failed=0",
      "tokens: total=0, input=0, output=0, cache_read=0, cache_write=0",
      "tokens of calls not stored: 0 of 0 (n/a) in 0 call(s)",
      "stored again for an entry already stored in the window: 0 call(s), 0 tokens",
      "by day (UTC, the first and the last day can be partial):",
      "  2026-12-25: calls=0, tokens=0, not stored=0 (n/a)",
    ]);
  });

  it("names every reason why the totals can be too low, before them and in the verdict", () => {
    const result = usage.aggregateUsage([...FIXTURE, BROKEN], 12);
    const statuses = [["exceededResources", 2], ["success", 8]];
    const gaps = [
      "INCOMPLETE: read 10 of 12 usage event(s), so the totals are too low.",
      "UNREADABLE: 1 event(s) could not be read as summary-usage.v1, so their tokens are missing.",
      UNKNOWN,
      UNLOGGED,
    ];
    expect(usage.formatUsage(result, statuses).slice(0, 5)).toEqual([...gaps, expect.stringMatching(/^records=9 /)]);
    expect(usage.usageVerdict(result, statuses)).toBe([SENTENCE, ...gaps].join(" "));
  });

  it("says why there may be no record instead of reporting zero tokens", () => {
    const none = usage.aggregateUsage([]);
    const invoked = (times: number) =>
      `no usage record in the window although the summarizer was invoked ${times} time(s). Those were health checks only, the usage record is not deployed yet, or Workers Logs did not keep it. If the log events section counts usage records, the filter of this query is wrong.`;
    expect(usage.formatUsage(none, [["success", 3]])).toEqual([invoked(3)]);
    expect(usage.formatUsage(none, [["exceededResources", 2]])).toEqual([invoked(2), UNLOGGED]);
    expect(usage.formatUsage(none, [])).toEqual(["no usage record in the window; the summarizer was not invoked."]);
    expect(usage.formatUsage(none, undefined)).toEqual([
      "no usage record in the window; the number of summarizer invocations is unknown.",
    ]);
    expect(usage.usageVerdict(none, [])).toBe(
      "Summary generation usage: no usage record in the window; the summarizer was not invoked.",
    );
  });

  it("blames the format, not the deployment, when every record is unreadable", () => {
    expect(usage.usageVerdict(usage.aggregateUsage([BROKEN]), ALL_ENDED_WELL)).toBe(
      "Summary generation usage: UNREADABLE: 1 event(s) could not be read as summary-usage.v1, so their tokens are missing.",
    );
  });
});
