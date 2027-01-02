/**
 * web/src/lib/ai-writers.ts
 *
 * What the site shows of a feature article: a stage-2 record whose Japanese
 * text is one signed article by an AI writer (worker/src/feature-article.ts,
 * worker/src/writers.ts). A record without a known `writer` is not one, and
 * everything here answers null for it, so older records look as they did.
 *
 * Five things live here:
 *   - the writer whose topics an article falls under (topicWriterForEntry),
 *     shown on an article that is not a feature and labelled as that;
 *   - the bylines (a MIRROR of the display fields in worker/src/writers.ts;
 *     the web build must not import worker code, and tests/ai-writers.test.ts
 *     keeps the two in step);
 *   - the avatars and the profiles of the writers' page (/writers/);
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
  /** The look of an illustration made for this writer's articles. */
  illustrationStyleJa: string;
  illustrationStyleEn: string;
}

export const AI_WRITERS: Readonly<Record<AiWriterId, AiWriterDisplay>> = {
  fukamachi: {
    id: "fukamachi",
    nameJa: "深町レン",
    nameEn: "Ren Fukamachi",
    illustrationStyleJa: "版画風",
    illustrationStyleEn: "Woodcut print",
  },
  kairo: {
    id: "kairo",
    nameJa: "回路ミナ",
    nameEn: "Mina Kairo",
    illustrationStyleJa: "等角図解風",
    illustrationStyleEn: "Isometric diagram",
  },
  machida: {
    id: "machida",
    nameJa: "待田ソウ",
    nameEn: "Sou Machida",
    illustrationStyleJa: "切り絵風",
    illustrationStyleEn: "Paper cutout",
  },
};

export function aiWriterById(value: unknown): AiWriterDisplay | null {
  return typeof value === "string" && Object.hasOwn(AI_WRITERS, value)
    ? AI_WRITERS[value as AiWriterId]
    : null;
}

// ---------------------------------------------------------------------------
// The writer whose topics an article falls under.
// ---------------------------------------------------------------------------

/** What decides the writer of an entry: the fields assignWriter reads. */
export interface TopicWriterEntry {
  category: string;
  sourceType: string;
  tags?: readonly string[];
}

/** Topics where the first question is "who measured this, and is it confirmed". */
const VERIFICATION_TAGS: ReadonlySet<string> = new Set([
  "benchmark",
  "security",
  "cybersecurity",
  "vulnerability",
  "ai-safety",
  "legal",
  "privacy",
  "evaluation",
]);

/** Lanes whose articles are about using a tool. */
const TECHNICAL_CATEGORIES: ReadonlySet<string> = new Set([
  "claude",
  "copilot",
  "codex",
  "cursor",
  "local-llm",
  "mcp",
  "agent-fw",
  "vscode",
]);

/**
 * The writer whose topics the entry falls under: a MIRROR of assignWriter in
 * worker/src/writers.ts (tests/ai-writers.test.ts runs the two side by side),
 * so an article that becomes a feature is signed by the writer its page
 * already named. Decided by the entry alone: the same article always names
 * the same writer.
 *
 * This is not a byline. An article that is not a feature was not written in
 * the writer's voice, and the page says which of the two it shows.
 */
export function topicWriterForEntry(entry: TopicWriterEntry): AiWriterDisplay {
  const tags = entry.tags ?? [];
  if (entry.category === "research" || tags.some((tag) => VERIFICATION_TAGS.has(tag))) {
    return AI_WRITERS.machida;
  }
  if (
    entry.sourceType === "release" ||
    entry.sourceType === "changelog" ||
    TECHNICAL_CATEGORIES.has(entry.category)
  ) {
    return AI_WRITERS.kairo;
  }
  return AI_WRITERS.fukamachi;
}

// ---------------------------------------------------------------------------
// Avatars and the writers' page.
// ---------------------------------------------------------------------------

/** The page that introduces the writers; a byline links to its writer there. */
export const AI_WRITERS_PATH = "/writers/";

export function aiWriterProfilePath(writer: AiWriterDisplay): string {
  return `${AI_WRITERS_PATH}#${writer.id}`;
}

const AVATAR_FILES: Readonly<Record<AiWriterId, string>> = {
  fukamachi: "fukamachi-ren",
  kairo: "kairo-mina",
  machida: "machida-sou",
};

/** Files under web/public/avatars/: the whole picture, and the face alone. */
export type AiWriterAvatarSize = 320 | 96;

export interface AiWriterAvatar {
  src: string;
  /** Pixel size of the square file. */
  size: AiWriterAvatarSize;
  altJa: string;
  altEn: string;
}

/**
 * The avatar of a writer: an illustration, not a photograph and not a
 * likeness of anyone. The alt text says so, so the picture is never read as
 * a portrait of a person. The note at the end of the article says the same.
 */
export function aiWriterAvatar(writer: AiWriterDisplay, size: AiWriterAvatarSize): AiWriterAvatar {
  return {
    src: `/avatars/${AVATAR_FILES[writer.id]}-${size}.webp`,
    size,
    altJa: `AIライター「${writer.nameJa}」のアバター（${writer.illustrationStyleJa}のイラスト）`,
    altEn: `Avatar of the AI writer ${writer.nameEn} (${writer.illustrationStyleEn.toLowerCase()} illustration)`,
  };
}

/**
 * What the writers' page says about one writer. A profile is a way of reading
 * and a voice, as in worker/src/writers.ts: no career, no former employer, no
 * first-hand experience, and no real author or publication by name.
 */
export interface AiWriterProfile {
  /** One line under the name. */
  leadJa: string;
  leadEn: string;
  /** 得意ジャンル: the kinds of article this writer is given. */
  genresJa: readonly string[];
  genresEn: readonly string[];
  /** 特徴: how the writer reads the material. */
  traitsJa: string;
  traitsEn: string;
  /** 文体 */
  styleJa: string;
  styleEn: string;
  /** よく書くテーマ */
  themesJa: readonly string[];
  themesEn: readonly string[];
  /** The tradition of writing the voice follows, in the abstract. */
  schoolJa: string;
  schoolEn: string;
}

export const AI_WRITER_PROFILES: Readonly<Record<AiWriterId, AiWriterProfile>> = {
  fukamachi: {
    leadJa: "出来事を、それまでの経緯の中に置いて読む書き手です。",
    leadEn: "Reads an event as part of the story that led up to it.",
    genresJa: ["業界の動き", "企業の発表", "提携・資金調達", "製品や方針の転換"],
    genresEn: ["Industry moves", "Company announcements", "Partnerships and funding", "Changes of product or policy"],
    traitsJa:
      "一つの発表を単独では扱いません。当サイトの過去記事と並べ、何が新しく、何が以前からの続きなのかを見分けます。複数の材料が同じことを言っているのか、食い違っているのかを確かめながら進めます。",
    traitsEn:
      "Never treats an announcement on its own. It is set beside this site's earlier articles to tell what is new from what continues, checking whether the sources agree or diverge along the way.",
    styleJa: "常体（だ・である）。落ち着いた、中くらいの長さの文で、結論を急ぎません。",
    styleEn: "Plain form in Japanese, in calm sentences of medium length. In no hurry to conclude.",
    themesJa: [
      "新しい発表は、これまでの流れのどこに位置するのか",
      "何が転換で、何が続きなのか",
      "材料どうしは同じことを言っているか",
    ],
    themesEn: [
      "Where a new announcement sits in the story so far",
      "What is a turn and what is a continuation",
      "Whether the sources say the same thing",
    ],
    schoolJa: "年代記や通史の書き方に連なる型",
    schoolEn: "The tradition of chronicles and narrative history",
  },
  kairo: {
    leadJa: "仕組みを部品と手順に分けて説明する書き手です。",
    leadEn: "Explains how something works by taking it apart into parts and steps.",
    genresJa: ["開発ツールのリリース", "変更履歴", "コーディング支援 AI", "ローカル LLM", "MCP・エージェント"],
    genresEn: ["Developer tool releases", "Changelogs", "AI coding assistants", "Local LLMs", "MCP and agents"],
    traitsJa:
      "「何が入力で、何が起き、何が出てくるか」の順に分けて説明します。開発者が次に確かめるとよい点を、元記事から言える範囲で示します。手順やコマンドを新しく作ることはしません。",
    traitsEn:
      "Explains in the order of what goes in, what happens and what comes out, and points to what a developer could check next, as far as the source supports it. It never invents steps or commands.",
    styleJa: "です・ます体。短めの文を重ね、用語は初めて出るところで意味を添えます。",
    styleEn: "Polite form in Japanese, in short sentences. A term is explained where it first appears.",
    themesJa: [
      "新しい機能はどういう仕組みで動くのか",
      "今回の変更で、使う側は何を確かめればよいか",
      "用語が指しているものは何か",
    ],
    themesEn: ["How a new feature works", "What a change asks its users to check", "What a term refers to"],
    schoolJa: "技術解説書や手引きの書き方に連なる型",
    schoolEn: "The tradition of technical manuals and guides",
  },
  machida: {
    leadJa: "主張とその根拠を分けて読む書き手です。",
    leadEn: "Reads a claim apart from the evidence given for it.",
    genresJa: ["研究・論文", "ベンチマークと評価", "セキュリティ・脆弱性", "AI の安全性", "法務・プライバシー"],
    genresEn: ["Research and papers", "Benchmarks and evaluation", "Security and vulnerabilities", "AI safety", "Legal and privacy"],
    traitsJa:
      "数字や評価が出てきたら、誰が、どの条件で示したものかを先に確かめます。元記事が示していないこと、材料どうしの食い違い、まだ確かめられていないことを、読者に見える形で書きます。否定のための否定はしません。",
    traitsEn:
      "When a figure or a rating appears, it first asks who reported it and under what conditions. What the source does not show, where sources disagree and what is still unconfirmed are written where the reader can see them. It does not doubt for the sake of doubting.",
    styleJa: "常体（だ・である）。短い文で、疑問は「何が示されれば解消するか」とあわせて書きます。",
    styleEn: "Plain form in Japanese, in short sentences. A doubt comes with what would settle it.",
    themesJa: [
      "その数字は誰が、どの条件で測ったものか",
      "まだ確かめられていないことは何か",
      "何が示されれば疑問は解消するのか",
    ],
    themesEn: [
      "Who measured a figure, and under what conditions",
      "What is still unconfirmed",
      "What would settle an open question",
    ],
    schoolJa: "懐疑的な検証や校閲の書き方に連なる型",
    schoolEn: "The tradition of sceptical review and copy-checking",
  },
};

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
