#!/usr/bin/env node

// Recurring, immediate, fail-closed production health check (R-027). This
// script intentionally does NOT wait out Cloudflare's edge propagation
// delay: `validateBridge()` below must report a mismatch as soon as it sees
// one, because it runs on a schedule long after any deploy has had time to
// settle (worker-health.yml). For the short window right after an explicit
// `wrangler deploy`, where the propagation delay is expected and should not
// be mistaken for a bad bundle, use the separate bounded-polling tool
// instead: `scripts/verify-worker-deploy.mjs` (LL-407).
//
// The one bounded exception is transport-level transience: an HTTP
// 502/503/504 (e.g. raw.githubusercontent.com answering a non-JSON
// `503 Backend.max_conn`, observed 2026-12-26 in runs 51850910399,
// 51923560947 and 51958087962 while every other check returned 200) is
// retried a few times over well under a minute. Only the final response is
// judged, by exactly the same validation as before, so a persistent 503
// still fails and a 200 with a wrong body (fingerprint mismatch, stale
// data, ...) is never retried or softened.

import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const DEFAULT_TIMEOUT_MS = 10_000;
const DEFAULT_PUBLISHER_MAX_AGE_MINUTES = 180;
const DEFAULT_DATA_WARN_AGE_MINUTES = 360;
const DEFAULT_DATA_MAX_AGE_MINUTES = 24 * 60;
const DEFAULT_PUBLIC_DEPLOY_WAIT_MS = 0;
const DEFAULT_PUBLIC_DEPLOY_POLL_MS = 15_000;
// Bounded retry for transient gateway statuses only (see header). Delays
// between attempts; with the per-attempt timeout the worst case stays
// under a minute per endpoint, and the final response is judged as-is.
export const TRANSIENT_RETRY_DELAYS_MS = [2_000, 5_000, 10_000];
const TRANSIENT_HTTP_STATUSES = new Set([502, 503, 504]);
// GitHub's branch=main runs query has returned stale results. Fetch a bounded
// unfiltered page; isPublishingRun() checks head_branch locally.
export const DEFAULT_PUBLISHER_RUNS_URL =
  "https://api.github.com/repos/Studio344/tech-dashboard/actions/workflows/publisher.yml/runs?per_page=40";
const PUBLISHER_APPLY_RUN_TITLES = new Set([
  "Publisher / publish",
  "Publisher / reconcile",
]);
const JSON_FEED_MEDIA_TYPE = "application/feed+json";
const JSON_FEED_VERSION = "https://jsonfeed.org/version/1.1";
const JSON_FEED_URL = "https://techdb.studio344.net/feed.json";
const EXPECTED_PUBLISHER_FINGERPRINT = JSON.parse(
  readFileSync(
    new URL("../worker/publisher-contract.json", import.meta.url),
    "utf8",
  ),
).fingerprint;
const EXPECTED_INDEX_SNAPSHOT = JSON.parse(
  readFileSync(new URL("../data/index.json", import.meta.url), "utf8"),
);

const endpoints = {
  bridge:
    process.env.HARNESS_HEALTH_URL ??
    "https://tech-dashboard-harness.himiyosh.workers.dev/health",
  summarizer:
    process.env.SUMMARIZER_HEALTH_URL ??
    "https://tech-dashboard-summarizer.himiyosh.workers.dev/health",
  publisherRuns:
    process.env.PUBLISHER_RUNS_URL ??
    DEFAULT_PUBLISHER_RUNS_URL,
  index:
    process.env.PUBLISHER_INDEX_URL ??
    "https://raw.githubusercontent.com/Studio344/tech-dashboard/main/data/index.json",
  jsonFeed: process.env.PUBLIC_JSON_FEED_URL ?? JSON_FEED_URL,
  metrics:
    process.env.PUBLIC_METRICS_URL ??
    "https://techdb.studio344.net/metrics.json",
};

const timeoutMs = Number(process.env.HEALTHCHECK_TIMEOUT_MS ?? DEFAULT_TIMEOUT_MS);
const publisherMaxAgeMinutes = Number(
  process.env.PUBLISHER_MAX_AGE_MINUTES ??
    DEFAULT_PUBLISHER_MAX_AGE_MINUTES,
);
const dataWarnAgeMinutes = Number(
  process.env.PUBLISHER_DATA_WARN_AGE_MINUTES ??
    DEFAULT_DATA_WARN_AGE_MINUTES,
);
const dataMaxAgeMinutes = Number(
  process.env.PUBLISHER_DATA_MAX_AGE_MINUTES ??
    DEFAULT_DATA_MAX_AGE_MINUTES,
);
const publicDeployWaitMs = Math.max(
  0,
  Number(process.env.PUBLIC_DEPLOY_WAIT_MS ?? DEFAULT_PUBLIC_DEPLOY_WAIT_MS),
);
const publicDeployPollMs = Math.max(
  1_000,
  Number(process.env.PUBLIC_DEPLOY_POLL_MS ?? DEFAULT_PUBLIC_DEPLOY_POLL_MS),
);

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function fetchJsonOnce(name, url, options, fetchImpl) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const headers = new Headers({
      accept: options.accept ?? "application/json",
    });
    if (options.githubToken) {
      headers.set("authorization", `Bearer ${options.githubToken}`);
      headers.set("x-github-api-version", "2022-11-28");
    }
    const response = await fetchImpl(url, {
      signal: controller.signal,
      headers,
    });
    const text = await response.text();
    let body;
    try {
      body = JSON.parse(text);
    } catch {
      // Keep the status and the raw body on the error so the retry wrapper
      // can tell a transient gateway page from a genuinely broken payload,
      // and so the final failure message names the HTTP status.
      const error = new Error(
        `${name} returned HTTP ${response.status} non-JSON response: ${text.slice(0, 200)}`,
      );
      error.status = response.status;
      throw error;
    }
    return { response, body };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Fetch JSON, retrying only transient gateway statuses (502/503/504),
 * whether the error page is JSON or not. Every other outcome - success,
 * a 4xx, a non-JSON 200, a network error, a timeout - is returned or
 * thrown from the first attempt exactly as before, and a transient status
 * that persists through every retry is judged from the final response, so
 * this never turns a real failure into a pass. `fetchImpl`/`sleepImpl`/
 * `retryDelaysMs` are injectable for tests.
 */
export async function fetchJsonWithRetry(name, url, options = {}, deps = {}) {
  const fetchImpl = deps.fetchImpl ?? fetch;
  const sleepImpl = deps.sleepImpl ?? delay;
  const retryDelaysMs = deps.retryDelaysMs ?? TRANSIENT_RETRY_DELAYS_MS;
  for (let attempt = 0; ; attempt += 1) {
    const isLastAttempt = attempt >= retryDelaysMs.length;
    try {
      const result = await fetchJsonOnce(name, url, options, fetchImpl);
      if (isLastAttempt || !TRANSIENT_HTTP_STATUSES.has(result.response.status)) {
        return result;
      }
      console.warn(
        `[${name}] http=${result.response.status} transient, retrying in ${retryDelaysMs[attempt]}ms (attempt ${attempt + 2}/${retryDelaysMs.length + 1})`,
      );
    } catch (error) {
      if (isLastAttempt || !TRANSIENT_HTTP_STATUSES.has(error?.status)) {
        throw error;
      }
      console.warn(
        `[${name}] http=${error.status} transient, retrying in ${retryDelaysMs[attempt]}ms (attempt ${attempt + 2}/${retryDelaysMs.length + 1})`,
      );
    }
    await sleepImpl(retryDelaysMs[attempt]);
  }
}

async function fetchJson(name, url, options = {}) {
  const { retryDelaysMs, ...fetchOptions } = options;
  return fetchJsonWithRetry(name, url, fetchOptions, { retryDelaysMs });
}

function requireCondition(errors, condition, message) {
  if (!condition) errors.push(message);
}

function isPublishingRun(run) {
  if (!run || run.head_branch !== "main") return false;
  if (run.event === "schedule") return true;
  return (
    run.event === "workflow_dispatch" &&
    PUBLISHER_APPLY_RUN_TITLES.has(run.display_title)
  );
}

export function validateBridge(body) {
  const errors = [];
  requireCondition(errors, body.ok === true, "bridge health is not ok");
  requireCondition(errors, body.status === "bridge", "harness endpoint is not the Free-plan bridge");
  requireCondition(
    errors,
    body.mode === "github-actions-publisher",
    `bridge mode is ${body.mode ?? "unknown"}`,
  );
  requireCondition(errors, body.scheduled === false, "bridge still exposes scheduled execution");
  requireCondition(
    errors,
    body.publisherContractFingerprint === EXPECTED_PUBLISHER_FINGERPRINT,
    `bridge publisher fingerprint is ${body.publisherContractFingerprint ?? "missing"}; expected ${EXPECTED_PUBLISHER_FINGERPRINT}`,
  );
  return { errors, warnings: [] };
}

export function validatePublisherRuns(body, nowMs = Date.now()) {
  const errors = [];
  const warnings = [];
  const runs = Array.isArray(body.workflow_runs) ? body.workflow_runs : [];
  const completed = runs.find(
    (run) =>
      isPublishingRun(run) &&
      run.status === "completed",
  );
  requireCondition(errors, Boolean(completed), "publisher has no completed main run");
  if (!completed) return { errors, warnings, ageMinutes: null };

  requireCondition(
    errors,
    completed.conclusion === "success",
    `latest completed publisher run concluded ${completed.conclusion ?? "unknown"}`,
  );
  const completedAt =
    typeof completed.updated_at === "string"
      ? Date.parse(completed.updated_at)
      : Number.NaN;
  const ageMinutes = Number.isFinite(completedAt)
    ? Math.round((nowMs - completedAt) / 60_000)
    : null;
  requireCondition(errors, ageMinutes !== null, "publisher completion time is invalid");
  requireCondition(
    errors,
    ageMinutes !== null && ageMinutes <= publisherMaxAgeMinutes,
    `publisher run is stale: ${ageMinutes ?? "unknown"} minutes old`,
  );
  const running = runs.find(
    (run) =>
      isPublishingRun(run) &&
      (run.status === "queued" || run.status === "in_progress"),
  );
  if (running) warnings.push(`publisher run ${running.id ?? "unknown"} is ${running.status}`);
  return { errors, warnings, ageMinutes };
}

export function validateIndexFreshness(body, nowMs = Date.now()) {
  const errors = [];
  const warnings = [];
  const generatedAt =
    typeof body.generatedAt === "string"
      ? Date.parse(body.generatedAt)
      : Number.NaN;
  const ageMinutes = Number.isFinite(generatedAt)
    ? Math.round((nowMs - generatedAt) / 60_000)
    : null;
  requireCondition(errors, ageMinutes !== null, "data/index.json generatedAt is invalid");
  requireCondition(
    errors,
    ageMinutes !== null && ageMinutes <= dataMaxAgeMinutes,
    `data/index.json is stale: ${ageMinutes ?? "unknown"} minutes old`,
  );
  if (
    ageMinutes !== null &&
    ageMinutes > dataWarnAgeMinutes &&
    ageMinutes <= dataMaxAgeMinutes
  ) {
    warnings.push(`data/index.json has not changed for ${ageMinutes} minutes`);
  }
  requireCondition(
    errors,
    Number.isInteger(body.count) &&
      Array.isArray(body.entries) &&
      body.count === body.entries.length,
    "data/index.json count does not match entries",
  );
  const health = body?.health;
  const healthValid =
    health &&
    typeof health === "object" &&
    !Array.isArray(health) &&
    typeof health.lastRunAt === "string" &&
    Number.isFinite(Date.parse(health.lastRunAt)) &&
    typeof health.copilotOk === "boolean" &&
    Number.isInteger(health.sourcesAttempted) &&
    health.sourcesAttempted >= 0 &&
    Number.isInteger(health.sourcesOk) &&
    health.sourcesOk >= 0 &&
    health.sourcesOk <= health.sourcesAttempted &&
    Array.isArray(health.sourcesFailed) &&
    health.sourcesFailed.every(
      (source) => typeof source === "string" && source.length > 0,
    );
  requireCondition(
    errors,
    healthValid,
    "data/index.json health telemetry is missing or invalid",
  );
  if (healthValid) {
    requireCondition(
      errors,
      health.sourcesAttempted > 0,
      "data/index.json health reports no attempted sources",
    );
    requireCondition(
      errors,
      health.sourcesAttempted === 0 || health.sourcesOk > 0,
      `data/index.json health reports all ${health.sourcesAttempted} sources failed`,
    );
    const stall = summaryQueueStall(health);
    if (stall?.severity === "error") errors.push(stall.message);
    else if (stall) warnings.push(stall.message);
  }
  return { errors, warnings, ageMinutes };
}

/**
 * The summary Queue backlog is the number of entries still waiting for a
 * summary (summary-queue.ts eligibleCount, plus the entries the publisher holds
 * back after a recent failure: a summarizer that fails every job would hide
 * its own backlog otherwise), and each Publisher run sends at
 * most `queueCap` of them. While the consumer drains the Queue the backlog
 * stays at a few entries; on 2026-11-27 both Queues were Paused in Cloudflare
 * and the backlog climbed to 66-87 with no error anywhere. A backlog above
 * one run's cap is a warning, twice the cap an error.
 *
 * The backlog alone does not tell the cause, so the error names what to check.
 * A KV lookup that stopped at its cap leaves finished summaries unread
 * (2026-12-24, LL-508). Otherwise no summaries arrive, because the Queue is
 * paused or the consumer stores none, or many entries came in at once or lost
 * their finished summary to a release; the last two clear with the next data
 * commits.
 * Older snapshots without the telemetry are skipped rather than failed.
 */
export function summaryQueueStall(health) {
  const cooling = health?.summaryQueueCooldownCount ?? 0;
  const backlog = health?.summaryQueueBacklog + (Number.isInteger(cooling) ? cooling : 0);
  const cap = health?.queueCap;
  if (health?.queueMode !== "enabled") return null;
  if (!Number.isInteger(backlog) || !Number.isInteger(cap) || cap <= 0) return null;
  if (backlog >= cap * 2) {
    const { kvLookupCount, kvLookupCap } = health;
    const lookupStoppedAtCap = Number.isInteger(kvLookupCap) && kvLookupCount >= kvLookupCap;
    const cause = lookupStoppedAtCap
      ? `the Publisher stopped at ${kvLookupCount} KV lookups (KV_LOOKUP_CAP), so finished summaries may be left unread in KV; check that cap first, then whether Cloudflare Queue delivery is paused`
      : "either summaries are not arriving (check whether Cloudflare Queue delivery is paused, then the outcomes in the Diagnose Cloudflare report), or many entries arrived at once or a release voided finished summaries (the next data commits clear both)";
    return {
      severity: "error",
      message: `summary Queue backlog is ${backlog}, at least twice the per-run cap of ${cap}: ${cause}`,
    };
  }
  if (backlog > cap) {
    return {
      severity: "warning",
      message: `summary Queue backlog is ${backlog}, above the per-run cap of ${cap}`,
    };
  }
  return null;
}

export function validatePublicDeployment(indexBody, metricsBody) {
  const errors = [];
  const indexGeneratedAt = typeof indexBody?.generatedAt === "string"
    ? indexBody.generatedAt
    : null;
  const deployedIndexGeneratedAt =
    typeof metricsBody?.indexGeneratedAt === "string"
      ? metricsBody.indexGeneratedAt
      : null;
  const deployedGeneratedAt = typeof metricsBody?.generatedAt === "string"
    ? Date.parse(metricsBody.generatedAt)
    : Number.NaN;
  const expectedIndexMs = indexGeneratedAt ? Date.parse(indexGeneratedAt) : Number.NaN;
  const deployedIndexMs = deployedIndexGeneratedAt
    ? Date.parse(deployedIndexGeneratedAt)
    : Number.NaN;

  requireCondition(
    errors,
    indexGeneratedAt !== null,
    "repository index generatedAt is missing",
  );
  requireCondition(
    errors,
    deployedIndexGeneratedAt !== null,
    "public metrics indexGeneratedAt is missing",
  );
  requireCondition(
    errors,
    Number.isFinite(deployedGeneratedAt),
    "public metrics generatedAt is invalid",
  );
  requireCondition(
    errors,
    Number.isFinite(expectedIndexMs)
      && Number.isFinite(deployedIndexMs)
      && deployedIndexMs >= expectedIndexMs,
    `public deployment is behind the checked-out index snapshot: deployed ${deployedIndexGeneratedAt ?? "missing"}, expected at least ${indexGeneratedAt ?? "missing"}`,
  );
  return { errors, warnings: [] };
}

async function waitForPublicDeployment(indexBody) {
  const deadline = Date.now() + publicDeployWaitMs;
  let lastErrors = ["public deployment was not checked"];
  let lastStatus = null;
  do {
    try {
      const { response, body } = await fetchJson("public-deploy", endpoints.metrics, {
        retryDelaysMs: publicDeployWaitMs > 0 ? [] : undefined,
      });
      lastStatus = response.status;
      const result = validatePublicDeployment(indexBody, body);
      lastErrors = [
        ...(response.ok ? [] : [`public metrics endpoint returned HTTP ${response.status}`]),
        ...result.errors,
      ];
      if (lastErrors.length === 0) {
        return { errors: [], warnings: [], status: response.status };
      }
    } catch (error) {
      lastErrors = [error instanceof Error ? error.message : String(error)];
    }
    const remaining = deadline - Date.now();
    if (remaining <= 0) break;
    await delay(Math.min(publicDeployPollMs, remaining));
  } while (Date.now() <= deadline);
  return { errors: lastErrors, warnings: [], status: lastStatus };
}
export function validateSummarizer(body) {
  const errors = [];
  const warnings = [];
  requireCondition(
    errors,
    body.ok === true,
    `summarizer health is not ok: ${body.configError ?? body.issue?.error ?? "unknown error"}`,
  );
  requireCondition(errors, body.cacheBinding === true, "summarizer cache binding is missing");
  requireCondition(
    errors,
    body.anthropicSecretConfigured === true,
    "summarizer ANTHROPIC_API_KEY secret is missing",
  );
  if (body.recentIssue) {
    const issue = body.issue ?? {};
    const message = `${issue.status ?? "issue"} at ${issue.at ?? "unknown"}: ${issue.error ?? "unknown"}`;
    if (body.issueSeverity === "error") errors.push(`repeated summarizer retry: ${message}`);
    else warnings.push(`recent summarizer issue: ${message}`);
  }
  return { errors, warnings };
}

export function validateJsonFeed(body, response) {
  const errors = [];
  const contentType = response?.headers?.get?.("content-type") ?? "";
  const mediaType = contentType.split(";", 1)[0].trim().toLowerCase();
  const items = Array.isArray(body?.items) ? body.items : [];

  requireCondition(
    errors,
    mediaType === JSON_FEED_MEDIA_TYPE,
    `content type is ${contentType || "missing"}; expected ${JSON_FEED_MEDIA_TYPE}`,
  );
  requireCondition(
    errors,
    body?.version === JSON_FEED_VERSION,
    `version is ${body?.version ?? "missing"}; expected ${JSON_FEED_VERSION}`,
  );
  requireCondition(
    errors,
    body?.feed_url === JSON_FEED_URL,
    `feed_url is ${body?.feed_url ?? "missing"}; expected ${JSON_FEED_URL}`,
  );
  requireCondition(
    errors,
    items.length > 0 && items.length <= 100,
    `item count is ${items.length}; expected 1-100`,
  );
  requireCondition(
    errors,
    items.every(
      (item) =>
        item &&
        typeof item === "object" &&
        typeof item.id === "string" &&
        item.id.length > 0 &&
        typeof item.url === "string" &&
        item.url.length > 0 &&
        typeof item.title === "string" &&
        item.title.trim().length > 0 &&
        typeof item.content_text === "string" &&
        item.content_text.trim().length > 0,
    ),
    "items contain missing id, URL, title, or summary",
  );
  return { errors, warnings: [] };
}

export async function runProductionHealthCheck() {
  const failures = [];
  const warnings = [];
  const checks = [
    ["bridge", endpoints.bridge, (body) => validateBridge(body), {}],
    [
      "publisher",
      endpoints.publisherRuns,
      (body) => validatePublisherRuns(body),
      { githubToken: process.env.GITHUB_TOKEN },
    ],
    ["index", endpoints.index, (body) => validateIndexFreshness(body), {}],
    ["summarizer", endpoints.summarizer, (body) => validateSummarizer(body), {}],
    [
      "json-feed",
      endpoints.jsonFeed,
      validateJsonFeed,
      { accept: JSON_FEED_MEDIA_TYPE },
    ],
  ];

  for (const [name, url, validate, options] of checks) {
    try {
      const { response, body } = await fetchJson(name, url, options);
      if (!response.ok) failures.push(`${name} endpoint returned HTTP ${response.status}`);
      const result = validate(body, response);
      failures.push(...result.errors.map((error) => `${name}: ${error}`));
      warnings.push(...result.warnings.map((warning) => `${name}: ${warning}`));
      console.log(`[${name}] http=${response.status} url=${url}`);
    } catch (error) {
      failures.push(`${name}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  const deployment = await waitForPublicDeployment(EXPECTED_INDEX_SNAPSHOT);
  failures.push(...deployment.errors.map((error) => `public-deploy: ${error}`));
  warnings.push(...deployment.warnings.map((warning) => `public-deploy: ${warning}`));
  console.log(`[public-deploy] http=${deployment.status ?? "unknown"} url=${endpoints.metrics}`);

  for (const warning of warnings) console.warn(`warning: ${warning}`);
  if (failures.length > 0) {
    for (const failure of failures) console.error(`failure: ${failure}`);
    return 1;
  }
  console.log("production health check passed");
  return 0;
}

const isDirectInvocation =
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(process.argv[1]).href;
if (isDirectInvocation) {
  process.exitCode = await runProductionHealthCheck();
}
