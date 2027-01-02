/**
 * entry-art.ts: this site's own drawing of an entry (hero-art.ts), with the
 * category, colour and motif every surface must agree on, so the card, the
 * opening of the article and the picture of a shared link show one drawing.
 */
import { CATEGORY_META } from "./category-meta.ts";
import { ENTRY_MOTIFS } from "./entry-motifs.ts";
import type { NormalizedEntry } from "./entry-types.ts";
import { cardArt, cardGround, heroArt, heroArtMotifCount, shareArt, shareArtSheet, type ArtSubject, type ShareArt } from "./hero-art.ts";
import { isArxivEntry } from "./research-lane.ts";

const UNKNOWN_CATEGORY_COLOR = "#8a847e";

type EntryArtInput = Pick<NormalizedEntry, "id" | "category" | "source" | "sourceType" | "url">;

function drawnAs(entry: EntryArtInput): ArtSubject {
  const category = isArxivEntry(entry) ? "research" : entry.category;
  const motif = ENTRY_MOTIFS[entry.id];
  return {
    category,
    color: CATEGORY_META.find(({ slug }) => slug === entry.category)?.color ?? UNKNOWN_CATEGORY_COLOR,
    entryId: entry.id,
    // An article can move to a category with fewer motifs after it got its number.
    motif: motif === undefined ? undefined : motif % heroArtMotifCount(category),
  };
}

/** Inline SVG for the opening of the article. */
export const entryHeroArt = (entry: EntryArtInput): string => heroArt(drawnAs(entry));

/** `data:` URI for the <img> of a card. */
export const entryCardArt = (entry: EntryArtInput): string => cardArt(drawnAs(entry));

/** #rrggbb behind that drawing. */
export const entryCardGround = (entry: EntryArtInput): string => cardGround(drawnAs(entry));

/** File name and SVG source of the picture of a shared link. */
export const entryShareArt = (entry: EntryArtInput): ShareArt => shareArt(drawnAs(entry));

/** Every picture of a shared link that one of these entries has or can come to have. */
export function shareArtOf(entries: readonly EntryArtInput[]): ShareArt[] {
  const looks = new Map(entries.map(drawnAs).map((look) => [`${look.category} ${look.color}`, look]));
  return [...looks.values()].flatMap(({ category, color }) => shareArtSheet(category, color));
}
