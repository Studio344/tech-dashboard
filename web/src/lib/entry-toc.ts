/**
 * Contents list of an article page, per language. The page renders the same
 * items twice: in the right rail (>1180px) and as the folded <details> above
 * the body where the rail is hidden (<=1180px), so both stay in step.
 */
export interface EntryTocItem {
  /** In-page anchor ("#s-ja-2" or "#p-ja-5"). */
  href: string;
  /** Scroll-spy key matching the paragraphs' data-toc-key. */
  key: string;
  /** Display ordinal (zero-padded by the page). */
  num: number;
  label: string;
}

export interface EntryTocSection {
  anchorId: string;
  tocKey: string;
  /** 1-based ordinal among headed sections. */
  num: number | null;
  heading: string | null;
}

export interface EntryTocParagraph {
  id: string;
  tocKey: string;
  label: string;
}

/** Paragraph-excerpt contents only pay off from this many paragraphs. */
export const ENTRY_TOC_MIN_PARAGRAPHS = 3;

/**
 * Headed sections when the body is sectioned (`useSectionToc`; pass only the
 * headed sections); otherwise paragraph excerpts when there are at least
 * ENTRY_TOC_MIN_PARAGRAPHS of them; otherwise no contents.
 */
export function entryTocItems(
  useSectionToc: boolean,
  headedSections: readonly EntryTocSection[],
  paragraphs: readonly EntryTocParagraph[],
): EntryTocItem[] {
  if (useSectionToc) {
    return headedSections.map((s) => ({
      href: `#${s.anchorId}`,
      key: s.tocKey,
      num: s.num ?? 0,
      label: s.heading ?? "",
    }));
  }
  if (paragraphs.length >= ENTRY_TOC_MIN_PARAGRAPHS) {
    return paragraphs.map((p, i) => ({
      href: `#${p.id}`,
      key: p.tocKey,
      num: i + 1,
      label: p.label,
    }));
  }
  return [];
}
