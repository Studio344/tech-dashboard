import type { Page } from "@playwright/test";
import { expect, test } from "./hermetic-test.ts";

// 2026-12-26, site-owner follow-up to the picture-led Home card ("review the
// other places too"): the category, tag and archive lists still showed the
// text-only EntryCard on a phone. On the one-column phone width (viewport <=
// 592px, where Home's card column reaches 560px) the EntryCard is now the same
// kind of card: a full-bleed picture, the title under it on the card
// surface, no summary. From 593px the card is as before.
// 2026-12-27: the picture row is 1.905:1 (16:9 before). The hermetic picture
// is 1200x630, the shape of an og:image, so at 1.905:1 it shows whole.
// The stylesheet half of the contract is in tests/mobile-list-card-picture-led.test.ts.
//
// Data premises, stated where they matter: which cards have a picture, which
// are waiting for a summary, how long titles are and which tags exist depend
// on the day's data. Every rule is asserted per card kind and state, pages
// are reached through links the site renders, and the edge cases (long title,
// failed picture, lettering inside a picture) are forced on a real card.
// External pictures are served locally as a 1200x630 image (hermetic-test.ts).

const CARD = "main article.card.has-thumb";
const CATEGORY = "/c/claude/";

type Box = { left: number; right: number; top: number; bottom: number; width: number; height: number };

const spread = (values: number[]): number => (values.length === 0 ? 0 : Math.max(...values) - Math.min(...values));
const clamp = (min: number, value: number, max: number): number => Math.min(max, Math.max(min, value));
/** portal.css: picture row `clamp(144px, 52.5cqi, 300px)` of the card width (1.905:1; 16:9 until 2026-12-27). */
const pictureRowFor = (cardWidth: number): number => clamp(144, cardWidth * 0.525, 300);

function relativeLuminance(color: string): number {
  const [red, green, blue] = (color.match(/[\d.]+/g) ?? []).slice(0, 3).map(Number) as [number, number, number];
  const channel = (value: number): number => {
    const unit = value / 255;
    return unit <= 0.03928 ? unit / 12.92 : ((unit + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(red) + 0.7152 * channel(green) + 0.0722 * channel(blue);
}

function contrastRatio(foreground: string, background: string): number {
  const [light, dark] = [relativeLuminance(foreground), relativeLuminance(background)]
    .sort((a, b) => b - a) as [number, number];
  return (light + 0.05) / (dark + 0.05);
}

async function measureCards(page: Page) {
  return page.locator(CARD).evaluateAll((nodes) => nodes
    .filter((node) => node.getClientRects().length > 0)
    .map((node) => {
      const box = (element: Element | null): Box | null => {
        if (!element || element.getClientRects().length === 0) return null;
        const rect = element.getBoundingClientRect();
        return {
          left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom, width: rect.width, height: rect.height,
        };
      };
      const style = getComputedStyle(node);
      const thumb = node.querySelector<HTMLElement>(".card-thumb")!;
      const title = node.querySelector<HTMLElement>("h3.title")!;
      const link = title.querySelector<HTMLAnchorElement>("a[href]")!;
      const titleStyle = getComputedStyle(title);
      const image = thumb.querySelector<HTMLImageElement>("img");
      const failed = thumb.classList.contains("failed");
      const stops = [...node.querySelectorAll<HTMLElement>("a[href], button, input, select, textarea, summary, [tabindex]")]
        .filter((element) => element.tabIndex >= 0 && element.getClientRects().length > 0 && !element.closest("[inert]"));
      return {
        id: node.getAttribute("data-entry-id"),
        state: node.getAttribute("data-summary-state"),
        kind: thumb.classList.contains("has-image") ? (failed ? "failed" : "photo") : "none",
        card: box(node)!,
        thumb: box(thumb),
        picture: box(failed ? thumb.querySelector("svg") : image),
        pictureFit: image ? getComputedStyle(image).objectFit : null,
        thumbHidden: thumb.getAttribute("aria-hidden"),
        title: box(title)!,
        titleLink: box(link)!,
        titleFont: `${titleStyle.fontWeight} ${titleStyle.fontSize}`,
        titleColor: getComputedStyle(link).color,
        titleClipped: link.scrollHeight - link.clientHeight,
        meta: box(node.querySelector(".meta"))!,
        insight: box(node.querySelector(".card-insight")),
        summary: box(node.querySelector(".summary-stack")),
        // The summary text is still in the markup, whatever is displayed.
        summaryChars: [...node.querySelectorAll(".summary .s-text")]
          .reduce((sum, element) => sum + (element.textContent ?? "").trim().length, 0),
        pendingBadge: box(node.querySelector(".summary-pending-badge")),
        excerpt: box(node.querySelector(".source-excerpt")),
        footer: box(node.querySelector(".card-footer"))!,
        destination: box(node.querySelector(".card-footer .url")),
        destinationInMarkup: node.querySelector(".card-footer .url") !== null,
        tags: [...node.querySelectorAll(".tag-chip[href]")].map((chip) => box(chip)).filter(Boolean) as Box[],
        share: box(node.querySelector(".card-footer .article-share")),
        cardBackground: style.backgroundColor,
        cardBorder: parseFloat(style.borderTopWidth),
        cardPadding: parseFloat(style.paddingLeft),
        cardGap: parseFloat(style.marginBottom),
        columns: style.gridTemplateColumns.split(" ").length,
        articleStops: stops.filter((element) => element instanceof HTMLAnchorElement && element.href === link.href).length,
        otherStops: stops
          .filter((element) => !(element instanceof HTMLAnchorElement && element.href === link.href))
          .map((element) => (element.matches(".tag-chip") ? "tag" : element.matches(".article-share") ? "share" : element.tagName)),
        nestedLinks: node.querySelectorAll("a a").length,
      };
    }));
}

async function expectNoSidewaysScroll(page: Page, label: string): Promise<void> {
  expect(
    await page.evaluate(() => Math.max(document.documentElement.scrollWidth, document.body.scrollWidth)
      <= window.innerWidth),
    `${label}: no horizontal scroll`,
  ).toBe(true);
}

/** The lists under test, each reached through a link the site itself renders. */
async function listPaths(page: Page): Promise<{ name: string; path: string }[]> {
  const paths = [
    { name: "category", path: CATEGORY },
    { name: "category (English)", path: `/en${CATEGORY}` },
  ];
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(CATEGORY);
  await expect(page.locator(CARD).first()).toBeVisible();
  const tag = await page.locator(`${CARD} .tag-chip[href^="/t/"]`).evaluateAll((chips) =>
    chips.map((chip) => new URL((chip as HTMLAnchorElement).href).pathname)[0] ?? null);
  if (tag) paths.push({ name: "tag", path: tag });
  await page.goto("/archive/");
  const month = await page.locator('main a[href^="/archive/20"]').evaluateAll((links) =>
    links.map((link) => new URL((link as HTMLAnchorElement).href).pathname)[0] ?? null);
  if (month) paths.push({ name: "archive", path: month });
  return paths;
}

for (const viewport of [{ width: 390, height: 844 }, { width: 320, height: 568 }, { width: 592, height: 900 }]) {
  test(`phone list card is picture-led with the title under the picture at ${viewport.width}px`, async ({ page }) => {
    test.setTimeout(120_000);
    const paths = await listPaths(page);
    // Premise: the category page links a tag page and the archive index links a
    // month. Both are true for any build that has entries with tags.
    expect(paths.map((entry) => entry.name), "category, tag and archive lists are all reachable")
      .toEqual(["category", "category (English)", "tag", "archive"]);

    for (const { name, path } of paths) {
      await page.setViewportSize(viewport);
      await page.goto(path);
      await expect(page.locator(CARD).first()).toBeVisible();
      const cards = await measureCards(page);
      expect(cards.length, `${name}: the list has cards to measure`).toBeGreaterThan(0);

      for (const card of cards) {
        const label = `${name} ${path} ${card.id} (${card.kind}, ${card.state})`;
        expect(card.columns, `${label} one column`).toBe(1);
        expect(card.thumb, `${label} picture row is rendered`).not.toBeNull();
        expect(Math.abs(card.thumb!.top - card.card.top), `${label} picture row starts the card`).toBeLessThanOrEqual(0.5);
        expect(Math.abs(card.thumb!.width - card.card.width), `${label} picture row spans the card`).toBeLessThanOrEqual(0.5);
        if (card.kind === "none") {
          // No picture: a category-colour line, not a block of decoration.
          expect(card.thumb!.height, `${label} colour line height`).toBeCloseTo(4, 1);
        } else {
          expect(Math.abs(card.thumb!.height - pictureRowFor(card.card.width)), `${label} picture row is 1.905:1`)
            .toBeLessThanOrEqual(1);
          expect(card.picture, `${label} picture fills the row`).not.toBeNull();
          expect(Math.abs(card.picture!.width - card.thumb!.width), `${label} picture width`).toBeLessThanOrEqual(0.5);
          expect(Math.abs(card.picture!.height - card.thumb!.height), `${label} picture height`).toBeLessThanOrEqual(0.5);
          if (card.kind === "photo") expect(card.pictureFit, `${label} picture is full bleed`).toBe("cover");
        }
        // The picture is decorative: the title is announced once.
        expect(card.thumbHidden, `${label} picture is hidden from assistive technology`).toBe("true");
        // Title: under the picture, on the opaque card surface, in full.
        expect(card.title.top, `${label} title is under the picture`).toBeGreaterThanOrEqual(card.thumb!.bottom);
        // The text inset is 16px since 2026-12-27 (11px before, under a 16px
        // bound); the title starts exactly one inset under the picture.
        expect(Math.abs(card.title.top - card.thumb!.bottom - 16), `${label} title follows the picture by the 16px inset`)
          .toBeLessThanOrEqual(0.5);
        expect(card.title.top, `${label} title is the first text row`).toBeLessThan(card.meta.top);
        expect(card.titleFont, `${label} title face`).toBe("700 16px");
        expect(card.titleClipped, `${label} title is not clipped`).toBeLessThanOrEqual(1);
        expect(card.title.left, `${label} title inside the card`).toBeGreaterThanOrEqual(card.card.left);
        expect(card.title.right, `${label} title inside the card`).toBeLessThanOrEqual(card.card.right + 0.5);
        expect(card.cardBackground.includes("rgba") ? Number(card.cardBackground.split(",")[3]?.replace(")", "")) : 1,
          `${label} card surface is opaque`).toBe(1);
        expect(contrastRatio(card.titleColor, card.cardBackground), `${label} title contrast (AAA)`).toBeGreaterThanOrEqual(7);
        // The 44px title target of the phone card is kept.
        expect(card.titleLink.height, `${label} title link target`).toBeGreaterThanOrEqual(44);
        // Summary: not displayed once it exists, still in the markup.
        if (card.state === "ready") {
          expect(card.summary, `${label} shows no summary`).toBeNull();
          expect(card.summaryChars, `${label} summary text stays in the markup`).toBeGreaterThan(0);
        } else {
          expect(card.pendingBadge, `${label} keeps its pending badge`).not.toBeNull();
          expect(card.pendingBadge!.top, `${label} pending badge is under the title`).toBeGreaterThanOrEqual(card.title.bottom - 0.5);
        }
        expect(card.insight, `${label} shows no reading-priority row`).toBeNull();
        expect(card.excerpt, `${label} shows no source excerpt`).toBeNull();
        // One stop for the article (the title link); tags and share are their own.
        expect(card.destinationInMarkup, `${label} destination pill stays in the markup`).toBe(true);
        expect(card.destination, `${label} destination pill repeats the title link and is not displayed`).toBeNull();
        expect(card.articleStops, `${label} keyboard stops that open the article`).toBe(1);
        expect(card.otherStops.filter((stop) => stop !== "tag" && stop !== "share"), `${label} other stops`).toEqual([]);
        expect(card.nestedLinks, `${label} nested links`).toBe(0);
        // Rows stay on the card, in order, inside its width.
        expect(card.meta.top, `${label} meta row is under the title`).toBeGreaterThanOrEqual(card.title.bottom - 0.5);
        expect(card.footer.top, `${label} footer is under the meta row`).toBeGreaterThanOrEqual(card.meta.bottom - 0.5);
        expect(card.footer.bottom, `${label} footer is on the card`).toBeLessThanOrEqual(card.card.bottom + 0.5);
        for (const row of [card.meta, card.footer]) {
          expect(row.left, `${label} row inside the card`).toBeGreaterThanOrEqual(card.card.left);
          expect(row.right, `${label} row inside the card`).toBeLessThanOrEqual(card.card.right + 0.5);
        }
        for (const chip of card.tags) {
          expect(chip.height, `${label} tag target height`).toBeGreaterThanOrEqual(24);
          expect(chip.right, `${label} tag inside the card`).toBeLessThanOrEqual(card.card.right + 0.5);
          if (card.share) {
            const apart = chip.right <= card.share.left + 0.5 || chip.bottom <= card.share.top + 0.5
              || chip.top >= card.share.bottom - 0.5;
            expect(apart, `${label} tag does not sit under the share target`).toBe(true);
          }
        }
        if (card.share) {
          expect(card.share.width, `${label} share width`).toBeGreaterThanOrEqual(44);
          expect(card.share.height, `${label} share height`).toBeGreaterThanOrEqual(44);
          expect(card.share.right, `${label} share inside the card`).toBeLessThanOrEqual(card.card.right + 0.5);
          expect(card.share.bottom, `${label} share inside the card`).toBeLessThanOrEqual(card.card.bottom + 0.5);
          expect(card.share.top, `${label} share target clears the title`).toBeGreaterThanOrEqual(card.title.bottom - 0.5);
        }
      }

      // Repeated parts have one size.
      const withPicture = cards.filter((card) => card.kind !== "none");
      expect(spread(cards.map((card) => card.card.width)), `${name}: card widths`).toBeLessThanOrEqual(0.5);
      expect(spread(withPicture.map((card) => card.thumb!.height)), `${name}: picture heights`).toBeLessThanOrEqual(0.5);
      expect(spread(cards.map((card) => card.title.left - card.card.left)), `${name}: title insets`).toBeLessThanOrEqual(0.5);
      expect(spread(cards.map((card) => card.title.top - card.thumb!.bottom)), `${name}: picture-to-title gaps`)
        .toBeLessThanOrEqual(0.5);
      expect(spread(cards.map((card) => card.cardGap)), `${name}: gaps under cards`).toBe(0);
      // 24px (20px until 2026-12-27), the same as the Home card.
      expect(cards[0]!.cardGap, `${name}: gap under a card`).toBe(24);
      expect(spread(cards.filter((card) => card.share).map((card) => card.share!.height)), `${name}: share heights`)
        .toBeLessThanOrEqual(0.5);
      expect(spread(cards.map((card) => card.card.bottom - card.footer.bottom)), `${name}: bottom insets`)
        .toBeLessThanOrEqual(0.5);
      await expectNoSidewaysScroll(page, `${name} ${path} at ${viewport.width}px`);
    }
  });
}

test("phone list card opens from the picture and the title; tags and share keep their own action", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(CATEGORY);
  const card = page.locator(`${CARD}[data-detail-destination="internal"]:has(.card-thumb.has-image)`).first();
  test.skip((await card.count()) === 0, "premise: the category has a card with a picture that opens an article page");
  await expect(card).toBeVisible();
  await expect(page.locator("html")).toHaveAttribute("data-panel-click-ready", "true");

  const titleLink = card.locator("h3.title a");
  const href = await titleLink.getAttribute("href");
  const hits = await card.evaluate((node) => {
    node.scrollIntoView({ block: "center", behavior: "instant" });
    const link = node.querySelector<HTMLAnchorElement>("h3.title a")!;
    const at = (selector: string) => {
      const element = node.querySelector(selector);
      if (!element || element.getClientRects().length === 0) return null;
      const rect = element.getBoundingClientRect();
      const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
      return {
        inCard: Boolean(hit && node.contains(hit)),
        titleLink: hit?.closest("a") === link,
        tag: Boolean(hit?.closest(".tag-chip")),
        share: Boolean(hit?.closest(".article-share")),
      };
    };
    return {
      picture: at(".card-thumb"),
      tag: at(".tag-chip[href]"),
      share: at(".card-footer .article-share"),
      imageAlts: [...node.querySelectorAll<HTMLImageElement>(".card-thumb img")]
        .filter((image) => !image.closest('[aria-hidden="true"]')).length,
      labels: [node, link].map((element) => element.getAttribute("aria-label") ?? element.getAttribute("title")),
      titleSpans: [...link.querySelectorAll(":scope > span")].filter((element) => element.getClientRects().length > 0).length,
    };
  });
  // The picture is part of the panel (not a second link); a tap on a tag or
  // on the share control reaches that control.
  expect(hits.picture, "picture is hit-testable").toEqual({ inCard: true, titleLink: false, tag: false, share: false });
  if (hits.tag) expect(hits.tag.tag, "a tap on a tag reaches the tag").toBe(true);
  if (hits.share) expect(hits.share.share, "a tap on the share control reaches the control").toBe(true);
  // The title is announced once: no picture alt in the accessibility tree,
  // no label repeating it, one language rendered.
  expect(hits.imageAlts, "pictures exposed to assistive technology").toBe(0);
  expect(hits.labels).toEqual([null, null]);
  expect(hits.titleSpans, "one language of the title is rendered").toBe(1);

  // Keyboard: the title link is the article's one stop, then tags / share.
  await titleLink.focus();
  await expect(titleLink).toBeFocused();
  await page.keyboard.press("Tab");
  const next = await page.evaluate(() => {
    const active = document.activeElement;
    return active?.matches(".tag-chip") ? "tag" : active?.matches(".article-share") ? "share" : active?.tagName ?? null;
  });
  if (hits.tag) expect(next, "the stop after the title is the first tag").toBe("tag");
  else if (hits.share) expect(next, "the stop after the title is the share control").toBe("share");

  // A tag opens its own destination, not the article.
  if (hits.tag) {
    const tag = card.locator(".tag-chip[href]").first();
    const tagHref = await tag.getAttribute("href");
    expect(tagHref, "a tag has its own destination").not.toBe(href);
    await Promise.all([
      page.waitForURL((url) => url.pathname + url.search === new URL(tagHref!, url).pathname + new URL(tagHref!, url).search),
      tag.click(),
    ]);
    await page.goBack();
    await expect(card).toBeVisible();
  }

  // A real tap in the middle of the picture follows the title link.
  const point = await card.evaluate((node) => {
    node.scrollIntoView({ block: "center", behavior: "instant" });
    const rect = node.querySelector(".card-thumb")!.getBoundingClientRect();
    return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
  });
  await Promise.all([
    page.waitForURL((url) => url.pathname === new URL(href!, url).pathname),
    page.mouse.click(point.x, point.y),
  ]);
});

test("phone list card holds picture lettering, a very long title and a failed picture", async ({ page }) => {
  // Forced worst case: a publisher picture that is a white card full of large
  // lettering down to its bottom edge (Qiita / Zenn style).
  const lettering =
    '<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630">'
    + '<rect width="1200" height="630" fill="#fff"/>'
    + '<text x="40" y="160" font-size="110" font-weight="900" fill="#111">LARGE HEADLINE TEXT</text>'
    + '<text x="40" y="380" font-size="110" font-weight="900" fill="#111">SECOND LINE 12345</text>'
    + '<text x="40" y="600" font-size="110" font-weight="900" fill="#111">BOTTOM EDGE LETTERS</text></svg>';
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(CATEGORY);
  const photos = page.locator(`${CARD}:has(.card-thumb.has-image)`);
  test.skip((await photos.count()) < 2, "premise: the category has two cards with a picture");
  await expect(photos.first()).toBeVisible();
  const ids = await photos.evaluateAll((nodes) => nodes.slice(0, 2).map((node) => node.getAttribute("data-entry-id")));
  const before = await measureCards(page);

  await photos.evaluateAll((nodes, svg) => {
    const [lettered, broken] = nodes as HTMLElement[];
    const image = lettered!.querySelector<HTMLImageElement>(".card-thumb img")!;
    image.loading = "eager";
    image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
    for (const span of broken!.querySelectorAll<HTMLElement>("h3.title a > span")) {
      span.textContent = "とても長いタイトルが何行にも折り返す場合の確認 LongUnbrokenTokenWithoutSpacesLongUnbrokenToken ".repeat(5);
    }
    broken!.querySelector(".card-thumb img")!.dispatchEvent(new Event("error"));
  }, lettering);
  await expect(photos.nth(1).locator(".card-thumb")).toHaveClass(/failed/);
  await expect
    .poll(() => photos.first().locator(".card-thumb img").evaluate((image: HTMLImageElement) => image.naturalWidth))
    .toBe(1200);

  const after = await measureCards(page);
  const lettered = after.find((card) => card.id === ids[0])!;
  const letteredBefore = before.find((card) => card.id === ids[0])!;
  // The title never shares a pixel row with the picture, so lettering inside
  // the picture cannot run behind it; its contrast is that of the card surface.
  expect(lettered.title.top, "title starts under the lettered picture").toBeGreaterThanOrEqual(lettered.thumb!.bottom);
  expect(lettered.meta.top, "meta row is under the lettered picture").toBeGreaterThanOrEqual(lettered.thumb!.bottom);
  expect(Math.abs(lettered.card.height - letteredBefore.card.height), "the picture does not size the card").toBeLessThanOrEqual(0.5);
  expect(contrastRatio(lettered.titleColor, lettered.cardBackground), "title contrast beside a white picture")
    .toBeGreaterThanOrEqual(7);
  // What is painted where the title is: the card surface, not the picture.
  const underTitle = await photos.first().evaluate((node) => {
    const title = node.querySelector("h3.title")!.getBoundingClientRect();
    return document.elementsFromPoint(title.left + 4, title.top + 4).some((element) => element.closest(".card-thumb"));
  });
  expect(underTitle, "no picture is painted under the title").toBe(false);

  const broken = after.find((card) => card.id === ids[1])!;
  const brokenBefore = before.find((card) => card.id === ids[1])!;
  expect(broken.kind).toBe("failed");
  expect(Math.abs(broken.thumb!.height - brokenBefore.thumb!.height), "picture row keeps its height when the picture fails")
    .toBeLessThanOrEqual(0.5);
  expect(broken.picture, "the category cover takes the picture row").not.toBeNull();
  expect(broken.title.height, "title grows with its lines").toBeGreaterThan(brokenBefore.title.height + 60);
  expect(broken.titleClipped, "long title is not clipped").toBeLessThanOrEqual(1);
  expect(broken.title.right, "long title stays inside the card").toBeLessThanOrEqual(broken.card.right + 0.5);
  expect(broken.title.top, "long title starts under the picture row").toBeGreaterThanOrEqual(broken.thumb!.bottom);
  expect(broken.meta.top, "meta row stays under the long title").toBeGreaterThanOrEqual(broken.title.bottom - 0.5);
  expect(broken.footer.bottom, "footer stays on the card").toBeLessThanOrEqual(broken.card.bottom + 0.5);
  await expectNoSidewaysScroll(page, "forced long title");
});

// The picture-led layout is the one-column phone card only. From 593px the
// EntryCard is unchanged: text-first without a picture up to 720px, and a
// 118px thumbnail beside the text from 721px. The numbers are the card as it
// was measured on 2026-12-26 before this change.
for (const viewport of [
  { width: 593, height: 900 },
  { width: 720, height: 1024 },
  { width: 721, height: 1024 },
  { width: 1440, height: 900 },
]) {
  test(`list card is unchanged at ${viewport.width}px: summary shown, old picture rule`, async ({ page }) => {
    const paths = await listPaths(page);
    for (const { name, path } of paths) {
      await page.setViewportSize(viewport);
      await page.goto(path);
      await expect(page.locator(CARD).first()).toBeVisible();
      const cards = await measureCards(page);
      expect(cards.length, `${name}: the list has cards to measure`).toBeGreaterThan(0);
      const wide = viewport.width >= 721;
      for (const card of cards) {
        const label = `${viewport.width}px ${name} ${card.id}`;
        expect(card.cardBorder, `${label} card border`).toBe(1);
        expect(card.cardPadding, `${label} card padding`).toBe(12);
        expect(card.titleFont, `${label} title face`).toBe(wide ? "720 15.2px" : "720 14px");
        expect(card.title.top, `${label} title is under the meta row`).toBeGreaterThanOrEqual(card.meta.bottom);
        if (wide) {
          expect(card.columns, `${label} text and thumbnail columns`).toBe(2);
          expect(card.thumb, `${label} thumbnail is rendered`).not.toBeNull();
          expect(card.thumb!.width, `${label} thumbnail width`).toBeCloseTo(118, 1);
          expect(card.thumb!.height, `${label} thumbnail height`).toBeCloseTo(116, 1);
          expect(card.thumb!.left, `${label} thumbnail is beside the text`).toBeGreaterThanOrEqual(card.title.right);
          if (card.kind === "photo") expect(card.pictureFit, `${label} thumbnail shows the whole picture`).toBe("contain");
        } else {
          expect(card.columns, `${label} one column`).toBe(1);
          expect(card.thumb, `${label} no picture between 593px and 720px`).toBeNull();
          expect(card.cardGap, `${label} gap under the card`).toBe(14);
        }
        if (card.state === "ready") {
          expect(card.summary, `${label} shows its summary`).not.toBeNull();
          expect(card.insight, `${label} shows its reading-priority row`).not.toBeNull();
        }
        expect(card.destination, `${label} shows the destination pill`).not.toBeNull();
      }
      await expectNoSidewaysScroll(page, `${name} ${path} at ${viewport.width}px`);
    }
  });
}
