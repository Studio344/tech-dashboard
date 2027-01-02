import type { Locator, Page } from "@playwright/test";
import { expect, test } from "./hermetic-test.ts";

declare global {
  interface Window {
    capturedCardShare?: ShareData;
  }
}

// Design audit decisions and reader feedback of 2026-12-26.
//   - Article page h1: 40px at most (was 50px, 60px on cover heroes); on
//     phones the page-title step in a wider column ("no room at the sides,
//     type too large").
//   - Category page on phones: RSS button and four metric tiles (299px) become
//     one row and one strip, so the first article is in the first screen.
//   - Home "today's top stories" on phones: titles wrap to two lines instead
//     of being cut at the right edge.
//   - Category / tag list labels follow the page language.
//   - Article list cards open from anywhere on the panel ("only the title is
//     clickable").
// The token and markup half is in tests/design-audit-decisions.test.ts.

const PHONE = { width: 390, height: 844 };
const SMALL_PHONE = { width: 320, height: 568 };
const DESKTOP = { width: 1440, height: 900 };
const CATEGORY = "/c/claude/";
const LIST_CARD = "main article.card[data-panel-click]";

async function expectNoSidewaysScroll(page: Page, label: string): Promise<void> {
  const widths = await page.evaluate(() => ({
    document: document.documentElement.scrollWidth,
    body: document.body.scrollWidth,
    viewport: window.innerWidth,
  }));
  expect(widths.document, `${label}: document fits the viewport`).toBeLessThanOrEqual(widths.viewport);
  expect(widths.body, `${label}: body fits the viewport`).toBeLessThanOrEqual(widths.viewport);
}

/** Internal article pages linked from the category list, one per hero kind when both exist. */
async function articlePaths(page: Page): Promise<string[]> {
  await page.setViewportSize(DESKTOP);
  await page.goto(CATEGORY, { waitUntil: "domcontentloaded" });
  const hrefs = await page.locator(`${LIST_CARD} h3.title a[href^="/e/"]`).evaluateAll((links) =>
    Array.from(new Set(links.map((link) => link.getAttribute("href")!))).slice(0, 8));
  expect(hrefs.length, "the category list links to article pages").toBeGreaterThan(0);
  const byKind = new Map<string, string>();
  for (const href of hrefs) {
    await page.goto(href, { waitUntil: "domcontentloaded" });
    const kind = await page.locator(".hd-ahero").getAttribute("data-hero");
    if (kind && !byKind.has(kind)) byKind.set(kind, href);
    if (byKind.size === 2) break;
  }
  return [...byKind.values()];
}

async function measureHero(page: Page) {
  return page.locator(".hd-ahero").evaluate((hero) => {
    const visible = (element: Element) => element.getClientRects().length > 0;
    const panel = hero.querySelector<HTMLElement>(".hd-ahead")!;
    const title = hero.querySelector<HTMLElement>("h1.ed-title")!;
    const text = Array.from(title.querySelectorAll<HTMLElement>(".ed-title-text")).find(visible)!;
    const figure = hero.querySelector<HTMLElement>(".hd-ahero-figure")?.getBoundingClientRect() ?? null;
    const titleBox = title.getBoundingClientRect();
    const card = document.querySelector<HTMLElement>(".entry-detail")!.getBoundingClientRect();
    const panelBox = panel.getBoundingClientRect();
    const titleStyle = getComputedStyle(text);
    const root = getComputedStyle(document.documentElement);
    const init = panel.querySelector<HTMLElement>(":scope > .hd-init");
    return {
      kind: hero.getAttribute("data-hero"),
      titleSize: parseFloat(titleStyle.fontSize),
      titleLeading: parseFloat(titleStyle.lineHeight) / parseFloat(titleStyle.fontSize),
      titleWidth: title.getBoundingClientRect().width,
      pageTitleToken: parseFloat(root.getPropertyValue("--type-page-title")),
      panelLeft: panelBox.left,
      panelRight: panelBox.right,
      cardLeft: card.left,
      cardRight: card.right,
      // The facts row left the hero on 2027-01-02 (byline and "Article details" carry them).
      factRows: hero.querySelectorAll(".hd-facts").length,
      panelHeight: panelBox.height,
      // The photo is a thumbnail on the panel: inside it, and never over the title.
      thumbInsidePanel: !figure || (figure.left >= panelBox.left && figure.right <= panelBox.right + 0.5
        && figure.top >= panelBox.top && figure.bottom <= panelBox.bottom + 0.5),
      thumbOverTitle: Boolean(figure) && figure!.left < titleBox.right && figure!.right > titleBox.left
        && figure!.top < titleBox.bottom && figure!.bottom > titleBox.top,
      thumbHeight: figure?.height ?? 0,
      initialsOpacity: init ? parseFloat(getComputedStyle(init).opacity) : null,
      viewport: window.innerWidth,
    };
  });
}

test("article page title is 28px on desktop and the page-title step on phones", async ({ page }) => {
  test.setTimeout(90_000);
  const paths = await articlePaths(page);
  for (const path of paths) {
    for (const prefix of ["", "/en"]) {
      const url = `${prefix}${path}`;
      await page.setViewportSize(DESKTOP);
      await page.goto(url, { waitUntil: "domcontentloaded" });
      const desktop = await measureHero(page);
      const label = `${url} (${desktop.kind} hero)`;
      // 28px since 2027-01-02 (32px, and 40px until 2026-12-27): portal.css --type-article-title.
      expect(desktop.titleSize, `${label}: desktop h1 size`).toBe(28);
      expect(desktop.titleLeading, `${label}: desktop h1 leading`).toBeGreaterThanOrEqual(1.25);
      expect(desktop.initialsOpacity, `${label}: initials stay a texture`).toBeLessThanOrEqual(0.16);
      // Compact hero (2027-01-02): no facts row, and the photo is a thumbnail
      // on the panel (126px), not a band above it (320px; the hero was 458px).
      expect(desktop.factRows, `${label}: no facts row in the hero`).toBe(0);
      expect(desktop.thumbInsidePanel, `${label}: thumbnail sits on the panel`).toBe(true);
      expect(desktop.thumbOverTitle, `${label}: thumbnail does not cover the title`).toBe(false);
      expect(desktop.thumbHeight, `${label}: thumbnail height`).toBeLessThanOrEqual(128);
      expect(desktop.panelHeight, `${label}: hero height`).toBeLessThanOrEqual(260);
      await expectNoSidewaysScroll(page, `${label} 1440px`);

      for (const viewport of [PHONE, SMALL_PHONE]) {
        await page.setViewportSize(viewport);
        await page.goto(url, { waitUntil: "domcontentloaded" });
        const phone = await measureHero(page);
        const at = `${label} ${viewport.width}px`;
        // Same step as every other page heading on a phone (20px), not above it.
        expect(phone.titleSize, `${at}: h1 is the page-title step`).toBe(phone.pageTitleToken);
        expect(phone.titleLeading, `${at}: h1 leading`).toBeGreaterThanOrEqual(1.4);
        // Room at the sides: the panel shares the article card's edges (photo
        // and cover alike since 2027-01-02), and the title column is at least
        // 72% of the viewport (326 / 390 and 256 / 320). It was
        // 270 / 390 = 69% and 200 / 320 = 63%.
        expect(Math.abs(phone.panelLeft - phone.cardLeft), `${at}: panel left edge`).toBeLessThanOrEqual(1);
        expect(Math.abs(phone.panelRight - phone.cardRight), `${at}: panel right edge`).toBeLessThanOrEqual(1);
        expect(phone.cardLeft, `${at}: gap to the screen edge`).toBeGreaterThanOrEqual(12);
        expect(phone.titleWidth / phone.viewport, `${at}: title column share`).toBeGreaterThanOrEqual(0.72);
        // No facts row; the thumbnail sits in the panel's corner, clear of
        // the title, over a fainter texture.
        expect(phone.factRows, `${at}: no facts row in the hero`).toBe(0);
        expect(phone.thumbInsidePanel, `${at}: thumbnail sits on the panel`).toBe(true);
        expect(phone.thumbOverTitle, `${at}: thumbnail does not cover the title`).toBe(false);
        expect(phone.thumbHeight, `${at}: thumbnail height`).toBeLessThanOrEqual(52);
        expect(phone.initialsOpacity, `${at}: initials recede behind the title`).toBeLessThanOrEqual(0.1);
        expect(phone.initialsOpacity).toBeGreaterThan(0);
        await expectNoSidewaysScroll(page, at);
      }
    }
  }
});

async function categoryTop(page: Page) {
  return page.evaluate(() => {
    const visible = (element: Element) => element.getClientRects().length > 0;
    const hero = document.querySelector<HTMLElement>(".page-hero")!;
    const metrics = Array.from(hero.querySelectorAll<HTMLElement>(".page-hero-metric")).filter(visible);
    const card = Array.from(document.querySelectorAll<HTMLElement>("main article.card")).find(visible)!;
    const title = card.querySelector<HTMLElement>("h3.title")!.getBoundingClientRect();
    const tabbar = document.querySelector<HTMLElement>(".mobile-tabbar");
    const rss = Array.from(hero.querySelectorAll<HTMLElement>(".page-hero-actions a")).filter(visible);
    const heading = hero.querySelector<HTMLElement>("h1")!.getBoundingClientRect();
    return {
      heroHeight: hero.getBoundingClientRect().height,
      metricTops: Array.from(new Set(metrics.map((metric) => Math.round(metric.getBoundingClientRect().top)))),
      metricLefts: Array.from(new Set(metrics.map((metric) => Math.round(metric.getBoundingClientRect().left)))),
      metricCount: metrics.length,
      metricLabelsClipped: metrics.filter((metric) => {
        const label = metric.querySelector<HTMLElement>(":scope > span")!;
        return label.scrollWidth > label.clientWidth + 1;
      }).length,
      describedMetrics: metrics.filter((metric) => {
        const detail = document.getElementById(metric.getAttribute("aria-describedby") ?? "");
        return (detail?.textContent ?? "").trim().length > 0;
      }).length,
      actions: rss.map((action) => {
        const box = action.getBoundingClientRect();
        return { height: box.height, top: box.top, bottom: box.bottom };
      }),
      headingTop: heading.top,
      headingBottom: heading.bottom,
      cardTop: card.getBoundingClientRect().top,
      cardWidth: card.getBoundingClientRect().width,
      cardHasPicture: card.querySelector(".card-thumb.has-image") !== null,
      titleTop: title.top,
      titleBottom: title.bottom,
      // Category line of the phone row (first text of the row since 2026-12-27).
      categoryLineTop: card.querySelector<HTMLElement>(".card-kicker")!.getBoundingClientRect().top,
      foldBottom: tabbar && visible(tabbar) ? tabbar.getBoundingClientRect().top : window.innerHeight,
    };
  });
}

for (const path of [CATEGORY, `/en${CATEGORY}`]) {
  test(`category page shows the first article in the first phone screen (${path})`, async ({ page }) => {
    await page.setViewportSize(PHONE);
    await page.goto(path, { waitUntil: "domcontentloaded" });
    await expect(page.locator("main article.card:visible").first()).toBeVisible();
    const phone = await categoryTop(page);
    // 299px before: a full-width RSS button and a 2x2 grid of tiles.
    expect(phone.heroHeight, "390px hero height").toBeLessThanOrEqual(170);
    expect(phone.metricCount, "four metrics").toBe(4);
    expect(phone.metricTops, "the metrics are one row").toHaveLength(1);
    expect(phone.metricLabelsClipped, "metric labels are not cut").toBe(0);
    expect(phone.describedMetrics, "each metric keeps its definition for assistive technology").toBe(4);
    expect(phone.actions, "one feed action").toHaveLength(1);
    expect(phone.actions[0]!.height, "RSS touch height").toBeGreaterThanOrEqual(44);
    // The RSS button sits beside the page title, not on a row of its own.
    expect(phone.actions[0]!.top, "RSS shares the title row").toBeLessThan(phone.headingBottom);
    expect(phone.actions[0]!.bottom, "RSS shares the title row").toBeGreaterThan(phone.headingTop);
    // The first article's title is fully above the tab bar (it started at 632px of 788px before).
    expect(phone.titleBottom, "390px: first title is in the first screen").toBeLessThanOrEqual(phone.foldBottom);
    expect(phone.cardTop, "390px: first card top").toBeLessThanOrEqual(430);
    await expectNoSidewaysScroll(page, `${path} 390px`);

    await page.setViewportSize(SMALL_PHONE);
    await page.goto(path, { waitUntil: "domcontentloaded" });
    await expect(page.locator("main article.card:visible").first()).toBeVisible();
    const small = await categoryTop(page);
    expect(small.metricTops, "320px: the metrics are one row").toHaveLength(1);
    expect(small.metricLabelsClipped, "320px: metric labels are not cut").toBe(0);
    expect(small.actions[0]!.height, "320px: RSS touch height").toBeGreaterThanOrEqual(44);
    // 568px tall: the card started at 597px before, below the whole screen.
    expect(small.cardTop, "320px: first card starts above the tab bar").toBeLessThan(small.foldBottom);
    // Premise restated on 2026-12-26: the phone list card is picture-led
    // (tests/e2e/mobile-list-card.spec.ts), so the first thing of the first
    // article is its picture row and the title is the first text under it.
    // Until then the card began with its title, and this line required the
    // title itself to start above the tab bar; a 16:9 picture row (162px at
    // 320px) does not fit in the 80-90px between the card top and the tab bar
    // of a 568px screen. What is required now: the picture (or, without one,
    // the title) is what shows above the tab bar, and nothing but the picture
    // row and the text inset stands between the card top and the title.
    // Premise restated on 2026-12-27: the picture row is 1.905:1 (151.2px at
    // a 288px card, 162px at 16:9 before) and the text inset is 16px (11px
    // before), so the title starts 167.2px under the card top; the bound was
    // 162 + 12 = 174px.
    // Premise restated again on 2026-12-27 (list row "F"): the card begins
    // with its title again, beside a 96x72 picture, 16px under the row top,
    // so the bound is that inset alone (167.2px with the picture row before).
    expect(small.foldBottom - small.cardTop, "320px: the first article shows above the tab bar")
      .toBeGreaterThanOrEqual(64);
    // Premise restated on 2026-12-27 (category line): the row begins with a
    // 16px category line, 16px under the row top, and the title follows 4px
    // under it, so the title starts 36px under the row top (16px before).
    expect(small.categoryLineTop - small.cardTop, "320px: the category line is the first thing in the row")
      .toBeLessThanOrEqual(16.5);
    expect(small.titleTop - small.cardTop, "320px: the title follows the category line")
      .toBeLessThanOrEqual(36.5);
    if (!small.cardHasPicture) {
      expect(small.titleTop, "320px: first title starts above the tab bar").toBeLessThan(small.foldBottom);
    }
    await expectNoSidewaysScroll(page, `${path} 320px`);
  });
}

test("category page keeps its desktop hero: eyebrow, 2x2 metric tiles with their definitions", async ({ page }) => {
  await page.setViewportSize(DESKTOP);
  await page.goto(CATEGORY, { waitUntil: "domcontentloaded" });
  const desktop = await categoryTop(page);
  expect(desktop.metricTops, "two rows of tiles").toHaveLength(2);
  expect(desktop.metricLefts, "two columns of tiles").toHaveLength(2);
  await expect(page.locator(".page-hero .page-kicker")).toBeVisible();
  await expect(page.locator(".page-hero-metric-detail .i18n-ja").first()).toBeVisible();
  const detailBox = await page.locator(".page-hero-metric-detail").first().boundingBox();
  expect(detailBox!.width, "the definition is readable text, not clipped away").toBeGreaterThan(40);
  await expect(page.locator(".page-hero-actions a:visible")).toHaveCount(3);
  await expectNoSidewaysScroll(page, `${CATEGORY} 1440px`);
});

const JA_ONLY = ["推移", "直近30日", "今週", "先週", "記事一覧", "総数", "直近7日", "前週比", "1日平均", "新着順"];
const EN_ONLY = ["Trend", "Last 30 days", "This week", "Last week", "All articles", "Total", "Last 7d", "Vs prev 7d", "Avg/day", "Newest first"];

async function visibleLabels(page: Page): Promise<string> {
  // innerText leaves out the language that is not displayed.
  return page.evaluate(() => [".page-hero-metrics", "main .trend .trend-head", "main .section-header", "main .day-header"]
    .map((selector) => document.querySelector<HTMLElement>(selector)?.innerText ?? "")
    .join("\n")
    .toLowerCase());
}

test("category page labels follow the page language", async ({ page }) => {
  await page.setViewportSize(DESKTOP);
  await page.goto(CATEGORY, { waitUntil: "domcontentloaded" });
  await expect(page.locator("main .trend")).toBeVisible();
  const japanese = await visibleLabels(page);
  for (const label of JA_ONLY) expect(japanese, `Japanese page shows "${label}"`).toContain(label.toLowerCase());
  for (const label of EN_ONLY) expect(japanese, `Japanese page hides "${label}"`).not.toContain(label.toLowerCase());
  expect(japanese, "day counter unit").toMatch(/\d+ 件/);
  expect(japanese, "no English counter unit").not.toMatch(/\d+ (entries|total)/);
  await expect(page.locator(".page-hero-actions a", { hasText: "カテゴリ一覧" })).toBeVisible();

  await page.goto(`/en${CATEGORY}`, { waitUntil: "domcontentloaded" });
  await expect(page.locator("main .trend")).toBeVisible();
  const english = await visibleLabels(page);
  for (const label of EN_ONLY) expect(english, `English page shows "${label}"`).toContain(label.toLowerCase());
  for (const label of JA_ONLY) expect(english, `English page hides "${label}"`).not.toContain(label.toLowerCase());
  expect(english, "day counter unit").toMatch(/\d+ entries/);
  await expect(page.locator(".page-hero-actions a", { hasText: "All categories" })).toBeVisible();
});

test("home day counters follow the page language and keep counting hidden lanes", async ({ page }) => {
  await page.setViewportSize(DESKTOP);
  await page.goto("/", { waitUntil: "domcontentloaded" });
  const counter = page.locator(".hd-day-h .day-count").first();
  await expect(counter).toBeVisible();
  expect((await counter.innerText()).trim()).toMatch(/^\d+( \/ \d+)? 件$/);
  await page.goto("/en/", { waitUntil: "domcontentloaded" });
  expect((await page.locator(".hd-day-h .day-count").first().innerText()).trim()).toMatch(/^\d+( \/ \d+)? entries$/i);
});

test("home top stories wrap to two lines on phones and stay one line in the desktop side column", async ({ page }) => {
  for (const viewport of [PHONE, SMALL_PHONE]) {
    for (const path of ["/", "/en/"]) {
      await page.setViewportSize(viewport);
      await page.goto(path, { waitUntil: "domcontentloaded" });
      const titles = page.locator(".ticker-panel .board .b-title:visible");
      const count = await titles.count();
      test.skip(count === 0, "today's board has no rows");
      // Whatever today's titles are, one row carries a title too long for two lines.
      await titles.first().evaluate((node) => {
        node.textContent = "二行に収まらない長い見出しでも右端で切れずに折り返すことを確かめるための確認用タイトルです。".repeat(3);
      });
      // Rank, lane and title share one text flow of at most two lines, so a
      // wrapped row stays as tall as the old lane-row-plus-title-row one and
      // the digest keeps its phone height budget (smoke: 1150px).
      const rows = await titles.evaluateAll((nodes) => nodes.map((node) => {
        const row = node.closest<HTMLElement>("a.b-row")!;
        const item = row.closest<HTMLElement>("li")!;
        const style = getComputedStyle(row);
        item.scrollIntoView({ block: "center", behavior: "instant" });
        const itemBox = item.getBoundingClientRect();
        const corner = document.elementFromPoint(itemBox.left + 3, itemBox.top + 3);
        const titleStyle = getComputedStyle(node);
        return {
          whiteSpace: titleStyle.whiteSpace,
          clamp: style.webkitLineClamp,
          titleClamp: titleStyle.webkitLineClamp,
          titleLines: Math.round(node.getBoundingClientRect().height / parseFloat(titleStyle.lineHeight)),
          titleCutSideways: node.scrollWidth > node.clientWidth + 1,
          titleOverflowsDown: node.scrollHeight > node.clientHeight + 1,
          lines: Math.round(row.getBoundingClientRect().height / parseFloat(style.lineHeight)),
          itemHeight: itemBox.height,
          cutSideways: row.scrollWidth > row.clientWidth + 1,
          overflowsDown: row.scrollHeight > row.clientHeight + 1,
          laneBeforeTitle: row.querySelector(".b-cat")!.getBoundingClientRect().left
            < node.getBoundingClientRect().right,
          cornerIsLink: corner?.closest("a.b-row") === row,
        };
      }));
      const at = `${path} ${viewport.width}px`;
      if (viewport.width <= 320) {
        // The digest is at most 300px wide here, so the narrow layout it
        // shares with the desktop side column applies: lane dot row, then a
        // title clamped to two lines of its own.
        for (const row of rows) {
          expect(row.whiteSpace, `${at}: titles wrap`).toBe("normal");
          expect(row.titleClamp, `${at}: two-line clamp`).toBe("2");
          expect(row.titleLines, `${at}: at most two lines`).toBeLessThanOrEqual(2);
          expect(row.titleCutSideways, `${at}: nothing is cut at the right edge`).toBe(false);
          expect(row.cornerIsLink, `${at}: the row padding is part of the link`).toBe(true);
        }
        expect(rows[0]!.titleLines, `${at}: a long title fills two lines`).toBe(2);
        expect(rows[0]!.titleOverflowsDown, `${at}: the long title is clamped`).toBe(true);
        await expectNoSidewaysScroll(page, at);
        continue;
      }
      for (const row of rows) {
        expect(row.whiteSpace, `${at}: titles wrap`).toBe("normal");
        expect(row.clamp, `${at}: two-line clamp`).toBe("2");
        expect(row.lines, `${at}: at most two lines`).toBeLessThanOrEqual(2);
        expect(row.lines, `${at}: the row is not collapsed`).toBeGreaterThanOrEqual(1);
        expect(row.itemHeight, `${at}: a row is no taller than the old two-row one`).toBeLessThanOrEqual(58);
        expect(row.cutSideways, `${at}: nothing is cut at the right edge`).toBe(false);
        expect(row.laneBeforeTitle, `${at}: the lane chip stays on the row`).toBe(true);
        expect(row.cornerIsLink, `${at}: the row padding is part of the link`).toBe(true);
      }
      expect(rows[0]!.lines, `${at}: a long title fills two lines`).toBe(2);
      // The rest of a longer title is clamped (ellipsis), not spilled.
      expect(rows[0]!.overflowsDown, `${at}: the long title is clamped`).toBe(true);
      await expectNoSidewaysScroll(page, at);
    }
  }

  // Desktop side column: one line at rest, expanded in place on hover (unchanged).
  await page.setViewportSize(DESKTOP);
  await page.goto("/", { waitUntil: "domcontentloaded" });
  const desktopTitles = page.locator(".ticker-panel .board .b-title:visible");
  if ((await desktopTitles.count()) > 0) {
    const rest = await desktopTitles.evaluateAll((nodes) => nodes.map((node) => getComputedStyle(node).whiteSpace));
    expect(new Set(rest), "desktop rows stay one line at rest").toEqual(new Set(["nowrap"]));
  }
});

async function openList(page: Page, viewport: { width: number; height: number }): Promise<Locator> {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "share", {
      configurable: true,
      value: async (data: ShareData) => { window.capturedCardShare = data; },
    });
    Object.defineProperty(navigator, "canShare", { configurable: true, value: () => true });
  });
  await page.setViewportSize(viewport);
  await page.goto(CATEGORY, { waitUntil: "domcontentloaded" });
  await expect(page.locator("html")).toHaveAttribute("data-panel-click-ready", "true");
  // A card with a summary: the summary and the reading-priority row are panel surface.
  const card = page.locator(`${LIST_CARD}[data-summary-state="ready"]:visible`).first();
  await expect(card).toBeVisible();
  return card;
}

async function expectFollowsTitle(page: Page, card: Locator, click: () => Promise<void>): Promise<void> {
  const titleLink = card.locator("h3.title a");
  const href = await titleLink.getAttribute("href");
  expect(href, "the card title has a destination").toBeTruthy();
  if ((await card.getAttribute("data-detail-destination")) === "source") {
    const [popup] = await Promise.all([page.waitForEvent("popup"), click()]);
    expect(popup.url()).toBe(href);
    await popup.close();
  } else {
    await Promise.all([page.waitForURL((url) => url.pathname === new URL(href!, url).pathname), click()]);
  }
}

test("a click on an article list card's own surface opens the article", async ({ page }) => {
  const card = await openList(page, DESKTOP);
  await expect(card).toHaveCSS("cursor", "pointer");
  // Bare padding at the card's top-left corner: no child element is there.
  await expectFollowsTitle(page, card, () => card.click({ position: { x: 4, y: 4 } }));

  const again = await openList(page, DESKTOP);
  await expectFollowsTitle(page, again, () => again.locator(".summary:visible .s-text").first().click());
});

test("a tap on an article list card opens the article on a phone", async ({ page }) => {
  // Surface restated on 2026-12-26: the phone card no longer displays the
  // reading-priority row (`.card-insight`) this test tapped, so the same
  // judgment is made on the two surfaces the picture-led phone card has: the
  // badge row and the picture.
  const card = await openList(page, PHONE);
  await expect(card.locator(".card-insight")).toBeHidden();
  await expectFollowsTitle(page, card, () => card.locator(".meta").click({ position: { x: 3, y: 3 } }));

  const again = await openList(page, PHONE);
  const thumb = again.locator(".card-thumb");
  await expect(thumb).toBeVisible();
  await expectFollowsTitle(page, again, () => thumb.click({ position: { x: 12, y: 2 } }));
});

test("controls inside a list card keep their own behaviour", async ({ page }) => {
  const card = await openList(page, DESKTOP);
  const startUrl = page.url();
  let popups = 0;
  page.on("popup", () => { popups += 1; });

  await card.locator("[data-article-share]").click();
  await expect.poll(() => page.evaluate(() => window.capturedCardShare?.url ?? "")).not.toBe("");
  expect(page.url(), "share does not navigate").toBe(startUrl);
  expect(popups, "share opens nothing").toBe(0);

  // Ending a text selection on the summary is not a click on the card.
  await card.locator(".summary:visible .s-text").first().evaluate((node) => {
    const range = document.createRange();
    range.selectNodeContents(node);
    const selection = window.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
    node.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 }));
  });
  expect(page.url(), "a selection does not navigate").toBe(startUrl);
  expect(popups).toBe(0);
  expect(await page.evaluate(() => window.getSelection()!.toString().length), "the selection is kept").toBeGreaterThan(0);
  await page.evaluate(() => window.getSelection()!.removeAllRanges());

  // A tag chip is its own link: it goes to the tag page, not to the article.
  const tag = card.locator(".tag-row a.tag-chip").first();
  if ((await tag.count()) > 0) {
    const tagHref = await tag.getAttribute("href");
    await Promise.all([
      page.waitForURL((url) => url.pathname.startsWith(new URL(tagHref!, url).pathname.replace(/\/$/, ""))),
      tag.click(),
    ]);
  }
});

test("a click outside a card goes nowhere", async ({ page }) => {
  // Regression guard: the script's ready flag once shared the panel marker's
  // attribute name on <html>, which made the whole page one panel.
  for (const path of [CATEGORY, "/"]) {
    await openList(page, DESKTOP);
    if (path !== CATEGORY) await page.goto(path, { waitUntil: "domcontentloaded" });
    await expect(page.locator("html")).toHaveAttribute("data-panel-click-ready", "true");
    await expect(page.locator("html")).not.toHaveAttribute("data-panel-click");
    const startUrl = page.url();
    let popups = 0;
    page.on("popup", () => { popups += 1; });
    const outside = path === CATEGORY
      ? ["main .section-header h2", "main .day-header", ".page-hero h1"]
      : [".timeline-section .section-header h2", "section.banner h1"];
    for (const selector of outside) {
      const target = page.locator(selector).first();
      await expect(target, `${path} ${selector}`).toBeVisible();
      await target.click({ position: { x: 2, y: 2 } });
    }
    await page.waitForTimeout(300);
    expect(page.url(), `${path}: clicks outside cards do not navigate`).toBe(startUrl);
    expect(popups, `${path}: clicks outside cards open nothing`).toBe(0);
  }
});

test("the card title stays the one keyboard stop for the article and is not announced twice", async ({ page }) => {
  const card = await openList(page, DESKTOP);
  // The panel itself is not a second link or focus stop.
  const semantics = await card.evaluate((node) => ({
    role: node.getAttribute("role"),
    tabindex: node.getAttribute("tabindex"),
    label: node.getAttribute("aria-label"),
    headingLinks: node.querySelectorAll("h3 a[href]").length,
  }));
  expect(semantics.role, "no link role on the panel").toBeNull();
  expect(semantics.label, "no second accessible name on the panel").toBeNull();
  expect(semantics.tabindex === null || semantics.tabindex === "-1", "the panel is not in the tab order").toBe(true);
  expect(semantics.headingLinks, "one title link").toBe(1);

  // Reachable with Tab alone, then Enter opens it.
  const titleLink = card.locator("h3.title a");
  await page.locator("main").evaluate((main) => {
    main.setAttribute("tabindex", "-1");
    (main as HTMLElement).focus();
  });
  let reached = false;
  for (let presses = 0; presses < 40 && !reached; presses += 1) {
    await page.keyboard.press("Tab");
    reached = await titleLink.evaluate((link) => link === document.activeElement);
  }
  expect(reached, "Tab reaches the card title link").toBe(true);
  await expectFollowsTitle(page, card, () => page.keyboard.press("Enter"));
});

test("a digest row opens its story from the summary with a mouse", async ({ page }) => {
  await page.setViewportSize(DESKTOP);
  await page.goto("/digest/", { waitUntil: "domcontentloaded" });
  const row = page.locator(".md-item[data-panel-click]").first();
  test.skip((await row.count()) === 0, "the digest has no stories for this build's data");
  const href = await row.locator("h3 a").getAttribute("href");
  const summary = row.locator(".md-summary:visible").first();
  test.skip((await summary.count()) === 0, "the first digest row has no summary");
  await Promise.all([
    page.waitForURL((url) => url.pathname === new URL(href!, url).pathname),
    summary.click({ position: { x: 5, y: 5 } }),
  ]);
});
