import type { Page } from "@playwright/test";
import { expect, test } from "./hermetic-test.ts";

// 2026-12-27, site-owner proposal from a phone: "how about showing the article
// list thumbnails in two columns on mobile?". Measured on that day's build
// with the proposal injected (two columns, picture on top, title under it,
// badges and tags dropped, title 14px):
//
//                         one column (shipped)      two columns (proposal)
//   390px  card width     358px                     174px
//          title line     330px = 20.6 chars        154px = 11.0 chars
//          title lines    median 2-3, max 5         median 4-5, max 9
//          3-line clamp   not needed (0 clipped)    80-88% of titles cut
//          picture row    201px                     98px
//   320px  card width     288px                     139px
//          title line     260px = 16.3 chars        119px = 8.5 chars
//          title lines    median 3, max 6           median 5-6, max 11
//          3-line clamp   not needed (0 clipped)    92-97% of titles cut
//
// Titles here are long (median 37 characters over the 2,000 stored entries,
// 46-52 on the first list pages), so in two columns the title block is taller
// than the picture and most publisher pictures (white cards that carry the
// headline as lettering) shrink until that lettering is unreadable. Two phone
// columns were already shipped and withdrawn once for the same reason
// (hybrid.css: "a 360px threshold left 390px phones on two ~170px columns with
// clamped titles"). Decision: phone lists stay in one column.
// The same card reaches a 16-character title line in two columns only from
// about 593px (299px card at 640px = 17.4 chars, 339px at 720px = 19.9), which
// is outside the phone range and not changed here.
//
// Later on 2026-12-27 the site owner chose the list row "F" from the
// comparison shots: still one article per row, with the title at the left of
// a 96x72 picture. The picture and its 16px gap take 112px of the row, so the
// title line is the list column minus 112px: 246px = 15.4 characters at 390px
// and 176px = 11.0 at 320px (330px and 260px before). The 16-character floor
// of the picture-led card is replaced by that exact width and an 11-character
// floor; titles are still shown in full, on more lines.
//
// This file guards the decision on every list that uses the phone card: Home
// and /page/N/ (HybridCard), category, tag, archive and arXiv (EntryCard). The
// per-card rules are in mobile-list-card.spec.ts and mobile-card-balance.spec.ts;
// the stylesheet half is in tests/mobile-list-one-column.test.ts.
// /digest/ renders no article card (DigestBoard rows only), so it has nothing
// to measure here.

const CARD = "main article.card.has-thumb, main article.card.hd-card";
/** A title line holds at least this many full-width characters (176px / 16px at 320px). */
const MIN_TITLE_CHARS_PER_LINE = 11;
/** The row's picture (96px) and the gap between it and the title (16px). */
const PICTURE_AND_GAP = 96 + 16;
/** Page gutter on each side of the list column at phone widths. */
const PAGE_GUTTER = 16;

/** Cards the reader sees: Home hides the cards of default-muted categories. */
const visibleCards = (page: Page) => page.locator(CARD).filter({ visible: true });

async function measureList(page: Page) {
  return page.locator(CARD).evaluateAll((nodes) => nodes
    .filter((node) => node.getClientRects().length > 0)
    .map((node) => {
      const rect = node.getBoundingClientRect();
      const title = node.querySelector<HTMLElement>("h3.title")!;
      const link = title.querySelector<HTMLElement>("a")!;
      const style = getComputedStyle(title);
      // The Home card clips on the heading, the list card on its link.
      const clipBox = node.matches(".hd-card") ? title : link;
      return {
        id: node.getAttribute("data-entry-id"),
        left: rect.left,
        right: rect.right,
        top: rect.top + window.scrollY,
        bottom: rect.bottom + window.scrollY,
        width: rect.width,
        fontSize: parseFloat(style.fontSize),
        titleLine: title.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight),
        clippedPx: clipBox.scrollHeight - clipBox.clientHeight,
      };
    }));
}

async function sidewaysOverflow(page: Page): Promise<number> {
  return page.evaluate(() => Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) - window.innerWidth);
}

/** Every list that renders the phone card, each reached through a rendered link. */
async function listPaths(page: Page): Promise<{ name: string; path: string }[]> {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/c/claude/");
  await expect(visibleCards(page).first()).toBeVisible();
  const tag = await page.locator('main article.card.has-thumb .tag-chip[href^="/t/"]').evaluateAll((chips) =>
    chips.map((chip) => new URL((chip as HTMLAnchorElement).href).pathname)[0] ?? null);
  await page.goto("/archive/");
  const month = await page.locator('main a[href^="/archive/20"]').evaluateAll((links) =>
    links.map((link) => new URL((link as HTMLAnchorElement).href).pathname)[0] ?? null);
  await page.goto("/");
  const second = await page.locator('a[rel="next"][href^="/page/"]').evaluateAll((links) =>
    links.map((link) => new URL((link as HTMLAnchorElement).href).pathname)[0] ?? null);
  return [
    { name: "home", path: "/" },
    ...(second ? [{ name: "home page 2", path: second }] : []),
    { name: "category", path: "/c/claude/" },
    ...(tag ? [{ name: "tag", path: tag }] : []),
    ...(month ? [{ name: "archive", path: month }] : []),
    { name: "arXiv", path: "/arxiv/" },
  ];
}

for (const viewport of [
  { width: 320, height: 568 },
  { width: 360, height: 740 },
  { width: 390, height: 844 },
  { width: 430, height: 932 },
  { width: 592, height: 900 },
  // The row runs up to 720px since 2026-12-28 (592px before).
  { width: 656, height: 900 },
  { width: 720, height: 1024 },
]) {
  test(`phone lists keep one card per row with a readable title line at ${viewport.width}px`, async ({ page }) => {
    test.setTimeout(120_000);
    const paths = await listPaths(page);
    // Premise: the build has a second timeline page, a tag linked from the
    // category and an archive month. All hold for any build with a day of data.
    expect(paths.map((entry) => entry.name), "every list that renders the phone card is reachable")
      .toEqual(["home", "home page 2", "category", "tag", "archive", "arXiv"]);

    for (const { name, path } of paths) {
      await page.setViewportSize(viewport);
      await page.goto(path);
      await expect(visibleCards(page).first()).toBeVisible();
      const cards = await measureList(page);
      expect(cards.length, `${name}: the list has cards to measure`).toBeGreaterThanOrEqual(2);

      const column = viewport.width - PAGE_GUTTER * 2;
      for (const [index, card] of cards.entries()) {
        const label = `${name} ${path} ${card.id}`;
        // One card per row: the card is the full list column...
        expect(Math.abs(card.width - column), `${label} card spans the list column (${column}px)`).toBeLessThanOrEqual(0.5);
        expect(Math.abs(card.left - PAGE_GUTTER), `${label} card starts at the page gutter`).toBeLessThanOrEqual(0.5);
        // ...and starts under the card before it, never beside it.
        if (index > 0) {
          expect(card.top, `${label} starts under the previous card`).toBeGreaterThanOrEqual(cards[index - 1]!.bottom);
        }
        // The title is read at its phone size, on a line long enough to read,
        // and in full.
        expect(card.fontSize, `${label} title size`).toBe(16);
        // The title has the whole row beside the picture, no less.
        expect(Math.abs(card.titleLine - (column - PICTURE_AND_GAP)), `${label} title line is the row minus the picture`)
          .toBeLessThanOrEqual(0.5);
        expect(card.titleLine / card.fontSize, `${label} characters per title line`)
          .toBeGreaterThanOrEqual(MIN_TITLE_CHARS_PER_LINE);
        expect(card.clippedPx, `${label} title is not clipped`).toBeLessThanOrEqual(1);
      }
      expect(await sidewaysOverflow(page), `${name} ${path} at ${viewport.width}px: no horizontal scroll`)
        .toBeLessThanOrEqual(0);
    }
  });
}

// The phone bar and the page still fit the viewport at the widest width that
// has the bar (720px), the widest width of the phone row since 2026-12-28.
test("lists do not scroll sideways at 720px and the tab bar stays on the bottom edge", async ({ page }) => {
  test.setTimeout(120_000);
  const paths = await listPaths(page);
  for (const viewport of [{ width: 390, height: 844 }, { width: 720, height: 1024 }]) {
    for (const { name, path } of paths) {
      await page.setViewportSize(viewport);
      await page.goto(path);
      await expect(visibleCards(page).first()).toBeVisible();
      expect(await sidewaysOverflow(page), `${name} ${path} at ${viewport.width}px: no horizontal scroll`)
        .toBeLessThanOrEqual(0);
      const bar = await page.locator(".mobile-tabbar").evaluate((node) => {
        const rect = node.getBoundingClientRect();
        return {
          position: getComputedStyle(node).position,
          left: rect.left,
          right: rect.right,
          bottom: rect.bottom,
          viewportWidth: document.documentElement.clientWidth,
          viewportHeight: window.innerHeight,
        };
      });
      const label = `${name} ${path} at ${viewport.width}px`;
      expect(bar.position, `${label} tab bar is fixed`).toBe("fixed");
      expect(bar.left, `${label} tab bar starts at the left edge`).toBeGreaterThanOrEqual(0);
      expect(bar.right, `${label} tab bar ends inside the viewport`).toBeLessThanOrEqual(bar.viewportWidth + 0.5);
      expect(Math.abs(bar.bottom - bar.viewportHeight), `${label} tab bar sits on the bottom edge`).toBeLessThanOrEqual(0.5);
    }
  }
});
