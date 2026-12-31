import { ARCHIVE_BY_MONTH, ARCHIVE_WARM_ENTRIES } from "./archive.ts";
import { coldArchiveAnchorId } from "./cold-archive-search-core.ts";
import { DETAIL_PAGE_ENTRIES } from "./data.ts";
import { collectAddressableDetailEntries } from "./detail-addressability.ts";

/**
 * Article id → its place in the monthly archive, for cold articles that have
 * no /e/<id>/ page. The Pages Function for /e/<id>/ reads one shard when the
 * page is missing and redirects there (functions/_shared/cold-anchor.ts,
 * docs/08-cold-article-links.md).
 *
 * An article with a card points at that card: every cold card on a monthly
 * page carries the anchor coldArchiveAnchorId(url), with or without an
 * explainer body (the cold archive search holds only the ones with a body, so
 * it is not the source here). A summarized article the monthly page does not
 * list has no card, so it points at the page of its month, which always exists
 * (ARCHIVE_ROUTE_MONTHS).
 */
export const COLD_ANCHOR_SHARD_KEYS: readonly string[] = [..."0123456789abcdef"];

const ENTRY_ID = /^[0-9a-f]{16}$/;
const ANCHOR_ID = /^archive-entry-([0-9a-f]{16})$/;

export interface ColdAnchorRecord {
  entryId: string;
  archiveMonth: string;
  /** The id of its card on the monthly page, or null when it has no card. */
  anchorId: string | null;
}

export function buildColdAnchorShards(
  records: readonly ColdAnchorRecord[],
  pageIds: ReadonlySet<string>,
): Readonly<Record<string, Readonly<Record<string, string>>>> {
  const shards: Record<string, Record<string, string>> = Object.fromEntries(
    COLD_ANCHOR_SHARD_KEYS.map((key) => [key, {}]),
  );
  // Sorted, so the files do not change when only the record order does.
  const sorted = [...records].sort((a, b) => a.entryId.localeCompare(b.entryId));
  for (const { entryId, archiveMonth, anchorId } of sorted) {
    // Ids from before the sha256 scheme are not /e/ routes the Function matches.
    if (!ENTRY_ID.test(entryId) || pageIds.has(entryId)) continue;
    const anchor = anchorId?.match(ANCHOR_ID)?.[1];
    if (anchorId !== null && !anchor) throw new Error(`Unexpected cold archive anchor: ${anchorId}`);
    const shard = shards[entryId[0]!]!;
    // The same id in two months: keep the first, like the route builder does.
    if (!Object.hasOwn(shard, entryId)) {
      shard[entryId] = anchor ? `${archiveMonth}#${anchor}` : archiveMonth;
    }
  }
  return shards;
}

/** Cold cards of the monthly pages, in the order the archive stores them. */
const CARD_COLD_RECORDS: readonly ColdAnchorRecord[] = Object.entries(ARCHIVE_BY_MONTH)
  .flatMap(([archiveMonth, file]) => file.entries
    .filter((entry) => entry.archiveTier === "cold")
    .map((entry) => ({
      entryId: entry.id,
      archiveMonth,
      anchorId: coldArchiveAnchorId(entry.url),
    })));

/** Cold articles the monthly pages do not list, so no card. */
const WITHHELD_COLD_RECORDS: readonly ColdAnchorRecord[] = Object.entries(ARCHIVE_BY_MONTH)
  .flatMap(([archiveMonth, file]) => {
    const listed = new Set(file.entries);
    return file.retainedEntries
      .filter((entry) => entry.archiveTier === "cold" && !listed.has(entry))
      .map((entry) => ({ entryId: entry.id, archiveMonth, anchorId: null }));
  });

export const COLD_ANCHOR_SHARDS = buildColdAnchorShards(
  // Cards first: an id that has a card in one month keeps pointing at it.
  [...CARD_COLD_RECORDS, ...WITHHELD_COLD_RECORDS],
  new Set(
    collectAddressableDetailEntries(DETAIL_PAGE_ENTRIES, ARCHIVE_WARM_ENTRIES)
      .map((entry) => entry.id),
  ),
);
