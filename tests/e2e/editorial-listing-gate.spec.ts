/**
 * Stage 1 of the editorial quality plan (docs/09-editorial-quality-plan.md 4.2),
 * checked on the built site: an entry without a real AI summary is on no
 * listing, feed or search index, and its own /e/ page still opens.
 *
 * The built files are read directly so every surface is covered, including
 * ones added later. A snapshot where every entry is summarized is a valid
 * state: the held-entry checks skip there, and tests/editorial-listing-gate
 * .test.ts keeps the same rules covered with fixed fixtures.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { gunzipSync } from "node:zlib";
import { expect, test } from "./hermetic-test.ts";
import { CATEGORY_META } from "../../web/src/lib/category-meta.ts";
import {
  isDetailPageEntry,
  isListableEntry,
  type PublicationEntry,
} from "../../web/src/lib/entry-publication.ts";
import { isAddressableDetailEntry } from "../../web/src/lib/detail-addressability.ts";
import { isArxivEntry } from "../../web/src/lib/research-lane.ts";

interface GateFixture extends PublicationEntry {
  id: string;
  category: string;
  archiveTier?: "hot" | "warm" | "cold" | "dropped";
}

const DIST = path.resolve("web/dist");
const entries = (JSON.parse(readFileSync("data/index.json", "utf8")) as {
  entries: GateFixture[];
}).entries;
/** In the index, without a summary, and with a page of their own. */
const heldEntries = entries.filter(
  (entry) => !isListableEntry(entry) && isDetailPageEntry(entry) && isAddressableDetailEntry(entry),
);
const listedEntries = entries.filter(isListableEntry);
const heldIds = new Set(heldEntries.map((entry) => entry.id));

const TEXT_FILE_RE = /\.(?:html|xml|json|opml|txt)$/;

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

test("no listing, feed or data file of the build refers to an entry without a summary", () => {
  test.skip(heldEntries.length === 0, "every entry in this snapshot has a summary");
  const idPattern = new RegExp([...heldIds].join("|"), "g");
  const leaks: string[] = [];
  for (const file of builtTextFiles()) {
    const ownId = file.match(/^e\/([^/]+)\/index\.html$/)?.[1];
    const content = readFileSync(path.join(DIST, file), "utf8");
    for (const match of content.matchAll(idPattern)) {
      // A held entry's own page is the one place it may appear.
      if (match[0] === ownId) continue;
      leaks.push(`${file} -> ${match[0]}`);
    }
  }
  expect([...new Set(leaks)].slice(0, 20)).toEqual([]);
});

test("entries with a summary are still listed", () => {
  const sample = listedEntries.filter((entry) => !isArxivEntry(entry)).slice(0, 5);
  expect(sample.length, "the snapshot has summarized entries").toBeGreaterThan(0);
  const home = readFileSync(path.join(DIST, "index.html"), "utf8");
  const newest = sample[0]!;
  expect(home, "the newest summarized entry is on the home page")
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

test("the search index holds summarized articles and no summary-pending page", () => {
  const indexed = searchIndexedUrls();
  const control = listedEntries.find(
    (entry) => entry.archiveTier === "hot" && existsSync(path.join(DIST, "e", entry.id, "index.html")),
  );
  expect(control, "a summarized hot entry with a page").toBeTruthy();
  // Positive control: the reader above does see article pages.
  expect([...indexed]).toContain(`/e/${control!.id}/`);
  for (const held of heldEntries) {
    expect(indexed.has(`/e/${held.id}/`), `/e/${held.id}/ is not searchable`).toBe(false);
  }
});

test("a summary-pending entry still opens at its own URL, noindex and without an ad", async ({
  page,
  request,
}) => {
  test.skip(heldEntries.length === 0, "every entry in this snapshot has a summary");
  for (const held of heldEntries) {
    const file = path.join(DIST, "e", held.id, "index.html");
    expect(existsSync(file), `/e/${held.id}/ is built`).toBe(true);
    const html = readFileSync(file, "utf8");
    expect(html).toContain('data-summary-state="pending"');
    expect(html).toMatch(/<meta\s+name="robots"\s+content="noindex,\s*follow"\s*\/?>/);
    expect(html, "a pending page marks no search-indexed region").not.toContain("data-pagefind-body");
  }

  const held = heldEntries[0]!;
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
