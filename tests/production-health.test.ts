import { describe, expect, it } from "vitest";
import {
  DEFAULT_PUBLISHER_RUNS_URL,
  TRANSIENT_RETRY_DELAYS_MS,
  fetchJsonWithRetry,
  summaryQueueStall,
  validateBridge,
  validateIndexFreshness,
  validateJsonFeed,
  validatePublicDeployment,
  validatePublisherRuns,
  validateSummarizer,
} from "../scripts/check-production-health.mjs";
import { DEPLOYED_PUBLISHER_FINGERPRINT } from "../worker/src/publisher-contract.ts";

describe("production health topology", () => {
  const healthyIndexHealth = {
    lastRunAt: "2026-07-12T11:30:00.000Z",
    copilotOk: true,
    sourcesAttempted: 9,
    sourcesOk: 9,
    sourcesFailed: [],
  };

  it("requires the Free bridge mode with no scheduled handler", () => {
    expect(
      validateBridge({
        ok: true,
        status: "bridge",
        mode: "github-actions-publisher",
        scheduled: false,
        publisherContractFingerprint: DEPLOYED_PUBLISHER_FINGERPRINT,
      }).errors,
    ).toEqual([]);
    expect(
      validateBridge({
        ok: true,
        status: "ok",
        mode: "worker-cron",
        scheduled: true,
        publisherContractFingerprint: "sha256:wrong",
      }).errors,
    ).not.toEqual([]);
    expect(
      validateBridge({
        ok: true,
        status: "bridge",
        mode: "github-actions-publisher",
        scheduled: false,
        publisherContractFingerprint: "sha256:wrong",
      }).errors,
    ).toContain(
      `bridge publisher fingerprint is sha256:wrong; expected ${DEPLOYED_PUBLISHER_FINGERPRINT}`,
    );
  });

  it("requests a bounded, unfiltered page and checks the main branch locally", () => {
    expect(DEFAULT_PUBLISHER_RUNS_URL).toBe(
      "https://api.github.com/repos/Studio344/tech-dashboard/actions/workflows/publisher.yml/runs?per_page=40",
    );
    expect(new URL(DEFAULT_PUBLISHER_RUNS_URL).searchParams.has("branch")).toBe(false);

    const now = Date.parse("2026-07-12T12:00:00.000Z");
    const result = validatePublisherRuns(
      {
        workflow_runs: [
          {
            head_branch: "develop",
            event: "workflow_dispatch",
            display_title: "Publisher / reconcile",
            status: "completed",
            conclusion: "success",
            updated_at: "2026-07-12T11:58:00.000Z",
          },
          {
            head_branch: "feature/publisher",
            event: "schedule",
            status: "completed",
            conclusion: "success",
            updated_at: "2026-07-12T11:55:00.000Z",
          },
          {
            head_branch: "main",
            event: "workflow_dispatch",
            display_title: "Publisher / dry-run",
            status: "completed",
            conclusion: "success",
            updated_at: "2026-07-12T11:45:00.000Z",
          },
          {
            head_branch: "main",
            event: "schedule",
            status: "completed",
            conclusion: "success",
            updated_at: "2026-07-12T11:30:00.000Z",
          },
        ],
      },
      now,
    );
    expect(result).toEqual({ errors: [], warnings: [], ageMinutes: 30 });
  });

  it("uses the latest completed successful publisher run and tolerates a concurrent run", () => {
    const now = Date.parse("2026-07-12T12:00:00.000Z");
    const result = validatePublisherRuns(
      {
        workflow_runs: [
          {
            id: 2,
            head_branch: "main",
            event: "schedule",
            status: "in_progress",
          },
          {
            id: 1,
            head_branch: "main",
            event: "schedule",
            status: "completed",
            conclusion: "success",
            updated_at: "2026-07-12T11:00:00.000Z",
          },
        ],
      },
      now,
    );
    expect(result.errors).toEqual([]);
    expect(result.warnings).toContain("publisher run 2 is in_progress");
  });

  it("recognizes an explicit full reconciliation as a publishing run", () => {
    const now = Date.parse("2026-07-12T12:00:00.000Z");
    const result = validatePublisherRuns(
      {
        workflow_runs: [
          {
            head_branch: "main",
            event: "workflow_dispatch",
            display_title: "Publisher / reconcile",
            status: "completed",
            conclusion: "success",
            updated_at: "2026-07-12T11:55:00.000Z",
          },
        ],
      },
      now,
    );
    expect(result.errors).toEqual([]);
  });

  it("does not let a successful diagnostic dry run hide a failed publisher run", () => {
    const now = Date.parse("2026-07-12T12:00:00.000Z");
    const result = validatePublisherRuns(
      {
        workflow_runs: [
          {
            id: 4,
            head_branch: "develop",
            event: "workflow_dispatch",
            display_title: "Publisher / publish",
            status: "completed",
            conclusion: "success",
            updated_at: "2026-07-12T11:58:00.000Z",
          },
          {
            id: 3,
            head_branch: "main",
            event: "workflow_dispatch",
            display_title: "Publisher / dry-run",
            status: "completed",
            conclusion: "success",
            updated_at: "2026-07-12T11:55:00.000Z",
          },
          {
            id: 2,
            head_branch: "main",
            event: "workflow_dispatch",
            display_title: "Publisher / publish",
            status: "completed",
            conclusion: "failure",
            updated_at: "2026-07-12T11:50:00.000Z",
          },
          {
            id: 1,
            head_branch: "main",
            event: "workflow_dispatch",
            display_title: "Publisher / dry-run",
            status: "in_progress",
          },
        ],
      },
      now,
    );
    expect(result.errors).toContain(
      "latest completed publisher run concluded failure",
    );
    expect(result.warnings).toEqual([]);
  });

  it("fails stale workflow runs and structurally invalid data", () => {
    const now = Date.parse("2026-07-12T12:00:00.000Z");
    expect(
      validatePublisherRuns(
        {
          workflow_runs: [
            {
              head_branch: "develop",
              event: "workflow_dispatch",
              display_title: "Publisher / publish",
              status: "completed",
              conclusion: "success",
              updated_at: "2026-07-12T11:55:00.000Z",
            },
            {
              head_branch: "main",
              event: "schedule",
              status: "completed",
              conclusion: "success",
              updated_at: "2026-07-12T06:00:00.000Z",
            },
          ],
        },
        now,
      ).errors,
    ).toContain("publisher run is stale: 360 minutes old");
    expect(
      validateIndexFreshness(
        {
          generatedAt: "2026-07-12T11:30:00.000Z",
          count: 2,
          entries: [{}],
          health: healthyIndexHealth,
        },
        now,
      ).errors,
    ).toContain("data/index.json count does not match entries");
  });

  it("fails closed when no completed main publishing run is returned", () => {
    const now = Date.parse("2026-07-12T12:00:00.000Z");
    expect(
      validatePublisherRuns(
        {
          workflow_runs: [
            {
              head_branch: "develop",
              event: "workflow_dispatch",
              display_title: "Publisher / publish",
              status: "completed",
              conclusion: "success",
              updated_at: "2026-07-12T11:55:00.000Z",
            },
            {
              head_branch: "main",
              event: "workflow_dispatch",
              display_title: "Publisher / dry-run",
              status: "completed",
              conclusion: "success",
              updated_at: "2026-07-12T11:50:00.000Z",
            },
          ],
        },
        now,
      ).errors,
    ).toEqual(["publisher has no completed main run"]);
    expect(validatePublisherRuns({ workflow_runs: [] }, now).errors).toEqual([
      "publisher has no completed main run",
    ]);
  });

  it("fails closed for missing or all-failed collection telemetry", () => {
    const now = Date.parse("2026-07-12T12:00:00.000Z");
    const base = {
      generatedAt: "2026-07-12T11:30:00.000Z",
      count: 1,
      entries: [{}],
    };
    expect(validateIndexFreshness(base, now).errors).toContain(
      "data/index.json health telemetry is missing or invalid",
    );
    expect(
      validateIndexFreshness(
        {
          ...base,
          health: {
            ...healthyIndexHealth,
            sourcesAttempted: 9,
            sourcesOk: 0,
            sourcesFailed: Array.from(
              { length: 9 },
              (_, index) => `source-${index + 1}`,
            ),
          },
        },
        now,
      ).errors,
    ).toContain("data/index.json health reports all 9 sources failed");
  });

  it("flags a summary Queue that stops draining", () => {
    const now = Date.parse("2026-07-12T12:00:00.000Z");
    const withQueue = (summaryQueueBacklog: unknown, queueMode = "enabled") =>
      validateIndexFreshness(
        {
          generatedAt: "2026-07-12T11:30:00.000Z",
          count: 1,
          entries: [{}],
          health: { ...healthyIndexHealth, queueMode, queueCap: 35, summaryQueueBacklog },
        },
        now,
      );

    // Normal hourly drain (3-15) and the cap itself stay quiet.
    for (const backlog of [0, 3, 15, 35]) {
      expect(withQueue(backlog).errors).toEqual([]);
      expect(withQueue(backlog).warnings).toEqual([]);
    }
    expect(summaryQueueStall({ queueMode: "enabled", queueCap: 35, summaryQueueBacklog: 36 })).toEqual({
      severity: "warning",
      message: "summary Queue backlog is 36, above the per-run cap of 35",
    });
    expect(withQueue(36).errors).toEqual([]);
    expect(withQueue(36).warnings).toEqual([
      "summary Queue backlog is 36, above the per-run cap of 35",
    ]);
    // 2026-11-27: both Queues were Paused and the backlog reached 70-87.
    expect(withQueue(70).errors).toEqual([
      "summary Queue backlog is 70, at least twice the per-run cap of 35: either summaries are not arriving (check whether Cloudflare Queue delivery is paused, then the outcomes in the Diagnose Cloudflare report), or many entries arrived at once or a release voided finished summaries (the next data commits clear both)",
    ]);
    expect(withQueue(87).errors).toHaveLength(1);
    // A disabled Queue, or a snapshot without the telemetry, is not judged.
    expect(withQueue(87, "disabled").errors).toEqual([]);
    expect(withQueue(undefined).errors).toEqual([]);
    expect(summaryQueueStall({ queueMode: "enabled", queueCap: 0, summaryQueueBacklog: 9 })).toBeNull();
    // Entries cooling down after a failure are still waiting for a summary.
    const cooling = (summaryQueueBacklog: number | undefined, summaryQueueCooldownCount: number) =>
      summaryQueueStall({ queueMode: "enabled", queueCap: 35, summaryQueueBacklog, summaryQueueCooldownCount });
    expect(cooling(10, 60)?.severity).toBe("error");
    expect(cooling(0, 36)?.severity).toBe("warning");
    expect(cooling(5, 30)).toBeNull();
    expect(cooling(undefined, 90)).toBeNull();
  });

  it("names the KV lookup cap when the Publisher stopped looking up before the end of the backlog", () => {
    const stalled = { queueMode: "enabled", queueCap: 35, summaryQueueBacklog: 109 };
    // 2026-12-24: the summarizer kept up, but each run looked up 35 of ~110.
    expect(summaryQueueStall({ ...stalled, kvLookupCount: 35, kvLookupCap: 35 })).toEqual({
      severity: "error",
      message:
        "summary Queue backlog is 109, at least twice the per-run cap of 35: the Publisher stopped at 35 KV lookups (KV_LOOKUP_CAP), so finished summaries may be left unread in KV; check that cap first, then whether Cloudflare Queue delivery is paused",
    });
    // The count can exceed the backlog: entries whose summary was found have left it.
    expect(summaryQueueStall({ ...stalled, kvLookupCount: 300, kvLookupCap: 300 })?.message).toContain("KV_LOOKUP_CAP");
    // Below the cap every waiting entry was looked up, so the cap is not the reason.
    expect(summaryQueueStall({ ...stalled, kvLookupCount: 299, kvLookupCap: 300 })?.message).not.toContain("KV_LOOKUP_CAP");
  });

  it("requires the public deployment to expose the committed index snapshot", () => {
    const index = { generatedAt: "2026-07-12T11:30:00.000Z" };
    expect(
      validatePublicDeployment(index, {
        generatedAt: "2026-07-12T11:31:00.000Z",
        indexGeneratedAt: "2026-07-12T11:30:00.000Z",
      }).errors,
    ).toEqual([]);
    expect(
      validatePublicDeployment(index, {
        generatedAt: "2026-07-12T12:01:00.000Z",
        indexGeneratedAt: "2026-07-12T12:00:00.000Z",
      }).errors,
    ).toEqual([]);
    expect(
      validatePublicDeployment(index, {
        generatedAt: "2026-07-12T11:00:00.000Z",
        indexGeneratedAt: "2026-07-12T10:00:00.000Z",
      }).errors,
    ).toContain(
      "public deployment is behind the checked-out index snapshot: deployed 2026-07-12T10:00:00.000Z, expected at least 2026-07-12T11:30:00.000Z",
    );
    expect(validatePublicDeployment(index, {}).errors).toEqual(expect.arrayContaining([
      "public metrics indexGeneratedAt is missing",
      "public metrics generatedAt is invalid",
    ]));
  });

  it("requires the public JSON Feed media type and reader contract", () => {
    const body = {
      version: "https://jsonfeed.org/version/1.1",
      feed_url: "https://techdb.studio344.net/feed.json",
      items: [
        {
          id: "entry-1",
          url: "https://example.com/entry-1",
          title: "Entry title",
          content_text: "Entry summary",
        },
      ],
    };
    const validResponse = new Response(null, {
      headers: { "content-type": "application/feed+json; charset=utf-8" },
    });
    expect(validateJsonFeed(body, validResponse).errors).toEqual([]);

    const genericJsonResponse = new Response(null, {
      headers: { "content-type": "application/json" },
    });
    expect(validateJsonFeed(body, genericJsonResponse).errors).toContain(
      "content type is application/json; expected application/feed+json",
    );
    expect(
      validateJsonFeed(
        { ...body, items: [{ ...body.items[0], content_text: "" }] },
        validResponse,
      ).errors,
    ).toContain("items contain missing id, URL, title, or summary");
  });
});

describe("summarizer production health", () => {
  it("accepts a Claude-backed summarizer and reports a missing ANTHROPIC_API_KEY", () => {
    expect(
      validateSummarizer({ ok: true, cacheBinding: true, anthropicSecretConfigured: true }).errors,
    ).toEqual([]);
    const missing = validateSummarizer({
      ok: false,
      cacheBinding: true,
      anthropicSecretConfigured: false,
      configError: "ANTHROPIC_API_KEY is not configured.",
    }).errors;
    expect(missing).toContain("summarizer health is not ok: ANTHROPIC_API_KEY is not configured.");
    expect(missing).toContain("summarizer ANTHROPIC_API_KEY secret is missing");
  });
});

describe("transient gateway retry", () => {
  // 2026-12-26: raw.githubusercontent.com answered the index fetch with a
  // non-JSON `503 Backend.max_conn` in three Worker Health runs
  // (51850910399, 51923560947, 51958087962) while every other check was
  // 200, and the next runs passed. A single transient 503 must not fail
  // the check, and a persistent one still must.
  const retryDelaysMs = [1, 2, 3];

  function stubFetch(responses: Array<() => Response>) {
    const calls: string[] = [];
    const fetchImpl = async (url: string) => {
      calls.push(url);
      const next = responses[Math.min(calls.length - 1, responses.length - 1)];
      return next();
    };
    const sleeps: number[] = [];
    const sleepImpl = async (ms: number) => {
      sleeps.push(ms);
    };
    return { calls, sleeps, deps: { fetchImpl, sleepImpl, retryDelaysMs } };
  }

  const backendMaxConn = () =>
    new Response("Backend.max_conn", { status: 503 });
  const okIndex = () =>
    new Response(JSON.stringify({ generatedAt: "2026-12-26T00:00:00.000Z" }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });

  it("recovers when a non-JSON 503 is followed by a 200", async () => {
    const { calls, sleeps, deps } = stubFetch([backendMaxConn, okIndex]);
    const { response, body } = await fetchJsonWithRetry(
      "index",
      "https://example.invalid/index.json",
      {},
      deps,
    );
    expect(response.status).toBe(200);
    expect(body.generatedAt).toBe("2026-12-26T00:00:00.000Z");
    expect(calls).toHaveLength(2);
    expect(sleeps).toEqual([1]);
  });

  it("still fails when the 503 persists through every retry", async () => {
    const { calls, sleeps, deps } = stubFetch([backendMaxConn]);
    await expect(
      fetchJsonWithRetry("index", "https://example.invalid/index.json", {}, deps),
    ).rejects.toThrow("index returned HTTP 503 non-JSON response: Backend.max_conn");
    expect(calls).toHaveLength(retryDelaysMs.length + 1);
    expect(sleeps).toEqual(retryDelaysMs);
  });

  it("returns a persistent JSON 503 so the caller still flags the HTTP status", async () => {
    const jsonUnavailable = () =>
      new Response(JSON.stringify({ ok: false }), { status: 503 });
    const { calls, deps } = stubFetch([jsonUnavailable]);
    const { response, body } = await fetchJsonWithRetry(
      "bridge",
      "https://example.invalid/health",
      {},
      deps,
    );
    expect(response.status).toBe(503);
    expect(response.ok).toBe(false);
    expect(body).toEqual({ ok: false });
    expect(calls).toHaveLength(retryDelaysMs.length + 1);
  });

  it("does not retry a non-JSON 200 or a 4xx", async () => {
    const html = () => new Response("<html>oops</html>", { status: 200 });
    const first = stubFetch([html, okIndex]);
    await expect(
      fetchJsonWithRetry("index", "https://example.invalid/index.json", {}, first.deps),
    ).rejects.toThrow("index returned HTTP 200 non-JSON response");
    expect(first.calls).toHaveLength(1);
    expect(first.sleeps).toEqual([]);

    const notFound = () =>
      new Response(JSON.stringify({ message: "Not Found" }), { status: 404 });
    const second = stubFetch([notFound, okIndex]);
    const { response } = await fetchJsonWithRetry(
      "index",
      "https://example.invalid/index.json",
      {},
      second.deps,
    );
    expect(response.status).toBe(404);
    expect(second.calls).toHaveLength(1);
    expect(second.sleeps).toEqual([]);
  });

  it("keeps the default retry budget well under a minute", () => {
    const totalDelay = TRANSIENT_RETRY_DELAYS_MS.reduce((sum, ms) => sum + ms, 0);
    expect(TRANSIENT_RETRY_DELAYS_MS.length).toBeGreaterThanOrEqual(2);
    expect(totalDelay).toBeLessThan(60_000);
  });
});
