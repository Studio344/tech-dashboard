/**
 * Token usage record of one body Queue delivery.
 *
 * Same mechanism as the summary record (worker-summarizer/src/usage-log.ts):
 * the consumer logs one object per delivery to Workers Logs, and
 * scripts/summary-usage.mjs adds the records up in the Diagnose Cloudflare
 * workflow. A log and not a KV entry, for the reason given there. The call
 * shape is the same too, so one report reads both; a body call also says which
 * of the delivery's calls it was (`kind`), because a body job makes several
 * different ones.
 */
import type { AnthropicUsage } from "../../worker/src/anthropic-client.ts";
import type { BodyJob } from "../../worker/src/body-generate.ts";
import type { FeatureOutcomeDetail } from "../../worker/src/feature-outcomes.ts";

/** Also in scripts/summary-usage.mjs. Raise the version when a field changes. */
export const BODY_USAGE_EVENT = "body-usage.v1";

/**
 * Only "stored" means that KV holds the body this delivery generated.
 * "rejected": acked without a body, because the source was too thin or a
 * validator refused every answer (BodyRejectedError in index.ts).
 */
export type BodyOutcome = "stored" | "rejected" | "deferred" | "retry";

export type BodyCallKind =
  | "body-ja"
  | "body-en"
  | "chat"
  /** The signed Japanese feature article of stage 2 (feature-article.ts). */
  | "feature-ja"
  | "stage2-body-en"
  | "stage2-verify"
  /** Not made since editorial-stage2.v2; logs of older deliveries carry them. */
  | "stage2-body-ja"
  | "stage2-analysis";

/** One Claude call of a delivery. */
export interface BodyCall {
  kind: BodyCallKind;
  /** The requested model; `usage.models` names the ones that ran. */
  model: string;
  /**
   * "accepted": the answer is part of what the delivery wrote, or tried to
   * write. "rejected": an answer came back and was not used. "failed": the
   * call ended in an error.
   */
  result: "accepted" | "rejected" | "failed";
  /** Why an answer was not used, or the code of a failed call. */
  reasons: string[];
  /** null when the API reported none, as after a timeout or an HTTP error. */
  usage: AnthropicUsage | null;
}

/**
 * What became of editorial stage 2 in this delivery. "skipped": the job did
 * not ask for it or it was switched off, and no stage-2 call was made.
 * "fallback": it was started and the article got the standard format.
 * "no-analysis" is not reported since editorial-stage2.v2 (the commentary is
 * part of the article now); logs of older deliveries carry it.
 */
export interface Stage2Report {
  status: "skipped" | "applied" | "no-analysis" | "fallback";
  /** Why it was skipped or fell back. */
  reason?: string;
  /** What was wrong with a rejected article (worker/src/feature-outcomes.ts). */
  details?: FeatureOutcomeDetail[];
  /** The AI writer the article was assigned to (worker/src/writers.ts). */
  writer?: string;
  fullTextChars?: number;
  sentences?: number;
  flagged?: number;
  /** Facts of a published article whose missing source number was added. */
  sourceNumbersAdded?: number;
  /** Where the token check and the verifier disagreed (editorial-stage2.ts). */
  divergence?: { tokenOnly: number; verifierOnly: number };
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

export function buildBodyUsageRecord(
  job: BodyJob,
  delivery: number,
  outcome: BodyOutcome,
  calls: readonly BodyCall[],
  stage2: Stage2Report,
) {
  // An accepted answer is worth its tokens only once it is in KV.
  const accepted = outcome === "stored" ? "stored" : "unwritten";
  const logged = calls.map((call) => ({
    ...call,
    result: call.result === "accepted" ? accepted : call.result,
  }));
  return {
    event: BODY_USAGE_EVENT,
    url: job.url,
    entryId: job.entry.id,
    source: job.entry.source,
    delivery,
    outcome,
    stage2,
    // Sums for the Query Builder of the Cloudflare dashboard, which cannot add
    // up the nested calls.
    callCount: logged.length,
    totalTokens: sumTokens(logged),
    unstoredTokens: sumTokens(logged.filter((call) => call.result !== "stored")),
    calls: logged,
  };
}
