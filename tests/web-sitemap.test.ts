import { readFileSync } from "node:fs";
import { XMLValidator } from "fast-xml-parser";
import { describe, expect, it } from "vitest";
import { EXPECTED_NOINDEX_PATHS } from "../web/scripts/validate-sitemap-dist.mjs";
import {
  ALL_ENTRIES,
  CATEGORY_META,
  SINGLETON_TAG_ENTRY_IDS,
  STATIC_TAG_PAGE_TAGS,
} from "../web/src/lib/data.ts";
import {
  ARCHIVE_MONTHS,
  ARCHIVE_WARM_ENTRIES,
} from "../web/src/lib/archive.ts";
import {
  collectAddressableDetailEntries,
  hasUsableDetailSummary,
  isAddressableDetailEntry,
} from "../web/src/lib/detail-addressability.ts";
import {
  DETAIL_PAGES_INDEXABLE,
  DETAIL_ROBOTS_NOINDEX,
  NON_INDEXABLE_SOURCE_TYPES,
  collectIndexableDetailEntries,
  detailRobotsContent,
  isIndexableDetailEntry,
  meetsDetailIndexCriteria,
} from "../web/src/lib/detail-indexability.ts";
import { hasRealBody } from "../web/src/lib/bodies.ts";
import { entryDestination } from "../web/src/lib/entry-destination.ts";
import {
  NOINDEX_PATHS,
  archiveMonthPath,
  categoryPath,
  detailPath,
  paginationPageNumbers,
  tagPath,
  timelinePagePath,
  totalPageCount,
} from "../web/src/lib/route-inventory.ts";
import { SITE_URL } from "../web/src/lib/site.ts";
import {
  SITEMAP_DOCUMENT,
  SITEMAP_MAX_BYTES,
  SITEMAP_MAX_URLS,
  SITEMAP_STATIC_PATHS,
  collectSitemapPaths,
  serializeSitemap,
} from "../web/src/lib/sitemap.ts";
import { GET as getRobots } from "../web/src/pages/robots.txt.ts";
import { GET as getSitemap } from "../web/src/pages/sitemap.xml.ts";

function canonical(path: string): string {
  return new URL(path, `${SITE_URL}/`).href;
}

/**
 * The two live entries the per-entry policy tests derive their cases from: one
 * that meets the index criteria (so it has a real body) and one addressable,
 * released entry without a body. They may come from any tier or lane; tests
 * copy them into the tier, lane or hold state under test instead of requiring
 * that combination to exist in the data being published. The only thing still
 * asked of the corpus is that it holds at least one of each at all, which
 * fails only when every body is gone or every entry has one.
 */
function policyProbes() {
  const details = [...ALL_ENTRIES, ...ARCHIVE_WARM_ENTRIES];
  const bodied = details.find((entry) => meetsDetailIndexCriteria(entry));
  const bodyless = details.find(
    (entry) =>
      isAddressableDetailEntry(entry)
      && entry.publicationHold !== true
      && !NON_INDEXABLE_SOURCE_TYPES.has(String(entry.sourceType))
      && !hasRealBody(entry),
  );
  expect(bodied, "corpus holds an entry that meets the index criteria").toBeTruthy();
  expect(bodyless, "corpus holds an addressable entry without a real body").toBeTruthy();
  return { bodied: bodied!, bodyless: bodyless! };
}

describe("sitemap", () => {
  it("shares a JSON-free detail addressability policy", () => {
    const entries = collectAddressableDetailEntries(
      [
        { id: "live-legacy", publicationHold: false },
        { id: "hot", archiveTier: "hot" as const, publicationHold: false },
        { id: "cold", archiveTier: "cold" as const, publicationHold: false },
      ],
      [
        { id: "warm", archiveTier: "warm" as const, publicationHold: false },
        { id: "dropped", archiveTier: "dropped" as const, publicationHold: false },
        { id: "hot", archiveTier: "warm" as const, publicationHold: false },
        { id: "queued", archiveTier: "warm" as const, publicationHold: true },
      ],
    );

    // "queued" (publicationHold) and "cold" keep their routes: the gate and
    // the tier now decide index/noindex (detail-indexability.ts), never route
    // existence, so a card title always lands in-site. Only "dropped"
    // (removed content) stays routeless.
    expect(entries.map((entry) => entry.id)).toEqual([
      "live-legacy",
      "hot",
      "cold",
      "warm",
      "queued",
    ]);
    expect(isAddressableDetailEntry({ id: "hot", archiveTier: "hot" })).toBe(true);
    expect(isAddressableDetailEntry({ id: "warm", archiveTier: "warm" })).toBe(true);
    expect(isAddressableDetailEntry({ id: "cold", archiveTier: "cold" })).toBe(true);
    expect(isAddressableDetailEntry({ id: "dropped", archiveTier: "dropped" })).toBe(false);
    expect(isIndexableDetailEntry({ id: "cold", archiveTier: "cold" })).toBe(false);
  });

  it("summary-pending entries get a detail route that is never indexable (thin-page guard)", () => {
    const pendingPlaceholder = {
      id: "pending",
      archiveTier: "hot" as const,
      source: "cline-releases",
      title: "Cline Desktop v0.0.17",
      titleEn: "Cline Desktop v0.0.17",
      titleJa: "",
      summaryJa:
        "このエントリは cline-releases から収集した cline 領域の最新アップデートです。原題:「Cline Desktop v0.0.17」。AI による日本語要約は次回以降の Worker run で生成されます。",
      summaryEn: "cline update from Cline Releases. AI summary not yet available; a future Worker run will refresh this entry.",
    };
    const summarized = {
      ...pendingPlaceholder,
      id: "summarized",
      summaryJa: "Cline Desktop v0.0.17 は Customize ハブを統合し、カタログ導入直後の拡張が一覧に反映されるようになりました。",
      summaryEn: "Cline Desktop v0.0.17 unifies the Customize hub so catalog installs appear immediately.",
    };
    const emptySummaries = {
      ...pendingPlaceholder,
      id: "empty",
      summaryJa: "",
      summaryEn: "",
    };

    const enOnly = {
      ...emptySummaries,
      id: "en-only",
      summaryEn: "Adds a new MCP tool-call inspector to the desktop client.",
    };

    // The route exists for all of them, so a card never leaves the site
    // (2026-12-25: pending cards used to open the original source).
    for (const entry of [pendingPlaceholder, emptySummaries, summarized, enOnly]) {
      expect(isAddressableDetailEntry(entry)).toBe(true);
      expect(entryDestination(entry)).toEqual({
        href: `/e/${entry.id}/`,
        external: false,
      });
    }
    // Removed content still has no route and links out.
    expect(entryDestination({ ...summarized, archiveTier: "dropped" }).external).toBe(true);

    // The thin-page guard lives in the indexing decision: what counts as a
    // real summary is unchanged, and a pending page never meets the index
    // criteria or carries an indexable robots directive.
    expect(hasUsableDetailSummary(pendingPlaceholder)).toBe(false);
    expect(hasUsableDetailSummary(emptySummaries)).toBe(false);
    expect(hasUsableDetailSummary(summarized)).toBe(true);
    // Cross-language fallback still counts: an EN-only real summary is substance.
    expect(hasUsableDetailSummary(enOnly)).toBe(true);
    for (const entry of [pendingPlaceholder, emptySummaries]) {
      expect(meetsDetailIndexCriteria({ ...entry, publicationHold: false })).toBe(false);
      expect(detailRobotsContent({ ...entry, publicationHold: false })).toBe(DETAIL_ROBOTS_NOINDEX);
    }
  });

  it("no summary-pending entry in the built corpus is indexable", () => {
    const routed = collectAddressableDetailEntries(ALL_ENTRIES, ARCHIVE_WARM_ENTRIES);
    const pending = routed.filter((entry) => !hasUsableDetailSummary(entry));
    for (const entry of pending) {
      expect(meetsDetailIndexCriteria(entry), entry.id).toBe(false);
      expect(entryDestination(entry).external, entry.id).toBe(false);
    }
    // Every listed (non-dropped) entry has a route, pending or not.
    const routedIds = new Set(routed.map((entry) => entry.id));
    for (const entry of ALL_ENTRIES) {
      if (entry.archiveTier === "dropped") continue;
      expect(routedIds.has(entry.id), entry.id).toBe(true);
    }
  });

  it("shares destination and pagination builders at their boundary conditions", () => {
    expect(entryDestination({
      id: "warm",
      url: "https://example.com/warm",
      archiveTier: "warm",
    })).toEqual({
      href: "/e/warm/",
      external: false,
    });
    // Cold rows keep an in-site (noindex) route; only "dropped" — removed
    // content — still sends the card to the source.
    expect(entryDestination({
      id: "cold",
      url: "https://example.com/cold",
      archiveTier: "cold",
    })).toEqual({
      href: "/e/cold/",
      external: false,
    });
    expect(entryDestination({
      id: "gone",
      url: "https://example.com/gone",
      archiveTier: "dropped",
    })).toEqual({
      href: "https://example.com/gone",
      external: true,
      target: "_blank",
      rel: "noopener noreferrer nofollow",
    });
    expect(totalPageCount(0, 20)).toBe(1);
    expect(paginationPageNumbers(20, 20)).toEqual([]);
    expect(paginationPageNumbers(21, 20)).toEqual([2]);
    expect(paginationPageNumbers(41, 20)).toEqual([2, 3]);
    expect(timelinePagePath(2)).toBe("/page/2/");
    expect(categoryPath("ai", 3)).toBe("/c/ai/page/3/");
    expect(tagPath("C++", 2)).toBe("/t/C%2B%2B/page/2/");
  });

  it("publishes well-formed, unique canonical URLs within protocol limits", async () => {
    const response = (await getSitemap({} as never)) as Response;
    const xml = await response.text();

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("application/xml");
    expect(XMLValidator.validate(xml)).toBe(true);
    expect(xml).toBe(SITEMAP_DOCUMENT.xml);
    expect(SITEMAP_DOCUMENT.urlCount).toBe(new Set(SITEMAP_DOCUMENT.urls).size);
    expect(SITEMAP_DOCUMENT.urlCount).toBeLessThanOrEqual(SITEMAP_MAX_URLS);
    expect(SITEMAP_MAX_BYTES).toBe(50_000_000);
    expect(SITEMAP_DOCUMENT.byteLength).toBeLessThanOrEqual(SITEMAP_MAX_BYTES);
    expect(SITEMAP_DOCUMENT.byteLength).toBe(new TextEncoder().encode(xml).byteLength);
    expect(xml).not.toContain("<lastmod>");

    for (const value of SITEMAP_DOCUMENT.urls) {
      const url = new URL(value);
      expect(url.origin).toBe(SITE_URL);
      expect(url.search).toBe("");
      expect(url.hash).toBe("");
    }
  });

  it("covers generated route families without redirect, recovery, or cold details", () => {
    const urls = new Set(SITEMAP_DOCUMENT.urls);

    for (const path of SITEMAP_STATIC_PATHS) expect(urls.has(canonical(path))).toBe(true);
    for (const category of CATEGORY_META) {
      expect(urls.has(canonical(categoryPath(category.slug)))).toBe(true);
    }
    for (const tag of STATIC_TAG_PAGE_TAGS) {
      expect(urls.has(canonical(tagPath(tag)))).toBe(true);
    }
    for (const month of ARCHIVE_MONTHS) {
      expect(urls.has(canonical(archiveMonthPath(month)))).toBe(true);
    }

    // Addressable (route generated, reachable) and indexable (sitemap +
    // "index, follow") are separate decisions since the body-less detail
    // pages became noindex. The sitemap lists only the indexable subset.
    const expectedDetailUrls = new Set<string>();
    for (const entry of [...ALL_ENTRIES, ...ARCHIVE_WARM_ENTRIES]) {
      if (!isIndexableDetailEntry(entry)) continue;
      expectedDetailUrls.add(canonical(detailPath(entry.id)));
    }
    const actualDetailUrls = new Set(
      SITEMAP_DOCUMENT.urls.filter((url) => new URL(url).pathname.startsWith("/e/")),
    );
    expect(actualDetailUrls).toEqual(expectedDetailUrls);

    for (const tag of Object.keys(SINGLETON_TAG_ENTRY_IDS)) {
      expect(urls.has(canonical(tagPath(tag)))).toBe(false);
    }
    expect(urls.has(canonical("/sources/"))).toBe(false);
    expect(urls.has(canonical("/sample/article/"))).toBe(false);
    expect(collectSitemapPaths().some((path) => path.includes("?"))).toBe(false);
  });

  it("keeps both noindex route lists identical and out of the sitemap", () => {
    // validate-sitemap-dist.mjs cannot import route-inventory.ts, so the list
    // exists twice. Drift would otherwise surface only in the web build, or
    // not at all.
    expect([...EXPECTED_NOINDEX_PATHS].sort()).toEqual([...NOINDEX_PATHS].sort());
    expect(NOINDEX_PATHS).toContain("/digest/");

    const urls = new Set(SITEMAP_DOCUMENT.urls);
    for (const path of NOINDEX_PATHS) {
      expect(urls.has(canonical(path)), `${path} stays out of the sitemap`).toBe(false);
      expect(SITEMAP_STATIC_PATHS).not.toContain(path);
    }
  });

  it("keeps every detail page out of the sitemap while the site-wide switch is off", () => {
    // AdSense remediation: every detail page is machine-written (LLM summary
    // and explainer from a short excerpt, not fact-checked), so none is
    // offered for indexing until reviewed content exists
    // (detail-index-policy.ts DETAIL_PAGES_INDEXABLE). Guard that the switch
    // is really off and that it really empties the detail half of the
    // sitemap, including entries that clear every per-entry criterion.
    expect(DETAIL_PAGES_INDEXABLE).toBe(false);

    const addressable = collectAddressableDetailEntries(ALL_ENTRIES, ARCHIVE_WARM_ENTRIES);
    const wouldBeIndexable = addressable.filter((entry) => meetsDetailIndexCriteria(entry));
    expect(
      wouldBeIndexable.length,
      "switch is load-bearing: some entries clear the per-entry criteria",
    ).toBeGreaterThan(0);

    expect(collectIndexableDetailEntries(ALL_ENTRIES, ARCHIVE_WARM_ENTRIES)).toHaveLength(0);
    const sitemapDetailCount = SITEMAP_DOCUMENT.urls.filter((url) =>
      new URL(url).pathname.startsWith("/e/"),
    ).length;
    expect(sitemapDetailCount).toBe(0);

    for (const entry of addressable) {
      expect(isIndexableDetailEntry(entry)).toBe(false);
      expect(detailRobotsContent(entry)).toBe(DETAIL_ROBOTS_NOINDEX);
      // De-indexing must never 404: the route stays generated.
      expect(isAddressableDetailEntry(entry)).toBe(true);
    }

    // The operator's own pages stay indexable.
    const urls = new Set(SITEMAP_DOCUMENT.urls);
    for (const path of ["/about/", "/editorial-policy/", "/glossary/", "/privacy/", "/contact/"]) {
      expect(urls.has(canonical(path)), `${path} stays in the sitemap`).toBe(true);
    }
  });

  it("per-entry criteria still exclude cold and body-less details and keep bodied hot and warm ones", () => {
    // This suite also runs inside every Publisher full reconcile, against the
    // data that run is about to publish (.github/workflows/publisher.yml). How
    // many entries sit in each tier with or without a body moves hour to hour:
    // only 0-1 hot entries qualified from late November 2026 on, and requiring
    // one stopped publishing for about ten hours on 2026-11-30. The policy is
    // per entry, so the tier cases are re-tiered copies of the two
    // policyProbes() entries; nothing here depends on the live tier mix.
    const { bodied, bodyless } = policyProbes();

    expect(meetsDetailIndexCriteria({ ...bodied, archiveTier: "hot" })).toBe(true);
    expect(meetsDetailIndexCriteria({ ...bodied, archiveTier: "warm" })).toBe(true);
    expect(meetsDetailIndexCriteria({ ...bodied, archiveTier: "cold" })).toBe(false);
    expect(meetsDetailIndexCriteria({ ...bodied, archiveTier: "dropped" })).toBe(false);
    expect(meetsDetailIndexCriteria({ ...bodied, publicationHold: true })).toBe(false);
    expect(meetsDetailIndexCriteria({ ...bodyless, archiveTier: "hot" })).toBe(false);
    expect(meetsDetailIndexCriteria({ ...bodyless, archiveTier: "warm" })).toBe(false);

    // Universal over whatever the corpus holds; an empty cold tier is fine.
    for (const entry of ALL_ENTRIES) {
      if (entry.archiveTier !== "cold") continue;
      expect(meetsDetailIndexCriteria(entry)).toBe(false);
    }
  });

  it("per-entry criteria require a real body and allow only the declared exclusion reasons", () => {
    const addressable = collectAddressableDetailEntries(ALL_ENTRIES, ARCHIVE_WARM_ENTRIES);
    const qualifying = addressable.filter((entry) => meetsDetailIndexCriteria(entry));
    const notQualifying = addressable.filter((entry) => !meetsDetailIndexCriteria(entry));

    expect(qualifying.length, "fixture has qualifying details").toBeGreaterThan(0);
    expect(notQualifying.length, "fixture has non-qualifying details").toBeGreaterThan(0);

    for (const entry of qualifying) {
      expect(hasRealBody(entry)).toBe(true);
      expect(NON_INDEXABLE_SOURCE_TYPES.has(String(entry.sourceType))).toBe(false);
    }
    for (const entry of notQualifying) {
      // Exactly four per-entry reasons are allowed (meetsDetailIndexCriteria,
      // in the order it applies them): a publication-gate hold, a cold or
      // dropped archive tier, an excluded lane, or no real body yet. Anything
      // else means the gate grew a rule nobody declared.
      const excludedLane = NON_INDEXABLE_SOURCE_TYPES.has(String(entry.sourceType));
      const decayedTier = entry.archiveTier === "cold" || entry.archiveTier === "dropped";
      expect(
        !hasRealBody(entry) || excludedLane || entry.publicationHold === true || decayedTier,
        `${entry.id} is non-qualifying for an undeclared reason`,
      ).toBe(true);
    }
  });

  it("keeps release/changelog details out of the index even when they have a body", () => {
    // The version-note lane is where every near-duplicate cluster lives (18x
    // "Zed Editor v1.17.2", 16x "Ollama v0.33.0", ...), so it is excluded by
    // sourceType rather than by any body-quality heuristic. Guard both halves:
    // the lane never reaches the sitemap, and the exclusion is doing real work
    // on the actual corpus rather than passing vacuously.
    const urls = new Set(SITEMAP_DOCUMENT.urls);
    const addressable = collectAddressableDetailEntries(ALL_ENTRIES, ARCHIVE_WARM_ENTRIES);
    const releaseLane = addressable.filter((entry) =>
      NON_INDEXABLE_SOURCE_TYPES.has(String(entry.sourceType)),
    );

    // Load-bearing check on a re-laned copy of an entry that does qualify, so
    // it holds whether or not the corpus currently carries a bodied release
    // entry (that count is a property of the data, not of the rule).
    const { bodied } = policyProbes();
    expect(NON_INDEXABLE_SOURCE_TYPES.size).toBeGreaterThan(0);
    for (const sourceType of NON_INDEXABLE_SOURCE_TYPES) {
      const reLaned = { ...bodied, sourceType };
      expect(hasRealBody(reLaned), `${sourceType} copy keeps its real body`).toBe(true);
      expect(meetsDetailIndexCriteria(reLaned), `${sourceType} lane is excluded`).toBe(false);
      // The route itself must stay reachable -- de-indexing must never 404.
      expect(isAddressableDetailEntry(reLaned)).toBe(true);
    }

    for (const entry of releaseLane) {
      expect(meetsDetailIndexCriteria(entry)).toBe(false);
      expect(isIndexableDetailEntry(entry)).toBe(false);
      expect(detailRobotsContent(entry)).toBe(DETAIL_ROBOTS_NOINDEX);
      expect(urls.has(canonical(detailPath(entry.id)))).toBe(false);
      expect(isAddressableDetailEntry(entry)).toBe(true);
    }
  });

  it("treats a missing sourceType as indexable so the gate cannot empty the sitemap", () => {
    // Fail-open on the descriptive field is deliberate (see the module doc):
    // a caller forgetting to thread sourceType must not silently de-index the
    // whole site. The corpus-level tests above are what catch a real gap.
    // The probe qualifies, so it is bodied, released and outside the excluded
    // lane: exactly what the missing-sourceType fail-open path needs.
    const { bodied } = policyProbes();
    const { sourceType: _dropped, ...withoutSourceType } = bodied as Record<string, unknown>;
    expect(meetsDetailIndexCriteria(withoutSourceType as never)).toBe(true);
  });

  it("emits the shared robots directive from the detail template", () => {
    // The route stays generated for every addressable entry (no inbound link
    // may 404); only the robots directive and the sitemap narrow. Pin both
    // halves at the source level so neither can silently drift.
    const detailSource = readFileSync(
      new URL("../web/src/pages/e/[id].astro", import.meta.url),
      "utf8",
    );
    expect(detailSource).toContain("const robotsContent = detailRobotsContent(entry);");
    expect(detailSource).toContain('<meta name="robots" content={robotsContent} />');
    expect(detailSource).toContain("collectAddressableDetailEntries(");
  });

  it("escapes XML, removes duplicates, and fails closed on invalid or oversized output", () => {
    const escaped = serializeSitemap(["/r&d/", "/r&d/"]);
    expect(escaped.urlCount).toBe(1);
    expect(escaped.xml).toContain(`<loc>${SITE_URL}/r&amp;d/</loc>`);

    expect(() => serializeSitemap(["https://example.com/"])).toThrow(/root-relative/);
    expect(() => serializeSitemap(["//example.com/"])).toThrow(/root-relative/);
    expect(() => serializeSitemap(["/search/?q=agent"])).toThrow(/query-free/);
    expect(() => serializeSitemap(["/", "/about/"], { maxUrls: 1 })).toThrow(
      /URL limit exceeded/,
    );
    expect(() => serializeSitemap(["/"], { maxBytes: 10 })).toThrow(
      /byte limit exceeded/,
    );
  });

  it("advertises the canonical sitemap from robots.txt", async () => {
    const response = (await getRobots({} as never)) as Response;
    const body = await response.text();

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/plain");
    expect(body).toContain("User-agent: *");
    expect(body).toContain("Allow: /");
    expect(body).toContain(`Sitemap: ${SITE_URL}/sitemap.xml`);
    expect(body).not.toContain("ads.txt");
  });
});
