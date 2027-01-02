import { readFileSync } from "node:fs";
import type { Page } from "@playwright/test";
import { expect, test } from "./hermetic-test.ts";
import { readBodyStorageFromDisk } from "../../scripts/body-storage-node.mjs";
import { isAddressableDetailEntry, type DetailAddressableEntry } from "../../web/src/lib/detail-addressability.ts";

// Motion and reading measure of 2027-01-02 (motion.css, motion-client.ts,
// .entry-detail in e/[id].astro).
const entries = (JSON.parse(readFileSync("data/index.json", "utf8")) as { entries: (DetailAddressableEntry & { id: string })[] }).entries;
const bodies = (readBodyStorageFromDisk() as { bodies: Record<string, { bodyJa?: string; bodyEn?: string }> }).bodies;
const article = entries.find((entry) => {
  const body = bodies[entry.id];
  return isAddressableDetailEntry(entry)
    && (body?.bodyJa?.match(/^## /gm)?.length ?? 0) >= 3
    && Boolean(body?.bodyEn);
})!;

const waiting = (page: Page) => page.locator('[data-enter="wait"]').count();

test("cards below the first screen arrive once on scroll and end as plain cards", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await expect.poll(() => waiting(page)).toBeGreaterThan(0);

  // Nothing the reader can already see waits, and waiting text is not gone.
  const first = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>('[data-enter="wait"]')].map((node) => ({
    top: node.getBoundingClientRect().top,
    opacity: Number(getComputedStyle(node).opacity),
  })));
  expect(Math.min(...first.map((item) => item.top))).toBeGreaterThanOrEqual(900);
  expect(Math.min(...first.map((item) => item.opacity))).toBeGreaterThanOrEqual(0.4);

  const card = page.locator('.hd-card[data-enter="wait"]').first();
  const id = await card.getAttribute("data-entry-id");
  const target = page.locator(`.hd-card[data-entry-id="${id}"]`).first();
  await target.evaluate((node) => node.scrollIntoView({ block: "center", behavior: "instant" }));
  await expect(target).not.toHaveAttribute("data-enter", /.*/);
  await expect(target).toHaveCSS("opacity", "1");

  // Once: leaving and coming back does not replay it.
  await page.evaluate(() => scrollTo({ top: 0, behavior: "instant" }));
  await target.evaluate((node) => node.scrollIntoView({ block: "center", behavior: "instant" }));
  await expect(target).not.toHaveAttribute("data-enter", /.*/);
});

test("a card title cannot be scrolled inside its three-line box", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  const titles = await page.locator(".hd-card:visible .hd-t").evaluateAll((nodes) => nodes.map((node) => {
    node.scrollTop = 40;
    return { longer: node.scrollHeight > node.clientHeight + 1, scrolled: node.scrollTop };
  }));
  // Premise: some title is longer than its box, or there is nothing to scroll.
  expect(titles.some((title) => title.longer)).toBe(true);
  expect(titles.filter((title) => title.scrolled !== 0)).toEqual([]);
});

test("a tap right after Back opens the article", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/c/claude/");
  const card = page.locator('main article.card[data-detail-destination="internal"]:has(.card-thumb):has(.tag-chip[href])').first();
  for (let round = 0; round < 4; round++) {
    await expect(page.locator("html")).toHaveAttribute("data-panel-click-ready", "true");
    await card.locator(".tag-chip[href]").first().click();
    await page.waitForURL((url) => url.pathname !== "/c/claude/");
    await page.goBack();
    await expect(card).toBeVisible();
    // What a tap on the picture reaches, at once: the card, not a page-wide layer.
    const reached = await card.evaluate((node) => {
      node.scrollIntoView({ block: "center", behavior: "instant" });
      const box = node.querySelector(".card-thumb")!.getBoundingClientRect();
      return node.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2));
    });
    expect(reached, `round ${round + 1}`).toBe(true);
  }
});

test("a section heading's text never moves or fades, only its bar does", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/e/${article.id}/`);
  const heading = page.locator('.ed-body-prose.i18n-ja .ed-sec-h[data-enter="wait"]').first();
  await expect(heading).toHaveCSS("opacity", "1");
  await expect(heading).toHaveCSS("transform", "none");
  const last = page.locator(".ed-body-prose.i18n-ja .ed-sec-h").last();
  await last.scrollIntoViewIfNeeded();
  await expect(last).not.toHaveAttribute("data-enter", /.*/);
});

test("reduced motion: nothing waits, runs or changes on hover", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setViewportSize({ width: 1440, height: 900 });
  for (const path of ["/", `/e/${article.id}/`]) {
    await page.goto(path);
    await page.evaluate(() => scrollTo({ top: 2000, behavior: "instant" }));
    await page.waitForTimeout(100);
    await expect(page.locator("[data-enter], [data-media-enter]"), path).toHaveCount(0);
    const running = await page.evaluate(() => document.getAnimations().map((animation) =>
      (animation as CSSAnimation).animationName ?? (animation as CSSTransition).transitionProperty)
      .filter((name) => name?.startsWith("motion-")));
    expect(running, path).toEqual([]);
  }
  await page.goto("/");
  const card = page.locator(".hd-card:visible").first();
  await card.hover();
  await expect(card).toHaveCSS("transform", "none");

  await page.goto(`/e/${article.id}/`);
  await page.locator(".ed-meta-details > summary").click();
  await expect(page.locator(".ed-meta-strip")).toHaveCSS("animation-name", "none");
  await expect(page.locator(".ed-hero-img, .hd-ahead").first()).toHaveCSS("animation-name", "none");
});

test("switching reduced motion on releases what was still waiting", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await expect.poll(() => waiting(page)).toBeGreaterThan(0);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect(page.locator("[data-enter]")).toHaveCount(0);
});

test("the article column is at most 40 full-width characters, on one edge with its blocks", async ({ page }) => {
  for (const [width, minimum, maximum] of [[1440, 38, 40], [2000, 38, 40], [948, 38, 40], [390, 22, 23]] as const) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(`/e/${article.id}/`);
    // On a wide screen the summary stands beside the picture, above the column.
    const blocks = [...(width <= 820 ? [".ed-tldr"] : []), ".ed-topics", ".ed-meta-details"];
    const measured = await page.evaluate((selectors) => {
      const paragraph = document.querySelector<HTMLElement>(".ed-body-prose.i18n-ja p")!;
      const box = paragraph.getBoundingClientRect();
      const edges = selectors.map((selector) => {
        const rect = document.querySelector(selector)?.getBoundingClientRect();
        return rect ? [rect.left - box.left, rect.right - box.right] : [0, 0];
      }).flat();
      return { characters: box.width / parseFloat(getComputedStyle(paragraph).fontSize), edges };
    }, blocks);
    expect(measured.characters, `${width}px`).toBeGreaterThanOrEqual(minimum);
    expect(measured.characters, `${width}px`).toBeLessThanOrEqual(maximum + 0.01);
    for (const edge of measured.edges) expect(Math.abs(edge), `${width}px: shared edges`).toBeLessThanOrEqual(1);
  }
});

// Owner feedback 2027-01-02: "the article information is at the top and the
// way to the body is too long". The body starts on the first screen: on a
// desktop with several lines to read, on a phone above the tab bar. The limits
// leave room for a title one line longer than the fixture's (measured on
// /e/4874b9e8eb2bc3ce/: 533px of 900, 713px of 844; they were 916 and 1231).
test("the body starts on the first screen, under a compact title block", async ({ page }) => {
  for (const [width, height, limit] of [[1440, 900, 620], [390, 844, 760]] as const) {
    await page.setViewportSize({ width, height });
    await page.goto(`/e/${article.id}/`);
    const measured = await page.evaluate(() => {
      const shown = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)]
        .find((node) => node.getClientRects().length > 0);
      const bottom = (selector: string) => shown(selector)?.getBoundingClientRect().bottom ?? null;
      const top = (selector: string) => shown(selector)?.getBoundingClientRect().top ?? null;
      const tabbar = shown(".mobile-tabbar");
      return {
        title: bottom("h1.ed-title"),
        source: top(".ed-src-name"),
        published: top(".ed-published"),
        summary: top(".ed-tldr"),
        summaryPoints: document.querySelectorAll(".ed-tldr-body.i18n-ja li").length,
        body: top(".ed-body-prose.i18n-ja > p, .ed-body-prose.i18n-ja > h2"),
        actions: top(".ed-action-strip"),
        bodyEnd: bottom(".ed-body"),
        screenEnd: tabbar ? tabbar.getBoundingClientRect().top : innerHeight,
      };
    });
    const at = `${width}px`;
    // Nothing is dropped to get there: source, date and the summary still
    // come before the body, in that order.
    for (const key of ["title", "source", "published", "summary", "body"] as const) {
      expect(measured[key], `${at}: ${key} is shown`).not.toBeNull();
    }
    expect(measured.source!, `${at}: the source follows the title`).toBeGreaterThanOrEqual(measured.title!);
    expect(measured.summary!, `${at}: the summary follows the byline`).toBeGreaterThan(measured.published!);
    expect(measured.body!, `${at}: the body follows the summary`).toBeGreaterThan(measured.summary!);
    expect(measured.summaryPoints, `${at}: the summary keeps its points`).toBeGreaterThanOrEqual(2);
    expect(measured.body!, `${at}: the body starts on the first screen`).toBeLessThanOrEqual(limit);
    expect(measured.screenEnd - measured.body!, `${at}: at least one line of body above the fold`)
      .toBeGreaterThanOrEqual(28);
    // The link to the original follows the reading instead of preceding it.
    expect(measured.actions!, `${at}: the source action follows the body`).toBeGreaterThanOrEqual(measured.bodyEnd! - 1);
  }
});

test("the opening letter matches the rest of the body, and sections carry their number", async ({ page }) => {
  for (const { lang, width, height } of [
    { lang: "ja", width: 1440, height: 900 },
    { lang: "ja", width: 390, height: 844 },
    { lang: "en", width: 1440, height: 900 },
    { lang: "en", width: 390, height: 844 },
  ]) {
    await page.setViewportSize({ width, height });
    await page.goto(`${lang === "en" ? "/en" : ""}/e/${article.id}/`);
    const at = `${lang} ${width}px`;
    await expect(page.locator(`.ed-body-prose.i18n-${lang}`), at).toBeVisible();
    const state = await page.evaluate((code) => {
      const prose = document.querySelector<HTMLElement>(`.ed-body-prose.i18n-${code}`)!;
      const first = prose.querySelector<HTMLElement>(":scope > p")!;
      const letter = getComputedStyle(first, "::first-letter");
      const body = getComputedStyle(first);
      const headings = [...prose.querySelectorAll<HTMLElement>(".ed-sec-h")];
      return {
        float: letter.float,
        letter: [letter.fontSize, letter.color, letter.fontWeight],
        body: [body.fontSize, body.color, body.fontWeight],
        numbers: headings.map((heading) => getComputedStyle(heading, "::before").content),
        headingTexts: headings.map((heading) => heading.textContent ?? ""),
        overflow: document.documentElement.scrollWidth - innerWidth,
      };
    }, lang);
    // No drop cap (site owner, 2027-01-02): size, colour and weight are the paragraph's.
    expect(state.float, at).toBe("none");
    expect(state.letter, at).toEqual(state.body);
    expect(state.body[0], at).toBe("16px");
    expect(state.overflow, at).toBeLessThanOrEqual(0);
    if (lang === "ja") expect(state.numbers.length, at).toBeGreaterThanOrEqual(3);
    for (const number of state.numbers) expect(number).toMatch(/^counter\(ed-section, decimal-leading-zero\)/);
    // The number is drawn, not typed: the heading's own text has none.
    for (const text of state.headingTexts) expect(text).not.toMatch(/^\s*\d{2}\s/);
  }
});

test("the summary is on the first desktop screen and a tag is linked once per article", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`/e/${article.id}/`);
  expect(await page.locator(".ed-tldr").evaluate((node) => node.getBoundingClientRect().top)).toBeLessThan(900);
  const hrefs = await page.locator(".ed-body-prose.i18n-ja a.kw").evaluateAll((links) =>
    links.map((link) => link.getAttribute("href")));
  expect(new Set(hrefs).size).toBe(hrefs.length);
});
