import {
  ARCHIVE_BY_MONTH,
  ARCHIVE_GENERATED_AT,
} from "./archive.ts";
import {
  COLD_ARCHIVE_SEARCH_MAX_BYTES,
  COLD_ARCHIVE_SEARCH_WARN_BYTES,
  createColdArchiveSearchRecord,
  encodeColdArchiveSearchPayload,
  type ColdArchiveSearchBuildRecord,
  type ColdArchiveSearchWirePayload,
} from "./cold-archive-search-core.ts";
import { hasRealBody } from "./bodies.ts";
import { isListableEntry, titleForLang } from "./data.ts";
import { sourceAuthority } from "./source-meta.ts";

const records: ColdArchiveSearchBuildRecord[] = [];
const anchorIds = new Set<string>();

// Site search, not the monthly page: the monthly pages also list articles
// without an explainer body (isArchiveListableEntry), search does not
// (docs/09-editorial-quality-plan.md 4.4).
for (const [month, file] of Object.entries(ARCHIVE_BY_MONTH)) {
  for (const entry of file.entries) {
    if (entry.archiveTier !== "cold") continue;
    if (!isListableEntry(entry, { hasBody: hasRealBody(entry) })) continue;
    const record = createColdArchiveSearchRecord({
      id: entry.id,
      url: entry.url,
      month,
      archiveTier: entry.archiveTier,
      titleJa: titleForLang(entry, "ja"),
      titleEn: titleForLang(entry, "en"),
      title: entry.title,
      tags: entry.tags,
      source: entry.source,
      category: entry.category,
      authority: sourceAuthority(entry.source, entry.sourceType).kind,
      importance: entry.importance,
      publishedAt: entry.publishedAt,
    });
    if (!record) continue;
    if (anchorIds.has(record.anchorId)) {
      throw new Error(`Duplicate cold archive search anchor: ${record.anchorId}`);
    }
    anchorIds.add(record.anchorId);
    records.push(record);
  }
}

records.sort((left, right) =>
  right.publishedDay.localeCompare(left.publishedDay)
  || left.anchorId.localeCompare(right.anchorId),
);

export const COLD_ARCHIVE_SEARCH_RECORDS: readonly ColdArchiveSearchBuildRecord[] =
  Object.freeze(records);

export const COLD_ARCHIVE_SEARCH_PAYLOAD: ColdArchiveSearchWirePayload =
  Object.freeze(encodeColdArchiveSearchPayload(records, ARCHIVE_GENERATED_AT));

export const COLD_ARCHIVE_SEARCH_SERIALIZED = JSON.stringify(
  COLD_ARCHIVE_SEARCH_PAYLOAD,
);

const serializedBytes = new TextEncoder()
  .encode(COLD_ARCHIVE_SEARCH_SERIALIZED).byteLength;
if (serializedBytes > COLD_ARCHIVE_SEARCH_MAX_BYTES) {
  throw new Error(
    `Cold archive search index exceeds ${COLD_ARCHIVE_SEARCH_MAX_BYTES} bytes: ${serializedBytes}`,
  );
}
// Annotation only: growing data must not turn a build red before the limit.
if (serializedBytes > COLD_ARCHIVE_SEARCH_WARN_BYTES) {
  console.warn(
    `::warning::Cold archive search index is ${serializedBytes} bytes: ${COLD_ARCHIVE_SEARCH_MAX_BYTES - serializedBytes} bytes left before the build stops.`,
  );
}
