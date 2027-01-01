import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DATA_COMMIT_MIN_INTERVAL_MS,
  DATA_COMMIT_QUIET_INTERVAL_MS,
  SOURCE_BATCHES,
  decideDataCommit,
  runHarness,
  sourceBatchIndexAt,
  sourceBatchIndexesSinceBaseline,
  type PublisherCommitFile,
  type PublisherEnv,
} from "../worker/src/index.ts";
import { cacheKeyForUrl, type CacheEntry } from "../worker/src/kv-cache.ts";
import { DEPLOYED_PUBLISHER_FINGERPRINT } from "../worker/src/publisher-contract.ts";
import { runPublisherCli } from "../scripts/run-publisher.ts";
import { listSources } from "../harness/registry.ts";
import { BODY_SHARD_PATHS, serializeBodyShards } from "../web/src/lib/body-shards.ts";
import { bodyShardDigests } from "../web/src/lib/body-shard-integrity.ts";

// R-026 (site-owner approval 2026-12-24): the Publisher runs hourly but spaces
// its data commits on main, because every data commit is one full Pages build.

const HOUR = 3600_000;
const MINUTE = 60_000;

describe("data commit interval rule", () => {
  const baseline = Date.parse("2026-12-24T00:00:00.000Z");
  const decide = (elapsedMs: number, newEntryCount: number, hasDataChanges = true) =>
    decideDataCommit({
      baselineGeneratedAtMs: baseline,
      nowMs: baseline + elapsedMs,
      hasDataChanges,
      newEntryCount,
    });

  it("keeps the approved 2h / 3h intervals below the 360 minute index warning", () => {
    expect(DATA_COMMIT_MIN_INTERVAL_MS).toBe(2 * HOUR);
    expect(DATA_COMMIT_QUIET_INTERVAL_MS).toBe(3 * HOUR);
    expect(DATA_COMMIT_MIN_INTERVAL_MS).toBeLessThan(DATA_COMMIT_QUIET_INTERVAL_MS);
    expect(DATA_COMMIT_QUIET_INTERVAL_MS).toBeLessThan(360 * MINUTE);
  });

  it("never commits under two hours, even with new entries", () => {
    expect(decide(0, 5)).toBe("defer-min-interval");
    expect(decide(HOUR, 1)).toBe("defer-min-interval");
    expect(decide(2 * HOUR - 1, 12)).toBe("defer-min-interval");
    expect(decide(2 * HOUR - 1, 0)).toBe("defer-min-interval");
  });

  it("commits from two hours on when the baseline lacks at least one entry URL", () => {
    expect(decide(2 * HOUR, 1)).toBe("commit");
    expect(decide(2 * HOUR + 30 * MINUTE, 3)).toBe("commit");
    expect(decide(3 * HOUR - 1, 1)).toBe("commit");
  });

  it("defers a difference without new entries until three hours have passed", () => {
    expect(decide(2 * HOUR, 0)).toBe("defer-no-new-entries");
    expect(decide(3 * HOUR - 1, 0)).toBe("defer-no-new-entries");
    expect(decide(3 * HOUR, 0)).toBe("commit");
    expect(decide(5 * HOUR, 0)).toBe("commit");
  });

  it("does not commit without a difference, whatever the interval", () => {
    expect(decide(HOUR, 0, false)).toBe("no-changes");
    expect(decide(3 * HOUR, 0, false)).toBe("no-changes");
    expect(decide(48 * HOUR, 0, false)).toBe("no-changes");
  });

  it("commits rather than deferring forever when the baseline time is unusable", () => {
    const at = (baselineGeneratedAtMs: number) =>
      decideDataCommit({ baselineGeneratedAtMs, nowMs: baseline, hasDataChanges: true, newEntryCount: 0 });
    expect(at(Number.NaN)).toBe("commit");
    expect(at(baseline + HOUR)).toBe("commit");
  });

  it("has no workflow input, repository variable or env override", () => {
    const workflow = readFileSync(".github/workflows/publisher.yml", "utf8");
    expect(workflow).not.toMatch(/commit[_-]?interval|DATA_COMMIT|min[_-]?interval|quiet[_-]?interval/i);
    const source = readFileSync("worker/src/index.ts", "utf8");
    expect(source).not.toMatch(/env\.[A-Z_]*DATA_COMMIT/);
    expect(source.match(/DATA_COMMIT_MIN_INTERVAL_MS = [^;]+;/)?.[0])
      .toBe("DATA_COMMIT_MIN_INTERVAL_MS = 2 * 60 * 60_000;");
    expect(source.match(/DATA_COMMIT_QUIET_INTERVAL_MS = [^;]+;/)?.[0])
      .toBe("DATA_COMMIT_QUIET_INTERVAL_MS = 3 * 60 * 60_000;");
    const runner = readFileSync("scripts/run-publisher.ts", "utf8");
    expect(runner).not.toMatch(/DATA_COMMIT|commit[_-]?interval/i);
  });
});

describe("source batches re-collected after deferred commits", () => {
  // 2026-12-24T00:00Z is hourly slot 495_888, whose batch is 0.
  const slot0 = Date.parse("2026-12-24T00:00:00.000Z");
  const since = (baselineOffsetMs: number, baselineBatchIndex: number | null, nowOffsetMs: number) =>
    sourceBatchIndexesSinceBaseline({
      baselineGeneratedAtMs: slot0 + baselineOffsetMs,
      baselineBatchIndex,
      nowMs: slot0 + nowOffsetMs,
    });

  it("anchors the fixture on batch 0", () => {
    expect(sourceBatchIndexAt(slot0)).toBe(0);
  });

  it("collects only the natural batch one hour after a commit", () => {
    expect(since(5 * MINUTE, 0, HOUR + 5 * MINUTE)).toEqual([1]);
  });

  it("re-collects every batch whose run was deferred, oldest first", () => {
    expect(since(5 * MINUTE, 0, 2 * HOUR + 5 * MINUTE)).toEqual([1, 2]);
    expect(since(5 * MINUTE, 0, 3 * HOUR + 5 * MINUTE)).toEqual([1, 2, 3]);
    expect(since(5 * MINUTE, 0, 4 * HOUR + 5 * MINUTE)).toEqual([1, 2, 3, 4]);
  });

  it("keeps the slot of the baseline when the baseline run started in the previous hour", () => {
    // The baseline run collected batch 5 at 23:58 and committed at 00:02, so a
    // deferred 00:30 run for batch 0 is not on main yet.
    expect(since(2 * MINUTE, 5, 2 * HOUR + 5 * MINUTE)).toEqual([0, 1, 2]);
    expect(since(2 * MINUTE, null, HOUR + 5 * MINUTE)).toEqual([0, 1]);
  });

  it("collects all batches once, ending with the natural one, after six or more slots", () => {
    expect(since(5 * MINUTE, 0, 6 * HOUR + 5 * MINUTE)).toEqual([1, 2, 3, 4, 5, 0]);
    const afterOutage = since(5 * MINUTE, 0, 31 * HOUR);
    expect([...afterOutage].sort()).toEqual([0, 1, 2, 3, 4, 5]);
    expect(afterOutage.at(-1)).toBe(sourceBatchIndexAt(slot0 + 31 * HOUR));
  });

  it("falls back to the natural batch for a same-slot rerun or an unusable baseline", () => {
    expect(since(5 * MINUTE, 0, 40 * MINUTE)).toEqual([0]);
    expect(since(Number.NaN, 0, 3 * HOUR)).toEqual([3]);
    expect(since(9 * HOUR, 3, 3 * HOUR)).toEqual([3]);
  });

  it("never returns a batch outside the registry rotation", () => {
    for (let hours = 0; hours < 20; hours++) {
      const batches = since(5 * MINUTE, 0, hours * HOUR + 5 * MINUTE);
      expect(new Set(batches).size).toBe(batches.length);
      expect(batches.every((batch) => batch >= 0 && batch < SOURCE_BATCHES)).toBe(true);
      expect(batches.at(-1)).toBe(sourceBatchIndexAt(slot0 + hours * HOUR + 5 * MINUTE));
    }
  });
});

// ---------------------------------------------------------------------------
// Consecutive Publisher runs against one in-memory main branch.
// ---------------------------------------------------------------------------

const FEED_SOURCE_ID = "openai-news";
const FEED_URL = "https://openai.com/news/rss.xml";
const rotation = listSources().filter((source) => source.id !== "user-opml");
const FEED_BATCH = rotation.findIndex((source) => source.id === FEED_SOURCE_ID) % SOURCE_BATCHES;
// T0 is the previous data commit; the feed's own batch is the slot one hour later.
const T0 = Date.parse("2026-12-24T00:00:00.000Z") + ((FEED_BATCH + SOURCE_BATCHES - 1) % SOURCE_BATCHES) * HOUR;

interface FeedItem {
  slug: string;
  publishedMs: number;
}

function feedXml(items: readonly FeedItem[]): string {
  const body = items.map(({ slug, publishedMs }) => `
    <item>
      <title>OpenAI announces ${slug} for developers</title>
      <link>https://openai.com/news/${slug}/</link>
      <guid>https://openai.com/news/${slug}/</guid>
      <pubDate>${new Date(publishedMs).toUTCString()}</pubDate>
      <description>OpenAI describes ${slug}, a release for developers building agents with the API, including new model capabilities, pricing details and migration guidance for existing applications.</description>
    </item>`).join("");
  return `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel><title>OpenAI News</title><link>https://openai.com/news/</link><description>news</description>${body}</channel></rss>`;
}

interface Heartbeat {
  status?: string;
  changed?: boolean;
  [key: string]: unknown;
}

function createMain(envOverrides: Partial<PublisherEnv> = {}) {
  const emptyBodies = { generatedAt: new Date(T0 - 10 * HOUR).toISOString(), count: 0, bodies: {} };
  const shardFiles = serializeBodyShards(emptyBodies);
  const files = new Map<string, string>(shardFiles.map(({ path, content }) => [path, content]));
  files.set("data/index.json", `${JSON.stringify({
    generatedAt: new Date(T0 - 10 * HOUR).toISOString(),
    count: 0,
    health: {
      bodyStorageMode: "shards-v1",
      bodyShardDigests: bodyShardDigests(shardFiles.map(({ content }) => content)),
    },
    entries: [],
  }, null, 2)}\n`);
  const contract = readFileSync("worker/publisher-contract.json", "utf8");
  const state = {
    files,
    head: 1,
    feed: [] as FeedItem[],
    feedRequests: 0,
    commits: [] as PublisherCommitFile[][],
    sinkCalls: [] as Array<{ paths: string[]; parentSha: string }>,
    summaryJobs: [] as string[][],
    heartbeats: [] as Heartbeat[],
    kv: new Map<string, unknown>(),
  };
  const sha = () => String(state.head).padStart(40, "0");

  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    const url = new URL(typeof input === "string" || input instanceof URL ? String(input) : input.url);
    if (url.host === "api.github.com") {
      if (url.pathname.endsWith("/git/ref/heads/main")) {
        return Response.json({ object: { sha: sha() } });
      }
      if (url.pathname.endsWith("/contents/worker/publisher-contract.json")) {
        return Response.json({
          sha: sha(),
          encoding: "base64",
          content: Buffer.from(contract).toString("base64"),
        });
      }
      const contentsPath = url.pathname.split("/contents/")[1];
      const content = contentsPath ? state.files.get(contentsPath) : undefined;
      if (content === undefined) return new Response("not found", { status: 404 });
      expect(url.searchParams.get("ref")).toBe(sha());
      return Response.json({
        sha: sha(),
        encoding: "base64",
        content: Buffer.from(content).toString("base64"),
      });
    }
    if (url.host === "raw.githubusercontent.com") {
      const path = url.pathname.split(`/${sha()}/`)[1];
      const content = path ? state.files.get(path) : undefined;
      return content === undefined
        ? new Response("not found", { status: 404 })
        : new Response(content, { status: 200 });
    }
    if (url.href === FEED_URL) {
      state.feedRequests += 1;
      return new Response(feedXml(state.feed), {
        status: 200,
        headers: { "content-type": "application/rss+xml" },
      });
    }
    // Every other source, article page and image is unreachable in this test.
    return new Response("unavailable", { status: 503 });
  }));

  const env: PublisherEnv = {
    GH_TOKEN: "test-token",
    GITHUB_OWNER: "Studio344",
    GITHUB_REPO: "tech-dashboard",
    GITHUB_BRANCH: "main",
    SUMMARY_CACHE: {
      get: async (key: string) => state.kv.get(key) ?? null,
      put: async (key: string, value: string) => {
        if (key === "heartbeat.v1") state.heartbeats.push(JSON.parse(value) as Heartbeat);
      },
    } as PublisherEnv["SUMMARY_CACHE"],
    COPILOT_PAT: "",
    SUMMARIZE_MODEL: "",
    SUMMARIZE_MAX_NEW: "0",
    ENABLE_SUMMARY_QUEUE: "1",
    SUMMARY_QUEUE: {
      sendBatch: async (messages: Array<{ body: { url: string } }>) => {
        state.summaryJobs.push(messages.map(({ body }) => body.url));
      },
    } as PublisherEnv["SUMMARY_QUEUE"],
    OG_BUDGET_PER_RUN: "0",
    ARTICLE_FETCH_CAP: "0",
    ...envOverrides,
  };

  const commitFiles = async (
    _env: unknown,
    _message: string,
    changes: PublisherCommitFile[],
    parentSha: string,
  ): Promise<string | null> => {
    // The final snapshot CAS runs for zero-file calls too.
    expect(parentSha).toBe(sha());
    state.sinkCalls.push({ paths: changes.map(({ path }) => path), parentSha });
    if (changes.length === 0) return null;
    state.commits.push(changes);
    for (const { path, content } of changes) state.files.set(path, content);
    state.head += 1;
    return sha();
  };

  async function runAt(offsetMs: number) {
    vi.setSystemTime(T0 + offsetMs);
    const sinkCallsBefore = state.sinkCalls.length;
    const result = await runHarness(env, { commitFiles });
    expect(state.sinkCalls.length).toBe(sinkCallsBefore + 1);
    return result;
  }

  const index = () => JSON.parse(state.files.get("data/index.json")!) as {
    generatedAt: string;
    health: {
      lastRunAt: string;
      batchIndex: number;
      sourcesAttempted: number;
      summaryQueueBacklog: number;
      bodyBacklog: number;
      bodyMerged: number;
      bodyBacklogTrend?: unknown;
    };
    entries: Array<{ url: string; sourceId: string; summaryJa: string }>;
  };
  const urls = () => index().entries.map(({ url }) => url).sort();
  return { state, runAt, index, urls, env };
}

const item = (slug: string, offsetMs: number): FeedItem => ({ slug, publishedMs: T0 + offsetMs });
const urlOf = (slug: string) => `https://openai.com/news/${slug}/`;
/** A summary in KV that the publisher merges. */
const storedSummary = (slug: string) => ({
  titleJa: `開発者向け${slug}の発表`,
  summaryJa: "開発者がAPIでエージェントを作るための新しいリリースで、移行手順も示された。",
  summaryEn: "A new API release helps teams build agents and explains how to migrate.",
  bodyJa: "",
  bodyEn: "",
  importance: 2,
  extraTags: [],
  model: "claude-sonnet-5-5",
  cachedAt: new Date(T0).toISOString(),
});

describe("Publisher runs space their data commits on main", () => {
  let main: ReturnType<typeof createMain>;

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    main = createMain();
    // The previous data commit: at T0, ten hours after the bootstrap baseline.
    main.state.feed = [item("alpha", -30 * MINUTE)];
    const first = await main.runAt(0);
    expect(first.changed).toBe(true);
    expect(main.urls()).toEqual([urlOf("alpha")]);
    expect(main.index().generatedAt).toBe(new Date(T0).toISOString());
    expect(main.state.commits).toHaveLength(1);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("defers a new entry under two hours through the zero-file snapshot path", async () => {
    main.state.feed = [item("beta", 50 * MINUTE), item("alpha", -30 * MINUTE)];
    const before = main.state.files.get("data/index.json");
    const heartbeatsBefore = main.state.heartbeats.length;
    const jobsBefore = main.state.summaryJobs.length;

    const result = await main.runAt(HOUR);

    expect(result.changed).toBe(false);
    expect(main.state.commits).toHaveLength(1);
    expect(main.state.files.get("data/index.json")).toBe(before);
    // Same sink call as a run without data changes: zero files, captured SHA.
    expect(main.state.sinkCalls.at(-1)).toEqual({ paths: [], parentSha: "2".padStart(40, "0") });
    // Queue effects of the deferred run still go out, so the summary is cached
    // by the time the entry reaches main.
    expect(main.state.summaryJobs.slice(jobsBefore).flat()).toContain(urlOf("beta"));
    const finalHeartbeat = main.state.heartbeats.at(-1)!;
    expect(main.state.heartbeats.length).toBeGreaterThan(heartbeatsBefore);
    expect(finalHeartbeat.status).toBe("checked");
    expect(finalHeartbeat.changed).toBe(false);
  });

  it("keeps every recently failed summary out of the Queue, not only the latest one", async () => {
    main.state.feed = [item("gamma", 52 * MINUTE), item("beta", 50 * MINUTE), item("alpha", -30 * MINUTE)];
    const failure = (slug: string, agoMs: number) => ({
      url: urlOf(slug),
      status: "rejected",
      at: new Date(T0 + HOUR - agoMs).toISOString(),
    });
    main.state.kv.set("summarizer.issue.v1", {
      ...failure("beta", 5 * MINUTE),
      recentFailures: [failure("beta", 5 * MINUTE), failure("alpha", 20 * MINUTE)],
    });
    const jobsBefore = main.state.summaryJobs.length;

    await main.runAt(HOUR);

    expect(main.state.summaryJobs.slice(jobsBefore).flat()).toEqual([urlOf("gamma")]);
    const health = main.state.heartbeats.at(-1)!;
    expect(health.summaryQueueCooldownCount).toBe(2);
    expect(health.summaryQueueBacklog).toBe(1);

    // The cooldown ends two hours after each failure.
    await main.runAt(3 * HOUR + MINUTE);
    expect(main.state.summaryJobs.at(-1)).toEqual(
      expect.arrayContaining([urlOf("alpha"), urlOf("beta"), urlOf("gamma")]),
    );
  });

  it("does not hand the Queue slots of cooling summaries to the body lane", async () => {
    Object.assign(main.env, {
      ENABLE_BODY_QUEUE: "1",
      BODY_QUEUE: { sendBatch: async () => {} },
      ENRICHMENT_ENQUEUE_MAX_TOTAL: "14",
      BODY_ENQUEUE_MAX_NEW: "4",
    });
    main.state.feed = [item("gamma", 52 * MINUTE), item("beta", 50 * MINUTE), item("alpha", -30 * MINUTE)];
    const at = new Date(T0 + 55 * MINUTE).toISOString();
    main.state.kv.set("summarizer.issue.v1", {
      recentFailures: ["alpha", "beta"].map((slug) => ({ url: urlOf(slug), status: "rejected", at })),
    });
    await main.runAt(HOUR);
    // Of 14 slots one sends "gamma" and two stay reserved. The other 11 pay for
    // one body at six slots each; without the reserve, 13 would pay for two.
    expect(main.state.heartbeats.at(-1)!.bodyEnqueueCap).toBe(1);
  });

  // 2026-12-30 08:24 UTC, the first committing run after a release: 28 waiting
  // summaries were looked up, none was merged and all 28 went to the Queue
  // again, which left the body lane one slot of 35. The jobs of the three hours
  // before had been answered under the previous contract fingerprint, and
  // nothing in `health` said so.
  it("counts the stored summaries that another publisher contract wrote", async () => {
    main.state.feed = [item("gamma", 52 * MINUTE), item("beta", 50 * MINUTE), item("alpha", -30 * MINUTE)];
    main.state.kv.set(await cacheKeyForUrl(urlOf("gamma")), {
      ...storedSummary("gamma"),
      publisherContractFingerprint: `sha256:${"0".repeat(64)}`,
    });
    main.state.kv.set(await cacheKeyForUrl(urlOf("beta")), {
      ...storedSummary("beta"),
      publisherContractFingerprint: DEPLOYED_PUBLISHER_FINGERPRINT,
    });
    const jobsBefore = main.state.summaryJobs.length;

    await main.runAt(HOUR);

    const sent = main.state.summaryJobs.slice(jobsBefore).flat();
    // "gamma" is generated again and takes a slot; "beta" is merged as it is.
    expect(sent).toContain(urlOf("gamma"));
    expect(sent).not.toContain(urlOf("beta"));
    expect(main.state.heartbeats.at(-1)!.summaryContractStaleCount).toBe(1);

    // Once the summarizer has answered under the current contract, nothing is stale.
    main.state.kv.set(await cacheKeyForUrl(urlOf("gamma")), {
      ...storedSummary("gamma"),
      publisherContractFingerprint: DEPLOYED_PUBLISHER_FINGERPRINT,
    });
    await main.runAt(2 * HOUR);
    expect(main.state.heartbeats.at(-1)!.summaryContractStaleCount).toBe(0);
  });

  // A body costs six slots. With these totals, slots that the cooldown sets free
  // by mistake pay for a second body.
  it.each([
    { name: "the other summaries are stored", total: "15", stored: ["beta", "alpha"] },
    { name: "the cooling ones were stored after all", total: "14", stored: ["epsilon", "delta", "gamma"] },
    { name: "every summary is stored", total: "14", stored: ["epsilon", "delta", "gamma", "beta", "alpha"] },
  ])("opens as many body slots with a cooldown as without one when $name", async ({ total, stored }) => {
    Object.assign(main.env, {
      ENABLE_BODY_QUEUE: "1",
      BODY_QUEUE: { sendBatch: async () => {} },
      KV_LOOKUP_CAP: "2",
      ENRICHMENT_ENQUEUE_MAX_TOTAL: total,
      BODY_ENQUEUE_MAX_NEW: "9",
    });
    const failed = ["epsilon", "delta", "gamma"];
    main.state.feed = [
      ...failed.map((slug, i) => item(slug, (54 - i) * MINUTE)),
      item("beta", 50 * MINUTE),
      item("alpha", -30 * MINUTE),
    ];
    for (const slug of stored) {
      main.state.kv.set(await cacheKeyForUrl(urlOf(slug)), storedSummary(slug));
    }
    const bodySlots = async () => {
      await main.runAt(HOUR);
      return main.state.heartbeats.at(-1)!.bodyEnqueueCap;
    };
    const withoutCooldown = await bodySlots();
    expect(withoutCooldown).toBeGreaterThan(0);
    const at = new Date(T0 + 55 * MINUTE).toISOString();
    main.state.kv.set("summarizer.issue.v1", {
      recentFailures: failed.map((slug) => ({ url: urlOf(slug), status: "rejected", at })),
    });
    expect(await bodySlots()).toBe(withoutCooldown);
  });

  it("still enqueues when the failure marker cannot be read", async () => {
    const cache = main.env.SUMMARY_CACHE as unknown as { get(key: string): Promise<unknown> };
    const read = cache.get;
    cache.get = async (key) => {
      if (key === "summarizer.issue.v1") throw new Error("KV GET failed");
      return read(key);
    };
    const jobsBefore = main.state.summaryJobs.length;
    await main.runAt(HOUR);
    expect(main.state.summaryJobs.slice(jobsBefore).flat()).toContain(urlOf("alpha"));
  });

  // The dead-letter queue and the rejections were readable only with a
  // Cloudflare token (Diagnose Cloudflare). The committed index carries the
  // counts, so their trend is in the data history.
  const summaryFailures = () =>
    (main.index().health as unknown as { summaryFailures?: Record<string, number> }).summaryFailures;

  it("publishes how the summary jobs of the last six hours failed, one count per URL", async () => {
    const at = (agoMs: number) => new Date(T0 + 3 * HOUR - agoMs).toISOString();
    main.state.kv.set("summarizer.issue.v1", {
      url: urlOf("beta"),
      status: "retry",
      deadLettered: true,
      at: at(5 * MINUTE),
      recentFailures: [
        { url: urlOf("beta"), status: "retry", deadLettered: true, at: at(5 * MINUTE) },
        { url: "https://example.com/redelivered", status: "retry", at: at(10 * MINUTE) },
        { url: urlOf("alpha"), status: "rejected", at: at(4 * HOUR) },
        // A rejection is acked, so it never reaches the dead-letter queue.
        { url: "https://example.com/acked", status: "rejected", deadLettered: true, at: at(HOUR) },
        { url: "https://example.com/too-old", status: "retry", deadLettered: true, at: at(6 * HOUR + 1) },
      ],
    });

    expect((await main.runAt(3 * HOUR)).changed).toBe(true);

    expect(summaryFailures()).toEqual({ windowHours: 6, total: 4, retry: 1, rejected: 2, deadLettered: 1 });
  });

  it("publishes zero failures for a readable empty marker, and no count at all when the marker cannot be read", async () => {
    expect(summaryFailures()).toEqual({ windowHours: 6, total: 0, retry: 0, rejected: 0, deadLettered: 0 });

    const cache = main.env.SUMMARY_CACHE as unknown as { get(key: string): Promise<unknown> };
    const read = cache.get;
    cache.get = async (key) => {
      if (key === "summarizer.issue.v1") throw new Error("KV GET failed");
      return read(key);
    };
    expect((await main.runAt(3 * HOUR)).changed).toBe(true);
    // Unknown is not zero.
    expect(main.index().health).not.toHaveProperty("summaryFailures");
  });

  // The body consumer acks a job the validators refuse, so it never reaches
  // the dead-letter queue and Diagnose Cloudflare cannot count it. The
  // committed index carries the same three counts as for summaries.
  const bodyFailures = () =>
    (main.index().health as unknown as { bodyFailures?: Record<string, number> }).bodyFailures;

  it("publishes how the body jobs of the last six hours failed, in the shape of summaryFailures", async () => {
    const at = (agoMs: number) => new Date(T0 + 3 * HOUR - agoMs).toISOString();
    main.state.kv.set("body.issue.v1", {
      url: "https://example.com/body-thin",
      status: "rejected",
      scope: "entry",
      at: at(5 * MINUTE),
      recentFailures: [
        { url: "https://example.com/body-thin", status: "rejected", at: at(5 * MINUTE) },
        { url: "https://example.com/body-cut-off", status: "rejected", at: at(4 * HOUR) },
        { url: "https://example.com/body-redelivered", status: "retry", at: at(10 * MINUTE) },
        { url: "https://example.com/body-dead", status: "retry", deadLettered: true, at: at(HOUR) },
        { url: "https://example.com/body-too-old", status: "rejected", at: at(6 * HOUR + 1) },
      ],
    });

    expect((await main.runAt(3 * HOUR)).changed).toBe(true);

    expect(bodyFailures()).toEqual({ windowHours: 6, total: 4, retry: 1, rejected: 2, deadLettered: 1 });
    // The summarizer's marker is another key: its counts stay its own.
    expect(summaryFailures()).toEqual({ windowHours: 6, total: 0, retry: 0, rejected: 0, deadLettered: 0 });
    expect(Object.keys(bodyFailures()!)).toEqual(Object.keys(summaryFailures()!));
  });

  it("counts a marker written before the list existed as its one latest failure", async () => {
    main.state.kv.set("body.issue.v1", {
      url: "https://example.com/body-legacy",
      status: "rejected",
      scope: "entry",
      at: new Date(T0 + 3 * HOUR - 5 * MINUTE).toISOString(),
    });
    expect((await main.runAt(3 * HOUR)).changed).toBe(true);
    expect(bodyFailures()).toEqual({ windowHours: 6, total: 1, retry: 0, rejected: 1, deadLettered: 0 });
  });

  it("publishes zero body failures for a readable empty marker, and no count at all when the marker cannot be read", async () => {
    expect(bodyFailures()).toEqual({ windowHours: 6, total: 0, retry: 0, rejected: 0, deadLettered: 0 });

    const cache = main.env.SUMMARY_CACHE as unknown as { get(key: string): Promise<unknown> };
    const read = cache.get;
    cache.get = async (key) => {
      if (key === "body.issue.v1") throw new Error("KV GET failed");
      return read(key);
    };
    expect((await main.runAt(3 * HOUR)).changed).toBe(true);
    // Unknown is not zero, and the run is published all the same.
    expect(main.index().health).not.toHaveProperty("bodyFailures");
    expect(main.index().health).toHaveProperty("summaryFailures");
  });

  // Why an importance-3 article got the standard format instead of a feature
  // was in Workers Logs only. The body consumer keeps one line per article
  // (worker/src/feature-outcomes.ts) and the committed index counts them.
  const featureOutcomes = () =>
    (main.index().health as unknown as { featureOutcomes?: Record<string, unknown> }).featureOutcomes;

  it("publishes how editorial stage 2 ended in the last seven days, per reason", async () => {
    const at = (agoMs: number) => new Date(T0 + 3 * HOUR - agoMs).toISOString();
    main.state.kv.set("body.feature-outcomes.v1", {
      recent: [
        { url: "https://example.com/feature", status: "applied", at: at(5 * MINUTE) },
        { url: "https://example.com/blocked", status: "fallback", reason: "full-text-unavailable", at: at(HOUR) },
        { url: "https://example.com/blocked-2", status: "fallback", reason: "full-text-unavailable", at: at(2 * HOUR) },
        { url: "https://example.com/too-long", status: "fallback", reason: "unusable-feature-ja:body-length", at: at(26 * HOUR) },
        { url: "https://example.com/unsupported", status: "fallback", reason: "verification-rejected", at: at(3 * 24 * HOUR) },
        { url: "https://example.com/capped", status: "fallback", reason: "feature-monthly-cap", at: at(6 * 24 * HOUR) },
        { url: "https://example.com/again", status: "skipped", reason: "redelivery", at: at(10 * MINUTE) },
        { url: "https://example.com/too-old", status: "fallback", reason: "full-text-short", at: at(7 * 24 * HOUR + 1) },
      ],
    });

    expect((await main.runAt(3 * HOUR)).changed).toBe(true);

    expect(featureOutcomes()).toEqual({
      windowHours: 168,
      requested: 7,
      applied: 1,
      fallback: 5,
      skipped: 1,
      reasons: {
        "fallback:feature-monthly-cap": 1,
        "fallback:full-text-unavailable": 2,
        "fallback:unusable-feature-ja:body-length": 1,
        "fallback:verification-rejected": 1,
        "skipped:redelivery": 1,
      },
    });
    // Counts only: no article URL of the record reaches the committed index.
    expect(JSON.stringify(main.index().health)).not.toContain("example.com/blocked");
  });

  it("publishes zero feature outcomes for an absent record, and no count at all when it cannot be read", async () => {
    expect(featureOutcomes()).toEqual({
      windowHours: 168, requested: 0, applied: 0, fallback: 0, skipped: 0, reasons: {},
    });

    const cache = main.env.SUMMARY_CACHE as unknown as { get(key: string): Promise<unknown> };
    const read = cache.get;
    cache.get = async (key) => {
      if (key === "body.feature-outcomes.v1") throw new Error("KV GET failed");
      return read(key);
    };
    expect((await main.runAt(3 * HOUR)).changed).toBe(true);
    // Unknown is not zero, and the run is published all the same.
    expect(main.index().health).not.toHaveProperty("featureOutcomes");
    expect(main.index().health).toHaveProperty("bodyFailures");
  });

  it("merges stored summaries at once while their URLs are still marked as failed, also outside the lookup window", async () => {
    const slugs = ["delta", "gamma", "beta", "alpha"];
    main.env.KV_LOOKUP_CAP = "1";
    main.state.feed = slugs.map((slug, i) => item(slug, -(30 + i) * MINUTE));
    const at = new Date(T0 + 170 * MINUTE).toISOString();
    main.state.kv.set("summarizer.issue.v1", {
      recentFailures: slugs.map((slug) => ({ url: urlOf(slug), status: "retry", at })),
    });
    for (const slug of slugs) {
      main.state.kv.set(await cacheKeyForUrl(urlOf(slug)), storedSummary(slug));
    }

    const result = await main.runAt(3 * HOUR);

    expect(result.changed).toBe(true);
    expect(main.urls()).toEqual(slugs.map(urlOf).sort());
    for (const entry of main.index().entries) {
      expect(entry).toMatchObject({ summaryEn: storedSummary("alpha").summaryEn });
    }
    expect(main.state.heartbeats.at(-1)!.summaryQueueCooldownCount).toBe(0);
  });

  it("commits the deferred entry on the next eligible run even though its batch is no longer the natural one", async () => {
    main.state.feed = [item("beta", 50 * MINUTE), item("alpha", -30 * MINUTE)];
    expect((await main.runAt(HOUR)).changed).toBe(false);
    expect(main.urls()).toEqual([urlOf("alpha")]);

    // Two hours after the commit the rotation is on the following batch.
    expect(sourceBatchIndexAt(T0 + 2 * HOUR)).not.toBe(FEED_BATCH);
    const feedRequestsBefore = main.state.feedRequests;
    const result = await main.runAt(2 * HOUR);

    expect(result.changed).toBe(true);
    expect(main.state.feedRequests).toBe(feedRequestsBefore + 1);
    expect(main.urls()).toEqual([urlOf("alpha"), urlOf("beta")]);
    expect(main.index().generatedAt).toBe(new Date(T0 + 2 * HOUR).toISOString());
    expect(main.state.commits.at(-1)!.map(({ path }) => path)).toContain("data/index.json");
    expect(main.state.heartbeats.at(-1)!.status).toBe("published");
  });

  it("holds the two hour boundary to the millisecond", async () => {
    main.state.feed = [item("beta", 50 * MINUTE), item("alpha", -30 * MINUTE)];
    expect((await main.runAt(2 * HOUR - 1)).changed).toBe(false);
    expect(main.urls()).toEqual([urlOf("alpha")]);
    expect((await main.runAt(2 * HOUR)).changed).toBe(true);
    expect(main.urls()).toEqual([urlOf("alpha"), urlOf("beta")]);
  });

  it("defers a difference without new entries between two and three hours, then commits it", async () => {
    const committed = main.index();

    expect((await main.runAt(2 * HOUR + 30 * MINUTE)).changed).toBe(false);
    expect((await main.runAt(3 * HOUR - 1)).changed).toBe(false);
    expect(main.index()).toEqual(committed);
    expect(main.state.commits).toHaveLength(1);

    const result = await main.runAt(3 * HOUR);
    expect(result.changed).toBe(true);
    expect(main.urls()).toEqual([urlOf("alpha")]);
    expect(main.index().generatedAt).toBe(new Date(T0 + 3 * HOUR).toISOString());
    expect(main.index().health.lastRunAt).toBe(new Date(T0 + 3 * HOUR).toISOString());
  });

  it("measures the next interval from the commit that just landed and keeps the six hour batch cadence", async () => {
    main.state.feed = [item("beta", 50 * MINUTE), item("alpha", -30 * MINUTE)];
    expect((await main.runAt(2 * HOUR)).changed).toBe(true);

    // Published right after the feed's batch was committed: the rotation
    // returns to that batch at +7h, exactly as it did before the throttle.
    main.state.feed = [item("gamma", 2 * HOUR + 10 * MINUTE), ...main.state.feed];
    expect((await main.runAt(3 * HOUR)).changed).toBe(false);
    expect((await main.runAt(4 * HOUR)).changed).toBe(false);
    expect((await main.runAt(5 * HOUR - 1)).changed).toBe(false);
    expect(main.state.commits).toHaveLength(2);

    expect((await main.runAt(5 * HOUR)).changed).toBe(true);
    expect(main.urls()).toEqual([urlOf("alpha"), urlOf("beta")]);

    expect((await main.runAt(6 * HOUR)).changed).toBe(false);
    expect(sourceBatchIndexAt(T0 + 7 * HOUR)).toBe(FEED_BATCH);
    expect((await main.runAt(7 * HOUR)).changed).toBe(true);
    expect(main.urls()).toEqual([urlOf("alpha"), urlOf("beta"), urlOf("gamma")]);
    expect(main.state.commits).toHaveLength(4);
  });

  it("carries several deferred batches into one commit and reports the natural batch", async () => {
    main.state.feed = [item("beta", 50 * MINUTE), item("alpha", -30 * MINUTE)];
    // +1h (the feed's batch) and +1h50m are both deferred.
    expect((await main.runAt(HOUR)).changed).toBe(false);
    expect((await main.runAt(HOUR + 50 * MINUTE)).changed).toBe(false);

    expect((await main.runAt(3 * HOUR + 5 * MINUTE)).changed).toBe(true);
    expect(main.urls()).toEqual([urlOf("alpha"), urlOf("beta")]);
    const { health } = main.index();
    expect(health.batchIndex).toBe(sourceBatchIndexAt(T0 + 3 * HOUR + 5 * MINUTE) + 1);
    const perBatch = (batch: number) =>
      rotation.filter((_, position) => position % SOURCE_BATCHES === batch).length;
    expect(health.sourcesAttempted).toBe(
      [1, 2, 3].reduce((total, hours) => total + perBatch(sourceBatchIndexAt(T0 + hours * HOUR)), 0),
    );
  });
});

// ---------------------------------------------------------------------------
// LL-508: summary jobs go out every hour, but only a committing run keeps the
// summaries it reads back from KV. On 2026-12-24 each run read back 35 at most,
// so the finished ones piled up unread and their jobs were sent again.
// ---------------------------------------------------------------------------

const SUMMARY_JOBS_PER_RUN = 35;
const FINISHED_SUMMARY = {
  titleJa: "開発者向けの変更点のお知らせ",
  summaryJa: "エージェント開発者に影響する変更点と、既存アプリの移行で確認すべき事項を整理した告知です。",
  summaryEn: "An overview of what changes for people who build agents and what to verify before upgrading.",
};

// The shared allowance is 65 until the end of 2026-12-29 JST and 35 after it
// (worker/src/enrichment-cap.ts). These tests say which one they mean.
const AFTER_BACKLOG_DRAIN_MS = Date.parse("2026-12-30T00:01:00+09:00");
const DURING_BACKLOG_DRAIN_MS = Date.parse("2026-12-27T12:00:00+09:00");

/** The caps scripts/run-publisher.ts hands to the harness in production. */
async function productionCaps(nowMs = AFTER_BACKLOG_DRAIN_MS): Promise<Partial<PublisherEnv>> {
  let env: PublisherEnv | undefined;
  await runPublisherCli(
    ["--dry-run"],
    {
      GITHUB_ACTIONS: "true",
      GITHUB_REF: "refs/heads/main",
      GITHUB_REPOSITORY: "Studio344/tech-dashboard",
      GITHUB_TOKEN: "test-token",
    },
    {
      runHarness: async (publisherEnv: PublisherEnv) => {
        env = publisherEnv;
        return { changed: false, stats: {} };
      },
      verifyBridgeContract: async () => undefined,
      nowMs: () => nowMs,
    },
  );
  const {
    ENQUEUE_MAX_NEW, KV_LOOKUP_CAP, ENRICHMENT_ENQUEUE_MAX_TOTAL,
    ENABLE_BODY_QUEUE, BODY_ENQUEUE_MAX_NEW, BODY_LOOKUP_CAP,
  } = env!;
  return {
    ENQUEUE_MAX_NEW, KV_LOOKUP_CAP, ENRICHMENT_ENQUEUE_MAX_TOTAL,
    ENABLE_BODY_QUEUE, BODY_ENQUEUE_MAX_NEW, BODY_LOOKUP_CAP,
  };
}

describe("finished summaries reach main with the next data commit", () => {
  const WORDS = ["amber", "birch", "cedar", "delta", "ember", "fjord", "grove", "heron", "iris", "jade"];
  // More than one run may enqueue, within what one source may hold live.
  const burst = Array.from({ length: 45 }, (_, i) =>
    item(`${WORDS[i % 10]}-${WORDS[Math.floor(i / 10)]}-toolkit`, -(i + 1) * MINUTE));
  let main: ReturnType<typeof createMain>;
  let finished: Map<string, CacheEntry>;
  let bodyJobsSent: number;

  beforeEach(async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const caps = await productionCaps();
    vi.useFakeTimers({ toFake: ["Date"] });
    finished = new Map();
    bodyJobsSent = 0;
    main = createMain({
      ...caps,
      SUMMARY_CACHE: {
        get: async (key: string) => finished.get(key) ?? null,
        put: async () => undefined,
      } as PublisherEnv["SUMMARY_CACHE"],
      BODY_QUEUE: {
        sendBatch: async (messages: unknown[]) => { bodyJobsSent += messages.length; },
      } as PublisherEnv["BODY_QUEUE"],
    });
    main.state.feed = burst;
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  /** One Publisher run; the summarizer then finishes all of its jobs before the next run. */
  async function runAndSummarize(offsetMs: number) {
    const sentBefore = main.state.summaryJobs.length;
    const bodyJobsBefore = bodyJobsSent;
    const { changed } = await main.runAt(offsetMs);
    const jobs = main.state.summaryJobs.slice(sentBefore).flat();
    const keys = await Promise.all(jobs.map(cacheKeyForUrl));
    const alreadyFinished = jobs.filter((_, i) => finished.has(keys[i]!));
    for (const key of keys) {
      finished.set(key, {
        ...FINISHED_SUMMARY,
        bodyJa: "",
        bodyEn: "",
        importance: 2,
        extraTags: [],
        model: "test-model",
        cachedAt: new Date().toISOString(),
        publisherContractFingerprint: DEPLOYED_PUBLISHER_FINGERPRINT,
      });
    }
    return { changed, jobs, alreadyFinished, bodyJobs: bodyJobsSent - bodyJobsBefore };
  }

  const mergedCount = () =>
    main.index().entries.filter(({ summaryJa }) => summaryJa === FINISHED_SUMMARY.summaryJa).length;

  it("looks up at least what the hourly jobs can finish between two commits", async () => {
    const caps = await productionCaps();
    const jobsPerRun = Number(caps.ENQUEUE_MAX_NEW);
    const finishedBetweenCommits = jobsPerRun * (DATA_COMMIT_QUIET_INTERVAL_MS / HOUR);
    // Entries without a summary share the window, up to where Worker Health fails.
    const tolerableBacklog = 2 * jobsPerRun;
    expect(Number(caps.KV_LOOKUP_CAP)).toBeGreaterThanOrEqual(finishedBetweenCommits + tolerableBacklog);
  });

  it("merges every summary finished since the last commit, not one lookup window of them", async () => {
    const first = await runAndSummarize(0);
    expect(first.changed).toBe(true);
    expect(first.jobs).toHaveLength(SUMMARY_JOBS_PER_RUN);
    // The fields Worker Health judges, written by the Publisher itself.
    expect(main.index().health).toMatchObject({
      summaryQueueBacklog: burst.length,
      kvLookupCount: burst.length,
      kvLookupCap: 300,
    });

    // Deferred: sends the rest of the jobs, but what it read back does not reach main.
    expect((await runAndSummarize(HOUR)).changed).toBe(false);
    expect(finished.size).toBe(burst.length);
    expect(mergedCount()).toBe(0);

    expect((await runAndSummarize(3 * HOUR)).changed).toBe(true);
    expect(mergedCount()).toBe(burst.length);
    expect(main.index().health.summaryQueueBacklog).toBe(0);
  });

  // docs/09-editorial-quality-plan.md 5.3: stage 3 starts as a shadow. The
  // Publisher lists the bundles and still writes every entry, unmerged.
  it("reports event bundles in health as a shadow and merges no entry", async () => {
    expect((await runAndSummarize(0)).changed).toBe(true);
    const report = (main.index().health as unknown as {
      eventBundles: { stage: string; compared: number; bundles: number; surplusEntries: number; listed: unknown[] };
    }).eventBundles;
    expect(report.stage).toBe("shadow");
    expect(report.compared).toBeGreaterThanOrEqual(0);
    expect(report.listed).toHaveLength(Math.min(report.bundles, 20));
    expect(main.index().entries).toHaveLength(burst.length);
    expect(main.index().entries.every((entry) => !("clusterId" in entry))).toBe(true);
  });

  // docs/09-editorial-quality-plan.md 4.2: the summary gate lives in the Web
  // listings. The Publisher measures it and still writes every entry.
  it("reports what a summary gate would hold while still publishing every entry", async () => {
    interface Bucket { total: number; summaryReady: number; bodyReady: number; imageReady: number; complete: number }
    const readiness = () => (main.index().health as unknown as {
      editorialReadiness: {
        stage: string;
        all: Bucket;
        newEntries: Bucket;
        gateShadow: {
          heldNewEntries: number;
          heldNewEntriesWithoutGrounding: number;
          publishedWithoutSummary: number;
          publishedWithoutSummaryAndGrounding: number;
        };
        summaryJaMedianChars: number | null;
      };
    }).editorialReadiness;

    expect((await runAndSummarize(0)).changed).toBe(true);
    // The Publisher holds nothing back: entries without a summary are on main
    // exactly as before, so the queue and the KV read-back keep working.
    expect(main.index().entries).toHaveLength(burst.length);
    expect(mergedCount()).toBe(0);
    expect(readiness()).toMatchObject({
      stage: "summary-gate",
      all: { total: burst.length, summaryReady: 0, bodyReady: 0, complete: 0 },
      newEntries: { total: burst.length, summaryReady: 0 },
      gateShadow: {
        heldNewEntries: burst.length,
        heldNewEntriesWithoutGrounding: 0,
        publishedWithoutSummary: 0,
        publishedWithoutSummaryAndGrounding: 0,
      },
      summaryJaMedianChars: null,
    });
    // The committed index says which image rule `complete` follows and keeps
    // the real-image count next to the cover-card count (plan 4.1.1).
    const published = main.index().health as unknown as {
      editorialReadiness: {
        completeImageBasis: string;
        all: Bucket & { coverCardReady: number; imageOrCoverReady: number; completeWithRealImage: number };
      };
    };
    expect(published.editorialReadiness.completeImageBasis).toBe("image-or-cover-card");
    const all = published.editorialReadiness.all;
    const stored = main.index().entries as unknown as Array<{ image?: { src?: string } }>;
    expect(all.imageReady).toBe(stored.filter((entry) => Boolean(entry.image?.src?.trim())).length);
    expect(all.coverCardReady).toBe(burst.length - all.imageReady);
    expect(all.imageOrCoverReady).toBe(burst.length);
    expect(all.completeWithRealImage).toBe(0);

    expect((await runAndSummarize(HOUR)).changed).toBe(false);
    expect((await runAndSummarize(3 * HOUR)).changed).toBe(true);
    expect(mergedCount()).toBe(burst.length);
    expect(readiness()).toMatchObject({
      stage: "summary-gate",
      all: { total: burst.length, summaryReady: burst.length },
      // Every entry was already on main, so the gate has nothing new to hold.
      newEntries: { total: 0, summaryReady: 0 },
      gateShadow: {
        heldNewEntries: 0,
        heldNewEntriesWithoutGrounding: 0,
        publishedWithoutSummary: 0,
        publishedWithoutSummaryAndGrounding: 0,
      },
      summaryJaMedianChars: FINISHED_SUMMARY.summaryJa.length,
    });
  });

  it("never sends a job for a summary that is already finished", async () => {
    const jobsPerRun: number[] = [];
    for (const hours of [0, 1, 2, 3, 4]) {
      const { jobs, alreadyFinished } = await runAndSummarize(hours * HOUR);
      expect(alreadyFinished).toEqual([]);
      jobsPerRun.push(jobs.length);
    }
    expect(jobsPerRun).toEqual([SUMMARY_JOBS_PER_RUN, burst.length - SUMMARY_JOBS_PER_RUN, 0, 0, 0]);
  });

  it("spends at most 53 summary jobs' worth per run, a body counting as six", async () => {
    expect(main.env.ENRICHMENT_ENQUEUE_MAX_TOTAL).toBe("53");
    const sent: Array<{ summaries: number; bodies: number }> = [];
    for (const hours of [0, 1, 3]) {
      const { jobs, bodyJobs } = await runAndSummarize(hours * HOUR);
      sent.push({ summaries: jobs.length, bodies: bodyJobs });
    }
    // Summary jobs first; the bodies get (53 - summaries) / 6.
    expect(sent).toEqual([
      { summaries: 35, bodies: 0 },
      { summaries: 10, bodies: 7 },
      { summaries: 0, bodies: 8 },
    ]);
    for (const run of sent) expect(run.summaries + 6 * run.bodies).toBeLessThanOrEqual(53);
  });

  it("spends at most 65 summary jobs' worth per run while the larger allowance lasts", async () => {
    Object.assign(main.env, await productionCaps(DURING_BACKLOG_DRAIN_MS));
    expect(main.env.ENRICHMENT_ENQUEUE_MAX_TOTAL).toBe("65");
    const sent: Array<{ summaries: number; bodies: number }> = [];
    for (const hours of [0, 1, 3]) {
      const { jobs, bodyJobs } = await runAndSummarize(hours * HOUR);
      sent.push({ summaries: jobs.length, bodies: bodyJobs });
    }
    // Summary jobs first, as at 53; the bodies get (65 - summaries) / 6.
    expect(sent).toEqual([
      { summaries: 35, bodies: 0 },
      { summaries: 10, bodies: 9 },
      { summaries: 0, bodies: 10 },
    ]);
    expect(main.index().health).toMatchObject({ enrichmentEnqueueCap: 65 });
  });

  it("records how many articles wait and how many bodies it merged, one sample per commit", async () => {
    for (const hours of [0, 1, 3]) await runAndSummarize(hours * HOUR);
    const { health } = main.index();
    const trend = health.bodyBacklogTrend as Array<{ at: string; backlog: number; merged: number }>;
    expect(trend.length).toBeGreaterThanOrEqual(2);
    expect(trend.at(-1)).toEqual({
      at: health.lastRunAt,
      backlog: health.bodyBacklog,
      merged: health.bodyMerged,
    });
    expect(trend.map(({ at }) => at)).toEqual([...trend.map(({ at }) => at)].sort());
  });

  it("stops the run when a lookup fails, instead of sending the jobs again", async () => {
    await runAndSummarize(0);
    const batchesBefore = main.state.summaryJobs.length;
    vi.spyOn(finished, "get").mockImplementation((key) => {
      if (key.startsWith("s:")) throw new Error("bridge kv get failed: 503");
      return undefined;
    });
    await expect(main.runAt(HOUR)).rejects.toThrow("bridge kv get failed: 503");
    expect(main.state.summaryJobs).toHaveLength(batchesBefore);
  });
});
