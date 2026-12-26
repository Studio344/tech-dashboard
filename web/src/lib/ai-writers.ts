/**
 * web/src/lib/ai-writers.ts
 *
 * What the site shows of a feature article: a stage-2 record whose Japanese
 * text is one signed article by an AI writer (worker/src/feature-article.ts,
 * worker/src/writers.ts). A record without a known `writer` is not one, and
 * everything here answers null for it, so older records look as they did.
 *
 * Three things live here:
 *   - the bylines (a MIRROR of the display fields in worker/src/writers.ts;
 *     the web build must not import worker code, and tests/ai-writers.test.ts
 *     keeps the two in step);
 *   - the display kill switch: AI_WRITERS_DISPLAY and AI_WRITERS_HIDE_IDS,
 *     read from the build environment;
 *   - the source numbers of an article ([1], [2], ...) and the optional
 *     illustration of an idea.
 *
 * Pure and free of data and Astro imports, like article-analysis.ts.
 */

export type AiWriterId = "fukamachi" | "kairo" | "machida";

export interface AiWriterDisplay {
  id: AiWriterId;
  nameJa: string;
  nameEn: string;
  roleJa: string;
  roleEn: string;
  /** The look of an illustration made for this writer's articles. */
  illustrationStyleJa: string;
  illustrationStyleEn: string;
}

export const AI_WRITERS: Readonly<Record<AiWriterId, AiWriterDisplay>> = {
  fukamachi: {
    id: "fukamachi",
    nameJa: "深町レン",
    nameEn: "Ren Fukamachi",
    roleJa: "AI編集部・主筆",
    roleEn: "AI newsroom, lead writer",
    illustrationStyleJa: "版画風",
    illustrationStyleEn: "Woodcut print",
  },
  kairo: {
    id: "kairo",
    nameJa: "回路ミナ",
    nameEn: "Mina Kairo",
    roleJa: "AI編集部・技術解説",
    roleEn: "AI newsroom, technical explainer",
    illustrationStyleJa: "等角図解風",
    illustrationStyleEn: "Isometric diagram",
  },
  machida: {
    id: "machida",
    nameJa: "待田ソウ",
    nameEn: "Sou Machida",
    roleJa: "AI編集部・検証",
    roleEn: "AI newsroom, verification",
    illustrationStyleJa: "切り絵風",
    illustrationStyleEn: "Paper cutout",
  },
};

export function aiWriterById(value: unknown): AiWriterDisplay | null {
  return typeof value === "string" && Object.hasOwn(AI_WRITERS, value)
    ? AI_WRITERS[value as AiWriterId]
    : null;
}

/** 「文: 深町レン（AI編集部・主筆）」 */
export function aiWriterBylineJa(writer: AiWriterDisplay): string {
  return `文: ${writer.nameJa}（${writer.roleJa}）`;
}

// ---------------------------------------------------------------------------
// Display kill switch.
// ---------------------------------------------------------------------------

export interface AiWritersDisplayPolicy {
  /** false: no feature article is shown anywhere on the site. */
  enabled: boolean;
  /** Entry ids whose feature article is not shown, whatever `enabled` says. */
  hiddenIds: ReadonlySet<string>;
}

type Env = Readonly<Record<string, string | undefined>>;

function buildEnv(): Env {
  // The site is built by Node (Astro on Cloudflare Pages, vitest in tests);
  // the guard keeps the module loadable where there is no `process`.
  return typeof process !== "undefined" && process.env ? process.env : {};
}

const OFF_VALUES = new Set(["off", "0", "false", "no", "stop"]);

/**
 * The switch, from the environment of the build:
 *
 *   AI_WRITERS_DISPLAY=off        hide every feature article
 *   AI_WRITERS_HIDE_IDS=id1,id2   hide the feature article of these entries
 *
 * A hidden article's page is built as if the entry had no body: the index
 * summary and the link to the original article stay, the article text, the
 * byline, the source list and the illustration are gone, and the page is not
 * offered for indexing. Nothing is deleted from the data, so removing the
 * variable and rebuilding brings the article back.
 *
 * Unset, empty or any other value means "show": a typo must not take the
 * articles down, and the way to hide them is one of the words above.
 */
export function aiWritersDisplayPolicy(env: Env = buildEnv()): AiWritersDisplayPolicy {
  const display = (env.AI_WRITERS_DISPLAY ?? "").trim().toLowerCase();
  const hiddenIds = new Set(
    (env.AI_WRITERS_HIDE_IDS ?? "")
      .split(/[\s,]+/)
      .map((id) => id.trim())
      .filter(Boolean),
  );
  return { enabled: !OFF_VALUES.has(display), hiddenIds };
}

export interface FeatureRecordFields {
  writer?: unknown;
  sourceRelatedIds?: unknown;
  bodyJa?: unknown;
}

/** True when the record is a feature article: it names a known writer. */
export function isFeatureRecord(record: FeatureRecordFields | null | undefined): boolean {
  return Boolean(record) && aiWriterById(record!.writer) !== null;
}

/** True when the switch keeps this entry's feature article off the site. */
export function isFeatureHidden(
  entryId: string,
  record: FeatureRecordFields | null | undefined,
  policy: AiWritersDisplayPolicy,
): boolean {
  if (!isFeatureRecord(record)) return false;
  return !policy.enabled || policy.hiddenIds.has(entryId);
}

// ---------------------------------------------------------------------------
// Source numbers.
// ---------------------------------------------------------------------------

/** [1] is the original article; [n] for n >= 2 is past article n - 2. */
export const SOURCE_NUMBER_ORIGINAL = 1;

const CITATION_RE = /\[(\d{1,2})\]/g;

export interface FeatureArticle {
  writer: AiWriterDisplay;
  /** Ids of this site's past articles behind [2], [3], ..., in that order. */
  relatedIds: string[];
  /** The highest source number the article may use. */
  sourceCount: number;
  /** Source numbers the Japanese text uses, ascending; always includes 1. */
  cited: number[];
}

export function featureForRecord(record: FeatureRecordFields | null | undefined): FeatureArticle | null {
  const writer = record ? aiWriterById(record.writer) : null;
  if (!record || !writer || typeof record.bodyJa !== "string") return null;
  const relatedIds = Array.isArray(record.sourceRelatedIds)
    ? record.sourceRelatedIds.filter((id): id is string => typeof id === "string" && id.length > 0)
    : [];
  const sourceCount = SOURCE_NUMBER_ORIGINAL + relatedIds.length;
  const cited = new Set<number>([SOURCE_NUMBER_ORIGINAL]);
  for (const match of record.bodyJa.matchAll(CITATION_RE)) {
    const n = Number(match[1]);
    if (n >= SOURCE_NUMBER_ORIGINAL && n <= sourceCount) cited.add(n);
  }
  return { writer, relatedIds, sourceCount, cited: [...cited].sort((a, b) => a - b) };
}

export function withoutSourceNumbers(text: string): string {
  return text.replace(CITATION_RE, "");
}

export function sourceAnchorId(n: number): string {
  return `src-${n}`;
}

/**
 * The HTML of one paragraph of a feature article: its source numbers become
 * links to the source list and every stretch of text between them goes
 * through `renderText` (the tag highlighter, which escapes it). The text is
 * split first and each piece rendered on its own, so no pattern ever runs
 * over generated markup (see body-highlight.ts for why that matters). A
 * number outside 1..sourceCount names no source and stays plain text.
 */
export function renderWithSourceLinks(
  text: string,
  sourceCount: number,
  renderText: (segment: string) => string,
): string {
  let html = "";
  let last = 0;
  for (const match of text.matchAll(CITATION_RE)) {
    const n = Number(match[1]);
    if (n < SOURCE_NUMBER_ORIGINAL || n > sourceCount) continue;
    const start = match.index ?? 0;
    if (start > last) html += renderText(text.slice(last, start));
    html += `<sup class="ed-cite"><a href="#${sourceAnchorId(n)}" aria-label="出典 ${n}">[${n}]</a></sup>`;
    last = start + match[0].length;
  }
  if (last < text.length) html += renderText(text.slice(last));
  return html;
}

// ---------------------------------------------------------------------------
// Illustration of an idea.
// ---------------------------------------------------------------------------

/**
 * A generated picture of an idea for one article. This repository generates
 * none (a paid image API would be a new paid integration): the slot, its
 * caption and the manifest exist so that a picture made elsewhere, under the
 * rules recorded in worker/src/writers.ts (ILLUSTRATION_RULES), can be shown.
 */
export interface ArticleIllustration {
  /** A file of this site under /illustrations/. */
  src: string;
  altJa: string;
  altEn: string;
  width: number;
  height: number;
}

export const ILLUSTRATION_CAPTION_JA = "画像: AI生成（イメージ）";
export const ILLUSTRATION_CAPTION_EN = "Image: AI-generated (illustrative)";

const ILLUSTRATION_SRC_RE = /^\/illustrations\/[a-z0-9][a-z0-9._-]*\.(?:webp|avif|png|jpg)$/;

function dimension(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) && value >= 200 && value <= 4000
    ? value
    : null;
}

/**
 * The illustration the manifest holds for `entryId`, or null. Never trusts the
 * manifest's shape: only a local file under /illustrations/ with both alt
 * texts and its pixel size is shown, so a bad entry shows nothing instead of
 * a broken or remote image.
 */
export function illustrationForEntry(entryId: string, manifest: unknown): ArticleIllustration | null {
  if (!manifest || typeof manifest !== "object") return null;
  const table = (manifest as { illustrations?: unknown }).illustrations;
  if (!table || typeof table !== "object" || !Object.hasOwn(table, entryId)) return null;
  const item = (table as Record<string, unknown>)[entryId];
  if (!item || typeof item !== "object") return null;
  const { src, altJa, altEn, width, height } = item as Record<string, unknown>;
  const w = dimension(width);
  const h = dimension(height);
  if (typeof src !== "string" || !ILLUSTRATION_SRC_RE.test(src) || !w || !h) return null;
  if (typeof altJa !== "string" || typeof altEn !== "string") return null;
  const ja = altJa.trim();
  const en = altEn.trim();
  if (!ja || !en || ja.length > 200 || en.length > 300) return null;
  return { src, altJa: ja, altEn: en, width: w, height: h };
}
