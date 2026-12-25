/**
 * Token usage record of one summary Queue delivery.
 *
 * The consumer logs it as one object to Workers Logs, and
 * scripts/summary-usage.mjs adds the records up in the Diagnose Cloudflare
 * workflow. It is a log and not a KV entry because the free plan allows 1,000
 * KV writes a day, and a summary that cannot be written is generated again.
 */
import type { AnthropicUsage } from "../../worker/src/anthropic-client.ts";
import type { SummaryJob } from "../../worker/src/summary-queue.ts";

/** Also in scripts/summary-usage.mjs. Raise the version when a field changes. */
export const SUMMARY_USAGE_EVENT = "summary-usage.v1";

/**
 * What the consumer did with the delivery. Only "stored" means that KV holds a
 * summary: a new one, or without a Claude call one that was there already.
 * "paused" is an ack without a call, because the daily KV write cap was known
 * to be reached.
 */
export type SummaryOutcome = "stored" | "rejected" | "deferred" | "paused" | "retry";

/** One Claude call of a delivery. */
export interface SummaryCall {
  /** The requested model; `usage.models` names the ones that ran. */
  model: string;
  result: "accepted" | "rejected" | "failed";
  /** Validator codes of a rejected answer, or the code of a failed call. */
  reasons: string[];
  /** null when the API reported none, as after a timeout or an HTTP error. */
  usage: AnthropicUsage | null;
}

function sumTokens(calls: readonly { usage: AnthropicUsage | null }[]): number {
  return calls
    .flatMap((call) => call.usage?.models ?? [])
    .reduce(
      (sum, run) =>
        sum + run.inputTokens + run.outputTokens + run.cacheReadTokens + run.cacheWriteTokens,
      0,
    );
}

export function buildSummaryUsageRecord(
  job: SummaryJob,
  delivery: number,
  outcome: SummaryOutcome,
  calls: readonly SummaryCall[],
) {
  // An accepted answer is worth its tokens only once it is in KV.
  const accepted = outcome === "stored" ? "stored" : "unwritten";
  const logged = calls.map((call) => ({
    ...call,
    result: call.result === "accepted" ? accepted : call.result,
  }));
  return {
    event: SUMMARY_USAGE_EVENT,
    url: job.url,
    entryId: job.entry.id,
    source: job.entry.source,
    delivery,
    outcome,
    // Sums for the Query Builder of the Cloudflare dashboard, which cannot add
    // up the nested calls.
    callCount: logged.length,
    totalTokens: sumTokens(logged),
    unstoredTokens: sumTokens(logged.filter((call) => call.result !== "stored")),
    calls: logged,
  };
}
