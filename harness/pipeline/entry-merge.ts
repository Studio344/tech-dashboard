import type { Importance, NormalizedEntry } from "../types.ts";
import { findSummaryGroundingIssues } from "./source-grounding.ts";
import { findVerbatimSourceReuse, hasUsableBilingualSummary, isUsableSummaryText } from "./summary-quality.ts";
import { normalizeTags } from "./tag.ts";

const SUMMARY_FIELDS = ["summaryJa", "summaryEn"] as const;

function filled(value: string | undefined): string {
  return typeof value === "string" && value.trim() ? value : "";
}

function fillText(primary: string | undefined, fallback: string | undefined): string {
  return filled(primary) || filled(fallback);
}

function maxImportance(primary: Importance, fallback: Importance): Importance {
  return Math.max(primary, fallback) as Importance;
}

function dedupeTags(tags: string[]): string[] {
  return normalizeTags(tags, 10);
}

/**
 * Keep the established row's identity when a different source wins a
 * same-URL merge.
 *
 * The id is sha256(source.id + url), so two sources that carry the same URL
 * (openai-blog / openai-news, github-blog-ai / github-copilot, ...) produce two
 * ids. Letting the newer collection win the whole row swapped id and source
 * back and forth, and every swap turned the losing /e/<id>/ into a 404.
 * Content (titles, summaries, dates, enrichment) still comes from `merged`;
 * the id, source and the display fields owned by that source (sourceType for
 * the favicon/label, category) stay with the row that was already published.
 * Lifecycle fields (halfLife, archiveTier, evergreen, knowledgeEligible) are
 * left to the caller: the worker re-derives them from the kept source, and
 * the archive must keep taking tier updates from the live row.
 */
export function withEstablishedIdentity(
  merged: NormalizedEntry,
  established: NormalizedEntry,
): NormalizedEntry {
  if (merged.id === established.id) return merged;
  return {
    ...merged,
    id: established.id,
    source: established.source,
    sourceType: established.sourceType,
    category: established.category,
  };
}

/**
 * Languages in which `row` holds a real summary by the publisher's gates.
 * Stand-in text is blanked before the source checks: a title echo that does not
 * name the plan or platform must not discard the real text beside it.
 */
function realSummaryFields(row: NormalizedEntry, titles: readonly string[]) {
  const usable = SUMMARY_FIELDS.filter((field) => isUsableSummaryText(row[field], titles));
  const judged = {
    ...row,
    summaryJa: usable.includes("summaryJa") ? row.summaryJa : "",
    summaryEn: usable.includes("summaryEn") ? row.summaryEn : "",
  };
  if (findSummaryGroundingIssues(judged, judged).length > 0) return [];
  const copied = new Set<string>(findVerbatimSourceReuse(judged, judged).map((issue) => issue.field));
  return usable.filter((field) => !copied.has(field));
}

/**
 * Stand-in text is not a summary, so it must not displace a real one from the
 * other row (R-011, R-013). That text is judged against the merged title and
 * excerpt: the publisher rejects contaminated, ungrounded or copied summaries,
 * and a merge must not bring one back.
 */
function keepRealSummary(merged: NormalizedEntry, fallback: NormalizedEntry): NormalizedEntry {
  // Titles of both rows: the echo of a title that has since changed is still a stand-in.
  const titles = [merged, fallback].flatMap((row) => [row.title, row.titleJa, row.titleEn]);
  if (hasUsableBilingualSummary(merged, titles)) return merged;
  const current = realSummaryFields(merged, titles);
  const real = realSummaryFields(
    { ...merged, summaryJa: fallback.summaryJa, summaryEn: fallback.summaryEn },
    titles,
  );
  if (real.every((field) => current.includes(field))) return merged;
  return {
    ...merged,
    summaryJa: real.includes("summaryJa") ? fallback.summaryJa : merged.summaryJa,
    summaryEn: real.includes("summaryEn") ? fallback.summaryEn : merged.summaryEn,
  };
}

export function mergeEntryEnrichment(
  primary: NormalizedEntry,
  fallback: NormalizedEntry | undefined,
): NormalizedEntry {
  if (!fallback) return primary;

  // A fetched article excerpt (or the record of a failed attempt) must not be
  // overwritten by the feed description every time the item is re-collected:
  // the article lane is bounded per run and marks each attempt exactly once.
  // feedSnippet travels with the marker: it is the text source-owned
  // decisions keep being evaluated on once contentSnippet holds article prose.
  // An article-origin side that lost its feed text (enriched before
  // feedSnippet existed) heals from the feed-origin side's contentSnippet,
  // which is the freshly collected feed description.
  const feedTextOf = (side: NormalizedEntry): string | undefined =>
    !side.excerptOrigin && typeof side.contentSnippet === "string" && side.contentSnippet.trim()
      ? side.contentSnippet
      : undefined;
  const carry = (enriched: NormalizedEntry, other: NormalizedEntry) => {
    const feedSnippet = enriched.feedSnippet ?? (enriched.excerptOrigin === "article" ? feedTextOf(other) : undefined);
    return {
      contentSnippet: enriched.contentSnippet,
      excerptOrigin: enriched.excerptOrigin,
      ...(feedSnippet !== undefined ? { feedSnippet } : {}),
    };
  };
  const excerpt = primary.excerptOrigin
    ? carry(primary, fallback)
    : fallback.excerptOrigin
      ? carry(fallback, primary)
      : {};

  const merged: NormalizedEntry = {
    ...primary,
    ...excerpt,
    titleJa: fillText(primary.titleJa, fallback.titleJa),
    titleEn: fillText(primary.titleEn, fallback.titleEn),
    summaryJa: fillText(primary.summaryJa, fallback.summaryJa),
    summaryEn: fillText(primary.summaryEn, fallback.summaryEn),
    bodyJa: fillText(primary.bodyJa, fallback.bodyJa),
    bodyEn: fillText(primary.bodyEn, fallback.bodyEn),
    publishedAt: primary.publishedAt ?? fallback.publishedAt,
    tags: dedupeTags([...primary.tags, ...fallback.tags]),
    importance: maxImportance(primary.importance, fallback.importance),
    image: primary.image ?? fallback.image,
    clusterId: primary.clusterId ?? fallback.clusterId,
    evergreen: primary.evergreen ?? fallback.evergreen,
    raw: primary.raw ?? fallback.raw,
  };
  return keepRealSummary(merged, fallback);
}
