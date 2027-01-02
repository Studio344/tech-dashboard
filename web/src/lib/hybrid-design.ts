/**
 * hybrid-design.ts — pure helpers for the hybrid listing / article design
 * (D3 typographic covers as the base, real photos where the stored image is
 * usable).
 *
 * The photo/cover decision deliberately adds no criterion of its own: an entry
 * "has a photo" exactly when it still carries an image after the B1 placeholder
 * rule (image-quality.ts). Loaders already strip placeholders with
 * withoutLowQualityImage; the re-check here keeps the answer correct for any
 * caller that hands in an entry that did not go through a loader.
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

/** True when the entry's image is shown as a photo (B1 rule, nothing else). */
export function hasUsablePhoto(entry: { image?: { src?: string } }): boolean {
  const src = entry.image?.src;
  return typeof src === "string" && src.trim().length > 0 && !isLowQualityImageSrc(src);
}

/**
 * Hosts whose og:image is a generated card with the article title rendered
 * into the picture (Qiita serves these through imgix). They pass B1 and stay
 * photo cards in the listing, but the home lead sets the same title in large
 * type beside the photo, so a title-on-title lead is skipped there.
 */
const TITLE_BAKED_IMAGE_HOST_RE = /^qiita-user-contents\.imgix\.net$/i;

/**
 * True when the entry's photo can carry the home lead: it passes B1 and is not
 * a title-baked social card. Unparseable URLs are not lead photos.
 */
export function isLeadPhoto(entry: { image?: { src?: string } }): boolean {
  const src = entry.image?.src;
  if (typeof src !== "string" || !hasUsablePhoto(entry)) return false;
  let host: string;
  try {
    host = new URL(src).hostname;
  } catch {
    return false;
  }
  return !TITLE_BAKED_IMAGE_HOST_RE.test(host);
}

/** Same kind of card from the other hosts that serve one: GitHub, Zenn. */
const TITLE_CARD_HOST_RE = /^(?:opengraph\.githubassets\.com|static\.zenn\.studio)$/i;

/**
 * Pictures that do not stand being shown large and cropped: animations (they
 * would loop beside the title with no way to stop them), diagrams, and
 * YouTube's 480px still, which has black bars.
 */
const NOT_LARGE_PATH_RE = /\.(?:gif|svg)$|\/hqdefault\.jpg$/i;

/**
 * True when the entry's photo can be shown large at the top of its article,
 * with the title set over it: it passes B1, it is not a card with that same
 * title in it, and it is a still picture. The other articles open with a drawing (hero-art.ts).
 */
export function hasHeroPhoto(entry: { image?: { src?: string } }): boolean {
  const src = entry.image?.src;
  if (typeof src !== "string" || !isLeadPhoto(entry)) return false;
  // isLeadPhoto has parsed the address.
  const { hostname, pathname } = new URL(src);
  return !TITLE_CARD_HOST_RE.test(hostname)
    && !NOT_LARGE_PATH_RE.test(pathname)
    && !(hostname === "res.cloudinary.com" && pathname.startsWith("/zenn/"));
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
