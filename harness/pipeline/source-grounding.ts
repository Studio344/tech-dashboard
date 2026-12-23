import type { Lang, SourceType } from "../types.ts";
import { hasMeaningfulSourceSnippet } from "../../web/src/lib/source-snippet.ts";

/**
 * Bounded, LLM-independent grounding checks for generated summaries and bodies.
 *
 * This intentionally does not attempt general semantic fact checking. It gates
 * new generation on a meaningful source excerpt or a descriptive title, then
 * validates only two high-confidence fact profiles that can be extracted
 * deterministically from official source text:
 * - commercial plans with a region plus pricing/payment evidence
 * - an existing product explicitly expanding to a named platform, preserving
 *   a prior named platform when the source text provides one
 *
 * Legacy summaries are not rejected merely because an old artifact no longer
 * retains its original snippet. Stored content is invalidated only when one of
 * the material profiles above yields a concrete contradiction.
 */
export interface SourceGroundingInput {
  title?: string | null;
  contentSnippet?: string | null;
  source?: string | null;
  sourceType?: SourceType | null;
  url?: string | null;
  lang?: Lang | null;
}

export interface GeneratedSummaryGroundingInput {
  titleJa?: string | null;
  titleEn?: string | null;
  summaryJa?: string | null;
  summaryEn?: string | null;
}

export interface GeneratedBodyGroundingInput {
  bodyJa?: string | null;
  bodyEn?: string | null;
}

export type GroundingField =
  | "titleJa"
  | "titleEn"
  | "summaryJa"
  | "summaryEn"
  | "bodyJa"
  | "bodyEn";

export type GroundingIssueCode =
  | "commercial-plan-conflict"
  | "platform-expansion-conflict";

export interface GroundingIssue {
  code: GroundingIssueCode;
  field: GroundingField;
}

// SOURCE_SNIPPET_MIN_* now live in web/src/lib/source-snippet.ts so the
// pipeline gate and the build-time render guard share one definition.
const TITLE_MIN_CHARS = 20;
const TITLE_MIN_WORDS = 4;
const TITLE_MIN_CJK = 12;

const VERSION_TOKEN_RE =
  /^v?\d+(?:\.\d+){1,4}(?:[-+][\p{L}\p{N}._-]+)?$/iu;
const RELEASE_TITLE_NOISE = new Set([
  "release",
  "releases",
  "released",
  "changelog",
  "version",
  "versions",
  "update",
  "updates",
]);

const PLAN_SOURCE_RE =
  /\b(?:plan|subscription|tier)\b|プラン|サブスクリプション/iu;
const PLAN_GENERATED_RE =
  /\b(?:plan|subscription|tier|pricing|price)\b|プラン|サブスクリプション|価格|料金/iu;
const COMMERCIAL_SOURCE_RE =
  /\b(?:pricing|price|monthly|per month|payment)\b|月額|1か月|価格|料金|決済|現地価格|upi/iu;
const COMMERCIAL_DETAIL_RE =
  /\b(?:pricing|price|monthly|per month|payment|cost)\b|月額|価格|料金|決済|現地価格|コスト/iu;
const UPI_RE = /\bupi\b/iu;
const SETUP_TOPIC_RE =
  /\b(?:onboarding|project initialization|project setup|scaffolding|startup flow)\b|オンボーディング|プロジェクト(?:の)?初期|初期セットアップ|起動フロー/iu;

const EXPANSION_RE =
  /\b(?:expand(?:ed|s|ing)?|now available|comes? to|arrives? on|roll(?:ed|s|ing)? out to)\b|展開|対応開始|提供開始|利用可能/iu;
const EXPLICIT_PRODUCT_EXPANSION_BEFORE_RE =
  /\bexpand(?:ed|s|ing)?\s+(?:its|the)\b[^.!?]{0,96}\bto\s*$|\b(?:comes?|arrives?)\s+(?:to|on)\s*$|\broll(?:ed|s|ing)?\s+out\s+to\s*$/iu;
const GENERATED_EXPANSION_RE =
  /\b(?:expand(?:ed|s|ing)?|expansion|now available|comes? to|arrives? on|rollout|rolled out|support(?:ed)? on|windows version|mac(?:os)? version|linux version|android version|ios version)\b|展開|拡大|対応開始|提供開始|利用可能|(?:Windows|macOS|Mac|Linux|Android|iOS)版/iu;
const PRIOR_PLATFORM_BEFORE_RE =
  /\b(?:like the|after(?: launching)?(?: on)?|previously(?: available)?(?: on)?|earlier(?: available)?(?: on)?|from)\s+(?:the\s+)?$/iu;
const PRIOR_PLATFORM_AFTER_RE =
  /^(?:版)?(?:に続いて|から|では先行|で先行)/u;

interface NamedAnchor {
  key: string;
  source: RegExp;
  generated: RegExp;
}

const REGIONS: readonly NamedAnchor[] = [
  { key: "india", source: /\bindia\b|インド/iu, generated: /\bindia\b|インド/iu },
  { key: "japan", source: /\bjapan\b|日本/iu, generated: /\bjapan\b|日本/iu },
  {
    key: "united-states",
    source:
      /\b[Uu][Nn][Ii][Tt][Ee][Dd]\s+[Ss][Tt][Aa][Tt][Ee][Ss]\b|\b(?:US|USA)\b|\bU\.S\.A?\.?(?=\s|$|[^\p{L}\p{N}_])|米国|アメリカ/u,
    generated:
      /\b[Uu][Nn][Ii][Tt][Ee][Dd]\s+[Ss][Tt][Aa][Tt][Ee][Ss]\b|\b(?:US|USA)\b|\bU\.S\.A?\.?(?=\s|$|[^\p{L}\p{N}_])|米国|アメリカ/u,
  },
  {
    key: "united-kingdom",
    source: /\b(?:united kingdom|u\.?k\.?)\b|英国|イギリス/iu,
    generated: /\b(?:united kingdom|u\.?k\.?)\b|英国|イギリス/iu,
  },
] as const;

/**
 * A region name is evidence of a plan's target market only when it stands as a
 * place and sits next to the plan or pricing wording. Measured on
 * data/index.json (2,000 entries, 2026-12-22): the bare region patterns above
 * matched six commercial-plan sources. Two name a real target market
 * ("インド向け新プラン", "インド市場向けの新料金プラン"). The other four matched
 * only a language, a currency, a time zone or an unrelated mention ("日本語で",
 * "日本円で", "米国太平洋時間", "日本のCEO本人のnote記事"). No faithful summary
 * names such a region, so the gate rejected every generation for those four
 * and their Queue jobs went to the DLQ every hour.
 */
const REGION_COMPOUND_AFTER_RE =
  /^(?:語|円|ルピー|ドル|時間|標準時|(?:太平洋|東部|中部|山岳)(?:標準|夏)?時間?|\s?\$|\s+dollars?\b)/iu;
const REGION_PLAN_WINDOW_CHARS = 48;

const PLATFORMS: readonly NamedAnchor[] = [
  { key: "windows", source: /\bwindows\b/iu, generated: /\bwindows\b/iu },
  {
    key: "mac",
    source: /\b(?:mac|macos)\b/iu,
    generated: /\b(?:mac|macos)\b/iu,
  },
  { key: "linux", source: /\blinux\b/iu, generated: /\blinux\b/iu },
  { key: "android", source: /\bandroid\b/iu, generated: /\bandroid\b/iu },
  { key: "ios", source: /\bios\b/iu, generated: /\bios\b/iu },
] as const;

interface CommercialPlanProfile {
  regions: readonly NamedAnchor[];
  amounts: string[];
}

interface PlatformExpansionProfile {
  targets: readonly NamedAnchor[];
  priorPlatforms: readonly NamedAnchor[];
}

function decodeHtmlEntities(value: string): string {
  const named = value
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, "\"")
    .replace(/&apos;|&#39;/gi, "'");
  return named.replace(/&#(?:x([0-9a-f]+)|(\d+));/gi, (match, hex, decimal) => {
    const codePoint = Number.parseInt(hex ?? decimal, hex ? 16 : 10);
    if (!Number.isInteger(codePoint) || codePoint < 0 || codePoint > 0x10ffff) {
      return match;
    }
    try {
      return String.fromCodePoint(codePoint);
    } catch {
      return match;
    }
  });
}

function compact(value: string | null | undefined): string {
  return decodeHtmlEntities(value ?? "")
    .replace(/<[^>]*>/g, " ")
    .normalize("NFKC")
    .replace(/\s+/g, " ")
    .trim();
}

function normalized(value: string | null | undefined): string {
  return compact(value).toLocaleLowerCase("en-US");
}

/**
 * Source-text normalization shared with the verbatim-reuse guard in
 * summary-quality.ts. Exported so there is exactly ONE definition of "the same
 * text": HTML entities decoded, tags stripped, NFKC, whitespace collapsed,
 * lowercased. A second, weaker normalizer (plain whitespace + lowercase) would
 * silently miss every excerpt that carries `&rsquo;` or an inline tag, which is
 * a large share of the RSS-derived snippets in data/index.json.
 */
export function normalizedSourceText(value: string | null | undefined): string {
  return normalized(value);
}

function wordTokens(value: string): string[] {
  return compact(value).match(/[\p{L}\p{N}][\p{L}\p{N}+'’._/-]*/gu) ?? [];
}

function cjkCount(value: string): number {
  return [...compact(value)].filter((character) =>
    /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(character)
  ).length;
}

function isLowInformationReleaseTitle(value: string): boolean {
  const tokens = wordTokens(value);
  if (!tokens.some((token) => VERSION_TOKEN_RE.test(token))) return false;
  const semantic = tokens.filter((token) =>
    !VERSION_TOKEN_RE.test(token) &&
    !RELEASE_TITLE_NOISE.has(token.toLocaleLowerCase("en-US"))
  );
  return semantic.length <= 2;
}

/**
 * Delegates to the single shared implementation in
 * web/src/lib/source-snippet.ts so this pipeline gate and the build-time render
 * guard in web/src/lib/bodies.ts can never answer differently for the same
 * entry. Behavior is unchanged: same thresholds, same title-echo rejection,
 * same NFKC/entity/tag normalization.
 */
function hasMeaningfulSnippet(input: SourceGroundingInput): boolean {
  return hasMeaningfulSourceSnippet(input);
}

function hasDescriptiveTitle(input: SourceGroundingInput): boolean {
  const title = compact(input.title);
  if (!title || isLowInformationReleaseTitle(title)) return false;
  return (
    (title.length >= TITLE_MIN_CHARS && wordTokens(title).length >= TITLE_MIN_WORDS) ||
    (title.length >= 18 && cjkCount(title) >= TITLE_MIN_CJK)
  );
}

export function hasSufficientSourceGrounding(
  input: SourceGroundingInput,
): boolean {
  return hasMeaningfulSnippet(input) || hasDescriptiveTitle(input);
}

/**
 * Body-specific grounding gate. Bodies require the source EXCERPT; the
 * descriptive-title disjunct above is not enough for them.
 *
 * Why the two gates differ: a 2-3 sentence summary can be written honestly from
 * a descriptive headline, but a 300-900 character explainer cannot. The
 * disjunct is exactly what produced the 77 stored bodies that assert facts no
 * source supplied - 53 of them generated from an entirely empty
 * contentSnippet (e.g. id a1f18e3cdc190979, "Introducing Gemini 3.7 Flash",
 * snippet "", bodyJa 861 chars).
 *
 * Why this is NOT an AND of the two predicates. Measured over the 1,917 live
 * entries in data/index.json:
 *   - 1,837 pass hasSufficientSourceGrounding (the current OR)
 *   - 1,649 carry a meaningful excerpt
 *   - 1,379 satisfy both
 *   - 270 carry a meaningful excerpt but fail hasDescriptiveTitle (short or
 *     version-shaped headline, e.g. release feeds)
 *   - 188 pass only on the title
 * An AND would discard those 270 entries even though their source text is
 * real, and would also break the summary path (this predicate is shared with
 * six summary call sites). The defect is the title disjunct, not the absence
 * of a conjunction, so this gate drops the disjunct instead of intersecting
 * the two.
 */
export function hasSufficientBodySourceGrounding(
  input: SourceGroundingInput,
): boolean {
  return hasMeaningfulSnippet(input);
}

function sourceEvidence(input: SourceGroundingInput): string {
  return compact(`${input.title ?? ""} ${input.contentSnippet ?? ""}`);
}

function extractAmounts(value: string): string[] {
  const matches = compact(value).match(
    /(?:[$€£¥₹]\s*\d[\d,.]*|\b(?:usd|eur|gbp|inr|jpy)\s*\d[\d,.]*)/giu,
  ) ?? [];
  return [...new Set(matches.map((match) =>
    match.toLocaleLowerCase("en-US").replace(/[\s,]/g, "")
  ))];
}

function anchorMatches(
  evidence: string,
  anchor: NamedAnchor,
): IterableIterator<RegExpMatchArray> {
  const flags = anchor.source.flags.includes("g")
    ? anchor.source.flags
    : `${anchor.source.flags}g`;
  return evidence.matchAll(new RegExp(anchor.source.source, flags));
}

function isPlanRegionOccurrence(
  evidence: string,
  index: number,
  matchLength: number,
): boolean {
  const end = index + matchLength;
  if (REGION_COMPOUND_AFTER_RE.test(evidence.slice(end, end + 12))) return false;
  const nearby = evidence.slice(
    Math.max(0, index - REGION_PLAN_WINDOW_CHARS),
    end + REGION_PLAN_WINDOW_CHARS,
  );
  return PLAN_SOURCE_RE.test(nearby) || COMMERCIAL_SOURCE_RE.test(nearby);
}

function planRegions(evidence: string): NamedAnchor[] {
  return REGIONS.filter((region) => {
    for (const match of anchorMatches(evidence, region)) {
      if (
        match.index !== undefined &&
        isPlanRegionOccurrence(evidence, match.index, match[0].length)
      ) {
        return true;
      }
    }
    return false;
  });
}

function commercialPlanProfile(
  source: SourceGroundingInput,
): CommercialPlanProfile | null {
  const evidence = sourceEvidence(source);
  const regions = planRegions(evidence);
  const amounts = extractAmounts(evidence);
  const hasStrongCommercialAnchor =
    regions.length > 0 || amounts.length > 0 || UPI_RE.test(evidence);
  if (
    !PLAN_SOURCE_RE.test(evidence) ||
    !COMMERCIAL_SOURCE_RE.test(evidence) ||
    !hasStrongCommercialAnchor
  ) {
    return null;
  }
  return {
    regions,
    amounts,
  };
}

function commercialPlanConflict(
  profile: CommercialPlanProfile,
  generatedText: string,
): boolean {
  const text = compact(generatedText);
  if (!text || !PLAN_GENERATED_RE.test(text)) return true;
  if (
    profile.regions.length > 0 &&
    !profile.regions.some((region) => region.generated.test(text))
  ) {
    return true;
  }

  const generatedAmounts = new Set(extractAmounts(text));
  const hasAmount = profile.amounts.some((amount) => generatedAmounts.has(amount));
  const hasPayment = UPI_RE.test(text);
  const hasCommercialDetail = COMMERCIAL_DETAIL_RE.test(text);
  return !hasAmount && !hasPayment && !hasCommercialDetail;
}

function explicitCommercialTitleConflict(
  profile: CommercialPlanProfile,
  sourceTitle: string | null | undefined,
  generatedTitle: string,
): boolean {
  const title = compact(generatedTitle);
  if (!title || normalized(title) === normalized(sourceTitle)) return false;
  return SETUP_TOPIC_RE.test(title) && commercialPlanConflict(profile, title);
}

function isPriorPlatformOccurrence(
  evidence: string,
  index: number,
  matchLength: number,
): boolean {
  const before = evidence.slice(Math.max(0, index - 56), index);
  const after = evidence.slice(index + matchLength, index + matchLength + 24);
  return PRIOR_PLATFORM_BEFORE_RE.test(before) || PRIOR_PLATFORM_AFTER_RE.test(after);
}

function expansionPhraseTargets(
  evidence: string,
  expansionPattern: RegExp = EXPANSION_RE,
): NamedAnchor[] {
  return PLATFORMS.filter((platform) => {
    for (const match of anchorMatches(evidence, platform)) {
      if (match.index === undefined) continue;
      if (isPriorPlatformOccurrence(evidence, match.index, match[0].length)) {
        continue;
      }
      const before = evidence.slice(Math.max(0, match.index - 100), match.index);
      const after = evidence.slice(
        match.index + match[0].length,
        match.index + match[0].length + 48,
      );
      if (expansionPattern.test(before) || expansionPattern.test(after)) return true;
    }
    return false;
  });
}

function priorPlatforms(evidence: string): NamedAnchor[] {
  return PLATFORMS.filter((platform) => {
    for (const match of anchorMatches(evidence, platform)) {
      if (
        match.index !== undefined &&
        isPriorPlatformOccurrence(evidence, match.index, match[0].length)
      ) {
        return true;
      }
    }
    return false;
  });
}

function hasExplicitProductExpansionTarget(
  evidence: string,
  targets: readonly NamedAnchor[],
): boolean {
  return targets.some((target) => {
    for (const match of anchorMatches(evidence, target)) {
      if (match.index === undefined) continue;
      if (isPriorPlatformOccurrence(evidence, match.index, match[0].length)) {
        continue;
      }
      const before = evidence.slice(Math.max(0, match.index - 120), match.index);
      if (EXPLICIT_PRODUCT_EXPANSION_BEFORE_RE.test(before)) return true;
    }
    return false;
  });
}

function platformExpansionProfile(
  source: SourceGroundingInput,
): PlatformExpansionProfile | null {
  const evidence = sourceEvidence(source);
  const targets = expansionPhraseTargets(evidence);
  if (targets.length === 0) return null;
  const targetKeys = new Set(targets.map((target) => target.key));
  const previous = priorPlatforms(evidence).filter(
    (platform) => !targetKeys.has(platform.key),
  );
  if (
    previous.length === 0 &&
    !hasExplicitProductExpansionTarget(evidence, targets)
  ) {
    return null;
  }
  return {
    targets,
    priorPlatforms: previous,
  };
}

function hasGeneratedExpansionNearTarget(
  text: string,
  targets: readonly NamedAnchor[],
): boolean {
  return targets.some((target) => {
    const flags = target.generated.flags.includes("g")
      ? target.generated.flags
      : `${target.generated.flags}g`;
    const matcher = new RegExp(target.generated.source, flags);
    for (const match of text.matchAll(matcher)) {
      if (match.index === undefined) continue;
      const nearby = text.slice(
        Math.max(0, match.index - 64),
        Math.min(text.length, match.index + match[0].length + 64),
      );
      if (GENERATED_EXPANSION_RE.test(nearby)) return true;
    }
    return false;
  });
}

function platformExpansionConflict(
  profile: PlatformExpansionProfile,
  generatedText: string,
): boolean {
  const text = compact(generatedText);
  if (!text) return true;
  if (profile.targets.some((platform) => !platform.generated.test(text))) {
    return true;
  }
  if (hasGeneratedExpansionNearTarget(text, profile.targets)) return false;
  return !profile.priorPlatforms.some((platform) => platform.generated.test(text));
}

function issuesForGeneratedText(
  source: SourceGroundingInput,
  text: string | null | undefined,
  field: GroundingField,
): GroundingIssue[] {
  const value = compact(text);
  if (!value) return [];
  const issues: GroundingIssue[] = [];
  const commercial = commercialPlanProfile(source);
  if (commercial && commercialPlanConflict(commercial, value)) {
    issues.push({ code: "commercial-plan-conflict", field });
  }
  const expansion = platformExpansionProfile(source);
  if (expansion && platformExpansionConflict(expansion, value)) {
    issues.push({ code: "platform-expansion-conflict", field });
  }
  return issues;
}

export function findSummaryGroundingIssues(
  source: SourceGroundingInput,
  generated: GeneratedSummaryGroundingInput,
): GroundingIssue[] {
  const issues: GroundingIssue[] = [];
  const commercial = commercialPlanProfile(source);
  if (
    commercial &&
    explicitCommercialTitleConflict(commercial, source.title, generated.titleJa ?? "")
  ) {
    issues.push({ code: "commercial-plan-conflict", field: "titleJa" });
  }
  if (
    commercial &&
    explicitCommercialTitleConflict(commercial, source.title, generated.titleEn ?? "")
  ) {
    issues.push({ code: "commercial-plan-conflict", field: "titleEn" });
  }
  issues.push(
    ...issuesForGeneratedText(source, generated.summaryJa, "summaryJa"),
    ...issuesForGeneratedText(source, generated.summaryEn, "summaryEn"),
  );
  return issues;
}

export function findBodyGroundingIssues(
  source: SourceGroundingInput,
  generated: GeneratedBodyGroundingInput,
): GroundingIssue[] {
  return [
    ...issuesForGeneratedText(source, generated.bodyJa, "bodyJa"),
    ...issuesForGeneratedText(source, generated.bodyEn, "bodyEn"),
  ];
}

export function hasMaterialSummaryGroundingConflict(
  source: SourceGroundingInput,
  generated: GeneratedSummaryGroundingInput,
): boolean {
  return findSummaryGroundingIssues(source, generated).length > 0;
}

export function hasMaterialBodyGroundingConflict(
  source: SourceGroundingInput,
  generated: GeneratedBodyGroundingInput,
): boolean {
  return findBodyGroundingIssues(source, generated).length > 0;
}
