import type { Page } from "@playwright/test";
import { expect, test } from "./hermetic-test.ts";

// Rendered half of the 2026-12-28 follow-up to the design audit of
// 2026-12-27 (the stylesheet half is tests/type-floor.test.ts):
//   1. no interface text under 12px, in Japanese and in English
//   2. the card tags are 44px touch targets and the targets of neighbours do
//      not overlap; the category filter is 44px for a touch pointer above
//      768px and, in the folded phone panel, 44px rows for every pointer
//   3. the list card title is 16px at every width, under the section heading
//      and above the summary (above the meta row on the list row, <=720px)
//   4. raising the lettering did not push any page sideways
// Measured before the change at 1440px: badges 9.5-9.8px, tab bar label
// 10.5px, filter chips 28px (30px on phones), card tags 21.5px (30.6px on
// phones), list card title 15.2px (14px at 593-720px).

const FLOOR = 12;

async function expectNoSidewaysScroll(page: Page, label: string): Promise<void> {
  const widths = await page.evaluate(() => ({
    document: document.documentElement.scrollWidth,
    body: document.body.scrollWidth,
    viewport: window.innerWidth,
  }));
  expect(widths.document, `${label}: document fits the viewport`).toBeLessThanOrEqual(widths.viewport);
  expect(widths.body, `${label}: body fits the viewport`).toBeLessThanOrEqual(widths.viewport);
}

/**
 * Rendered text under the floor, as "selector @size «sample»". Not lettering
 * of the interface, and so not counted:
 *   - text inside an SVG picture (the category cover of a card without a photo)
 *   - text set relative to the sentence it sits in: a citation number
 *     (`.ed-cite`), the arrow of an external link, inline `code`
 *   - `font-size: 0`, which hides the name behind a colour dot
 * No interface lettering is excepted: the two lane links of the Research
 * card on /categories/ (8-10.5px, the one exception at first) are 12px too.
 */
async function smallText(page: Page): Promise<{ checked: number; small: string[] }> {
  return page.evaluate((floor) => {
    const small = new Map<string, number>();
    let checked = 0;
    const seen = new Set<Element>();
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const text = (walker.currentNode.textContent ?? "").trim();
      const element = walker.currentNode.parentElement;
      if (!text || !element || seen.has(element)) continue;
      seen.add(element);
      if (element.closest("svg, .ed-cite, .external-link-hint-icon, code, script, style, noscript")) continue;
      if (element.getClientRects().length === 0) continue;
      const style = getComputedStyle(element);
      const rect = element.getBoundingClientRect();
      if (style.visibility === "hidden" || rect.width <= 1 || rect.height <= 1) continue;
      const size = parseFloat(style.fontSize);
      if (size === 0) continue;
      checked += 1;
      if (size >= floor - 0.01) continue;
      const name = `${element.parentElement?.className ?? ""} > ${element.tagName.toLowerCase()}.${String(element.className)} @${size}px «${text.slice(0, 16)}»`;
      small.set(name, (small.get(name) ?? 0) + 1);
    }
    return { checked, small: [...small.entries()].map(([name, count]) => `${name} x${count}`) };
  }, FLOOR);
}

const FLOOR_PAGES = [
  "/",
  "/c/claude/",
  "/arxiv/",
  "/categories/",
  "/status/",
  "/archive/",
  "/glossary/",
  "/knowledge/",
  "/digest/",
  "/about/",
  "/writers/",
  "/search/",
] as const;

for (const lang of ["ja", "en"] as const) {
  for (const viewport of [
    { name: "320px phone", width: 320, height: 568 },
    { name: "390px phone", width: 390, height: 844 },
    { name: "656px tablet", width: 656, height: 900 },
    { name: "1440px desktop", width: 1440, height: 900 },
  ]) {
    test(`no interface text under 12px and no sideways scroll (${lang}, ${viewport.name})`, async ({ page }) => {
      test.setTimeout(120_000);
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      const prefix = lang === "en" ? "/en" : "";
      for (const path of FLOOR_PAGES) {
        await page.goto(`${prefix}${path}`, { waitUntil: "load" });
        const label = `${prefix}${path} ${viewport.name}`;
        const result = await smallText(page);
        // An empty page would pass without measuring anything.
        expect(result.checked, `${label}: text was measured`).toBeGreaterThan(20);
        expect(result.small, `${label}: text under ${FLOOR}px`).toEqual([]);
        await expectNoSidewaysScroll(page, label);
      }
    });
  }
}

test("article page has no interface text under 12px", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/", { waitUntil: "domcontentloaded" });
  const href = await page.locator('article.card.hd-card h3 a[href^="/e/"]').first().getAttribute("href");
  expect(href, "home links to an article page").toBeTruthy();
  for (const viewport of [{ width: 390, height: 844 }, { width: 1440, height: 900 }]) {
    await page.setViewportSize(viewport);
    await page.goto(href!, { waitUntil: "load" });
    const result = await smallText(page);
    expect(result.checked).toBeGreaterThan(20);
    expect(result.small, `${href} ${viewport.width}px: text under ${FLOOR}px`).toEqual([]);
    await expectNoSidewaysScroll(page, `${href} ${viewport.width}px`);
  }
});

interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

function overlapping(boxes: Box[]): number {
  let count = 0;
  for (let a = 0; a < boxes.length; a += 1) {
    for (let b = a + 1; b < boxes.length; b += 1) {
      const first = boxes[a]!;
      const second = boxes[b]!;
      const x = Math.min(first.right, second.right) - Math.max(first.left, second.left);
      const y = Math.min(first.bottom, second.bottom) - Math.max(first.top, second.top);
      if (x > 0.5 && y > 0.5) count += 1;
    }
  }
  return count;
}

async function filterChips(page: Page): Promise<Array<Box & { clipped: boolean; font: number }>> {
  return page.locator(".cat-filter-chip").evaluateAll((chips) => chips
    .filter((chip) => chip.getClientRects().length > 0)
    .map((chip) => {
      const rect = chip.getBoundingClientRect();
      const name = chip.querySelector<HTMLElement>(".cat-filter-name");
      return {
        left: rect.left,
        top: rect.top,
        right: rect.right,
        bottom: rect.bottom,
        width: rect.width,
        height: rect.height,
        clipped: name ? name.scrollWidth > name.clientWidth + 1 : false,
        font: parseFloat(getComputedStyle(chip).fontSize),
      };
    }));
}

for (const viewport of [
  { name: "320px phone", width: 320, height: 568 },
  { name: "390px phone", width: 390, height: 844 },
  { name: "720px tablet", width: 720, height: 900 },
]) {
  // The folded phone panel has 44px rows, 8px apart (30px rows, 4px apart
  // until 2026-12-28; the opened panel is 421px and may take 425px,
  // tests/e2e/smoke.spec.ts). Required here: 44px chips, 12px names shown in
  // full, and a tap in the gap above or below a chip still reaches that chip
  // (44px chip + 4px on each side).
  test(`category filter chips show 12px names in full and take the taps around them (${viewport.name})`, async ({ page }) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    for (const path of ["/", "/en/"]) {
      await page.goto(path, { waitUntil: "load" });
      const toggle = page.locator("[data-category-filter-toggle]");
      await expect(toggle).toBeVisible();
      await toggle.click();
      await expect(toggle).toHaveAttribute("aria-expanded", "true");
      const chips = await filterChips(page);
      const label = `${path} ${viewport.name}`;
      expect(chips.length, `${label}: the filter lists its categories`).toBeGreaterThanOrEqual(10);
      for (const chip of chips) {
        expect(chip.height, `${label}: chip height`).toBeGreaterThanOrEqual(44);
        expect(chip.width, `${label}: chip width`).toBeGreaterThanOrEqual(44);
        expect(chip.font, `${label}: chip lettering`).toBeGreaterThanOrEqual(FLOOR);
        expect(chip.clipped, `${label}: category name is shown in full`).toBe(false);
      }
      expect(overlapping(chips), `${label}: chips do not overlap`).toBe(0);
      const missed = await page.locator(".cat-filter-chip").evaluateAll((elements) => {
        const out: string[] = [];
        for (const chip of elements.filter((element) => element.getClientRects().length > 0)) {
          chip.scrollIntoView({ block: "center" });
          const rect = chip.getBoundingClientRect();
          const x = rect.left + rect.width / 2;
          // 1px and 3px into the 4px band: hit testing works on whole pixels
          // and the chips sit at fractional offsets, so the band's outer edge
          // is not probed.
          for (const [where, y] of [
            ["1px above", rect.top - 1],
            ["3px above", rect.top - 3],
            ["1px below", rect.bottom + 1],
            ["3px below", rect.bottom + 3],
          ] as const) {
            if (document.elementFromPoint(x, y)?.closest(".cat-filter-chip") !== chip) {
              out.push(`${(chip.textContent ?? "").trim().slice(0, 16)} ${where}`);
            }
          }
        }
        return out;
      });
      expect(missed, `${label}: a tap in the gap above or below a chip reaches it`).toEqual([]);
      await expectNoSidewaysScroll(page, label);
    }
  });
}

test("with a mouse the desktop filter keeps its dense rows, at least 24px", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/", { waitUntil: "load" });
  expect(await page.evaluate(() => matchMedia("(pointer: coarse)").matches), "a mouse pointer").toBe(false);
  const chips = await filterChips(page);
  expect(chips.length).toBeGreaterThanOrEqual(10);
  for (const chip of chips) {
    expect(chip.height, "chip height with a mouse").toBeGreaterThanOrEqual(24);
    expect(chip.height, "the rail row stays dense with a mouse").toBeLessThan(44);
    expect(chip.font).toBeGreaterThanOrEqual(FLOOR);
  }
  expect(overlapping(chips)).toBe(0);
});

test("with a touch pointer the desktop filter and the card tags are 44px targets", async ({ browser }) => {
  const context = await browser.newContext({
    viewport: { width: 1280, height: 900 },
    hasTouch: true,
    isMobile: true,
  });
  try {
    const page = await context.newPage();
    await page.route(
      (url) => /^https?:$/.test(url.protocol) && !["127.0.0.1", "localhost"].includes(url.hostname),
      (route) => (route.request().resourceType() === "image" ? route.abort() : route.fallback()),
    );
    await page.goto("/", { waitUntil: "load" });
    expect(await page.evaluate(() => matchMedia("(pointer: coarse)").matches), "a touch pointer").toBe(true);
    const width = await page.evaluate(() => window.innerWidth);
    expect(width, "the layout is wider than the phone and tablet widths").toBeGreaterThan(768);
    const chips = await filterChips(page);
    expect(chips.length).toBeGreaterThanOrEqual(10);
    for (const chip of chips) expect(chip.height, "chip height with a touch pointer").toBeGreaterThanOrEqual(44);
    expect(overlapping(chips)).toBe(0);
    await expectNoSidewaysScroll(page, "/ touch 1280px");

    await page.goto("/c/claude/", { waitUntil: "load" });
    const tags = await tagTargets(page);
    expect(tags.length, "the list has tags").toBeGreaterThan(0);
    for (const tag of tags) expect(tag.target.height, "tag target with a touch pointer").toBeGreaterThanOrEqual(43.5);
    await expectNoSidewaysScroll(page, "/c/claude/ touch 1280px");
  } finally {
    await context.close();
  }
});

interface TagTarget {
  card: number;
  chip: Box;
  target: Box;
  font: number;
  hitAbove: boolean;
  hitBelow: boolean;
}

/** Each visible card tag: its box, its hit box (chip plus `::after`), and what a tap just outside the chip lands on. */
async function tagTargets(page: Page): Promise<TagTarget[]> {
  return page.evaluate(() => {
    const cards = Array.from(document.querySelectorAll<HTMLElement>("main article.card"))
      .filter((card) => card.getClientRects().length > 0)
      .slice(0, 12);
    const found: TagTarget[] = [];
    cards.forEach((card, index) => {
      for (const chip of card.querySelectorAll<HTMLElement>(".tag-chip[href]")) {
        if (chip.getClientRects().length === 0) continue;
        chip.scrollIntoView({ block: "center" });
        const rect = chip.getBoundingClientRect();
        const after = getComputedStyle(chip, "::after");
        const grows = after.content !== "none" && after.position === "absolute";
        const top = grows ? parseFloat(after.top) : 0;
        const left = grows ? parseFloat(after.left) : 0;
        const bottom = grows ? parseFloat(after.bottom) : 0;
        const right = grows ? parseFloat(after.right) : 0;
        // The pseudo-element is placed from the padding box (1px inside the border).
        const border = parseFloat(getComputedStyle(chip).borderTopWidth);
        // Page coordinates: each chip is scrolled into view before it is
        // measured, so viewport coordinates of two chips are not comparable.
        const target = {
          left: rect.left + window.scrollX + border + left,
          top: rect.top + window.scrollY + border + top,
          right: rect.right + window.scrollX - border - right,
          bottom: rect.bottom + window.scrollY - border - bottom,
          width: 0,
          height: 0,
        };
        target.width = target.right - target.left;
        target.height = target.bottom - target.top;
        const x = rect.left + rect.width / 2;
        const hit = (y: number) => document.elementFromPoint(x, y)?.closest(".tag-chip") === chip;
        found.push({
          card: index,
          chip: { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom, width: rect.width, height: rect.height },
          target,
          font: parseFloat(getComputedStyle(chip).fontSize),
          hitAbove: hit(rect.top - 4),
          hitBelow: hit(rect.bottom + 4),
        });
      }
    });
    return found;
  });
}

for (const viewport of [
  { name: "320px phone", width: 320, height: 568 },
  { name: "390px phone", width: 390, height: 844 },
  { name: "656px tablet", width: 656, height: 900 },
]) {
  test(`card tags are 44px touch targets that do not overlap (${viewport.name})`, async ({ page }) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    for (const path of ["/c/claude/", "/arxiv/", "/en/c/claude/"]) {
      await page.goto(path, { waitUntil: "load" });
      await expect(page.locator("main article.card:visible").first()).toBeVisible();
      const tags = await tagTargets(page);
      const label = `${path} ${viewport.name}`;
      expect(tags.length, `${label}: the list has tags`).toBeGreaterThan(0);
      for (const tag of tags) {
        expect(tag.font, `${label}: tag lettering`).toBeGreaterThanOrEqual(FLOOR);
        expect(tag.chip.height, `${label}: the chip itself stays compact`).toBeLessThanOrEqual(34);
        // 43.5: a 44px box at a fractional page offset is measured a fraction short.
        expect(tag.target.height, `${label}: tag target height`).toBeGreaterThanOrEqual(43.5);
        expect(tag.target.width, `${label}: tag target width`).toBeGreaterThanOrEqual(43.5);
        expect(tag.hitAbove, `${label}: a tap 4px above the chip opens the tag`).toBe(true);
        expect(tag.hitBelow, `${label}: a tap 4px under the chip opens the tag`).toBe(true);
      }
      const cards = new Set(tags.map((tag) => tag.card));
      for (const card of cards) {
        const targets = tags.filter((tag) => tag.card === card).map((tag) => tag.target);
        expect(overlapping(targets), `${label}: tag targets of card ${card} do not overlap`).toBe(0);
      }

      // The share control keeps its own target: the tag bands do not cover it.
      const share = await page.locator("main article.card:visible").first().evaluate((card) => {
        const control = card.querySelector<HTMLElement>(".article-share");
        if (!control || control.getClientRects().length === 0) return null;
        control.scrollIntoView({ block: "center" });
        const rect = control.getBoundingClientRect();
        const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
        return Boolean(hit?.closest(".article-share"));
      });
      if (share !== null) expect(share, `${label}: the share control is still the tap target at its centre`).toBe(true);
      await expectNoSidewaysScroll(page, label);
    }
  });
}

// Tags are free-form: no step of the pipeline caps their length. On 2026-12-30
// 「#biologically-plausible-learning」 (210px) met the 209px row of a 320px phone,
// broke at a hyphen and made its chip 48px. This does not wait for such a tag.
test("a tag longer than its row is cut to one line, not wrapped (320px phone)", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await page.goto("/arxiv/", { waitUntil: "load" });
  const chip = page.locator("main article.card:visible .tag-chip[href]").first();
  await expect(chip).toBeVisible();
  const name = "#a-tag-name-that-is-far-longer-than-the-row-of-a-320px-phone";
  await chip.locator(".tag-chip-label").evaluate((label, text) => { label.textContent = text; }, name);
  const box = await chip.evaluate((element) => {
    element.scrollIntoView({ block: "center" });
    const rect = element.getBoundingClientRect();
    const row = element.closest(".tag-row")!.getBoundingClientRect();
    const label = element.querySelector<HTMLElement>(".tag-chip-label")!;
    const after = getComputedStyle(element, "::after");
    const x = rect.left + rect.width / 2;
    return {
      height: rect.height,
      left: rect.left,
      right: rect.right,
      rowLeft: row.left,
      rowRight: row.right,
      cut: label.scrollWidth > label.clientWidth,
      target: rect.height - 2 * parseFloat(getComputedStyle(element).borderTopWidth) - parseFloat(after.top) - parseFloat(after.bottom),
      hitAbove: document.elementFromPoint(x, rect.top - 4)?.closest(".tag-chip") === element,
      hitBelow: document.elementFromPoint(x, rect.bottom + 4)?.closest(".tag-chip") === element,
    };
  });
  expect(box.height, "the chip stays one line").toBeLessThanOrEqual(34);
  expect(box.left, "the chip starts inside its row").toBeGreaterThanOrEqual(box.rowLeft - 0.5);
  expect(box.right, "the chip ends inside its row").toBeLessThanOrEqual(box.rowRight + 0.5);
  expect(box.cut, "the name is cut with an ellipsis").toBe(true);
  expect(box.target, "the 44px target survives the cut").toBeGreaterThanOrEqual(43.5);
  expect(box.hitAbove, "a tap 4px above the chip opens the tag").toBe(true);
  expect(box.hitBelow, "a tap 4px under the chip opens the tag").toBe(true);
  await expect(chip).toHaveAccessibleName(name);
  await expectNoSidewaysScroll(page, "/arxiv/ 320px phone, long tag");
});

test("with a mouse a card tag is at least 24px tall", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/c/claude/", { waitUntil: "load" });
  const tags = await tagTargets(page);
  expect(tags.length).toBeGreaterThan(0);
  for (const tag of tags) {
    expect(tag.chip.height, "chip height with a mouse").toBeGreaterThanOrEqual(24);
    expect(tag.font).toBeGreaterThanOrEqual(FLOOR);
  }
});

for (const viewport of [
  { name: "593px", width: 593, height: 900 },
  { name: "720px", width: 720, height: 900 },
  { name: "1440px", width: 1440, height: 900 },
]) {
  test(`list card title is 16px / 24px between the section heading and the summary (${viewport.name})`, async ({ page }) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    for (const path of ["/c/claude/", "/arxiv/", "/en/c/claude/"]) {
      await page.goto(path, { waitUntil: "load" });
      await expect(page.locator("main article.card:visible").first()).toBeVisible();
      const sizes = await page.evaluate(() => {
        const visible = (selector: string) => Array.from(document.querySelectorAll<HTMLElement>(selector))
          .filter((node) => node.getClientRects().length > 0);
        const size = (node: HTMLElement) => parseFloat(getComputedStyle(node).fontSize);
        const titles = visible("main article.card h3.title");
        return {
          titles: titles.map(size),
          leading: titles.map((node) => parseFloat(getComputedStyle(node).lineHeight)),
          clipped: titles.filter((node) => node.scrollWidth > node.clientWidth + 1).length,
          section: visible("main .section-header h2").map(size),
          summaries: visible("main article.card .summary .s-text").map(size),
          meta: visible("main article.card .meta").map(size),
        };
      });
      const label = `${path} ${viewport.name}`;
      expect(sizes.titles.length, `${label}: titles are rendered`).toBeGreaterThan(0);
      expect(sizes.section.length, `${label}: the section heading is rendered`).toBeGreaterThan(0);
      for (const title of sizes.titles) expect(title, `${label}: title size`).toBe(16);
      for (const leading of sizes.leading) expect(leading, `${label}: title leading`).toBe(24);
      expect(sizes.clipped, `${label}: no title is cut sideways`).toBe(0);
      expect(Math.min(...sizes.section), `${label}: section heading is above the title`).toBeGreaterThan(16);
      expect(sizes.meta.length, `${label}: meta rows are rendered`).toBeGreaterThan(0);
      if (viewport.width <= 720) {
        // The list row (up to 720px since 2026-12-28) does not display the
        // summary: the level under the title is the meta row.
        const shown = await page.locator('main article.card[data-summary-state="ready"] .summary .s-text')
          .evaluateAll((nodes) => nodes.filter((node) => node.getClientRects().length > 0).length);
        expect(shown, `${label}: a summarized row shows no summary`).toBe(0);
        expect(Math.max(...sizes.meta), `${label}: meta is under the title`).toBeLessThan(16);
      } else {
        expect(sizes.summaries.length, `${label}: summaries are rendered`).toBeGreaterThan(0);
        expect(Math.max(...sizes.summaries), `${label}: summary is under the title`).toBeLessThan(16);
        expect(Math.min(...sizes.summaries), `${label}: summary lettering`).toBeGreaterThanOrEqual(FLOOR);
        expect(Math.max(...sizes.meta), `${label}: meta is not above the summary`).toBeLessThanOrEqual(Math.min(...sizes.summaries));
      }
      expect(Math.min(...sizes.meta), `${label}: meta lettering`).toBeGreaterThanOrEqual(FLOOR);
      await expectNoSidewaysScroll(page, label);
    }
  });
}

for (const viewport of [
  { name: "320px", width: 320, height: 568 },
  { name: "390px", width: 390, height: 844 },
]) {
  test(`tab bar labels are 12px and stay inside their tabs (${viewport.name})`, async ({ page }) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    for (const path of ["/", "/en/"]) {
      await page.goto(path, { waitUntil: "load" });
      const tabs = await page.locator(".mobile-tabbar > a, .mobile-tabbar > button, .mobile-tabbar a, .mobile-tabbar button").evaluateAll((nodes) => {
        const unique = [...new Set(nodes)].filter((node) => node.getClientRects().length > 0);
        return unique.map((tab) => {
          const rect = tab.getBoundingClientRect();
          const labels = Array.from(tab.querySelectorAll<HTMLElement>("span"))
            .filter((span) => span.getClientRects().length > 0 && (span.textContent ?? "").trim().length > 1 && span.children.length === 0);
          const label = labels[labels.length - 1];
          const text = label?.getBoundingClientRect();
          return {
            left: rect.left,
            top: rect.top,
            right: rect.right,
            bottom: rect.bottom,
            width: rect.width,
            height: rect.height,
            font: label ? parseFloat(getComputedStyle(label).fontSize) : 0,
            inside: text ? text.left >= rect.left - 0.5 && text.right <= rect.right + 0.5 : false,
            clipped: label ? label.scrollWidth > label.clientWidth + 1 : true,
          };
        });
      });
      const label = `${path} ${viewport.name}`;
      expect(tabs.length, `${label}: the tab bar has its tabs`).toBeGreaterThanOrEqual(4);
      for (const tab of tabs) {
        expect(tab.font, `${label}: tab label size`).toBeGreaterThanOrEqual(FLOOR);
        expect(tab.inside, `${label}: tab label is inside its tab`).toBe(true);
        expect(tab.clipped, `${label}: tab label is not cut`).toBe(false);
        expect(tab.height, `${label}: tab height`).toBeGreaterThanOrEqual(44);
      }
      expect(overlapping(tabs), `${label}: tabs do not overlap`).toBe(0);
      await expectNoSidewaysScroll(page, label);
    }
  });
}

test("the status rail wraps its English counts instead of widening the page", async ({ page }) => {
  // At 12px the English line "5 recent · 0 low activity · 1 long inactive ·
  // 0 not listed" is 278px, wider than the rail card: as one unbreakable
  // line it pushed the page 24px sideways at 1440px.
  for (const width of [1181, 1280, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/en/status/", { waitUntil: "load" });
    const rows = await page.locator(".category-health-list li").evaluateAll((items) => items
      .filter((item) => item.getClientRects().length > 0)
      .map((item) => {
        const card = item.closest(".side-card")!.getBoundingClientRect();
        const rect = item.getBoundingClientRect();
        const counts = item.querySelector("small")!.getBoundingClientRect();
        return { inside: rect.right <= card.right + 0.5 && counts.right <= card.right + 0.5, width: counts.width };
      }));
    expect(rows.length, `${width}px: the rail lists categories`).toBeGreaterThan(0);
    for (const row of rows) expect(row.inside, `${width}px: counts stay inside the rail card`).toBe(true);
    await expectNoSidewaysScroll(page, `/en/status/ ${width}px`);
  }
});
