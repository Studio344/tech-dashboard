import { describe, expect, it } from "vitest";
import { REGISTRY, listSources } from "../harness/registry.ts";
import { normalize } from "../harness/pipeline/normalize.ts";
import type { NormalizedEntry, SourceDefinition } from "../harness/types.ts";
import {
  FRESH_RESERVE_RATIO,
  FRESH_WINDOW_MS,
  PER_SOURCE_CAP,
  freshReserveFor,
  selectIndexEntries,
} from "../worker/src/source-selection.ts";

const NOW = "2026-12-24T02:00:00.000Z";
const NOW_MS = Date.parse(NOW);
const DAY_MS = 86_400_000;
const sourceDefMap = new Map(listSources().map((source) => [source.id, source]));

function daysAgo(days: number): string {
  return new Date(NOW_MS - days * DAY_MS).toISOString();
}

/** A summarized entry the index already holds: the LLM rated it 2 or 3. */
function priorEntry(
  source: SourceDefinition,
  n: number,
  ageDays: number,
  overrides: Partial<NormalizedEntry> = {},
): NormalizedEntry {
  const publishedAt = daysAgo(ageDays);
  return {
    ...normalize(
      {
        externalId: `${source.id}-prior-${n}`,
        url: `https://example.com/${source.id}/prior-${n}`,
        title: `An earlier ${source.displayName} story number ${n} about agents`,
        contentSnippet: `Details of the earlier ${source.displayName} story number ${n}, long enough to ground a summary.`,
        publishedAt,
      },
      source,
      daysAgo(ageDays - 0.01),
    ),
    summaryJa: "要約済み",
    summaryEn: "Summarized",
    importance: 2,
    ...overrides,
  };
}

/**
 * A post the collector saw for the first time this run. Its importance is the
 * heuristic one from normalize(): 1 unless the text carries a release keyword.
 */
function freshEntry(
  source: SourceDefinition,
  n: number,
  ageDays: number,
  raw: { title?: string; contentSnippet?: string; publishedAt?: string | null } = {},
): NormalizedEntry {
  return normalize(
    {
      externalId: `${source.id}-fresh-${n}`,
      url: `https://example.com/${source.id}/fresh-${n}`,
      title: raw.title ?? `Introducing the new ${source.displayName} agent toolkit number ${n}`,
      contentSnippet: raw.contentSnippet
        ?? `The ${source.displayName} team describes agent toolkit number ${n} and how developers can adopt it today.`,
      publishedAt: raw.publishedAt === undefined ? daysAgo(ageDays) : raw.publishedAt,
    },
    source,
    NOW,
  );
}

function select(entries: NormalizedEntry[], indexLimit = 2000) {
  return selectIndexEntries(entries, sourceDefMap, { nowMs: NOW_MS, indexLimit });
}

function idsOf(entries: readonly NormalizedEntry[]): Set<string> {
  return new Set(entries.map((entry) => entry.id));
}

describe("selectIndexEntries fresh lane", () => {
  const openai = REGISTRY["openai-blog"]!;

  it("publishes a tier-1 post from the last 24 hours even when the source is already at its cap", () => {
    // The measured state: the source holds a full cap of summarized entries
    // rated 2 or 3, and the newly collected post still has heuristic
    // importance 1 because nothing has summarized it yet.
    const prior = Array.from({ length: PER_SOURCE_CAP }, (_, n) => priorEntry(openai, n, 60 + n));
    const fresh = freshEntry(openai, 0, 0.2);
    expect(fresh.importance).toBe(1);

    const selected = select([...prior, fresh]).entries;

    expect(idsOf(selected).has(fresh.id)).toBe(true);
    expect(selected.filter((entry) => entry.source === openai.id)).toHaveLength(PER_SOURCE_CAP);
  });

  it("keeps every tier-1 post of the last 24 hours when a normal day's batch arrives together", () => {
    const prior = Array.from({ length: PER_SOURCE_CAP }, (_, n) =>
      priorEntry(openai, n, 30 + n, { importance: 3 }));
    const fresh = Array.from({ length: 8 }, (_, n) => freshEntry(openai, n, (n + 1) / 10));

    const selected = idsOf(select([...prior, ...fresh]).entries);

    expect(fresh.filter((entry) => !selected.has(entry.id))).toEqual([]);
  });

  it("bounds the lane to the tier's reserve and gives the rest of the cap to the scored pick", () => {
    const reserve = freshReserveFor(openai);
    expect(reserve).toBe(Math.ceil(PER_SOURCE_CAP * FRESH_RESERVE_RATIO[1]));
    const prior = Array.from({ length: PER_SOURCE_CAP }, (_, n) => priorEntry(openai, n, 30 + n));
    // More fresh posts than the reserve: oldest in the window are index 0.
    const fresh = Array.from({ length: reserve + 15 }, (_, n) => freshEntry(openai, n, 5 - n / 10));

    const selected = select([...prior, ...fresh]).entries.filter((entry) => entry.source === openai.id);
    const selectedIds = idsOf(selected);
    const admitted = fresh.filter((entry) => selectedIds.has(entry.id));

    expect(selected).toHaveLength(PER_SOURCE_CAP);
    expect(admitted).toHaveLength(reserve);
    // The reserve goes to the newest posts.
    expect(admitted.map((entry) => entry.id)).toEqual(fresh.slice(-reserve).map((entry) => entry.id));
    // The scored pick still owns the remaining slots, best score first.
    const keptPrior = prior.filter((entry) => selectedIds.has(entry.id));
    expect(keptPrior.map((entry) => entry.id))
      .toEqual(prior.slice(0, PER_SOURCE_CAP - reserve).map((entry) => entry.id));
  });

  it("gives lower tiers a smaller reserve and honors a source's own cap", () => {
    expect(freshReserveFor(REGISTRY["zenn-claude"]!)).toBe(Math.ceil(PER_SOURCE_CAP * FRESH_RESERVE_RATIO[2]));
    expect(freshReserveFor(REGISTRY["hn-ai"]!)).toBe(Math.ceil(PER_SOURCE_CAP * FRESH_RESERVE_RATIO[3]));
    const arxiv = REGISTRY["arxiv-cs-cl"]!;
    expect(arxiv.perSourceCap).toBe(20);
    expect(freshReserveFor(arxiv)).toBe(Math.ceil(20 * FRESH_RESERVE_RATIO[1]));
    expect(FRESH_RESERVE_RATIO[1]).toBeGreaterThan(FRESH_RESERVE_RATIO[2]);
    expect(FRESH_RESERVE_RATIO[2]).toBeGreaterThan(FRESH_RESERVE_RATIO[3]);
    for (const ratio of Object.values(FRESH_RESERVE_RATIO)) expect(ratio).toBeLessThan(1);
  });

  it("stops guaranteeing a post once it leaves the fresh window", () => {
    const prior = Array.from({ length: PER_SOURCE_CAP }, (_, n) => priorEntry(openai, n, 60 + n));
    const stale = freshEntry(openai, 0, FRESH_WINDOW_MS / DAY_MS + 1);

    expect(idsOf(select([...prior, stale]).entries).has(stale.id)).toBe(false);
  });

  it("does not guarantee a post whose text cannot ground a summary", () => {
    const prior = Array.from({ length: PER_SOURCE_CAP }, (_, n) => priorEntry(openai, n, 60 + n));
    const thin = freshEntry(openai, 0, 0.2, { title: "v1.2", contentSnippet: "" });

    expect(idsOf(select([...prior, thin]).entries).has(thin.id)).toBe(false);
  });

  it("does not treat an undated feed item as fresh", () => {
    // normalize() stamps a missing feed date with the collection time, so the
    // item would look brand new on every run.
    const prior = Array.from({ length: PER_SOURCE_CAP }, (_, n) => priorEntry(openai, n, 60 + n));
    const undated = freshEntry(openai, 0, 0, { publishedAt: null });
    expect(undated.publishedAt).toBe(undated.collectedAt);

    expect(idsOf(select([...prior, undated]).entries).has(undated.id)).toBe(false);
  });

  it("does not treat a post dated in the future as fresh", () => {
    const prior = Array.from({ length: PER_SOURCE_CAP }, (_, n) => priorEntry(openai, n, 60 + n));
    const future = freshEntry(openai, 0, -3);

    expect(idsOf(select([...prior, future]).entries).has(future.id)).toBe(false);
  });

  it("carries fresh picks through the category cap", () => {
    const research = listSources().filter((source) =>
      source.category === "research" && source.sourceType === "paper");
    expect(research.length).toBeGreaterThanOrEqual(4);
    const entries: NormalizedEntry[] = [];
    const fresh: NormalizedEntry[] = [];
    for (const source of research) {
      const cap = source.perSourceCap ?? PER_SOURCE_CAP;
      for (let n = 0; n < cap; n++) entries.push(priorEntry(source, n, 20 + n, { category: "research" }));
      const post = { ...freshEntry(source, 0, 0.3), category: "research" as const };
      fresh.push(post);
      entries.push(post);
    }
    // Enough summarized research entries from other sources to exceed the cap.
    const filler = REGISTRY["microsoft-research"]!;
    for (let n = 0; n < PER_SOURCE_CAP; n++) {
      entries.push(priorEntry(filler, n, 10 + n, { category: "research", importance: 3 }));
    }

    const selection = select(entries);
    const selected = idsOf(selection.entries);

    expect(selection.entries.filter((entry) => entry.category === "research")).toHaveLength(120);
    expect(selection.stats.categoryCapped.map((row) => row.category)).toEqual(["research"]);
    expect(fresh.filter((entry) => !selected.has(entry.id))).toEqual([]);
  });

  it("leaves a source under its cap untouched and reports the lane's work", () => {
    const prior = Array.from({ length: 10 }, (_, n) => priorEntry(openai, n, 60 + n));
    const fresh = freshEntry(openai, 0, 0.2);

    const selection = select([...prior, fresh]);

    expect(selection.entries).toHaveLength(11);
    expect(selection.stats.freshRescued).toBe(0);

    const full = Array.from({ length: PER_SOURCE_CAP }, (_, n) => priorEntry(openai, n, 60 + n));
    const crowded = select([...full, fresh]);
    expect(crowded.stats.freshRescued).toBe(1);
    expect(crowded.stats.freshRescuedBySource).toEqual({ [openai.id]: 1 });
  });

  it("never exceeds the index limit and keeps newest-first order", () => {
    const entries = listSources().slice(0, 12).flatMap((source) => [
      ...Array.from({ length: PER_SOURCE_CAP }, (_, n) => priorEntry(source, n, 30 + n)),
      ...Array.from({ length: 5 }, (_, n) => freshEntry(source, n, (n + 1) / 10)),
    ]);

    const selected = select(entries, 100).entries;

    expect(selected).toHaveLength(100);
    const times = selected.map((entry) => Date.parse(entry.publishedAt!));
    expect(times).toEqual([...times].sort((a, b) => b - a));
  });
});
