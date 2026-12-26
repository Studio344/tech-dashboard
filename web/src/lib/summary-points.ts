/**
 * The article page shows a summary as a short list of points. The summary
 * itself stays one string of prose (index `summaryJa` / `summaryEn`, and the
 * longer stage-2 `summaryJa` / `summaryEn` of a body record): cards, RSS and
 * JSON feeds, search, and meta descriptions read that same string, so a list
 * marker stored in it would show up in all of them. The list exists only here,
 * at render time, one sentence per point.
 *
 * Nothing is dropped. A summary with more sentences than the limit has its
 * sentences grouped, in order, into that many points.
 *
 * Measured on data/index.json of 2026-12-26 04:01 UTC (2,000 live entries):
 * Japanese summaries have 1 sentence in 454, 2 in 1,491 and 3 in 55; English
 * 1 in 1,315, 2 in 680 and 3 in 5. None has more than 3, none has a line
 * break or a list marker.
 */

export const SUMMARY_POINT_LIMIT = 3;

export type SummaryPointLang = "ja" | "en";

/**
 * A list marker at the start of a point. Stored summaries carry none; this
 * keeps one from being printed next to the page's own marker if a generated
 * summary ever arrives as a list.
 */
const LEADING_LIST_MARKER = /^(?:[・•‣▪●◦]\s*|[*\-–—]\s+|\d{1,2}[.)]\s+|[①-⑩]\s*)/u;

const JA_OPENERS = "「『（(";
const JA_CLOSERS = "」』）)";
const JA_TERMINATORS = "。！？";

/**
 * A Japanese fragment this short is not a sentence of a summary: it is a
 * question used as a heading ("知識蒸留とは？") or a product name that ends in
 * a mark ("保育士バンク！"), both 7 characters in the live data. It stays with
 * the sentence next to it. A short real sentence ("料金は据え置きです。") is longer.
 */
const JA_MIN_SENTENCE_CHARS = 8;

function splitJaSentences(text: string): string[] {
  const chars = [...text];
  const parts: string[] = [];
  let depth = 0;
  let current = "";
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i]!;
    current += ch;
    if (JA_OPENERS.includes(ch)) depth++;
    else if (JA_CLOSERS.includes(ch)) depth = Math.max(0, depth - 1);
    if (!JA_TERMINATORS.includes(ch) || depth > 0) continue;
    const next = chars[i + 1];
    // "。」" and "！？": the sentence ends after the last mark, not between them.
    if (next !== undefined && (JA_TERMINATORS.includes(next) || JA_CLOSERS.includes(next))) continue;
    parts.push(current);
    current = "";
  }
  if (current.trim()) parts.push(current);

  const sentences: string[] = [];
  let carry = "";
  for (const part of parts.map((p) => p.trim()).filter(Boolean)) {
    const sentence = carry + part;
    if ([...sentence].length < JA_MIN_SENTENCE_CHARS) {
      carry = sentence;
      continue;
    }
    sentences.push(sentence);
    carry = "";
  }
  if (carry) {
    if (sentences.length > 0) sentences[sentences.length - 1] += carry;
    else sentences.push(carry);
  }
  return sentences;
}

/** A period after one of these does not end a sentence ("HP Inc. has formed ..."). */
const EN_ABBREVIATION = /(?:^|[\s(])(?:e\.g|i\.e|vs|Inc|Corp|Ltd|Co|Mr|Mrs|Ms|Dr|St|Jr|Sr|approx|est)\.$/;
/** "U.S.", "U.K.": a dotted acronym. */
const EN_DOTTED_ACRONYM = /(?:^|[\s(])(?:[A-Za-z]\.){2,}$/;
/** "No. 5". */
const EN_NUMBER_ABBREVIATION = /(?:^|[\s(])No\.$/;

function splitEnSentences(text: string): string[] {
  const sentences: string[] = [];
  const boundary = /[.!?]+["'”’)\]]*\s+/g;
  let start = 0;
  let match: RegExpExecArray | null;
  while ((match = boundary.exec(text)) !== null) {
    const end = match.index + match[0].length;
    const head = text.slice(start, end).trimEnd();
    const next = text[end] ?? "";
    // A sentence starts with a capital, a digit or a quote; "the U.S. to create" does not.
    if (!/[A-Z0-9"'“‘(]/.test(next)) continue;
    if (EN_ABBREVIATION.test(head) || EN_DOTTED_ACRONYM.test(head)) continue;
    if (EN_NUMBER_ABBREVIATION.test(head) && /[0-9]/.test(next)) continue;
    sentences.push(head);
    start = end;
  }
  const tail = text.slice(start).trim();
  if (tail) sentences.push(tail);
  return sentences;
}

/** The sentences of a summary, in order, with nothing removed but list markers. */
export function splitSummarySentences(text: string | null | undefined, lang: SummaryPointLang): string[] {
  const lines = (text ?? "")
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.trim().replace(LEADING_LIST_MARKER, "").trim())
    .filter(Boolean);
  return lines.flatMap((line) => (lang === "ja" ? splitJaSentences(line) : splitEnSentences(line)));
}

/**
 * Groups `sentences` into `limit` runs of neighbours so that the longest run
 * is as short as it can be. Sentence counts here are small (a stage-2 summary
 * of 200-300 Japanese characters has well under twenty), so every placement of
 * the cuts is tried.
 */
function groupSentences(sentences: readonly string[], limit: number, joiner: string): string[] {
  const lengths = sentences.map((s) => [...s].length);
  const found: { bounds: number[] | null; longest: number } = { bounds: null, longest: Number.POSITIVE_INFINITY };
  const cuts: number[] = [];
  const place = (from: number, remaining: number): void => {
    if (remaining === 0) {
      const bounds = [0, ...cuts, sentences.length];
      let longest = 0;
      for (let i = 0; i < bounds.length - 1; i++) {
        let sum = 0;
        for (let j = bounds[i]!; j < bounds[i + 1]!; j++) sum += lengths[j]!;
        longest = Math.max(longest, sum);
      }
      if (longest < found.longest) {
        found.longest = longest;
        found.bounds = bounds;
      }
      return;
    }
    for (let cut = from; cut <= sentences.length - remaining; cut++) {
      cuts.push(cut);
      place(cut + 1, remaining - 1);
      cuts.pop();
    }
  };
  place(1, limit - 1);
  const bounds = found.bounds ?? [0, sentences.length];
  const groups: string[] = [];
  for (let i = 0; i < bounds.length - 1; i++) {
    groups.push(sentences.slice(bounds[i]!, bounds[i + 1]!).join(joiner));
  }
  return groups;
}

/**
 * The points the article page lists for a summary: one per sentence, at most
 * `limit`. `lang` is the language the text is written in, which is not always
 * the language of the page (a summary shown as a fallback keeps its own).
 */
export function summaryPoints(
  text: string | null | undefined,
  lang: SummaryPointLang,
  limit: number = SUMMARY_POINT_LIMIT,
): string[] {
  const sentences = splitSummarySentences(text, lang);
  if (limit < 1 || sentences.length <= limit) return sentences;
  if (limit === 1) return [sentences.join(lang === "ja" ? "" : " ")];
  return groupSentences(sentences, limit, lang === "ja" ? "" : " ");
}
