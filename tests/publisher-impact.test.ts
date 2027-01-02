import { describe, expect, it } from "vitest";
import {
  PUBLISHER_DATA_PATH_RE,
  MAX_DETAIL_ROUTE_GROWTH_PER_RUN,
  assertPublisherImpactGrowth,
  buildPublisherImpactPlan,
  formatPublisherImpactMarkdown,
} from "../scripts/publisher-impact.ts";
import {
  parsePublicationApprovalManifest,
  type PublicationApprovalManifest,
} from "../web/src/lib/publication-gate.ts";
import { BODY_SHARD_PATHS, serializeBodyShards, splitBodyShards } from "../web/src/lib/body-shards.ts";
import { bodyShardDigests } from "../web/src/lib/body-shard-integrity.ts";

const HEX = {
  changed: "00000000000000c1",
  body: "00000000000000b1",
  removed: "00000000000000d1",
  unchanged: "00000000000000u1".replace("u", "a"),
  warm: "00000000000000e1",
  fresh: "00000000000000f1",
} as const;

/**
 * The gate is data-driven, so the fixture manifest is too: every id the older
 * assertions expect to stay addressable is baselined, and `fresh` is left out
 * so a brand-new entry proves the planner withholds it.
 */
function manifest(
  overrides: Partial<PublicationApprovalManifest> = {},
): PublicationApprovalManifest {
  return parsePublicationApprovalManifest({
    version: 1,
    dailyReleaseLimit: 12,
    baseline: {
      capturedAt: "2026-08-11T00:00:00Z",
      ids: [HEX.changed, HEX.body, HEX.removed, HEX.unchanged, HEX.warm],
    },
    approvals: [],
    ...overrides,
  });
}

function entry(id: string, overrides: Record<string, unknown> = {}) {
  return {
    id,
    source: "official-blog",
    sourceType: "blog",
    url: `https://example.com/${id}`,
    title: `Entry ${id}`,
    titleJa: `記事 ${id}`,
    titleEn: `Entry ${id}`,
    summaryJa: `記事 ${id} の有効な日本語要約です。`,
    summaryEn: `A usable English summary for entry ${id}.`,
    lang: "en",
    publishedAt: "2026-08-12T00:00:00.000Z",
    collectedAt: "2026-08-12T00:10:00.000Z",
    tags: ["agent"],
    category: "agent-fw",
    importance: 2,
    archiveTier: "hot",
    ...overrides,
  };
}

function json(value: unknown): string {
  return `${JSON.stringify(value)}\n`;
}

function files(values: Record<string, unknown>): Map<string, string | null> {
  return new Map(Object.entries(values).map(([path, value]) => {
    if (/^data\/bodies(?:-[0-3])?\.json$/.test(path)
      && value && typeof value === "object" && "bodies" in value) {
      const bodies = (value as { bodies: Record<string, unknown> }).bodies;
      return [path, json({
        generatedAt: "2026-08-12T00:00:00.000Z",
        count: Object.keys(bodies).length,
        ...value,
      })];
    }
    return [path, json(value)];
  }));
}

describe("Publisher incremental impact plan", () => {
  it("allows only versioned monthly update artifacts and declares every route family built from them", () => {
    for (const path of BODY_SHARD_PATHS) expect(PUBLISHER_DATA_PATH_RE.test(path)).toBe(true);
    expect(PUBLISHER_DATA_PATH_RE.test("data/bodies-4.json")).toBe(false);
    expect(PUBLISHER_DATA_PATH_RE.test("data/bodies-0/../secret.json")).toBe(false);
    expect(PUBLISHER_DATA_PATH_RE.test("data/updates/_index.json")).toBe(true);
    expect(PUBLISHER_DATA_PATH_RE.test("data/updates/2026-10.json")).toBe(true);
    expect(PUBLISHER_DATA_PATH_RE.test("data/updates/../secrets.json")).toBe(false);
    const beforeFiles = files({
      "data/index.json": { generatedAt: "2026-08-12T00:00:00Z", entries: [] },
      "data/updates/_index.json": { schemaVersion: 1 },
    });
    const afterFiles = files({
      "data/index.json": { generatedAt: "2026-08-12T00:00:00Z", entries: [] },
      "data/updates/_index.json": { schemaVersion: 1 },
      "data/updates/2026-10.json": { events: [] },
    });
    const impact = buildPublisherImpactPlan({
      approvalManifest: manifest(),
      baseRef: "a".repeat(40),
      beforeFiles,
      afterFiles,
      changedPaths: ["data/updates/_index.json", "data/updates/2026-10.json"],
    });
    expect(impact.routeFamilies).toEqual(expect.arrayContaining(["digest", "major-rss", "update-json"]));
    expect(impact.changedEntryIds).toEqual([]);
  });

  it("allows the list of drawings and counts it as a change of every page with a card", () => {
    expect(PUBLISHER_DATA_PATH_RE.test("data/art-motifs.json")).toBe(true);
    expect(PUBLISHER_DATA_PATH_RE.test("data/art-motifs/x.json")).toBe(false);
    const index = { generatedAt: "2026-08-12T00:00:00Z", entries: [] };
    const impact = buildPublisherImpactPlan({
      approvalManifest: manifest(),
      baseRef: "a".repeat(40),
      beforeFiles: files({ "data/index.json": index, "data/art-motifs.json": {} }),
      afterFiles: files({ "data/index.json": index, "data/art-motifs.json": { "00000000000000c1": 2 } }),
      changedPaths: ["data/art-motifs.json"],
    });
    expect(impact.routeFamilies).toEqual(expect.arrayContaining(["home", "detail-pages", "category-pages"]));
    expect(impact.incremental.detailMode).toBe("global");
    expect(impact.incremental.shadowSafe).toBe(false);
  });
  it("keeps an entry-only change scoped to that detail while declaring all affected aggregates", () => {
    const beforeEntry = entry("00000000000000c1");
    const afterEntry = entry("00000000000000c1", { summaryEn: "Updated usable summary." });
    const beforeFiles = files({
      "data/index.json": { generatedAt: "2026-08-12T00:00:00Z", entries: [beforeEntry] },
      "data/bodies.json": { bodies: {} },
      "data/stats.json": {},
      "data/archive/_index.json": {},
    });
    const afterFiles = files({
      "data/index.json": { generatedAt: "2026-08-12T01:00:00Z", entries: [afterEntry] },
      "data/bodies.json": { bodies: {} },
      "data/stats.json": {},
      "data/archive/_index.json": {},
    });

    const plan = buildPublisherImpactPlan({
      approvalManifest: manifest(),
      baseRef: "a".repeat(40),
      beforeFiles,
      afterFiles,
      changedPaths: ["data/index.json"],
    });

    expect(plan.changedEntryIds).toEqual(["00000000000000c1"]);
    expect(plan.changedBodyIds).toEqual([]);
    expect(plan.affectedCategories).toEqual(["agent-fw"]);
    expect(plan.affectedTags).toEqual(["agent"]);
    expect(plan.routeFamilies).toEqual(expect.arrayContaining([
      "detail-pages",
      "digest",
      "home",
      "timeline-pagination",
      "category-pages",
      "tag-pages-and-recovery",
      "feeds",
      "sitemap",
      "search-index",
    ]));
    expect(plan.requiresFullStaticReconciliation).toBe(true);
    expect(plan.incremental).toMatchObject({
      detailMode: "global",
      searchMode: "global",
      shadowSafe: false,
    });
    expect(plan.incremental.blockers).toEqual(expect.arrayContaining([
      "detail-pages-embed-global-entry-and-health-state",
      "pagefind-requires-global-reconciliation",
    ]));
  });

  it("does not mark unrelated aggregate pages for a body-only change", () => {
    const base = files({
      "data/index.json": { generatedAt: "2026-08-12T00:00:00Z", entries: [entry("00000000000000b1")] },
      "data/bodies.json": { bodies: {} },
      "data/stats.json": {},
      "data/archive/_index.json": {},
    });
    const after = files({
      "data/index.json": { generatedAt: "2026-08-12T00:00:00Z", entries: [entry("00000000000000b1")] },
      "data/bodies.json": {
        bodies: { "00000000000000b1": { bodyJa: "本文", bodyEn: "Body" } },
      },
      "data/stats.json": {},
      "data/archive/_index.json": {},
    });
    const plan = buildPublisherImpactPlan({
      approvalManifest: manifest(),
      baseRef: "b".repeat(40),
      beforeFiles: base,
      afterFiles: after,
      changedPaths: ["data/bodies.json"],
    });

    expect(plan.changedEntryIds).toEqual([]);
    expect(plan.changedBodyIds).toEqual(["00000000000000b1"]);
    // A body change now moves the sitemap too: gaining or losing a body flips
    // the entry between indexable and noindex, so sitemap.xml must rebuild.
    expect(plan.routeFamilies).toEqual(["detail-pages", "search-index", "sitemap"]);
    expect(plan.routeFamilies).not.toContain("category-pages");
    expect(plan.routeFamilies).not.toContain("archive");
    expect(plan.routeFamilies).not.toContain("home");
    expect(plan.incremental).toEqual({
      detailMode: "exact",
      detailUpsertIds: ["00000000000000b1"],
      detailTombstoneIds: [],
      detailPaths: ["/e/00000000000000b1/"],
      searchMode: "delta",
      searchDeltaIds: ["00000000000000b1"],
      shadowSafe: true,
      blockers: [],
    });
  });

  it("treats a lossless legacy-to-shard commit as a full reconciliation, not 1,000 changed articles", () => {
    const record = { bodyJa: "実際の本文。", bodyEn: "A real article." };
    const legacy = {
      generatedAt: "2026-08-12T00:00:00.000Z",
      count: 1,
      bodies: { [HEX.body]: record },
    };
    const parts = splitBodyShards(legacy);
    const before = files({
      "data/index.json": { generatedAt: legacy.generatedAt, entries: [entry(HEX.body)] },
      "data/bodies.json": legacy,
    });
    const after = files({
      "data/index.json": { generatedAt: legacy.generatedAt, entries: [entry(HEX.body)] },
      "data/bodies.json": legacy,
      ...Object.fromEntries(BODY_SHARD_PATHS.map((path, index) => [path, parts[index]])),
    });
    const plan = buildPublisherImpactPlan({
      approvalManifest: manifest(),
      baseRef: "b".repeat(40),
      beforeFiles: before,
      afterFiles: after,
      changedPaths: BODY_SHARD_PATHS,
    });
    expect(plan.changedBodyIds).toEqual([]);
    expect(plan.incremental.shadowSafe).toBe(false);
    expect(plan.incremental.blockers).toContain("body-storage-migration-requires-full-reconciliation");
    expect(plan.fullReconciliationReasons).toContain("body-storage-migration-requires-full-reconciliation");
  });

  it("rejects missing or mixed shards when the index declares sharded storage", () => {
    const baseline = {
      generatedAt: "2026-08-12T00:00:00.000Z",
      count: 1,
      bodies: {
        [HEX.body]: { bodyJa: "実際の本文。", bodyEn: "A real article." },
      },
    };
    const shards = serializeBodyShards(baseline);
    const modeIndex = {
      generatedAt: baseline.generatedAt,
      entries: [entry(HEX.body)],
      health: {
        bodyStorageMode: "shards-v1",
        bodyShardDigests: bodyShardDigests(shards.map((file) => file.content)),
      },
    };
    const before = files({ "data/index.json": modeIndex, "data/bodies.json": baseline });
    expect(() => buildPublisherImpactPlan({
      approvalManifest: manifest(),
      baseRef: "c".repeat(40),
      beforeFiles: before,
      afterFiles: before,
      changedPaths: [],
    })).toThrow(/body shards required by the index/);

    const mixed = new Map(before);
    for (const file of shards) mixed.set(file.path, file.content);
    mixed.set(shards[0]!.path, `${shards[0]!.content}\n`);
    expect(() => buildPublisherImpactPlan({
      approvalManifest: manifest(),
      baseRef: "c".repeat(40),
      beforeFiles: files({ "data/index.json": { entries: [entry(HEX.body)] }, "data/bodies.json": baseline }),
      afterFiles: mixed,
      changedPaths: BODY_SHARD_PATHS,
    })).toThrow(/body shard digest mismatch/);
  });

  it("tracks an individual shard write as an exact body/search delta", () => {
    const baseline = {
      generatedAt: "2026-08-12T00:00:00.000Z",
      count: 0,
      bodies: {},
    };
    const next = {
      ...baseline,
      count: 1,
      bodies: { [HEX.body]: { bodyJa: "実際の本文。", bodyEn: "A real article." } },
    };
    const before = files(Object.fromEntries(
      BODY_SHARD_PATHS.map((path, index) => [path, splitBodyShards(baseline)[index]]),
    ));
    const after = files(Object.fromEntries(
      BODY_SHARD_PATHS.map((path, index) => [path, splitBodyShards(next)[index]]),
    ));
    before.set("data/index.json", json({ generatedAt: baseline.generatedAt, entries: [entry(HEX.body)] }));
    after.set("data/index.json", json({ generatedAt: baseline.generatedAt, entries: [entry(HEX.body)] }));
    const changedPath = BODY_SHARD_PATHS.find((_path, index) =>
      splitBodyShards(next)[index]?.count === 1);
    expect(changedPath).toBeDefined();
    const plan = buildPublisherImpactPlan({
      approvalManifest: manifest(),
      baseRef: "c".repeat(40),
      beforeFiles: before,
      afterFiles: after,
      changedPaths: [changedPath!],
    });
    expect(plan.changedBodyIds).toEqual([HEX.body]);
    expect(plan.incremental).toMatchObject({
      detailMode: "exact",
      searchMode: "delta",
      searchDeltaIds: [HEX.body],
      shadowSafe: true,
    });
    expect(() => buildPublisherImpactPlan({
      approvalManifest: manifest(),
      baseRef: "c".repeat(40),
      beforeFiles: before,
      afterFiles: new Map([[changedPath!, after.get(changedPath!)!]]),
      changedPaths: [changedPath!],
    })).toThrow(/incomplete body shard set/);
  });

  it("emits a tombstone when an addressable detail leaves the final snapshot", () => {
    const removed = entry("00000000000000d1", { archiveTier: "warm" });
    const before = files({
      "data/index.json": { generatedAt: "2026-08-12T00:00:00Z", entries: [removed] },
      "data/bodies.json": { bodies: {} },
      "data/stats.json": {},
      "data/archive/_index.json": {},
    });
    const after = files({
      "data/index.json": { generatedAt: "2026-08-12T00:00:00Z", entries: [] },
      "data/bodies.json": { bodies: {} },
      "data/stats.json": {},
      "data/archive/_index.json": {},
    });

    const plan = buildPublisherImpactPlan({
      approvalManifest: manifest(),
      baseRef: "f".repeat(40),
      beforeFiles: before,
      afterFiles: after,
      changedPaths: ["data/index.json"],
    });

    expect(plan.incremental.detailTombstoneIds).toEqual(["00000000000000d1"]);
    expect(plan.incremental.detailUpsertIds).toEqual([]);
    expect(plan.incremental.detailPaths).toEqual(["/e/00000000000000d1/"]);
    expect(plan.incremental.shadowSafe).toBe(false);
  });

  // docs/09-editorial-quality-plan.md 4.2 and 4.4: an entry without a summary
  // or without a body is in no listing, but its /e/ route is still built and
  // must stay in the plan.
  const contentSnippet =
    "The release adds a streaming API for agents, lowers the price of cached input tokens and documents how existing applications migrate to the new endpoints.";
  const body = {
    bodyJa: "エージェント向けのストリーミングAPIが加わった。",
    bodyEn: "The release adds a streaming API for agents.",
  };

  it("counts an entry toward tag pages only once its body is stored", () => {
    const entries = Array.from({ length: 10 }, (_, index) =>
      entry(`00000000000002${index.toString(16)}0`, { tags: ["gate-tag"], contentSnippet }));
    const snapshot = (withBody: typeof entries) => files({
      "data/index.json": { generatedAt: "2026-08-12T00:00:00Z", entries },
      "data/bodies.json": { bodies: Object.fromEntries(withBody.map(({ id }) => [id, body])) },
      "data/stats.json": {},
      "data/archive/_index.json": {},
    });
    const plan = buildPublisherImpactPlan({
      approvalManifest: manifest(),
      baseRef: "f".repeat(40),
      beforeFiles: snapshot(entries.slice(1)),
      afterFiles: snapshot(entries),
      changedPaths: ["data/bodies.json"],
    });
    expect(plan.before).toMatchObject({ detailRoutes: 10, tagBaseRoutes: 0 });
    expect(plan.after).toMatchObject({ detailRoutes: 10, tagBaseRoutes: 1 });
  });

  it("keeps a summary-pending detail route while leaving it out of the listed tag counts", () => {
    const pendingSummary = {
      summaryJa: "このエントリは official-blog の更新です。AI 要約未生成のため、後続の Worker run で更新されます。",
      summaryEn: "ai update from official-blog. AI summary not yet available; a future Worker run will refresh this entry.",
    };
    const listed = Array.from({ length: 9 }, (_, index) =>
      entry(`00000000000001${index.toString(16)}0`, { tags: ["gate-tag"], contentSnippet }));
    const pending = entry(HEX.changed, { tags: ["gate-tag"], contentSnippet, ...pendingSummary });
    const summarized = entry(HEX.changed, { tags: ["gate-tag"], contentSnippet });
    // Every entry has a body on both sides, so only the summary makes the difference.
    const bodies = Object.fromEntries([...listed, summarized].map(({ id }) => [id, body]));
    const snapshot = (current: unknown) => files({
      "data/index.json": { generatedAt: "2026-08-12T00:00:00Z", entries: [...listed, current] },
      "data/bodies.json": { bodies },
      "data/stats.json": {},
      "data/archive/_index.json": {},
    });

    const plan = buildPublisherImpactPlan({
      approvalManifest: manifest(),
      baseRef: "f".repeat(40),
      beforeFiles: snapshot(pending),
      afterFiles: snapshot(summarized),
      changedPaths: ["data/index.json"],
    });

    // The pending route exists before the summary lands: no route growth, and
    // the summary arriving is an update of the same route, not a new one.
    expect(plan.before.detailRoutes).toBe(10);
    expect(plan.after.detailRoutes).toBe(10);
    expect(plan.incremental.detailUpsertIds).toEqual([HEX.changed]);
    expect(plan.incremental.detailTombstoneIds).toEqual([]);
    // Nine listed entries are below the tag-page minimum (10); the pending one
    // does not count until it is summarized, which then creates the tag page.
    expect(plan.before.tagBaseRoutes).toBe(0);
    expect(plan.after.tagBaseRoutes).toBe(1);
  });

  it("tracks archive month invalidation without unrelated IDs", () => {
    const unchanged = entry("00000000000000a1");
    const oldWarm = entry("00000000000000e1", { archiveTier: "warm", summaryEn: "Old summary." });
    const newWarm = entry("00000000000000e1", { archiveTier: "warm", summaryEn: "New summary." });
    const beforeFiles = files({
      "data/index.json": { generatedAt: "2026-08-12T00:00:00Z", entries: [unchanged] },
      "data/bodies.json": { bodies: {} },
      "data/stats.json": {},
      "data/archive/_index.json": {},
      "data/archive/2026-08.json": { entries: [oldWarm] },
    });
    const afterFiles = files({
      "data/index.json": { generatedAt: "2026-08-12T00:00:00Z", entries: [unchanged] },
      "data/bodies.json": { bodies: {} },
      "data/stats.json": {},
      "data/archive/_index.json": {},
      "data/archive/2026-08.json": { entries: [newWarm] },
    });
    const plan = buildPublisherImpactPlan({
      approvalManifest: manifest(),
      baseRef: "c".repeat(40),
      beforeFiles,
      afterFiles,
      changedPaths: ["data/archive/2026-08.json"],
    });

    expect(plan.changedEntryIds).toEqual(["00000000000000e1"]);
    expect(plan.changedEntryIds).not.toContain("unchanged");
    expect(plan.changedArchiveMonths).toEqual(["2026-08"]);
    expect(plan.routeFamilies).toEqual(expect.arrayContaining([
      "archive",
      "detail-pages",
      "sitemap",
      "search-index",
    ]));
  });

  it("fails closed on a per-run detail route growth anomaly", () => {
    const plan = {
      version: 2 as const,
      baseRef: "d".repeat(40),
      changedDataPaths: ["data/index.json"],
      changedEntryIds: [],
      changedBodyIds: [],
      changedArchiveMonths: [],
      affectedCategories: [],
      affectedTags: [],
      routeFamilies: [],
      requiresFullStaticReconciliation: true,
      fullReconciliationReasons: [],
      before: { detailRoutes: 1, tagBaseRoutes: 1, archiveMonths: 1 },
      after: {
        detailRoutes: 2 + MAX_DETAIL_ROUTE_GROWTH_PER_RUN,
        tagBaseRoutes: 1,
        archiveMonths: 1,
      },
      growth: {
        detailRoutes: 1 + MAX_DETAIL_ROUTE_GROWTH_PER_RUN,
        tagBaseRoutes: 0,
        archiveMonths: 0,
      },
      incremental: {
        detailMode: "none" as const,
        detailUpsertIds: [],
        detailTombstoneIds: [],
        detailPaths: [],
        searchMode: "none" as const,
        searchDeltaIds: [],
        shadowSafe: false,
        blockers: [],
      },
    };
    expect(() => assertPublisherImpactGrowth(plan)).toThrow(
      /route-family growth anomaly: detailRoutes/,
    );
  });

  it("formats a bounded workflow summary", () => {
    const text = formatPublisherImpactMarkdown({
      version: 2,
      baseRef: "e".repeat(40),
      changedDataPaths: ["data/index.json"],
      changedEntryIds: ["entry-1"],
      changedBodyIds: [],
      changedArchiveMonths: [],
      affectedCategories: ["copilot"],
      affectedTags: ["agent"],
      routeFamilies: ["home"],
      requiresFullStaticReconciliation: true,
      fullReconciliationReasons: ["index-health-and-snapshot-are-imported-by-the-static-shell"],
      before: { detailRoutes: 10, tagBaseRoutes: 2, archiveMonths: 1 },
      after: { detailRoutes: 11, tagBaseRoutes: 2, archiveMonths: 1 },
      growth: { detailRoutes: 1, tagBaseRoutes: 0, archiveMonths: 0 },
      incremental: {
        detailMode: "global",
        detailUpsertIds: ["entry-1"],
        detailTombstoneIds: [],
        detailPaths: ["/e/entry-1/"],
        searchMode: "global",
        searchDeltaIds: [],
        shadowSafe: false,
        blockers: ["pagefind-requires-global-reconciliation"],
      },
    });
    expect(text).toContain("Changed detail entries: 1");
    expect(text).toContain("Full static reconciliation required: yes");
    expect(text).toContain("Route growth: detail +1");
    expect(text).toContain("Incremental detail mode: global (1 paths)");
    expect(text).toContain("Shadow-safe slice: no");
  });
});
