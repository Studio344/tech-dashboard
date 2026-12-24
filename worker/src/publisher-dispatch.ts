/**
 * publisher-dispatch.ts — start the GitHub Actions Publisher from a Cloudflare
 * Cron Trigger instead of relying on GitHub's own `schedule` event.
 *
 * Why: GitHub's scheduler delays and drops runs for this repository. Between
 * 2026-08-30 and 09-13 the hourly `0 * * * *` schedule launched only 5-9 of its
 * 24 daily runs, their start minutes spread evenly over 0-59 (delays, not a
 * congested slot), and moving the schedule to :13/:43 produced a single run in
 * the following nine hours. The site refreshed every ~3 hours and Worker
 * Health failed on "publisher run is stale". Cloudflare Cron Triggers fire on
 * time, so the bridge Worker now asks GitHub to run the workflow.
 *
 * Contract:
 * - Every cron tick reads the newest Publisher run (any event) and dispatches
 *   only when none is queued or running and the newest one was created at
 *   least `DISPATCH_MIN_GAP_MS` ago. GitHub's own (late) schedule runs
 *   therefore reset the timer instead of stacking extra runs on top, which
 *   keeps the enrichment enqueue volume, and with it the daily KV write
 *   budget, close to one run per hour.
 * - Every dispatch states its mode explicitly. An hourly dispatch sends
 *   `full_reconcile=false` (data, schema and impact gates only, about a
 *   minute). A dispatch that carried no inputs used to inherit the workflow
 *   default `full_reconcile=true`, so every hourly run paid for the full
 *   typecheck, unit, Astro + Pagefind build and E2E reconciliation (about
 *   seven minutes) that R-026 reserves for once a day.
 * - The daily full reconciliation is owed from 02:17 UTC. The first dispatch
 *   at or after that time sends `full_reconcile=true` unless a reconcile run
 *   (GitHub's own `17 2 * * *` schedule or a manual one) already exists since
 *   then. It replaces that hour's incremental run rather than adding one, and
 *   it stays owed for `RECONCILE_WINDOW_MS`, so a failed lookup, a rejected
 *   dispatch or a busy runner only delays it to a later tick.
 * - The token is optional. Without `GITHUB_DISPATCH_TOKEN` the tick is a
 *   logged no-op, so the code can ship before the secret exists.
 * - Nothing here throws into the Worker runtime: every failure is reported as
 *   a decision with a reason and logged.
 */

/** Two ticks per hour; the gap below turns them into roughly hourly runs. */
export const DISPATCH_CRON = "*/30 * * * *";
/** Minimum age of the newest run before another one is requested. */
export const DISPATCH_MIN_GAP_MS = 50 * 60_000;
export const DISPATCH_WORKFLOW_FILE = "publisher.yml";
/**
 * Runs read per tick. Enough to reach back over the whole reconcile window at
 * about one run an hour, small enough to stay one cheap JSON response.
 */
export const DISPATCH_LOOKUP_RUNS = 12;
/** `run-name` publisher.yml gives a full reconciliation run. */
export const RECONCILE_RUN_TITLE = "Publisher / reconcile";
/** 02:17 UTC, the same minute as the workflow's own `17 2 * * *` schedule. */
export const RECONCILE_UTC_MINUTE_OF_DAY = 2 * 60 + 17;
/** How long after 02:17 UTC a missing daily reconciliation is still requested. */
export const RECONCILE_WINDOW_MS = 6 * 60 * 60_000;

const GITHUB_API = "https://api.github.com";
/** Run states that mean a Publisher run is already on its way. */
const ACTIVE_RUN_STATUSES = new Set(["queued", "in_progress", "requested", "waiting", "pending"]);

export interface PublisherRunSnapshot {
  createdAt: string;
  status: string;
  /** GitHub `display_title`, i.e. the workflow's `run-name`. */
  title?: string;
}

export type DispatchSkipReason =
  | "no-token"
  | "active-run"
  | "recent-run"
  | "lookup-failed"
  | "dispatch-failed";

export type DispatchDecision =
  | { action: "dispatch"; detail: string; fullReconcile: boolean }
  | { action: "skip"; reason: DispatchSkipReason; detail: string };

export interface PublisherDispatchEnv {
  PUBLISHER_REPOSITORY: string;
  PUBLISHER_WORKFLOW_REF: string;
  /** Fine-grained PAT: this repository only, Actions read and write. */
  GITHUB_DISPATCH_TOKEN?: string;
}

/** The most recent 02:17 UTC at or before `nowMs`. */
export function reconcileBoundaryMs(nowMs: number): number {
  const dayMs = 24 * 60 * 60_000;
  const offsetMs = RECONCILE_UTC_MINUTE_OF_DAY * 60_000;
  return Math.floor((nowMs - offsetMs) / dayMs) * dayMs + offsetMs;
}

/**
 * True while today's full reconciliation is still owed: the 02:17 UTC boundary
 * passed less than `RECONCILE_WINDOW_MS` ago and none of the recent runs is a
 * reconcile run created since. Any reconcile run counts, whatever its outcome,
 * so a failing reconciliation is attempted once a day and cannot hold back the
 * following hourly data runs.
 */
export function isDailyReconcileDue(
  recentRuns: readonly PublisherRunSnapshot[],
  nowMs: number,
): boolean {
  const boundaryMs = reconcileBoundaryMs(nowMs);
  if (nowMs - boundaryMs >= RECONCILE_WINDOW_MS) return false;
  return !recentRuns.some(
    (run) => run.title === RECONCILE_RUN_TITLE && Date.parse(run.createdAt) >= boundaryMs,
  );
}

/**
 * Pure decision for one tick. `recentRuns` are the newest Publisher runs of
 * any event, newest first; empty when the workflow has never run. Whether to
 * run is decided from the newest run alone, the mode from the reconcile rule.
 */
export function decidePublisherDispatch(
  recentRuns: readonly PublisherRunSnapshot[],
  nowMs: number,
  minGapMs: number = DISPATCH_MIN_GAP_MS,
): DispatchDecision {
  const latest = recentRuns[0] ?? null;
  const dispatch = (detail: string): DispatchDecision => {
    const fullReconcile = isDailyReconcileDue(recentRuns, nowMs);
    return {
      action: "dispatch",
      fullReconcile,
      detail: fullReconcile ? `${detail}; daily full reconcile is due` : detail,
    };
  };
  if (!latest) return dispatch("no previous Publisher run");
  if (ACTIVE_RUN_STATUSES.has(latest.status)) {
    return { action: "skip", reason: "active-run", detail: `newest run is ${latest.status}` };
  }
  const createdMs = Date.parse(latest.createdAt);
  if (!Number.isFinite(createdMs)) {
    // An unreadable timestamp must not stall publishing forever.
    return dispatch(`newest run has an unreadable created_at (${latest.createdAt})`);
  }
  const ageMinutes = Math.floor((nowMs - createdMs) / 60_000);
  if (nowMs - createdMs < minGapMs) {
    return { action: "skip", reason: "recent-run", detail: `newest run started ${ageMinutes} min ago` };
  }
  return dispatch(`newest run started ${ageMinutes} min ago`);
}

/** Branch the workflow is dispatched on, taken from the OIDC workflow ref. */
export function dispatchRefFromWorkflowRef(workflowRef: string): string {
  const match = workflowRef.match(/@refs\/heads\/(.+)$/);
  return match?.[1] ?? "main";
}

function githubHeaders(token: string): Record<string, string> {
  return {
    authorization: `Bearer ${token}`,
    accept: "application/vnd.github+json",
    "x-github-api-version": "2022-11-28",
    "user-agent": "tech-dashboard-harness-dispatch",
  };
}

export interface ScheduledDispatchOptions {
  fetchImpl?: typeof fetch;
  nowMs?: number;
  log?: (line: string) => void;
}

/**
 * `workflow_dispatch` inputs for one run. Always explicit, so the mode never
 * depends on the workflow's input defaults.
 */
export function dispatchInputs(fullReconcile: boolean): { dry_run: string; full_reconcile: string } {
  return { dry_run: "false", full_reconcile: fullReconcile ? "true" : "false" };
}

/** One cron tick: look up the newest runs, decide, and dispatch when due. */
export async function runScheduledPublisherDispatch(
  env: PublisherDispatchEnv,
  options: ScheduledDispatchOptions = {},
): Promise<DispatchDecision> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const log = options.log ?? ((line: string) => console.log(line));
  const nowMs = options.nowMs ?? Date.now();
  const report = (decision: DispatchDecision): DispatchDecision => {
    log(
      decision.action === "dispatch"
        ? `[dispatch] requested Publisher ${decision.fullReconcile ? "reconcile" : "publish"} run: ${decision.detail}`
        : `[dispatch] skipped (${decision.reason}): ${decision.detail}`,
    );
    return decision;
  };

  const token = env.GITHUB_DISPATCH_TOKEN?.trim();
  if (!token) {
    return report({ action: "skip", reason: "no-token", detail: "GITHUB_DISPATCH_TOKEN is not set" });
  }

  const workflowUrl =
    `${GITHUB_API}/repos/${env.PUBLISHER_REPOSITORY}/actions/workflows/${DISPATCH_WORKFLOW_FILE}`;

  let recentRuns: PublisherRunSnapshot[];
  try {
    const response = await fetchImpl(`${workflowUrl}/runs?per_page=${DISPATCH_LOOKUP_RUNS}`, {
      headers: githubHeaders(token),
    });
    if (!response.ok) {
      return report({ action: "skip", reason: "lookup-failed", detail: `runs lookup returned HTTP ${response.status}` });
    }
    const body = await response.json() as {
      workflow_runs?: Array<{ created_at?: unknown; status?: unknown; display_title?: unknown }>;
    };
    recentRuns = (body.workflow_runs ?? []).map((run) => ({
      createdAt: String(run.created_at ?? ""),
      status: String(run.status ?? ""),
      title: String(run.display_title ?? ""),
    }));
  } catch (error) {
    return report({
      action: "skip",
      reason: "lookup-failed",
      detail: error instanceof Error ? error.message : String(error),
    });
  }

  const decision = decidePublisherDispatch(recentRuns, nowMs);
  if (decision.action === "skip") return report(decision);

  try {
    const response = await fetchImpl(`${workflowUrl}/dispatches`, {
      method: "POST",
      headers: { ...githubHeaders(token), "content-type": "application/json" },
      body: JSON.stringify({
        ref: dispatchRefFromWorkflowRef(env.PUBLISHER_WORKFLOW_REF),
        inputs: dispatchInputs(decision.fullReconcile),
      }),
    });
    if (response.status !== 204) {
      return report({
        action: "skip",
        reason: "dispatch-failed",
        detail: `dispatch returned HTTP ${response.status} (${decision.detail})`,
      });
    }
  } catch (error) {
    return report({
      action: "skip",
      reason: "dispatch-failed",
      detail: error instanceof Error ? error.message : String(error),
    });
  }
  return report(decision);
}
