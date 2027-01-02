/**
 * Whether the opening paragraph of an article body gets a drop cap, and which
 * size class. The cap itself is CSS `::first-letter` on the paragraph (see
 * pages/e/[id].astro): the text is not split or repeated in the markup, so a
 * screen reader reads the first character once, as part of its word.
 *
 * Only a first character that stands on its own as a large letter gets one:
 *
 * - "cjk": kanji, hiragana or katakana. The glyph fills its em box.
 * - "latin": an uppercase letter ("LLM", "BeamWeft"). Sized by its cap height.
 * - null: everything else. A digit would cut a number in two ("2" + "026年"),
 *   a lowercase name would lose its shape ("l" + "angchain-core"), and an
 *   opening bracket or symbol is not a letter. Those paragraphs keep the plain
 *   opening (8% of the Japanese bodies on 2027-01-02: 46 digit, 66 lowercase,
 *   19 bracket starts of 1,687).
 */
export type DropCapKind = "cjk" | "latin" | null;

const CJK_LETTER = /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;
// Small kana and the long-vowel mark never open a word on their own.
const CJK_NON_INITIAL = /^[ぁぃぅぇぉっゃゅょゎゕゖァィゥェォッャュョヮヵヶー・]/u;
const LATIN_UPPER = /^\p{Lu}/u;

export function dropCapKind(paragraph: string): DropCapKind {
  const first = [...paragraph.trimStart()][0];
  if (!first) return null;
  if (CJK_LETTER.test(first)) return CJK_NON_INITIAL.test(first) ? null : "cjk";
  // \p{Lu} also matches full-width and non-Latin capitals; only A-Z (with
  // accents) is sized by the Latin cap height.
  if (LATIN_UPPER.test(first) && /^[A-Za-zÀ-ÖØ-Þ]/.test(first)) return "latin";
  return null;
}
