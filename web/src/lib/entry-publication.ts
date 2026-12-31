import {
  hasUsableSummaryForLanguage,
  isSyntheticFallbackTitle,
  type SummaryDisplayEntry,
} from "./summary-display.ts";

export interface PublicationEntry extends SummaryDisplayEntry {
  sourceType: "blog" | "release" | "changelog" | "paper" | "community";
  url: string;
}

const MUTABLE_GITHUB_RELEASE_ALIAS_RE =
  /\/releases\/tag\/(?:nightly|canary|snapshot|rolling|extension-(?:workflows|cli)|collab-(?:staging|production|prod))\/?$/i;

export function isDeterministicFallbackEntry(entry: PublicationEntry): boolean {
  return !(
    hasUsableSummaryForLanguage(entry, entry.summaryJa, "ja")
    || hasUsableSummaryForLanguage(entry, entry.summaryEn, "en")
    || hasUsableSummaryForLanguage(entry, entry.summaryJa, "en")
    || hasUsableSummaryForLanguage(entry, entry.summaryEn, "ja")
  );
}

export function isMutableReleaseAliasEntry(
  entry: Pick<PublicationEntry, "sourceType" | "url">,
): boolean {
  if (entry.sourceType !== "release" && entry.sourceType !== "changelog") return false;
  try {
    const parsed = new URL(entry.url);
    return parsed.hostname.toLowerCase() === "github.com"
      && MUTABLE_GITHUB_RELEASE_ALIAS_RE.test(parsed.pathname);
  } catch {
    return false;
  }
}

/** Decision-critical slots and public feeds require at least one usable AI summary. */
export function isPublishableEntry(entry: PublicationEntry): boolean {
  return !isMutableReleaseAliasEntry(entry)
    && !isDeterministicFallbackEntry(entry);
}

/**
 * Listing gate (docs/09-editorial-quality-plan.md 4.2 and 4.4): an entry is
 * shown in a listing, a feed or search only once it has a real AI summary and
 * a real explainer body. No expiry and no importance exception: an entry whose
 * summary or body never arrives is never listed.
 *
 * "Has a real summary" is isPublishableEntry. It must keep agreeing with the
 * summary queue's own predicate (needsSummaryGeneration,
 * harness/pipeline/summary-quality.ts) on pending boilerplate, empty text and
 * title echoes; tests/editorial-listing-gate.test.ts pins that agreement.
 *
 * `hasBody` is the caller's answer from hasRealBody (bodies.ts), or from
 * hasRenderableBody (body-quality.ts) where the files are read directly: this
 * module loads no data. It is a required named field so that a bare
 * `.filter(isListableEntry)` does not compile, and lists nothing if forced.
 *
 * The entry stays in data/index.json and keeps its /e/ page
 * (isDetailPageEntry): only listings withhold it.
 */
export function isListableEntry(
  entry: PublicationEntry,
  { hasBody }: { hasBody: boolean },
): boolean {
  return hasBody === true && isPublishableEntry(entry);
}

/**
 * The one exception to isListableEntry (docs/09-editorial-quality-plan.md
 * 4.4, owner's choice of 2026-12-31): the monthly archive pages list every
 * article with a real AI summary, with or without an explainer body. Bodies
 * of articles that left the live index are neither kept nor regenerated, so
 * the body condition would empty most past months.
 *
 * Only the monthly archive pages and their counts use this. Anything built
 * from the archive for another surface (search, feeds, sitemap entries) still
 * applies isListableEntry.
 */
export function isArchiveListableEntry(entry: PublicationEntry): boolean {
  return isPublishableEntry(entry);
}

/**
 * Entries that get an /e/[id]/ page: every listable entry, plus entries still
 * waiting for a summary that have a real title. A summary-pending page is
 * `noindex`, carries no ad and is not in the search index; it exists so a
 * direct or shared URL keeps working and fills in when the summary lands.
 */
export function isDetailPageEntry(entry: PublicationEntry): boolean {
  if (isMutableReleaseAliasEntry(entry)) return false;
  if (isPublishableEntry(entry)) return true;
  return (
    (!!(entry.titleEn ?? "").trim()
      && !isSyntheticFallbackTitle(entry, entry.titleEn))
    || (!!(entry.titleJa ?? "").trim()
      && !isSyntheticFallbackTitle(entry, entry.titleJa))
    || (!!(entry.title ?? "").trim()
      && !isSyntheticFallbackTitle(entry, entry.title))
  );
}
