/**
 * hybrid-design.ts — pure helpers for the hybrid listing / article design.
 * Every picture on the site is its own drawing (entry-art.ts); the cover
 * pattern is the base layer and the fill of a picture that fails.
 *
 * Imports no data artifact so unit tests can exercise it directly.
 */
import { isLowQualityImageSrc } from "./image-quality.ts";
import type { NormalizedEntry } from "./entry-types.ts";

/** Kicker labels for the delivery format (same wording as the article page). */
export const SOURCE_TYPE_LABEL: Readonly<
  Record<NormalizedEntry["sourceType"], { ja: string; en: string }>
> = {
  release: { ja: "リリース", en: "Release" },
  changelog: { ja: "変更履歴", en: "Changelog" },
  paper: { ja: "論文", en: "Paper" },
  blog: { ja: "ブログ", en: "Blog" },
  community: { ja: "コミュニティ", en: "Community" },
};

/** Number of cover compositions (stripes, arcs, diagonals, rule grid). */
export const COVER_PATTERN_COUNT = 4;

export type CoverPattern = 0 | 1 | 2 | 3;

/** 32-bit FNV-1a over the code points of `value`. */
function fnv1a(value: string): number {
  let hash = 2166136261;
  for (const char of value) {
    hash ^= char.codePointAt(0) ?? 0;
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

/**
 * Cover composition for an entry. Deterministic in the entry id so a card,
 * and the home lead of the same entry always share one look,
 * and a rebuild never reshuffles covers.
 */
export function coverPattern(entryId: string): CoverPattern {
  return (fnv1a(entryId) % COVER_PATTERN_COUNT) as CoverPattern;
}

/** True when the source shares a usable picture of its own (B1 rule, nothing else). The site does not show it. */
export function hasUsablePhoto(entry: { image?: { src?: string } }): boolean {
  const src = entry.image?.src;
  return typeof src === "string" && src.trim().length > 0 && !isLowQualityImageSrc(src);
}

/**
 * Grid span for a listing card: high-importance entries take two columns,
 * matching the "filled cover / colour flag" emphasis of the design.
 */
export function cardSpan(importance: number): 1 | 2 {
  return importance >= 3 ? 2 : 1;
}

/**
 * Big day numeral for a JST day key ("2026-12-09" → "09"). Throws on a key
 * that is not YYYY-MM-DD so a format change in groupByDay fails the build
 * instead of printing a wrong date.
 */
export function dayNumeral(dayKey: string): string {
  const match = /^\d{4}-\d{2}-(\d{2})$/.exec(dayKey);
  if (!match) throw new Error(`dayNumeral: expected YYYY-MM-DD, got "${dayKey}"`);
  return match[1];
}
