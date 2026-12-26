/**
 * web/src/lib/article-analysis.ts
 *
 * The stage-2 fields of a stored body record (worker/src/editorial-stage2.ts),
 * as the article page shows them: an analysis under its own heading, apart from
 * the body that states the facts, and a longer summary in place of the short
 * index summary. Only importance-3 articles generated since stage 2 carry them;
 * every other record yields null here and the page looks as before.
 *
 * Pure and free of data and worker imports, like body-quality.ts.
 */
import { looksCompleteBodyText } from "./body-quality.ts";

export interface EditorialRecordFields {
  summaryJa?: unknown;
  summaryEn?: unknown;
  analysisJa?: unknown;
  analysisEn?: unknown;
  analysisRelatedIds?: unknown;
}

function prose(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

/** Both languages, complete sentences; otherwise neither is shown. */
function bilingual(ja: unknown, en: unknown): { ja: string; en: string } | null {
  const pair = { ja: prose(ja), en: prose(en) };
  if (!pair.ja || !pair.en) return null;
  if (!looksCompleteBodyText(pair.ja, "ja") || !looksCompleteBodyText(pair.en, "en")) return null;
  return pair;
}

export interface ArticleAnalysis {
  /** Paragraphs, in order. */
  ja: string[];
  en: string[];
  /** Ids of the past articles the analysis cites. */
  relatedIds: string[];
}

function paragraphs(text: string): string[] {
  return text.split(/\n{2,}/).map((part) => part.replace(/\s*\n\s*/g, " ").trim()).filter(Boolean);
}

export function analysisForRecord(record: EditorialRecordFields | null | undefined): ArticleAnalysis | null {
  if (!record) return null;
  const pair = bilingual(record.analysisJa, record.analysisEn);
  if (!pair) return null;
  const relatedIds = Array.isArray(record.analysisRelatedIds)
    ? record.analysisRelatedIds.filter((id): id is string => typeof id === "string" && id.length > 0)
    : [];
  return { ja: paragraphs(pair.ja), en: paragraphs(pair.en), relatedIds: [...new Set(relatedIds)] };
}

/** The longer summary of a stage-2 record, or null. */
export function expandedSummaryForRecord(
  record: EditorialRecordFields | null | undefined,
): { ja: string; en: string } | null {
  return record ? bilingual(record.summaryJa, record.summaryEn) : null;
}

/**
 * The longer summary a home card shows in place of the index summary, or null
 * for the index summary. Importance-3 cards only: they are the double-width
 * cards, the only ones with room for 200-300 characters, and stage 2 writes
 * the longer summary for importance 3 alone.
 */
export function cardExpandedSummary(
  importance: number,
  record: EditorialRecordFields | null | undefined,
): { ja: string; en: string } | null {
  return importance === 3 ? expandedSummaryForRecord(record) : null;
}
