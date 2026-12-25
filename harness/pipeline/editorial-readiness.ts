/**
 * Editorial readiness: which parts of an article are in place when the
 * Publisher writes the index.
 *
 * This is the measurement half of the publication gate described in
 * docs/09-editorial-quality-plan.md. It decides nothing: the Publisher only
 * reports the numbers in `health.editorialReadiness` and keeps every entry in
 * the index. Since stage 1 the Web listings withhold entries without a real
 * summary (web/src/lib/entry-publication.ts isListableEntry); body and image
 * are still measured only.
 *
 * "Summary ready" reuses the queue's own predicate (`needsSummaryGeneration`),
 * so the reported backlog and this report can never disagree about what a
 * real summary is.
 */
import type { Importance } from "../types.ts";
import { hasSufficientSourceGrounding } from "./source-grounding.ts";
import { needsSummaryGeneration, type SummaryQualityInput } from "./summary-quality.ts";

export interface EditorialReadinessEntry extends SummaryQualityInput {
  id: string;
  url: string;
  importance: Importance;
  image?: { src?: string | null } | null;
}

export interface EditorialReadiness {
  summary: boolean;
  body: boolean;
  image: boolean;
  /** Summary, body and image are all in place. */
  complete: boolean;
}

export interface EditorialReadinessBucket {
  total: number;
  summaryReady: number;
  bodyReady: number;
  imageReady: number;
  complete: number;
}

/**
 * Counts of entries without a real summary. The name dates from the shadow
 * stage and is kept so earlier snapshots stay comparable; since stage 1 these
 * are the entries the Web listings actually withhold.
 */
export interface EditorialGateShadow {
  /** New entries in this snapshot that the summary gate withholds from listings. */
  heldNewEntries: number;
  /**
   * Of those, entries the summary queue cannot serve because the source text
   * is too thin. A gate without an expiry would withhold them indefinitely.
   */
  heldNewEntriesWithoutGrounding: number;
  /** Entries already in the index earlier that still have no real summary. */
  publishedWithoutSummary: number;
  publishedWithoutSummaryAndGrounding: number;
}

export interface EditorialReadinessReport {
  /**
   * "summary-gate": stage 1. Web listings withhold entries without a real
   * summary. The Publisher itself withholds nothing: every entry stays in the
   * index. (Snapshots written before stage 1 carry "shadow".)
   */
  stage: "summary-gate";
  all: EditorialReadinessBucket;
  byImportance: Record<"1" | "2" | "3", EditorialReadinessBucket>;
  /** Entries that were not in the baseline index of this run. */
  newEntries: EditorialReadinessBucket;
  gateShadow: EditorialGateShadow;
  /** Median length of real Japanese summaries, in characters. */
  summaryJaMedianChars: number | null;
}

export interface EditorialReadinessContext<T extends EditorialReadinessEntry> {
  /** Whether the entry was already in the index this run started from. */
  isBaselineEntry: (entry: T) => boolean;
  /** Entry ids that hold a real long-form body. */
  bodyIds: ReadonlySet<string>;
}

export function assessEditorialReadiness(
  entry: EditorialReadinessEntry,
  hasBody: boolean,
): EditorialReadiness {
  const summary = !needsSummaryGeneration(entry);
  const image = Boolean(entry.image?.src?.trim());
  return { summary, body: hasBody, image, complete: summary && hasBody && image };
}

function emptyBucket(): EditorialReadinessBucket {
  return { total: 0, summaryReady: 0, bodyReady: 0, imageReady: 0, complete: 0 };
}

function addToBucket(bucket: EditorialReadinessBucket, readiness: EditorialReadiness): void {
  bucket.total += 1;
  if (readiness.summary) bucket.summaryReady += 1;
  if (readiness.body) bucket.bodyReady += 1;
  if (readiness.image) bucket.imageReady += 1;
  if (readiness.complete) bucket.complete += 1;
}

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? sorted[middle]!
    : Math.round((sorted[middle - 1]! + sorted[middle]!) / 2);
}

export function summarizeEditorialReadiness<T extends EditorialReadinessEntry>(
  entries: readonly T[],
  context: EditorialReadinessContext<T>,
): EditorialReadinessReport {
  const all = emptyBucket();
  const byImportance: Record<string, EditorialReadinessBucket> & EditorialReadinessReport["byImportance"] = {
    "1": emptyBucket(),
    "2": emptyBucket(),
    "3": emptyBucket(),
  };
  const newEntries = emptyBucket();
  const gateShadow: EditorialGateShadow = {
    heldNewEntries: 0,
    heldNewEntriesWithoutGrounding: 0,
    publishedWithoutSummary: 0,
    publishedWithoutSummaryAndGrounding: 0,
  };
  const summaryJaLengths: number[] = [];

  for (const entry of entries) {
    const readiness = assessEditorialReadiness(entry, context.bodyIds.has(entry.id));
    addToBucket(all, readiness);
    // Stored data is not trusted to hold only 1-3: an unknown level still
    // counts in `all`, and must never abort a Publisher run.
    const importanceBucket = byImportance[String(entry.importance)];
    if (importanceBucket) addToBucket(importanceBucket, readiness);
    const isNew = !context.isBaselineEntry(entry);
    if (isNew) addToBucket(newEntries, readiness);
    if (readiness.summary) {
      summaryJaLengths.push((entry.summaryJa ?? "").trim().length);
      continue;
    }
    const grounded = hasSufficientSourceGrounding(entry);
    if (isNew) {
      gateShadow.heldNewEntries += 1;
      if (!grounded) gateShadow.heldNewEntriesWithoutGrounding += 1;
    } else {
      gateShadow.publishedWithoutSummary += 1;
      if (!grounded) gateShadow.publishedWithoutSummaryAndGrounding += 1;
    }
  }

  return {
    stage: "summary-gate",
    all,
    byImportance,
    newEntries,
    gateShadow,
    summaryJaMedianChars: median(summaryJaLengths),
  };
}
