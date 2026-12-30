/**
 * Pure body-quality policy for the web build. This module deliberately imports
 * no data artifact (mirroring detail-addressability.ts) so route policy, unit
 * tests, and the Playwright publisher spec can all apply the identical
 * predicate without loading the multi-megabyte data/bodies.json.
 *
 * Scope note: worker/src/bodies-file.ts, worker/src/body-generate.ts and
 * worker/src/prompt.ts keep their own copies of the same needles because the
 * Cloudflare Worker bundles from a separate package and tsconfig and must not
 * import web/src. Any change to the needles below has to be mirrored there.
 */
import { hasMeaningfulSourceSnippet, type SourceSnippetInput } from "./source-snippet.ts";

export interface BodyTextRecord {
  bodyJa?: string;
  bodyEn?: string;
}

/**
 * Legacy deterministic filler produced before real body generation existed. It
 * paraphrases the summary and collection metadata rather than the article, so
 * it must never count as long-form content.
 */
const FALLBACK_BODY_EN_NEEDLE = "completed from the existing summary and collection metadata";
const FALLBACK_BODY_JA_NEEDLE = "元記事の要約と収集時のメタデータから";

export function isFillerBodyRecord(record: BodyTextRecord): boolean {
  return (
    (record.bodyEn ?? "").includes(FALLBACK_BODY_EN_NEEDLE) ||
    (record.bodyJa ?? "").includes(FALLBACK_BODY_JA_NEEDLE)
  );
}

/**
 * True when a body text ends like a finished sentence rather than a mid-token
 * cut (max_tokens exhaustion in the old generator config). MIRROR of
 * looksCompleteBodyText in worker/src/bodies-file.ts — this module must stay
 * free of worker imports; the mirror test pins both copies to the same
 * verdicts. A truncated language makes the whole record non-real, so the page
 * degrades to noindex/summary-only and the pipeline regenerates it.
 */
export function looksCompleteBodyText(value: string, lang: "ja" | "en"): boolean {
  const trimmed = (value ?? "").trim();
  if (!trimmed) return true;
  return lang === "ja"
    ? /[。！？…」』）)】.!?"']$/.test(trimmed)
    : /[.!?…"')\]]$/.test(trimmed);
}

/** True when the record carries renderable long-form prose in at least one language. */
export function isRealBodyRecord(
  record: BodyTextRecord | null | undefined,
): boolean {
  if (!record) return false;
  const ja = (record.bodyJa ?? "").trim();
  const en = (record.bodyEn ?? "").trim();
  if (!ja && !en) return false;
  if (!looksCompleteBodyText(ja, "ja") || !looksCompleteBodyText(en, "en")) return false;
  return !isFillerBodyRecord(record);
}

/**
 * True when `record` is a body the site may show for `entry`: real prose, and
 * a source text that can support it. The one decision behind the article page
 * and the listing gate (bodies.ts adds the display switch of the feature
 * format on top); scripts and e2e specs that read the files themselves use it
 * instead of repeating the two conditions.
 */
export function hasRenderableBody(
  entry: SourceSnippetInput,
  record: BodyTextRecord | null | undefined,
): boolean {
  return isRealBodyRecord(record) && hasMeaningfulSourceSnippet(entry);
}
