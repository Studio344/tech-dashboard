import { ARCHIVE_WARM_ENTRIES } from "./archive.ts";
import { COLD_ARCHIVE_SEARCH_RECORDS } from "./cold-archive-search.ts";
import { DETAIL_PAGE_ENTRIES } from "./data.ts";
import { collectAddressableDetailEntries } from "./detail-addressability.ts";

/**
 * Article id → its card on a monthly archive page, for cold articles that have
 * no /e/<id>/ page. The Pages Function for /e/<id>/ reads one shard when the
 * page is missing and redirects there (functions/_shared/cold-anchor.ts,
 * docs/08-cold-article-links.md).
 *
 * Built from the same records as the cold archive search, which are the cards
 * the monthly pages render with an anchor, so a destination always exists.
 */
export const COLD_ANCHOR_SHARD_KEYS: readonly string[] = [..."0123456789abcdef"];

const ENTRY_ID = /^[0-9a-f]{16}$/;
const ANCHOR_ID = /^archive-entry-([0-9a-f]{16})$/;

export function buildColdAnchorShards(
  records: ReadonlyArray<{ entryId: string; archiveMonth: string; anchorId: string }>,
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
    const anchor = anchorId.match(ANCHOR_ID)?.[1];
    if (!anchor) throw new Error(`Unexpected cold archive anchor: ${anchorId}`);
    const shard = shards[entryId[0]!]!;
    // The same id in two months: keep the first, like the route builder does.
    if (!Object.hasOwn(shard, entryId)) shard[entryId] = `${archiveMonth}#${anchor}`;
  }
  return shards;
}

export const COLD_ANCHOR_SHARDS = buildColdAnchorShards(
  COLD_ARCHIVE_SEARCH_RECORDS,
  new Set(
    collectAddressableDetailEntries(DETAIL_PAGE_ENTRIES, ARCHIVE_WARM_ENTRIES)
      .map((entry) => entry.id),
  ),
);
