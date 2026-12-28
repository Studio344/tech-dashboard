/**
 * tests/diagnose-cloudflare.test.ts
 *
 * Guards the read-only Cloudflare diagnosis (site-owner request 2026-11-27):
 * the workflow only runs by hand from main / develop with the protected
 * environment, the script only sends GET and read-only queries, secrets never
 * reach the output, and a failing section reports its error category instead
 * of a success-shaped default. The usage section reads every page of the
 * summarizer's usage records or says that it did not.
 */
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
// @ts-expect-error plain ESM script without type declarations
import * as diag from "../scripts/diagnose-cloudflare.mjs";

const ROOT = join(import.meta.dirname, "..");
const workflow = readFileSync(join(ROOT, ".github/workflows/diagnose-cloudflare.yml"), "utf8");
const onSection = workflow.slice(workflow.indexOf("\non:\n"), workflow.indexOf("\npermissions:\n"));

const TOKEN = "cf-test-token-0123456789";
const ACCOUNT = "acct0123456789abcdef";
const NOW = Date.parse("2026-11-27T12:00:00Z");

type Call = { method: string; url: string; body?: unknown };

function fakeFetch(handler: (call: Call) => { status?: number; json: unknown }) {
  const calls: Call[] = [];
  const impl = async (url: string, init: { method: string; body?: string; headers: Record<string, string> }) => {
    const call = { method: init.method, url, body: init.body ? JSON.parse(init.body) : undefined };
    calls.push(call);
    const { status = 200, json } = handler(call);
    return { ok: status >= 200 && status < 300, status, json: async () => json };
  };
  return { calls, impl };
}

function healthyHandler(call: Call) {
  if (call.url.endsWith("/queues")) {
    return {
      json: {
        success: true,
        result: [
          {
            queue_id: "q-summary",
            queue_name: "tech-dashboard-summary",
            consumers: [{ script: "tech-dashboard-summarizer", settings: { batch_size: 1, max_retries: 2 } }],
            producers: [{ script: "tech-dashboard-harness" }],
          },
          { queue_id: "q-dlq", queue_name: "tech-dashboard-summary-dlq", consumers: [], producers: [] },
          {
            queue_id: "q-body",
            queue_name: "tech-dashboard-body",
            consumers: [{ script: "tech-dashboard-body", settings: { batch_size: 1, max_retries: 2 }, dead_letter_queue: "tech-dashboard-body-dlq" }],
            producers: [{ script: "tech-dashboard-harness" }],
          },
          { queue_id: "q-body-dlq", queue_name: "tech-dashboard-body-dlq", consumers: [], producers: [] },
        ],
      },
    };
  }
  if (call.url.endsWith("/q-body/metrics")) return { json: { success: true, result: { backlog_count: 4 } } };
  if (call.url.endsWith("/q-body-dlq/metrics")) return { json: { success: true, result: { backlog_count: 7 } } };
  if (call.url.endsWith("/q-summary/metrics")) return { json: { success: true, result: { backlog_count: 0 } } };
  if (call.url.endsWith("/q-dlq/metrics")) return { json: { success: true, result: { backlog_count: 35 } } };
  if (call.url.endsWith("/graphql")) {
    const query = String((call.body as { query: string }).query);
    if (query.includes("KvAccountWrites")) {
      return {
        json: {
          data: { viewer: { accounts: [{ kvOperationsAdaptiveGroups: [
            { sum: { requests: 1000 }, dimensions: { date: "2026-11-27", actionType: "write", namespaceId: "ns" } },
            { sum: { requests: 40 }, dimensions: { date: "2026-11-26", actionType: "write", namespaceId: "ns" } },
            { sum: { requests: 9 }, dimensions: { date: "2026-11-27", actionType: "read", namespaceId: "ns" } },
          ] }] } },
        },
      };
    }
    if (query.includes("WorkerInvocations")) {
      return {
        json: {
          data: { viewer: { accounts: [{ workersInvocationsAdaptive: [
            { sum: { requests: 3, errors: 3, subrequests: 0 }, dimensions: { status: "scriptThrewException" } },
          ] }] } },
        },
      };
    }
    return { json: { data: { viewer: { accounts: [{}] } } } };
  }
  return { json: { success: true, result: { events: { events: [] } } } };
}

describe("Diagnose Cloudflare workflow", () => {
  it("only runs when dispatched by hand from main or develop", () => {
    expect(onSection).toContain("workflow_dispatch:");
    expect(onSection).not.toMatch(/^\s{2}(push|pull_request|pull_request_target|schedule|workflow_run|repository_dispatch):/m);
    expect(workflow).toContain("if: github.repository == 'Studio344/tech-dashboard'");
    expect(workflow).toContain("refs/heads/main | refs/heads/develop) ;;");
  });

  it("keeps the token in the protected environment and env only", () => {
    expect(workflow).toMatch(/^permissions:\n {2}contents: read$/m);
    expect(workflow).toMatch(/environment:\n\s+name: cloudflare-production/);
    expect(workflow).toContain("persist-credentials: false");
    const secrets = new Set([...workflow.matchAll(/\$\{\{\s*secrets\.([A-Z_]+)\s*\}\}/g)].map((m) => m[1]));
    expect(secrets).toEqual(new Set(["CLOUDFLARE_API_TOKEN", "CLOUDFLARE_ACCOUNT_ID"]));
    for (const line of workflow.split("\n").filter((l) => l.includes("${{ secrets."))) {
      expect(line, line).toMatch(/^\s+[A-Z_]+: \$\{\{ secrets\.[A-Z_]+ \}\}$/);
    }
    expect(workflow).not.toMatch(/wrangler|set -x|echo "\$\{?CLOUDFLARE/);
    // The dispatch input reaches the script through env, never inline in run.
    expect(workflow).not.toMatch(/run:.*\$\{\{\s*inputs\./);
  });
});

describe("diagnose-cloudflare script", () => {
  it("sends only GET requests and read-only POST queries", async () => {
    const { calls, impl } = fakeFetch(healthyHandler);
    const client = diag.createClient({ token: TOKEN, accountId: ACCOUNT, fetchImpl: impl });
    await diag.diagnose({ client, hours: 24, nowMs: NOW });
    for (const call of calls) {
      if (call.method === "GET") continue;
      expect(call.method).toBe("POST");
      expect(call.url.endsWith("/graphql") || call.url.endsWith("/workers/observability/telemetry/query"), call.url).toBe(true);
      if (call.url.endsWith("/graphql")) {
        expect(String((call.body as { query: string }).query)).not.toMatch(/\bmutation\b/);
      }
    }
  });

  it("names the failure modes from the evidence", async () => {
    const { impl } = fakeFetch(healthyHandler);
    const client = diag.createClient({ token: TOKEN, accountId: ACCOUNT, fetchImpl: impl });
    const result = await diag.diagnose({ client, hours: 24, nowMs: NOW });
    const verdicts = result.verdicts.join("\n");
    expect(verdicts).toContain("tech-dashboard-summarizer");
    expect(verdicts).toContain("Dead-letter queue: 35 message(s)");
    expect(verdicts).toContain("reached the free daily limit (1000) on 2026-11-27");
    expect(verdicts).toContain("scriptThrewException=3");
  });

  // Until 2026-12-26 only the summary queue's dead-letter queue was read, so
  // nobody knew how many body jobs had failed every retry.
  it("reads the body queue and its dead-letter queue, and counts what each queue dead-lettered in the window", async () => {
    const operations = (rows: Array<[string, string | undefined, number]>) => ({
      json: { data: { viewer: { accounts: [{ queueMessageOperationsAdaptiveGroups: rows.map(
        ([actionType, outcome, count]) => ({ count, avg: { retryCount: 1, lagTime: 5 }, dimensions: { actionType, outcome } }),
      ) }] } } },
    });
    const { impl } = fakeFetch((call) => {
      const body = call.body as { query?: string; variables?: { queueId?: string } } | undefined;
      if (call.url.endsWith("/graphql") && String(body?.query).includes("QueueOperations")) {
        return body?.variables?.queueId === "q-body"
          ? operations([["WriteMessage", undefined, 30], ["DeleteMessage", "success", 20], ["DeleteMessage", "dlq", 2], ["RetryMessage", "dlq", 1]])
          : operations([["DeleteMessage", "success", 9]]);
      }
      return healthyHandler(call);
    });
    const client = diag.createClient({ token: TOKEN, accountId: ACCOUNT, fetchImpl: impl });
    const result = await diag.diagnose({ client, hours: 24, nowMs: NOW });

    const section = (title: string) => result.report.find((s: { title: string }) => s.title === title);
    expect(section("Queues and consumers").lines.join("\n")).toContain(
      "tech-dashboard-body: consumers=tech-dashboard-body (batch_size=1, max_retries=2, max_concurrency=?, retry_delay=?, dlq=tech-dashboard-body-dlq)",
    );
    expect(section("Realtime backlog: tech-dashboard-body-dlq").lines[0]).toContain("backlog_count=7");
    expect(section("Body queue message operations (last 24h)").lines).toContain(
      "DeleteMessage outcome=dlq: count=2, avgRetry=1, avgLagMs=5",
    );
    expect(result.verdicts).toEqual(expect.arrayContaining([
      "Dead-letter queue: 35 message(s). Jobs reached the consumer and failed every retry.",
      "Body dead-letter queue: 7 message(s). Body jobs reached the consumer and failed every retry.",
      "Body queue backlog now: 4 message(s).",
      "tech-dashboard-summary: 0 message(s) moved to its dead-letter queue in the window.",
      "tech-dashboard-body: 3 message(s) moved to its dead-letter queue in the window.",
    ]));
  });

  it("says nothing about a queue it could not read, instead of calling it empty", async () => {
    const { impl } = fakeFetch((call) => {
      if (call.url.endsWith("/queues")) {
        const listed = healthyHandler(call).json as { result: Array<{ queue_name: string }> };
        return { json: { success: true, result: listed.result.filter((q) => q.queue_name !== "tech-dashboard-body-dlq") } };
      }
      // A count that is missing is not an empty queue.
      if (call.url.endsWith("/q-dlq/metrics")) return { json: { success: true, result: { backlog_count: null } } };
      if (call.url.endsWith("/graphql")) return { json: { errors: [{ message: "not authorized for that account" }] } };
      return healthyHandler(call);
    });
    const client = diag.createClient({ token: TOKEN, accountId: ACCOUNT, fetchImpl: impl });
    const result = await diag.diagnose({ client, hours: 24, nowMs: NOW });
    expect(result.verdicts.join("\n")).not.toMatch(/dead-letter queue/i);
    expect(result.report.find((s: { title: string }) => s.title === "Realtime backlog: tech-dashboard-body-dlq"))
      .toMatchObject({ ok: false, lines: [expect.stringMatching(/^ERROR \(not-found\): /)] });
  });

  it("reports a missing consumer and zero invocations instead of guessing", () => {
    const verdicts = diag.buildVerdicts({ consumer: null, summarizerStatuses: [] }).join("\n");
    expect(verdicts).toContain("NONE attached");
    expect(verdicts).toContain("The consumer never ran.");
    expect(diag.buildVerdicts({}).join("\n")).toContain("Queue consumer: unknown");
  });

  it("keeps going section by section and categorizes a permission error", async () => {
    const { impl } = fakeFetch((call) => {
      if (call.url.endsWith("/graphql")) return { json: { errors: [{ message: "not authorized for that account" }] } };
      return healthyHandler(call);
    });
    const client = diag.createClient({ token: TOKEN, accountId: ACCOUNT, fetchImpl: impl });
    const result = await diag.diagnose({ client, hours: 24, nowMs: NOW });
    const failed = result.report.filter((s: { ok: boolean }) => !s.ok);
    expect(failed.length).toBeGreaterThan(0);
    expect(failed[0].lines[0]).toMatch(/^ERROR \(permission\): /);
    expect(result.report.find((s: { title: string }) => s.title === "Queues and consumers").ok).toBe(true);
  });

  it("never prints the token or account id, even when Cloudflare echoes them", async () => {
    const { impl } = fakeFetch((call) => ({
      status: 403,
      json: { success: false, errors: [{ code: 10000, message: `token ${TOKEN} has no access to ${ACCOUNT} (Bearer ${TOKEN})` }] },
    }));
    const client = diag.createClient({ token: TOKEN, accountId: ACCOUNT, fetchImpl: impl });
    const text = diag.formatReport(await diag.diagnose({ client, hours: 24, nowMs: NOW }));
    expect(text).not.toContain(TOKEN);
    expect(text).not.toContain(ACCOUNT);
    expect(text).toContain("ERROR (permission): HTTP 403: 10000: token *** has no access to ***");
  });

  it("rejects a missing token, a bad window and unknown arguments", () => {
    expect(() => diag.createClient({ token: "", accountId: ACCOUNT })).toThrow(/CLOUDFLARE_API_TOKEN/);
    expect(() => diag.createClient({ token: TOKEN, accountId: "" })).toThrow(/CLOUDFLARE_ACCOUNT_ID/);
    expect(diag.parseArgs(["--hours", "6"])).toEqual({ hours: 6 });
    expect(() => diag.parseArgs(["--hours", "0"])).toThrow(/1 to 72/);
    expect(() => diag.parseArgs(["--hours", "abc"])).toThrow(/1 to 72/);
    expect(() => diag.parseArgs(["--write"])).toThrow(/unknown argument/);
  });

  it("starts without npm packages, because the workflow installs none", () => {
    // Outside the repository, so that no node_modules can be found.
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "diagnose-cloudflare-")));
    try {
      cpSync(join(ROOT, "scripts"), dir, { recursive: true });
      const run = spawnSync(process.execPath, [join(dir, "diagnose-cloudflare.mjs")], { env: {}, encoding: "utf8" });
      expect(run.stderr).toContain("::error::diagnosis failed (config): CLOUDFLARE_API_TOKEN is not set");
      expect(run.status).toBe(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

type Answer = { status?: number; json: unknown };
type Section = { title: string; ok: boolean; lines: string[] };
type TelemetryQuery = {
  limit: number;
  offset?: string;
  offsetDirection?: string;
  parameters: { filters: { key: string }[] };
};

/** Two sections query telemetry: usage asks for one event type, logs for all. */
function kindOf(call: Call) {
  if (call.url.endsWith("/graphql")) return "graphql";
  if (!call.url.endsWith("/telemetry/query")) return "other";
  const event = (call.body as TelemetryQuery).parameters.filters.find((f) => f.key === "event");
  if (!event) return "logs";
  // "usage" is the summarizer's record, as before the body consumer logged its own.
  return event.value === "body-usage.v1" ? "body-usage" : "usage";
}

function eventsAnswer(events: unknown[], count: number | null = events.length): Answer {
  return { json: { success: true, result: { events: { count, events } } } };
}

/** One delivery with a single call of 1500 tokens, as a telemetry event. */
function usageEvent(id: string, result = "stored", url = `https://example.com/${id}`) {
  const model = "claude-sonnet-5-5";
  const tokens = { model, inputTokens: 1000, outputTokens: 500, cacheReadTokens: 0, cacheWriteTokens: 0 };
  const reasons = result === "stored" ? [] : ["unusable-summary-text"];
  return {
    timestamp: NOW - 60_000,
    $metadata: { id, level: "info" },
    source: {
      event: "summary-usage.v1",
      url,
      entryId: id,
      source: "example-source",
      delivery: 1,
      outcome: result,
      callCount: 1,
      totalTokens: 1500,
      unstoredTokens: result === "stored" ? 0 : 1500,
      calls: [{ model, result, reasons, usage: { thinkingTokens: null, models: [tokens] } }],
    },
  };
}

/** Answers every GraphQL query; only the invocation sections read these rows. */
function invocationsAnswer(status: string, requests: number): Answer {
  const row = { sum: { requests }, dimensions: { status } };
  return { json: { data: { viewer: { accounts: [{ workersInvocationsAdaptive: [row] }] } } } };
}

/** The diagnosis of an account without trouble, except for what `answer` replies to. */
async function diagnoseWith(answer: (kind: string, query: TelemetryQuery) => Answer | undefined) {
  const { calls, impl } = fakeFetch((call) => {
    const kind = kindOf(call);
    return answer(kind, call.body as TelemetryQuery)
      ?? (kind === "graphql" ? invocationsAnswer("success", 9) : healthyHandler(call));
  });
  const client = diag.createClient({ token: TOKEN, accountId: ACCOUNT, fetchImpl: impl });
  const result = await diag.diagnose({ client, hours: 24, nowMs: NOW });
  const report: Section[] = result.report;
  return {
    titles: report.map((s) => s.title),
    usage: report.find((s) => s.title.startsWith("Summary generation usage")),
    logs: report.find((s) => s.title.startsWith("Summarizer log events")),
    verdicts: result.verdicts as string[],
    queries: (kind: string) => calls.filter((call) => kindOf(call) === kind).map((call) => call.body as TelemetryQuery),
  };
}

describe("summary generation usage in the diagnosis", () => {
  it("reports the token usage right before the log events, with a verdict", async () => {
    const { titles, usage, verdicts, queries } = await diagnoseWith((kind) =>
      kind === "usage" ? eventsAnswer([usageEvent("e1"), usageEvent("e2", "rejected")]) : undefined);
    expect(titles.slice(-2)).toEqual([
      "Summary generation usage (last 24h)",
      "Summarizer log events (last 24h, newest 30)",
    ]);
    expect(usage?.ok).toBe(true);
    expect(usage?.lines).toContain("tokens: total=3000, input=2000, output=1000, cache_read=0, cache_write=0");
    expect(usage?.lines.at(-1)).toBe(
      "  tokens=1500, calls=1, deliveries=1, enqueues=1, last=rejected, https://example.com/e2",
    );
    expect(verdicts.at(-1)).toBe(
      "Summary generation used 3000 tokens in 2 call(s): 1500 (50.0%) bought no stored summary, and 1 of 2 entries got none.",
    );
    expect(queries("usage")).toEqual([
      {
        queryId: "techdb-summary-usage",
        timeframe: { from: NOW - 24 * 3_600_000, to: NOW },
        view: "events",
        limit: 2000,
        parameters: {
          filters: [
            { key: "$workers.scriptName", operation: "eq", type: "string", value: "tech-dashboard-summarizer" },
            { key: "event", operation: "eq", type: "string", value: "summary-usage.v1" },
          ],
        },
      },
    ]);
  });

  it.each([
    { why: "until the matched number is read", count: 5, next: [["e3", "next"]] },
    { why: "until nothing new comes when the API sends no count", count: null, next: [["e3", "next"], ["e5", "next"]] },
  ])("reads on $why and counts a repeated event once", async ({ count, next }) => {
    const all = ["e1", "e2", "e3", "e4", "e5"].map((id) => usageEvent(id));
    const { usage, queries } = await diagnoseWith((kind, query) =>
      kind === "usage" ? eventsAnswer(query.offset ? all.slice(2) : all.slice(0, 3), count) : undefined);
    expect(queries("usage").map((q) => [q.offset, q.offsetDirection])).toEqual([[undefined, undefined], ...next]);
    expect(usage?.lines[0]).toMatch(/^records=5 .*, calls=5$/);
  });

  it("keeps the count of the first page when later pages count only what is left", async () => {
    const all = ["e1", "e2", "e3", "e4", "e5"].map((id) => usageEvent(id));
    const { usage } = await diagnoseWith((kind, query) => {
      if (kind !== "usage") return undefined;
      const start = all.findIndex((event) => event.$metadata.id === query.offset) + 1;
      return eventsAnswer(all.slice(start, start + 2), all.length - start);
    });
    expect(usage?.lines[0]).toMatch(/^records=5 .*, calls=5$/);
  });

  it.each([
    { why: "a page brings nothing new", idsOf: () => ["e1", "e2"], requests: 2, read: 2 },
    { why: "ten pages are not enough", idsOf: (page: number) => [`e${page}`], requests: 10, read: 10 },
  ])("says INCOMPLETE when $why", async ({ idsOf, requests, read }) => {
    let page = 0;
    const { usage, verdicts, queries } = await diagnoseWith((kind) =>
      kind === "usage" ? eventsAnswer(idsOf(++page).map((id) => usageEvent(id)), 99) : undefined);
    const incomplete = `INCOMPLETE: read ${read} of 99 usage event(s), so the totals are too low.`;
    expect(queries("usage")).toHaveLength(requests);
    expect(usage?.lines[0]).toBe(incomplete);
    expect(verdicts.at(-1)).toContain(incomplete);
  });

  it.each([
    { why: "it ran", graphql: undefined, text: "although the summarizer was invoked 9 time(s)" },
    {
      why: "it never ran",
      graphql: { json: { data: { viewer: { accounts: [{}] } } } },
      text: "the summarizer was not invoked",
    },
    {
      why: "its invocations are unknown",
      graphql: { json: { errors: [{ message: "not authorized for that account" }] } },
      text: "the number of summarizer invocations is unknown",
    },
  ])("compares zero records with the summarizer's invocations when $why", async ({ graphql, text }) => {
    const { usage, logs, verdicts } = await diagnoseWith((kind) => (kind === "graphql" ? graphql : undefined));
    expect(usage).toMatchObject({ ok: true, lines: [expect.stringContaining(text)] });
    expect(logs).toMatchObject({ ok: true, lines: ["no log events returned"] });
    expect(verdicts.at(-1)).toBe(`Summary generation usage: ${usage?.lines[0]}`);
  });

  it("warns that an invocation cut off by the platform may have left no record", async () => {
    const { verdicts } = await diagnoseWith((kind) => {
      if (kind === "graphql") return invocationsAnswer("exceededResources", 2);
      return kind === "usage" ? eventsAnswer([usageEvent("e1")]) : undefined;
    });
    expect(verdicts.at(-1)).toContain("UNLOGGED: summarizer invocations ended as exceededResources=2.");
  });

  it("shows the first event it cannot read, redacted", async () => {
    const source = { event: "summary-usage.v1", body: { url: `https://example.com/${TOKEN}` } };
    const { usage } = await diagnoseWith((kind) =>
      kind === "usage" ? eventsAnswer([usageEvent("e1"), { ...usageEvent("e2"), source }]) : undefined);
    expect(usage?.lines[0]).toMatch(/^UNREADABLE: 1 event/);
    expect(usage?.lines.at(-1)).toBe(
      'first unreadable event: {"event":"summary-usage.v1","body":{"url":"https://example.com/***"}}',
    );
  });

  it("names a permission error and says in the verdicts that the usage is unknown", async () => {
    const { usage, logs, verdicts } = await diagnoseWith((kind) =>
      kind === "usage"
        ? { status: 403, json: { success: false, errors: [{ code: 10000, message: "Authentication error" }] } }
        : undefined);
    expect(usage?.ok).toBe(false);
    expect(usage?.lines).toHaveLength(2);
    expect(usage?.lines[0]).toBe("ERROR (permission): HTTP 403: 10000: Authentication error");
    expect(logs?.ok).toBe(true);
    expect(verdicts.at(-1)).toBe("Summary generation usage: unknown (its section failed).");
  });

  // 2026-12-28: the usage sections failed with "HTTP 403: 10000: Authentication
  // error" run after run, and the message did not say which permission the
  // token lacks. The names are the ones of Cloudflare's API reference.
  it("names the token permissions the telemetry query accepts when it answers 403", async () => {
    const { usage } = await diagnoseWith((kind) =>
      kind === "usage"
        ? { status: 403, json: { success: false, errors: [{ code: 10000, message: "Authentication error" }] } }
        : undefined);
    const hint = usage?.lines[1] ?? "";
    expect(hint).toMatch(/^HINT: POST \/accounts\/\{account_id\}\/workers\/observability\/telemetry\/query needs an API token with one of these account permissions: /);
    expect(diag.TELEMETRY_QUERY_PERMISSIONS).toEqual([
      "Workers Observability Read",
      "Observability Read",
      "Workers Metadata Read-Only",
      "Workers Observability Write",
      "Observability Write",
    ]);
    for (const permission of diag.TELEMETRY_QUERY_PERMISSIONS) expect(hint).toContain(permission);
    // Where to read the same records by hand until the permission is there.
    expect(hint).toContain("body-usage.v1");
    expect(hint).toContain("summary-usage.v1");
    expect(hint).not.toContain(TOKEN);
    expect(hint).not.toContain(ACCOUNT);
  });

  it("adds no permission hint to another kind of failure, or to another endpoint", async () => {
    const unavailable = await diagnoseWith((kind) =>
      kind === "usage" ? { status: 503, json: { success: false, errors: [{ code: 1, message: "unavailable" }] } } : undefined);
    expect(unavailable.usage?.lines).toEqual(["ERROR (cloudflare-unavailable): HTTP 503: 1: unavailable"]);
    const { impl } = fakeFetch((call) =>
      call.url.endsWith("/queues")
        ? { status: 403, json: { success: false, errors: [{ code: 10000, message: "Authentication error" }] } }
        : healthyHandler(call));
    const client = diag.createClient({ token: TOKEN, accountId: ACCOUNT, fetchImpl: impl });
    const { report } = await diag.diagnose({ client, hours: 24, nowMs: NOW });
    const queues = report.find((s: { title: string }) => s.title === "Queues and consumers");
    expect(queues.lines).toEqual(["ERROR (permission): HTTP 403: 10000: Authentication error"]);
  });

  it("redacts and cuts a printed url without losing the numbers in front of it", async () => {
    const url = `https://example.com/${TOKEN}/${"x".repeat(400)}`;
    const { usage } = await diagnoseWith((kind) =>
      kind === "usage" ? eventsAnswer([usageEvent("e1", "rejected", url)]) : undefined);
    const line = usage?.lines.at(-1);
    expect(line).toMatch(/^ {2}tokens=1500, calls=1, .*, https:\/\/example\.com\/\*\*\*\/x+…$/);
    expect(line).toHaveLength(301);
  });

  it("keeps a feed url with line breaks on its line, inside the code block of the report", async () => {
    // A feed's <link> is stored as it is, and may contain &#10;.
    const url = "https://example.com/a\r\n```\n::error::forged\n[Sign in](https://evil.example)";
    const { usage, logs } = await diagnoseWith((kind) => {
      if (kind === "usage") return eventsAnswer([usageEvent("e1", "rejected", url)]);
      return kind === "logs"
        ? eventsAnswer([{ timestamp: NOW, $metadata: { id: "log", level: "warn", message: `rejected ${url}` } }])
        : undefined;
    });
    const printed = "https://example.com/a ``` ::error::forged [Sign in](https://evil.example)";
    expect(usage?.lines.at(-1)).toMatch(/^ {2}tokens=1500, .*, last=rejected, https/);
    expect(usage?.lines.at(-1)?.endsWith(printed)).toBe(true);
    expect(logs?.lines).toEqual([`2026-11-27T12:00:00.000Z [warn] rejected ${printed}`]);
  });

  it("keeps usage records out of the log events and shows the newest 30 of the rest", async () => {
    // Oldest first: the API does not document an order.
    const lines = Array.from({ length: 40 }, (_, i) => ({
      timestamp: NOW - (40 - i) * 1000,
      $metadata: { id: `log-${i}`, level: "warn", message: `[summarizer] line ${i}` },
    }));
    const { logs, queries } = await diagnoseWith((kind) =>
      kind === "logs" ? eventsAnswer([usageEvent("e1"), ...lines, usageEvent("e2")]) : undefined);
    expect(queries("logs")).toMatchObject([{ limit: 200 }]);
    expect(logs?.lines).toHaveLength(31);
    expect(logs?.lines[0]).toBe("2026-11-27T11:59:59.000Z [warn] [summarizer] line 39");
    expect(logs?.lines[29]).toBe("2026-11-27T11:59:30.000Z [warn] [summarizer] line 10");
    expect(logs?.lines[30]).toBe("(2 of the 42 events read are usage records, see the section above)");
  });
});

describe("body generation usage in the diagnosis", () => {
  /** One body delivery: a stage-2 body call of the writer and the check of the verifier. */
  function bodyUsageEvent(id: string) {
    const usage = (model: string, inputTokens: number, outputTokens: number) => ({
      thinkingTokens: null,
      models: [{ model, inputTokens, outputTokens, cacheReadTokens: 0, cacheWriteTokens: 0 }],
    });
    return {
      timestamp: NOW - 60_000,
      $metadata: { id, level: "info" },
      source: {
        event: "body-usage.v1",
        url: `https://example.com/${id}`,
        entryId: id,
        source: "example-source",
        delivery: 1,
        outcome: "stored",
        stage2: { status: "applied", fullTextChars: 5000, sentences: 40, flagged: 0 },
        callCount: 2,
        totalTokens: 9000,
        unstoredTokens: 0,
        calls: [
          { kind: "stage2-body-ja", model: "claude-sonnet-5-5", result: "stored", reasons: [], usage: usage("claude-sonnet-5-5", 3000, 2000) },
          { kind: "stage2-verify", model: "claude-opus-5-5", result: "stored", reasons: [], usage: usage("claude-opus-5-5", 3500, 500) },
        ],
      },
    };
  }

  async function diagnoseBody(bodyEvents: unknown[]) {
    const { calls, impl } = fakeFetch((call) => {
      const kind = kindOf(call);
      if (kind === "body-usage") return eventsAnswer(bodyEvents);
      return kind === "graphql" ? invocationsAnswer("success", 9) : healthyHandler(call);
    });
    const client = diag.createClient({ token: TOKEN, accountId: ACCOUNT, fetchImpl: impl });
    const result = await diag.diagnose({ client, hours: 24, nowMs: NOW });
    const report: Section[] = result.report;
    return {
      titles: report.map((s) => s.title),
      body: report.find((s) => s.title.startsWith("Body generation usage")),
      verdicts: result.verdicts as string[],
      queries: calls.filter((call) => kindOf(call) === "body-usage").map((call) => call.body as TelemetryQuery),
    };
  }

  it("reads the body consumer's records in a section of its own, before the summary usage", async () => {
    const { titles, body, verdicts, queries } = await diagnoseBody([bodyUsageEvent("b1")]);
    expect(titles.slice(-3)).toEqual([
      "Body generation usage (last 24h)",
      "Summary generation usage (last 24h)",
      "Summarizer log events (last 24h, newest 30)",
    ]);
    expect(body?.ok).toBe(true);
    expect(body?.lines).toContain("tokens: total=9000, input=6500, output=2500, cache_read=0, cache_write=0");
    expect(body?.lines).toContain("  stage2-verify: calls=1, total=4000, input=3500, output=500, cache_read=0, cache_write=0");
    expect(body?.lines).toContain("  applied=1");
    expect(verdicts).toContain(
      "Body generation used 9000 tokens in 2 call(s): 0 (0.0%) bought no stored body, and 0 of 1 entries got none.",
    );
    expect(queries).toEqual([
      {
        queryId: "techdb-body-usage",
        timeframe: { from: NOW - 24 * 3_600_000, to: NOW },
        view: "events",
        limit: 2000,
        parameters: {
          filters: [
            { key: "$workers.scriptName", operation: "eq", type: "string", value: "tech-dashboard-body" },
            { key: "event", operation: "eq", type: "string", value: "body-usage.v1" },
          ],
        },
      },
    ]);
  });

  it("says that no body record is in the window before the consumer is released", async () => {
    const { body, verdicts } = await diagnoseBody([]);
    expect(body?.ok).toBe(true);
    expect(verdicts).toContain(
      "Body generation usage: no usage record in the window; the number of body worker invocations is unknown.",
    );
  });
});
