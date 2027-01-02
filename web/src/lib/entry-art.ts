/**
 * entry-art.ts: this site's own drawing of an entry (hero-art.ts), with the
 * category and colour every surface must agree on, so the card, the opening of
 * the article and the picture of a shared link show one and the same drawing.
 */
import { CATEGORY_META } from "./category-meta.ts";
import type { NormalizedEntry } from "./entry-types.ts";
import { cardArt, heroArt, shareArt, type ShareArt } from "./hero-art.ts";
import { isArxivEntry } from "./research-lane.ts";

const UNKNOWN_CATEGORY_COLOR = "#8a847e";

type EntryArtInput = Pick<NormalizedEntry, "id" | "category" | "source" | "sourceType" | "url">;

function drawnAs(entry: EntryArtInput): [category: string, color: string, entryId: string] {
  const color = CATEGORY_META.find((category) => category.slug === entry.category)?.color;
  return [isArxivEntry(entry) ? "research" : entry.category, color ?? UNKNOWN_CATEGORY_COLOR, entry.id];
}

/** Inline SVG for the opening of the article. */
export const entryHeroArt = (entry: EntryArtInput): string => heroArt(...drawnAs(entry));

/** `data:` URI for the <img> of a card. */
export const entryCardArt = (entry: EntryArtInput): string => cardArt(...drawnAs(entry));

/** File name and SVG source of the picture of a shared link. */
export const entryShareArt = (entry: EntryArtInput): ShareArt => shareArt(...drawnAs(entry));
