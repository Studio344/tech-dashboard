import { describe, expect, it } from "vitest";
import {
  ENTRY_TOC_MIN_PARAGRAPHS,
  entryTocItems,
  type EntryTocParagraph,
  type EntryTocSection,
} from "../web/src/lib/entry-toc.ts";

const sections: EntryTocSection[] = [
  { anchorId: "s-ja-1", tocKey: "ja-s1", num: 1, heading: "概要" },
  { anchorId: "s-ja-3", tocKey: "ja-s3", num: 2, heading: "変更点" },
];

const paragraphs = (n: number): EntryTocParagraph[] =>
  Array.from({ length: n }, (_, i) => ({
    id: `p-ja-${i + 1}`,
    tocKey: `p-ja-${i + 1}`,
    label: `段落${i + 1}…`,
  }));

describe("entryTocItems", () => {
  it("lists headed sections with their anchors, scroll-spy keys and ordinals", () => {
    expect(entryTocItems(true, sections, paragraphs(5))).toEqual([
      { href: "#s-ja-1", key: "ja-s1", num: 1, label: "概要" },
      { href: "#s-ja-3", key: "ja-s3", num: 2, label: "変更点" },
    ]);
  });

  it("falls back to paragraph excerpts numbered from 1 for unsectioned bodies", () => {
    const items = entryTocItems(false, [], paragraphs(ENTRY_TOC_MIN_PARAGRAPHS));
    expect(items.map((item) => item.num)).toEqual([1, 2, 3]);
    expect(items[2]).toEqual({ href: "#p-ja-3", key: "p-ja-3", num: 3, label: "段落3…" });
  });

  it("has no contents below the paragraph minimum or for an empty body", () => {
    expect(entryTocItems(false, [], paragraphs(ENTRY_TOC_MIN_PARAGRAPHS - 1))).toEqual([]);
    expect(entryTocItems(false, [], [])).toEqual([]);
  });

  it("keeps the section list even when the paragraph fallback would also apply", () => {
    expect(entryTocItems(true, sections, paragraphs(10))).toHaveLength(sections.length);
  });
});
