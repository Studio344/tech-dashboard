// Token usage and outcome of summary generation, read back from the
// summarizer's own log records: `worker-summarizer` logs one
// `summary-usage.v1` object per Queue delivery, listing every model call with
// its result and the tokens the API reported.
//
// Pure functions without imports: the Diagnose Cloudflare workflow runs plain
// node without `npm ci`. Tokens only, no cost estimate: a price table in the
// repository would go stale without anyone noticing.

export const SUMMARY_USAGE_EVENT = "summary-usage.v1";
export const BODY_USAGE_EVENT = "body-usage.v1";
/**
 * The two record kinds. The body consumer logs the same call shape
 * (worker-body/src/usage-log.ts), so one report reads both; `stored` names
 * what a stored call bought.
 */
export const SUMMARY_USAGE = {
  event: SUMMARY_USAGE_EVENT,
  label: "Summary generation",
  worker: "summarizer",
  stored: "summary",
  outcomes: ["stored", "rejected", "deferred", "paused", "retry"],
};
export const BODY_USAGE = {
  event: BODY_USAGE_EVENT,
  label: "Body generation",
  worker: "body worker",
  stored: "body",
  outcomes: ["stored", "rejected", "deferred", "retry"],
};
const RESULTS = ["stored", "unwritten", "rejected", "failed"];
const TOKEN_FIELDS = ["inputTokens", "outputTokens", "cacheReadTokens", "cacheWriteTokens"];
const TOP_ENTRIES = 10;

/** Whether a telemetry event is a usage record, readable or not. */
export function isUsageEvent(event) {
  const text = JSON.stringify(event ?? null);
  return text.includes(SUMMARY_USAGE_EVENT) || text.includes(BODY_USAGE_EVENT);
}

function parseJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    // Not JSON or cut off: the caller tries the next place.
    return null;
  }
}

function isCount(value) {
  return Number.isInteger(value) && value >= 0;
}

function isUsage(usage) {
  if (usage == null) return true;
  return (
    (usage.thinkingTokens == null || isCount(usage.thinkingTokens)) &&
    Array.isArray(usage.models) &&
    usage.models.every((m) => typeof m?.model === "string" && TOKEN_FIELDS.every((field) => isCount(m[field])))
  );
}

function isCall(call) {
  return RESULTS.includes(call?.result) && Array.isArray(call.reasons) && isUsage(call.usage);
}

function isUsageRecord(value, kind) {
  return (
    value?.event === kind.event &&
    typeof value.url === "string" &&
    Number.isInteger(value.delivery) &&
    kind.outcomes.includes(value.outcome) &&
    Array.isArray(value.calls) &&
    value.calls.every(isCall)
  );
}

/**
 * The usage record inside a telemetry event, or null when there is none or it
 * breaks the contract. The API reference does not say where a logged object
 * ends up, so every place that can hold it is tried, as an object and as a
 * JSON string.
 */
export function readUsageRecord(event, kind = SUMMARY_USAGE) {
  for (const value of [event?.source, event?.source?.message, event?.$metadata?.message]) {
    const record = typeof value === "string" ? parseJson(value) : value;
    if (isUsageRecord(record, kind)) return record;
  }
  return null;
}

const isStored = (call) => call.result === "stored";
const isNotStored = (call) => !isStored(call);
/** No usage came back, and it was not an HTTP error, which is not billed. */
const isUnknownUsage = (call) => !call.usage && !call.reasons.some((reason) => reason.startsWith("http-"));

function groupBy(items, keyOf) {
  const groups = new Map();
  for (const item of items) {
    const key = keyOf(item);
    const group = groups.get(key);
    if (group) group.push(item);
    else groups.set(key, [item]);
  }
  return [...groups];
}

/** One row per model that ran: a call answered by a fallback model has several. */
function modelRows(calls) {
  return calls.flatMap((call) => call.usage?.models ?? []);
}

function sumTokens(rows) {
  const sum = Object.fromEntries(
    TOKEN_FIELDS.map((field) => [field, rows.reduce((n, row) => n + row[field], 0)]),
  );
  return { ...sum, total: TOKEN_FIELDS.reduce((n, field) => n + sum[field], 0) };
}

function totalTokens(calls) {
  return sumTokens(modelRows(calls)).total;
}

function countReasons(calls) {
  return groupBy(calls.flatMap((call) => call.reasons), (reason) => reason)
    .map(([reason, found]) => [reason, found.length])
    .sort(([a, m], [b, n]) => n - m || a.localeCompare(b));
}

/** UTC time cut to `length` characters: 10 for the day, 16 for the minute. */
function utc(ms, length) {
  return Number.isFinite(ms) ? new Date(ms).toISOString().slice(0, length) : "unknown time";
}

function entryUsage(url, deliveries) {
  const calls = deliveries.flatMap((d) => d.calls).filter(isNotStored);
  return {
    url,
    tokens: totalTokens(calls),
    calls: calls.length,
    deliveries: deliveries.length,
    // Queue redeliveries count up from 1, so every 1 is a new enqueue.
    enqueues: deliveries.filter((d) => d.delivery === 1).length,
    last: deliveries.at(-1).outcome,
  };
}

/**
 * Totals over the usage records in `events`. `matched` is how many events the
 * API says match the query; it exceeds `events.length` when the read stopped
 * early.
 */
export function aggregateUsage(events, matched = events.length, kind = SUMMARY_USAGE) {
  const deliveries = events
    .map((event) => ({ ...readUsageRecord(event, kind), at: Number(event?.timestamp) }))
    .filter((delivery) => delivery.calls)
    .sort((a, b) => a.at - b.at);
  const calls = deliveries.flatMap((d) => d.calls);
  const notStored = calls.filter(isNotStored);
  const unknownUsage = calls.filter(isUnknownUsage);
  const thinking = calls.filter((call) => call.usage?.thinkingTokens != null);

  const storedUrls = new Set();
  const storedAgain = [];
  for (const { url, outcome, calls: own } of deliveries) {
    if (storedUrls.has(url)) storedAgain.push(...own.filter(isStored));
    // Also without a stored call: the summary was in KV already.
    if (outcome === "stored") storedUrls.add(url);
  }

  const byUrl = groupBy(deliveries, (d) => d.url);
  // Body records only: tokens by the kind of call, and what became of
  // editorial stage 2. The summary aggregate keeps exactly its own fields.
  const bodyOnly = kind === SUMMARY_USAGE ? {} : {
    kind,
    callKinds: groupBy(calls.filter((call) => typeof call.kind === "string"), (call) => call.kind)
      .map(([callKind, own]) => ({ callKind, calls: own.length, ...sumTokens(modelRows(own)) }))
      .sort((a, b) => b.total - a.total || a.callKind.localeCompare(b.callKind)),
    stage2: groupBy(
      deliveries.filter((d) => typeof d.stage2?.status === "string" && d.stage2.status !== "skipped"),
      (d) => (d.stage2.reason ? `${d.stage2.status} (${d.stage2.reason})` : d.stage2.status),
    )
      .map(([status, own]) => [status, own.length])
      .sort(([a, m], [b, n]) => n - m || a.localeCompare(b)),
  };
  return {
    ...bodyOnly,
    matched,
    unreadable: events.length - deliveries.length,
    records: deliveries.length,
    from: deliveries[0]?.at,
    to: deliveries.at(-1)?.at,
    entries: byUrl.length,
    storedEntries: storedUrls.size,
    outcomes: kind.outcomes.map((outcome) => [outcome, deliveries.filter((d) => d.outcome === outcome).length]),
    calls: calls.length,
    results: RESULTS.map((result) => [result, calls.filter((call) => call.result === result).length]),
    tokens: sumTokens(modelRows(calls)),
    thinking: { tokens: thinking.reduce((n, call) => n + call.usage.thinkingTokens, 0), calls: thinking.length },
    notStored: { calls: notStored.length, tokens: totalTokens(notStored) },
    storedAgain: { calls: storedAgain.length, tokens: totalTokens(storedAgain) },
    unknownUsage: { calls: unknownUsage.length, reasons: countReasons(unknownUsage) },
    models: groupBy(modelRows(calls), (row) => row.model)
      .map(([model, rows]) => ({ model, runs: rows.length, ...sumTokens(rows) }))
      .sort((a, b) => b.total - a.total),
    days: groupBy(deliveries, (d) => utc(d.at, 10)).map(([day, own]) => {
      const dayCalls = own.flatMap((d) => d.calls);
      return {
        day,
        calls: dayCalls.length,
        tokens: totalTokens(dayCalls),
        notStored: totalTokens(dayCalls.filter(isNotStored)),
      };
    }),
    reasons: countReasons(notStored),
    topEntries: byUrl
      .map(([url, own]) => entryUsage(url, own))
      .filter((entry) => entry.calls > 0)
      .sort((a, b) => b.tokens - a.tokens || b.calls - a.calls)
      .slice(0, TOP_ENTRIES),
  };
}

function percent(part, whole) {
  return whole > 0 ? `${((part / whole) * 100).toFixed(1)}%` : "n/a";
}

function pairs(counts) {
  return counts.map(([key, n]) => `${key}=${n}`);
}

function tokenText(t) {
  return `total=${t.total}, input=${t.inputTokens}, output=${t.outputTokens}, cache_read=${t.cacheReadTokens}, cache_write=${t.cacheWriteTokens}`;
}

/** A titled list of indented lines, or nothing when the list is empty. */
function block(title, lines) {
  return lines.length > 0 ? [title, ...lines.map((line) => `  ${line}`)] : [];
}

function noRecordText(statuses, kind) {
  const none = "no usage record in the window";
  if (!statuses) return `${none}; the number of ${kind.worker} invocations is unknown.`;
  const invocations = statuses.reduce((sum, [, n]) => sum + n, 0);
  if (invocations === 0) return `${none}; the ${kind.worker} was not invoked.`;
  return `${none} although the ${kind.worker} was invoked ${invocations} time(s). Those were health checks only, the usage record is not deployed yet, or Workers Logs did not keep it. If the log events section counts usage records, the filter of this query is wrong.`;
}

/** Every known reason why the totals can be too low, or why there are none. */
function usageGaps({ matched, records, unreadable, unknownUsage, kind = SUMMARY_USAGE }, statuses) {
  const read = records + unreadable;
  const gaps = [];
  if (read < matched) {
    gaps.push(`INCOMPLETE: read ${read} of ${matched} usage event(s), so the totals are too low.`);
  }
  if (unreadable > 0) {
    gaps.push(`UNREADABLE: ${unreadable} event(s) could not be read as ${kind.event}, so their tokens are missing.`);
  }
  if (records === 0 && gaps.length === 0) gaps.push(noRecordText(statuses, kind));
  if (unknownUsage.calls > 0) {
    const why = unknownUsage.reasons.length > 0 ? ` (${pairs(unknownUsage.reasons).join(", ")})` : "";
    gaps.push(`UNKNOWN: ${unknownUsage.calls} call(s) reported no usage${why} but may have been billed, so the real total can be higher.`);
  }
  const cutOff = statuses?.filter(([status]) => status !== "success") ?? [];
  if (cutOff.length > 0) {
    gaps.push(`UNLOGGED: ${kind.worker} invocations ended as ${pairs(cutOff).join(", ")}. A Queue delivery among them may have no record, and its tokens are then missing.`);
  }
  return gaps;
}

/**
 * The aggregate as report lines. `statuses` lists the summarizer's invocations
 * as [status, count]; undefined when they are unknown.
 */
export function formatUsage(usage, statuses) {
  const gaps = usageGaps(usage, statuses);
  if (usage.records === 0) return gaps;
  const { tokens, thinking, notStored, storedAgain } = usage;
  return [
    ...gaps,
    `records=${usage.records} (one per Queue delivery) from ${utc(usage.from, 16)} to ${utc(usage.to, 16)} UTC, calls=${usage.calls}`,
    `entries=${usage.entries} (stored=${usage.storedEntries}, not stored=${usage.entries - usage.storedEntries})`,
    `deliveries by outcome: ${pairs(usage.outcomes).join(", ")}`,
    `calls by result: ${pairs(usage.results).join(", ")}`,
    `tokens: ${tokenText(tokens)}`,
    ...(thinking.calls > 0
      ? [`thinking: ${thinking.tokens} of the output tokens, reported for the answering run of ${thinking.calls} call(s)`]
      : []),
    `tokens of calls not stored: ${notStored.tokens} of ${tokens.total} (${percent(notStored.tokens, tokens.total)}) in ${notStored.calls} call(s)`,
    `stored again for an entry already stored in the window: ${storedAgain.calls} call(s), ${storedAgain.tokens} tokens`,
    ...block("by model:", usage.models.map((m) => `${m.model}: runs=${m.runs}, ${tokenText(m)}`)),
    ...block(
      "by kind of call:",
      (usage.callKinds ?? []).map((k) => `${k.callKind}: calls=${k.calls}, ${tokenText(k)}`),
    ),
    ...block("editorial stage 2, deliveries by result:", pairs(usage.stage2 ?? [])),
    ...block(
      "by day (UTC, the first and the last day can be partial):",
      usage.days.map((d) => `${d.day}: calls=${d.calls}, tokens=${d.tokens}, not stored=${d.notStored} (${percent(d.notStored, d.tokens)})`),
    ),
    ...block("reasons of calls not stored:", pairs(usage.reasons)),
    // The url comes last: `redact` cuts long lines, and the numbers must survive.
    ...block(
      `entries by tokens of calls not stored (top ${TOP_ENTRIES}):`,
      usage.topEntries.map((e) => `tokens=${e.tokens}, calls=${e.calls}, deliveries=${e.deliveries}, enqueues=${e.enqueues}, last=${e.last}, ${e.url}`),
    ),
  ];
}

/** One sentence for the verdict list, followed by the gaps in the numbers. */
export function usageVerdict(usage, statuses) {
  const gaps = usageGaps(usage, statuses);
  const kind = usage.kind ?? SUMMARY_USAGE;
  if (usage.records === 0) return `${kind.label} usage: ${gaps.join(" ")}`;
  const { tokens, notStored, calls, entries, storedEntries } = usage;
  return [
    `${kind.label} used ${tokens.total} tokens in ${calls} call(s): ${notStored.tokens} (${percent(notStored.tokens, tokens.total)}) bought no stored ${kind.stored}, and ${entries - storedEntries} of ${entries} entries got none.`,
    ...gaps,
  ].join(" ");
}
