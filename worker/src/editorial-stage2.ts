/**
 * worker/src/editorial-stage2.ts
 *
 * Editorial quality stage 2, tried on importance-3 articles only
 * (docs/09-editorial-quality-plan.md, chapters 6 and 9).
 *
 * What changes for such an article, and only when its full text can be read:
 *   - the material is the article's full text instead of the 900-char excerpt;
 *   - the body is longer (up to 1,200-2,000 JA chars) and comes with a longer
 *     summary (200-300 JA chars) for the article page;
 *   - an analysis (300-500 JA chars) is written as a SEPARATE field, never as
 *     part of the body, and may contain three things only (ANALYSIS_SCOPE);
 *   - a second model, in a call of its own that shares nothing with the writing
 *     calls, checks EVERY sentence against the full text.
 *
 * Why every sentence and not only the ones two models disagree on: the replay
 * experiment for the themed articles found that 63-100% of the sentences end up
 * "disagreed", so that filter selects almost everything. The disagreement
 * between the deterministic token check below and the verifier is therefore
 * kept as an extra signal (focus items), not as the selection.
 *
 * What a failed check does: an analysis that fails is dropped and the article
 * is published without one; a body or summary that fails falls back to the
 * standard format. Nothing waits for a human.
 *
 * Everything here is pure: no network, no Cloudflare types. The consumer
 * (worker-body/src/index.ts) fetches the text and makes the calls.
 */
import {
  hasUsableBilingualSummary,
} from "../../harness/pipeline/summary-quality.ts";
import type { NormalizedEntry } from "../../harness/types.ts";
import {
  BODY_HARD_RULES_EN,
  BODY_HARD_RULES_JA,
  compact,
  type BodyPromptEntry,
  type EditorialStage2Request,
  type RelatedPastArticle,
} from "./body-generate.ts";
import { summaryLinesWithoutMarkers } from "./prompt.ts";
import { isWriterId, type WriterId } from "./writers.ts";

/**
 * Raise when a prompt, a band or a check changes what a stored record means.
 * v2: the Japanese text of a new record is a signed feature article
 * (feature-article.ts) and no separate analysis is written any more.
 */
export const EDITORIAL_STAGE2_REVISION = "editorial-stage2.v2";
export const STAGE2_IMPORTANCE = 3;
/** Shorter full text than this adds too little to the excerpt: standard format. */
export const STAGE2_MIN_FULL_TEXT_CHARS = 1_200;
export const STAGE2_MAX_RELATED = 3;

/** Width of the length bands `fullTextShortDetail` reports. */
const FULL_TEXT_SHORT_BAND_CHARS = 300;

/** Whether the page's full text is too short for stage 2 (`full-text-short`). */
export function isFullTextShort(fullTextChars: number, snippetChars: number): boolean {
  return fullTextChars < STAGE2_MIN_FULL_TEXT_CHARS || fullTextChars <= snippetChars;
}

/**
 * How short the full text of a `full-text-short` fallback was, as a detail of
 * the feature-outcome record (feature-outcomes.ts). `code` is the length band
 * and is published as a count; `text` is the measured length and stays in KV.
 * A week of `chars-900-1199` says the threshold is what stops features; a week
 * of `chars-0-299` says the page could not be read as prose. Costs nothing:
 * the length is measured before any call.
 */
export function fullTextShortDetail(
  fullTextChars: number,
  snippetChars: number,
): { code: string; text: string } {
  const text = String(fullTextChars);
  if (fullTextChars >= STAGE2_MIN_FULL_TEXT_CHARS) {
    // Long enough, and still no longer than the excerpt the entry already has.
    return { code: "not-longer-than-snippet", text: `${text}<=${snippetChars}` };
  }
  const from = Math.floor(fullTextChars / FULL_TEXT_SHORT_BAND_CHARS) * FULL_TEXT_SHORT_BAND_CHARS;
  return { code: `chars-${from}-${from + FULL_TEXT_SHORT_BAND_CHARS - 1}`, text };
}

// ---------------------------------------------------------------------------
// Producer side: which jobs ask for stage 2, and which past articles go along.
// ---------------------------------------------------------------------------

type RelatedCandidate = Pick<
  NormalizedEntry,
  "id" | "title" | "category" | "source" | "tags" | "importance"
> &
  Partial<Pick<NormalizedEntry, "titleJa" | "titleEn" | "summaryJa" | "summaryEn" | "publishedAt">>;

function timeMs(value: string | null | undefined): number {
  const ms = value ? Date.parse(value) : Number.NaN;
  return Number.isFinite(ms) ? ms : 0;
}

const RELATED_WINDOW_MS = 180 * 86_400_000;

/**
 * Past articles of this site that the analysis may cite: same category, older
 * than the entry by at most 180 days, with a real bilingual summary, and
 * sharing two tags (or one tag and the source). Most shared tags first, then
 * newest. The summaries are the only thing the model learns about them.
 */
export function selectRelatedPastArticles(
  entry: RelatedCandidate,
  liveEntries: readonly RelatedCandidate[],
  max = STAGE2_MAX_RELATED,
): RelatedPastArticle[] {
  const entryMs = timeMs(entry.publishedAt);
  if (entryMs <= 0) return [];
  const tags = new Set(entry.tags ?? []);
  const scored: { candidate: RelatedCandidate; shared: number; ms: number }[] = [];
  for (const candidate of liveEntries) {
    if (candidate.id === entry.id || candidate.category !== entry.category) continue;
    const ms = timeMs(candidate.publishedAt);
    if (ms <= 0 || ms >= entryMs || entryMs - ms > RELATED_WINDOW_MS) continue;
    if (!hasUsableBilingualSummary(candidate)) continue;
    const shared = (candidate.tags ?? []).filter((tag) => tags.has(tag)).length;
    const sameSource = candidate.source === entry.source;
    if (shared < 2 && !(shared === 1 && sameSource)) continue;
    scored.push({ candidate, shared: shared + (sameSource ? 0.5 : 0), ms });
  }
  return scored
    .sort((a, b) => b.shared - a.shared || b.ms - a.ms || a.candidate.id.localeCompare(b.candidate.id))
    .slice(0, Math.max(0, max))
    .map(({ candidate }) => ({
      id: candidate.id,
      title: compact(candidate.titleJa || candidate.title, 200),
      ...(candidate.titleEn ? { titleEn: compact(candidate.titleEn, 200) } : {}),
      summaryJa: compact(candidate.summaryJa ?? "", 400),
      summaryEn: compact(candidate.summaryEn ?? "", 600),
      ...(candidate.publishedAt ? { publishedAt: candidate.publishedAt } : {}),
    }));
}

/** The stage-2 block of a new body job, or undefined when the entry is not importance 3. */
export function editorialStage2Request(
  entry: RelatedCandidate,
  liveEntries: readonly RelatedCandidate[],
): EditorialStage2Request | undefined {
  if (entry.importance !== STAGE2_IMPORTANCE) return undefined;
  return { stage: 2, related: selectRelatedPastArticles(entry, liveEntries) };
}

/** A well-formed stage-2 block of a Queue message, or null. Never trusts its shape. */
export function readStage2Request(value: unknown): EditorialStage2Request | null {
  if (!value || typeof value !== "object") return null;
  const request = value as Partial<EditorialStage2Request>;
  if (request.stage !== 2 || !Array.isArray(request.related)) return null;
  const related = request.related.filter(
    (item): item is RelatedPastArticle =>
      Boolean(item) &&
      typeof item.id === "string" &&
      typeof item.title === "string" &&
      typeof item.summaryJa === "string" &&
      typeof item.summaryEn === "string",
  );
  return { stage: 2, related: related.slice(0, STAGE2_MAX_RELATED) };
}

// ---------------------------------------------------------------------------
// Length bands. They scale with the material, as the standard bands do.
// ---------------------------------------------------------------------------

export interface Stage2LengthPlan {
  sourceChars: number;
  summaryJaMinChars: number;
  summaryJaMaxChars: number;
  summaryEnMinWords: number;
  summaryEnMaxWords: number;
  jaMinChars: number;
  jaMaxChars: number;
  enMinWords: number;
  enMaxWords: number;
  minSections: number;
  maxSections: number;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function roundToTen(value: number): number {
  return Math.round(value / 10) * 10;
}

const STAGE2_JA_CEILING_CHARS = 2_000;
const STAGE2_JA_FLOOR_CHARS = 600;
const STAGE2_EN_CEILING_WORDS = 900;
const STAGE2_EN_FLOOR_WORDS = 250;
const STAGE2_BAND_LOWER_RATIO = 0.6;

/**
 * The body band from the length of the full text. A Japanese text says in one
 * character what English says in about two, so an English source earns fewer
 * Japanese characters per source character. The plan's target of 1,200-2,000
 * JA chars is the top band: about 4,000 chars of English or 2,500 of Japanese
 * reach it, and shorter articles get a shorter body instead of padding.
 */
export function stage2LengthPlan(fullText: string, lang: BodyPromptEntry["lang"]): Stage2LengthPlan {
  const sourceChars = fullText.replace(/\s+/g, " ").trim().length;
  const japaneseSource = lang === "ja";
  const jaMaxChars = roundToTen(
    clamp(sourceChars * (japaneseSource ? 0.8 : 0.5), STAGE2_JA_FLOOR_CHARS, STAGE2_JA_CEILING_CHARS),
  );
  const enMaxWords = roundToTen(
    clamp(sourceChars * (japaneseSource ? 0.35 : 0.14), STAGE2_EN_FLOOR_WORDS, STAGE2_EN_CEILING_WORDS),
  );
  const maxSections = jaMaxChars >= 1_500 ? 6 : jaMaxChars >= 1_000 ? 5 : 4;
  return {
    sourceChars,
    summaryJaMinChars: 200,
    summaryJaMaxChars: 300,
    summaryEnMinWords: 80,
    summaryEnMaxWords: 130,
    jaMinChars: roundToTen(jaMaxChars * STAGE2_BAND_LOWER_RATIO),
    jaMaxChars,
    enMinWords: roundToTen(enMaxWords * STAGE2_BAND_LOWER_RATIO),
    enMaxWords,
    minSections: maxSections - 2,
    maxSections,
  };
}

// ---------------------------------------------------------------------------
// Writing prompts. Plain text with marker lines, as the standard body calls
// are plain text (LL-106/LL-115).
// ---------------------------------------------------------------------------

export const MARK_SUMMARY = "@@SUMMARY";
export const MARK_BODY = "@@BODY";
export const MARK_ANALYSIS_JA = "@@ANALYSIS_JA";
export const MARK_ANALYSIS_EN = "@@ANALYSIS_EN";
export const MARK_PAST = "@@PAST";

export function materialLines(e: BodyPromptEntry, fullText: string): string[] {
  const lines: string[] = [];
  lines.push(`タイトル / Title: ${compact(e.titleJa || e.title, 200)}`);
  if (e.titleEn && e.titleEn !== e.title) lines.push(`English title: ${compact(e.titleEn, 200)}`);
  lines.push(`カテゴリ / Category: ${e.category} · ソース / Source: ${e.source} (${e.sourceType})`);
  if (e.publishedAt) lines.push(`公開日時 / Published: ${e.publishedAt}`);
  lines.push(`本文 / Article text: ${fullText}`);
  return lines;
}

export function buildStage2BodyPromptJa(e: BodyPromptEntry, fullText: string): string {
  const plan = stage2LengthPlan(fullText, e.lang);
  return [
    "あなたはプロのテック編集者です。以下の「記事情報」に書かれていることだけを材料に、日本語の要約と解説本文を書いてください。記事情報の「本文」は元記事の全文です。",
    "",
    "絶対条件 (1つでも破った出力は破棄されます):",
    ...BODY_HARD_RULES_JA,
    "・製品名・企業名・人名・バージョン番号・数値は、記事情報にある表記のまま書く。言い換えや換算をしない。",
    "・考察・評価・見通しを書かない。事実の解説だけを書く。",
    "",
    "出力形式 (この2つの見出し行をこの順でそのまま使う):",
    MARK_SUMMARY,
    `(要約。${plan.summaryJaMinChars}〜${plan.summaryJaMaxChars} 文字、3 文の 1 段落。何が発表・変更されたか、対象、時期や条件を、記事情報にある範囲で書く。各文はそれだけで意味が通るように書く。見出し、箇条書き記号、改行は使わない。)`,
    MARK_BODY,
    `(解説本文。${plan.jaMinChars}〜${plan.jaMaxChars} 文字。)`,
    "",
    "解説本文の書式:",
    "・複数の段落に分け、段落の区切りは空行 (改行2つ) のみ。",
    `・${plan.minSections}〜${plan.maxSections} 個のセクションに分け、各セクションの先頭に「## 」で始まる 12 文字以内の内容見出し行を置く (見出し行の前後は空行)。見出しは「概要」のような汎用語ではなく、記事情報に実際に出てくる言葉を使う。`,
    "・リード文で主題と重要性を 1〜2 文で提示し、残りは記事情報にある内容の噛み砕きに充てる。要約の文をそのまま繰り返さない。",
    "・中立かつ事実ベース。記事情報が断定していない事柄は「と説明されている」「とされる」等で出典に帰属させ、自分の判断として断定しない。",
    "・「## 」見出し行以外はプレーンテキストのみ。リスト記号 (- , *) や他の Markdown 記法、コードフェンス、前置きは書かない。",
    "",
    "記事情報:",
    ...materialLines(e, fullText),
  ].join("\n");
}

export function buildStage2BodyPromptEn(e: BodyPromptEntry, fullText: string): string {
  const plan = stage2LengthPlan(fullText, e.lang);
  return [
    "You are a professional technology editor. Write an English summary and an English explainer body for the item below, using ONLY what the \"Article info\" block states as your material. Its \"Article text\" is the full text of the original article.",
    "",
    "Hard constraints (output that breaks any one of these is discarded):",
    ...BODY_HARD_RULES_EN,
    "- Write product names, companies, people, version numbers and figures exactly as the block writes them. Do not rephrase or convert them.",
    "- Write no analysis, evaluation or outlook. Explain the facts only.",
    "",
    "Output format (use these two marker lines as they are, in this order):",
    MARK_SUMMARY,
    `(Summary. ${plan.summaryEnMinWords}-${plan.summaryEnMaxWords} words, one paragraph of 3 sentences: what was announced or changed, for whom, and when or under which conditions, as far as the block states it. Each sentence stands on its own. No headings, no list markers, no line breaks.)`,
    MARK_BODY,
    `(Explainer body. ${plan.enMinWords}-${plan.enMaxWords} words.)`,
    "",
    "Format of the explainer body:",
    "- Multiple paragraphs separated by a blank line (two newlines).",
    `- Split it into ${plan.minSections}-${plan.maxSections} sections. Start each section with one heading line beginning with "## " (max 6 words), with a blank line before and after it. Draw the headings from wording that appears in the Article info block, not from generic labels like "Overview".`,
    "- Open with one or two sentences stating the topic and why it matters, then explain the detail the block actually provides. Do not repeat the summary's sentences.",
    "- Neutral and fact-based. Attribute anything the block does not assert outright (\"the announcement says\", \"according to the source\") instead of stating it as established.",
    "- Other than the \"## \" heading lines, plain text only: no list markers (-, *), no other Markdown, no code fences, no preamble.",
    "",
    "Article info:",
    ...materialLines(e, fullText),
  ].join("\n");
}

export function sectionAfter(raw: string, marker: string, next: readonly string[]): string | null {
  const lines = (raw ?? "").replace(/\r\n?/g, "\n").split("\n");
  const start = lines.findIndex((line) => line.trim() === marker);
  if (start < 0) return null;
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i++) {
    if (next.includes(lines[i]!.trim())) {
      end = i;
      break;
    }
  }
  return lines.slice(start + 1, end).join("\n").trim();
}

/** The two parts of a stage-2 body answer, or null when a marker or a part is missing. */
export function parseStage2Body(raw: string): { summary: string; body: string } | null {
  const text = (raw ?? "").replace(/^```[a-zA-Z]*\n?/, "").replace(/\n?```\s*$/, "");
  const summary = sectionAfter(text, MARK_SUMMARY, [MARK_BODY]);
  const body = sectionAfter(text, MARK_BODY, [MARK_SUMMARY]);
  if (!summary || !body) return null;
  // The summary is one paragraph of prose: a heading in it means the model
  // put the body there.
  if (/^##\s/m.test(summary)) return null;
  // One line of prose, as before; a list marker the model put in front of a
  // sentence is removed, so it cannot reach the page or a wide card.
  const prose = summaryLinesWithoutMarkers(summary).join(" ");
  return prose ? { summary: prose, body } : null;
}

/** What an analysis may contain (plan 6.2). Also quoted in the verifier prompt. */
export const ANALYSIS_SCOPE = [
  "What changes for the reader, as far as it follows from the changes the source states.",
  "How this relates to earlier developments, using ONLY the past articles of this site listed below, and naming the one used.",
  "What is not known yet, and what to watch out for.",
] as const;

function pastArticleLines(related: readonly RelatedPastArticle[]): string[] {
  if (related.length === 0) return ["(none)"];
  return related.map((item, index) => {
    const date = item.publishedAt ? ` (${item.publishedAt.slice(0, 10)})` : "";
    return `[${index + 1}]${date} ${item.title} — ${item.summaryJa} / ${item.summaryEn}`;
  });
}

export function buildAnalysisPrompt(
  e: BodyPromptEntry,
  fullText: string,
  related: readonly RelatedPastArticle[],
): string {
  return [
    "あなたはテック媒体の編集委員です。以下の「記事情報」と「過去記事」だけを根拠に、この記事についての短い考察を日本語と英語で書いてください。考察は、事実を解説する本文とは別の欄に「考察」という見出しを付けて掲載されます。",
    "",
    "書いてよいのは次の 3 つだけです:",
    "1. 読者にとって何が変わるか。記事情報にある変更点から言える範囲で書く。",
    "2. これまでの経緯との関係。下の「過去記事」だけを根拠にし、使った過去記事の番号を最後の行に挙げる。過去記事が無い、または関係が無いときは、この項目を書かない。",
    "3. まだ分かっていないこと、注意点。",
    "",
    "絶対条件 (1つでも破った出力は破棄されます):",
    "・記事情報にも過去記事にも無い製品名・企業名・人名・バージョン番号・数値・日付を書かない。",
    "・固有名詞と数値は、記事情報または過去記事にある表記のまま書く (英字の名称をカタカナに直さない、単位を換算しない)。",
    "・将来の予測を断定しない。「〜する」「〜になる」と言い切らず、根拠とともに「〜の可能性がある」「〜かは示されていない」と書く。",
    "・他社や業界の動向についての一般論を書かない。記事情報か過去記事に書かれていることだけを根拠にする。",
    "・本文の言い直しをしない。事実の再掲は、考察の根拠として必要な最小限にとどめる。",
    "・材料から言えることが少ないときは短く書いて終える。分量を満たすために内容を作らない。",
    "・「記事情報」「過去記事」「番号」などの材料名に文中で触れない。過去記事に触れるときは、その記事の内容を述べる。",
    "",
    "出力形式 (この 3 つの見出し行をこの順でそのまま使う。プレーンテキストのみ、見出しや箇条書きは使わない):",
    MARK_ANALYSIS_JA,
    "(日本語の考察。300〜500 文字、2〜3 段落。段落の区切りは空行。)",
    MARK_ANALYSIS_EN,
    "(English analysis with the same content, written natively. 120-200 words, 2-3 paragraphs separated by a blank line.)",
    MARK_PAST,
    "(考察で使った過去記事の番号をカンマ区切りで。使っていなければ none)",
    "",
    "記事情報:",
    ...materialLines(e, fullText),
    "",
    "過去記事 (このサイトに掲載済み):",
    ...pastArticleLines(related),
  ].join("\n");
}

export interface ParsedAnalysis {
  analysisJa: string;
  analysisEn: string;
  /** Indexes into the job's related list, in the order the model named them. */
  citedIndexes: number[];
}

export function parseAnalysis(raw: string, relatedCount: number): ParsedAnalysis | null {
  const text = (raw ?? "").replace(/^```[a-zA-Z]*\n?/, "").replace(/\n?```\s*$/, "");
  const analysisJa = sectionAfter(text, MARK_ANALYSIS_JA, [MARK_ANALYSIS_EN, MARK_PAST]);
  const analysisEn = sectionAfter(text, MARK_ANALYSIS_EN, [MARK_ANALYSIS_JA, MARK_PAST]);
  const past = sectionAfter(text, MARK_PAST, [MARK_ANALYSIS_JA, MARK_ANALYSIS_EN]);
  if (!analysisJa || !analysisEn || past === null) return null;
  if (/^(?:##|[-*]\s)/m.test(analysisJa) || /^(?:##|[-*]\s)/m.test(analysisEn)) return null;
  const citedIndexes: number[] = [];
  for (const token of past.match(/\d+/g) ?? []) {
    const index = Number(token) - 1;
    if (index >= 0 && index < relatedCount && !citedIndexes.includes(index)) citedIndexes.push(index);
  }
  return { analysisJa, analysisEn, citedIndexes };
}

// ---------------------------------------------------------------------------
// Deterministic token check: names and numbers must occur in the evidence.
// ---------------------------------------------------------------------------

function normalizeEvidence(value: string): string {
  return value.normalize("NFKC").toLocaleLowerCase("en-US").replace(/(\d),(?=\d{3}\b)/g, "$1");
}

const NUMBER_RE = /\d+(?:\.\d+)*/g;
const LATIN_TOKEN_RE = /[A-Za-z][A-Za-z0-9+#]*(?:[.\-_/'’][A-Za-z0-9+#]+)*/g;
/** Generic terms that name nothing in particular; every other Latin token in Japanese text is a name. */
const GENERIC_LATIN = new Set([
  "ai", "api", "apis", "llm", "llms", "sdk", "ui", "ux", "os", "cli", "gpu", "cpu", "ml", "it",
  "pc", "url", "web", "id", "faq", "ok", "vs", "app", "apps", "ide", "oss", "saas", "b2b", "q&a",
]);

function evidenceNumbers(evidence: string): Set<string> {
  return new Set(evidence.match(NUMBER_RE) ?? []);
}

function isSentenceInitial(text: string, index: number): boolean {
  const before = text.slice(0, index).replace(/["'“‘(\[]+$/, "");
  return before.trim() === "" || /[.!?:]\s*$/.test(before) || /\n\s*$/.test(before);
}

/**
 * Names and numbers of `text` that `evidence` does not contain.
 *
 * Numbers: every number of two digits or more, and every decimal, must occur
 * as a number in the evidence. Single digits are left out: they are mostly
 * counts of the text's own points ("3 つ", "two of them").
 *
 * Names: in Japanese text every Latin-script token outside GENERIC_LATIN; in
 * English text the tokens that look like names (a capital that does not just
 * start the sentence, an inner capital, or a digit). Katakana names cannot be
 * checked against an English source and are left to the verifier.
 */
export function findUnsupportedTokens(text: string, evidence: string, lang: "ja" | "en"): string[] {
  const haystack = normalizeEvidence(evidence);
  const numbers = evidenceNumbers(haystack);
  const normalized = text.normalize("NFKC").replace(/(\d),(?=\d{3}\b)/g, "$1");
  const missing = new Set<string>();
  for (const match of normalized.matchAll(LATIN_TOKEN_RE)) {
    const token = match[0];
    const lower = token.toLocaleLowerCase("en-US");
    if (token.length < 2 || GENERIC_LATIN.has(lower)) continue;
    if (lang === "en") {
      const nameLike =
        /\d/.test(token) ||
        /[A-Z]/.test(token.slice(1)) ||
        (/^[A-Z]/.test(token) && !isSentenceInitial(normalized, match.index ?? 0));
      if (!nameLike) continue;
    }
    // Possessives and plurals of a name the evidence has are the same name.
    const stem = lower.replace(/['’]s$/, "");
    if (!haystack.includes(stem) && !(stem.endsWith("s") && haystack.includes(stem.slice(0, -1)))) {
      missing.add(token);
    }
  }
  // Digits inside a Latin token ("GPT-5.5") were judged with it above.
  const withoutNames = normalized.replace(LATIN_TOKEN_RE, " ");
  for (const match of withoutNames.matchAll(NUMBER_RE)) {
    const number = match[0];
    if (!number.includes(".") && number.length < 2) continue;
    if (!numbers.has(number)) missing.add(number);
  }
  return [...missing];
}

export function stage2Evidence(
  e: BodyPromptEntry,
  fullText: string,
  related: readonly RelatedPastArticle[] = [],
): string {
  return [
    e.title,
    e.titleJa,
    e.titleEn,
    e.source,
    e.publishedAt,
    e.contentSnippet,
    fullText,
    ...related.flatMap((item) => [item.title, item.titleEn, item.summaryJa, item.summaryEn, item.publishedAt]),
  ]
    .filter((part): part is string => typeof part === "string" && part.length > 0)
    .join("\n");
}

// ---------------------------------------------------------------------------
// Independent verification: every sentence against the full text.
// ---------------------------------------------------------------------------

export type Stage2Section =
  | "feature-summary-ja"
  | "feature-ja"
  | "summary-ja"
  | "summary-en"
  | "body-ja"
  | "body-en"
  | "analysis-ja"
  | "analysis-en";

export interface Stage2Sentence {
  /** 1-based, continuous over all sections. */
  n: number;
  section: Stage2Section;
  text: string;
}

export function splitSentences(text: string, lang: "ja" | "en"): string[] {
  const out: string[] = [];
  for (const line of text.replace(/\r\n?/g, "\n").split("\n")) {
    const trimmed = line.trim();
    // Headings are labels drawn from the body's own sentences, not claims.
    if (!trimmed || trimmed.startsWith("## ")) continue;
    const parts = lang === "ja"
      ? trimmed.split(/(?<=[。！？])/)
      : trimmed.split(/(?<=[.!?]["')\]]?)\s+(?=[A-Z0-9"'“(\[])/);
    for (const part of parts) {
      const sentence = part.trim();
      if (sentence) out.push(sentence);
    }
  }
  return out;
}

export interface Stage2Draft {
  summaryJa: string;
  summaryEn: string;
  bodyJa: string;
  bodyEn: string;
  analysisJa?: string;
  analysisEn?: string;
}

export function stage2Sentences(draft: Stage2Draft): Stage2Sentence[] {
  const sections: [Stage2Section, string | undefined, "ja" | "en"][] = [
    ["summary-ja", draft.summaryJa, "ja"],
    ["summary-en", draft.summaryEn, "en"],
    ["body-ja", draft.bodyJa, "ja"],
    ["body-en", draft.bodyEn, "en"],
    ["analysis-ja", draft.analysisJa, "ja"],
    ["analysis-en", draft.analysisEn, "en"],
  ];
  const out: Stage2Sentence[] = [];
  for (const [section, text, lang] of sections) {
    for (const sentence of splitSentences(text ?? "", lang)) {
      out.push({ n: out.length + 1, section, text: sentence });
    }
  }
  return out;
}

export interface FocusItem {
  /** 1-based. */
  f: number;
  token: string;
  /** The sentence that holds the token. */
  n: number;
}

const MAX_FOCUS_ITEMS = 24;

/**
 * Names and numbers of the summary and body that the token check did not find
 * in the full text. They are not a verdict: a date written in another format
 * or a converted unit lands here too. The verifier must rule on each one.
 */
export function stage2FocusItems(sentences: readonly Stage2Sentence[], evidence: string): FocusItem[] {
  const items: FocusItem[] = [];
  for (const sentence of sentences) {
    if (sentence.section.startsWith("analysis")) continue;
    const lang = sentence.section.endsWith("-ja") ? "ja" : "en";
    for (const token of findUnsupportedTokens(sentence.text, evidence, lang)) {
      if (items.length >= MAX_FOCUS_ITEMS) return items;
      items.push({ f: items.length + 1, token, n: sentence.n });
    }
  }
  return items;
}

export const VERIFIER_SYSTEM_PROMPT =
  "You are an independent fact-checking editor. You did not write the text under review and you have no stake in it. Judge it only against the material you are given. Return only the JSON object requested: no code fences, no preface, no commentary.";

export function buildVerificationPrompt(
  e: BodyPromptEntry,
  fullText: string,
  citedPast: readonly RelatedPastArticle[],
  sentences: readonly Stage2Sentence[],
  focus: readonly FocusItem[],
): string {
  return [
    "Check every numbered sentence of the TEXT UNDER REVIEW against the SOURCE. The text was written by another model from this same source; it is published only if you find it supported.",
    "",
    "Sections named summary-* and body-* state facts. Flag a sentence as unsupported when:",
    "- it states a fact the SOURCE does not state: a name, number, date, price, platform, quotation, capability, cause or consequence;",
    "- it contradicts the SOURCE, or turns something the SOURCE reports as planned, claimed or possible into something established;",
    "- it adds background, context or evaluation from outside the SOURCE.",
    "A faithful translation or paraphrase is supported. A sentence that attributes a claim to the source is supported when the source makes that claim.",
    "",
    "Sections named analysis-* are commentary shown under an \"Analysis\" heading. They may contain only:",
    ...ANALYSIS_SCOPE.map((item, index) => `${index + 1}. ${item}`),
    "Flag an analysis sentence as unsupported when:",
    "- it uses a name, number, date or event found in neither the SOURCE nor the PAST ARTICLES;",
    "- it states a future outcome as certain;",
    "- it generalizes about other companies or the industry without a basis in the SOURCE or the PAST ARTICLES;",
    "- it contradicts the SOURCE or a PAST ARTICLE, or misstates what a PAST ARTICLE says.",
    "A hedged inference about the reader that follows from changes the SOURCE states is supported. A statement that something is not known is supported when the SOURCE indeed does not say it.",
    "",
    "FOCUS ITEMS are names and numbers that an automatic check did not find in the SOURCE. Rule on each: supported is true only when the SOURCE states it, possibly in another format (a date, a unit, a spelled-out number).",
    "",
    "Return one JSON object:",
    '{"checked": <how many numbered sentences you examined>, "unsupported": [{"n": <sentence number>, "reason": "<short reason>"}], "focus": [{"f": <focus item number>, "supported": true|false}]}',
    "Examine all of them: \"checked\" must equal the number of sentences. \"unsupported\" is empty when every sentence is supported. \"focus\" has one entry per focus item, and is empty when there are none.",
    "",
    "SOURCE:",
    ...materialLines(e, fullText),
    "",
    "PAST ARTICLES (already published on this site; the analysis cites these):",
    ...pastArticleLines(citedPast),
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

export interface Stage2Verification {
  /** Sentence numbers the verifier flagged. */
  unsupported: number[];
  /** Focus item numbers the verifier ruled unsupported. */
  focusUnsupported: number[];
}

/**
 * The verifier's answer, or null when it is not one JSON object that covers
 * every sentence and every focus item. An answer that cannot be read is not a
 * pass: the caller treats null as "not verified".
 */
export function parseVerification(
  raw: string,
  sentenceCount: number,
  focusCount: number,
): Stage2Verification | null {
  const start = raw.indexOf("{");
  const end = raw.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw.slice(start, end + 1));
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object") return null;
  const answer = parsed as { checked?: unknown; unsupported?: unknown; focus?: unknown };
  if (answer.checked !== sentenceCount) return null;
  if (!Array.isArray(answer.unsupported) || !Array.isArray(answer.focus)) return null;
  const unsupported: number[] = [];
  for (const item of answer.unsupported as { n?: unknown }[]) {
    const n = item?.n;
    if (typeof n !== "number" || !Number.isInteger(n) || n < 1 || n > sentenceCount) return null;
    if (!unsupported.includes(n)) unsupported.push(n);
  }
  const ruled = new Map<number, boolean>();
  for (const item of answer.focus as { f?: unknown; supported?: unknown }[]) {
    const f = item?.f;
    if (typeof f !== "number" || !Number.isInteger(f) || f < 1 || f > focusCount) return null;
    if (typeof item.supported !== "boolean") return null;
    ruled.set(f, item.supported);
  }
  if (ruled.size !== focusCount) return null;
  return {
    unsupported,
    focusUnsupported: [...ruled].filter(([, supported]) => !supported).map(([f]) => f),
  };
}

export type Stage2Verdict = "applied" | "no-analysis" | "fallback";

export interface Stage2Decision {
  verdict: Stage2Verdict;
  /** Flagged sentence numbers, from the verifier or through a focus item. */
  flagged: number[];
  /**
   * Where the token check and the verifier disagreed. Logged, never decisive:
   * `tokenOnly` are focus items the verifier found supported, `verifierOnly`
   * are flagged summary/body sentences without a focus item.
   */
  divergence: { tokenOnly: number; verifierOnly: number };
}

/**
 * A flagged summary or body sentence rejects the stage-2 text as a whole (the
 * article falls back to the standard format). A flagged analysis sentence
 * drops the analysis only.
 */
export function decideStage2(
  sentences: readonly Stage2Sentence[],
  focus: readonly FocusItem[],
  verification: Stage2Verification,
): Stage2Decision {
  const flagged = new Set(verification.unsupported);
  const focusUnsupported = new Set(verification.focusUnsupported);
  for (const item of focus) {
    if (focusUnsupported.has(item.f)) flagged.add(item.n);
  }
  const bySentence = new Map(sentences.map((sentence) => [sentence.n, sentence]));
  let factual = false;
  let analysis = false;
  for (const n of flagged) {
    if (bySentence.get(n)?.section.startsWith("analysis")) analysis = true;
    else factual = true;
  }
  const focusSentences = new Set(focus.map((item) => item.n));
  return {
    verdict: factual ? "fallback" : analysis ? "no-analysis" : "applied",
    flagged: [...flagged].sort((a, b) => a - b),
    divergence: {
      tokenOnly: focus.filter((item) => !focusUnsupported.has(item.f)).length,
      verifierOnly: verification.unsupported.filter(
        (n) => !focusSentences.has(n) && !bySentence.get(n)?.section.startsWith("analysis"),
      ).length,
    },
  };
}

// ---------------------------------------------------------------------------
// Stored fields.
// ---------------------------------------------------------------------------

/** The stage-2 fields of a body cache entry and of a stored body record. */
export interface EditorialFields {
  /** Longer summary for the article page; the index keeps the short one. */
  summaryJa?: string;
  summaryEn?: string;
  /** Commentary, shown apart from the body under its own heading. */
  analysisJa?: string;
  analysisEn?: string;
  /** Ids of the past articles the analysis cites, for the links under it. */
  analysisRelatedIds?: string[];
  /** The model that checked the text; differs from `model`, which wrote it. */
  verifierModel?: string;
  /**
   * Feature format (feature-article.ts): the id of the AI writer whose byline
   * the Japanese article carries (writers.ts). Its presence is what makes a
   * record a feature article: `bodyJa` is then the article and `summaryJa` its
   * three points, one sentence each.
   */
  writer?: WriterId;
  /**
   * Feature format: ids of this site's past articles behind the source numbers
   * [2], [3], ... of the article, in that order ([1] is the original article).
   */
  sourceRelatedIds?: string[];
}

const SUMMARY_JA_MAX = 600;
const SUMMARY_EN_MAX = 1_500;
const ANALYSIS_JA_MAX = 1_000;
const ANALYSIS_EN_MAX = 2_400;

function cleanText(value: unknown, max: number): string | null {
  if (typeof value !== "string") return null;
  const text = value.trim();
  return text.length > 0 && text.length <= max ? text : null;
}

/**
 * The stage-2 fields of `value` that are well-formed, or null when it has no
 * usable longer summary. Each pair is kept or dropped as a pair, so a page
 * never shows one language of it. Structure only: whether the text is true was
 * decided by the consumer that wrote it (see the provenance check in
 * body-cache.ts).
 */
export function validateEditorialFields(value: EditorialFields | null | undefined): EditorialFields | null {
  if (!value) return null;
  const summaryJa = cleanText(value.summaryJa, SUMMARY_JA_MAX);
  const summaryEn = cleanText(value.summaryEn, SUMMARY_EN_MAX);
  if (!summaryJa || !summaryEn || !hasUsableBilingualSummary({ summaryJa, summaryEn })) return null;
  const verifierModel = cleanText(value.verifierModel, 100);
  if (!verifierModel) return null;
  const analysisJa = cleanText(value.analysisJa, ANALYSIS_JA_MAX);
  const analysisEn = cleanText(value.analysisEn, ANALYSIS_EN_MAX);
  const relatedIds = Array.isArray(value.analysisRelatedIds)
    ? value.analysisRelatedIds.filter((id): id is string => typeof id === "string" && id.length > 0)
    : [];
  // A byline that names no known writer is no byline: the record is kept as a
  // plain stage-2 record and the page shows it without one. The numbers in a
  // feature article point into the list by position, so one bad id drops the
  // list as a whole instead of shifting the ids after it.
  const writer = isWriterId(value.writer) ? value.writer : null;
  const sourceRelatedIds =
    writer &&
    Array.isArray(value.sourceRelatedIds) &&
    value.sourceRelatedIds.length <= STAGE2_MAX_RELATED &&
    value.sourceRelatedIds.every((id) => typeof id === "string" && id.length > 0)
      ? value.sourceRelatedIds
      : [];
  return {
    summaryJa,
    summaryEn,
    ...(analysisJa && analysisEn
      ? {
          analysisJa,
          analysisEn,
          ...(relatedIds.length > 0 ? { analysisRelatedIds: relatedIds.slice(0, STAGE2_MAX_RELATED) } : {}),
        }
      : {}),
    verifierModel,
    ...(writer ? { writer } : {}),
    ...(sourceRelatedIds.length > 0 ? { sourceRelatedIds: [...sourceRelatedIds] } : {}),
  };
}
