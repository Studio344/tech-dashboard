/**
 * tests/worker-body-pipeline.test.ts
 *
 * Body-file Phase B (LL-115): body job selection + bodies.json merge logic.
 */
import { describe, it, expect } from "vitest";
import type { NormalizedEntry } from "../harness/types.ts";
import {
  bodyBacklogAfterMerge,
  bodyBoundExcerptPriority,
  bodyEnqueueAllowance,
  isBodyRetentionEligible,
  needsBody,
  nextBodyBacklogTrend,
  selectBodyJobBatch,
  selectBodyPipelineJobs,
} from "../worker/src/body-queue.ts";
import {
  buildHeartbeatPayload,
  mergeFreshAndPriorEntries,
  runBodyPipeline,
  selectBodyJobsToEnqueue,
  type PublisherEnv,
} from "../worker/src/index.ts";
import {
  bodiesPresentSet,
  buildCanonicalBodyAliases,
  isRealBody,
  mapCanonicalBodyIds,
  mergeBodies,
  mergeBodiesWithGuards,
  mergeBodiesWithProductGuard,
  parseBodies,
  pruneInvalidBodyRecords,
  pruneKnownProductBodyConflicts,
  readBodyStorage,
  reconcileBodyIdentity,
  serializeBodies,
  type BodiesPayload,
} from "../worker/src/bodies-file.ts";
import { serializedShardByteLengths } from "../worker/src/bodies-budget.ts";
import { serializeBodyShards } from "../web/src/lib/body-shards.ts";
import { validateArticleChat, type ArticleChatTurn } from "../worker/src/article-chat.ts";
import {
  bodyCacheKeyForUrl,
  DEPLOYED_ARTICLE_CHAT_REVISION,
  DEPLOYED_EDITORIAL_REVISION,
  editorialCacheFieldsForMerge,
  type BodyCacheEntry,
} from "../worker/src/body-cache.ts";
import { DEPLOYED_PUBLISHER_FINGERPRINT } from "../worker/src/publisher-contract.ts";
import type { KeyValueBinding, QueueBatchBinding } from "../worker/src/runtime-bindings.ts";
import type { BodyJob } from "../worker/src/body-generate.ts";

function entry(over: Partial<NormalizedEntry> & { id: string }): NormalizedEntry {
  return {
    id: over.id,
    source: over.source ?? "qiita-llm",
    sourceType: over.sourceType ?? "community",
    url: over.url ?? `https://example.com/${over.id}`,
    title: over.title ?? `Title ${over.id}`,
    titleJa: over.titleJa ?? `タイトル ${over.id}`,
    titleEn: over.titleEn ?? `Title ${over.id}`,
    summaryJa: over.summaryJa ?? "本物の日本語要約です。",
    summaryEn: over.summaryEn ?? "A real English summary.",
    contentSnippet:
      over.contentSnippet ??
      `The source explains the ${over.id} update, its supported behavior, and its impact on developers in concrete detail.`,
    bodyJa: over.bodyJa ?? "",
    bodyEn: over.bodyEn ?? "",
    lang: over.lang ?? "ja",
    publishedAt: over.publishedAt ?? "2026-06-20T00:00:00.000Z",
    collectedAt: over.collectedAt ?? "2026-06-20T01:00:00.000Z",
    tags: over.tags ?? ["llm"],
    category: over.category ?? "local-llm",
    importance: over.importance ?? 2,
    ...over,
  } as NormalizedEntry;
}

const PENDING_JA = "このエントリは qiita-llm から収集した local-llm 領域の最新アップデートです。原題:「X」。AI による日本語要約は次回以降の Worker run で生成されます。";

describe("needsBody (LL-115)", () => {
  it("実要約あり + body 無し → true", () => {
    expect(needsBody(entry({ id: "a" }), new Set())).toBe(true);
  });
  it("既に body がある (bodiesPresent) → false", () => {
    expect(needsBody(entry({ id: "a" }), new Set(["a"]))).toBe(false);
  });
  it("要約が pending fallback → false (先に要約が要る)", () => {
    expect(needsBody(entry({ id: "a", summaryJa: PENDING_JA, summaryEn: "" }), new Set())).toBe(false);
  });
  it("実要約はあるが抜粋が空の entry は本文生成へ進めない", () => {
    // The 53-page fabrication case: a real bilingual summary plus an empty
    // contentSnippet used to pass needsBody through the descriptive-title
    // disjunct in hasSufficientSourceGrounding.
    expect(
      needsBody(
        entry({
          id: "no-snippet",
          title: "Introducing Gemini 3.7 Flash",
          titleJa: "Gemini 3.7 Flash を発表",
          titleEn: "Introducing Gemini 3.7 Flash",
          contentSnippet: "",
        }),
        new Set(),
      ),
    ).toBe(false);
  });

  it("source contextが不足するtitle-only entryは本文生成へ進めない", () => {
    expect(
      needsBody(
        entry({
          id: "sparse",
          title: "Cursor Start",
          titleJa: "Cursor Start",
          titleEn: "Cursor Start",
          contentSnippet: "",
        }),
        new Set(),
      ),
    ).toBe(false);
  });
});

describe("selectBodyPipelineJobs preferredCandidateIds (pinned body batch)", () => {
  const NOW = Date.parse("2026-09-05T12:00:00.000Z");

  it("enqueues pinned ids first in order, gated by needsBody and exclusions, and round-robins the rest", () => {
    const entries = ["a", "b", "c", "d", "e", "pending"].map((id) => entry({ id }));
    const bodied = entry({ id: "bodied" });
    const selection = selectBodyPipelineJobs(
      [...entries, bodied],
      new Set(["bodied"]),
      ["pending"],
      4,
      { nowMs: NOW, excludeBudgetEvictedIds: ["e"], preferredCandidateIds: ["c", "missing", "bodied", "e", "a", "pending", "c"] },
    );
    expect(selection.pendingJobs.map((job) => job.entry.id)).toEqual(["pending"]);
    // pinned: c, a (missing/bodied/e/pending/duplicate skipped), then one round-robin fill.
    expect(selection.candidateJobs.slice(0, 2).map((job) => job.entry.id)).toEqual(["c", "a"]);
    expect(selection.candidateJobs).toHaveLength(3);
    expect(new Set(selection.lookupJobs.map((job) => job.entry.id)).size).toBe(4);
    expect(selection.candidateJobs.some((job) => ["e", "bodied", "pending"].includes(job.entry.id))).toBe(false);
  });

  it("pinned ids never exceed the remaining candidate cap", () => {
    const entries = ["a", "b", "c"].map((id) => entry({ id }));
    const selection = selectBodyPipelineJobs(entries, new Set(), [], 2, { nowMs: NOW, preferredCandidateIds: ["c", "b", "a"] });
    expect(selection.candidateJobs.map((job) => job.entry.id)).toEqual(["c", "b"]);
  });

  it("drain estimate covers the whole candidate window even when pinned jobs fill it", () => {
    const entries = ["a", "b", "c", "d", "e", "f"].map((id) => entry({ id }));
    const pinnedFull = selectBodyPipelineJobs(entries, new Set(), [], 2, { nowMs: NOW, preferredCandidateIds: ["a", "b"] });
    expect(pinnedFull.candidateJobs.map((job) => job.entry.id)).toEqual(["a", "b"]);
    expect(pinnedFull.eligibleCount).toBe(6);
    expect(pinnedFull.drainEstimateHours).toBe(3);
    const unpinned = selectBodyPipelineJobs(entries, new Set(), [], 2, { nowMs: NOW });
    expect(unpinned.drainEstimateHours).toBe(3);
  });
});

describe("bodyBoundExcerptPriority (article excerpt lane ordering)", () => {
  const NOW = Date.parse("2026-09-05T12:00:00.000Z");
  const opts = { lookupCap: 3, previousPendingIds: ["pending-job"], nowMs: NOW, excludeBudgetEvictedIds: ["evicted"] };
  const batchNewest = entry({ id: "batch-newest", publishedAt: "2026-09-04T00:00:00.000Z" });
  const batchOlder = entry({ id: "batch-older", publishedAt: "2026-09-01T00:00:00.000Z" });
  const bodied = entry({ id: "bodied", publishedAt: "2026-09-03T00:00:00.000Z" });
  const unlock = entry({ id: "unlock", contentSnippet: "", publishedAt: "2026-09-02T00:00:00.000Z" });
  const unlockOlder = entry({ id: "unlock-older", contentSnippet: "", publishedAt: "2026-08-20T00:00:00.000Z" });
  const pendingSummary = entry({ id: "pending", summaryJa: PENDING_JA, summaryEn: "", publishedAt: "2026-09-05T00:00:00.000Z" });
  const evicted = entry({ id: "evicted", contentSnippet: "", publishedAt: "2026-09-04T12:00:00.000Z" });
  const pendingJob = entry({ id: "pending-job", publishedAt: "2026-09-04T06:00:00.000Z" });
  // needsBody-eligible but outside body retention (importance 1, 90 days old):
  // the pipeline can never enqueue it, so retention alone must exclude it.
  const stale = entry({ id: "stale", importance: 1, publishedAt: "2026-06-05T00:00:00.000Z", collectedAt: "2026-06-05T01:00:00.000Z" });
  const all = [stale, pendingSummary, unlockOlder, bodied, batchOlder, unlock, batchNewest, evicted, pendingJob];
  const present = new Set(["bodied"]);

  it("pins exactly the pipeline's candidate batch as rank 0 and unlockable thin entries as rank 1", () => {
    const { rank, bodyBatchIds } = bodyBoundExcerptPriority(all, present, opts);
    expect(new Set(bodyBatchIds)).toEqual(new Set(["batch-newest", "batch-older"]));
    for (const id of bodyBatchIds) expect(rank.get(id)).toBe(0);
    expect(rank.get("unlock")).toBe(1);
    expect(rank.get("unlock-older")).toBe(1);
    for (const id of ["bodied", "pending", "evicted", "pending-job", "stale"]) expect(rank.has(id)).toBe(false);
  });

  it("the pinned batch is what selectBodyPipelineJobs enqueues on the pipeline's own inputs", () => {
    const { bodyBatchIds } = bodyBoundExcerptPriority(all, present, opts);
    const retained = all.filter((e) => isBodyRetentionEligible(e, NOW));
    const selection = selectBodyPipelineJobs(retained, present, ["pending-job"], 3, {
      nowMs: NOW,
      excludeBudgetEvictedIds: ["evicted"],
      preferredCandidateIds: bodyBatchIds,
    });
    expect(selection.pendingJobs.map((job) => job.entry.id)).toEqual(["pending-job"]);
    expect(selection.candidateJobs.map((job) => job.entry.id)).toEqual(bodyBatchIds);
  });

  it("returns nothing when no entry is body-bound", () => {
    expect(bodyBoundExcerptPriority([entry({ id: "bodied" })], new Set(["bodied"]), { lookupCap: 5, previousPendingIds: [] }).rank.size).toBe(0);
    const empty = bodyBoundExcerptPriority([], new Set(), { lookupCap: 5, previousPendingIds: [] });
    expect(empty.bodyBatchIds).toEqual([]);
    expect(empty.bodyBatchJobs).toEqual([]);
  });

  it("exposes the batch as jobs that carry the entry and its url", () => {
    const { bodyBatchIds, bodyBatchJobs } = bodyBoundExcerptPriority(all, present, opts);
    expect(bodyBatchJobs.map((job) => job.entry.id)).toEqual(bodyBatchIds);
    expect(bodyBatchJobs.every((job) => job.url === job.entry.url)).toBe(true);
  });
});

describe("runBodyPipeline prefetchedBodyLookup", () => {
  const FP = `sha256:${"a".repeat(64)}`;
  const AT = "2026-09-05T12:00:00.000Z";

  function countingKv(reads: string[]): KeyValueBinding {
    return {
      get: async (key: string) => {
        reads.push(key);
        return null;
      },
      put: async () => {},
    } as unknown as KeyValueBinding;
  }

  it("reuses the lane's hits without re-reading them, and re-reads its misses", async () => {
    const reads: string[] = [];
    const entries = ["hit", "miss", "other"].map((id) => entry({ id }));
    const env = baseEnv({ SUMMARY_CACHE: countingKv(reads), BODY_LOOKUP_CAP: "3", BODY_ENQUEUE_MAX_NEW: "0" });
    const hitRecord = {
      ...bodyGeneratedRecordText("hit"),
      model: "claude-opus-4.8",
      cachedAt: AT,
      publisherContractFingerprint: FP,
    } as never;
    const result = await runBodyPipeline(env, entries, null, AT, FP, {
      preferredCandidateIds: ["hit", "miss"],
      nowMs: Date.parse(AT),
      // The lane read both; only "hit" produced a record.
      prefetchedBodyLookup: { hits: new Map([[entries[0]!.url, hitRecord]]) },
    });
    // Three lookup jobs; the hit is reused, the lane's miss is re-read because
    // the body consumer may have written it since.
    expect(result.health.bodyLookupCount).toBe(3);
    expect(reads).toHaveLength(2);
    expect(result.health.bodyMerged).toBe(1);
  });

  it("reads everything when the lane handed over nothing", async () => {
    const reads: string[] = [];
    const entries = ["a", "b"].map((id) => entry({ id }));
    const env = baseEnv({ SUMMARY_CACHE: countingKv(reads), BODY_LOOKUP_CAP: "2", BODY_ENQUEUE_MAX_NEW: "0" });
    await runBodyPipeline(env, entries, null, AT, FP, { nowMs: Date.parse(AT) });
    expect(reads).toHaveLength(2);
  });
});

describe("body retention policy", () => {
  const nowMs = Date.parse("2026-07-11T00:00:00.000Z");

  it("keeps evergreen and important entries regardless of age", () => {
    expect(
      isBodyRetentionEligible(
        entry({ id: "evergreen", evergreen: true, importance: 1, publishedAt: "2025-01-01T00:00:00.000Z" }),
        nowMs,
      ),
    ).toBe(true);
    expect(
      isBodyRetentionEligible(
        entry({ id: "important", importance: 2, publishedAt: "2025-01-01T00:00:00.000Z" }),
        nowMs,
      ),
    ).toBe(true);
  });

  describe("known product body invalidation", () => {
    it("prunes a body that introduces Amazon Quick as Amazon QuickSight", () => {
      const result = pruneKnownProductBodyConflicts(
        {
          generatedAt: "2026-07-20T00:00:00.000Z",
          count: 1,
          bodies: {
            quick: {
              bodyJa: "Amazon QuickSightを使ったエージェント基盤を紹介する。",
              bodyEn: "Amazon QuickSight is the featured agent workspace.",
            },
          },
        },
        [
          entry({
            id: "quick",
            source: "aws-ml-blog",
            title: "Build agent workflows with Amazon Quick",
          }),
        ],
        "2026-07-21T00:00:00.000Z",
      );

      expect(result.pruned).toBe(1);
      expect(result.payload.bodies).toEqual({});
    });

    describe("source grounding body invalidation", () => {
      const cursorEntry = entry({
        id: "cursor-start",
        source: "cursor-changelog",
        sourceType: "changelog",
        title: "Cursor Start",
        titleJa: "Cursor Start",
        titleEn: "Cursor Start",
        contentSnippet:
          "We're introducing Cursor Start, a new ₹649 monthly plan for developers in India with local pricing and UPI.",
      });

      it("prunes an existing body that contradicts material source facts", () => {
        const result = pruneInvalidBodyRecords(
          {
            generatedAt: "2026-07-28T00:00:00.000Z",
            count: 1,
            bodies: {
              "cursor-start": {
                bodyJa: "Cursor Startはプロジェクト初期化とオンボーディングを支援する。",
                bodyEn: "Cursor Start streamlines project initialization and onboarding.",
              },
            },
          },
          [cursorEntry],
          "2026-07-29T00:00:00.000Z",
        );

        expect(result.pruned).toBe(1);
        expect(result.payload.bodies).toEqual({});
      });

      it("prunes a stored body whose entry has no usable source excerpt", () => {
        const result = pruneInvalidBodyRecords(
          {
            generatedAt: "2026-07-28T00:00:00.000Z",
            count: 1,
            bodies: {
              "no-snippet": {
                bodyJa: "Gemini 3.7 Flash は推論速度を大幅に改善したと説明されている。",
                bodyEn: "Gemini 3.7 Flash is described as a latency improvement.",
              },
            },
          },
          [entry({
            id: "no-snippet",
            title: "Introducing Gemini 3.7 Flash",
            contentSnippet: "",
          })],
          "2026-07-29T00:00:00.000Z",
        );

        expect(result.pruned).toBe(1);
        expect(result.payload.bodies).toEqual({});
      });

      it("rejects the same contradiction from an incoming body cache", () => {
        const result = mergeBodiesWithGuards(
          {
            generatedAt: "2026-07-28T00:00:00.000Z",
            count: 0,
            bodies: {},
          },
          [{
            id: "cursor-start",
            bodyJa: "Cursor Startはプロジェクト初期化とオンボーディングを支援する。",
            bodyEn: "Cursor Start streamlines project initialization and onboarding.",
          }],
          new Set(["cursor-start"]),
          "2026-07-29T00:00:00.000Z",
          [cursorEntry],
        );

        expect(result.added).toBe(0);
        expect(result.payload.bodies).toEqual({});
      });
    });

    it("keeps a body that distinguishes Amazon Quick from Quick Sight", () => {
      const payload: BodiesPayload = {
        generatedAt: "2026-07-20T00:00:00.000Z",
        count: 1,
        bodies: {
          quick: {
            bodyJa: "Amazon Quickは、Amazon Quick Sightのダッシュボード文脈を利用する。",
            bodyEn: "Amazon Quick uses dashboard context from Amazon Quick Sight.",
          },
        },
      };
      const result = pruneKnownProductBodyConflicts(
        payload,
        [
          entry({
            id: "quick",
            source: "aws-ml-blog",
            title: "Build agent workflows with Amazon Quick",
          }),
        ],
        "2026-07-21T00:00:00.000Z",
      );

      expect(result.changed).toBe(false);
      expect(result.payload).toBe(payload);
    });

    it("rejects a conflicting incoming cache or legacy body after merge", () => {
      const quickEntry = entry({
        id: "quick",
        source: "aws-ml-blog",
        title: "Build agent workflows with Amazon Quick",
      });
      const result = mergeBodiesWithProductGuard(
        {
          generatedAt: "2026-07-20T00:00:00.000Z",
          count: 0,
          bodies: {},
        },
        [
          {
            id: "quick",
            bodyJa: "Amazon QuickSightを使ったエージェント基盤を紹介する。",
            bodyEn: "Amazon QuickSight is the featured agent workspace.",
            model: "claude-opus-4.8",
          },
        ],
        new Set(["quick"]),
        "2026-07-21T00:00:00.000Z",
        [quickEntry],
      );

      expect(result.added).toBe(0);
      expect(result.payload.bodies).toEqual({});
    });
  });

  it("keeps recent low-importance entries and prunes old ones", () => {
    expect(
      isBodyRetentionEligible(
        entry({ id: "recent", importance: 1, publishedAt: "2026-06-20T00:00:00.000Z" }),
        nowMs,
      ),
    ).toBe(true);
    expect(
      isBodyRetentionEligible(
        entry({ id: "old", importance: 1, publishedAt: "2026-05-01T00:00:00.000Z" }),
        nowMs,
      ),
    ).toBe(false);
  });
});

describe("selectBodyJobBatch (LL-115)", () => {
  const entries = [
    entry({ id: "old1", publishedAt: "2026-06-01T00:00:00.000Z" }),
    entry({ id: "old2", publishedAt: "2026-06-02T00:00:00.000Z" }),
    entry({ id: "new1", publishedAt: "2026-06-27T00:00:00.000Z" }),
    entry({ id: "hasbody", publishedAt: "2026-06-27T00:00:00.000Z" }),
    entry({ id: "pending", summaryJa: PENDING_JA, summaryEn: "" }),
  ];

  it("body 無し・実要約ありのみを eligible にする", () => {
    const batch = selectBodyJobBatch(entries, new Set(["hasbody"]), 10, { nowMs: 0 });
    const ids = batch.jobs.map((j) => j.entry.id).sort();
    expect(ids).toEqual(["new1", "old1", "old2"]);
    expect(batch.eligibleCount).toBe(3);
  });

  it("cap を超えない & newest を優先する", () => {
    const batch = selectBodyJobBatch(entries, new Set(["hasbody"]), 1, { nowMs: 0 });
    // recentSlots = floor(1/2)=0, round-robin から 1 件。cap 厳守。
    expect(batch.jobs.length).toBe(1);
  });

  it("cap=2 で newest(new1) が必ず含まれる", () => {
    const batch = selectBodyJobBatch(entries, new Set(["hasbody"]), 2, { nowMs: 0 });
    expect(batch.jobs.length).toBe(2);
    expect(batch.jobs.some((j) => j.entry.id === "new1")).toBe(true);
  });

  describe("importance 3 first", () => {
    const now = Date.parse("2026-06-28T00:00:00.000Z");
    const order = (list: ReturnType<typeof entry>[], cap: number, excludeEntryIds?: Set<string>) =>
      selectBodyJobBatch(list, new Set(), cap, { nowMs: now, excludeEntryIds }).jobs.map((j) => j.entry.id);
    const newer = [
      entry({ id: "n1", publishedAt: "2026-06-27T12:00:00.000Z", collectedAt: "2026-06-27T13:00:00.000Z" }),
      entry({ id: "n2", publishedAt: "2026-06-27T11:00:00.000Z", collectedAt: "2026-06-27T13:00:00.000Z" }),
      entry({ id: "n3", publishedAt: "2026-06-27T10:00:00.000Z", collectedAt: "2026-06-27T13:00:00.000Z" }),
    ];
    /** An importance-3 article, collected one hour after it was published unless said otherwise. */
    const important = (id: string, publishedAt: string, collectedAt?: string) =>
      entry({
        id,
        importance: 3,
        publishedAt,
        collectedAt: collectedAt ?? new Date(Date.parse(publishedAt) + 3_600_000).toISOString(),
      });

    it("sends an importance-3 article of the last week ahead of newer articles", () => {
      const top = important("top", "2026-06-24T00:00:00.000Z");
      expect(order([...newer, top], 6)).toEqual(["top", "n1", "n2", "n3"]);
      // The slot is inside the cap, not on top of it.
      expect(order([...newer, top], 1)).toEqual(["top"]);
    });

    it("takes one per run, the newest, and leaves the rest in newest-first order", () => {
      const older = important("top-older", "2026-06-23T00:00:00.000Z");
      const top = important("top", "2026-06-24T00:00:00.000Z");
      expect(order([...newer, older, top], 8)).toEqual(["top", "n1", "n2", "n3", "top-older"]);
    });

    it("lets the next importance-3 article through while the first one is pending", () => {
      const older = important("top-older", "2026-06-23T00:00:00.000Z");
      const top = important("top", "2026-06-24T00:00:00.000Z");
      expect(order([...newer, older, top], 8, new Set(["top"]))[0]).toBe("top-older");
    });

    it("does not move an importance-3 article collected more than a week ago, or importance 2", () => {
      const stale = important("stale-top", "2026-06-20T00:00:00.000Z");
      expect(order([...newer, stale], 8)).toEqual(["n1", "n2", "n3", "stale-top"]);
      const lesser = entry({
        id: "lesser",
        importance: 2,
        publishedAt: "2026-06-24T00:00:00.000Z",
        collectedAt: "2026-06-27T13:00:00.000Z",
      });
      expect(order([...newer, lesser], 8)).toEqual(["n1", "n2", "n3", "lesser"]);
    });

    // Site-owner decision 2026-12-28: the week is counted from the time of
    // collection. Measured that day: 10 importance-3 entries had no body, none
    // of them published in the last 7 days and 9 of them collected in it
    // (official blogs whose feeds still listed posts of 10-17 days before), so
    // the slot counted from the publication date went unused.
    it("counts the week from the collection time, not from the publication date", () => {
      const lateListed = important("late-listed", "2026-06-10T00:00:00.000Z", "2026-06-27T13:00:00.000Z");
      expect(order([...newer, lateListed], 8)).toEqual(["late-listed", "n1", "n2", "n3"]);
      // The boundary is seven days before the run, inclusive.
      const atBoundary = important("boundary", "2026-06-10T00:00:00.000Z", "2026-06-21T00:00:00.000Z");
      expect(order([...newer, atBoundary], 8)[0]).toBe("boundary");
      const pastBoundary = important("past", "2026-06-10T00:00:00.000Z", "2026-06-20T23:59:59.999Z");
      expect(order([...newer, pastBoundary], 8)).toEqual(["n1", "n2", "n3", "past"]);
    });

    it("keeps an article published this week ahead of an older one that is only still listed", () => {
      const lateListed = important("late-listed", "2026-06-10T00:00:00.000Z", "2026-06-27T13:00:00.000Z");
      const fresh = important("fresh", "2026-06-24T00:00:00.000Z");
      expect(order([...newer, lateListed, fresh], 8)).toEqual(["fresh", "n1", "n2", "n3", "late-listed"]);
      // The older one gets the slot on the run in which the fresh one is pending.
      expect(order([...newer, lateListed, fresh], 8, new Set(["fresh"]))[0]).toBe("late-listed");
    });

    it("falls back to the publication date when the collection time is unusable", () => {
      const noCollected = important("no-collected", "2026-06-24T00:00:00.000Z", "");
      expect(order([...newer, noCollected], 8)[0]).toBe("no-collected");
      const noCollectedOld = important("no-collected-old", "2026-06-10T00:00:00.000Z", "not a date");
      expect(order([...newer, noCollectedOld], 8)).toEqual(["n1", "n2", "n3", "no-collected-old"]);
    });

    // The cost bound: the slot changes which jobs go out, never how many.
    it("sends no more jobs with the wider window than the cap allows", () => {
      const lateListed = [
        important("late-a", "2026-06-10T00:00:00.000Z", "2026-06-27T13:00:00.000Z"),
        important("late-b", "2026-06-11T00:00:00.000Z", "2026-06-27T13:00:00.000Z"),
        important("late-c", "2026-06-12T00:00:00.000Z", "2026-06-27T13:00:00.000Z"),
      ];
      for (const cap of [0, 1, 2, 3, 5, 9]) {
        const jobs = order([...newer, ...lateListed], cap);
        expect(jobs).toHaveLength(Math.min(cap, 6));
        expect(new Set(jobs).size).toBe(jobs.length);
      }
      // One slot only: the other two wait for the usual newest-first order.
      expect(order([...newer, ...lateListed], 2)).toEqual(["late-c", "n1"]);
    });
  });

  // 2026-12-31: an article is listed once it has a body. Nine importance-1
  // bodies were made in 28 hours while 25 to 74 fresh importance-2 articles
  // waited, because the newest-first slots did not look at the importance.
  describe("fresh importance 2 before newer importance 1", () => {
    const now = Date.parse("2026-06-28T00:00:00.000Z");
    const minor = (id: string, publishedAt: string) => entry({ id, importance: 1, publishedAt });
    const order = (list: ReturnType<typeof entry>[], cap: number) =>
      selectBodyJobBatch(list, new Set(), cap, { nowMs: now }).jobs.map((j) => j.entry.id);
    const m1 = minor("m1", "2026-06-27T23:00:00.000Z");
    const m2 = minor("m2", "2026-06-27T22:00:00.000Z");
    const f1 = entry({ id: "f1", publishedAt: "2026-06-27T12:00:00.000Z" });
    const f2 = entry({ id: "f2", publishedAt: "2026-06-25T00:00:00.000Z" });

    it("sends the fresh importance-2 articles first, newest first, then the rest", () => {
      expect(order([m1, m2, f2, f1], 8)).toEqual(["f1", "f2", "m1", "m2"]);
    });

    it("does not move an importance-2 article published more than three days ago", () => {
      const older = entry({ id: "older", publishedAt: "2026-06-24T23:59:59.000Z" });
      expect(order([older, m1, m2], 6)).toEqual(["m1", "m2", "older"]);
    });

    it("leaves the importance-3 slot in front and sends no more jobs than the cap", () => {
      const top = entry({
        id: "top", importance: 3,
        publishedAt: "2026-06-24T00:00:00.000Z", collectedAt: "2026-06-24T01:00:00.000Z",
      });
      expect(order([m1, m2, f1, f2, top], 10)).toEqual(["top", "f1", "f2", "m1", "m2"]);
      for (const cap of [0, 1, 2, 3, 5, 9]) {
        const jobs = order([m1, m2, f1, f2, top], cap);
        expect(jobs).toHaveLength(Math.min(cap, 5));
        expect(new Set(jobs).size).toBe(jobs.length);
      }
    });
  });

  it("重複なし & drainEstimate を返す", () => {
    const batch = selectBodyJobBatch(entries, new Set(), 2, { nowMs: 0 });
    const ids = batch.jobs.map((j) => j.entry.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(batch.drainEstimateHours).toBeGreaterThan(0);
  });

  it("同じ入力・同じ nowMs では決定的に同じ選択を返す (merge/enqueue 対称性 / LL-116)", () => {
    // The collector body pipeline uses ONE selectBodyJobBatch call for BOTH the
    // `b:` KV merge-lookup and the enqueue. If selection were nondeterministic,
    // the merge would look up different URLs than were enqueued and generated,
    // leaving bodies stranded in KV (the LL-116 bug). Guard determinism.
    const a = selectBodyJobBatch(entries, new Set(["hasbody"]), 3, { nowMs: 123456 });
    const b = selectBodyJobBatch(entries, new Set(["hasbody"]), 3, { nowMs: 123456 });
    expect(a.jobs.map((j) => j.url)).toEqual(b.jobs.map((j) => j.url));
  });

  it("publisher contract fingerprint を body job に伝播する", () => {
    const fingerprint = `sha256:${"c".repeat(64)}`;
    const batch = selectBodyJobBatch(entries, new Set(["hasbody"]), 2, {
      nowMs: 0,
      publisherContractFingerprint: fingerprint,
    });

    expect(batch.jobs).not.toHaveLength(0);
    expect(
      batch.jobs.every(
        (job) => job.publisherContractFingerprint === fingerprint,
      ),
    ).toBe(true);
  });
});

describe("shared enrichment budget and pending body merge", () => {
  const entries = [
    entry({ id: "pending", publishedAt: "2026-06-30T00:00:00.000Z" }),
    entry({ id: "new", publishedAt: "2026-06-29T00:00:00.000Z" }),
    entry({ id: "old", publishedAt: "2026-06-01T00:00:00.000Z" }),
  ];

  it("summary enqueue の未使用枠だけを、本文 1 件 = 要約 6 件分の費用として body へ渡す", () => {
    expect(bodyEnqueueAllowance(35, 1, 35)).toBe(5);
    expect(bodyEnqueueAllowance(35, 35, 35)).toBe(0);
    expect(bodyEnqueueAllowance(35, 10, 3)).toBe(3);
    expect(bodyEnqueueAllowance(0, 0, 35)).toBe(0);
  });

  it("本文を足しても、1 run の生成費用は要約だけで共有枠を使い切る run を超えない", () => {
    for (let summaryJobs = 0; summaryJobs <= 35; summaryJobs++) {
      const bodyJobs = bodyEnqueueAllowance(35, summaryJobs, 35);
      expect(summaryJobs + 6 * bodyJobs).toBeLessThanOrEqual(35);
    }
  });

  it("一時枠 65 では、要約の残りを本文 1 件 = 6 件分で最大 10 件まで渡す", () => {
    expect(bodyEnqueueAllowance(65, 0, 35)).toBe(10);
    expect(bodyEnqueueAllowance(65, 6, 35)).toBe(9);
    expect(bodyEnqueueAllowance(65, 35, 35)).toBe(5);
    // 再試行待ちの要約も枠を持ったままにする (35 のときと同じ)。
    expect(bodyEnqueueAllowance(65, 2, 35, 8)).toBe(bodyEnqueueAllowance(65, 10, 35));
  });

  describe("nextBodyBacklogTrend", () => {
    const sample = (at: string, backlog: number, merged: number) => ({ at, backlog, merged });
    const now = sample("2026-12-27T12:00:00.000Z", 280, 9);

    it("直近 24 時間の標本に今回の run を足して、古い順に返す", () => {
      expect(
        nextBodyBacklogTrend(
          [
            sample("2026-12-27T09:00:00.000Z", 290, 8),
            sample("2026-12-26T11:59:59.999Z", 300, 4),
            sample("2026-12-26T12:00:00.000Z", 299, 5),
          ],
          now,
        ),
      ).toEqual([
        sample("2026-12-26T12:00:00.000Z", 299, 5),
        sample("2026-12-27T09:00:00.000Z", 290, 8),
        now,
      ]);
    });

    it("前回の値が無い、または壊れているときは今回の run だけにする", () => {
      for (const previous of [undefined, null, "trend", 3, {}, []]) {
        expect(nextBodyBacklogTrend(previous, now)).toEqual([now]);
      }
      expect(
        nextBodyBacklogTrend(
          [
            null,
            "2026-12-27T09:00:00.000Z",
            { at: "not a date", backlog: 1, merged: 1 },
            { at: "2026-12-27T09:00:00.000Z", backlog: -1, merged: 0 },
            { at: "2026-12-27T09:00:00.000Z", backlog: 1.5, merged: 0 },
            { at: "2026-12-27T09:00:00.000Z", backlog: 1 },
            { at: "2026-12-27T10:00:00.000Z", backlog: 285, merged: 3, extra: "dropped" },
          ],
          now,
        ),
      ).toEqual([sample("2026-12-27T10:00:00.000Z", 285, 3), now]);
    });

    it("今回の run と同時刻以降の標本は残さない (同じ run を 2 回数えない)", () => {
      expect(
        nextBodyBacklogTrend(
          [sample(now.at, 281, 1), sample("2026-12-27T13:00:00.000Z", 270, 2)],
          now,
        ),
      ).toEqual([now]);
    });

    it("標本は 48 件までにする", () => {
      const previous = Array.from({ length: 60 }, (_, i) =>
        sample(new Date(Date.parse(now.at) - (60 - i) * 60_000).toISOString(), 300 - i, 1));
      const trend = nextBodyBacklogTrend(previous, now);
      expect(trend).toHaveLength(48);
      expect(trend.at(-1)).toEqual(now);
      expect(trend[0]).toEqual(previous[13]);
    });
  });

  it("同一 run で merge 済みの本文を backlog から差し引く", () => {
    expect(bodyBacklogAfterMerge(435, 2)).toBe(433);
    expect(bodyBacklogAfterMerge(1, 3)).toBe(0);
  });

  it("heartbeat に body queue と共有生成枠の snapshot を保持する", () => {
    const payload = buildHeartbeatPayload(
      {
        batchIndex: 2,
        batchTotal: 6,
        sourcesOk: 14,
        sourcesAttempted: 14,
        sourcesFailed: [],
        copilotOk: true,
        summaryQueueSnapshotStage: "final-entries",
        summaryQueueBacklog: 1,
        summaryQueueEnqueued: 1,
        bodyQueueMode: "enabled",
        bodyBacklog: 433,
        bodyEnqueueCandidates: 8,
        bodyEnqueueCap: 34,
        bodyEnqueued: 8,
        bodyLookupCount: 10,
        chatCompatibilityRejected: 2,
        chatRepairBlocked: 0,
        chatRepairCandidates: 2,
        chatRepairEnqueued: 2,
        chatRepairPendingIds: ["chat-a", "chat-b"],
        bodyMerged: 2,
        bodyQueueDrainEstimateHours: 44,
        bodyMergePendingIds: ["body-a", "body-b"],
        enrichmentEnqueueCap: 35,
        enrichmentEnqueued: 9,
        enrichmentRemaining: 26,
      },
      true,
      1,
      1,
      "published",
      new Date("2026-07-16T00:00:00.000Z"),
    );

    expect(payload).toMatchObject({
      summaryQueueSnapshotStage: "final-entries",
      summaryQueueEnqueued: 1,
      bodyQueueMode: "enabled",
      bodyBacklog: 433,
      bodyEnqueued: 8,
      chatCompatibilityRejected: 2,
      chatRepairBlocked: 0,
      chatRepairCandidates: 2,
      chatRepairEnqueued: 2,
      chatRepairPendingIds: ["chat-a", "chat-b"],
      bodyMerged: 2,
      bodyMergePendingIds: ["body-a", "body-b"],
      enrichmentEnqueueCap: 35,
      enrichmentEnqueued: 9,
      enrichmentRemaining: 26,
    });
  });

  it("前回 enqueue 済み ID を候補より先に lookup し、重複させない", () => {
    const selection = selectBodyPipelineJobs(
      entries,
      new Set(),
      ["pending"],
      2,
      { nowMs: 0 },
    );

    expect(selection.pendingJobs.map((job) => job.entry.id)).toEqual(["pending"]);
    expect(selection.candidateJobs.map((job) => job.entry.id)).not.toContain("pending");
    expect(selection.lookupJobs.map((job) => job.entry.id)).toEqual([
      "pending",
      ...selection.candidateJobs.map((job) => job.entry.id),
    ]);
    expect(new Set(selection.lookupJobs.map((job) => job.entry.id)).size).toBe(
      selection.lookupJobs.length,
    );
    expect(selection.lookupJobs).toHaveLength(2);
  });

  it("pending job の不適合 cache は即時再 enqueue し、単純 miss は持ち越さない", () => {
    const fingerprint = `sha256:${"d".repeat(64)}`;
    const quick = entry({
      id: "quick",
      source: "aws-ml-blog",
      title: "Build agent workflows with Amazon Quick",
    });
    const selection = selectBodyPipelineJobs(
      [quick],
      new Set(),
      ["quick"],
      1,
      { nowMs: 0, publisherContractFingerprint: fingerprint },
    );
    expect(selection.pendingJobs.map((job) => job.entry.id)).toEqual([
      "quick",
    ]);
    expect(selection.candidateJobs).toEqual([]);

    const conflictingHits = new Map([
      [
        selection.pendingJobs[0]!.url,
        {
          bodyJa: "Amazon QuickSightを使ったエージェント基盤を紹介する。",
          bodyEn: "Amazon QuickSight is the featured agent workspace.",
          model: "claude-opus-4.8",
          cachedAt: "2026-07-21T00:00:00.000Z",
          publisherContractFingerprint: fingerprint,
        },
      ],
    ]);
    expect(
      selectBodyJobsToEnqueue(
        selection,
        conflictingHits,
        fingerprint,
        1,
      ).map((job) => job.entry.id),
    ).toEqual(["quick"]);
    expect(
      selectBodyJobsToEnqueue(
        selection,
        new Map(),
        fingerprint,
        1,
      ),
    ).toEqual([]);
  });

  it("pending miss は次回 pending 指定がなければ通常候補へ戻る", () => {
    const nextRun = selectBodyPipelineJobs(
      entries,
      new Set(),
      [],
      3,
      { nowMs: 0 },
    );

    expect(nextRun.pendingJobs).toHaveLength(0);
    expect(nextRun.candidateJobs.map((job) => job.entry.id)).toContain("pending");
  });

  it("cap=0 では pending と candidate のどちらも lookup しない", () => {
    const selection = selectBodyPipelineJobs(
      entries,
      new Set(),
      ["pending"],
      0,
      { nowMs: 0 },
    );

    expect(selection.pendingJobs).toHaveLength(0);
    expect(selection.candidateJobs).toHaveLength(0);
    expect(selection.lookupJobs).toHaveLength(0);
  });

  it("pending と通常候補を合わせた lookup 件数を cap 以下に保つ", () => {
    const selection = selectBodyPipelineJobs(
      entries,
      new Set(),
      ["pending", "old"],
      3,
      { nowMs: 0 },
    );

    expect(selection.pendingJobs.map((job) => job.entry.id)).toEqual([
      "pending",
      "old",
    ]);
    expect(selection.candidateJobs).toHaveLength(1);
    expect(selection.lookupJobs).toHaveLength(3);
  });
});

describe("isRealBody / parseBodies / bodiesPresentSet (LL-115)", () => {
  it("実 body は true、空/片方/filler は false", () => {
    expect(isRealBody({ bodyJa: "あ".repeat(200) + "。", bodyEn: "a".repeat(200) + "." })).toBe(true);
    expect(isRealBody({ bodyJa: "", bodyEn: "a" })).toBe(false);
    expect(isRealBody({ bodyJa: "元記事の要約と収集時のメタデータから補完", bodyEn: "x" })).toBe(false);
    expect(isRealBody({ bodyJa: "ok", bodyEn: "completed from the existing summary and collection metadata" })).toBe(false);
    expect(isRealBody(null)).toBe(false);
  });

  it("parseBodies は壊れた JSON で空 payload を返す", () => {
    expect(parseBodies("not json").bodies).toEqual({});
    expect(parseBodies("").count).toBe(0);
  });

  it("bodiesPresentSet は実 body の id のみ集める", () => {
    const payload: BodiesPayload = {
      generatedAt: "",
      count: 2,
      bodies: {
        real: { bodyJa: "あ".repeat(200) + "。", bodyEn: "a".repeat(200) + "." },
        filler: { bodyJa: "元記事の要約と収集時のメタデータから", bodyEn: "x" },
      },
    };
    expect([...bodiesPresentSet(payload)]).toEqual(["real"]);
  });
});

describe("mergeBodies (LL-115)", () => {
  const existing: BodiesPayload = {
    generatedAt: "2026-06-26T00:00:00.000Z",
    count: 1,
    bodies: { keep: { bodyJa: "あ".repeat(200) + "。", bodyEn: "a".repeat(200) + ".", model: "legacy" } },
  };

  it("新規 body を追加する", () => {
    const r = mergeBodies(
      existing,
      [{ id: "fresh", bodyJa: "い".repeat(200) + "。", bodyEn: "b".repeat(200) + ".", model: "claude-opus-4.8" }],
      new Set(["keep", "fresh"]),
      "2026-06-27T00:00:00.000Z",
    );
    expect(r.added).toBe(1);
    expect(r.payload.bodies.fresh?.model).toBe("claude-opus-4.8");
    expect(r.changed).toBe(true);
  });

  it("既存の実 body は上書きしない", () => {
    const r = mergeBodies(
      existing,
      [{ id: "keep", bodyJa: "別".repeat(200) + "。", bodyEn: "c".repeat(200) + "." }],
      new Set(["keep"]),
      "2026-06-27T00:00:00.000Z",
    );
    expect(r.added).toBe(0);
    expect(r.payload.bodies.keep?.model).toBe("legacy");
  });

  it("live でない id を prune する", () => {
    const r = mergeBodies(existing, [], new Set([]), "2026-06-27T00:00:00.000Z");
    expect(r.pruned).toBe(1);
    expect(r.payload.bodies.keep).toBeUndefined();
    expect(r.changed).toBe(true);
  });

  it("filler の新規 body は無視する", () => {
    const r = mergeBodies(
      existing,
      [{ id: "junk", bodyJa: "元記事の要約と収集時のメタデータから", bodyEn: "x" }],
      new Set(["keep", "junk"]),
      "2026-06-27T00:00:00.000Z",
    );
    expect(r.added).toBe(0);
    expect(r.payload.bodies.junk).toBeUndefined();
  });

  it("変更なしなら changed=false", () => {
    const r = mergeBodies(existing, [], new Set(["keep"]), "2026-06-27T00:00:00.000Z");
    expect(r.changed).toBe(false);
    expect(r.added).toBe(0);
    expect(r.pruned).toBe(0);
  });
});

describe("selectBodyPipelineJobs: excludeBudgetEvictedIds (LL-411)", () => {
  const entries = [
    entry({ id: "pending", publishedAt: "2026-06-30T00:00:00.000Z" }),
    entry({ id: "new", publishedAt: "2026-06-29T00:00:00.000Z" }),
    entry({ id: "old", publishedAt: "2026-06-01T00:00:00.000Z" }),
  ];

  it("budget-evicted な id は候補選定から除外される", () => {
    const withoutExclusion = selectBodyPipelineJobs(
      entries,
      new Set(),
      [],
      3,
      { nowMs: 0 },
    );
    expect(withoutExclusion.candidateJobs.map((job) => job.entry.id)).toContain("old");

    const withExclusion = selectBodyPipelineJobs(
      entries,
      new Set(),
      [],
      3,
      { nowMs: 0, excludeBudgetEvictedIds: ["old"] },
    );
    expect(withExclusion.candidateJobs.map((job) => job.entry.id)).not.toContain("old");
  });

  it("pending lookup 対象は budget exclusion の影響を受けない (別枠)", () => {
    const selection = selectBodyPipelineJobs(
      entries,
      new Set(),
      ["pending"],
      3,
      { nowMs: 0, excludeBudgetEvictedIds: ["pending"] },
    );
    // "pending" is explicitly a previous-run enqueue target; budget exclusion
    // only prevents it from being picked again as a fresh CANDIDATE, but since
    // it's already in previousPendingIds it is looked up via the pending path
    // (the exclusion only applies to `selectBodyJobBatch`'s candidate window).
    expect(selection.pendingJobs.map((job) => job.entry.id)).toEqual(["pending"]);
  });

  it("既存 opts (excludeBudgetEvictedIds なし) は従来どおり動作する (後方互換)", () => {
    const selection = selectBodyPipelineJobs(
      entries,
      new Set(),
      ["pending"],
      2,
      { nowMs: 0 },
    );
    expect(selection.pendingJobs.map((job) => job.entry.id)).toEqual(["pending"]);
    expect(selection.lookupJobs).toHaveLength(2);
  });
});

function bodyGeneratedRecordText(seed: string): { bodyJa: string; bodyEn: string } {
  return {
    bodyJa: `本文${seed}`.repeat(150) + "。",
    bodyEn: (`body ${seed} `.repeat(150)).trim() + ".",
  };
}

function stubKv(): KeyValueBinding {
  return {
    async get() {
      return null;
    },
    async put() {
      /* no-op */
    },
  };
}

function stubQueue(): QueueBatchBinding<BodyJob> {
  return {
    async sendBatch() {
      /* no-op */
    },
  };
}

function baseEnv(overrides: Partial<PublisherEnv> = {}): PublisherEnv {
  return {
    GH_TOKEN: "x",
    GITHUB_OWNER: "himiyosh",
    GITHUB_REPO: "tech-dashboard",
    GITHUB_BRANCH: "main",
    SUMMARY_CACHE: stubKv(),
    COPILOT_PAT: "",
    SUMMARIZE_MODEL: "claude-sonnet-4.6",
    SUMMARIZE_MAX_NEW: "0",
    ENABLE_BODY_QUEUE: "1",
    BODY_QUEUE: stubQueue(),
    BODY_ENQUEUE_MAX_NEW: "35",
    BODY_LOOKUP_CAP: "35",
    BODY_RETENTION_DAYS: "30",
    ...overrides,
  };
}

describe("canonical winner body identity across Publisher runs", () => {
  const at = "2026-10-07T12:30:00.000Z";
  const nextAt = "2026-10-07T13:30:00.000Z";
  const originalAt = "2026-10-07T11:30:00.000Z";
  const chat: ArticleChatTurn[] = Array.from({ length: 6 }, (_, index) => ({
    s: index % 2 === 0 ? "a" : "b",
    ja: `記事の内容を確認する発言 ${index}。`,
    en: `A source-grounded turn about the article ${index}.`,
  }));
  const record = {
    ...bodyGeneratedRecordText("original"),
    chat,
    model: "claude-opus-4.8",
    generatedAt: originalAt,
  };
  const corpus = [
    ["GitHub", "github-copilot", "github-blog-ai", "https://github.blog/ai-and-ml/github-copilot/example-release/"],
    ["OpenAI", "openai-news", "openai-blog", "https://openai.com/index/example-release/"],
  ] as const;

  function feedEntry(id: string, source: string, url: string, collectedAt: string) {
    return entry({
      id,
      source,
      sourceType: "blog",
      url,
      title: "An AI model update for developers",
      titleJa: "開発者向けAIモデルの更新",
      titleEn: "An AI model update for developers",
      contentSnippet: "The official source describes a model update for developers, supported capabilities, usage details, and its rollout in the product.",
      category: source.startsWith("openai") ? "gpt" : "copilot",
      importance: 3,
      archiveTier: "hot",
      lang: "en",
      publishedAt: "2026-10-07T10:00:00.000Z",
      collectedAt,
    });
  }

  // Backlog 17: the published id no longer follows whichever source collected
  // the URL last, so the body never needs to move between ids.
  it.each(corpus)("%s keeps the published id, body and chat across two feed flips", async (
    _label, firstSource, secondSource, url,
  ) => {
    const first = feedEntry(`${firstSource}-id`, firstSource, url, originalAt);
    const second = feedEntry(`${secondSource}-id`, secondSource, url, at);
    const existing: BodiesPayload = {
      generatedAt: originalAt,
      count: 1,
      bodies: { [first.id]: record },
    };
    const sends: BodyJob[] = [];
    let reads = 0;
    const env = baseEnv({
      SUMMARY_CACHE: {
        get: async () => { reads += 1; return null; },
        put: async () => {},
      },
      BODY_QUEUE: {
        sendBatch: async (batch: { body: BodyJob }[]) => {
          sends.push(...batch.map((message) => message.body));
        },
      },
    });

    const run1Entries = mergeFreshAndPriorEntries([second], [first], new Map(), at).entries;
    expect(run1Entries.map((item) => item.id)).toEqual([first.id]);
    expect(run1Entries[0]).toMatchObject({ source: firstSource, collectedAt: at });
    expect(buildCanonicalBodyAliases([first], run1Entries)).toEqual(new Map());
    expect(bodyBoundExcerptPriority(run1Entries, bodiesPresentSet(existing), {
      lookupCap: 1, previousPendingIds: [], nowMs: Date.parse(at),
    }).bodyBatchIds).toEqual([]);
    const run1 = await runBodyPipeline(
      env, run1Entries, null, at, DEPLOYED_PUBLISHER_FINGERPRINT,
      {
        existingBodyPayload: existing,
        existingStorageMode: "shards-v1",
        previousEntries: [first],
        nowMs: Date.parse(at),
      },
    );
    expect(run1.payload.bodies).toEqual({ [first.id]: record });
    expect(run1.health.bodyMerged).toBe(0);
    expect(run1.health.bodyEnqueued).toBe(0);
    const run1Stored = readBodyStorage(null, serializeBodyShards(run1.payload).map((file) => file.content));
    expect(run1Stored.mode).toBe("shards-v1");
    expect(run1Stored.payload.bodies).toEqual({ [first.id]: record });

    const run2Entries = mergeFreshAndPriorEntries(
      [feedEntry(second.id, secondSource, url, nextAt)],
      run1Entries,
      new Map(),
      nextAt,
    ).entries;
    expect(run2Entries.map((item) => item.id)).toEqual([first.id]);
    const run2 = await runBodyPipeline(
      env, run2Entries, null, nextAt, DEPLOYED_PUBLISHER_FINGERPRINT,
      {
        existingBodyPayload: run1Stored.payload,
        existingStorageMode: "shards-v1",
        previousEntries: run1Entries,
        nowMs: Date.parse(nextAt),
      },
    );
    expect(run2.payload.bodies).toEqual({ [first.id]: record });
    expect(readBodyStorage(null, serializeBodyShards(run2.payload).map((file) => file.content)).payload.bodies)
      .toEqual({ [first.id]: record });
    expect(run2.health.bodyMerged).toBe(0);
    expect(run2.health.bodyEnqueued).toBe(0);
    expect(sends).toEqual([]);
    expect(reads).toBe(0);
  });

  it("grafts a validated stored chat only when destination prose and metadata agree", () => {
    const former = feedEntry("former", "github-copilot", "https://github.blog/example", originalAt);
    const winner = feedEntry("winner", "github-blog-ai", "https://github.blog/example?utm_source=rss", at);
    const aliases = buildCanonicalBodyAliases([former], [winner]);
    expect(aliases).toEqual(new Map([["former", "winner"]]));
    const result = reconcileBodyIdentity(
      {
        generatedAt: originalAt,
        count: 2,
        bodies: {
          former: record,
          winner: { bodyJa: record.bodyJa, bodyEn: record.bodyEn, model: record.model, generatedAt: record.generatedAt },
        },
      },
      aliases,
      new Set(["winner"]),
      at,
      [former],
      [winner],
    );
    expect(result.payload.bodies).toEqual({ winner: record });
    expect(result.moved).toBe(1);
    expect(result.pruned).toBe(0);
  });

  it.each([
    ["different prose", { ...bodyGeneratedRecordText("new"), model: record.model, generatedAt: record.generatedAt, chat }],
    ["different metadata", { ...record, generatedAt: at }],
    ["different six-turn chat", { ...record, chat: chat.map((turn) => ({ ...turn, en: `${turn.en} Changed.` })) }],
  ])("rejects %s at a legitimate destination instead of choosing a winner", async (_label, destination) => {
    const former = feedEntry("former", "github-copilot", "https://github.blog/example", originalAt);
    const winner = feedEntry("winner", "github-blog-ai", former.url, at);
    const previous: BodiesPayload = {
      generatedAt: originalAt,
      count: 2,
      bodies: { former: record, winner: destination },
    };
    const sends: BodyJob[] = [];
    await expect(runBodyPipeline(
      baseEnv({
        BODY_QUEUE: { sendBatch: async (batch: { body: BodyJob }[]) => {
          sends.push(...batch.map((message) => message.body));
        } },
      }),
      [winner], null, at, DEPLOYED_PUBLISHER_FINGERPRINT,
      {
        existingBodyPayload: previous,
        existingStorageMode: "shards-v1",
        previousEntries: [former],
        nowMs: Date.parse(at),
      },
    )).rejects.toThrow(/conflicting stored body records for canonical winner winner/);
    expect(sends).toEqual([]);
    expect(previous.bodies).toEqual({ former: record, winner: destination });
  });

  it("rejects an invalid stored chat instead of inheriting unvalidated turns", () => {
    const former = feedEntry("former", "openai-blog", "https://openai.com/index/example", originalAt);
    const winner = feedEntry("winner", "openai-news", former.url, at);
    expect(() => reconcileBodyIdentity(
      { generatedAt: originalAt, count: 1, bodies: { former: { ...record, chat: chat.slice(0, 5) } } },
      buildCanonicalBodyAliases([former], [winner]),
      new Set([winner.id]),
      at,
      [former],
      [winner],
    )).toThrow(/invalid stored article chat for canonical body alias former/);
  });

  it("maps budget exclusions to the winner but prunes genuinely unrelated or unretained IDs", async () => {
    const former = feedEntry("former", "github-copilot", "https://github.blog/example", originalAt);
    const winner = feedEntry("winner", "github-blog-ai", former.url, at);
    const unrelated = feedEntry("unrelated", "github-copilot", "https://github.blog/unrelated", originalAt);
    expect(mapCanonicalBodyIds(
      ["former", "former", "unrelated"],
      buildCanonicalBodyAliases([former, unrelated], [winner]),
    )).toEqual(["winner", "unrelated"]);

    const removed = await runBodyPipeline(
      baseEnv({ BODY_LOOKUP_CAP: "0", CHAT_LOOKUP_CAP: "0" }),
      [winner], null, at, DEPLOYED_PUBLISHER_FINGERPRINT,
      {
        existingBodyPayload: { generatedAt: originalAt, count: 1, bodies: { unrelated: record } },
        existingStorageMode: "shards-v1",
        previousEntries: [former, unrelated],
        previousBudgetEvictedIds: ["former"],
        nowMs: Date.parse(at),
      },
    );
    expect(removed.payload.bodies).toEqual({});
    expect(removed.health.bodyPruned).toBe(1);
    expect(removed.health.bodyBudgetEvictedIds).toEqual(["winner"]);

    const stale = feedEntry("expired", "openai-blog", "https://openai.com/index/expired", "2026-05-01T00:00:00.000Z");
    stale.importance = 1;
    stale.publishedAt = "2026-05-01T00:00:00.000Z";
    const replacement = { ...stale, id: "replacement", source: "openai-news", collectedAt: at };
    const pruned = await runBodyPipeline(
      baseEnv({ BODY_LOOKUP_CAP: "0", CHAT_LOOKUP_CAP: "0" }),
      [replacement], null, at, DEPLOYED_PUBLISHER_FINGERPRINT,
      {
        existingBodyPayload: { generatedAt: originalAt, count: 1, bodies: { expired: record } },
        existingStorageMode: "shards-v1",
        previousEntries: [stale],
        nowMs: Date.parse(at),
      },
    );
    expect(pruned.payload.bodies).toEqual({});
    expect(pruned.health.bodyPruned).toBe(1);
    expect(pruned.health.bodyRetentionEligible).toBe(0);
  });

  it.each([
    ["disabled", { ENABLE_BODY_QUEUE: "0" }],
    ["missing-binding", { BODY_QUEUE: undefined }],
  ] as const)("persists identity changes in %s Queue mode", async (mode, overrides) => {
    const former = feedEntry("former", "github-copilot", "https://github.blog/example", originalAt);
    const winner = feedEntry("winner", "github-blog-ai", former.url, at);
    const result = await runBodyPipeline(
      baseEnv(overrides),
      [winner], null, at, DEPLOYED_PUBLISHER_FINGERPRINT,
      {
        existingBodyPayload: { generatedAt: originalAt, count: 1, bodies: { former: record } },
        existingStorageMode: "shards-v1",
        previousEntries: [former],
        nowMs: Date.parse(at),
      },
    );
    expect(result.health.bodyQueueMode).toBe(mode);
    expect(result.changed).toBe(true);
    expect(result.payload.bodies).toEqual({ winner: record });
    expect(result.health.bodyShardBytes).toEqual(serializedShardByteLengths(result.payload));
  });

  it("preserves an inherited record when an unrelated KV read fails", async () => {
    const former = feedEntry("former", "openai-news", "https://openai.com/index/example", originalAt);
    const winner = feedEntry("winner", "openai-blog", former.url, at);
    const missing = feedEntry("missing", "openai-blog", "https://openai.com/index/another", at);
    const result = await runBodyPipeline(
      baseEnv({
        SUMMARY_CACHE: {
          get: async () => { throw new Error("transient KV read failure"); },
          put: async () => {},
        },
        BODY_LOOKUP_CAP: "1",
        CHAT_LOOKUP_CAP: "0",
      }),
      [winner, missing], null, at, DEPLOYED_PUBLISHER_FINGERPRINT,
      {
        existingBodyPayload: { generatedAt: originalAt, count: 1, bodies: { former: record } },
        existingStorageMode: "shards-v1",
        previousEntries: [former],
        nowMs: Date.parse(at),
      },
    );
    expect(result.health.bodyQueueMode).toBe("error");
    expect(result.changed).toBe(true);
    expect(result.payload.bodies).toEqual({ winner: record });
  });

  it("rejects ambiguous canonical winners before touching stored records", () => {
    const prior = feedEntry("prior", "github-copilot", "https://github.blog/example", originalAt);
    const one = feedEntry("one", "github-blog-ai", prior.url, at);
    const two = feedEntry("two", "github-copilot", `${prior.url}?utm_source=feed`, at);
    expect(() => buildCanonicalBodyAliases([prior], [one, two]))
      .toThrow(/ambiguous canonical body winner/);
  });

  it("rejects two distinct stored aliases even when the destination has no body yet", () => {
    const first = feedEntry("first", "github-copilot", "https://github.blog/example", originalAt);
    const second = feedEntry("second", "github-blog-ai", `${first.url}?utm_source=second`, originalAt);
    const winner = feedEntry("winner", "github-copilot", first.url, at);
    const aliases = buildCanonicalBodyAliases([first, second], [winner]);
    expect(() => reconcileBodyIdentity(
      {
        generatedAt: originalAt,
        count: 2,
        bodies: { first: record, second: { ...record, bodyJa: "異なる本文を保存していた。" } },
      },
      aliases,
      new Set(["winner"]),
      at,
      [first, second],
      [winner],
    )).toThrow(/conflicting stored body records for canonical winner winner/);
  });
});

describe("old consumer echoes the new fingerprint without a chat code revision", () => {
  const at = "2026-09-28T00:00:00.000Z";
  const article = entry({ id: "old-consumer", publishedAt: "2026-09-27T00:00:00.000Z" });
  const oldChat: ArticleChatTurn[] = Array.from({ length: 6 }, (_, index) => ({
    s: index % 2 === 0 ? "a" : "b",
    ja: index % 2 === 0 ? "博士、記事では何が変わるの？" : "ソラ、記事の内容を確かめよう。",
    en: index % 2 === 0 ? "Doc, what does the article say?" : "Sora, let's check the article.",
  }));
  const oldCache: BodyCacheEntry = {
    ...bodyGeneratedRecordText("old-consumer"),
    chat: oldChat,
    model: "claude-opus-4.8",
    cachedAt: at,
    publisherContractFingerprint: DEPLOYED_PUBLISHER_FINGERPRINT,
  };

  function oldBinaryKv(cache: BodyCacheEntry = oldCache): KeyValueBinding {
    return {
      get: async () => cache,
      put: async () => {},
    } as unknown as KeyValueBinding;
  }

  function storedBody(chat?: ArticleChatTurn[]): string {
    return serializeBodies({
      generatedAt: at,
      count: 1,
      bodies: {
        [article.id]: {
          ...bodyGeneratedRecordText("existing"),
          model: "legacy-import",
          generatedAt: at,
          ...(chat ? { chat } : {}),
        },
      },
    });
  }

  it("does not publish old six-turn chat when the normal body KV read accepts its prose", async () => {
    expect(validateArticleChat(oldCache.chat)).toHaveLength(6);
    const result = await runBodyPipeline(
      baseEnv({ SUMMARY_CACHE: oldBinaryKv(), BODY_LOOKUP_CAP: "1", CHAT_LOOKUP_CAP: "0" }),
      [article],
      null,
      at,
      DEPLOYED_PUBLISHER_FINGERPRINT,
      { nowMs: Date.parse(at) },
    );

    const persisted = result.payload.bodies[article.id];
    expect(persisted?.bodyJa).toBe(oldCache.bodyJa);
    expect(persisted?.bodyEn).toBe(oldCache.bodyEn);
    expect(persisted?.chat).toBeUndefined();
    expect(result.health.chatCompatibilityRejected).toBe(1);
    expect(result.health.chatRepairCandidates).toBe(1);
    expect(result.health.chatRepairEnqueued).toBe(1);
    expect(result.health.chatRepairPendingIds).toEqual([article.id]);
    expect(result.health.bodyMergePendingIds).toEqual([]);
  });

  it("does not graft old six-turn chat from chat-only KV onto existing prose", async () => {
    const existingContent = storedBody();
    const result = await runBodyPipeline(
      baseEnv({ SUMMARY_CACHE: oldBinaryKv(), BODY_LOOKUP_CAP: "0", CHAT_LOOKUP_CAP: "1" }),
      [article],
      existingContent,
      at,
      DEPLOYED_PUBLISHER_FINGERPRINT,
      { nowMs: Date.parse(at) },
    );

    const persisted = result.payload.bodies[article.id];
    expect(persisted?.bodyJa).toBe(bodyGeneratedRecordText("existing").bodyJa);
    expect(persisted?.bodyEn).toBe(bodyGeneratedRecordText("existing").bodyEn);
    expect(persisted?.chat).toBeUndefined();
    expect(result.health.chatCompatibilityRejected).toBe(1);
    expect(result.health.chatRepairCandidates).toBe(1);
    expect(result.health.chatRepairEnqueued).toBe(1);
    expect(result.health.chatRepairPendingIds).toEqual([article.id]);
  });

  it("leaves already-published revision-less JA/EN six-turn chat intact", async () => {
    const existingContent = storedBody(oldChat);
    const result = await runBodyPipeline(
      baseEnv({ SUMMARY_CACHE: oldBinaryKv(), BODY_LOOKUP_CAP: "0", CHAT_LOOKUP_CAP: "1" }),
      [article],
      existingContent,
      at,
      DEPLOYED_PUBLISHER_FINGERPRINT,
      { nowMs: Date.parse(at) },
    );

    const persisted = result.payload.bodies[article.id];
    expect(persisted?.chat).toEqual(oldChat);
    expect(persisted?.chat?.map((turn) => turn.ja)).toEqual(oldChat.map((turn) => turn.ja));
    expect(persisted?.chat?.map((turn) => turn.en)).toEqual(oldChat.map((turn) => turn.en));
    expect(result.health.chatRepairEnqueued).toBe(0);
  });

  const newChat: ArticleChatTurn[] = oldChat.map((turn) => ({
    ...turn,
    ja: turn.s === "a" ? "ポコの記事に関する質問です。" : "TECHガイドが記事の内容で答えます。",
    en: turn.s === "a" ? "Poko asks about the article." : "TECH Guide answers from the article.",
  }));
  const newCache: BodyCacheEntry = {
    ...oldCache,
    chat: newChat,
    articleChatRevision: DEPLOYED_ARTICLE_CHAT_REVISION,
  };

  it("accepts only the compiled revision in both normal and chat-only KV reads", async () => {
    const normal = await runBodyPipeline(
      baseEnv({ SUMMARY_CACHE: oldBinaryKv(newCache), BODY_LOOKUP_CAP: "1", CHAT_LOOKUP_CAP: "0" }),
      [article],
      null,
      at,
      DEPLOYED_PUBLISHER_FINGERPRINT,
      { nowMs: Date.parse(at) },
    );
    expect(normal.payload.bodies[article.id]?.chat).toEqual(newChat);
    expect(normal.health.chatRepairEnqueued).toBe(0);

    const existingContent = storedBody();
    const graft = await runBodyPipeline(
      baseEnv({ SUMMARY_CACHE: oldBinaryKv(newCache), BODY_LOOKUP_CAP: "0", CHAT_LOOKUP_CAP: "1" }),
      [article],
      existingContent,
      at,
      DEPLOYED_PUBLISHER_FINGERPRINT,
      { nowMs: Date.parse(at) },
    );
    const persisted = graft.payload.bodies[article.id];
    expect(persisted?.chat).toEqual(newChat);
    expect(persisted?.bodyJa).toBe(bodyGeneratedRecordText("existing").bodyJa);
    expect(persisted?.bodyEn).toBe(bodyGeneratedRecordText("existing").bodyEn);
    expect(graft.health.chatRepairEnqueued).toBe(0);
  });

  it("rejects an old binary overwrite and re-enqueues a bounded repair that grafts on the next run", async () => {
    let kvRecord = oldCache;
    const sent: BodyJob[] = [];
    const env = baseEnv({
      SUMMARY_CACHE: {
        get: async () => kvRecord,
      } as unknown as KeyValueBinding,
      BODY_QUEUE: {
        sendBatch: async (batch: { body: BodyJob }[]) => {
          sent.push(...batch.map((message) => message.body));
        },
      } as unknown as QueueBatchBinding<BodyJob>,
      BODY_LOOKUP_CAP: "0",
      CHAT_LOOKUP_CAP: "1",
    });
    const existingContent = storedBody();

    const rejected = await runBodyPipeline(
      env,
      [article],
      existingContent,
      at,
      DEPLOYED_PUBLISHER_FINGERPRINT,
      { nowMs: Date.parse(at) },
    );
    expect(rejected.changed).toBe(false);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.publisherContractFingerprint).toBe(DEPLOYED_PUBLISHER_FINGERPRINT);
    expect(rejected.health.chatRepairPendingIds).toEqual([article.id]);
    expect(rejected.health.bodyMergePendingIds).toEqual([]);

    kvRecord = newCache;
    const repaired = await runBodyPipeline(
      env,
      [article],
      existingContent,
      "2026-09-28T01:00:00.000Z",
      DEPLOYED_PUBLISHER_FINGERPRINT,
      {
        previousChatRepairIds: rejected.health.chatRepairPendingIds,
        nowMs: Date.parse("2026-09-28T01:00:00.000Z"),
      },
    );
    expect(repaired.payload.bodies[article.id]).toMatchObject({
      ...bodyGeneratedRecordText("existing"),
      chat: newChat,
    });
    expect(sent).toHaveLength(1);
    expect(repaired.health.chatRepairPendingIds).toEqual([]);

    // A later overwrite cannot replace the already-published Poko six turns.
    kvRecord = oldCache;
    const preserved = await runBodyPipeline(
      env,
      [article],
      serializeBodies(repaired.payload),
      "2026-09-28T02:00:00.000Z",
      DEPLOYED_PUBLISHER_FINGERPRINT,
      { nowMs: Date.parse("2026-09-28T02:00:00.000Z") },
    );
    expect(preserved.payload.bodies[article.id]?.chat)
      .toEqual(newChat);
  });

  it("gives a pending repair one KV lookup on a miss before returning it to the next window", async () => {
    const existingContent = storedBody();
    const missingKv = {
      get: async () => null,
    } as unknown as KeyValueBinding;
    const pending = await runBodyPipeline(
      baseEnv({ SUMMARY_CACHE: missingKv, BODY_LOOKUP_CAP: "0", CHAT_LOOKUP_CAP: "1" }),
      [article],
      existingContent,
      at,
      DEPLOYED_PUBLISHER_FINGERPRINT,
      { nowMs: Date.parse(at), previousChatRepairIds: [article.id] },
    );
    expect(pending.health.chatLookupCount).toBe(1);
    expect(pending.health.chatRepairEnqueued).toBe(0);
    expect(pending.health.chatRepairPendingIds).toEqual([]);

    const next = await runBodyPipeline(
      baseEnv({ SUMMARY_CACHE: missingKv, BODY_LOOKUP_CAP: "0", CHAT_LOOKUP_CAP: "1" }),
      [article],
      existingContent,
      "2026-09-28T01:00:00.000Z",
      DEPLOYED_PUBLISHER_FINGERPRINT,
      { nowMs: Date.parse("2026-09-28T01:00:00.000Z") },
    );
    expect(next.health.chatRepairEnqueued).toBe(1);
    expect(next.health.chatRepairPendingIds).toEqual([article.id]);
  });

  it.each([
    ["old publisher fingerprint", `sha256:${"e".repeat(64)}`],
    ["unversioned cache", undefined],
    ["wrong compiled revision", DEPLOYED_PUBLISHER_FINGERPRINT],
  ])("rejects %s even when six bilingual turns are present", async (_label, fingerprint) => {
    const cache: BodyCacheEntry = {
      ...newCache,
      publisherContractFingerprint: fingerprint,
      ...(fingerprint === DEPLOYED_PUBLISHER_FINGERPRINT ? { articleChatRevision: "another-consumer-build" } : {}),
    };
    const existingContent = storedBody();
    const result = await runBodyPipeline(
      baseEnv({ SUMMARY_CACHE: oldBinaryKv(cache), BODY_LOOKUP_CAP: "0", CHAT_LOOKUP_CAP: "1" }),
      [article],
      existingContent,
      at,
      DEPLOYED_PUBLISHER_FINGERPRINT,
      { nowMs: Date.parse(at) },
    );
    expect(result.payload.bodies[article.id]?.chat).toBeUndefined();
    expect(result.health.chatCompatibilityRejected).toBe(1);
    expect(result.health.chatRepairEnqueued).toBe(1);
  });

  it("bounds repair to the shared body Queue allowance even when chat lookup sees more misses", async () => {
    const articles = Array.from({ length: 6 }, (_, index) =>
      entry({ id: `missing-chat-${index}`, publishedAt: `2026-09-${String(20 + index).padStart(2, "0")}T00:00:00.000Z` }));
    const existing = serializeBodies({
      generatedAt: at,
      count: articles.length,
      bodies: Object.fromEntries(articles.map((item) =>
        [item.id, { ...bodyGeneratedRecordText(item.id), model: "legacy-import", generatedAt: at }])),
    });
    const result = await runBodyPipeline(
      baseEnv({ SUMMARY_CACHE: { get: async () => null } as unknown as KeyValueBinding, BODY_LOOKUP_CAP: "0", CHAT_LOOKUP_CAP: "6", BODY_ENQUEUE_MAX_NEW: "2" }),
      articles,
      existing,
      at,
      DEPLOYED_PUBLISHER_FINGERPRINT,
      { nowMs: Date.parse(at), enqueueCap: 2 },
    );
    expect(result.health.chatLookupCount).toBe(6);
    expect(result.health.bodyEnqueueCandidates).toBe(2);
    expect(result.health.bodyEnqueued).toBe(2);
    expect(result.health.chatRepairEnqueued).toBe(2);
    expect(result.health.chatRepairPendingIds).toHaveLength(2);
    expect(result.health.bodyMergePendingIds).toEqual([]);
  });

  /** One run over `chatless` articles whose body has no chat and `bodyless` ones without a body. */
  const runWithMissing = (
    { enqueueCap, chatless, bodyless }: { enqueueCap: number; chatless: number; bodyless: number },
    cached: (key: string) => BodyCacheEntry | null = () => null,
    previousChatRepairIds: string[] = [],
  ) => {
    const articles = (prefix: string, length: number) => Array.from({ length }, (_, index) =>
      entry({ id: `${prefix}-${index}`, publishedAt: `2026-09-${10 + index}T00:00:00.000Z` }));
    const missingChat = articles("missing-chat", chatless);
    return runBodyPipeline(
      baseEnv({ SUMMARY_CACHE: { get: async (key: string) => cached(key) } as unknown as KeyValueBinding, BODY_LOOKUP_CAP: "12", CHAT_LOOKUP_CAP: "12" }),
      [...missingChat, ...articles("missing-body", bodyless)],
      serializeBodies({
        generatedAt: at,
        count: missingChat.length,
        bodies: Object.fromEntries(missingChat.map((item) =>
          [item.id, { ...bodyGeneratedRecordText(item.id), model: "legacy-import", generatedAt: at }])),
      }),
      at,
      DEPLOYED_PUBLISHER_FINGERPRINT,
      { nowMs: Date.parse(at), enqueueCap, previousChatRepairIds },
    );
  };

  it.each([
    // An article without a body comes before a chat for one that has its body:
    // while new bodies fill the allowance, no slot goes to a repair.
    { enqueueCap: 12, chatless: 12, bodyless: 12, repairs: 0, newBodies: 12 },
    { enqueueCap: 5, chatless: 12, bodyless: 12, repairs: 0, newBodies: 5 },
    { enqueueCap: 1, chatless: 12, bodyless: 12, repairs: 0, newBodies: 1 },
    { enqueueCap: 5, chatless: 1, bodyless: 12, repairs: 0, newBodies: 5 },
    { enqueueCap: 5, chatless: 0, bodyless: 12, repairs: 0, newBodies: 5 },
    // Repairs get the slots new bodies leave empty, five at most.
    { enqueueCap: 5, chatless: 12, bodyless: 1, repairs: 4, newBodies: 1 },
    { enqueueCap: 5, chatless: 12, bodyless: 3, repairs: 2, newBodies: 3 },
    { enqueueCap: 12, chatless: 12, bodyless: 2, repairs: 5, newBodies: 2 },
  ])("splits $enqueueCap slots between $chatless articles without a chat and $bodyless without a body", async ({ repairs, newBodies, ...missing }) => {
    const { health } = await runWithMissing(missing);
    expect(health.chatRepairEnqueued).toBe(repairs);
    expect(health.bodyMergePendingIds).toHaveLength(newBodies);
    expect(health.bodyEnqueued).toBe(repairs + newBodies);
  });

  it("repairs other chats first when the last repairs still left none", async () => {
    // Two chats that fail every time would hold both repair slots for good otherwise.
    const failing = ["missing-chat-0", "missing-chat-1"];
    const failingKeys = await Promise.all(failing.map((id) => bodyCacheKeyForUrl(`https://example.com/${id}`)));
    const { health } = await runWithMissing(
      { enqueueCap: 5, chatless: 4, bodyless: 3 },
      (key) => (failingKeys.includes(key) ? { ...newCache, chat: undefined } : null),
      failing,
    );
    expect(health.chatRepairPendingIds).toEqual(["missing-chat-2", "missing-chat-3"]);
  });

  it("exposes incompatible chat as a release STOP when its source cannot support regeneration", async () => {
    const articleWithoutSummary = entry({ ...article, summaryJa: PENDING_JA, summaryEn: "" });
    const existingContent = storedBody();
    const result = await runBodyPipeline(
      baseEnv({ SUMMARY_CACHE: oldBinaryKv(), BODY_LOOKUP_CAP: "0", CHAT_LOOKUP_CAP: "1" }),
      [articleWithoutSummary],
      existingContent,
      at,
      DEPLOYED_PUBLISHER_FINGERPRINT,
      { nowMs: Date.parse(at) },
    );
    expect(result.health.chatCompatibilityRejected).toBe(1);
    expect(result.health.chatRepairBlocked).toBe(1);
    expect(result.health.chatRepairCandidates).toBe(0);
    expect(result.health.chatRepairEnqueued).toBe(0);
    expect(result.payload.bodies[article.id]?.bodyJa)
      .toBe(bodyGeneratedRecordText("existing").bodyJa);
  });

  it("reports missing-chat work without claiming repair when the shared Queue allowance is zero", async () => {
    const existingContent = storedBody();
    const result = await runBodyPipeline(
      baseEnv({ SUMMARY_CACHE: oldBinaryKv(), BODY_LOOKUP_CAP: "0", CHAT_LOOKUP_CAP: "1" }),
      [article],
      existingContent,
      at,
      DEPLOYED_PUBLISHER_FINGERPRINT,
      { nowMs: Date.parse(at), enqueueCap: 0 },
    );
    expect(result.health.chatCompatibilityRejected).toBe(1);
    expect(result.health.chatRepairCandidates).toBe(1);
    expect(result.health.chatRepairEnqueued).toBe(0);
    expect(result.health.bodyEnqueued).toBe(0);
    expect(result.payload.bodies[article.id]?.chat).toBeUndefined();
  });
});

describe("runBodyPipeline: budget enforcement integration (LL-411)", () => {
  const GENERATED_AT = "2026-07-25T00:00:00.000Z";
  const shardBytes = (payload: BodiesPayload) =>
    serializedShardByteLengths(payload).reduce((sum, bytes) => sum + bytes, 0);
  const pipelineEntries: NormalizedEntry[] = [
    entry({
      id: "ever",
      evergreen: true,
      importance: 1,
      publishedAt: "2020-01-01T00:00:00.000Z",
      collectedAt: "2020-01-01T00:00:00.000Z",
    }),
    entry({
      id: "imp3",
      importance: 3,
      publishedAt: "2026-07-01T00:00:00.000Z",
      collectedAt: "2026-07-01T00:00:00.000Z",
    }),
    entry({
      id: "imp2",
      importance: 2,
      publishedAt: "2026-06-01T00:00:00.000Z",
      collectedAt: "2026-06-01T00:00:00.000Z",
    }),
    entry({
      id: "imp1-new",
      importance: 1,
      publishedAt: "2026-07-20T00:00:00.000Z",
      collectedAt: "2026-07-20T00:00:00.000Z",
    }),
    entry({
      id: "imp1-old",
      importance: 1,
      publishedAt: "2026-07-02T00:00:00.000Z",
      collectedAt: "2026-07-02T00:00:00.000Z",
    }),
  ];

  function fullExistingBodies(): string {
    const bodies: BodiesPayload["bodies"] = {};
    for (const e of pipelineEntries) {
      bodies[e.id] = {
        ...bodyGeneratedRecordText(e.id),
        model: "claude-opus-4.8",
        generatedAt: "2026-07-24T00:00:00.000Z",
      };
    }
    return serializeBodies({ generatedAt: "2026-07-24T00:00:00.000Z", count: pipelineEntries.length, bodies });
  }

  it("target を超えた分だけ最古の importance-1 を budget prune し、telemetry に反映する", async () => {
    const existingContent = fullExistingBodies();
    const full = parseBodies(existingContent);
    // Target between "4 records" and "5 records" worth of bytes, forcing
    // exactly one (the oldest importance-1) removal.
    const fourOnly: BodiesPayload = {
      generatedAt: full.generatedAt,
      count: 4,
      bodies: Object.fromEntries(
        Object.entries(full.bodies).filter(([id]) => id !== "imp1-old"),
      ),
    };
    const target = Math.round(
      (shardBytes(fourOnly) + shardBytes(full)) / 2,
    );

    const env = baseEnv({ BODY_BUDGET_TARGET_BYTES: String(target) });
    const result = await runBodyPipeline(
      env,
      pipelineEntries,
      existingContent,
      GENERATED_AT,
      `sha256:${"a".repeat(64)}`,
    );

    expect(result.health.bodyBudgetTargetBytes).toBe(target);
    expect(result.health.bodyBudgetPruned).toBe(1);
    expect(result.health.bodyBudgetEvictedIds).toEqual(["imp1-old"]);
    expect(result.health.bodyBudgetBytes).toBeLessThanOrEqual(target);
    expect(result.health.bodiesTotal).toBe(4);
    expect(result.changed).toBe(true);

    const finalPayload = result.payload;
    expect(finalPayload.bodies.ever).toBeDefined();
    expect(finalPayload.bodies.imp3).toBeDefined();
    expect(finalPayload.bodies.imp2).toBeDefined();
    expect(finalPayload.bodies["imp1-new"]).toBeDefined();
    expect(finalPayload.bodies["imp1-old"]).toBeUndefined();
  });

  it("前回 budget-evicted な id は次回 run で再 enqueue されない", async () => {
    const existingContent = fullExistingBodies();
    const full = parseBodies(existingContent);
    const fourOnly: BodiesPayload = {
      generatedAt: full.generatedAt,
      count: 4,
      bodies: Object.fromEntries(
        Object.entries(full.bodies).filter(([id]) => id !== "imp1-old"),
      ),
    };
    const target = Math.round(
      (shardBytes(fourOnly) + shardBytes(full)) / 2,
    );

    const run1 = await runBodyPipeline(
      baseEnv({ BODY_BUDGET_TARGET_BYTES: String(target) }),
      pipelineEntries,
      existingContent,
      GENERATED_AT,
      `sha256:${"a".repeat(64)}`,
    );
    expect(run1.health.bodyBudgetEvictedIds).toEqual(["imp1-old"]);

    // Run 2: imp1-old is still retention-eligible (importance 1, within 30
    // days) and now lacks a body -- it WOULD be the only enqueue candidate.
    // With the previous run's eviction fed back in, it must be excluded.
    const run2 = await runBodyPipeline(
      baseEnv({ BODY_BUDGET_TARGET_BYTES: String(target) }),
      pipelineEntries,
      serializeBodies(run1.payload),
      "2026-07-25T01:00:00.000Z",
      `sha256:${"a".repeat(64)}`,
      { previousBudgetEvictedIds: run1.health.bodyBudgetEvictedIds },
    );

    expect(run2.enqueued).toBe(run2.health.chatRepairEnqueued);
    expect(run2.health.bodyMergePendingIds).toEqual([]);
    expect(run2.health.chatRepairPendingIds).not.toContain("imp1-old");
    expect(run2.health.bodyBudgetPruned).toBe(0); // already at/under target, nothing new to prune
  });

  it("previousBudgetEvictedIds を渡さない場合は従来どおり再候補化される (後方互換)", async () => {
    const existingContent = fullExistingBodies();
    const full = parseBodies(existingContent);
    const fourOnly: BodiesPayload = {
      generatedAt: full.generatedAt,
      count: 4,
      bodies: Object.fromEntries(
        Object.entries(full.bodies).filter(([id]) => id !== "imp1-old"),
      ),
    };
    const bodiesWithoutOld = serializeBodies(fourOnly);

    const run = await runBodyPipeline(
      baseEnv({ BODY_ENQUEUE_MAX_NEW: "5", BODY_LOOKUP_CAP: "5" }),
      pipelineEntries,
      bodiesWithoutOld,
      "2026-07-25T02:00:00.000Z",
      `sha256:${"a".repeat(64)}`,
    );
    // No exclusion supplied: imp1-old (missing body, retention-eligible) is a
    // legitimate candidate and gets enqueued.
    expect(run.health.bodyEnqueueCandidates).toBeGreaterThan(0);
  });

  it("run1 で prune された id は run2 で新規 prune が 0 件でも telemetry へ持ち越され、run3 でも再候補化されない (LL-411 follow-up: cross-run state loss)", async () => {
    const existingContent = fullExistingBodies();
    const full = parseBodies(existingContent);
    const fourOnly: BodiesPayload = {
      generatedAt: full.generatedAt,
      count: 4,
      bodies: Object.fromEntries(
        Object.entries(full.bodies).filter(([id]) => id !== "imp1-old"),
      ),
    };
    const target = Math.round(
      (shardBytes(fourOnly) + shardBytes(full)) / 2,
    );
    const env = baseEnv({ BODY_BUDGET_TARGET_BYTES: String(target) });

    // Run 1: imp1-old gets pruned by budget for the first time.
    const run1 = await runBodyPipeline(
      env,
      pipelineEntries,
      existingContent,
      GENERATED_AT,
      `sha256:${"a".repeat(64)}`,
    );
    expect(run1.health.bodyBudgetPruned).toBe(1);
    expect(run1.health.bodyBudgetEvictedIds).toEqual(["imp1-old"]);

    // Run 2: reads run1's persisted evicted ids and excludes imp1-old from
    // candidates, so nothing new is generated/merged/pruned THIS run (the
    // 4-record payload is already at/under target). A naive implementation
    // that only reports THIS run's fresh prunedIds would write back an EMPTY
    // evicted-ids list here, silently forgetting imp1-old. The fix must
    // still report it (carried forward), because it is still live,
    // retention-eligible, missing a body, and still the lowest-priority tier.
    // The next run reads the last committed shard payload, not an empty
    // write from a no-change run.
    const run2 = await runBodyPipeline(
      env,
      pipelineEntries,
      serializeBodies(run1.payload),
      "2026-07-25T01:00:00.000Z",
      `sha256:${"a".repeat(64)}`,
      { previousBudgetEvictedIds: run1.health.bodyBudgetEvictedIds },
    );
    expect(run2.enqueued).toBe(run2.health.chatRepairEnqueued);
    expect(run2.health.bodyMergePendingIds).toEqual([]);
    expect(run2.health.chatRepairPendingIds).not.toContain("imp1-old");
    expect(run2.health.bodyBudgetPruned).toBe(0); // nothing NEW pruned this run
    expect(run2.changed).toBe(false); // nothing changed, no new commit
    expect(run2.health.bodyBudgetEvictedIds).toEqual(["imp1-old"]); // still persisted, not emptied

    // Run 3: reads run2's (correctly non-empty) evicted ids and still
    // excludes imp1-old. Without the fix, run2 would have hand run3 an empty
    // list, imp1-old would become a fresh candidate again, get enqueued,
    // regenerated, merged, and evicted again -- the every-other-run waste
    // loop the parent review flagged.
    const run3 = await runBodyPipeline(
      env,
      pipelineEntries,
      serializeBodies(run1.payload), // still the last actually-committed content
      "2026-07-25T02:00:00.000Z",
      `sha256:${"a".repeat(64)}`,
      { previousBudgetEvictedIds: run2.health.bodyBudgetEvictedIds },
    );
    expect(run3.enqueued).toBe(run3.health.chatRepairEnqueued);
    expect(run3.health.bodyMergePendingIds).toEqual([]);
    expect(run3.health.chatRepairPendingIds).not.toContain("imp1-old");
    expect(run3.health.bodyBudgetEvictedIds).toEqual(["imp1-old"]);
  });

  it("disabled/missing-binding/error mode でも previousBudgetEvictedIds を持ち越す", async () => {
    const existingContent = fullExistingBodies();
    const full = parseBodies(existingContent);
    const fourOnly: BodiesPayload = {
      generatedAt: full.generatedAt,
      count: 4,
      bodies: Object.fromEntries(
        Object.entries(full.bodies).filter(([id]) => id !== "imp1-old"),
      ),
    };
    const withoutOld = serializeBodies(fourOnly);

    const disabledRun = await runBodyPipeline(
      baseEnv({ ENABLE_BODY_QUEUE: "0" }),
      pipelineEntries,
      withoutOld,
      "2026-07-25T03:00:00.000Z",
      `sha256:${"a".repeat(64)}`,
      { previousBudgetEvictedIds: ["imp1-old"] },
    );
    expect(disabledRun.health.bodyQueueMode).toBe("disabled");
    // A transient mode flip (e.g. ENABLE_BODY_QUEUE briefly "0") must not
    // silently forget imp1-old: it is still live, retention-eligible,
    // missing a body, and still lowest-priority.
    expect(disabledRun.health.bodyBudgetEvictedIds).toEqual(["imp1-old"]);

    const missingBindingRun = await runBodyPipeline(
      { ...baseEnv({}), BODY_QUEUE: undefined },
      pipelineEntries,
      withoutOld,
      "2026-07-25T04:00:00.000Z",
      `sha256:${"a".repeat(64)}`,
      { previousBudgetEvictedIds: ["imp1-old"] },
    );
    expect(missingBindingRun.health.bodyQueueMode).toBe("missing-binding");
    expect(missingBindingRun.health.bodyBudgetEvictedIds).toEqual(["imp1-old"]);
  });

  it("stale/promoted な previousBudgetEvictedIds は disabled/error mode でも掃除される", async () => {
    const existingContent = fullExistingBodies();
    const full = parseBodies(existingContent);
    const withoutOld: BodiesPayload = {
      generatedAt: full.generatedAt,
      count: 4,
      bodies: Object.fromEntries(
        Object.entries(full.bodies).filter(([id]) => id !== "imp1-old"),
      ),
    };
    const disabledRun = await runBodyPipeline(
      baseEnv({ ENABLE_BODY_QUEUE: "0" }),
      pipelineEntries,
      serializeBodies(withoutOld),
      "2026-07-25T05:00:00.000Z",
      `sha256:${"a".repeat(64)}`,
      {
        previousBudgetEvictedIds: [
          "imp1-old", // still valid: keep
          "no-such-entry", // no longer live/eligible: drop
          "ever", // present, still evergreen: not lowest-rank, drop (promotion)
        ],
      },
    );
    expect(disabledRun.health.bodyBudgetEvictedIds).toEqual(["imp1-old"]);
  });

  it("importance 1 の prune だけでは足りず importance 2 まで prune しても importance 3 / evergreen は保持される (tier fallback, LL-411 follow-up 2)", async () => {
    const existingContent = fullExistingBodies();
    const full = parseBodies(existingContent);
    // Removing only imp1-old + imp1-new (leaving imp2+imp3+ever) is NOT
    // enough; the target sits strictly between "3 records left" and
    // "2 records left" bytes, forcing imp2 to be pruned too -- but imp3 and
    // evergreen (both higher priority than imp2) must survive untouched.
    const threeRemain: BodiesPayload = {
      generatedAt: full.generatedAt,
      count: 3,
      bodies: Object.fromEntries(
        Object.entries(full.bodies).filter(([id]) => id === "imp2" || id === "imp3" || id === "ever"),
      ),
    };
    const twoRemain: BodiesPayload = {
      generatedAt: full.generatedAt,
      count: 2,
      bodies: Object.fromEntries(
        Object.entries(full.bodies).filter(([id]) => id === "imp3" || id === "ever"),
      ),
    };
    const target = Math.round(
      (shardBytes(threeRemain) + shardBytes(twoRemain)) / 2,
    );

    const run = await runBodyPipeline(
      baseEnv({ BODY_BUDGET_TARGET_BYTES: String(target) }),
      pipelineEntries,
      existingContent,
      GENERATED_AT,
      `sha256:${"a".repeat(64)}`,
    );

    expect(run.health.bodyBudgetPruned).toBe(3);
    expect([...run.health.bodyBudgetEvictedIds].sort()).toEqual(["imp1-new", "imp1-old", "imp2"]);
    expect(run.health.bodyBudgetBytes).toBeLessThanOrEqual(target);
    const finalPayload = run.payload;
    expect(finalPayload.bodies.imp3).toBeDefined();
    expect(finalPayload.bodies.ever).toBeDefined();
    expect(finalPayload.bodies.imp2).toBeUndefined();
    expect(finalPayload.bodies["imp1-new"]).toBeUndefined();
    expect(finalPayload.bodies["imp1-old"]).toBeUndefined();
  });

  it("evergreen が last-resort として prune された場合も 3-run 分 telemetry へ persist され、再候補化されない (evergreen eviction, LL-411 follow-up 2)", async () => {
    const existingContent = fullExistingBodies();
    const full = parseBodies(existingContent);
    const emptyPayload: BodiesPayload = { generatedAt: full.generatedAt, count: 0, bodies: {} };
    const emptyBytes = shardBytes(emptyPayload);
    // Far below even a single record's byte size -- forces ALL 5 entries
    // (including "ever", the evergreen record) to be pruned as a last resort.
    const target = emptyBytes + 10;

    // Run 1: everything, including evergreen, is pruned for the first time.
    const run1 = await runBodyPipeline(
      baseEnv({ BODY_BUDGET_TARGET_BYTES: String(target) }),
      pipelineEntries,
      existingContent,
      GENERATED_AT,
      `sha256:${"a".repeat(64)}`,
    );
    expect(run1.health.bodyBudgetPruned).toBe(5);
    expect([...run1.health.bodyBudgetEvictedIds].sort()).toEqual(
      ["ever", "imp1-new", "imp1-old", "imp2", "imp3"],
    );
    expect(run1.health.bodiesTotal).toBe(0);

    // Run 2: with run1's eviction fed back in, every entry (including "ever")
    // is already excluded, so nothing new is generated/merged/pruned.
    const run2 = await runBodyPipeline(
      baseEnv({ BODY_BUDGET_TARGET_BYTES: String(target) }),
      pipelineEntries,
      serializeBodies(run1.payload),
      "2026-07-25T06:00:00.000Z",
      `sha256:${"a".repeat(64)}`,
      { previousBudgetEvictedIds: run1.health.bodyBudgetEvictedIds },
    );
    expect(run2.enqueued).toBe(0);
    expect(run2.health.bodyBudgetPruned).toBe(0);
    expect([...run2.health.bodyBudgetEvictedIds].sort()).toEqual(
      ["ever", "imp1-new", "imp1-old", "imp2", "imp3"],
    );

    // Run 3: "ever" is STILL excluded. A fixed "rank !== 3 releases" carry
    // forward check (round 2's original design) would have released "ever"
    // (rank 0, always !== 3) unconditionally every run, re-admitting it as a
    // fresh candidate and recreating the every-other-run waste loop this
    // fix exists to prevent -- just for the evergreen tier instead of
    // importance==1.
    const run3 = await runBodyPipeline(
      baseEnv({ BODY_BUDGET_TARGET_BYTES: String(target) }),
      pipelineEntries,
      serializeBodies(run1.payload),
      "2026-07-25T07:00:00.000Z",
      `sha256:${"a".repeat(64)}`,
      { previousBudgetEvictedIds: run2.health.bodyBudgetEvictedIds },
    );
    expect(run3.enqueued).toBe(0);
    expect([...run3.health.bodyBudgetEvictedIds].sort()).toEqual(
      ["ever", "imp1-new", "imp1-old", "imp2", "imp3"],
    );
  });
});

describe("editorial stage 2 on the publisher side (importance 3 only)", () => {
  const at = "2026-12-25T12:00:00.000Z";
  const nowMs = Date.parse(at);
  const SUMMARY_JA = "Cloudflare は Workers AI の新しいモデルを公開したと発表した。既存のバインディングから呼び出せ、無料枠の範囲で試せると説明されている。";
  const SUMMARY_EN = "Cloudflare announced a new model on Workers AI. It can be called through the existing binding and tried within the free tier, the announcement says.";
  const ANALYSIS_JA = "既存の利用者は識別子の変更だけで試せる可能性がある。\n\n一方で、応答速度は示されていない。";
  const ANALYSIS_EN = "Existing users may be able to try it by changing an identifier.\n\nHowever, response times are not given.";

  function stage2Cache(seed: string, over: Partial<BodyCacheEntry> = {}): BodyCacheEntry {
    return {
      ...bodyGeneratedRecordText(seed),
      summaryJa: SUMMARY_JA,
      summaryEn: SUMMARY_EN,
      analysisJa: ANALYSIS_JA,
      analysisEn: ANALYSIS_EN,
      analysisRelatedIds: ["past-1"],
      verifierModel: "claude-opus-5-5",
      editorialRevision: DEPLOYED_EDITORIAL_REVISION,
      model: "claude-sonnet-5-5",
      cachedAt: at,
      publisherContractFingerprint: DEPLOYED_PUBLISHER_FINGERPRINT,
      ...over,
    };
  }

  function cacheKv(cache: BodyCacheEntry): KeyValueBinding {
    return { get: async () => cache, put: async () => {} } as unknown as KeyValueBinding;
  }

  function recordingQueue(sent: BodyJob[]): QueueBatchBinding<BodyJob> {
    return {
      sendBatch: async (batch: { body: BodyJob }[]) => {
        sent.push(...batch.map((message) => message.body));
      },
    } as unknown as QueueBatchBinding<BodyJob>;
  }

  it("asks for stage 2 on new importance-3 bodies only, and sends the related past articles along", async () => {
    const sent: BodyJob[] = [];
    const tags = ["llm", "cloudflare"];
    const top = entry({ id: "imp3", importance: 3, tags, publishedAt: "2026-12-25T00:00:00.000Z" });
    const past = entry({ id: "past", importance: 2, tags, publishedAt: "2026-12-01T00:00:00.000Z" });
    const unrelated = entry({ id: "other", importance: 1, tags: ["rust"], category: "tools", publishedAt: "2026-12-24T00:00:00.000Z" });
    await runBodyPipeline(
      baseEnv({ BODY_QUEUE: recordingQueue(sent), BODY_RETENTION_DAYS: "60" }),
      [top, past, unrelated], null, at, DEPLOYED_PUBLISHER_FINGERPRINT, { nowMs },
    );
    const byId = new Map(sent.map((job) => [job.entry.id, job]));
    expect([...byId.keys()].sort()).toEqual(["imp3", "other", "past"]);
    expect(byId.get("imp3")?.editorial).toEqual({
      stage: 2,
      related: [{
        id: "past",
        title: past.titleJa,
        titleEn: past.titleEn,
        summaryJa: past.summaryJa,
        summaryEn: past.summaryEn,
        publishedAt: past.publishedAt,
      }],
    });
    // Importance 2 and below: the job is exactly what it was before stage 2.
    expect("editorial" in byId.get("past")!).toBe(false);
    expect("editorial" in byId.get("other")!).toBe(false);
  });

  it("does not ask for stage 2 on a chat repair job of an importance-3 article that already has its body", async () => {
    const sent: BodyJob[] = [];
    const top = entry({ id: "imp3-published", importance: 3, publishedAt: "2026-12-25T00:00:00.000Z" });
    const existing = serializeBodies({
      generatedAt: at,
      count: 1,
      bodies: { [top.id]: { ...bodyGeneratedRecordText("published"), model: "claude-sonnet-5-5", generatedAt: at } },
    });
    const result = await runBodyPipeline(
      baseEnv({ BODY_QUEUE: recordingQueue(sent), BODY_LOOKUP_CAP: "0", CHAT_LOOKUP_CAP: "1" }),
      [top], existing, at, DEPLOYED_PUBLISHER_FINGERPRINT, { nowMs },
    );
    expect(result.health.chatRepairEnqueued).toBe(1);
    expect(sent).toHaveLength(1);
    expect("editorial" in sent[0]!).toBe(false);
  });

  it("stores the longer summary and the analysis with a new body that carries this build's revision", async () => {
    const top = entry({ id: "imp3-new", importance: 3, publishedAt: "2026-12-25T00:00:00.000Z" });
    const cache = stage2Cache("new");
    const result = await runBodyPipeline(
      baseEnv({ SUMMARY_CACHE: cacheKv(cache), BODY_LOOKUP_CAP: "1", CHAT_LOOKUP_CAP: "0" }),
      [top], null, at, DEPLOYED_PUBLISHER_FINGERPRINT, { nowMs },
    );
    const stored = result.payload.bodies[top.id];
    expect(stored).toMatchObject({
      bodyJa: cache.bodyJa,
      bodyEn: cache.bodyEn,
      summaryJa: SUMMARY_JA,
      summaryEn: SUMMARY_EN,
      analysisJa: ANALYSIS_JA,
      analysisEn: ANALYSIS_EN,
      analysisRelatedIds: ["past-1"],
      verifierModel: "claude-opus-5-5",
      model: "claude-sonnet-5-5",
    });
    // Provenance stays in KV; the published record does not carry it.
    expect(stored).not.toHaveProperty("editorialRevision");
    // The fields survive the round trip through the stored file.
    const reread = parseBodies(serializeBodies(result.payload)).bodies[top.id];
    expect(reread?.analysisJa).toBe(ANALYSIS_JA);
  });

  it.each([
    ["no revision", { editorialRevision: undefined }],
    ["the revision of another build", { editorialRevision: `editorial-stage2.v1@sha256:${"e".repeat(64)}` }],
  ])("stores the body but none of the stage-2 fields when the KV entry has %s", async (_name, over) => {
    const top = entry({ id: "imp3-foreign", importance: 3, publishedAt: "2026-12-25T00:00:00.000Z" });
    const cache = stage2Cache("foreign", over);
    const result = await runBodyPipeline(
      baseEnv({ SUMMARY_CACHE: cacheKv(cache), BODY_LOOKUP_CAP: "1", CHAT_LOOKUP_CAP: "0" }),
      [top], null, at, DEPLOYED_PUBLISHER_FINGERPRINT, { nowMs },
    );
    const stored = result.payload.bodies[top.id]!;
    expect(stored.bodyJa).toBe(cache.bodyJa);
    for (const key of ["summaryJa", "summaryEn", "analysisJa", "analysisEn", "analysisRelatedIds", "verifierModel"]) {
      expect(stored).not.toHaveProperty(key);
    }
  });

  // 2026-12-28: the publisher copied the stage-2 fields from KV by name and the
  // list had no `writer` and no `sourceRelatedIds`. A feature article that
  // passed the independent check was stored with its 3,000+ character body and
  // its [2], [3] source numbers, but without the byline and the source list.
  it("stores the writer and the source list of a feature article with its new body", async () => {
    const top = entry({ id: "imp3-feature", importance: 3, publishedAt: "2026-12-25T00:00:00.000Z" });
    const cache = stage2Cache("feature", {
      analysisJa: undefined,
      analysisEn: undefined,
      analysisRelatedIds: undefined,
      writer: "kairo",
      sourceRelatedIds: ["past-1", "past-2"],
    });
    const result = await runBodyPipeline(
      baseEnv({ SUMMARY_CACHE: cacheKv(cache), BODY_LOOKUP_CAP: "1", CHAT_LOOKUP_CAP: "0" }),
      [top], null, at, DEPLOYED_PUBLISHER_FINGERPRINT, { nowMs },
    );
    const stored = result.payload.bodies[top.id];
    expect(stored).toMatchObject({
      bodyJa: cache.bodyJa,
      summaryJa: SUMMARY_JA,
      summaryEn: SUMMARY_EN,
      verifierModel: "claude-opus-5-5",
      writer: "kairo",
      sourceRelatedIds: ["past-1", "past-2"],
    });
    expect(stored).not.toHaveProperty("analysisJa");
    expect(stored).not.toHaveProperty("editorialRevision");
    // The byline survives the round trip through the stored file.
    const reread = parseBodies(serializeBodies(result.payload)).bodies[top.id];
    expect(reread?.writer).toBe("kairo");
    expect(reread?.sourceRelatedIds).toEqual(["past-1", "past-2"]);
  });

  it("hands every stage-2 field of a KV entry to the merge, and none without a revision", () => {
    const cache = stage2Cache("all-fields", { writer: "machida", sourceRelatedIds: ["past-1"] });
    expect(editorialCacheFieldsForMerge(cache)).toEqual({
      summaryJa: SUMMARY_JA,
      summaryEn: SUMMARY_EN,
      analysisJa: ANALYSIS_JA,
      analysisEn: ANALYSIS_EN,
      analysisRelatedIds: ["past-1"],
      verifierModel: "claude-opus-5-5",
      writer: "machida",
      sourceRelatedIds: ["past-1"],
      editorialRevision: DEPLOYED_EDITORIAL_REVISION,
      publisherContractFingerprint: DEPLOYED_PUBLISHER_FINGERPRINT,
    });
    expect(editorialCacheFieldsForMerge({ ...cache, editorialRevision: undefined })).toEqual({});
  });

  it("stores no byline from a KV entry of another build", async () => {
    const top = entry({ id: "imp3-foreign-feature", importance: 3, publishedAt: "2026-12-25T00:00:00.000Z" });
    const cache = stage2Cache("foreign-feature", {
      writer: "kairo",
      sourceRelatedIds: ["past-1"],
      editorialRevision: `editorial-stage2.v1@sha256:${"e".repeat(64)}`,
    });
    const result = await runBodyPipeline(
      baseEnv({ SUMMARY_CACHE: cacheKv(cache), BODY_LOOKUP_CAP: "1", CHAT_LOOKUP_CAP: "0" }),
      [top], null, at, DEPLOYED_PUBLISHER_FINGERPRINT, { nowMs },
    );
    const stored = result.payload.bodies[top.id]!;
    expect(stored.bodyJa).toBe(cache.bodyJa);
    expect(stored).not.toHaveProperty("writer");
    expect(stored).not.toHaveProperty("sourceRelatedIds");
  });

  it("never rewrites an importance-3 article that is already published", () => {
    const published = { ...bodyGeneratedRecordText("published"), model: "claude-sonnet-5-5", generatedAt: "2026-12-01T00:00:00.000Z" };
    const merged = mergeBodies(
      { generatedAt: at, count: 1, bodies: { a: published } },
      [{ id: "a", ...stage2Cache("regenerated") }],
      new Set(["a"]),
      at,
    );
    expect(merged.payload.bodies.a).toEqual(published);
  });

  it("drops an analysis that is cut off, and keeps the summary it came with", () => {
    const merged = mergeBodies(
      { generatedAt: at, count: 0, bodies: {} },
      [{ id: "a", ...stage2Cache("cut", { analysisEn: "Existing users may be able to try it by changing an" }) }],
      new Set(["a"]),
      at,
    );
    const stored = merged.payload.bodies.a!;
    expect(stored.summaryJa).toBe(SUMMARY_JA);
    expect(stored).not.toHaveProperty("analysisJa");
    expect(stored).not.toHaveProperty("analysisEn");
    expect(stored).not.toHaveProperty("analysisRelatedIds");
  });
});
