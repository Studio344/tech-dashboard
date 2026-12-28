#!/usr/bin/env node

// Read-only Cloudflare diagnosis for the summary pipeline (site-owner request
// 2026-11-27). The Publisher sends summary jobs to the `tech-dashboard-summary`
// Queue, `tech-dashboard-summarizer` writes the result to the SUMMARY_CACHE KV
// namespace, and the next Publisher run merges it. When summaries stop landing
// while the summarizer `/health` stays clean, the cause is either that the
// consumer never processes the jobs, or that every KV write fails (which also
// stops the summarizer's own issue record). Neither is visible from GitHub, so
// this script reads the account's own numbers:
//
//   1. Queue list: queue ids, the consumer attached to each queue.
//   2. Realtime backlog of the summary queue, the body queue and the
//      dead-letter queue of each.
//   3. GraphQL: queue backlog over time and consumer concurrency (summary
//      queue), message writes / reads / deletes by outcome (success, dlq,
//      fail) for both queues, with the number each moved to its dead-letter
//      queue in the window.
//   4. GraphQL: KV operations per day (reads, writes) against the free-tier
//      daily write limit.
//   5. GraphQL: Worker invocations by status for the summarizer and the bridge.
//   6. Workers Observability: tokens and outcome of every summary Queue
//      delivery, from the summarizer's `summary-usage.v1` records
//      (summary-usage.mjs), and the same for every body Queue delivery, from
//      the body consumer's `body-usage.v1` records.
//   7. Workers Observability: the summarizer's other recent log events (errors
//      and `[summarizer]` messages). 6 and 7 need a token that may read them:
//      one of the permissions in TELEMETRY_QUERY_PERMISSIONS below. Without it
//      these sections fail with HTTP 403 and name the permissions.
//
// Only GET requests and read-only queries (GraphQL, telemetry query) are sent.
// Nothing is written, purged, retried or redeployed. Each section reports its
// own result, so a missing token permission shows up as that section's error
// instead of stopping the whole run. The token and account id never appear in
// output: requests carry them in headers / paths only and every error message
// is passed through `redact`.
//
// Usage (GitHub Actions sets the env from the protected environment):
//   CLOUDFLARE_API_TOKEN=... CLOUDFLARE_ACCOUNT_ID=... node scripts/diagnose-cloudflare.mjs [--hours 24]

import { appendFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import {
  BODY_USAGE,
  SUMMARY_USAGE,
  aggregateUsage,
  formatUsage,
  isUsageEvent,
  readUsageRecord,
  usageVerdict,
} from "./summary-usage.mjs";

export const API_BASE = "https://api.cloudflare.com/client/v4";
export const SUMMARY_QUEUE = "tech-dashboard-summary";
export const SUMMARY_DLQ = "tech-dashboard-summary-dlq";
// The body lane (worker-body/wrangler.toml). Its dead-letter queue was not
// read before 2026-12-26, so nobody knew how many body jobs ended there.
export const BODY_QUEUE = "tech-dashboard-body";
export const BODY_DLQ = "tech-dashboard-body-dlq";
const QUEUES = [SUMMARY_QUEUE, SUMMARY_DLQ, BODY_QUEUE, BODY_DLQ];
/** Where a queue's backlog goes in `facts`. */
const BACKLOG_FACT = {
  [SUMMARY_QUEUE]: "summaryBacklog",
  [SUMMARY_DLQ]: "dlqBacklog",
  [BODY_QUEUE]: "bodyBacklog",
  [BODY_DLQ]: "bodyDlqBacklog",
};
// Same namespace id as worker/wrangler.toml and worker-summarizer/wrangler.toml.
export const SUMMARY_KV_NAMESPACE = "6d67debb991742efadfec473a121f5fc";
export const SCRIPTS = ["tech-dashboard-summarizer", "tech-dashboard-harness"];
const SUMMARIZER_SCRIPT = "tech-dashboard-summarizer";
export const BODY_SCRIPT = "tech-dashboard-body";
export const KV_FREE_DAILY_WRITE_LIMIT = 1000;
const MAX_TEXT = 300;
const MAX_EVENTS = 30;
// More than MAX_EVENTS, because usage records are dropped from the log section.
const LOG_EVENTS_READ = 200;
// 2000 is the most the telemetry API returns per request.
const USAGE_PAGE_SIZE = 2000;
const MAX_USAGE_PAGES = 10;

export class DiagnosisError extends Error {
  constructor(category, message) {
    super(message);
    this.name = "DiagnosisError";
    this.category = category;
  }
}

const TELEMETRY_QUERY_PATH = "/workers/observability/telemetry/query";
/**
 * The API token permissions that Cloudflare's API reference lists for the
 * telemetry query ("Token permissions, any one of 5"), read 2026-12-28 from
 * developers.cloudflare.com/api/resources/workers/subresources/observability/subresources/telemetry/methods/query/
 * The read-only ones come first: this script only reads.
 */
export const TELEMETRY_QUERY_PERMISSIONS = [
  "Workers Observability Read",
  "Observability Read",
  "Workers Metadata Read-Only",
  "Workers Observability Write",
  "Observability Write",
];
const TELEMETRY_PERMISSION_HINT =
  `HINT: POST /accounts/{account_id}${TELEMETRY_QUERY_PATH} needs an API token with one of these account permissions: ${TELEMETRY_QUERY_PERMISSIONS.join(", ")}. `
  + "The sections above work without it, so the token lacks only this one. Until it is added, the same records can be read by hand in the Query Builder of the Cloudflare dashboard (Workers Observability), filter event = body-usage.v1 or summary-usage.v1.";

/**
 * Remove the secrets and anything token-shaped from text before printing it,
 * and keep it on one line: a feed's URL may contain line breaks, which would
 * close the report's code block or start a workflow command.
 */
export function redact(text, secrets = []) {
  let out = String(text ?? "").replace(/[\p{Cc}\u2028\u2029]+/gu, " ");
  for (const secret of secrets) {
    if (secret && secret.length >= 4) out = out.split(secret).join("***");
  }
  out = out.replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, "Bearer ***");
  out = out.replace(/sk-ant-[A-Za-z0-9_-]+/g, "sk-ant-***");
  return out.length > MAX_TEXT ? `${out.slice(0, MAX_TEXT)}…` : out;
}

export function parseArgs(argv) {
  let hours = 24;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--hours") {
      hours = Number(argv[++i]);
    } else {
      throw new DiagnosisError("usage", `unknown argument ${argv[i]}`);
    }
  }
  if (!Number.isInteger(hours) || hours < 1 || hours > 72) {
    throw new DiagnosisError("usage", "--hours must be an integer from 1 to 72");
  }
  return { hours };
}

function classifyHttp(status) {
  if (status === 401 || status === 403) return "permission";
  if (status === 404) return "not-found";
  if (status === 429) return "rate-limited";
  if (status >= 500) return "cloudflare-unavailable";
  return "request-rejected";
}

function apiErrorText(body) {
  const errors = Array.isArray(body?.errors) ? body.errors : [];
  return errors
    .map((e) => (e?.code ? `${e.code}: ${e.message ?? ""}` : String(e?.message ?? e)))
    .join("; ");
}

export function createClient({ token, accountId, fetchImpl = fetch }) {
  if (!token) throw new DiagnosisError("config", "CLOUDFLARE_API_TOKEN is not set");
  if (!accountId) throw new DiagnosisError("config", "CLOUDFLARE_ACCOUNT_ID is not set");
  const secrets = [token, accountId];
  const headers = {
    authorization: `Bearer ${token}`,
    "content-type": "application/json",
  };

  async function call(method, path, body) {
    let response;
    try {
      response = await fetchImpl(`${API_BASE}${path}`, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch (err) {
      throw new DiagnosisError("network", redact(err instanceof Error ? err.message : err, secrets));
    }
    let parsed;
    try {
      parsed = await response.json();
    } catch {
      throw new DiagnosisError(classifyHttp(response.status), `HTTP ${response.status}, body is not JSON`);
    }
    if (!response.ok || parsed?.success === false) {
      const detail = apiErrorText(parsed) || `HTTP ${response.status}`;
      throw new DiagnosisError(
        response.ok ? "request-rejected" : classifyHttp(response.status),
        redact(`HTTP ${response.status}: ${detail}`, secrets),
      );
    }
    return parsed;
  }

  return {
    secrets,
    accountPath: `/accounts/${encodeURIComponent(accountId)}`,
    accountId,
    get: (path) => call("GET", path),
    post: (path, body) => call("POST", path, body),
    async graphql(query, variables) {
      const parsed = await call("POST", "/graphql", { query, variables });
      if (Array.isArray(parsed?.errors) && parsed.errors.length > 0) {
        const text = parsed.errors.map((e) => e?.message ?? String(e)).join("; ");
        const category = /authoriz|permission|access/i.test(text) ? "permission" : "query-rejected";
        throw new DiagnosisError(category, redact(text, secrets));
      }
      return parsed?.data?.viewer?.accounts?.[0] ?? {};
    },
  };
}

const QUEUE_BACKLOG_QUERY = `query QueueBacklog($accountTag: string!, $queueId: string!, $start: Time!, $end: Time!) {
  viewer { accounts(filter: { accountTag: $accountTag }) {
    queueBacklogAdaptiveGroups(limit: 10000, filter: { queueId: $queueId, datetime_geq: $start, datetime_leq: $end }, orderBy: [datetimeHour_ASC]) {
      avg { messages bytes }
      dimensions { datetimeHour }
    }
  } }
}`;

const QUEUE_OPERATIONS_QUERY = `query QueueOperations($accountTag: string!, $queueId: string!, $start: Time!, $end: Time!) {
  viewer { accounts(filter: { accountTag: $accountTag }) {
    queueMessageOperationsAdaptiveGroups(limit: 10000, filter: { queueId: $queueId, datetime_geq: $start, datetime_leq: $end }) {
      count
      avg { retryCount lagTime }
      dimensions { actionType consumerType outcome }
    }
  } }
}`;

const QUEUE_CONSUMER_QUERY = `query QueueConsumer($accountTag: string!, $queueId: string!, $start: Time!, $end: Time!) {
  viewer { accounts(filter: { accountTag: $accountTag }) {
    queueConsumerMetricsAdaptiveGroups(limit: 10000, filter: { queueId: $queueId, datetime_geq: $start, datetime_leq: $end }, orderBy: [datetimeHour_ASC]) {
      avg { concurrency }
      dimensions { datetimeHour }
    }
  } }
}`;

const KV_OPERATIONS_QUERY = `query KvOperations($accountTag: string!, $namespaceId: string!, $start: Date!, $end: Date!) {
  viewer { accounts(filter: { accountTag: $accountTag }) {
    kvOperationsAdaptiveGroups(limit: 10000, filter: { namespaceId: $namespaceId, date_geq: $start, date_leq: $end }, orderBy: [date_ASC]) {
      sum { requests }
      dimensions { date actionType }
    }
  } }
}`;

const KV_ACCOUNT_WRITES_QUERY = `query KvAccountWrites($accountTag: string!, $start: Date!, $end: Date!) {
  viewer { accounts(filter: { accountTag: $accountTag }) {
    kvOperationsAdaptiveGroups(limit: 10000, filter: { date_geq: $start, date_leq: $end }, orderBy: [date_ASC]) {
      sum { requests }
      dimensions { date actionType namespaceId }
    }
  } }
}`;

const WORKER_INVOCATIONS_QUERY = `query WorkerInvocations($accountTag: string!, $scriptName: string!, $start: string!, $end: string!) {
  viewer { accounts(filter: { accountTag: $accountTag }) {
    workersInvocationsAdaptive(limit: 10000, filter: { scriptName: $scriptName, datetime_geq: $start, datetime_leq: $end }) {
      sum { requests errors subrequests }
      dimensions { status }
    }
  } }
}`;

function isoDate(ms) {
  return new Date(ms).toISOString().slice(0, 10);
}

/** Sum rows by a key built from their dimensions. */
export function sumBy(rows, keyOf, valueOf) {
  const totals = new Map();
  for (const row of rows ?? []) {
    const key = keyOf(row);
    totals.set(key, (totals.get(key) ?? 0) + Number(valueOf(row) ?? 0));
  }
  return [...totals.entries()].sort(([a], [b]) => String(a).localeCompare(String(b)));
}

/**
 * Turn the gathered numbers into the few verdicts the owner needs. Every
 * verdict names the evidence; a missing section yields "unknown", never a
 * guess.
 */
export function buildVerdicts(facts) {
  const verdicts = [];
  if (facts.consumer === undefined) {
    verdicts.push("Queue consumer: unknown (queue list unavailable)");
  } else if (facts.consumer === null) {
    verdicts.push(`Queue consumer: NONE attached to ${SUMMARY_QUEUE}. Jobs are never processed.`);
  } else {
    verdicts.push(`Queue consumer: ${facts.consumer} is attached to ${SUMMARY_QUEUE}.`);
  }
  if (typeof facts.dlqBacklog === "number") {
    verdicts.push(
      facts.dlqBacklog > 0
        ? `Dead-letter queue: ${facts.dlqBacklog} message(s). Jobs reached the consumer and failed every retry.`
        : "Dead-letter queue: empty.",
    );
  }
  if (typeof facts.summaryBacklog === "number") {
    verdicts.push(`Summary queue backlog now: ${facts.summaryBacklog} message(s).`);
  }
  if (typeof facts.bodyDlqBacklog === "number") {
    verdicts.push(
      facts.bodyDlqBacklog > 0
        ? `Body dead-letter queue: ${facts.bodyDlqBacklog} message(s). Body jobs reached the consumer and failed every retry.`
        : "Body dead-letter queue: empty.",
    );
  }
  if (typeof facts.bodyBacklog === "number") {
    verdicts.push(`Body queue backlog now: ${facts.bodyBacklog} message(s).`);
  }
  // Messages a consumer handed to a dead-letter queue in the window. Unlike
  // the backlog above, this does not fall when Cloudflare expires old messages.
  for (const [name, count] of facts.deadLettered ?? []) {
    verdicts.push(`${name}: ${count} message(s) moved to its dead-letter queue in the window.`);
  }
  if (facts.kvWritesByDay) {
    const over = facts.kvWritesByDay.filter(([, n]) => n >= KV_FREE_DAILY_WRITE_LIMIT);
    verdicts.push(
      over.length > 0
        ? `KV writes reached the free daily limit (${KV_FREE_DAILY_WRITE_LIMIT}) on ${over.map(([d]) => d).join(", ")}. Writes after that fail, including the summarizer's issue record.`
        : `KV writes stayed under ${KV_FREE_DAILY_WRITE_LIMIT}/day in the window (account total).`,
    );
  }
  if (facts.summarizerStatuses) {
    const total = facts.summarizerStatuses.reduce((n, [, v]) => n + v, 0);
    verdicts.push(
      total === 0
        ? "Summarizer invocations: 0 in the window. The consumer never ran."
        : `Summarizer invocations by status: ${facts.summarizerStatuses.map(([s, v]) => `${s}=${v}`).join(", ")}.`,
    );
  }
  // Only a run that read the body consumer's records has this key.
  if ("bodyUsage" in facts) {
    verdicts.push(
      facts.bodyUsage
        ? usageVerdict(facts.bodyUsage, undefined)
        : "Body generation usage: unknown (its section failed).",
    );
  }
  verdicts.push(
    facts.summaryUsage
      ? usageVerdict(facts.summaryUsage, facts.summarizerStatuses)
      : "Summary generation usage: unknown (its section failed).",
  );
  return verdicts;
}

/** One page of a Worker's Workers Logs events (the summarizer's by default), and how many match in all. */
async function queryEvents(client, timeframe, { filters = [], script = SUMMARIZER_SCRIPT, ...query }) {
  let body;
  try {
    body = await client.post(`${client.accountPath}${TELEMETRY_QUERY_PATH}`, {
      timeframe,
      view: "events",
      ...query,
      parameters: {
        filters: [
          { key: "$workers.scriptName", operation: "eq", type: "string", value: script },
          ...filters,
        ],
      },
    });
  } catch (err) {
    // The error of the API names no permission ("10000: Authentication
    // error"). The section says which one this endpoint needs.
    if (err instanceof DiagnosisError && err.category === "permission") err.hint = TELEMETRY_PERMISSION_HINT;
    throw err;
  }
  const events = body?.result?.events?.events ?? body?.result?.events;
  return { events: Array.isArray(events) ? events : [], count: body?.result?.events?.count };
}

/**
 * Every usage record event in the timeframe, page by page. The API reference
 * names no sort order, so pages are merged on the event id. `matched` is the
 * API's own count; the report compares it with what was read.
 */
async function readUsageEvents(
  client,
  timeframe,
  { kind = SUMMARY_USAGE, script = SUMMARIZER_SCRIPT, queryId = "techdb-summary-usage" } = {},
) {
  const found = new Map();
  let matched;
  let paging = {};
  for (let page = 0; page < MAX_USAGE_PAGES; page++) {
    const { events, count } = await queryEvents(client, timeframe, {
      queryId,
      script,
      limit: USAGE_PAGE_SIZE,
      filters: [{ key: "event", operation: "eq", type: "string", value: kind.event }],
      ...paging,
    });
    const before = found.size;
    for (const event of events) found.set(event?.$metadata?.id ?? event, event);
    // The first page's count: later pages may count only what is left.
    matched ??= count;
    const offset = events.at(-1)?.$metadata?.id;
    // Without a count, only a page that brings nothing new ends the reading.
    if (found.size === before || found.size >= (matched ?? Infinity) || !offset) break;
    paging = { offset, offsetDirection: "next" };
  }
  return { events: [...found.values()], matched: matched ?? found.size };
}

async function section(report, title, fn) {
  try {
    const lines = await fn();
    report.push({ title, ok: true, lines });
  } catch (err) {
    const category = err instanceof DiagnosisError ? err.category : "unexpected";
    const message = err instanceof Error ? err.message : String(err);
    const hint = err instanceof DiagnosisError && typeof err.hint === "string" ? [err.hint] : [];
    report.push({ title, ok: false, lines: [`ERROR (${category}): ${message}`, ...hint] });
  }
}

export async function diagnose({ client, hours, nowMs = Date.now() }) {
  const end = new Date(nowMs).toISOString();
  const start = new Date(nowMs - hours * 3_600_000).toISOString();
  const startDate = isoDate(nowMs - hours * 3_600_000);
  const endDate = isoDate(nowMs);
  const accountTag = client.accountId;
  const facts = {};
  const report = [];
  let queues = [];

  await section(report, "Queues and consumers", async () => {
    const body = await client.get(`${client.accountPath}/queues`);
    queues = Array.isArray(body?.result) ? body.result : [];
    const lines = [];
    for (const name of QUEUES) {
      const queue = queues.find((q) => q?.queue_name === name);
      if (!queue) {
        lines.push(`${name}: not found in this account`);
        if (name === SUMMARY_QUEUE) facts.consumer = null;
        continue;
      }
      const consumers = Array.isArray(queue.consumers) ? queue.consumers : [];
      const described = consumers.map((c) => {
        const target = c?.script ?? c?.service ?? c?.script_name ?? c?.type ?? "unknown";
        const s = c?.settings ?? {};
        return `${target} (batch_size=${s.batch_size ?? "?"}, max_retries=${s.max_retries ?? "?"}, max_concurrency=${s.max_concurrency ?? "?"}, retry_delay=${s.retry_delay ?? "?"}, dlq=${c?.dead_letter_queue ?? "?"})`;
      });
      if (name === SUMMARY_QUEUE) facts.consumer = described.length > 0 ? described.join("; ") : null;
      lines.push(`${name}: consumers=${described.length > 0 ? described.join("; ") : "none"}, producers=${Array.isArray(queue.producers) ? queue.producers.map((p) => p?.script ?? p?.type ?? "?").join(", ") || "none" : "?"}`);
    }
    return lines;
  });

  const queueId = (name) => queues.find((q) => q?.queue_name === name)?.queue_id;

  for (const name of QUEUES) {
    await section(report, `Realtime backlog: ${name}`, async () => {
      const id = queueId(name);
      if (!id) throw new DiagnosisError("not-found", "queue id unknown (see the queue list section)");
      const body = await client.get(`${client.accountPath}/queues/${encodeURIComponent(id)}/metrics`);
      const r = body?.result ?? {};
      // Number(undefined) is NaN, but Number(null) is 0: a missing count must
      // not read as an empty queue.
      const backlog = r.backlog_count == null ? Number.NaN : Number(r.backlog_count);
      if (Number.isFinite(backlog)) facts[BACKLOG_FACT[name]] = backlog;
      const oldest = Number(r.oldest_message_timestamp_ms);
      return [
        `backlog_count=${r.backlog_count ?? "?"}, backlog_bytes=${r.backlog_bytes ?? "?"}, oldest_message=${Number.isFinite(oldest) && oldest > 0 ? new Date(oldest).toISOString() : "none"}`,
      ];
    });
  }

  for (const [label, name] of [["Summary", SUMMARY_QUEUE], ["Body", BODY_QUEUE]]) {
    await section(report, `${label} queue message operations (last ${hours}h)`, async () => {
      const id = queueId(name);
      if (!id) throw new DiagnosisError("not-found", "queue id unknown");
      const data = await client.graphql(QUEUE_OPERATIONS_QUERY, { accountTag, queueId: id, start, end });
      const rows = data.queueMessageOperationsAdaptiveGroups ?? [];
      // Known only when the query answered: a failed section leaves no count.
      const deadLettered = rows
        .filter((row) => row.dimensions?.outcome === "dlq")
        .reduce((sum, row) => sum + Number(row.count ?? 0), 0);
      (facts.deadLettered ??= []).push([name, deadLettered]);
      if (rows.length === 0) return ["no message operations recorded"];
      return rows.map((row) => {
        const d = row.dimensions ?? {};
        return `${d.actionType ?? "?"}${d.consumerType ? `/${d.consumerType}` : ""}${d.outcome ? ` outcome=${d.outcome}` : ""}: count=${row.count ?? 0}, avgRetry=${row.avg?.retryCount ?? "?"}, avgLagMs=${row.avg?.lagTime ?? "?"}`;
      });
    });
  }

  await section(report, `Summary queue backlog by hour (last ${hours}h)`, async () => {
    const id = queueId(SUMMARY_QUEUE);
    if (!id) throw new DiagnosisError("not-found", "queue id unknown");
    const data = await client.graphql(QUEUE_BACKLOG_QUERY, { accountTag, queueId: id, start, end });
    const rows = data.queueBacklogAdaptiveGroups ?? [];
    if (rows.length === 0) return ["no backlog samples"];
    return rows.map((row) => `${row.dimensions?.datetimeHour ?? "?"}: messages=${row.avg?.messages ?? "?"}`);
  });

  await section(report, `Summary queue consumer concurrency by hour (last ${hours}h)`, async () => {
    const id = queueId(SUMMARY_QUEUE);
    if (!id) throw new DiagnosisError("not-found", "queue id unknown");
    const data = await client.graphql(QUEUE_CONSUMER_QUERY, { accountTag, queueId: id, start, end });
    const rows = data.queueConsumerMetricsAdaptiveGroups ?? [];
    if (rows.length === 0) return ["no consumer activity recorded"];
    return rows.map((row) => `${row.dimensions?.datetimeHour ?? "?"}: concurrency=${row.avg?.concurrency ?? "?"}`);
  });

  await section(report, `SUMMARY_CACHE KV operations per day (${startDate}..${endDate})`, async () => {
    const data = await client.graphql(KV_OPERATIONS_QUERY, {
      accountTag,
      namespaceId: SUMMARY_KV_NAMESPACE,
      start: startDate,
      end: endDate,
    });
    const rows = data.kvOperationsAdaptiveGroups ?? [];
    if (rows.length === 0) return ["no KV operations recorded"];
    return sumBy(rows, (r) => `${r.dimensions?.date ?? "?"} ${r.dimensions?.actionType ?? "?"}`, (r) => r.sum?.requests)
      .map(([key, n]) => `${key}: ${n}`);
  });

  await section(report, `KV writes per day, whole account (free limit ${KV_FREE_DAILY_WRITE_LIMIT}/day)`, async () => {
    const data = await client.graphql(KV_ACCOUNT_WRITES_QUERY, { accountTag, start: startDate, end: endDate });
    const rows = (data.kvOperationsAdaptiveGroups ?? []).filter((r) => r.dimensions?.actionType === "write");
    facts.kvWritesByDay = sumBy(rows, (r) => r.dimensions?.date ?? "?", (r) => r.sum?.requests);
    const byNamespace = sumBy(rows, (r) => `${r.dimensions?.date ?? "?"} ns=${r.dimensions?.namespaceId ?? "?"}`, (r) => r.sum?.requests);
    if (facts.kvWritesByDay.length === 0) return ["no KV writes recorded"];
    return [
      ...facts.kvWritesByDay.map(([date, n]) => `${date}: writes=${n}`),
      ...byNamespace.map(([key, n]) => `  ${key}: ${n}`),
    ];
  });

  for (const scriptName of SCRIPTS) {
    await section(report, `Worker invocations: ${scriptName} (last ${hours}h)`, async () => {
      const data = await client.graphql(WORKER_INVOCATIONS_QUERY, { accountTag, scriptName, start, end });
      const rows = data.workersInvocationsAdaptive ?? [];
      const statuses = sumBy(rows, (r) => r.dimensions?.status ?? "?", (r) => r.sum?.requests);
      if (scriptName === "tech-dashboard-summarizer") facts.summarizerStatuses = statuses;
      if (rows.length === 0) return ["no invocations recorded"];
      const errors = rows.reduce((n, r) => n + Number(r.sum?.errors ?? 0), 0);
      return [
        `by status: ${statuses.map(([s, n]) => `${s}=${n}`).join(", ")}`,
        `errors=${errors}`,
      ];
    });
  }

  const timeframe = { from: nowMs - hours * 3_600_000, to: nowMs };

  // The body consumer's records (worker-body/src/usage-log.ts): bodies, article
  // chats and the editorial stage-2 calls. Its invocation statuses are not
  // read, so a window without records says that their number is unknown.
  facts.bodyUsage = null;
  await section(report, `Body generation usage (last ${hours}h)`, async () => {
    const { events, matched } = await readUsageEvents(client, timeframe, {
      kind: BODY_USAGE,
      script: BODY_SCRIPT,
      queryId: "techdb-body-usage",
    });
    facts.bodyUsage = aggregateUsage(events, matched, BODY_USAGE);
    const lines = formatUsage(facts.bodyUsage, undefined);
    const unreadable = events.find((event) => !readUsageRecord(event, BODY_USAGE));
    if (unreadable) lines.push(`first unreadable event: ${JSON.stringify(unreadable.source ?? unreadable)}`);
    return lines.map((line) => redact(line, client.secrets));
  });

  await section(report, `Summary generation usage (last ${hours}h)`, async () => {
    const { events, matched } = await readUsageEvents(client, timeframe);
    facts.summaryUsage = aggregateUsage(events, matched);
    const lines = formatUsage(facts.summaryUsage, facts.summarizerStatuses);
    const unreadable = events.find((event) => !readUsageRecord(event));
    if (unreadable) lines.push(`first unreadable event: ${JSON.stringify(unreadable.source ?? unreadable)}`);
    return lines.map((line) => redact(line, client.secrets));
  });

  await section(report, `Summarizer log events (last ${hours}h, newest ${MAX_EVENTS})`, async () => {
    const { events } = await queryEvents(client, timeframe, {
      queryId: "techdb-summary-diagnosis",
      limit: LOG_EVENTS_READ,
    });
    if (events.length === 0) return ["no log events returned"];
    const others = events.filter((e) => !isUsageEvent(e));
    const lines = others
      .sort((a, b) => Number(b?.timestamp ?? 0) - Number(a?.timestamp ?? 0))
      .slice(0, MAX_EVENTS)
      .map((e) => {
        const at = e?.timestamp ? new Date(Number(e.timestamp)).toISOString() : "?";
        const level = e?.$metadata?.level ?? e?.level ?? "?";
        const message = e?.$metadata?.message ?? e?.message ?? e?.$metadata?.error ?? JSON.stringify(e?.source ?? "").slice(0, MAX_TEXT);
        return `${at} [${level}] ${redact(message, client.secrets)}`;
      });
    const dropped = events.length - others.length;
    if (dropped > 0) lines.push(`(${dropped} of the ${events.length} events read are usage records, see the section above)`);
    return lines;
  });

  return { report, verdicts: buildVerdicts(facts), window: { start, end } };
}

export function formatReport({ report, verdicts, window }) {
  const out = [];
  out.push("## Cloudflare summary pipeline diagnosis");
  out.push("");
  out.push(`Window: ${window.start} .. ${window.end} (read-only)`);
  out.push("");
  out.push("### Verdicts");
  for (const v of verdicts) out.push(`- ${v}`);
  for (const s of report) {
    out.push("");
    out.push(`### ${s.ok ? "OK" : "FAILED"}: ${s.title}`);
    out.push("```");
    for (const line of s.lines) out.push(line);
    out.push("```");
  }
  return `${out.join("\n")}\n`;
}

async function main() {
  const { hours } = parseArgs(process.argv.slice(2));
  const client = createClient({
    token: process.env.CLOUDFLARE_API_TOKEN,
    accountId: process.env.CLOUDFLARE_ACCOUNT_ID,
  });
  const result = await diagnose({ client, hours });
  const text = formatReport(result);
  process.stdout.write(text);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, text);
  if (result.report.every((s) => !s.ok)) {
    console.error("::error::every diagnosis section failed; check the token permissions shown above");
    process.exitCode = 1;
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main().catch((err) => {
    const category = err instanceof DiagnosisError ? err.category : "unexpected";
    console.error(`::error::diagnosis failed (${category}): ${redact(err instanceof Error ? err.message : err, [process.env.CLOUDFLARE_API_TOKEN, process.env.CLOUDFLARE_ACCOUNT_ID])}`);
    process.exitCode = 1;
  });
}
