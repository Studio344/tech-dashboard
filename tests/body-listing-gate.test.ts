/**
 * The body condition of the listing gate (docs/09-editorial-quality-plan.md
 * 4.4), on the committed data: an article without an explainer body is on no
 * listing, feed or search payload, and every URL that worked before still
 * leads somewhere. tests/editorial-listing-gate.test.ts covers the same rules
 * with fixed fixtures; tests/e2e/editorial-listing-gate.spec.ts covers the
 * built files.
 *
 * Premise, stated in the first test: the snapshot holds articles on both sides
 * of the gate. Without them the other tests would pass on nothing.
 */
import { describe, expect, it } from "vitest";
import {
  ARCHIVE_BY_MONTH,
  ARCHIVE_MONTHS,
  ARCHIVE_ROUTE_MONTHS,
  ARCHIVE_WARM_ENTRIES,
} from "../web/src/lib/archive.ts";
import { hasRealBody } from "../web/src/lib/bodies.ts";
import { COLD_ANCHOR_SHARDS } from "../web/src/lib/cold-anchor-shards.ts";
import { COLD_ARCHIVE_SEARCH_RECORDS } from "../web/src/lib/cold-archive-search.ts";
import {
  ALL_ENTRIES,
  DETAIL_PAGE_ENTRIES,
  KNOWLEDGE_ENTRIES,
  PUBLISHABLE_ENTRIES,
  isInLiveIndex,
  isPublishableEntry,
} from "../web/src/lib/data.ts";
import { collectAddressableDetailEntries } from "../web/src/lib/detail-addressability.ts";
import { MAJOR_UPDATE_STATE } from "../web/src/lib/major-update-data.ts";
import { collectSitemapPaths } from "../web/src/lib/sitemap.ts";
import { SINGLETON_INDEXED_TAG_ENTRY_IDS } from "../web/src/lib/tag-recovery.ts";
import { GET as getFeed } from "../web/src/pages/feed.json.ts";
import { GET as getMajorRss } from "../web/src/pages/rss/major.xml.ts";
import { GET as getRss } from "../web/src/pages/rss.xml.ts";

type Route = (context: never) => Response | Promise<Response>;
const textOf = async (route: unknown): Promise<string> =>
  (await (route as Route)({} as never)).text();

const pages = collectAddressableDetailEntries(DETAIL_PAGE_ENTRIES, ARCHIVE_WARM_ENTRIES);
/** Summarized articles in the live index that have a page and no body. */
const bodyless = DETAIL_PAGE_ENTRIES.filter((entry) => isPublishableEntry(entry) && !hasRealBody(entry));
const bodylessIds = new Set(bodyless.map((entry) => entry.id));

describe("live listings", () => {
  it("has articles on both sides of the gate in this snapshot", () => {
    expect(bodyless.length).toBeGreaterThan(0);
    expect(ALL_ENTRIES.length).toBeGreaterThan(0);
  });

  it("lists every article with a summary and a body, and no other", () => {
    const expected = DETAIL_PAGE_ENTRIES
      .filter((entry) => isPublishableEntry(entry) && hasRealBody(entry))
      .map((entry) => entry.id);
    expect(ALL_ENTRIES.map((entry) => entry.id)).toEqual(expected);
    expect(PUBLISHABLE_ENTRIES.map((entry) => entry.id)).toEqual(expected);
    expect(KNOWLEDGE_ENTRIES.every(hasRealBody)).toBe(true);
  });

  it("keeps the page of a withheld article, and still knows it is in the live index", () => {
    const routed = new Set(pages.map((entry) => entry.id));
    for (const entry of bodyless) {
      if (entry.archiveTier === "dropped") continue;
      expect(routed.has(entry.id), entry.id).toBe(true);
      // The page's "waiting for its explainer" note depends on this answer.
      expect(isInLiveIndex(entry.id), entry.id).toBe(true);
    }
    expect(isInLiveIndex("0000000000000000")).toBe(false);
  });
});

describe("feeds", () => {
  it("carry no article without a body, and do carry the newest one with a body", async () => {
    const newest = ALL_ENTRIES[0]!;
    for (const route of [getFeed, getRss]) {
      const text = await textOf(route);
      expect(text).toContain(newest.id);
      expect([...bodylessIds].filter((id) => text.includes(id))).toEqual([]);
    }
  });

  it("major RSS leaves out events whose article is not listed, and keeps the others", async () => {
    const listed = new Set([
      ...ALL_ENTRIES.map((entry) => entry.id),
      ...ARCHIVE_WARM_ENTRIES.filter(hasRealBody).map((entry) => entry.id),
    ]);
    const events = MAJOR_UPDATE_STATE.months.flatMap((month) => month.events);
    const kept = events.filter((event) => listed.has(event.id));
    expect(kept.length).toBeGreaterThan(0);
    const xml = await textOf(getMajorRss);
    expect(xml).toContain(kept.at(-1)!.siteUrl);
    expect([...bodylessIds].filter((id) => xml.includes(id))).toEqual([]);
  });
});

describe("archive", () => {
  const months = Object.entries(ARCHIVE_BY_MONTH);

  it("monthly lists hold every article with a body and none without", () => {
    for (const [month, file] of months) {
      expect(file.entries.map((entry) => entry.id), month)
        .toEqual(file.retainedEntries.filter(hasRealBody).map((entry) => entry.id));
      expect(file.count, month).toBe(file.entries.length);
    }
  });

  it("keeps the page of a month that lists nothing, out of the navigation and the sitemap", () => {
    expect([...ARCHIVE_ROUTE_MONTHS].sort())
      .toEqual(months.filter(([, file]) => file.retainedEntries.length > 0).map(([month]) => month).sort());
    const sitemap = collectSitemapPaths();
    for (const month of ARCHIVE_ROUTE_MONTHS) {
      const lists = ARCHIVE_BY_MONTH[month]!.count > 0;
      expect(ARCHIVE_MONTHS.includes(month), month).toBe(lists);
      expect(sitemap.some((path) => path.includes(`/archive/${month}`)), month).toBe(lists);
    }
  });

  it("keeps the page of every summarized warm article", () => {
    const routed = new Set(pages.map((entry) => entry.id));
    for (const [, file] of months) {
      for (const entry of file.retainedEntries) {
        if (entry.archiveTier === "warm") expect(routed.has(entry.id), entry.id).toBe(true);
      }
    }
  });

  it("search finds only cold articles with a body, while the old URLs of the others still redirect", () => {
    const cold = months.flatMap(([month, file]) =>
      file.retainedEntries.filter((entry) => entry.archiveTier === "cold").map((entry) => ({ month, entry })));
    expect(COLD_ARCHIVE_SEARCH_RECORDS.map((record) => record.entryId).sort())
      .toEqual(cold.filter(({ entry }) => hasRealBody(entry)).map(({ entry }) => entry.id).sort());

    const routed = new Set(pages.map((entry) => entry.id));
    const withheld = cold.filter(({ entry }) =>
      !hasRealBody(entry) && !routed.has(entry.id) && /^[0-9a-f]{16}$/.test(entry.id));
    expect(withheld.length).toBeGreaterThan(0);
    for (const { month, entry } of withheld) {
      // No card to point at, so the month page itself, without an anchor.
      expect(COLD_ANCHOR_SHARDS[entry.id[0]!]![entry.id], entry.id).toMatch(/^\d{4}-\d{2}(?:#[0-9a-f]{16})?$/);
      expect(ARCHIVE_ROUTE_MONTHS, entry.id).toContain(month);
    }
  });

  it("a tag that leads straight to one article never leads to one without a body", () => {
    const byId = new Map(pages.map((entry) => [entry.id, entry]));
    const targets = Object.values(SINGLETON_INDEXED_TAG_ENTRY_IDS);
    expect(targets.length).toBeGreaterThan(0);
    for (const id of new Set(targets)) expect(hasRealBody(byId.get(id)!), id).toBe(true);
  });
});
