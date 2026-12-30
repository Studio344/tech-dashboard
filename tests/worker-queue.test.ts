import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import type { NormalizedEntry } from "../harness/types.ts";
import {
  cacheEntryMatchesPublisherContract,
  cacheKeyForUrl,
  cacheMetadataMatchesPublisherContract,
  type CacheEntry,
  getCacheEntries,
  UNVERSIONED_JOB_FINGERPRINT,
} from "../worker/src/kv-cache.ts";
import type { KeyValueBinding } from "../worker/src/runtime-bindings.ts";
import { evaluateHarnessHealth, recentRetryCooldownUrls } from "../worker/src/index.ts";
import {
  buildSummaryQueueTelemetry,
  needsGeneratedContent,
  isSummaryFromOtherContract,
  isUsableSummaryCacheEntry,
  orderSummaryCandidates,
  roundRobinStart,
  selectSummaryJobBatch,
  selectSummaryJobs,
  selectSummaryLookupEntries,
} from "../worker/src/summary-queue.ts";
import summarizerWorker, {
  buildRecoveryPrompt,
  describeSummaryRejection,
  isCompleteCacheEntry,
  isSummaryComplete,
} from "../worker-summarizer/src/index.ts";

const baseEntry: NormalizedEntry = {
  id: "entry-1",
  source: "arxiv-cs-ai",
  sourceType: "paper",
  url: "https://example.com/paper",
  title: "Example Paper",
  titleJa: "",
  titleEn: "Example Paper",
  summaryJa: "このエントリは arxiv-cs-ai から収集した research 領域の最新アップデートです。",
  summaryEn: "AI summary not yet available.",
  contentSnippet:
    "The paper evaluates a new agent planning method across several benchmark environments and reports reliability improvements.",
  bodyJa: "このエントリは arxiv-cs-ai から収集した research 領域の最新アップデートです。",
  bodyEn: "This long-form note is completed from the existing summary and collection metadata.",
  lang: "en",
  publishedAt: "2026-05-23T00:00:00.000Z",
  collectedAt: "2026-05-23T01:00:00.000Z",
  tags: ["ai"],
  category: "research",
  importance: 1,
};

const realCache: CacheEntry = {
  titleJa: "Example Paper",
  summaryJa: "実 AI 要約です。",
  summaryEn: "Real AI summary.",
  bodyJa: "実 AI 本文です。",
  bodyEn: "Real AI body.",
  importance: 2,
  extraTags: [],
  model: "claude-sonnet-4.6",
  cachedAt: "2026-05-23T01:30:00.000Z",
};

// Summary-only KV entry: the queue summarizer (LL-106) writes real bilingual
// summaries but EMPTY bodies on purpose. These must count as a real cache hit
// so the entry is not re-enqueued forever (LL-107).
const summaryOnlyCache: CacheEntry = {
  titleJa: "要約のみキャッシュ",
  summaryJa: "実 AI 日本語要約 (本文なし)。",
  summaryEn: "Real AI summary with no long-form body.",
  bodyJa: "",
  bodyEn: "",
  importance: 2,
  extraTags: [],
  model: "claude-sonnet-4.6",
  cachedAt: "2026-06-21T00:08:00.000Z",
};

describe("summary publisher contract compatibility", () => {
  const current = `sha256:${"a".repeat(64)}`;
  const previous = `sha256:${"b".repeat(64)}`;

  it("keeps legacy summary text compatibility but requires exact metadata provenance", () => {
    expect(cacheEntryMatchesPublisherContract(summaryOnlyCache, current)).toBe(true);
    expect(cacheMetadataMatchesPublisherContract(summaryOnlyCache, current)).toBe(false);
    expect(
      cacheEntryMatchesPublisherContract(
        { ...summaryOnlyCache, publisherContractFingerprint: current },
        current,
      ),
    ).toBe(true);
    expect(
      cacheMetadataMatchesPublisherContract(
        { ...summaryOnlyCache, publisherContractFingerprint: current },
        current,
      ),
    ).toBe(true);
    expect(
      cacheEntryMatchesPublisherContract(
        { ...summaryOnlyCache, publisherContractFingerprint: previous },
        current,
      ),
    ).toBe(false);
  });
});

const contaminatedCache: CacheEntry = {
  ...summaryOnlyCache,
  summaryEn:
    "Left some junk in the readme and forgot to remove oopsies Release Notes: N/A or Added/Fixed/Improved",
};

/** A Claude Messages API response as the Anthropic SDK reads it from fetch. */
function anthropicMessage(text: string): Response {
  return Response.json({
    id: "msg_test",
    type: "message",
    role: "assistant",
    model: "claude-opus-5-5",
    content: text ? [{ type: "text", text, citations: null }] : [],
    stop_reason: "end_turn",
    stop_sequence: null,
    usage: { input_tokens: 1, output_tokens: 1 },
  });
}

function mockKv(json: unknown = null): KVNamespace {
  return {
    get: vi.fn(async () => json),
    put: vi.fn(async () => undefined),
    delete: vi.fn(async () => undefined),
  } as unknown as KVNamespace;
}

describe("worker summary queue selection", () => {
  it("deterministic fallback entries are treated as needing generated content", () => {
    expect(needsGeneratedContent(baseEntry)).toBe(true);
  });

  it("does not enqueue entries that were not looked up because they already have real content", () => {
    const jobs = selectSummaryJobs([baseEntry], new Map(), new Set(), 30);
    expect(jobs).toEqual([]);
  });

  it("enqueues looked-up fallback entries with KV miss", () => {
    const jobs = selectSummaryJobs([baseEntry], new Map(), new Set([baseEntry.url]), 30);
    expect(jobs).toHaveLength(1);
    expect(jobs[0]!.url).toBe(baseEntry.url);
    expect(jobs[0]!.entry.summaryEn).toBe(baseEntry.summaryEn);
    expect(jobs[0]!.entry.contentSnippet).toBe(baseEntry.contentSnippet);
    expect(jobs[0]!.entry.tags).toEqual(baseEntry.tags);
  });

  it("enqueues known fallback entries even when they were skipped by KV lookup cap", () => {
    const jobs = selectSummaryJobs(
      [baseEntry],
      new Map(),
      new Set(),
      30,
      new Set([baseEntry.url]),
    );
    expect(jobs).toHaveLength(1);
    expect(jobs[0]!.url).toBe(baseEntry.url);
  });

  it("does not enqueue sparse title-only input without sufficient source grounding", () => {
    const sparse = {
      ...baseEntry,
      title: "Cursor Start",
      titleEn: "Cursor Start",
      contentSnippet: "",
    };
    const jobs = selectSummaryJobs(
      [sparse],
      new Map(),
      new Set([sparse.url]),
      30,
    );
    expect(jobs).toEqual([]);
  });

  it("skips entries with a complete non-fallback cache hit", () => {
    const jobs = selectSummaryJobs(
      [baseEntry],
      new Map([[baseEntry.url, realCache]]),
      new Set([baseEntry.url]),
      30,
    );
    expect(jobs).toEqual([]);
  });

  it("treats a summary-only cache hit (no body) as real and does not re-enqueue (LL-107)", () => {
    const jobs = selectSummaryJobs(
      [baseEntry],
      new Map([[baseEntry.url, summaryOnlyCache]]),
      new Set([baseEntry.url]),
      30,
    );
    expect(jobs).toEqual([]);
  });

  it("re-enqueues an explicitly stale cache and versions the replacement job", () => {
    const currentFingerprint = `sha256:${"a".repeat(64)}`;
    const staleCache = {
      ...summaryOnlyCache,
      publisherContractFingerprint: `sha256:${"b".repeat(64)}`,
    };
    const jobs = selectSummaryJobs(
      [baseEntry],
      new Map([[baseEntry.url, staleCache]]),
      new Set([baseEntry.url]),
      30,
      new Set(),
      { publisherContractFingerprint: currentFingerprint },
    );

    expect(jobs).toHaveLength(1);
    expect(jobs[0]?.publisherContractFingerprint).toBe(currentFingerprint);
  });

  it("enqueues a contaminated entry and does not accept a contaminated KV cache hit", () => {
    const contaminatedEntry = {
      ...baseEntry,
      summaryJa: "編集予測の品質計測を改善した。",
      summaryEn: contaminatedCache.summaryEn,
    };
    expect(needsGeneratedContent(contaminatedEntry)).toBe(true);
    const jobs = selectSummaryJobs(
      [contaminatedEntry],
      new Map([[contaminatedEntry.url, contaminatedCache]]),
      new Set([contaminatedEntry.url]),
      30,
    );
    expect(jobs.map((job) => job.url)).toEqual([contaminatedEntry.url]);
    expect(isSummaryComplete(contaminatedCache, baseEntry)).toBe(false);
  });

  it("tells a summary that another publisher contract wrote from one that is unusable in itself", () => {
    const current = `sha256:${"a".repeat(64)}`;
    const previous = `sha256:${"b".repeat(64)}`;
    const entry = {
      ...baseEntry,
      source: "openai-news",
      sourceType: "blog" as const,
      url: "https://openai.com/news/alpha/",
      title: "OpenAI announces alpha for developers",
      titleJa: "",
      titleEn: "OpenAI announces alpha for developers",
      contentSnippet:
        "OpenAI describes alpha, a release for developers building agents with the API, including new model capabilities, pricing details and migration guidance for existing applications.",
    };
    const stored = {
      ...summaryOnlyCache,
      titleJa: "開発者向けalphaの発表",
      summaryJa: "開発者がAPIでエージェントを作るための新しいリリースで、移行手順も示された。",
      summaryEn: "A new API release helps teams build agents and explains how to migrate.",
    };
    expect(isUsableSummaryCacheEntry({ ...stored, publisherContractFingerprint: current }, entry, current)).toBe(true);
    expect(isSummaryFromOtherContract({ ...stored, publisherContractFingerprint: current }, entry, current)).toBe(false);

    // Good text, written under the previous contract: not merged, and counted.
    expect(isUsableSummaryCacheEntry({ ...stored, publisherContractFingerprint: previous }, entry, current)).toBe(false);
    expect(isSummaryFromOtherContract({ ...stored, publisherContractFingerprint: previous }, entry, current)).toBe(true);

    // An entry from before fingerprints were stored is still accepted, so it is not stale.
    expect(isSummaryFromOtherContract(stored, entry, current)).toBe(false);
    // Text that would be turned down under any contract is not counted as a release cost.
    expect(
      isSummaryFromOtherContract(
        { ...stored, model: "deterministic-fallback", publisherContractFingerprint: previous },
        entry,
        current,
      ),
    ).toBe(false);
    expect(isSummaryFromOtherContract(undefined, entry, current)).toBe(false);
    expect(isSummaryFromOtherContract({ ...stored, publisherContractFingerprint: previous }, entry, undefined)).toBe(false);
  });

  it("does not accept a materially contradictory summary cache hit", () => {
    const cursor = {
      ...baseEntry,
      source: "cursor-changelog",
      sourceType: "changelog" as const,
      url: "https://cursor.com/changelog/cursor-start",
      title: "Cursor Start",
      titleJa: "Cursor Start",
      titleEn: "Cursor Start",
      contentSnippet:
        "Cursor Start is a new ₹649 monthly plan for developers in India with local pricing and UPI.",
    };
    const badCache = {
      ...summaryOnlyCache,
      titleJa: "Cursor Start",
      summaryJa: "Cursor Startはプロジェクト初期化を支援する新機能だ。",
      summaryEn:
        "Cursor Start is a project initialization and onboarding feature.",
    };

    expect(isUsableSummaryCacheEntry(badCache, cursor)).toBe(false);
    expect(
      selectSummaryJobs(
        [cursor],
        new Map([[cursor.url, badCache]]),
        new Set([cursor.url]),
        30,
      ),
    ).toHaveLength(1);
  });

  it("needsGeneratedContent is summary-only: real summary + deterministic body is complete (LL-107)", () => {
    const realSummaryDeterministicBody: NormalizedEntry = {
      ...baseEntry,
      summaryJa: "実 AI 日本語要約です。",
      summaryEn: "Real English summary.",
      // Body stays deterministic (R-012) and must NOT keep the entry in the
      // enqueue pool now that the summarizer is summary-only (LL-107).
      bodyJa: "このエントリは arxiv-cs-ai から収集した research 領域の最新アップデートです。",
      bodyEn:
        "This long-form note is completed from the existing summary and collection metadata.",
    };
    expect(needsGeneratedContent(realSummaryDeterministicBody)).toBe(false);
  });

  it("prioritizes the newest entry, then round-robins the backlog (LL-074 + LL-076)", () => {
    // Distinct publishedAt so "newest" is meaningful: paper-0 newest .. paper-9 oldest.
    const entries = Array.from({ length: 10 }, (_, i) => ({
      ...baseEntry,
      id: `entry-${i}`,
      url: `https://example.com/paper-${i}`,
      publishedAt: new Date(Date.UTC(2026, 4, 23) - i * 3_600_000).toISOString(),
    }));
    const lookedUp = new Set(entries.map((entry) => entry.url));

    const first = selectSummaryJobBatch(entries, new Map(), lookedUp, 3, new Set(), { nowMs: 0 });
    const second = selectSummaryJobBatch(entries, new Map(), lookedUp, 3, new Set(), { nowMs: 3_600_000 });
    const fourth = selectSummaryJobBatch(entries, new Map(), lookedUp, 3, new Set(), { nowMs: 3 * 3_600_000 });

    // The newest un-summarized entry is always queued first so fresh articles
    // get a real summary fast (cap 3 -> floor(3/2)=1 reserved recent slot).
    expect(first.jobs[0]!.url).toBe("https://example.com/paper-0");
    expect(second.jobs[0]!.url).toBe("https://example.com/paper-0");
    expect(fourth.jobs[0]!.url).toBe("https://example.com/paper-0");

    expect(first.eligibleCount).toBe(10);
    expect(first.drainEstimateHours).toBe(4);

    // The remaining slots are a fair round-robin window that advances each hour
    // so the older backlog still drains predictably (no starvation).
    expect(first.jobs.map((j) => j.url)).toEqual([
      "https://example.com/paper-0",
      "https://example.com/paper-1",
      "https://example.com/paper-2",
    ]);
    expect(second.jobs.map((j) => j.url)).toEqual([
      "https://example.com/paper-0",
      "https://example.com/paper-3",
      "https://example.com/paper-4",
    ]);
    expect(fourth.jobs.map((j) => j.url)).toEqual([
      "https://example.com/paper-0",
      "https://example.com/paper-9",
      "https://example.com/paper-1",
    ]);

    // No duplicates within a batch.
    for (const batch of [first, second, fourth]) {
      expect(new Set(batch.jobs.map((j) => j.url)).size).toBe(batch.jobs.length);
    }
  });

  it("does not persist 7 actual sends against a later 6-candidate snapshot", () => {
    const entries = Array.from({ length: 7 }, (_, index) => ({
      ...baseEntry,
      id: `snapshot-${index}`,
      url: `https://example.com/snapshot-${index}`,
    }));
    const lookedUp = new Set(entries.map((entry) => entry.url));
    const sentBatch = selectSummaryJobBatch(entries, new Map(), lookedUp, 7, new Set(), {
      nowMs: 0,
    });
    const finalBatch = selectSummaryJobBatch(
      entries.slice(0, 6),
      new Map(),
      new Set(entries.slice(0, 6).map((entry) => entry.url)),
      7,
      new Set(),
      { nowMs: 0 },
    );
    expect(buildSummaryQueueTelemetry(sentBatch, 7, true)).toMatchObject({
      summaryQueueSnapshotStage: "final-entries",
      enqueueCandidates: 7,
      summaryQueueBacklog: 7,
      summaryQueueEnqueued: 7,
    });
    expect(() => buildSummaryQueueTelemetry(finalBatch, 7, true)).toThrow(
      /enqueued=7 candidates=6 backlog=6 stage=final-entries/,
    );
  });

  it("selects, sends, and persists one final-entry summary Queue batch", () => {
    const source = readFileSync(
      new URL("../worker/src/index.ts", import.meta.url),
      "utf8",
    );

    expect(source).not.toContain("prePublishQueueBatch");
    expect(source).not.toContain("maybeEnqueueSummaryJobs");
    expect(source).toContain(
      "const summaryEnqueued = await enqueueSummaryJobBatch(env, summaryQueueBatch)",
    );
    expect(source).toContain(
      "const summaryQueueTelemetry = buildSummaryQueueTelemetry(",
    );
    expect(source).toContain("...summaryQueueTelemetry");
  });

  it("prioritizes evergreen (Knowledge) entries ahead of the news backlog (LL-098)", () => {
    // 8 news entries + 2 evergreen entries scattered in the list. With cap 3,
    // the evergreen entries must always be picked first regardless of the
    // hourly round-robin offset, so Knowledge sources surface fast.
    const entries = [
      ...Array.from({ length: 8 }, (_, i) => ({
        ...baseEntry,
        id: `news-${i}`,
        url: `https://example.com/news-${i}`,
      })),
      { ...baseEntry, id: "ev-0", url: "https://example.com/evergreen-0", evergreen: true },
      { ...baseEntry, id: "ev-1", url: "https://example.com/evergreen-1", evergreen: true },
    ];
    const lookedUp = new Set(entries.map((entry) => entry.url));

    for (const nowMs of [0, 3_600_000, 5 * 3_600_000]) {
      const batch = selectSummaryJobBatch(entries, new Map(), lookedUp, 3, new Set(), { nowMs });
      const urls = batch.jobs.map((job) => job.url);
      // Both evergreen entries always come first.
      expect(urls.slice(0, 2)).toEqual([
        "https://example.com/evergreen-0",
        "https://example.com/evergreen-1",
      ]);
      // The remaining slot is a news entry (fills from the round-robin window).
      expect(urls).toHaveLength(3);
      expect(urls[2]).toMatch(/\/news-\d+$/);
      // No duplicates.
      expect(new Set(urls).size).toBe(3);
    }
  });

  it("queues the newest eligible entry even when it is last in the input (LL-074)", () => {
    // Older entries first, newest LAST, to prove the recency slot sorts by
    // publishedAt rather than relying on input order.
    const entries = [
      ...Array.from({ length: 6 }, (_, i) => ({
        ...baseEntry,
        id: `old-${i}`,
        url: `https://example.com/old-${i}`,
        publishedAt: new Date(Date.UTC(2026, 0, 1) + i * 86_400_000).toISOString(),
      })),
      {
        ...baseEntry,
        id: "fresh",
        url: "https://example.com/fresh",
        publishedAt: new Date(Date.UTC(2026, 5, 1)).toISOString(),
      },
    ];
    const lookedUp = new Set(entries.map((entry) => entry.url));
    // cap 4 -> floor(4/2)=2 recent slots; the freshest URL must be queued first.
    const batch = selectSummaryJobBatch(entries, new Map(), lookedUp, 4, new Set(), { nowMs: 0 });
    expect(batch.jobs[0]!.url).toBe("https://example.com/fresh");
    expect(batch.jobs).toHaveLength(4);
    expect(new Set(batch.jobs.map((j) => j.url)).size).toBe(4);
  });

  it("skips recently failing summary URLs while keeping other jobs moving", () => {
    const entries = Array.from({ length: 4 }, (_, i) => ({
      ...baseEntry,
      id: `entry-${i}`,
      url: `https://example.com/paper-${i}`,
    }));
    const lookedUp = new Set(entries.map((entry) => entry.url));

    const batch = selectSummaryJobBatch(entries, new Map(), lookedUp, 3, new Set(), {
      nowMs: 0,
      skipUrls: new Set(["https://example.com/paper-1"]),
    });

    expect(batch.cooldownCount).toBe(1);
    expect(batch.eligibleCount).toBe(3);
    expect(batch.jobs.map((job) => job.url)).toEqual([
      "https://example.com/paper-0",
      "https://example.com/paper-2",
      "https://example.com/paper-3",
    ]);
  });

  it("keeps lookup and all-miss enqueue URL order symmetric", () => {
    const entries = [
      ...Array.from({ length: 8 }, (_, i) => ({
        ...baseEntry,
        id: `news-${i}`,
        url: `https://example.com/news-${i}`,
        publishedAt: new Date(Date.UTC(2026, 5, 10) - i * 86_400_000).toISOString(),
      })),
      { ...baseEntry, id: "evergreen", url: "https://example.com/evergreen", evergreen: true },
    ];
    const nowMs = 4 * 3_600_000;
    const cap = 5;
    const lookup = selectSummaryLookupEntries(entries, cap, { nowMs });
    const lookedUp = new Set(lookup.entries.map((entry) => entry.url));
    const unchecked = new Set(
      entries.filter((entry) => !lookedUp.has(entry.url)).map((entry) => entry.url),
    );
    const enqueue = selectSummaryJobBatch(entries, new Map(), lookedUp, cap, unchecked, { nowMs });

    expect(lookup.entries.map((entry) => entry.url)).toEqual(
      enqueue.jobs.map((job) => job.url),
    );
  });

  it("applies the same cooldown exclusion to lookup and enqueue selection", () => {
    const entries = Array.from({ length: 6 }, (_, i) => ({
      ...baseEntry,
      id: `cooldown-${i}`,
      url: `https://example.com/cooldown-${i}`,
      publishedAt: new Date(Date.UTC(2026, 5, 10) - i * 86_400_000).toISOString(),
    }));
    const skipUrls = new Set(["https://example.com/cooldown-0"]);
    const nowMs = 2 * 3_600_000;
    const lookup = selectSummaryLookupEntries(entries, 4, { nowMs, skipUrls });
    const lookedUp = new Set(lookup.entries.map((entry) => entry.url));
    const unchecked = new Set(
      entries.filter((entry) => !lookedUp.has(entry.url)).map((entry) => entry.url),
    );
    const enqueue = selectSummaryJobBatch(entries, new Map(), lookedUp, 4, unchecked, {
      nowMs,
      skipUrls,
    });

    expect(lookup.entries.map((entry) => entry.url)).toEqual(
      enqueue.jobs.map((job) => job.url),
    );
    expect(lookup.entries.map((entry) => entry.url)).not.toContain(
      "https://example.com/cooldown-0",
    );
    expect(lookup.cooldownCount).toBe(1);
    expect(enqueue.cooldownCount).toBe(1);
  });

  it("shared ordering prioritizes evergreen, reserves recent work, and removes duplicate URLs", () => {
    const duplicate = { ...baseEntry, id: "duplicate", url: "https://example.com/news-0" };
    const entries = [
      ...Array.from({ length: 6 }, (_, i) => ({
        ...baseEntry,
        id: `news-${i}`,
        url: `https://example.com/news-${i}`,
        publishedAt: new Date(Date.UTC(2026, 5, 10) - i * 86_400_000).toISOString(),
      })),
      duplicate,
      { ...baseEntry, id: "evergreen", url: "https://example.com/evergreen", evergreen: true },
    ];

    const ordered = orderSummaryCandidates(entries, 5, { nowMs: 0 });
    const urls = ordered.entries.map((entry) => entry.url);
    expect(urls[0]).toBe("https://example.com/evergreen");
    expect(urls[1]).toBe("https://example.com/news-0");
    expect(urls).toHaveLength(5);
    expect(new Set(urls).size).toBe(urls.length);
    expect(ordered.eligibleCount).toBe(7);
  });
});

describe("roundRobinStart (shared enqueue + KV-lookup window, LL-102)", () => {
  const H = 3_600_000;
  it("advances by a FULL cap each hour, not one item", () => {
    // 627 fallbacks, cap 80: the window must jump 80 per hour so the merge-back
    // window cycles in ~8h, not 627h. The old 1/hour bug returned hour%627.
    expect(roundRobinStart(0 * H, 627, 80)).toBe(0);
    expect(roundRobinStart(1 * H, 627, 80)).toBe(80);
    expect(roundRobinStart(2 * H, 627, 80)).toBe(160);
    // Definitely NOT the old 1/hour behaviour.
    expect(roundRobinStart(1 * H, 627, 80)).not.toBe(1);
  });
  it("wraps around the total", () => {
    expect(roundRobinStart(8 * H, 627, 80)).toBe((8 * 80) % 627); // 13
    expect(roundRobinStart(100 * H, 627, 80)).toBe((100 * 80) % 627);
  });
  it("returns 0 when the backlog fits in one window", () => {
    expect(roundRobinStart(5 * H, 40, 80)).toBe(0);
    expect(roundRobinStart(5 * H, 80, 80)).toBe(0);
  });
  it("cycles the whole backlog within ceil(total/cap) hours", () => {
    const total = 627, cap = 80;
    const covered = new Set<number>();
    const hours = Math.ceil(total / cap);
    for (let h = 0; h < hours; h++) {
      const start = roundRobinStart(h * H, total, cap);
      for (let i = 0; i < cap; i++) covered.add((start + i) % total);
    }
    // Every fallback entry is looked up at least once within ceil(627/80)=8 hours.
    expect(covered.size).toBe(total);
  });
});

describe("summary cache lookups (one bridge request per key, LL-508)", () => {
  const urls = Array.from({ length: 120 }, (_, i) => `https://example.com/lookup-${i}`);
  const kvReading = (get: (key: string) => Promise<CacheEntry | null>) =>
    ({ get, put: async () => undefined }) as KeyValueBinding;

  it("keeps 35 reads in flight at most, however many URLs it looks up", async () => {
    let reads = 0;
    let inFlight = 0;
    let peak = 0;
    await getCacheEntries(kvReading(async () => {
      reads += 1;
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 0));
      inFlight -= 1;
      return null;
    }), urls);
    expect(reads).toBe(urls.length);
    expect(peak).toBe(35);
  });

  it("files each value under its own URL and leaves misses out", async () => {
    const isStored = (i: number) => i % 3 !== 0;
    const stored = new Map<string, CacheEntry>();
    for (const [i, url] of urls.entries()) {
      if (isStored(i)) stored.set(await cacheKeyForUrl(url), { ...realCache, titleJa: url });
    }
    const found = await getCacheEntries(kvReading(async (key) => stored.get(key) ?? null), urls);
    expect([...found].map(([url, { titleJa }]) => [url, titleJa])).toEqual(
      urls.filter((_, i) => isStored(i)).map((url) => [url, url]),
    );
  });

  it("fails when any read fails: a failed read taken for a miss would send the job again", async () => {
    const failingKey = await cacheKeyForUrl(urls[80]!);
    await expect(getCacheEntries(kvReading(async (key) => {
      if (key === failingKey) throw new Error("bridge kv get failed: 503");
      return null;
    }), urls)).rejects.toThrow("bridge kv get failed: 503");
  });
});

describe("worker harness health evaluation", () => {
  const nowMs = Date.parse("2026-05-29T00:00:00.000Z");

  it("marks pre-publish heartbeats as failed when they are stuck too long", () => {
    const health = evaluateHarnessHealth(
      {
        ok: true,
        status: "pre-publish",
        lastCronAt: "2026-05-28T23:20:00.000Z",
        queueMode: "enabled",
        copilotOk: true,
        sourcesAttempted: 10,
        sourcesOk: 10,
        sourcesFailed: [],
      },
      nowMs,
    );

    expect(health.ok).toBe(false);
    expect(health.errors.join("\n")).toContain("stuck after pre-publish");
  });

  it("reports a fresh start heartbeat as an in-progress warning", () => {
    const health = evaluateHarnessHealth(
      {
        ok: true,
        status: "started",
        lastCronAt: "2026-05-28T23:55:00.000Z",
      },
      nowMs,
    );

    expect(health.ok).toBe(true);
    expect(health.status).toBe("warn");
    expect(health.warnings).toContain("cron run is still in progress");
  });

  it("marks a start heartbeat as failed when collection never progresses", () => {
    const health = evaluateHarnessHealth(
      {
        ok: true,
        status: "started",
        lastCronAt: "2026-05-28T23:49:00.000Z",
      },
      nowMs,
    );

    expect(health.ok).toBe(false);
    expect(health.status).toBe("error");
    expect(health.errors).toContain("cron appears stuck after start heartbeat (11m old)");
  });

  it("fails closed when cron is stale or the summary queue is not enabled", () => {
    const health = evaluateHarnessHealth(
      {
        ok: true,
        status: "checked",
        lastCronAt: "2026-05-28T21:00:00.000Z",
        queueMode: "disabled",
        copilotOk: true,
        sourcesAttempted: 10,
        sourcesOk: 10,
        sourcesFailed: [],
      },
      nowMs,
    );

    expect(health.ok).toBe(false);
    expect(health.errors.join("\n")).toContain("cron heartbeat is stale");
    expect(health.errors.join("\n")).toContain("summary queue is disabled");
  });

  it("keeps non-fatal collection issues as warnings", () => {
    const health = evaluateHarnessHealth(
      {
        ok: true,
        status: "published",
        lastCronAt: "2026-05-28T23:50:00.000Z",
        queueMode: "enabled",
        copilotOk: true,
        sourcesAttempted: 10,
        sourcesOk: 9,
        sourcesFailed: ["example-source"],
      },
      nowMs,
    );

    expect(health.ok).toBe(true);
    expect(health.status).toBe("warn");
    expect(health.warnings.join("\n")).toContain("source collection error");
  });
});

describe("worker summarizer health endpoint", () => {
  it("responds to /health instead of throwing a missing fetch handler error", async () => {
    const response = await summarizerWorker.fetch!(
      new Request("https://tech-dashboard-summarizer.example/health"),
      {
        SUMMARY_CACHE: mockKv(),
        ANTHROPIC_API_KEY: "sk-ant-test",
        SUMMARIZE_MODEL: "claude-opus-5-5",
        SUMMARIZE_TIMEOUT_MS: "180000",
        SUMMARIZE_MAX_TOKENS: "6000",
      },
      {} as ExecutionContext,
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      ok: true,
      role: "queue-consumer",
      model: "claude-opus-5-5",
      cacheBinding: true,
      anthropicSecretConfigured: true,
    });
  });

  it("keeps a single recent retry as a warning", async () => {
    const response = await summarizerWorker.fetch!(
      new Request("https://tech-dashboard-summarizer.example/health"),
      {
        SUMMARY_CACHE: mockKv({
          status: "retry",
          at: new Date().toISOString(),
          url: "https://example.com/failing-entry",
          error: "Error: Claude API timeout",
        }),
        ANTHROPIC_API_KEY: "sk-ant-test",
        SUMMARIZE_MODEL: "claude-opus-5-5",
      },
      {} as ExecutionContext,
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      ok: true,
      recentIssue: true,
      issueSeverity: "warn",
      issue: {
        status: "retry",
        url: "https://example.com/failing-entry",
      },
    });
  });

  it("returns 503 when the queue consumer repeats the same retry issue", async () => {
    const response = await summarizerWorker.fetch!(
      new Request("https://tech-dashboard-summarizer.example/health"),
      {
        SUMMARY_CACHE: mockKv({
          status: "retry",
          at: new Date().toISOString(),
          url: "https://example.com/failing-entry",
          repeatCount: 3,
          error: "Error: Claude API timeout",
        }),
        ANTHROPIC_API_KEY: "sk-ant-test",
        SUMMARIZE_MODEL: "claude-opus-5-5",
      },
      {} as ExecutionContext,
    );

    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toMatchObject({
      ok: false,
      recentIssue: true,
      issueSeverity: "error",
      issue: {
        status: "retry",
        url: "https://example.com/failing-entry",
        repeatCount: 3,
      },
    });
  });

  it("keeps repeated entry-specific parse failures visible without failing global health", async () => {
    const response = await summarizerWorker.fetch!(
      new Request("https://tech-dashboard-summarizer.example/health"),
      {
        SUMMARY_CACHE: mockKv({
          status: "retry",
          at: new Date().toISOString(),
          url: "https://example.com/malformed-entry",
          repeatCount: 3,
          error: "Error: incomplete summary for https://example.com/malformed-entry",
        }),
        ANTHROPIC_API_KEY: "sk-ant-test",
        SUMMARIZE_MODEL: "claude-opus-5-5",
      },
      {} as ExecutionContext,
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      ok: true,
      recentIssue: true,
      issueSeverity: "warn",
      issueScope: "entry",
      issue: {
        status: "retry",
        repeatCount: 3,
      },
    });
  });

  it("fails closed with JSON health when the cache binding is missing", async () => {
    const response = await summarizerWorker.fetch!(
      new Request("https://tech-dashboard-summarizer.example/health"),
      {
        SUMMARY_CACHE: undefined as unknown as KVNamespace,
        ANTHROPIC_API_KEY: "sk-ant-test",
        SUMMARIZE_MODEL: "claude-opus-5-5",
      },
      {} as ExecutionContext,
    );

    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toMatchObject({
      ok: false,
      cacheBinding: false,
      anthropicSecretConfigured: true,
    });
  });
});

describe("worker summarizer queue consumer", () => {
  it("resets the retry count when the same URL changes from entry to runtime failure", async () => {
    let issue: Record<string, unknown> = {
      status: "retry",
      scope: "entry",
      at: new Date().toISOString(),
      url: baseEntry.url,
      repeatCount: 3,
      error: `Error: incomplete summary for ${baseEntry.url}`,
    };
    const put = vi.fn(async (key: string, value: string) => {
      if (key === "summarizer.issue.v1") {
        issue = JSON.parse(value) as Record<string, unknown>;
      }
    });
    const kv = {
      get: vi.fn(async () => issue),
      put,
      delete: vi.fn(async () => undefined),
    } as unknown as KVNamespace;
    const ack = vi.fn();
    const retry = vi.fn();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("unavailable", { status: 500 })),
    );

    await summarizerWorker.queue!(
      {
        messages: [
          {
            body: {
              url: baseEntry.url,
              entry: {
                id: baseEntry.id,
                url: baseEntry.url,
                title: baseEntry.title,
                category: baseEntry.category,
                source: baseEntry.source,
                sourceType: baseEntry.sourceType,
                contentSnippet: baseEntry.contentSnippet,
              },
            },
            ack,
            retry,
          },
        ],
      } as unknown as MessageBatch,
      {
        SUMMARY_CACHE: kv,
        ANTHROPIC_API_KEY: "sk-ant-test",
        SUMMARIZE_MODEL: "claude-opus-5-5",
      },
      {} as ExecutionContext,
    );

    expect(ack).not.toHaveBeenCalled();
    expect(retry).toHaveBeenCalledTimes(1);
    expect(issue).toMatchObject({
      ok: true,
      status: "retry",
      scope: "runtime",
      repeatCount: 1,
    });

    vi.unstubAllGlobals();
  });

  it("generates a summary from the summary-only prompt without requesting a body (LL-106)", async () => {
    const put = vi.fn(async () => undefined);
    const del = vi.fn(async () => undefined);
    const kv = {
      get: vi.fn(async () => ({
        status: "retry",
        at: new Date().toISOString(),
        url: baseEntry.url,
      })),
      put,
      delete: del,
    } as unknown as KVNamespace;
    const ack = vi.fn();
    const retry = vi.fn();
    let requestedBody = false;
    const fingerprint = `sha256:${"c".repeat(64)}`;
    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const request = input instanceof Request ? input : new Request(input, init);
      const body = (await request.json()) as {
        messages?: Array<{ role: string; content: string }>;
      };
      const prompt = body.messages?.find((message) => message.role === "user")?.content ?? "";
      // LL-106: the queue prompt must NOT request a long bilingual body.
      if (/bodyJa|bodyEn/.test(prompt)) requestedBody = true;
      return anthropicMessage(JSON.stringify({
                titleJa: "Example Paper",
                summaryJa: "短い日本語要約です。",
                summaryEn: "A concise English summary.",
                bodyJa: "",
                bodyEn: "",
                importance: 2,
                extraTags: ["example"],
              }));
    });
    vi.stubGlobal("fetch", fetchMock);

    await summarizerWorker.queue!(
      {
        messages: [
          {
            body: {
              url: baseEntry.url,
              publisherContractFingerprint: fingerprint,
              entry: {
                id: baseEntry.id,
                url: baseEntry.url,
                title: baseEntry.title,
                category: baseEntry.category,
                source: baseEntry.source,
                sourceType: baseEntry.sourceType,
                contentSnippet: baseEntry.contentSnippet,
                summaryEn: baseEntry.summaryEn,
              },
            },
            ack,
            retry,
          },
        ],
      } as unknown as MessageBatch,
      {
        SUMMARY_CACHE: kv,
        ANTHROPIC_API_KEY: "sk-ant-test",
        SUMMARIZE_MODEL: "claude-opus-5-5",
        SUMMARIZE_TIMEOUT_MS: "180000",
        SUMMARIZE_MAX_TOKENS: "6000",
      },
      {} as ExecutionContext,
    );

    expect(requestedBody).toBe(false);
    // A single Messages API call (no recovery/field-repair chain).
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(ack).toHaveBeenCalledTimes(1);
    expect(retry).not.toHaveBeenCalled();
    expect(put).toHaveBeenCalledTimes(1);
    const written = JSON.parse(String(put.mock.calls[0]?.[1])) as CacheEntry;
    expect(written.publisherContractFingerprint).toBe(fingerprint);
    expect(del).toHaveBeenCalledWith("summarizer.issue.v1");

    vi.unstubAllGlobals();
  });

  it("marks jobs from an unversioned producer as explicitly incompatible", async () => {
    const put = vi.fn(async () => undefined);
    const kv = {
      get: vi.fn(async () => null),
      put,
      delete: vi.fn(async () => undefined),
    } as unknown as KVNamespace;
    const ack = vi.fn();
    const retry = vi.fn();
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request) => {
        return anthropicMessage(JSON.stringify({
                  titleJa: "Example Paper",
                  summaryJa: "短い日本語要約です。",
                  summaryEn: "A concise English summary.",
                  bodyJa: "",
                  bodyEn: "",
                  importance: 2,
                  extraTags: [],
                }));
      }),
    );

    await summarizerWorker.queue!(
      {
        messages: [
          {
            body: {
              url: baseEntry.url,
              entry: {
                id: baseEntry.id,
                url: baseEntry.url,
                title: baseEntry.title,
                category: baseEntry.category,
                source: baseEntry.source,
                sourceType: baseEntry.sourceType,
                contentSnippet: baseEntry.contentSnippet,
              },
            },
            ack,
            retry,
          },
        ],
      } as unknown as MessageBatch,
      {
        SUMMARY_CACHE: kv,
        ANTHROPIC_API_KEY: "sk-ant-test",
        SUMMARIZE_MODEL: "claude-opus-5-5",
      },
      {} as ExecutionContext,
    );

    const written = JSON.parse(String(put.mock.calls[0]?.[1])) as CacheEntry;
    expect(written.publisherContractFingerprint).toBe(
      UNVERSIONED_JOB_FINGERPRINT,
    );
    expect(ack).toHaveBeenCalledTimes(1);
    expect(retry).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  it("retries the same Claude model once after a transient API error", async () => {
    const put = vi.fn(async () => undefined);
    const del = vi.fn(async () => undefined);
    const kv = {
      get: vi.fn(async () => null),
      put,
      delete: del,
    } as unknown as KVNamespace;
    const ack = vi.fn();
    const retry = vi.fn();
    let chatCalls = 0;
    const fetchMock = vi.fn(async () => {
      chatCalls += 1;
      // First call: the API is briefly overloaded (the SDK runs with maxRetries 0).
      if (chatCalls === 1) {
        return Response.json(
          { type: "error", error: { type: "overloaded_error", message: "Overloaded" } },
          { status: 529 },
        );
      }
      // The second same-model attempt succeeds with a complete summary.
      return anthropicMessage(JSON.stringify({
                titleJa: "Example Paper",
                summaryJa: "短い日本語要約です。",
                summaryEn: "A concise English summary.",
                bodyJa: "日本語本文です。\\n\\n背景も含めて説明します。",
                bodyEn: "This is an English body with useful context and cautious framing.",
                importance: 2,
                extraTags: ["example"],
              }));
    });
    vi.stubGlobal("fetch", fetchMock);

    await summarizerWorker.queue!(
      {
        messages: [
          {
            body: {
              url: baseEntry.url,
              entry: {
                id: baseEntry.id,
                url: baseEntry.url,
                title: baseEntry.title,
                category: baseEntry.category,
                source: baseEntry.source,
                sourceType: baseEntry.sourceType,
                contentSnippet: baseEntry.contentSnippet,
                summaryEn: baseEntry.summaryEn,
              },
            },
            ack,
            retry,
          },
        ],
      } as unknown as MessageBatch,
      {
        SUMMARY_CACHE: kv,
        ANTHROPIC_API_KEY: "sk-ant-test",
        SUMMARIZE_MODEL: "claude-opus-5-5",
        SUMMARIZE_TIMEOUT_MS: "180000",
        SUMMARIZE_MAX_TOKENS: "6000",
      },
      {} as ExecutionContext,
    );

    expect(chatCalls).toBe(2);
    expect(put).toHaveBeenCalledTimes(1);
    expect(ack).toHaveBeenCalledTimes(1);
    expect(retry).not.toHaveBeenCalled();

    vi.unstubAllGlobals();
  });

  it("retries the summary-only prompt once when the first output is empty (LL-106)", async () => {
    const put = vi.fn(async () => undefined);
    const kv = {
      get: vi.fn(async () => null),
      put,
      delete: vi.fn(async () => undefined),
    } as unknown as KVNamespace;
    const ack = vi.fn();
    const retry = vi.fn();
    let chatCalls = 0;
    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      chatCalls += 1;
      // First chat call mirrors the reasoning-exhausted response: HTTP 200 with
      // no text content (LL-106). The retry then succeeds.
      if (chatCalls === 1) {
        return anthropicMessage("");
      }
      return anthropicMessage(JSON.stringify({
                titleJa: "Example Paper",
                summaryJa: "短い日本語要約です。",
                summaryEn: "A concise English summary.",
                bodyJa: "",
                bodyEn: "",
                importance: 2,
                extraTags: ["example"],
              }));
    });
    vi.stubGlobal("fetch", fetchMock);

    await summarizerWorker.queue!(
      {
        messages: [
          {
            body: {
              url: baseEntry.url,
              entry: {
                id: baseEntry.id,
                url: baseEntry.url,
                title: baseEntry.title,
                category: baseEntry.category,
                source: baseEntry.source,
                sourceType: baseEntry.sourceType,
                contentSnippet: baseEntry.contentSnippet,
                summaryEn: baseEntry.summaryEn,
              },
            },
            ack,
            retry,
          },
        ],
      } as unknown as MessageBatch,
      {
        SUMMARY_CACHE: kv,
        ANTHROPIC_API_KEY: "sk-ant-test",
        SUMMARIZE_MODEL: "claude-opus-5-5",
        SUMMARIZE_TIMEOUT_MS: "180000",
        SUMMARIZE_MAX_TOKENS: "6000",
      },
      {} as ExecutionContext,
    );

    expect(chatCalls).toBe(2);
    expect(ack).toHaveBeenCalledTimes(1);
    expect(retry).not.toHaveBeenCalled();
    expect(put).toHaveBeenCalledTimes(1);
    const stored = JSON.parse(String(put.mock.calls[0]?.[1] ?? "{}")) as CacheEntry;
    expect(stored.summaryJa).toBe("短い日本語要約です。");
    expect(stored.summaryEn).toBe("A concise English summary.");

    vi.unstubAllGlobals();
  });

  describe("validator rejections (2026-12-23 DLQ incident)", () => {
    const planJob = {
      url: "https://cursor.com/changelog/cursor-start",
      entry: {
        id: "plan-entry",
        url: "https://cursor.com/changelog/cursor-start",
        title: "Cursor Start",
        category: "cursor" as const,
        source: "cursor-changelog",
        sourceType: "changelog" as const,
        contentSnippet:
          "We're introducing Cursor Start, a new ₹649 monthly plan for developers in India, making daily agentic development accessible and payment easy with local pricing and UPI.",
      },
    };
    const contradicted = JSON.stringify({
      titleJa: "Cursor Start",
      summaryJa: "Cursorに新機能「Cursor Start」が追加され、プロジェクトの初期セットアップや起動フローが改善された。",
      summaryEn: "Cursor introduced Cursor Start, a feature streamlining project initialization and onboarding flows.",
      importance: 1,
      extraTags: [],
    });
    const grounded = JSON.stringify({
      titleJa: "インド向け料金プラン「Cursor Start」",
      summaryJa: "Cursorはインドの開発者向けに月額₹649のCursor Startプランを開始し、UPIと現地価格に対応した。",
      summaryEn: "Cursor launched the Cursor Start plan for developers in India at ₹649 per month with local pricing and UPI payments.",
      importance: 2,
      extraTags: [],
    });

    async function runPlanJob(answers: string[]) {
      const puts = new Map<string, unknown>();
      const kv = {
        get: vi.fn(async () => null),
        put: vi.fn(async (key: string, value: string) => {
          puts.set(key, JSON.parse(value));
        }),
        delete: vi.fn(async () => undefined),
      } as unknown as KVNamespace;
      const ack = vi.fn();
      const retry = vi.fn();
      const prompts: string[] = [];
      vi.stubGlobal(
        "fetch",
        vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
          const request = input instanceof Request ? input : new Request(input, init);
          const body = (await request.json()) as {
            messages?: Array<{ role: string; content: string }>;
          };
          prompts.push(body.messages?.find((message) => message.role === "user")?.content ?? "");
          return anthropicMessage(answers[prompts.length - 1] ?? "");
        }),
      );
      try {
        await summarizerWorker.queue!(
          { messages: [{ body: planJob, ack, retry }] } as unknown as MessageBatch,
          { SUMMARY_CACHE: kv, ANTHROPIC_API_KEY: "sk-ant-test", SUMMARIZE_MODEL: "claude-sonnet-5-5" },
          {} as ExecutionContext,
        );
      } finally {
        vi.unstubAllGlobals();
      }
      const issue = puts.get("summarizer.issue.v1") as Record<string, unknown> | undefined;
      const cacheWrites = [...puts.keys()].filter((key) => key.startsWith("s:"));
      return { ack, retry, prompts, issue, cacheWrites };
    }

    it("tells the recovery attempt what the validators rejected and stores the corrected summary", async () => {
      const result = await runPlanJob([contradicted, grounded]);

      expect(result.prompts).toHaveLength(2);
      expect(result.prompts[0]).not.toContain("rejected by the automated validator");
      expect(result.prompts[1]).toContain(result.prompts[0]);
      expect(result.prompts[1]).toContain(
        "rejected by the automated validator (commercial-plan-conflict:summaryJa, commercial-plan-conflict:summaryEn)",
      );
      expect(result.prompts[1]).toContain("The source describes a paid plan or pricing.");
      expect(result.cacheWrites).toHaveLength(1);
      expect(result.ack).toHaveBeenCalledTimes(1);
      expect(result.retry).not.toHaveBeenCalled();
    });

    it("acks a summary the validators keep rejecting instead of sending it to the DLQ, without storing it", async () => {
      const result = await runPlanJob([contradicted, contradicted]);

      expect(result.prompts).toHaveLength(2);
      expect(result.cacheWrites).toEqual([]);
      expect(result.ack).toHaveBeenCalledTimes(1);
      expect(result.retry).not.toHaveBeenCalled();
      expect(result.issue).toMatchObject({
        ok: true,
        status: "rejected",
        scope: "entry",
        url: planJob.url,
        repeatCount: 1,
        error:
          `Error: incomplete summary for ${planJob.url} (commercial-plan-conflict:summaryJa, commercial-plan-conflict:summaryEn)`,
      });
    });

    it("keeps the Queue retry for output that stays empty or unparseable", async () => {
      const result = await runPlanJob(["", "not json"]);

      expect(result.prompts).toHaveLength(2);
      expect(result.prompts[1]).toContain("was empty or was not one parseable JSON object");
      expect(result.cacheWrites).toEqual([]);
      expect(result.ack).not.toHaveBeenCalled();
      expect(result.retry).toHaveBeenCalledTimes(1);
      expect(result.issue).toMatchObject({
        status: "retry",
        scope: "entry",
        error:
          `Error: incomplete summary for ${planJob.url} (missing-titleJa, missing-summaryJa, missing-summaryEn)`,
      });
    });

    it("reports a rejected issue on /health as a warning, not an outage", async () => {
      const response = await summarizerWorker.fetch!(
        new Request("https://tech-dashboard-summarizer.example/health"),
        {
          SUMMARY_CACHE: mockKv({
            ok: true,
            status: "rejected",
            scope: "entry",
            at: new Date().toISOString(),
            url: planJob.url,
            repeatCount: 5,
            error: `Error: incomplete summary for ${planJob.url} (verbatim-source-reuse:summaryEn)`,
          }),
          ANTHROPIC_API_KEY: "sk-ant-test",
          SUMMARIZE_MODEL: "claude-sonnet-5-5",
        },
        {} as ExecutionContext,
      );

      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toMatchObject({
        ok: true,
        recentIssue: true,
        issueSeverity: "warn",
        issueScope: "entry",
        issue: { status: "rejected" },
      });
    });

    it("names each validator that refused a summary", () => {
      const source = { ...baseEntry, title: "Example Paper on agent planning reliability" };
      expect(describeSummaryRejection({ ...realCache, summaryEn: "" }, source)).toEqual([
        "missing-summaryEn",
      ]);
      expect(
        describeSummaryRejection({ ...realCache, summaryJa: "AI 要約未生成" }, source),
      ).toEqual(["unusable-summary-text"]);
      expect(
        describeSummaryRejection({ ...realCache, summaryEn: source.contentSnippet }, source),
      ).toEqual(["verbatim-source-reuse:summaryEn"]);
      expect(buildRecoveryPrompt("PROMPT", [])).toBe("PROMPT");
      expect(buildRecoveryPrompt("PROMPT", ["verbatim-source-reuse:summaryEn"])).toContain(
        "A summary reproduced the source excerpt.",
      );
    });

    it("cools down a rejected URL in the publisher exactly like a retried one", () => {
      const now = Date.parse("2026-12-23T03:00:00.000Z");
      const at = "2026-12-23T02:11:39.000Z";
      const twoHours = 2 * 60 * 60_000;
      for (const status of ["retry", "rejected"]) {
        expect(
          [...recentRetryCooldownUrls({ status, at, url: planJob.url }, now, twoHours)],
          status,
        ).toEqual([planJob.url]);
      }
      expect(recentRetryCooldownUrls({ status: "deferred", at, url: planJob.url }, now, twoHours).size).toBe(0);
      expect(recentRetryCooldownUrls({ status: "rejected", at, url: planJob.url }, now + twoHours, twoHours).size).toBe(0);
      expect(recentRetryCooldownUrls({ status: "rejected", at, url: planJob.url }, now, 0).size).toBe(0);
    });
  });

  it("identifies missing body fields as incomplete cache entries", () => {
    expect(isCompleteCacheEntry({ ...realCache, bodyEn: "" })).toBe(false);
    expect(isCompleteCacheEntry(realCache)).toBe(true);
  });

  it("treats title+JA/EN summary as a complete summary even without a body (LL-104)", () => {
    expect(isSummaryComplete({ ...realCache, bodyJa: "", bodyEn: "" }, baseEntry)).toBe(true);
    expect(isSummaryComplete({ ...realCache, summaryEn: "" }, baseEntry)).toBe(false);
    expect(isSummaryComplete({ ...realCache, titleJa: "" }, baseEntry)).toBe(false);
  });

  it("persists a complete summary even if the body stays empty after all attempts (LL-104)", async () => {
    const put = vi.fn(async () => undefined);
    const del = vi.fn(async () => undefined);
    const kv = {
      get: vi.fn(async () => null),
      put,
      delete: del,
    } as unknown as KVNamespace;
    const ack = vi.fn();
    const retry = vi.fn();
    // Every generation attempt returns a complete summary but an empty body.
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      return anthropicMessage(JSON.stringify({
                titleJa: "完全な日本語タイトル",
                summaryJa: "本物の日本語要約です。",
                summaryEn: "A real English summary.",
                bodyJa: "",
                bodyEn: "",
                importance: 2,
                extraTags: ["example"],
              }));
    });
    vi.stubGlobal("fetch", fetchMock);

    await summarizerWorker.queue!(
      {
        messages: [
          {
            body: {
              url: baseEntry.url,
              entry: {
                id: baseEntry.id,
                url: baseEntry.url,
                title: baseEntry.title,
                category: baseEntry.category,
                source: baseEntry.source,
                sourceType: baseEntry.sourceType,
                contentSnippet: baseEntry.contentSnippet,
                summaryEn: baseEntry.summaryEn,
              },
            },
            ack,
            retry,
          },
        ],
      } as unknown as MessageBatch,
      {
        SUMMARY_CACHE: kv,
        ANTHROPIC_API_KEY: "sk-ant-test",
        SUMMARIZE_MODEL: "claude-opus-5-5",
        SUMMARIZE_TIMEOUT_MS: "180000",
        SUMMARIZE_MAX_TOKENS: "6000",
      },
      {} as ExecutionContext,
    );

    // Summary is written (not thrown away), the job is acked, and no retry.
    expect(put).toHaveBeenCalledTimes(1);
    expect(ack).toHaveBeenCalledTimes(1);
    expect(retry).not.toHaveBeenCalled();
    const stored = JSON.parse(String(put.mock.calls[0]?.[1] ?? "{}")) as CacheEntry;
    expect(stored.summaryJa).toBe("本物の日本語要約です。");
    expect(stored.summaryEn).toBe("A real English summary.");

    vi.unstubAllGlobals();
  });
});
