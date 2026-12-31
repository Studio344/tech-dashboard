/**
 * What a live Knowledge exclusion (issue #237) must keep on the site, shared by
 * tests/knowledge-eligibility-artifacts.test.ts (stored data) and
 * tests/knowledge-exclusion-gate.test.ts (fixed fixtures), so the fixtures
 * exercise the very check that runs on each day's data.
 *
 * The listing gate (isListableEntry, docs/09-editorial-quality-plan.md 4.4)
 * splits the population:
 *  - past the gate (real AI summary AND real explainer body): the entry must be
 *    on every non-Knowledge surface;
 *  - held by the gate (e.g. collected minutes ago): it must be on no listing,
 *    and must still keep its page, archive record, tier and source metadata.
 * Being excluded from Knowledge never explains a missing surface; only the gate
 * does.
 */
import { ARCHIVE_WARM_ENTRIES } from "../web/src/lib/archive.ts";
import { hasRealBody } from "../web/src/lib/bodies.ts";
import {
  ALL_ENTRIES,
  ARXIV_ENTRIES,
  DETAIL_PAGE_ENTRIES,
  KNOWLEDGE_ENTRIES,
  MAIN_TIMELINE_ENTRIES,
  entriesFor,
  entriesForTagPage,
  isArxivEntry,
  isListableEntry,
  type NormalizedEntry,
} from "../web/src/lib/data.ts";
import {
  collectAddressableDetailEntries,
  isAddressableDetailEntry,
} from "../web/src/lib/detail-addressability.ts";
import { entryDestination } from "../web/src/lib/entry-destination.ts";
import { detailPath } from "../web/src/lib/route-inventory.ts";
import { SOURCE_META, canonicalSourceUrl } from "../web/src/lib/source-meta.ts";
import { normalizeTagKey } from "../web/src/lib/tag-normalize.ts";

/**
 * The routes pages/e/[id].astro builds. The input is DETAIL_PAGE_ENTRIES, not
 * the listing set: an entry held by the listing gate still has its page.
 */
const DETAIL_ROUTE_IDS = new Set(
  collectAddressableDetailEntries(DETAIL_PAGE_ENTRIES, ARCHIVE_WARM_ENTRIES).map((entry) => entry.id),
);

/** True when the entry has cleared the listing gate: a real summary and a real body. */
export function isPastListingGate(entry: NormalizedEntry): boolean {
  return isListableEntry(entry, { hasBody: hasRealBody(entry) });
}

/**
 * Returns every violated guarantee, so a failure names both the entry and what
 * went missing (or leaked). Empty means the entry is where it should be.
 */
export function liveSurfaceViolations(
  entry: NormalizedEntry,
  archivedIds: { has(id: string): boolean },
): string[] {
  const holdsId = (candidate: { id: string }): boolean => candidate.id === entry.id;
  const arxiv = isArxivEntry(entry);
  const lane = arxiv ? ARXIV_ENTRIES : MAIN_TIMELINE_ENTRIES;
  const violations: string[] = [];

  const listings: Array<[surface: string, listed: boolean]> = [
    ["listing / search corpus", ALL_ENTRIES.some(holdsId)],
    [arxiv ? "Research lane" : "Timeline", lane.some(holdsId)],
  ];
  if (!arxiv) {
    listings.push([`category page ${entry.category}`, entriesFor(entry.category).some(holdsId)]);
  }
  for (const tag of entry.tags) {
    // Tag listings are keyed by the normalized tag; a tag that normalizes away
    // never had a listing to lose.
    if (!normalizeTagKey(tag)) continue;
    listings.push([`tag listing ${tag}`, entriesForTagPage(tag).some(holdsId)]);
  }
  const pastGate = isPastListingGate(entry);
  for (const [surface, listed] of listings) {
    if (pastGate && !listed) violations.push(surface);
    if (!pastGate && listed) violations.push(`(held by the listing gate but on ${surface})`);
  }

  // Everything below holds on both sides of the listing gate. The publication
  // gate decides index/noindex and sitemap membership (detail-indexability.ts),
  // never route existence, so a card title or a shared URL always lands on the
  // in-site page. Only dropped entries link out to the source.
  const destination = entryDestination(entry);
  if (isAddressableDetailEntry(entry)) {
    if (!DETAIL_ROUTE_IDS.has(entry.id)) violations.push("detail route");
    if (destination.external || destination.href !== detailPath(entry.id)) {
      violations.push(`in-site canonical URL (got ${destination.href})`);
    }
  } else if (!destination.external || destination.href !== canonicalSourceUrl(entry.url)) {
    violations.push(`source URL of a dropped entry (got ${destination.href})`);
  }
  // Evergreen never decays past warm (harness/half-life.ts decideTier); a
  // colder tier would demote the page to noindex (detail-indexability.ts).
  if (entry.archiveTier !== "hot" && entry.archiveTier !== "warm") {
    violations.push(`evergreen archive tier (got ${String(entry.archiveTier)})`);
  }
  if (!archivedIds.has(entry.id)) violations.push("monthly archive record");
  if (!SOURCE_META.some((source) => source.id === entry.source)) violations.push("source metadata");
  if (pastGate) {
    if (!entry.summaryJa.trim()) violations.push("Japanese summary");
    if (!entry.summaryEn.trim()) violations.push("English summary");
  }
  if (KNOWLEDGE_ENTRIES.some(holdsId)) violations.push("(leaked INTO the Knowledge lane)");
  return violations;
}
