import { mergeEntryEnrichment, withEstablishedIdentity } from "../pipeline/entry-merge.ts";
import { stripUndecodableDeep } from "../pipeline/stored-text.ts";
import { canonicalUrlKey } from "../pipeline/url.ts";
import type { ArchiveTier, NormalizedEntry } from "../types.ts";

export const ARCHIVE_TIERS: ReadonlySet<ArchiveTier> = new Set(["warm", "cold"]);

/**
 * Tiers retained for stats/byDay continuity. Includes `hot` so live entries
 * remain countable even after they are evicted from data/index.json by
 * PER_SOURCE_CAP or by aging into `dropped` (LL: 案 1 — current-month archive).
 */
export const RETAINED_TIERS: ReadonlySet<ArchiveTier> = new Set(["hot", "warm", "cold"]);

export interface ArchiveMonthFile {
  generatedAt: string;
  month: string;
  count: number;
  entries: NormalizedEntry[];
}

export interface ArchiveIndexFile {
  generatedAt: string;
  months: string[];
  totalEntries: number;
  perMonth: Record<string, number>;
}

export interface ArchiveBuildStats {
  monthsTouched: number;
  entriesArchived: number;
  entriesDropped: number;
  entriesSkippedHot: number;
}

export interface ArchiveTagSyncResult {
  entries: NormalizedEntry[];
  changed: number;
}

export interface ArchiveTierPromotionResult {
  entries: NormalizedEntry[];
  changed: number;
}

export interface ArchiveMonthEntries {
  month: string;
  entries: readonly NormalizedEntry[];
}

export function archiveBucketOf(entry: NormalizedEntry): string {
  const iso = entry.publishedAt ?? entry.collectedAt;
  return iso.slice(0, 7);
}

function dateMs(iso: string | null): number {
  return iso ? Date.parse(iso) : 0;
}

function hasAuthoritativePublishedAt(entry: NormalizedEntry): boolean {
  const published = dateMs(entry.publishedAt);
  if (!published) return false;
  const collected = dateMs(entry.collectedAt);
  if (!collected) return true;
  return Math.abs(published - collected) >= 100;
}

function hasBilingualSummaries(entry: NormalizedEntry): boolean {
  return (entry.summaryJa ?? "").trim().length > 0
    && (entry.summaryEn ?? "").trim().length > 0;
}

function archiveMergeKey(entry: NormalizedEntry): string {
  return canonicalUrlKey(entry.url) ?? entry.url ?? entry.id;
}

/**
 * Content follows the preference rules below; the id, source and source-owned
 * display fields stay with `current`, the row already in the archive (or the
 * first copy met when reconciling), so a same-URL row from another source
 * cannot move its /e/<id>/ (withEstablishedIdentity). Tier and other lifecycle
 * fields still come from the winner so live tier updates keep landing.
 */
function preferArchiveEntry(current: NormalizedEntry, candidate: NormalizedEntry): NormalizedEntry {
  return withEstablishedIdentity(pickArchiveContent(current, candidate), current);
}

function pickArchiveContent(current: NormalizedEntry, candidate: NormalizedEntry): NormalizedEntry {
  const candidateHasPublishedAt = hasAuthoritativePublishedAt(candidate);
  const currentHasPublishedAt = hasAuthoritativePublishedAt(current);
  if (candidateHasPublishedAt !== currentHasPublishedAt) {
    return candidateHasPublishedAt
      ? mergeEntryEnrichment(candidate, current)
      : mergeEntryEnrichment(current, candidate);
  }

  const candidateCollected = dateMs(candidate.collectedAt);
  const currentCollected = dateMs(current.collectedAt);
  if (candidateCollected !== currentCollected) {
    return candidateCollected > currentCollected
      ? mergeEntryEnrichment(candidate, current)
      : mergeEntryEnrichment(current, candidate);
  }

  const candidatePublished = dateMs(candidate.publishedAt);
  const currentPublished = dateMs(current.publishedAt);
  if (candidatePublished !== currentPublished) {
    return candidatePublished > currentPublished
      ? mergeEntryEnrichment(candidate, current)
      : mergeEntryEnrichment(current, candidate);
  }

  return mergeEntryEnrichment(candidate, current);
}

function compactArchiveEntry(entry: NormalizedEntry): NormalizedEntry {
  const compact = { ...entry };
  delete compact.bodyJa;
  delete compact.bodyEn;
  // Hot-tier entries are still present in the live index, so strip summaries
  // to keep the current-month archive file small (LL-044).
  // Warm/cold tiers retain summaries for archive detail page display.
  //
  // Evergreen is the exception. LL-044 assumes a hot row can always recover its
  // summaries from the live index, but the live index caps (PER_SOURCE_CAP /
  // CATEGORY_CAPS in worker/src/source-selection.ts, INDEX_LIMIT in
  // worker/src/index.ts) can evict it at any run. An evicted entry may return
  // while its feed still lists it, but it is collected with blank summaries, so
  // nothing guarantees that a stripped one comes back. Evergreen rows are
  // guaranteed to end up warm and individually addressable (R-022), so they
  // must carry their own summaries rather than borrow them from a live slot.
  if (entry.archiveTier === "hot" && !entry.evergreen) {
    // summaryJa/summaryEn are required on NormalizedEntry but optional on the
    // serialised archive payload — cast to Partial to satisfy tsc.
    delete (compact as Partial<typeof compact>).summaryJa;
    delete (compact as Partial<typeof compact>).summaryEn;
  }
  // Rows read back from an existing month file pass through here too, so a
  // character stored before this guard is removed on the next write.
  return stripUndecodableDeep(compact);
}

export function groupArchiveEntries(
  entries: readonly NormalizedEntry[],
  options: { includeHot?: boolean } = {},
): {
  byMonth: Map<string, NormalizedEntry[]>;
  stats: ArchiveBuildStats;
} {
  const includeHot = options.includeHot ?? false;
  const accept: ReadonlySet<ArchiveTier> = includeHot ? RETAINED_TIERS : ARCHIVE_TIERS;
  const stats: ArchiveBuildStats = {
    monthsTouched: 0,
    entriesArchived: 0,
    entriesDropped: 0,
    entriesSkippedHot: 0,
  };
  const byMonth = new Map<string, NormalizedEntry[]>();

  for (const entry of entries) {
    const tier = entry.archiveTier;
    if (tier === "dropped") {
      stats.entriesDropped++;
      continue;
    }
    if (!tier || !accept.has(tier)) {
      stats.entriesSkippedHot++;
      continue;
    }
    const month = archiveBucketOf(entry);
    const bucket = byMonth.get(month) ?? [];
    bucket.push(entry);
    byMonth.set(month, bucket);
    stats.entriesArchived++;
  }

  stats.monthsTouched = byMonth.size;
  return { byMonth, stats };
}

export function mergeArchiveEntries(
  existing: readonly NormalizedEntry[],
  incoming: readonly NormalizedEntry[],
): NormalizedEntry[] {
  const byUrl = new Map<string, NormalizedEntry>();
  for (const entry of existing) byUrl.set(archiveMergeKey(entry), entry);
  for (const entry of incoming) {
    const key = archiveMergeKey(entry);
    const current = byUrl.get(key);
    byUrl.set(key, current ? preferArchiveEntry(current, entry) : entry);
  }
  return [...byUrl.values()].sort((a, b) => {
    const aTime = a.publishedAt ? Date.parse(a.publishedAt) : 0;
    const bTime = b.publishedAt ? Date.parse(b.publishedAt) : 0;
    return bTime - aTime;
  });
}

/**
 * Reconcile the complete archive corpus across month files.
 *
 * An upstream publish-date correction can move an existing canonical URL to a
 * different month. Per-month merging cannot remove the stale copy from its old
 * month, so flatten first, select one canonical winner, then bucket the winner
 * by its final publishedAt.
 */
export function reconcileArchiveMonths(
  months: readonly ArchiveMonthEntries[],
): Map<string, NormalizedEntry[]> {
  const winners = mergeArchiveEntries(
    [],
    months.flatMap((month) => month.entries),
  );
  const byMonth = new Map<string, NormalizedEntry[]>();
  for (const entry of winners) {
    const month = archiveBucketOf(entry);
    const bucket = byMonth.get(month) ?? [];
    bucket.push(entry);
    byMonth.set(month, bucket);
  }
  for (const [month, entries] of byMonth) {
    byMonth.set(month, mergeArchiveEntries([], entries));
  }
  return byMonth;
}

/**
 * Keep overlapping archive records aligned with the final live taxonomy.
 *
 * Archive merging intentionally unions historical enrichment. Tags are
 * different: the live artifact is the current taxonomy source of truth, so an
 * obsolete archive tag must not survive that union.
 */
export function synchronizeArchiveTagsFromLive(
  archiveEntries: readonly NormalizedEntry[],
  liveEntries: readonly NormalizedEntry[],
): ArchiveTagSyncResult {
  const liveById = new Map<string, NormalizedEntry>();
  const liveByCanonical = new Map<string, NormalizedEntry>();

  for (const entry of liveEntries) {
    liveById.set(entry.id, entry);
    const key = canonicalUrlKey(entry.url);
    if (key) liveByCanonical.set(key, entry);
  }

  let changed = 0;
  const entries = archiveEntries.map((entry) => {
    const key = canonicalUrlKey(entry.url);
    const live =
      liveById.get(entry.id) ??
      (key ? liveByCanonical.get(key) : undefined);
    if (!live || JSON.stringify(entry.tags) === JSON.stringify(live.tags)) {
      return entry;
    }

    changed += 1;
    return { ...entry, tags: [...live.tags] };
  });

  return { entries, changed };
}

/**
 * Promote evergreen archive rows that have left the live index to "warm".
 *
 * `archiveTier` is stamped by normalize() while an entry is being ingested, so
 * it stops advancing the moment the entry leaves the live index. For ordinary
 * entries that freeze is intentional: a cap-evicted hot row stays a statistical
 * snapshot (RETAINED_TIERS) and is deliberately not listed on the monthly page.
 *
 * Evergreen content cannot take that deal. R-022 says it accumulates instead of
 * being archived — it must stay individually addressable — but the live index
 * caps evict on pickScore alone and ignore the flag entirely. A row frozen at
 * "hot" is in neither the live index nor any browsable surface: the monthly page
 * lists only publishable rows and the detail route is generated from warm rows.
 *
 * Tier is therefore re-derived from liveness rather than from age: an evergreen
 * row that is no longer live is warm, which is exactly where decideTier() puts
 * evergreen content past its hot window. Restoring it at eviction time (instead
 * of waiting out the hot threshold) keeps the article continuously reachable —
 * the live detail route hands off directly to the archive one.
 */
export function promoteEvictedEvergreenEntries(
  archiveEntries: readonly NormalizedEntry[],
  liveEntries: readonly NormalizedEntry[],
): ArchiveTierPromotionResult {
  const liveIds = new Set<string>();
  const liveCanonical = new Set<string>();
  for (const entry of liveEntries) {
    liveIds.add(entry.id);
    const key = canonicalUrlKey(entry.url);
    if (key) liveCanonical.add(key);
  }

  let changed = 0;
  const entries = archiveEntries.map((entry) => {
    if (!entry.evergreen || entry.archiveTier === "warm") return entry;
    const key = canonicalUrlKey(entry.url);
    if (liveIds.has(entry.id) || (key && liveCanonical.has(key))) return entry;
    // A warm row must own bilingual summaries (validateArchiveMonthPayload, and
    // the monthly page filters through isPublishableEntry). Promoting a row that
    // has none would only trade an invisible article for an invalid record --
    // and because the publisher verifies its own artifacts fail-closed, that
    // invalid record would halt every later publish. Leave it hot instead; the
    // live entry is expected to supply summaries before eviction (evergreen is
    // always carried into the archive by selectArchiveUpdateEntries).
    if (!hasBilingualSummaries(entry)) return entry;

    changed += 1;
    return { ...entry, archiveTier: "warm" as const };
  });

  return { entries, changed };
}

export function buildArchiveMonthFile(
  month: string,
  entries: readonly NormalizedEntry[],
  generatedAt: string,
): ArchiveMonthFile {
  return {
    generatedAt,
    month,
    count: entries.length,
    entries: entries.map(compactArchiveEntry),
  };
}

export function buildArchiveIndexFile(
  months: readonly ArchiveMonthFile[],
  generatedAt: string,
): ArchiveIndexFile {
  const sortedMonths = [...months]
    .filter((month) => /^\d{4}-\d{2}$/.test(month.month) && month.count > 0)
    .sort((a, b) => b.month.localeCompare(a.month));
  const perMonth: Record<string, number> = {};
  let totalEntries = 0;
  for (const month of sortedMonths) {
    perMonth[month.month] = month.count;
    totalEntries += month.count;
  }
  return {
    generatedAt,
    months: sortedMonths.map((month) => month.month),
    totalEntries,
    perMonth,
  };
}