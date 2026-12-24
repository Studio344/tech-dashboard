import { hasSufficientSourceGrounding } from "../../harness/pipeline/source-grounding.ts";
import type { NormalizedEntry, SourceDefinition } from "../../harness/types.ts";

/** Default number of live index entries one source may hold. */
export const PER_SOURCE_CAP = 50;

/**
 * Per-category cap: categories that would otherwise dominate the index get an
 * additional ceiling applied after per-source capping.
 */
export const CATEGORY_CAPS: Readonly<Partial<Record<string, number>>> = Object.freeze({
  research: 120,
});

/**
 * How long a newly published post is carried by the fresh lane. Long enough
 * for the summary Queue to give it a real importance, after which it competes
 * in the scored pick like every other entry.
 */
export const FRESH_WINDOW_MS = 7 * 86_400_000;

/** A feed date this far ahead of the run is a feed error, not a new post. */
const FRESH_FUTURE_TOLERANCE_MS = 86_400_000;

/**
 * Share of a source's cap reserved for its newest posts, by registry tier.
 * Always below 1: the scored pick keeps most of every source, and the lane's
 * total size is bounded by the registry (sum of freshReserveFor).
 */
export const FRESH_RESERVE_RATIO: Readonly<Record<SourceDefinition["tier"], number>> = Object.freeze({
  1: 0.4,
  2: 0.2,
  3: 0.1,
});

export interface IndexSelectionOptions {
  nowMs: number;
  indexLimit: number;
}

export interface IndexSelectionStats {
  /** Category caps that actually removed entries. */
  categoryCapped: Array<{ category: string; before: number; after: number }>;
  /** Fresh posts in the result that the scored pick alone would have dropped. */
  freshRescued: number;
  freshRescuedBySource: Record<string, number>;
}

export interface IndexSelection {
  /** Newest-first, at most `indexLimit` entries. */
  entries: NormalizedEntry[];
  stats: IndexSelectionStats;
}

function dateMs(iso: string | null): number {
  return iso ? new Date(iso).getTime() : -Infinity;
}

function newestFirst(a: NormalizedEntry, b: NormalizedEntry): number {
  return dateMs(b.publishedAt) - dateMs(a.publishedAt);
}

function groupBy<K>(
  entries: readonly NormalizedEntry[],
  key: (entry: NormalizedEntry) => K,
): Map<K, NormalizedEntry[]> {
  const groups = new Map<K, NormalizedEntry[]>();
  for (const entry of entries) {
    const k = key(entry);
    const group = groups.get(k) ?? [];
    group.push(entry);
    groups.set(k, group);
  }
  return groups;
}

/** Slots of a source's cap its newest posts may claim ahead of the scored pick. */
export function freshReserveFor(source: SourceDefinition | undefined): number {
  if (!source) return 0;
  return Math.ceil((source.perSourceCap ?? PER_SOURCE_CAP) * FRESH_RESERVE_RATIO[source.tier]);
}

/**
 * Whether the fresh lane may carry this entry: a post the feed itself dated
 * inside the window, with enough source text for the summary gate to accept.
 *
 * normalize() stamps a missing feed date with the collection time, so an
 * undated item would look brand new on every run; it is left to the scored
 * pick. An entry the grounding gate will never summarize is left there too,
 * so the lane cannot fill with posts that stay on the deterministic fallback.
 */
function isFreshCandidate(entry: NormalizedEntry, nowMs: number): boolean {
  if (!entry.publishedAt || entry.publishedAt === entry.collectedAt) return false;
  const age = nowMs - new Date(entry.publishedAt).getTime();
  if (!(age >= -FRESH_FUTURE_TOLERANCE_MS && age <= FRESH_WINDOW_MS)) return false;
  return hasSufficientSourceGrounding(entry);
}

/**
 * Choose which merged entries stay in the live index: per-source cap, then
 * per-category cap, then newest-first up to `indexLimit`.
 *
 * Both caps rank by importance first, and a post nobody has summarized yet
 * still carries normalize()'s heuristic importance (usually 1) while every
 * summarized entry carries the model's 2 or 3. Ranked on that alone, a new
 * post could never displace an old one in a source at its cap, so it was
 * never published, never summarized, and never got a real importance. The
 * fresh lane breaks that loop: each source's newest posts take a bounded
 * share of its cap first, and the scored pick fills the rest.
 */
export function selectIndexEntries(
  entries: readonly NormalizedEntry[],
  sourceDefMap: ReadonlyMap<string, SourceDefinition>,
  options: IndexSelectionOptions,
): IndexSelection {
  const { nowMs, indexLimit } = options;
  const pickScore = (entry: NormalizedEntry): number => {
    const recencyDays = entry.publishedAt
      ? (nowMs - new Date(entry.publishedAt).getTime()) / 86_400_000
      : 365;
    return (entry.importance ?? 1) * 1000 - recencyDays;
  };
  const pickTop = (group: readonly NormalizedEntry[], cap: number): NormalizedEntry[] =>
    group.length <= cap
      ? [...group]
      : [...group].sort((a, b) => pickScore(b) - pickScore(a)).slice(0, cap);
  /** Lane members first (newest-first), then the scored pick of the rest. */
  const pickWithLane = (
    group: readonly NormalizedEntry[],
    cap: number,
    lane: ReadonlySet<NormalizedEntry>,
  ): NormalizedEntry[] => {
    if (group.length <= cap) return [...group];
    const carried = group.filter((entry) => lane.has(entry)).sort(newestFirst).slice(0, cap);
    const rest = group.filter((entry) => !lane.has(entry));
    return [...carried, ...pickTop(rest, cap - carried.length)];
  };

  const bySource = groupBy(entries, (entry) => entry.source);
  const applyCaps = (lane: ReadonlySet<NormalizedEntry>) => {
    const sourceCapped: NormalizedEntry[] = [];
    for (const [sourceId, group] of bySource) {
      const cap = sourceDefMap.get(sourceId)?.perSourceCap ?? PER_SOURCE_CAP;
      sourceCapped.push(...pickWithLane(group, cap, lane));
    }
    const kept: NormalizedEntry[] = [];
    const categoryCapped: IndexSelectionStats["categoryCapped"] = [];
    for (const [category, group] of groupBy(sourceCapped, (entry) => entry.category)) {
      const cap = CATEGORY_CAPS[category];
      if (!cap || group.length <= cap) {
        kept.push(...group);
        continue;
      }
      const picked = pickWithLane(group, cap, lane);
      kept.push(...picked);
      categoryCapped.push({ category, before: group.length, after: picked.length });
    }
    return { entries: kept.sort(newestFirst).slice(0, indexLimit), categoryCapped };
  };

  const lane = new Set<NormalizedEntry>();
  for (const [sourceId, group] of bySource) {
    const fresh = group
      .filter((entry) => isFreshCandidate(entry, nowMs))
      .sort(newestFirst)
      .slice(0, freshReserveFor(sourceDefMap.get(sourceId)));
    for (const entry of fresh) lane.add(entry);
  }

  const selection = applyCaps(lane);
  // What the scored pick alone would have published, to report the lane's effect.
  const scoredOnly = new Set(applyCaps(new Set()).entries);
  const stats: IndexSelectionStats = {
    categoryCapped: selection.categoryCapped,
    freshRescued: 0,
    freshRescuedBySource: {},
  };
  for (const entry of selection.entries) {
    if (!lane.has(entry) || scoredOnly.has(entry)) continue;
    stats.freshRescued += 1;
    stats.freshRescuedBySource[entry.source] = (stats.freshRescuedBySource[entry.source] ?? 0) + 1;
  }
  return { entries: selection.entries, stats };
}
