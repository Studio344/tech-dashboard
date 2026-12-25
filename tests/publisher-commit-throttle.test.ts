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
import { cacheKeyForUrl } from "../worker/src/kv-cache.ts";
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

function createMain() {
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
    health: { lastRunAt: string; batchIndex: number; sourcesAttempted: number };
    entries: Array<{ url: string; sourceId: string }>;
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
      ENRICHMENT_ENQUEUE_MAX_TOTAL: "4",
      BODY_ENQUEUE_MAX_NEW: "4",
    });
    main.state.feed = [item("gamma", 52 * MINUTE), item("beta", 50 * MINUTE), item("alpha", -30 * MINUTE)];
    const at = new Date(T0 + 55 * MINUTE).toISOString();
    main.state.kv.set("summarizer.issue.v1", {
      recentFailures: ["alpha", "beta"].map((slug) => ({ url: urlOf(slug), status: "rejected", at })),
    });
    await main.runAt(HOUR);
    // Of four slots one sends "gamma" and two stay reserved.
    expect(main.state.heartbeats.at(-1)!.bodyEnqueueCap).toBe(1);
  });

  it.each([
    { name: "the other summaries are stored", stored: ["beta", "alpha"] },
    { name: "the cooling ones were stored after all", stored: ["epsilon", "delta", "gamma"] },
    { name: "every summary is stored", stored: ["epsilon", "delta", "gamma", "beta", "alpha"] },
  ])("opens as many body slots with a cooldown as without one when $name", async ({ stored }) => {
    Object.assign(main.env, {
      ENABLE_BODY_QUEUE: "1",
      BODY_QUEUE: { sendBatch: async () => {} },
      KV_LOOKUP_CAP: "2",
      ENRICHMENT_ENQUEUE_MAX_TOTAL: "9",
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
