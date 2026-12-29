import type { Page } from "@playwright/test";
import { expect, test } from "./hermetic-test.ts";

// Rendered type scale, from reader feedback on 2026-12-26 ("article titles
// are larger than the banner at the top of the site"). Measured before the
// change: phone banner 16px < timeline card title 17px, section heading
// 14.5px < every article title; desktop banner 25px < lead title 28.9px.
// On every page and width the computed sizes now run
//   banner / page title  >  section heading  >  article title  >  summary  >  meta
// The token half of the contract is in tests/type-hierarchy.test.ts.

const VIEWPORTS = [
  { name: "390px phone", width: 390, height: 844 },
  { name: "320px phone", width: 320, height: 568 },
  { name: "1440px desktop", width: 1440, height: 900 },
] as const;

interface Level {
  selector: string;
  sizes: number[];
}

/** Computed font sizes of the rendered (laid-out) elements for each selector. */
async function measure(page: Page, selectors: string[]): Promise<Level[]> {
  return page.evaluate((list) => list.map((selector) => ({
    selector,
    sizes: Array.from(document.querySelectorAll<HTMLElement>(selector))
      // Elements of the inactive language and of muted categories have no box.
      .filter((element) => element.getClientRects().length > 0)
      .map((element) => {
        // The text may sit in a language span inside the element: walk down
        // to the first rendered node that holds text of its own. A chip or
        // counter after the heading text is not the heading's size.
        const ownText = (node: Element) => Array.from(node.childNodes)
          .some((child) => child.nodeType === Node.TEXT_NODE && (child.textContent ?? "").trim().length > 0);
        let node: HTMLElement = element;
        while (!ownText(node)) {
          const next = Array.from(node.children).find((child) =>
            child.getClientRects().length > 0 && (child.textContent ?? "").trim().length > 0);
          if (!(next instanceof HTMLElement)) break;
          node = next;
        }
        return parseFloat(getComputedStyle(node).fontSize);
      }),
  })), selectors);
}

function range(levels: Level[], label: string): { min: number; max: number } {
  const sizes = levels.flatMap((level) => level.sizes);
  // An empty level would make the comparison pass without measuring anything.
  for (const level of levels) {
    expect(level.sizes.length, `${label}: ${level.selector} is rendered`).toBeGreaterThan(0);
  }
  return { min: Math.min(...sizes), max: Math.max(...sizes) };
}

/** Each level is strictly larger than the one after it. */
async function expectOrder(page: Page, label: string, chain: Array<[string, string[]]>): Promise<void> {
  const measured: Array<{ name: string; min: number; max: number }> = [];
  for (const [name, selectors] of chain) {
    measured.push({ name, ...range(await measure(page, selectors), `${label} ${name}`) });
  }
  for (let index = 0; index < measured.length - 1; index += 1) {
    const upper = measured[index]!;
    const lower = measured[index + 1]!;
    expect(
      upper.min,
      `${label}: ${upper.name} (${upper.min}px) is larger than ${lower.name} (${lower.max}px)`,
    ).toBeGreaterThan(lower.max);
  }
}

async function expectNoSidewaysScroll(page: Page, label: string): Promise<void> {
  const widths = await page.evaluate(() => ({
    document: document.documentElement.scrollWidth,
    body: document.body.scrollWidth,
    viewport: window.innerWidth,
  }));
  expect(widths.document, `${label}: document fits the viewport`).toBeLessThanOrEqual(widths.viewport);
  expect(widths.body, `${label}: body fits the viewport`).toBeLessThanOrEqual(widths.viewport);
}

const VISIBLE_CARD = 'article.card.hd-card:not([data-catvis="muted"])';

for (const path of ["/", "/en/"]) {
  for (const viewport of VIEWPORTS) {
    test(`home type sizes run banner > section > title > summary > meta (${path}, ${viewport.name})`, async ({ page }) => {
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      await page.goto(path, { waitUntil: "domcontentloaded" });
      await expect(page.locator(VISIBLE_CARD).first()).toBeVisible();
      const label = `${path} ${viewport.name}`;

      // 2026-12-26 (picture-led phone card): the one-column phone card does
      // not display a summary once it exists, so on phones the summary level
      // is the lead and the Top 3, and the timeline's is asserted to be absent
      // instead of measured. A pending card's state badge is not a summary.
      const phone = viewport.width <= 720;
      if (phone) {
        const shown = await page.locator(`${VISIBLE_CARD}[data-summary-state="ready"] .hd-sum`)
          .evaluateAll((nodes) => nodes.filter((node) => node.getClientRects().length > 0).length);
        expect(shown, `${label}: summarized phone cards show no summary`).toBe(0);
      }
      const summaries = ["article.featured .featured-sum", ".top-rank-item .rank-summary"];
      if (!phone) summaries.push(`${VISIBLE_CARD} .hd-sum`);

      await expectOrder(page, label, [
        ["banner heading", ["section.banner h1"]],
        ["section headings", [".priority-section .section-header h2", ".top-rank-title", ".timeline-section .section-header h2"]],
        ["article titles", ["article.featured .featured-title", ".top-rank-item .rank-title", `${VISIBLE_CARD} .hd-t`]],
        ["summaries", summaries],
        ["meta", ["article.featured .featured-meta", ".top-rank-item .rank-meta", `${VISIBLE_CARD} .hd-foot`]],
      ]);

      // The lead is the first article title, never smaller than the ones under it.
      const [lead, rank, card] = await measure(page, [
        "article.featured .featured-title",
        ".top-rank-item .rank-title",
        `${VISIBLE_CARD}:not(.hd-w2) .hd-t`,
      ]);
      expect(lead!.sizes[0], `${label}: lead title is not below the Top 3 title`)
        .toBeGreaterThanOrEqual(Math.max(...rank!.sizes));
      expect(lead!.sizes[0], `${label}: lead title is not below the card title`)
        .toBeGreaterThanOrEqual(Math.max(...card!.sizes));
      // A smaller title keeps a readable size and an open leading.
      const leading = await page.locator(`${VISIBLE_CARD} .hd-t`).first().evaluate((node) => {
        const style = getComputedStyle(node);
        return { size: parseFloat(style.fontSize), ratio: parseFloat(style.lineHeight) / parseFloat(style.fontSize) };
      });
      expect(leading.size, `${label}: card title size floor`).toBeGreaterThanOrEqual(16);
      expect(leading.ratio, `${label}: card title leading`).toBeGreaterThanOrEqual(viewport.width <= 720 ? 1.4 : 1.3);

      await expectNoSidewaysScroll(page, label);
    });
  }
}

for (const viewport of VIEWPORTS) {
  test(`list pages run page title > section heading > title > summary (${viewport.name})`, async ({ page }) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    for (const path of ["/c/claude/", "/arxiv/"]) {
      await page.goto(path, { waitUntil: "domcontentloaded" });
      await expect(page.locator("main article.card:visible").first()).toBeVisible();
      const label = `${path} ${viewport.name}`;
      // 2026-12-26 (picture-led phone list card, viewport <= 592px; the list
      // row up to 720px since 2026-12-28): the
      // one-column phone card does not display a summary once it exists, so
      // there the summary level is asserted to be absent instead of measured,
      // and the level under the title is the card's time and source row.
      const pictureLed = viewport.width <= 720;
      if (pictureLed) {
        const shown = await page.locator('main article.card[data-summary-state="ready"] .summary .s-text')
          .evaluateAll((nodes) => nodes.filter((node) => node.getClientRects().length > 0).length);
        expect(shown, `${label}: summarized phone cards show no summary`).toBe(0);
      }
      await expectOrder(page, label, [
        ["page title", [".page-hero h1"]],
        ["section heading", ["main .section-header h2"]],
        ["article titles", ["main article.card h3.title"]],
        pictureLed
          ? ["time and source", ["main article.card .meta time", "main article.card .meta .src-tag"]]
          : ["summaries", ["main article.card .summary .s-text"]],
      ]);
      await expectNoSidewaysScroll(page, label);
    }
  });

  for (const path of ["/digest/", "/en/digest/"]) {
    test(`digest runs page title > section heading > headline > summary (${path}, ${viewport.name})`, async ({ page }) => {
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      await page.goto(path, { waitUntil: "domcontentloaded" });
      const empty = (await page.locator(".md-item").count()) === 0;
      test.skip(empty, "the digest has no stories for this build's data");
      const label = `${path} ${viewport.name}`;
      // The meta level is the category and source row, which every story has.
      // The flag row above a headline exists only on a late or recap row and
      // on a High story, so a day of ordinary stories has none (first hit by
      // the pinned main data of 2026-12-28: ten rows, none of them High). It
      // joins the level whenever the page has one, and must then be rendered.
      const flagged = (await page.locator(".md-flags").count()) > 0;
      await expectOrder(page, label, [
        ["page title", [".page-hero h1"]],
        ["section headings", [".md-section h2"]],
        ["headlines", [".md-title"]],
        ["summaries", [".md-summary"]],
        ["meta", flagged ? [".md-meta", ".md-flags"] : [".md-meta"]],
      ]);
      // The row numeral is a marker, not a heading above the page title.
      const [title, numeral] = await measure(page, [".page-hero h1", ".md-number"]);
      if (numeral!.sizes.length > 0) {
        expect(Math.max(...numeral!.sizes), `${label}: numeral is not above the page title`)
          .toBeLessThanOrEqual(title!.sizes[0]!);
      }

      // Same-story rows are titles: no underline at rest.
      const related = page.locator(".md-related a");
      if ((await related.count()) > 0) {
        const decorations = await related.evaluateAll((links) => links
          .filter((link) => link.getClientRects().length > 0)
          .map((link) => getComputedStyle(link).textDecorationLine));
        expect(decorations.length, `${label}: same-story links are rendered`).toBeGreaterThan(0);
        for (const decoration of decorations) expect(decoration, `${label}: same-story link at rest`).toBe("none");
        // They still read as links: their colour differs from the label beside them.
        const colours = await page.locator(".md-related").first().evaluate((row) => ({
          link: getComputedStyle(row.querySelector("a")!).color,
          label: getComputedStyle(row.querySelector("span")!).color,
        }));
        expect(colours.link, `${label}: same-story link colour differs from its label`).not.toBe(colours.label);
      }
      await expectNoSidewaysScroll(page, label);
    });
  }
}

test("desktop lead shows a long title in four lines and the panel keeps its 400px floor", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/", { waitUntil: "domcontentloaded" });
  const lead = page.locator("article.featured.hd-lead");
  await expect(lead).toHaveCount(1);
  const kind = await lead.getAttribute("data-lead-kind");
  const title = lead.locator(".featured-title");
  // Whatever today's lead is, force the longest realistic title and summary.
  await title.evaluate((node) => {
    const text = "長い見出しでも途中で切れないことを確かめるための確認用タイトルです。".repeat(4);
    const link = node.querySelector<HTMLElement>("a")!;
    const spans = link.querySelectorAll<HTMLElement>(":scope > span");
    if (spans.length > 0) {
      for (const span of spans) span.textContent = text;
    } else {
      link.textContent = text;
    }
  });
  await lead.locator(".featured-sum").evaluateAll((nodes) => {
    for (const node of nodes) node.textContent = "要約の行数を確かめるための確認用の文章です。".repeat(20);
  });
  const box = await lead.evaluate((node) => {
    const titleNode = node.querySelector<HTMLElement>(".featured-title")!;
    const style = getComputedStyle(titleNode);
    const summary = Array.from(node.querySelectorAll<HTMLElement>(".featured-sum"))
      .find((element) => element.getClientRects().length > 0)!;
    const summaryStyle = getComputedStyle(summary);
    const body = node.querySelector<HTMLElement>(".featured-body")!.getBoundingClientRect();
    const meta = node.querySelector<HTMLElement>(".featured-meta")!.getBoundingClientRect();
    return {
      height: node.getBoundingClientRect().height,
      titleLines: Math.round(titleNode.getBoundingClientRect().height / parseFloat(style.lineHeight)),
      titleClamp: style.webkitLineClamp,
      summaryLines: Math.round(summary.getBoundingClientRect().height / parseFloat(summaryStyle.lineHeight)),
      metaInside: meta.bottom <= body.bottom + 0.5,
    };
  });
  expect(box.titleClamp, "title clamp").toBe("4");
  expect(box.titleLines, "a long title fills four lines").toBe(4);
  expect(box.summaryLines, "a long summary fills five lines").toBe(5);
  expect(box.metaInside, "the source row stays inside the panel").toBe(true);
  // The longest content still fits the 400px floor (340px for a text lead),
  // so the Top 3 heading keeps its place in the first viewport.
  expect(box.height, `${kind} lead height with the longest content`).toBeLessThanOrEqual(kind === "text" ? 340.5 : 400.5);
});

test("desktop Top 3 picture cards soften the picture behind the text and keep the top band sharp", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/", { waitUntil: "domcontentloaded" });
  const items = page.locator(".top-rank-item");
  await expect(items).toHaveCount(3);
  const layers = await items.evaluateAll((nodes) => nodes.map((node) => {
    const before = getComputedStyle(node, "::before");
    const image = node.querySelector(".rank-bg img");
    return {
      kind: node.getAttribute("data-card-kind"),
      content: before.content,
      blur: before.backdropFilter || before.getPropertyValue("-webkit-backdrop-filter"),
      mask: before.maskImage || before.getPropertyValue("-webkit-mask-image"),
      pointer: before.pointerEvents,
      // The picture itself stays unfiltered above the phone breakpoint.
      imageFilter: image ? getComputedStyle(image).filter : null,
    };
  }));
  const photos = layers.filter((layer) => layer.kind === "photo");
  test.skip(photos.length === 0, "today's Top 3 has no picture card");
  for (const layer of photos) {
    expect(layer.content, "the softening layer exists").not.toBe("none");
    expect(layer.blur, "the layer blurs what is behind it").toContain("blur(");
    expect(layer.mask, "the top band of the picture stays sharp").toContain("linear-gradient");
    expect(layer.pointer).toBe("none");
    expect(layer.imageFilter, "the picture is not blurred as a whole on desktop").toBe("none");
  }
  for (const layer of layers.filter((entry) => entry.kind !== "photo")) {
    expect(layer.content, "cover cards have no softening layer").toBe("none");
  }
});

test("article hero initials recede behind the title", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/", { waitUntil: "domcontentloaded" });
  const href = await page.locator('.top-rank-item a[href^="/e/"], article.card.hd-card h3 a[href^="/e/"]').first()
    .getAttribute("href");
  expect(href, "home links to an article page").toBeTruthy();
  for (const viewport of [{ width: 390, height: 844 }, { width: 1440, height: 900 }]) {
    await page.setViewportSize(viewport);
    await page.goto(href!, { waitUntil: "domcontentloaded" });
    const head = page.locator(".hd-ahead");
    await expect(head).toHaveCount(1);
    const initials = await head.evaluate((node) => {
      const init = node.querySelector<HTMLElement>(":scope > .hd-init")!;
      const title = node.querySelector<HTMLElement>(".ed-title")!;
      return {
        opacity: parseFloat(getComputedStyle(init).opacity),
        titleSize: parseFloat(getComputedStyle(title).fontSize),
        behind: Number(getComputedStyle(init).zIndex) < 0,
      };
    });
    expect(initials.opacity, `${viewport.width}px: initials are a texture`).toBeLessThanOrEqual(0.16);
    expect(initials.opacity).toBeGreaterThan(0);
    expect(initials.behind, `${viewport.width}px: initials sit behind the text`).toBe(true);
    await expectNoSidewaysScroll(page, `${href} ${viewport.width}px`);
  }
});
