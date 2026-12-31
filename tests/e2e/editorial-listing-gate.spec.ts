/**
 * The listing gate of the editorial quality plan
 * (docs/09-editorial-quality-plan.md 4.2 and 4.4), checked on the built site:
 * an entry without a real AI summary, or without an explainer body, is on no
 * listing, feed or search index, and its own /e/ page still opens. The one
 * exception is the monthly archive pages, which list every summarized article
 * with or without a body (isArchiveListableEntry, owner's choice of
 * 2026-12-31); their cards without a body stay out of the search index.
 *
 * The built files are read directly so every surface is covered, including
 * ones added later. A snapshot where every entry has a summary (or a body) is
 * a valid state: the checks that need a held entry skip there, and
 * tests/editorial-listing-gate.test.ts keeps the same rules covered with fixed
 * fixtures.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { gunzipSync } from "node:zlib";
import { expect, test } from "./hermetic-test.ts";
import { isListedEntry } from "./detail-route-fixture.ts";
import { CATEGORY_META } from "../../web/src/lib/category-meta.ts";
import {
  isArchiveListableEntry,
  isDetailPageEntry,
  isPublishableEntry,
  type PublicationEntry,
} from "../../web/src/lib/entry-publication.ts";
import { isAddressableDetailEntry } from "../../web/src/lib/detail-addressability.ts";
import { isArxivEntry } from "../../web/src/lib/research-lane.ts";

interface GateFixture extends PublicationEntry {
  id: string;
  category: string;
  contentSnippet?: string;
  archiveTier?: "hot" | "warm" | "cold" | "dropped";
}

const DIST = path.resolve("web/dist");
const readEntries = (file: string): GateFixture[] =>
  (JSON.parse(readFileSync(file, "utf8")) as { entries: GateFixture[] }).entries;

const entries = readEntries("data/index.json");
/** In the index, on no listing, and with a page of their own. */
const heldEntries = entries.filter(
  (entry) => !isListedEntry(entry) && isDetailPageEntry(entry) && isAddressableDetailEntry(entry),
);
/** Held because the summary is missing; the others only miss the body. */
const summaryPending = heldEntries.filter((entry) => !isPublishableEntry(entry));
const bodyless = heldEntries.filter((entry) => isPublishableEntry(entry));
const listedEntries = entries.filter(isListedEntry);
const heldIds = new Set(heldEntries.map((entry) => entry.id));

const liveIds = new Set(entries.map((entry) => entry.id));
const archiveMonths = readdirSync("data/archive")
  .filter((name) => /^\d{4}-\d{2}\.json$/.test(name))
  .map((name) => ({ month: name.slice(0, 7), entries: readEntries(`data/archive/${name}`) }));
/** The archive rows a monthly page could list: summarized, and not in the live index. */
const archiveOnly = archiveMonths.flatMap(({ month, entries: rows }) =>
  rows
    .filter((entry) => isPublishableEntry(entry) && !liveIds.has(entry.id))
    .map((entry) => ({ month, entry })));
const archiveHeldIds = new Set(
  archiveOnly.filter(({ entry }) => !isListedEntry(entry)).map(({ entry }) => entry.id),
);
/** Every archive row a monthly page lists, with or without a body. */
const archiveListedIds = new Set(
  archiveMonths.flatMap(({ entries: rows }) => rows.filter(isArchiveListableEntry).map((entry) => entry.id)),
);
const ARCHIVE_MONTH_PAGE_RE = /^archive\/\d{4}-\d{2}\/index\.html$/;

const TEXT_FILE_RE = /\.(?:html|xml|json|opml|txt)$/;
const ENTRY_ID_RE = /(?<![0-9a-f])[0-9a-f]{16}(?![0-9a-f])/g;
/**
 * The two places a withheld id may appear outside its own page, neither of
 * them a listing: the append-only replay history of major updates, which
 * consumers read by cursor, and the lookup that keeps old article URLs working.
 */
const NOT_A_LISTING_RE = /^(?:updates\/\d{4}-\d{2}\.json|cold-anchors\/[0-9a-f]\.json)$/;

/** Every text file of the build, as a path relative to web/dist. */
function builtTextFiles(): string[] {
  const files: string[] = [];
  const walk = (directory: string): void => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const absolute = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        // The search index is binary and checked on its own below.
        if (path.relative(DIST, absolute) === "pagefind") continue;
        walk(absolute);
      } else if (entry.isFile() && TEXT_FILE_RE.test(entry.name)) {
        files.push(path.relative(DIST, absolute).split(path.sep).join("/"));
      }
    }
  };
  walk(DIST);
  return files;
}

/** URLs of every page in the Pagefind index. */
function searchIndexedUrls(): Set<string> {
  const fragmentDirectory = path.join(DIST, "pagefind", "fragment");
  const urls = new Set<string>();
  for (const name of readdirSync(fragmentDirectory)) {
    const decoded = gunzipSync(readFileSync(path.join(fragmentDirectory, name))).toString("utf8");
    const fragment = JSON.parse(decoded.replace(/^pagefind_dcd/, "")) as { url: string };
    urls.add(fragment.url);
  }
  return urls;
}

const builtPage = (id: string): string => path.join(DIST, "e", id, "index.html");
const NOINDEX_RE = /<meta\s+name="robots"\s+content="noindex,\s*follow"\s*\/?>/;

test("no listing, feed or data file of the build refers to a withheld entry", () => {
  test.skip(
    heldIds.size + archiveHeldIds.size === 0,
    "every entry in this snapshot has a summary and a body",
  );
  const leaks = new Set<string>();
  let sawListedId = false;
  let sawBodylessOnArchivePage = false;
  const listedIds = new Set(listedEntries.map((entry) => entry.id));
  for (const file of builtTextFiles()) {
    if (NOT_A_LISTING_RE.test(file)) continue;
    const ownId = file.match(/^e\/([^/]+)\/index\.html$/)?.[1];
    const archivePage = ARCHIVE_MONTH_PAGE_RE.test(file);
    const content = readFileSync(path.join(DIST, file), "utf8");
    for (const [id] of content.matchAll(ENTRY_ID_RE)) {
      // A held entry's own page is the one place it may appear.
      if (id === ownId) continue;
      const held = heldIds.has(id) || archiveHeldIds.has(id);
      // The archive exception: a summarized article without a body is on its
      // monthly page. One without a summary is not, there either.
      if (held && archivePage && archiveListedIds.has(id)) {
        sawBodylessOnArchivePage = true;
        continue;
      }
      if (held) leaks.add(`${file} -> ${id}`);
      else if (listedIds.has(id)) sawListedId = true;
    }
  }
  expect([...leaks].slice(0, 20)).toEqual([]);
  // Positive control: the reader above does recognize entry ids.
  expect(sawListedId).toBe(true);
  // The archive exception is in effect whenever the snapshot has such articles.
  expect(sawBodylessOnArchivePage).toBe(
    [...heldIds, ...archiveHeldIds].some((id) => archiveListedIds.has(id)),
  );
});

test("entries with a summary and a body are still listed", () => {
  const sample = listedEntries.filter((entry) => !isArxivEntry(entry)).slice(0, 5);
  expect(sample.length, "the snapshot has listed entries").toBeGreaterThan(0);
  const home = readFileSync(path.join(DIST, "index.html"), "utf8");
  const newest = sample[0]!;
  expect(home, "the newest listed entry is on the home page")
    .toContain(`data-entry-id="${newest.id}"`);
  for (const entry of sample) {
    const categoryFiles = [`c/${entry.category}/index.html`]
      .concat(
        existsSync(path.join(DIST, "c", entry.category, "page"))
          ? readdirSync(path.join(DIST, "c", entry.category, "page"))
            .map((page) => `c/${entry.category}/page/${page}/index.html`)
          : [],
      );
    const listed = categoryFiles.some((file) =>
      readFileSync(path.join(DIST, file), "utf8").includes(`data-entry-id="${entry.id}"`));
    expect(listed, `${entry.id} is on its category listing`).toBe(true);
  }
});

test("every category page is built and either lists entries or says it has none", () => {
  for (const category of CATEGORY_META) {
    const file = path.join(DIST, "c", category.slug, "index.html");
    expect(existsSync(file), `/c/${category.slug}/ is built`).toBe(true);
    const html = readFileSync(file, "utf8");
    const cards = html.match(/<article[^>]*data-entry-id="/g)?.length ?? 0;
    const expected = listedEntries.filter((entry) => entry.category === category.slug).length;
    if (expected === 0) {
      expect(cards, `/c/${category.slug}/ has no cards`).toBe(0);
      expect(html).toContain("まだエントリがありません。");
    } else {
      expect(cards, `/c/${category.slug}/ lists entries`).toBeGreaterThan(0);
    }
    for (const match of html.matchAll(/data-summary-state="([^"]+)"/g)) {
      expect(match[1], `/c/${category.slug}/ shows no pending card`).toBe("ready");
    }
  }
});

test("the home page and the feeds carry no pending card or item", () => {
  const home = readFileSync(path.join(DIST, "index.html"), "utf8");
  expect(home).not.toContain('data-summary-state="pending"');
  expect(home).not.toMatch(/AI 要約は準備中|AI summary pending/);
  for (const feed of ["rss.xml", "feed.json", "rss/major.xml", "rss/knowledge.xml", "rss/arxiv.xml"]) {
    const body = readFileSync(path.join(DIST, feed), "utf8");
    expect(body, feed).not.toMatch(/AI summary not yet available|AI 要約未生成/);
  }
});

test("the search index holds listed articles and no withheld page", () => {
  const indexed = searchIndexedUrls();
  const control = listedEntries.find(
    (entry) => entry.archiveTier === "hot" && existsSync(builtPage(entry.id)),
  );
  expect(control, "a listed hot entry with a page").toBeTruthy();
  // Positive control: the reader above does see article pages.
  expect([...indexed]).toContain(`/e/${control!.id}/`);
  for (const id of [...heldIds, ...archiveHeldIds]) {
    expect(indexed.has(`/e/${id}/`), `/e/${id}/ is not searchable`).toBe(false);
  }
  // The monthly pages list cards without a body, but mark only the cards with
  // one as searchable, so their text does not reach site search either.
  let unindexedCards = 0;
  for (const { month } of archiveMonths) {
    const file = path.join(DIST, "archive", month, "index.html");
    if (!existsSync(file)) continue;
    for (const [tag, id] of readFileSync(file, "utf8").matchAll(/<article[^>]*data-entry-id="([0-9a-f]{16})"[^>]*>/g)) {
      const searchable = tag.includes("data-pagefind-body");
      const held = heldIds.has(id!) || archiveHeldIds.has(id!);
      expect(searchable, `${month} card ${id} is searchable only with a body`).toBe(!held);
      if (!searchable) unindexedCards++;
    }
  }
  expect(unindexedCards > 0).toBe([...heldIds, ...archiveHeldIds].some((id) => archiveListedIds.has(id)));
});

test("a summary-pending entry still opens at its own URL, noindex and without an ad", async ({
  page,
  request,
}) => {
  test.skip(summaryPending.length === 0, "every entry in this snapshot has a summary");
  for (const held of summaryPending) {
    expect(existsSync(builtPage(held.id)), `/e/${held.id}/ is built`).toBe(true);
    const html = readFileSync(builtPage(held.id), "utf8");
    expect(html).toContain('data-summary-state="pending"');
    expect(html).toMatch(NOINDEX_RE);
    expect(html, "a pending page marks no search-indexed region").not.toContain("data-pagefind-body");
  }

  const held = summaryPending[0]!;
  for (const url of [`/e/${held.id}/`, `/en/e/${held.id}/`]) {
    expect((await request.get(url)).status(), url).toBe(200);
  }
  await page.goto(`/e/${held.id}/`);
  await expect(page.locator("article.entry-detail")).toHaveAttribute("data-summary-state", "pending");
  await expect(page.locator(".ed-pending-summary")).toBeVisible();
  await expect(page.locator("#ed-title")).toBeVisible();
  await expect(page.locator("[data-ad-slot], .ad-slot, ins.adsbygoogle")).toHaveCount(0);
  // The pending page links onward only to listed entries.
  const linkedIds = await page
    .locator('main a[href^="/e/"]')
    .evaluateAll((links) => links.map((link) => link.getAttribute("href")!.split("/")[2]!));
  for (const id of linkedIds) {
    expect(heldIds.has(id) && id !== held.id, `links to held entry ${id}`).toBe(false);
  }
});

test("a summarized entry without a body still opens at its own URL and says so", async ({
  page,
  request,
}) => {
  test.skip(bodyless.length === 0, "every entry in this snapshot has a body");
  for (const held of bodyless) {
    expect(existsSync(builtPage(held.id)), `/e/${held.id}/ is built`).toBe(true);
    const html = readFileSync(builtPage(held.id), "utf8");
    expect(html, held.id).toMatch(/data-body-state="(?:queued|waiting|summary-only)"/);
    expect(html, held.id).toMatch(NOINDEX_RE);
    expect(html, `${held.id} marks no search-indexed region`).not.toContain("data-pagefind-body");
  }

  const held = bodyless[0]!;
  for (const url of [`/e/${held.id}/`, `/en/e/${held.id}/`]) {
    expect((await request.get(url)).status(), url).toBe(200);
  }
  await page.goto(`/e/${held.id}/`);
  await expect(page.locator("#ed-title")).toBeVisible();
  await expect(page.locator(".ed-summary-only")).toBeVisible();
});

test("the monthly archive lists every summarized article, with or without a body, and counts what it lists", async ({
  page,
}) => {
  test.skip(archiveHeldIds.size === 0, "every archived article in this snapshot has a body");
  for (const { entry } of archiveOnly) {
    if (entry.archiveTier !== "warm") continue;
    expect(existsSync(builtPage(entry.id)), `/e/${entry.id}/ is built`).toBe(true);
  }

  const sitemap = readFileSync(path.join(DIST, "sitemap.xml"), "utf8");
  const archiveIndex = readFileSync(path.join(DIST, "archive", "index.html"), "utf8");
  const emptyMonths: string[] = [];
  let listedWithoutBody = 0;
  let total = 0;
  for (const { month, entries: rows } of archiveMonths) {
    if (!rows.some((entry) => isPublishableEntry(entry))) continue;
    const file = path.join(DIST, "archive", month, "index.html");
    expect(existsSync(file), `/archive/${month}/ is built`).toBe(true);
    const html = readFileSync(file, "utf8");
    const expected = rows.filter(isArchiveListableEntry).map((entry) => entry.id);
    const cards = [...html.matchAll(/<article[^>]*data-entry-id="([0-9a-f]{16})"/g)].map((match) => match[1]!);
    expect(cards.toSorted(), month).toEqual(expected.toSorted());
    listedWithoutBody += expected.filter((id) => archiveHeldIds.has(id) || heldIds.has(id)).length;
    total += cards.length;
    // The count the page shows is the number of cards it renders.
    const shown = html.match(/data-metric-scope="month-browsable-count"[\s\S]*?<strong[^>]*>\s*([\d,]+)\s*</)?.[1];
    expect(Number(shown?.replace(/,/g, "")), `${month} count`).toBe(cards.length);
    // Month card on the index: the same count.
    const indexCount = archiveIndex.match(
      new RegExp(`href="/archive/${month}"[^>]*data-browsable-count="(\\d+)"|data-browsable-count="(\\d+)"[^>]*href="/archive/${month}"`),
    );
    expect(Number(indexCount?.[1] ?? indexCount?.[2]), `${month} index count`).toBe(cards.length);
    const listsNothing = cards.length === 0;
    if (listsNothing) emptyMonths.push(month);
    expect(html.includes("data-archive-month-empty"), month).toBe(listsNothing);
    expect(NOINDEX_RE.test(html), month).toBe(listsNothing);
    expect(sitemap.includes(`/archive/${month}/`), month).toBe(!listsNothing);
    expect(archiveIndex.includes(`href="/archive/${month}"`), month).toBe(!listsNothing);
  }
  // Premise of the skip above: archived articles without a body are listed.
  expect(listedWithoutBody).toBeGreaterThan(0);
  const browsable = archiveIndex.match(/data-metric-scope="archive-browsable"[\s\S]*?<strong[^>]*>\s*([\d,]+)\s*</)?.[1];
  expect(Number(browsable?.replace(/,/g, "")), "archive total").toBe(total);

  if (emptyMonths.length === 0) return;
  for (const width of [390, 1280]) {
    await page.setViewportSize({ width, height: 844 });
    await page.goto(`/archive/${emptyMonths[0]}/`);
    await expect(page.locator("[data-archive-month-empty]")).toBeVisible();
    await expect(page.locator("article[data-entry-id]")).toHaveCount(0);
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
      `no horizontal scroll at ${width}px`,
    ).toBe(true);
  }
});
