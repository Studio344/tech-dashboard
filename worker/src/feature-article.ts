/**
 * worker/src/feature-article.ts
 *
 * The feature format: what editorial stage 2 writes in Japanese for an
 * importance-3 article since revision v2 (editorial-stage2.ts). One signed
 * article of up to 3,500-4,500 characters in which an AI writer (writers.ts)
 * tells what happened and, in the same flow of text, what it makes of it:
 * background, commentary, impressions, outlook. There is no separate analysis
 * field and no list of viewpoints any more.
 *
 * The reader can still tell report from commentary, sentence by sentence:
 *   - a sentence that states a fact ends with the number of its source:
 *     [1] is the original article, [2] and up are past articles of this site;
 *   - a sentence of commentary carries no number and is worded as the
 *     writer's view (「編集部としては」, 「〜ではないか」).
 *
 * Nothing here loosens what a body may claim. Facts, background and other
 * people's opinions come from the material only; a writer has no biography
 * and no experience of its own. The independent check of stage 2 runs on
 * every sentence of the article, and an article with one unsupported sentence
 * is not published: the job falls back to the standard format (the body and
 * summary every other article gets). A missing source number is not an
 * unsupported sentence: when the check finds the fact in a source and names it,
 * the number is added to the sentence (parseUncitedFacts, withSourceNumbers).
 *
 * The English text of the record stays the stage-2 English body and summary.
 *
 * Pure: no network, no Cloudflare types. The consumer
 * (worker-body/src/index.ts) makes the calls.
 */
import {
  compact,
  type BodyPromptEntry,
  type RelatedPastArticle,
} from "./body-generate.ts";
import {
  findUnsupportedTokens,
  materialLines,
  sectionAfter,
  splitSentences,
  stage2Evidence,
  type FocusItem,
  type Stage2Sentence,
  type Stage2Verification,
} from "./editorial-stage2.ts";
import type { FeatureOutcomeDetail } from "./feature-outcomes.ts";
import { summaryLinesWithoutMarkers } from "./prompt.ts";
import { writerBylineJa, type Writer } from "./writers.ts";
import { splitSummarySentences } from "../../web/src/lib/summary-points.ts";

export const MARK_FEATURE_SUMMARY = "@@SUMMARY";
export const MARK_FEATURE_BODY = "@@BODY";

export const FEATURE_SUMMARY_POINTS = 3;

// ---------------------------------------------------------------------------
// Length band. It scales with the material, as every other band does: a short
// source gets a short article instead of a padded one.
// ---------------------------------------------------------------------------

export interface FeatureLengthPlan {
  sourceChars: number;
  jaMinChars: number;
  jaMaxChars: number;
  minSections: number;
  maxSections: number;
}

const FEATURE_JA_CEILING_CHARS = 4_500;
const FEATURE_JA_FLOOR_CHARS = 1_200;
/** 3,500 of 4,500: the approved band of the format at full length. */
const FEATURE_BAND_LOWER_RATIO = 3_500 / 4_500;
/** An article shorter than this share of the band's lower end is not one. */
const FEATURE_ACCEPT_LOWER_RATIO = 0.6;
/**
 * Nothing longer is stored, whatever the band: it also bounds what a page shows.
 * Counted as parseFeature counts: the body without source numbers and without
 * whitespace, heading lines included. 6,000 until 2026-12-29, when the first
 * article of the format came out at 5,729 by this count against a 4,500 band;
 * an article over the limit gets the standard format instead (tryStage2 in
 * worker-body/src/index.ts), so the entry still has a body.
 */
export const FEATURE_JA_HARD_MAX_CHARS = 5_000;

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function roundToTen(value: number): number {
  return Math.round(value / 10) * 10;
}

/**
 * The band of the article from the length of the full text. Commentary adds to
 * what the source says, so the article may be somewhat longer than a plain
 * explainer of the same source, but only somewhat: about 6,000 characters of
 * English or 3,750 of Japanese reach the full 3,500-4,500 band.
 */
export function featureLengthPlan(fullText: string, lang: BodyPromptEntry["lang"]): FeatureLengthPlan {
  const sourceChars = fullText.replace(/\s+/g, " ").trim().length;
  const jaMaxChars = roundToTen(
    clamp(sourceChars * (lang === "ja" ? 1.2 : 0.75), FEATURE_JA_FLOOR_CHARS, FEATURE_JA_CEILING_CHARS),
  );
  // About 500 JA chars under a heading from 2,000 chars up (750 at full length
  // until 2027-01-02, with 5-6 and 4-5 sections; the two stored articles ran
  // 671 and 1,003 chars per section, with paragraphs of up to 476).
  const maxSections = jaMaxChars >= 3_500 ? 9 : jaMaxChars >= 2_000 ? 7 : 4;
  return {
    sourceChars,
    jaMinChars: roundToTen(jaMaxChars * FEATURE_BAND_LOWER_RATIO),
    jaMaxChars,
    minSections: maxSections >= 7 ? maxSections - 2 : maxSections - 1,
    maxSections,
  };
}

/**
 * What one section may take when the article fills its band with the most
 * sections allowed: a size the writing model can hold to while it writes,
 * which a total it would have to count at the end is not.
 */
export function featureSectionChars(plan: FeatureLengthPlan): number {
  return roundToTen(plan.jaMaxChars / plan.maxSections);
}

// ---------------------------------------------------------------------------
// Sources and their numbers.
// ---------------------------------------------------------------------------

/** [1] is the original article; past article `index` (0-based) is [index + 2]. */
export const FEATURE_SOURCE_NUMBER_ORIGINAL = 1;

export function featureSourceCount(related: readonly RelatedPastArticle[]): number {
  return 1 + related.length;
}

function numberedPastLines(related: readonly RelatedPastArticle[]): string[] {
  if (related.length === 0) return ["(none)"];
  return related.map((item, index) => {
    const date = item.publishedAt ? ` (${item.publishedAt.slice(0, 10)})` : "";
    return `[${index + 2}]${date} ${compact(item.title, 200)} — ${item.summaryJa} / ${item.summaryEn}`;
  });
}

const CITATION_RE = /\[(\d{1,2})\]/g;

/** Source numbers in `text`, in order of first appearance. */
export function citedSourceNumbers(text: string): number[] {
  const seen: number[] = [];
  for (const match of text.matchAll(CITATION_RE)) {
    const n = Number(match[1]);
    if (!seen.includes(n)) seen.push(n);
  }
  return seen;
}

export function withoutCitations(text: string): string {
  return text.replace(CITATION_RE, "");
}

// ---------------------------------------------------------------------------
// Writing prompt. Plain text with marker lines (LL-106/LL-115).
// ---------------------------------------------------------------------------

/** Quoted in the verifier prompt too, so both sides apply the same rules. */
export const FEATURE_HARD_RULES: readonly string[] = [
  "・記事情報にも過去記事にも無い製品名・企業名・人名・バージョン番号・数値・日付・価格・対応プラットフォーム・ベンチマーク・引用を書かない。",
  "・固有名詞と数値は、記事情報または過去記事にある表記のまま書く (英字の名称をカタカナに直さない、単位を換算しない)。",
  "・背景や経緯として書けるのは、記事情報と過去記事に書かれていることだけである。一般知識、他社や業界の動向、前提知識の解説を外から足さない。",
  "・他の人 (利用者、開発者、専門家、コミュニティ、他媒体) の意見・反応・評判は、記事情報か過去記事に書かれているものだけを、誰の意見かと出典番号を添えて書く。材料に無い反応や評判を作らない。",
  "・書き手に経歴や体験を持たせない。「使ってみた」「試したところ」「触ってみると」「取材した」「筆者の経験では」のように、自分で使った・試した・見聞きした・取材したと読める表現を書かない。",
  "・実在の書き手・評論家・媒体の名前を、文体の手本としても比較としても出さない。記事情報に登場する人物や媒体を、事実として出典番号つきで書くことは妨げない。",
  "・将来の予測を断定しない。「〜する」「〜になる」と言い切らず、根拠とともに「〜の可能性がある」「〜かは示されていない」と書く。",
  "・材料から言えることが少ないときは短く書いて終える。分量を満たすために内容を作らない。",
  "・「記事情報」「過去記事」「抜粋」「材料」などの材料名に文中で触れない。根拠は出典番号だけで示す。",
];

export function buildFeaturePromptJa(
  e: BodyPromptEntry,
  fullText: string,
  related: readonly RelatedPastArticle[],
  writer: Writer,
): string {
  const plan = featureLengthPlan(fullText, e.lang);
  return [
    `あなたは、このサイトのAI編集部の書き手「${writer.nameJa}」(${writer.roleJa}) として記事を書きます。以下の「記事情報」と「過去記事」だけを材料に、日本語の読み物型の記事を書いてください。記事情報の「本文」は元記事の全文です。`,
    "",
    "書き手の型:",
    `・${writer.stance}`,
    ...writer.voice.map((line) => `・${line}`),
    "",
    "この記事の作り:",
    "・何が起きたかの説明に、書き手の考察・感想・背景・展望を、本文の流れの中で織り込む。「考察」「感想」「視点」のような欄を作らず、観点ごとの項目や箇条書きに分けない。",
    "・事実を述べた文と、書き手の考えを述べた文を、読み手が見分けられるようにする。",
    "  - 事実を述べた文には、根拠の出典番号を文末の句点の直前に付ける。[1] は元記事 (記事情報)、[2] 以降は下の過去記事に付いている番号である。",
    "  - 出典番号は段落ごとではなく、文ごとに付ける。1 つの段落に事実の文が続くときも、最後の文だけでなく全部の文に付ける (例:「A は B を公開した[1]。対象は C である[1]。」)。記事の書き出し、セクションの最初の文、「〜は 2 つある」のように数や内訳を示す文も、事実を述べていれば同じである。",
    `  - 書き手の考察・感想・展望の文には出典番号を付けず、「${writer.commentaryMarkers[0]}」「${writer.commentaryMarkers[1]}〜${writer.commentaryMarkers[2]}」「〜ではないか」「〜かもしれない」のように、考えであることが分かる言い回しで書く。`,
    "・考察は、出典番号つきで述べた事実に続けて書き、どの事実からそう考えるのかが分かるようにする。",
    "",
    "絶対条件 (1つでも破った出力は破棄されます):",
    ...FEATURE_HARD_RULES,
    "",
    "出力形式 (この2つの見出し行をこの順でそのまま使う):",
    MARK_FEATURE_SUMMARY,
    `(要点を ${FEATURE_SUMMARY_POINTS} 行。1 行に 1 文だけを書き、行ごとに改行する。各行は「。」で終え、行の途中に「。」「！」「？」を置かない。補足は「、」でつなぐか省く。各 40〜90 文字。記事情報にある事実だけを書き、考察は書かない。出典番号、行頭の記号、番号は付けない。${FEATURE_SUMMARY_POINTS} 行でない要点や、2 文を含む行がある要点は、本文が正しくても記事ごと破棄されます。)`,
    MARK_FEATURE_BODY,
    `(本文。${plan.jaMinChars}〜${plan.jaMaxChars} 文字。)`,
    "",
    "本文の分量 (守れなかった出力は破棄されます):",
    `・本文は見出し行を含めて ${plan.jaMaxChars} 文字以内に収める。これは目安ではなく上限である。${FEATURE_JA_HARD_MAX_CHARS} 文字を超えた本文は、内容が正しくても破棄されます。`,
    `・1 つのセクションは ${featureSectionChars(plan)} 文字前後までにする。材料が多いときは、全部を書こうとせず、読み手にとって重要な事実と、それに対する考察を選んで書く。`,
    "・書き終える前に全体の分量を見直し、上限を超えそうなら、文を足すのではなく、重複する説明と重要度の低い事実から削る。",
    "",
    "本文の書式:",
    "・複数の段落に分け、段落の区切りは空行 (改行2つ) のみ。",
    `・${plan.minSections}〜${plan.maxSections} 個のセクションに分け、各セクションの先頭に「## 」で始まる 16 文字以内の見出し行を置く (見出し行の前後は空行)。見出しは「概要」「背景」「考察」「まとめ」のような、どの記事にも付けられる語ではなく、そのセクションを読むと何が分かるかを具体的な言葉 (製品名・数値・条件など) で表す。同じ見出しを繰り返さず、タイトルをそのまま見出しにしない。`,
    "・1 つのセクションは 2〜3 段落にし、1 段落は 2〜4 文、200 文字以内にする。セクションの最初の文で、そのセクションで言いたいことを先に示す。",
    "・最初のセクションの書き出しで、何が起きたかを 1〜2 文で示す。要点の文をそのまま繰り返さない。",
    "・最後のセクションは、まだ分かっていないことと、これから確かめるとよい点で締める。",
    "・「## 」見出し行以外はプレーンテキストのみ。リスト記号 (- , *, ・) や他の Markdown 記法、コードフェンス、前置き、署名、免責文は書かない。",
    "",
    "記事情報 (出典番号 [1]):",
    ...materialLines(e, fullText),
    "",
    "過去記事 (このサイトに掲載済み。番号がそのまま出典番号):",
    ...numberedPastLines(related),
  ].join("\n");
}

// ---------------------------------------------------------------------------
// Parsing and the deterministic checks.
// ---------------------------------------------------------------------------

export type FeatureRejection =
  | "markers"
  | "summary-points"
  | "body-length"
  | "sections"
  | "list-markup"
  | "citation-out-of-range"
  | "citations-missing"
  | "no-commentary"
  | "experience-claim";

export interface ParsedFeature {
  /** Three sentences, one per point. */
  points: string[];
  body: string;
  /** Source numbers the body uses, in order of first appearance. */
  cited: number[];
}

/**
 * Wording that has the writer use, test, witness or report something itself.
 * The writers have no experience to draw on, so any of it is invented.
 */
const EXPERIENCE_RE =
  /使ってみ(?:た|ると|て)|試してみ(?:た|ると|て)|試したところ|触ってみ(?:た|ると|て)|実際に(?:使っ|試し|触っ|動かし)(?:た|て)|手元で(?:試|動か|検証)|取材し(?:た|て)|取材で|インタビューし(?:た|て)|(?:筆者|私|編集部)(?:自身)?の(?:経験|体験)|体験し(?:た|て)みた/;

/** Wording that marks a sentence as the writer's view. At least one must occur. */
const COMMENTARY_RE =
  /編集部として|筆者は|と見てい(?:る|ます)|と考え(?:る|ます|てい)|ではない(?:か|でしょうか)|かもしれ(?:ない|ません)|だろう|でしょう|疑問が残|気になる|印象/;

const LIST_LINE_RE = /^\s*(?:[-*・•]\s|\d+[.)]\s)/m;

/** The fewest numbered sentences an article needs to count as sourced. */
const MIN_CITATIONS = 3;

function sentenceEnds(text: string): boolean {
  return /[。！？]$/.test(text);
}

/** A line that ends in a finished predicate and lacks only its 。 */
const FINISHED_PREDICATE_RE =
  /(?:です|ます|でした|ました|ません|した|する|される|れた|なる|なった|ある|いる|ない)$/;
const QUOTED_RE = /「[^「」]*」|『[^『』]*』|（[^（）]*）|\([^()]*\)/g;

/**
 * The points of the summary section, one sentence each. Only the layout is put
 * right: sentences the model put on one line are separated (by the rule the
 * article page splits with), and a finished sentence without its 。 gets one.
 * No word is added, dropped or reordered, and the verifier rules on every
 * point as it stands afterwards.
 */
function summarySectionPoints(summary: string): string[] {
  return summaryLinesWithoutMarkers(summary)
    .map((line) => withoutCitations(line).trim())
    .map((line) => (FINISHED_PREDICATE_RE.test(line) ? `${line}。` : line))
    .flatMap((line) => splitSummarySentences(line, "ja"));
}

/** What is wrong with one point, or null. */
function pointProblem(point: string): string | null {
  if (point.startsWith("##")) return "heading";
  if (point.length < 12) return "too-short";
  if (point.length > 160) return "too-long";
  if (!sentenceEnds(point)) return "unfinished";
  // A 。 inside a quotation does not end the sentence that quotes it.
  if (/[。！？]/.test(point.slice(0, -1).replace(QUOTED_RE, ""))) return "two-sentences";
  return null;
}

/** What is wrong with the points as a set, or null when they are usable. */
function summaryPointsProblem(points: readonly string[]): FeatureOutcomeDetail | null {
  for (const point of points) {
    const code = pointProblem(point);
    if (code) return { code, text: point };
  }
  if (points.length === FEATURE_SUMMARY_POINTS) return null;
  return { code: points.length < FEATURE_SUMMARY_POINTS ? "too-few" : "too-many" };
}

/**
 * The parts of a feature answer, or the first rule it breaks. Structure and
 * wording only: whether the sentences are true is the verifier's question.
 */
export function parseFeature(
  raw: string,
  plan: FeatureLengthPlan,
  sourceCount: number,
):
  | { ok: true; feature: ParsedFeature }
  | { ok: false; reason: FeatureRejection; detail?: FeatureOutcomeDetail } {
  const text = (raw ?? "").replace(/^```[a-zA-Z]*\n?/, "").replace(/\n?```\s*$/, "");
  const summary = sectionAfter(text, MARK_FEATURE_SUMMARY, [MARK_FEATURE_BODY]);
  const body = sectionAfter(text, MARK_FEATURE_BODY, [MARK_FEATURE_SUMMARY]);
  if (!summary || !body || body.includes("@@")) return { ok: false, reason: "markers" };

  // One sentence per point: the page lists each as it is, and a point that is
  // two sentences or half of one would be regrouped there.
  const points = summarySectionPoints(summary);
  const problem = summaryPointsProblem(points);
  if (problem) return { ok: false, reason: "summary-points", detail: problem };

  const prose = withoutCitations(body);
  const chars = prose.replace(/\s+/g, "").length;
  if (chars < plan.jaMinChars * FEATURE_ACCEPT_LOWER_RATIO || chars > FEATURE_JA_HARD_MAX_CHARS) {
    return { ok: false, reason: "body-length" };
  }
  const headings = body.split("\n").filter((line) => line.trim().startsWith("## ")).length;
  if (headings < 2 || headings > plan.maxSections + 2) return { ok: false, reason: "sections" };
  if (LIST_LINE_RE.test(body)) return { ok: false, reason: "list-markup" };

  const cited = citedSourceNumbers(body);
  if (cited.some((n) => n < FEATURE_SOURCE_NUMBER_ORIGINAL || n > sourceCount)) {
    return { ok: false, reason: "citation-out-of-range" };
  }
  if (
    !cited.includes(FEATURE_SOURCE_NUMBER_ORIGINAL) ||
    [...body.matchAll(CITATION_RE)].length < MIN_CITATIONS
  ) {
    return { ok: false, reason: "citations-missing" };
  }
  if (EXPERIENCE_RE.test(prose) || points.some((point) => EXPERIENCE_RE.test(point))) {
    return { ok: false, reason: "experience-claim" };
  }
  if (!COMMENTARY_RE.test(prose)) return { ok: false, reason: "no-commentary" };
  return { ok: true, feature: { points, body: body.trim(), cited } };
}

/** The three points as the one paragraph `summaryJa` stores. */
export function featureSummaryText(points: readonly string[]): string {
  return points.join("");
}

// ---------------------------------------------------------------------------
// Independent verification: every sentence of the article and of the English
// text, in one call of the other model.
// ---------------------------------------------------------------------------

export interface FeatureDraft {
  points: string[];
  bodyJa: string;
  summaryEn: string;
  bodyEn: string;
}

export function featureSentences(draft: FeatureDraft): Stage2Sentence[] {
  const out: Stage2Sentence[] = [];
  const push = (section: Stage2Sentence["section"], texts: readonly string[]) => {
    for (const text of texts) out.push({ n: out.length + 1, section, text });
  };
  push("feature-summary-ja", draft.points);
  push("feature-ja", splitSentences(draft.bodyJa, "ja"));
  push("summary-en", splitSentences(draft.summaryEn, "en"));
  push("body-en", splitSentences(draft.bodyEn, "en"));
  return out;
}

const MAX_FEATURE_FOCUS_ITEMS = 24;

/**
 * Names and numbers the token check did not find in the material. The article
 * may draw on the past articles; the English text and the three points state
 * the original article only, so they are held to that.
 */
export function featureFocusItems(
  sentences: readonly Stage2Sentence[],
  e: BodyPromptEntry,
  fullText: string,
  related: readonly RelatedPastArticle[],
): FocusItem[] {
  const sourceOnly = stage2Evidence(e, fullText);
  const withPast = stage2Evidence(e, fullText, related);
  const items: FocusItem[] = [];
  for (const sentence of sentences) {
    const lang = sentence.section.endsWith("-ja") ? "ja" : "en";
    const evidence = sentence.section === "feature-ja" ? withPast : sourceOnly;
    for (const token of findUnsupportedTokens(withoutCitations(sentence.text), evidence, lang)) {
      if (items.length >= MAX_FEATURE_FOCUS_ITEMS) return items;
      items.push({ f: items.length + 1, token, n: sentence.n });
    }
  }
  return items;
}

/** A fact the article states without a source number, and the source that states it. */
export interface UncitedFact {
  /** Sentence number, always one of the article (feature-ja). */
  n: number;
  /** Source number: 1 is the original article, 2 and up the past articles. */
  source: number;
}

/**
 * The facts without a source number that the verifier found in a source, or
 * null when the list cannot be trusted: an item that names no such sentence or
 * source, or two sources for one sentence. Null is not a pass, as with the rest
 * of the answer (parseVerification). An answer without the list has none.
 * `raw` must be an answer that parseVerification could read.
 */
export function parseUncitedFacts(
  raw: string,
  sentences: readonly Stage2Sentence[],
  sourceCount: number,
): UncitedFact[] | null {
  const answer = JSON.parse(raw.slice(raw.indexOf("{"), raw.lastIndexOf("}") + 1)) as {
    uncited?: unknown;
  };
  if (answer.uncited === undefined) return [];
  if (!Array.isArray(answer.uncited)) return null;
  const sources = new Map<number, number>();
  for (const item of answer.uncited as ({ n?: unknown; source?: unknown } | null)[]) {
    const n = item?.n;
    const source = item?.source;
    const sentence = sentences.find((candidate) => candidate.n === n);
    if (sentence?.section !== "feature-ja" || citedSourceNumbers(sentence.text).length > 0) return null;
    if (typeof source !== "number" || !Number.isInteger(source)) return null;
    if (source < FEATURE_SOURCE_NUMBER_ORIGINAL || source > sourceCount) return null;
    if ((sources.get(sentence.n) ?? source) !== source) return null;
    sources.set(sentence.n, source);
  }
  return [...sources].map(([n, source]) => ({ n, source }));
}

/**
 * Sentence numbers of the facts whose name or number stands in the material but
 * not in the source the verifier named: the number would point the reader to
 * the wrong source. A token found nowhere is a focus item and ruled on there.
 */
export function misattributedFacts(
  facts: readonly UncitedFact[],
  sentences: readonly Stage2Sentence[],
  e: BodyPromptEntry,
  fullText: string,
  related: readonly RelatedPastArticle[],
): number[] {
  const everything = stage2Evidence(e, fullText, related);
  return facts
    .filter(({ n, source }) => {
      const text = sentences.find((sentence) => sentence.n === n)?.text ?? "";
      const named =
        source === FEATURE_SOURCE_NUMBER_ORIGINAL
          ? stage2Evidence(e, fullText)
          : numberedPastLines(related)[source - 2] ?? "";
      const nowhere = findUnsupportedTokens(text, everything, "ja");
      return findUnsupportedTokens(text, named, "ja").some((token) => !nowhere.includes(token));
    })
    .map(({ n }) => n);
}

function quoteDepth(text: string): number {
  return (text.match(/[「『]/g) ?? []).length - (text.match(/[」』]/g) ?? []).length;
}

/**
 * The article with the source number of every uncited fact added in front of
 * the sentence's final punctuation, where the writer puts one. No other
 * character changes. The body is walked as splitSentences walks it, so the
 * sentences meet in the same order; a sentence cut inside a quotation
 * (「A。」と述べた。) gets its number where the quotation's sentence ends.
 */
export function withSourceNumbers(
  body: string,
  sentences: readonly Stage2Sentence[],
  facts: readonly UncitedFact[],
): string {
  if (facts.length === 0) return body;
  const sourceOf = new Map(facts.map(({ n, source }) => [n, source]));
  const queue = sentences.filter((sentence) => sentence.section === "feature-ja");
  let next = 0;
  const lines = body.replace(/\r\n?/g, "\n").split("\n").map((line) => {
    if (!line.trim() || line.trim().startsWith("## ")) return line;
    const parts = line.split(/(?<=[。！？])/);
    const lastText = parts.length - 1 - [...parts].reverse().findIndex((part) => part.trim());
    let pending: number | undefined;
    let depth = 0;
    return parts
      .map((part, index) => {
        if (!part.trim()) return part;
        const sentence = queue[next++];
        if (sentence?.text !== part.trim()) {
          throw new Error("the checked sentences are not those of the article");
        }
        pending = sourceOf.get(sentence.n) ?? pending;
        depth += quoteDepth(part);
        if (pending === undefined || (depth > 0 && index < lastText)) return part;
        const number = pending;
        pending = undefined;
        if (citedSourceNumbers(part).length > 0) return part;
        return part.replace(/([。！？]?)(\s*)$/, (_match, end: string, space: string) => `[${number}]${end}${space}`);
      })
      .join("");
  });
  return lines.join("\n");
}

/** The verifier's short reason per sentence number; empty when it gave none. */
function verifierNotes(raw: string): Map<number, string> {
  const answer = JSON.parse(raw.slice(raw.indexOf("{"), raw.lastIndexOf("}") + 1)) as {
    unsupported: { n?: unknown; reason?: unknown }[];
  };
  const notes = new Map<number, string>();
  for (const { n, reason } of answer.unsupported) {
    if (typeof n === "number" && typeof reason === "string") notes.set(n, reason);
  }
  return notes;
}

/**
 * What the check rejected, sentence by sentence, so that a correct rejection
 * can be told from a false alarm. The code says which kind of sentence it was
 * (a point, a numbered fact, a view, the English text) and who objected:
 * `token` when the deterministic check had also missed a name or number in the
 * material, `verifier` when only the verifier's judgement stands behind it,
 * `source` when the source it named for an uncited fact is the wrong one
 * (misattributedFacts).
 * The sentence and the verifier's reason go along for reading. A record only:
 * decideStage2 makes the verdict. `raw` must be an answer that
 * parseVerification could read.
 */
export function featureRejectionDetails(
  sentences: readonly Stage2Sentence[],
  focus: readonly FocusItem[],
  verification: Stage2Verification,
  raw: string,
  misattributed: readonly number[] = [],
): FeatureOutcomeDetail[] {
  const byToken = new Set(
    focus.filter((item) => verification.focusUnsupported.includes(item.f)).map((item) => item.n),
  );
  const flagged = new Set([...verification.unsupported, ...byToken, ...misattributed]);
  if (flagged.size === 0) return [];
  const notes = verifierNotes(raw);
  return sentences
    .filter((sentence) => flagged.has(sentence.n))
    .map((sentence) => {
      let kind = "text-en";
      if (sentence.section === "feature-summary-ja") kind = "point-ja";
      else if (sentence.section === "feature-ja") {
        kind = citedSourceNumbers(sentence.text).length > 0 ? "fact-ja" : "view-ja";
      }
      const note = notes.get(sentence.n);
      const objector = byToken.has(sentence.n)
        ? "token"
        : verification.unsupported.includes(sentence.n) ? "verifier" : "source";
      return {
        code: `${kind}:${objector}`,
        text: sentence.text,
        ...(note ? { note } : {}),
      };
    });
}

export function buildFeatureVerificationPrompt(
  e: BodyPromptEntry,
  fullText: string,
  related: readonly RelatedPastArticle[],
  writer: Writer,
  sentences: readonly Stage2Sentence[],
  focus: readonly FocusItem[],
): string {
  return [
    "Check every numbered sentence of the TEXT UNDER REVIEW against the SOURCE and the PAST ARTICLES. The text was written by another model from this same material; it is published only if you find every sentence supported.",
    "",
    "Sections summary-en, body-en and feature-summary-ja state facts from the SOURCE only. Flag a sentence as unsupported when:",
    "- it states a fact the SOURCE does not state: a name, number, date, price, platform, quotation, capability, cause or consequence;",
    "- it contradicts the SOURCE, or turns something the SOURCE reports as planned, claimed or possible into something established;",
    "- it adds background, context or evaluation from outside the SOURCE.",
    "A faithful translation or paraphrase is supported. A sentence that attributes a claim to the source is supported when the source makes that claim.",
    "",
    `Section feature-ja is a signed article (byline: ${writerBylineJa(writer)}; the writer is an AI persona with no biography and no experience of its own). It mixes two kinds of sentences, and you rule on each sentence as the kind it is.`,
    "A FACT sentence ends with a source number: [1] is the SOURCE, [2] and up are the PAST ARTICLES with that number. Flag it when:",
    "- the source it cites does not state it, or it cites the wrong source;",
    "- it contradicts the SOURCE or a PAST ARTICLE, or misstates what one says;",
    "- it reports what other people (users, developers, experts, a community, another outlet) think, say or do, and the cited source does not report that.",
    "A COMMENTARY sentence has no source number and is worded as the writer's own view (for example 編集部としては, 筆者は〜と見ている, 〜ではないか, 〜かもしれない). It may interpret, weigh, doubt, give an impression or look ahead. Flag it when:",
    "- it uses a name, number, date or event found in neither the SOURCE nor the PAST ARTICLES;",
    "- it states a future outcome as certain;",
    "- it generalizes about other companies, users or the industry without a basis in the SOURCE or the PAST ARTICLES;",
    "- it does not follow from the facts the article has stated, or contradicts them.",
    "Flag ANY sentence of feature-ja, whichever kind, when:",
    "- it has no source number, is not worded as a view, and asserts something about the world as fact that neither the SOURCE nor a PAST ARTICLE states (an unsourced fact);",
    "- it claims first-hand experience: that the writer used, tried, tested, saw, attended, interviewed or reported something;",
    "- it invents an opinion, reaction or quotation and attributes it to someone;",
    "- it names a real author, critic or publication that the SOURCE and the PAST ARTICLES do not mention.",
    "A statement that something is not known is supported when the material indeed does not say it. A sentence that only links two stated facts or announces what the next passage covers is supported.",
    "",
    "UNCITED FACTS: a sentence of feature-ja that has no source number and is not worded as a view, but states a fact that the SOURCE or a PAST ARTICLE does state, only lacks its number. Hold it to the same standard as a FACT sentence. When it passes, do not flag it: list it in \"uncited\" with the number of the source that states it, and the number is added before publication. When no single source states all of it, or it breaks any other rule above, flag it as unsupported instead. Do not list commentary, sentences that already have a number, sentences that only link or announce, or sentences of the other sections.",
    "",
    "FOCUS ITEMS are names and numbers that an automatic check did not find in the material. Rule on each: supported is true only when the material states it, possibly in another format (a date, a unit, a spelled-out number).",
    "",
    "Return one JSON object:",
    '{"checked": <how many numbered sentences you examined>, "unsupported": [{"n": <sentence number>, "reason": "<short reason>"}], "uncited": [{"n": <sentence number>, "source": <source number>}], "focus": [{"f": <focus item number>, "supported": true|false}]}',
    "Examine all of them: \"checked\" must equal the number of sentences. \"unsupported\" is empty when every sentence is supported. \"uncited\" is empty when no fact lacks its number. \"focus\" has one entry per focus item, and is empty when there are none.",
    "",
    "SOURCE (source number [1]):",
    ...materialLines(e, fullText),
    "",
    "PAST ARTICLES (already published on this site; the number is the source number):",
    ...numberedPastLines(related),
    "",
    `TEXT UNDER REVIEW (${sentences.length} sentences):`,
    ...sentences.map((sentence) => `[${sentence.n}|${sentence.section}] ${sentence.text}`),
    "",
    `FOCUS ITEMS (${focus.length}):`,
    ...(focus.length === 0
      ? ["(none)"]
      : focus.map((item) => `F${item.f}: "${item.token}" in sentence ${item.n}`)),
  ].join("\n");
}
