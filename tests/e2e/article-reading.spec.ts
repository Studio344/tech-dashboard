import { readFileSync } from "node:fs";
import { expect, serveExternalImagesLocally, test } from "./hermetic-test.ts";
import { readBodyStorageFromDisk } from "../../scripts/body-storage-node.mjs";
import {
  hasUsableDetailSummary,
  isAddressableDetailEntry,
  type DetailAddressableEntry,
} from "../../web/src/lib/detail-addressability.ts";
import { canonicalSourceUrl, sourceLabel } from "../../web/src/lib/source-meta.ts";
import { summaryPoints } from "../../web/src/lib/summary-points.ts";
import { tagLabel } from "../../web/src/lib/tag-label.ts";
import { normalizeTagKey } from "../../web/src/lib/tag-normalize.ts";

interface ArticleFixture extends DetailAddressableEntry {
  id: string;
  url: string;
  source: string;
  category: string;
  title: string;
  tags: string[];
  publishedAt: string;
  collectedAt: string;
}

const entries = (JSON.parse(readFileSync("data/index.json", "utf8")) as {
  entries: ArticleFixture[];
}).entries;
const bodies = (readBodyStorageFromDisk() as {
  bodies: Record<string, { bodyJa?: string; bodyEn?: string; chat?: unknown }>;
}).bodies;
const hasBothBodies = (entry: ArticleFixture) =>
  Boolean(bodies[entry.id]?.bodyJa && bodies[entry.id]?.bodyEn);
const bodyEntry =
  entries.find((entry) =>
    entry.id === "60582ab80f6848d9"
    && isAddressableDetailEntry(entry)
    && hasBothBodies(entry)
  )
  ?? entries.find((entry) =>
    isAddressableDetailEntry(entry)
    && hasBothBodies(entry)
    && /^## /m.test(bodies[entry.id]!.bodyJa!)
    && /^## /m.test(bodies[entry.id]!.bodyEn!)
  );
const hasFullArticleLayout = (entry: ArticleFixture) => {
  const record = bodies[entry.id];
  return isAddressableDetailEntry(entry)
    && hasBothBodies(entry)
    && entry.tags.length > 0
    && /^## /m.test(record?.bodyJa ?? "")
    && /^## /m.test(record?.bodyEn ?? "")
    && Array.isArray(record?.chat)
    && record.chat.length === 6;
};
const layoutEntry =
  entries.find((entry) => entry.id === "60582ab80f6848d9" && hasFullArticleLayout(entry))
  ?? entries.find(hasFullArticleLayout);
// Every non-dropped entry has a page since 2026-12-25, so "addressable and no
// body" no longer implies a summary: the two body-less states are picked apart
// here, and each is held to its own contract.
/** A page that carries the AI summary and no explainer body. */
const summaryOnlyEntry = entries.find((entry) =>
  isAddressableDetailEntry(entry) && hasUsableDetailSummary(entry) && !bodies[entry.id],
);
/** A page whose summary has not been generated yet (absent when all are summarized). */
const summaryPendingEntry = entries.find((entry) =>
  isAddressableDetailEntry(entry) && !hasUsableDetailSummary(entry) && !bodies[entry.id],
);
/** Floor of the article right rail's height (--entry-rail-min-h in portal.css), +1px rounding. */
const RAIL_MIN_HEIGHT = 281;

test("article prose retains natural Japanese spacing and fills the JA/EN article panel", async ({ page }) => {
  expect(bodyEntry, "an addressable article with bilingual headed prose").toBeTruthy();
  await page.goto(`/e/${bodyEntry!.id}/`);

  for (const width of [320, 390, 948, 1280]) {
    await page.setViewportSize({ width, height: width < 500 ? 844 : 900 });
    for (const lang of ["ja", "en"] as const) {
      await page.locator(`.lang-btn[data-lang="${lang}"]`).click();
      const geometry = await page.evaluate((activeLang) => {
        const prose = document.querySelector<HTMLElement>(`.ed-body-prose.i18n-${activeLang}`);
        const paragraph = prose?.querySelector<HTMLElement>("p");
        const heading = prose?.querySelector<HTMLElement>("h2.ed-sec-h");
        if (!prose || !paragraph || !heading) return null;
        const style = getComputedStyle(paragraph);
        const proseRect = prose.getBoundingClientRect();
        const paraRect = paragraph.getBoundingClientRect();
        const headingRect = heading.getBoundingClientRect();
        const keyword = prose.querySelector<HTMLAnchorElement>("a.kw");
        const keywordStyle = keyword ? getComputedStyle(keyword) : null;
        let phrase: { text: string; extraWidth: number } | null = null;
        if (activeLang === "ja") {
          const walker = document.createTreeWalker(paragraph, NodeFilter.SHOW_TEXT);
          const canvas = document.createElement("canvas");
          const context = canvas.getContext("2d");
          if (context) context.font = style.font;
          let node: Node | null;
          while (!phrase && (node = walker.nextNode())) {
            if (!context) continue;
            // Every phrase of the node is a candidate, not only the first: a
            // phrase that happens to wrap at this width cannot be measured.
            for (const match of node.textContent!.matchAll(/[一-龯ぁ-ゟ゠-ヿ]{4,}/gu)) {
              const range = document.createRange();
              range.setStart(node, match.index);
              range.setEnd(node, match.index + 4);
              const rangeRect = range.getBoundingClientRect();
              if (rangeRect.height < Number.parseFloat(style.lineHeight) * 1.2) {
                const text = match[0].slice(0, 4);
                phrase = {
                  text,
                  extraWidth: rangeRect.width - context.measureText(text).width,
                };
                break;
              }
            }
          }
        }
        const body = prose.closest<HTMLElement>(".ed-body");
        const bodyStyle = body ? getComputedStyle(body) : null;
        return {
          pageOverflow: document.documentElement.scrollWidth - innerWidth,
          proseWidth: proseRect.width,
          bodyInnerWidth: body && bodyStyle
            ? body.clientWidth
              - Number.parseFloat(bodyStyle.paddingLeft)
              - Number.parseFloat(bodyStyle.paddingRight)
            : null,
          paragraphLeft: paraRect.left,
          paragraphRight: paraRect.right,
          headingLeft: headingRect.left,
          textAlign: style.textAlign,
          textJustify: style.textJustify,
          fontSize: Number.parseFloat(style.fontSize),
          lineHeight: Number.parseFloat(style.lineHeight),
          keyword: keywordStyle
            ? {
                underline: keywordStyle.textDecorationLine,
                padding: Number.parseFloat(keywordStyle.paddingLeft)
                  + Number.parseFloat(keywordStyle.paddingRight),
              }
            : null,
          phrase,
        };
      }, lang);
      expect(geometry, `${width}px ${lang}: article body and heading`).not.toBeNull();
      const measured = geometry!;
      expect(measured.pageOverflow, `${width}px ${lang}: no page overflow`).toBeLessThanOrEqual(0);
      expect(measured.bodyInnerWidth, `${width}px ${lang}: prose sits in .ed-body`).not.toBeNull();
      expect(
        Math.abs(measured.proseWidth - measured.bodyInnerWidth!),
        `${width}px ${lang}: prose fills the .ed-body content box`,
      ).toBeLessThanOrEqual(1);
      expect(measured.fontSize, `${width}px ${lang}: body font floor`).toBeGreaterThanOrEqual(16);
      expect(measured.lineHeight / measured.fontSize).toBeGreaterThanOrEqual(1.65);
      expect(measured.textAlign).toBe("start");
      expect(measured.textJustify).not.toBe("inter-character");
      expect(Math.abs(measured.headingLeft - measured.paragraphLeft)).toBeLessThanOrEqual(1);
      expect(measured.paragraphRight).toBeLessThanOrEqual(width);
      if (lang === "ja") {
        expect(measured.phrase, `${width}px: rendered Japanese phrase exists`).not.toBeNull();
        expect(
          Math.abs(measured.phrase!.extraWidth),
          `${width}px: ${measured.phrase!.text} is not expanded by justification`,
        ).toBeLessThanOrEqual(2);
      }
      if (measured.keyword) {
        expect(measured.keyword.underline).toContain("underline");
        expect(measured.keyword.padding).toBe(0);
      }
    }
  }
});

test("article rails adapt to the CSS viewport with the prose, AI summary and dialogue on one width", async ({
  page,
}) => {
  expect(layoutEntry, "an addressable article with bilingual prose and dialogue").toBeTruthy();
  await page.goto(`/e/${layoutEntry!.id}/`);
  await expect(page.locator(".layout.entry-layout")).toBeVisible();
  await expect(page.locator("[data-article-chat] .ed-chat-turn")).toHaveCount(6);

  for (const width of [
    320, 390, 720, 768, 900, 901, 948, 1000, 1024, 1100, 1180, 1181, 1280,
    1359, 1360, 1440, 1680, 2000, 2248,
  ]) {
    await page.setViewportSize({ width, height: width <= 720 ? 844 : 900 });
    await page.evaluate(() => new Promise<void>((resolve) => {
      requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
    }));
    const layout = await page.evaluate(() => {
      const box = (selector: string) => {
        const node = document.querySelector<HTMLElement>(selector);
        if (!node) return null;
        const rect = node.getBoundingClientRect();
        if (getComputedStyle(node).display === "none" || !rect.width || !rect.height) return null;
        return {
          left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom,
          width: rect.width, height: rect.height,
        };
      };
      const grid = document.querySelector<HTMLElement>(".layout.entry-layout")!;
      const right = document.querySelector<HTMLElement>(".layout.entry-layout > aside.right");
      const rightRect = box(".layout.entry-layout > aside.right");
      const chatHead = document.querySelector<HTMLElement>(".ed-chat-head")!;
      const chatStyle = getComputedStyle(chatHead);
      const footer = document.querySelector<HTMLElement>(".footer-bar")!;
      return {
        viewport: {
          innerWidth, outerWidth, clientWidth: document.documentElement.clientWidth,
          visualWidth: visualViewport?.width ?? 0,
          visualScale: visualViewport?.scale ?? 0,
          dpr: devicePixelRatio,
          scrollWidth: document.documentElement.scrollWidth,
        },
        columns: getComputedStyle(grid).gridTemplateColumns.split(/\s+/).length,
        canvas: box(".layout.entry-layout"),
        header: box("body > header .header-inner"),
        crumb: box(".crumb-inner"),
        categoriesShortcut: box('header .nav-shortcut[href="/categories"]'),
        hero: box(".ed-hero"),
        heroCategory: box(".ed-cat-pill"),
        headerControls: [
          ".header-inner .logo", ".header-inner .header-switcher",
          ".header-inner > .search", ".header-inner .lang-toggle",
          ".header-inner > .menu-trigger",
        ].map(box).filter((item) => item !== null),
        left: box(".layout.entry-layout > aside.left"),
        main: box(".entry-main"),
        article: box(".entry-detail"),
        right: rightRect,
        readingCard: box(".layout.entry-layout > aside.right .reading-card"),
        prose: box(".ed-body-prose.i18n-ja"),
        summary: box(".ed-tldr"),
        byline: box(".ed-head"),
        title: box("h1.ed-title"),
        chat: box(".ed-chat"),
        tabbar: box(".mobile-tabbar"),
        footer: {
          position: getComputedStyle(footer).position,
          visible: getComputedStyle(footer).display !== "none",
        },
        chatHead: {
          position: chatStyle.position,
          background: chatStyle.backgroundColor,
          blur: chatStyle.backdropFilter,
          border: chatStyle.borderBottomWidth,
        },
        rightCardSpill: right && rightRect
          ? [...right.querySelectorAll<HTMLElement>(".side-card")]
            .some((card) => card.getBoundingClientRect().right > rightRect.right + 1)
          : false,
      };
    });
    const scope = `${width}px (CSS viewport ${layout.viewport.innerWidth}, outer ${layout.viewport.outerWidth}, DPR ${layout.viewport.dpr})`;
    expect(layout.viewport.innerWidth, scope).toBe(width);
    expect(layout.viewport.clientWidth, scope).toBeLessThanOrEqual(width);
    expect(layout.viewport.visualWidth, scope).toBeCloseTo(width, 0);
    expect(layout.viewport.visualScale, scope).toBe(1);
    expect(layout.viewport.dpr, scope).toBeGreaterThan(0);
    expect(layout.viewport.scrollWidth, `${scope}: no horizontal page scroll`).toBeLessThanOrEqual(width);
    const canvas = layout.canvas!;
    const main = layout.main!;
    const article = layout.article!;
    const prose = layout.prose!;
    const chat = layout.chat!;
    expect(Math.abs(canvas.left - layout.header!.left), `${scope}: header/canvas alignment`)
      .toBeLessThanOrEqual(1);
    expect(Math.abs(canvas.left - layout.crumb!.left), `${scope}: crumb/canvas alignment`)
      .toBeLessThanOrEqual(1);
    for (const [index, control] of layout.headerControls.entries()) {
      expect(control.left, `${scope}: header controls stay within their canvas`)
        .toBeGreaterThanOrEqual(layout.header!.left - 1);
      expect(control.right, `${scope}: header controls stay within their canvas`)
        .toBeLessThanOrEqual(layout.header!.right + 1);
      if (index > 0) {
        expect(layout.headerControls[index - 1].right, `${scope}: header controls do not overlap`)
          .toBeLessThanOrEqual(control.left + 1);
      }
    }
    expect(article.width, `${scope}: article fills its own grid track`).toBeCloseTo(main.width, 0);
    expect(Math.abs(chat.left - prose.left), `${scope}: dialogue starts at the JA prose edge`)
      .toBeLessThanOrEqual(1);
    expect(Math.abs(chat.right - prose.right), `${scope}: dialogue ends at the JA prose edge`)
      .toBeLessThanOrEqual(1);
    // The prose fills the panel, so the JA body and the dialogue share one left
    // and one right edge (and therefore one width). The title, byline and
    // summary are the opening above it: on a phone they stand on the same
    // edges, on a wide screen they are one column beside the picture.
    expect(layout.summary, `${scope}: AI summary is rendered`).not.toBeNull();
    const summary = layout.summary!;
    const title = layout.title!;
    expect(Math.abs(summary.left - title.left), `${scope}: AI summary starts at the title's edge`)
      .toBeLessThanOrEqual(1);
    expect(Math.abs(layout.byline!.left - title.left), `${scope}: byline starts at the title's edge`)
      .toBeLessThanOrEqual(1);
    if (width <= 820) {
      expect(Math.abs(summary.left - prose.left), `${scope}: AI summary starts at the JA prose edge`)
        .toBeLessThanOrEqual(1);
      expect(Math.abs(summary.right - prose.right), `${scope}: AI summary ends at the JA prose edge`)
        .toBeLessThanOrEqual(1);
    } else {
      expect(summary.right, `${scope}: AI summary stays off the clear part of the picture`)
        .toBeLessThanOrEqual(layout.hero!.left + layout.hero!.width * 0.6 + 1);
    }
    expect(Math.abs(chat.width - prose.width), `${scope}: dialogue and JA prose share one width`)
      .toBeLessThanOrEqual(1);
    expect(layout.chatHead.position, `${scope}: dialogue header must not stick over prose`)
      .toBe("static");
    expect(layout.chatHead.background, scope).toBe("rgba(0, 0, 0, 0)");
    expect(layout.chatHead.blur, scope).toBe("none");
    expect(layout.chatHead.border, scope).toBe("0px");
    // Hybrid design: the hero is full width above the three-column layout
    // (21:9 photo or cover; its height follows the design, not a fixed px).
    expect(layout.hero!.bottom, `${scope}: hero sits above the article column`)
      .toBeLessThanOrEqual(main.top + 1);
    expect(layout.hero!.width, `${scope}: hero spans at least the article column`)
      .toBeGreaterThanOrEqual(main.width - 1);
    if (width <= 1180) {
      expect(layout.columns, scope).toBe(1);
      expect(layout.left, scope).toBeNull();
      expect(layout.right, scope).toBeNull();
      expect(Math.abs(main.left - (layout.viewport.clientWidth - main.right)),
        `${scope}: article panel is centered in the actual viewport`)
        .toBeLessThanOrEqual(8);
      if (width >= 901) {
        expect(main.width, `${scope}: centered panel keeps usable inline size`)
          .toBeGreaterThanOrEqual(Math.min(960, layout.viewport.clientWidth - 32) - 1);
        expect(layout.categoriesShortcut, `${scope}: taxonomy remains in header`).not.toBeNull();
        expect(layout.heroCategory, `${scope}: article lane remains reachable`).not.toBeNull();
      }
    } else {
      expect(layout.columns, scope).toBe(3);
      expect(layout.left, scope).not.toBeNull();
      expect(layout.right, scope).not.toBeNull();
      expect(layout.readingCard, scope).not.toBeNull();
      expect(layout.left!.right, scope).toBeLessThanOrEqual(main.left - 12);
      expect(main.right, scope).toBeLessThanOrEqual(layout.right!.left - 12);
      expect(layout.rightCardSpill, `${scope}: rail cards stay within their track`).toBe(false);
      expect(main.width, `${scope}: article is not squeezed by the rail`)
        .toBeGreaterThanOrEqual(width >= 1360 ? 750 : 590);
      const gutterDifference = main.left - (layout.viewport.clientWidth - main.right);
      const railDifference = layout.left!.width - layout.right!.width;
      expect(Math.abs(gutterDifference - railDifference),
        `${scope}: the only article-column offset is the measured rail-width difference`)
        .toBeLessThanOrEqual(2);
    }
    if (width <= 720) {
      expect(layout.tabbar!.width, `${scope}: fixed navigation spans the CSS viewport`)
        .toBeCloseTo(layout.viewport.clientWidth, 0);
      expect(layout.footer.visible, `${scope}: mobile footer does not compete with navigation`)
        .toBe(false);
    } else {
      expect(layout.tabbar, `${scope}: desktop navigation stays in the header`).toBeNull();
      expect(layout.footer.position, `${scope}: article footer scrolls with content`).toBe("static");
    }
    if (width >= 1360) {
      expect(main.width - prose.width, `${scope}: spare width flows to source context`)
        .toBeLessThan(370);
    }
    if (width >= 2000) {
      expect(layout.right!.width, `${scope}: text-heavy rail has useful width`)
        .toBeGreaterThanOrEqual(350);
    }
  }

  await page.setViewportSize({ width: 948, height: 900 });
  const categories = page.locator('header .nav-shortcut[href="/categories"]');
  await categories.focus();
  await expect(categories).toBeFocused();
  const articleCategory = page.locator(".ed-cat-pill");
  await articleCategory.focus();
  await expect(articleCategory).toBeFocused();

  for (const width of [
    320, 390, 768, 900, 901, 948, 1000, 1024, 1100, 1180, 1181, 1280, 1440, 2000,
  ]) {
    await page.setViewportSize({ width, height: width <= 720 ? 844 : 900 });
    await page.locator('.lang-btn[data-lang="en"]').click();
    const en = await page.evaluate(() => {
      const main = document.querySelector(".entry-main")!.getBoundingClientRect();
      const proseNode = document.querySelector<HTMLElement>(".ed-body-prose.i18n-en")!;
      const prose = proseNode.getBoundingClientRect();
      const body = proseNode.closest<HTMLElement>(".ed-body")!;
      const bodyStyle = getComputedStyle(body);
      const chat = document.querySelector(".ed-chat")!.getBoundingClientRect();
      const controls = [
        ".header-inner .logo", ".header-inner .header-switcher",
        ".header-inner > .search", ".header-inner .lang-toggle",
        ".header-inner > .menu-trigger",
      ].map((selector) => document.querySelector(selector))
        .filter((node): node is Element => !!node && getComputedStyle(node).display !== "none")
        .map((node) => node.getBoundingClientRect());
      const head = document.querySelector<HTMLElement>(".ed-head")!;
      return {
        clientWidth: document.documentElement.clientWidth,
        mainLeft: main.left,
        mainRight: main.right,
        headContentLeft: head.getBoundingClientRect().left
          + Number.parseFloat(getComputedStyle(head).paddingLeft),
        proseLeft: prose.left,
        proseRight: prose.right,
        proseWidth: prose.width,
        bodyInnerWidth: body.clientWidth
          - Number.parseFloat(bodyStyle.paddingLeft)
          - Number.parseFloat(bodyStyle.paddingRight),
        chatLeft: chat.left,
        chatRight: chat.right,
        leftRailWidth: document.querySelector(".layout.entry-layout > aside.left")!
          .getBoundingClientRect().width,
        rightRailWidth: document.querySelector(".layout.entry-layout > aside.right")!
          .getBoundingClientRect().width,
        headerOverlap: controls.some((rect, index) =>
          index > 0 && controls[index - 1].right > rect.left + 1),
        chatTurns: document.querySelectorAll("[data-article-chat] .ed-chat-turn").length,
        overflow: document.documentElement.scrollWidth - innerWidth,
      };
    });
    expect(en.proseWidth, `${width}px EN prose is visible`).toBeGreaterThan(195);
    expect(Math.abs(en.proseWidth - en.bodyInnerWidth), `${width}px EN prose fills the .ed-body content box`)
      .toBeLessThanOrEqual(1);
    if (width <= 820) {
      expect(Math.abs(en.proseLeft - en.headContentLeft), `${width}px EN prose starts on the title edge`)
        .toBeLessThanOrEqual(1);
    }
    expect(Math.abs(en.chatLeft - en.proseLeft), `${width}px dialogue starts at the EN prose edge`)
      .toBeLessThanOrEqual(1);
    expect(Math.abs(en.chatRight - en.proseRight), `${width}px dialogue ends at the EN prose edge`)
      .toBeLessThanOrEqual(1);
    if (width <= 1180) {
      expect(Math.abs(en.mainLeft - (en.clientWidth - en.mainRight)),
        `${width}px EN viewport gutters`).toBeLessThanOrEqual(8);
    } else {
      const gutterDifference = en.mainLeft - (en.clientWidth - en.mainRight);
      expect(Math.abs(gutterDifference - (en.leftRailWidth - en.rightRailWidth)),
        `${width}px EN opposing rails`).toBeLessThanOrEqual(2);
    }
    expect(en.headerOverlap, `${width}px EN header controls`).toBe(false);
    expect(en.chatTurns, `${width}px preserves all dialogue turns`).toBe(6);
    expect(en.overflow, `${width}px EN page overflow`).toBeLessThanOrEqual(0);
  }
});

test("article shows only the selected language and pairs each reading metric with its label", async ({
  page,
}) => {
  expect(layoutEntry, "an addressable article with bilingual prose and dialogue").toBeTruthy();
  expect(summaryOnlyEntry, "an addressable summary-only article").toBeTruthy();
  const pages = [
    { id: layoutEntry!.id, pending: false },
    { id: summaryOnlyEntry!.id, pending: false },
    // Summary-pending entries have a page since 2026-12-25; a fully
    // summarized data snapshot is a valid state with none to visit.
    ...(summaryPendingEntry ? [{ id: summaryPendingEntry.id, pending: true }] : []),
  ];
  for (const { id, pending } of pages) {
    for (const width of [390, 1280, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto(`/e/${id}/`);
      for (const lang of ["ja", "en"] as const) {
        await page.locator(`.lang-btn[data-lang="${lang}"]`).click();
        const scope = `${id} ${width}px ${lang}`;
        const state = await page.evaluate((active) => {
          const other = active === "ja" ? "en" : "ja";
          const visible = (node: Element) => node.getClientRects().length > 0;
          const layout = document.querySelector(".entry-layout")!;
          return {
            selected: [...layout.querySelectorAll(`.i18n-${active}`)].filter(visible).length,
            leaked: [...layout.querySelectorAll(`.i18n-${other}`)].filter(visible)
              .map((node) => node.textContent?.trim().slice(0, 60)),
            overflow: document.documentElement.scrollWidth - innerWidth,
          };
        }, lang);
        expect(state.selected, `${scope}: selected language is rendered`).toBeGreaterThan(10);
        expect(state.leaked, `${scope}: the other language stays hidden`).toEqual([]);
        expect(state.overflow, scope).toBeLessThanOrEqual(0);

        await expect(page.locator(".ed-disclaim"), `${scope}: one disclosure`).toHaveCount(1);
        const disclosure = page.locator(`.ed-disclaim > .i18n-${lang}`);
        await expect(page.locator(".ed-disclaim"), `${scope}: disclosure state`).toHaveAttribute(
          "data-disclosure-state",
          pending ? "summary-pending" : "generated",
        );
        if (pending) {
          // Nothing on a pending page is AI-generated, so the note must say
          // so instead of presenting the page as an AI summary.
          await expect(disclosure, scope).toContainText(
            lang === "ja"
              ? /AI 生成の要約・解説はまだありません.*タイトル.*転載・翻訳ではありません.*元記事/
              : /no AI-generated summary or explainer yet.*title.*not a copy or translation.*original source/,
          );
          await expect(disclosure, scope).not.toContainText(
            lang === "ja" ? /AI 生成の要約(と解説[^。]*)?で、|正確性/ : /^AI-generated summary|Verify accuracy/,
          );
        } else {
          await expect(disclosure, scope).toContainText(
            lang === "ja"
              ? /AI 生成.*転載・翻訳ではありません.*正確性は元記事/
              : /AI-generated.*not a copy or translation.*Verify accuracy/,
          );
          await expect(disclosure, scope).not.toContainText(
            lang === "ja" ? "まだありません" : "no AI-generated summary",
          );
        }
        if (width < 1181) continue;

        await expect(page.locator(`.reading-card dt > .i18n-${lang}`)).toHaveText(
          lang === "ja"
            ? ["読書時間", "重要度", "原文言語"]
            : ["Reading time", "Importance", "Source language"],
        );
        await expect(
          page.getByText(lang === "ja" ? "注目のタグ" : "Trending tags", { exact: true }),
        ).toBeVisible();
        const rows = await page.locator(".reading-card [data-reading-metric]").evaluateAll((nodes) =>
          nodes.map((node) => {
            const value = node.querySelector<HTMLElement>("dd")!;
            const labelBox = node.querySelector("dt")!.getBoundingClientRect();
            const valueBox = value.getBoundingClientRect();
            return {
              text: value.innerText.trim(),
              sameRow: labelBox.top < valueBox.bottom && valueBox.top < labelBox.bottom,
              ordered: labelBox.right <= valueBox.left,
              top: labelBox.top,
            };
          }));
        expect(rows, scope).toHaveLength(3);
        for (const [index, row] of rows.entries()) {
          expect(row.text, scope).not.toBe("");
          expect(row.sameRow, `${scope}: label and value share a row`).toBe(true);
          expect(row.ordered, `${scope}: label precedes its value`).toBe(true);
          if (index > 0) expect(row.top, scope).toBeGreaterThan(rows[index - 1].top);
        }
      }
    }
  }
});

test("the disclosure is the last block of the article page, after the reading and the related articles", async ({
  page,
}) => {
  expect(layoutEntry, "an addressable article with bilingual prose and dialogue").toBeTruthy();
  expect(summaryOnlyEntry, "an addressable summary-only article").toBeTruthy();
  const ids = [
    layoutEntry!.id,
    summaryOnlyEntry!.id,
    ...(summaryPendingEntry ? [summaryPendingEntry.id] : []),
  ];
  // Everything a reader reads or follows on the page. The disclosure comes
  // after all of it, in the markup and on screen.
  const before = [
    "article.entry-detail",
    ".ed-head",
    ".ed-pending-summary",
    ".ed-tldr",
    ".entry-toc-inline",
    ".ed-body",
    ".ed-summary-only",
    ".ed-analysis",
    ".ed-chat",
    ".ed-topics",
    ".ed-collected-via",
    ".ed-meta-details",
    "[data-ad-placement]",
    ".ed-pn",
    ".ed-rel-block",
  ];
  for (const id of ids) {
    for (const [prefix, lang] of [["", "ja"], ["/en", "en"]] as const) {
      for (const width of [320, 390, 1440]) {
        await page.setViewportSize({ width, height: 900 });
        await page.goto(`${prefix}/e/${id}/`);
        const scope = `${prefix}/e/${id}/ ${width}px`;
        const disclosure = page.locator(".ed-disclaim");
        await expect(disclosure, `${scope}: one disclosure`).toHaveCount(1);
        await expect(disclosure, `${scope}: still shown`).toBeVisible();
        await expect(disclosure.locator(`:scope > .i18n-${lang}`), scope).toBeVisible();
        await expect(disclosure.locator(`:scope > .i18n-${lang === "ja" ? "en" : "ja"}`), scope)
          .toBeHidden();
        await expect(disclosure.locator(`:scope > .i18n-${lang}`), scope).toContainText(
          lang === "ja" ? /転載・翻訳ではありません.*元記事/ : /not a copy or translation.*original source/,
        );

        const state = await page.evaluate((selectors) => {
          const main = document.querySelector("#entry-main")!;
          const note = main.querySelector(".ed-disclaim")!;
          const noteRect = note.getBoundingClientRect();
          const shown = (node: Element) => node.getClientRects().length > 0;
          const notBefore: string[] = [];
          let compared = 0;
          for (const selector of selectors) {
            // The byline, summary and contents are in the opening above main.
            for (const node of document.querySelectorAll(selector)) {
              compared += 1;
              const follows =
                (node.compareDocumentPosition(note) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
              const contains = node.contains(note);
              const above = !shown(node) || node.getBoundingClientRect().bottom <= noteRect.top + 1;
              if (!follows || contains || !above) notBefore.push(selector);
            }
          }
          // Only the scroll-to-top control may follow the disclosure in the column.
          const after: string[] = [];
          for (let node = note.nextElementSibling; node; node = node.nextElementSibling) {
            after.push(node.id || node.className);
          }
          return {
            compared,
            notBefore,
            after,
            parentIsMain: note.parentElement === main,
            left: noteRect.left,
            right: noteRect.right,
            overflow: document.documentElement.scrollWidth - innerWidth,
            innerWidth,
          };
        }, before);
        expect(state.compared, `${scope}: the page has content to compare`).toBeGreaterThanOrEqual(3);
        expect(state.notBefore, `${scope}: nothing the reader reads comes after the disclosure`)
          .toEqual([]);
        expect(state.parentIsMain, `${scope}: the disclosure closes the main column`).toBe(true);
        expect(state.after, `${scope}: only the scroll-to-top control follows`).toEqual(["ed-fab"]);
        expect(state.left, `${scope}: left edge`).toBeGreaterThanOrEqual(0);
        expect(state.right, `${scope}: right edge`).toBeLessThanOrEqual(state.innerWidth + 1);
        expect(state.overflow, `${scope}: no horizontal scroll`).toBeLessThanOrEqual(0);
        // An /en/ visit stores the language choice; drop it so the next URL
        // is read in its own language.
        await page.evaluate(() => localStorage.clear());
        await page.context().clearCookies();
      }
    }
  }
});

test("article right rail stays inside the viewport, scrolls as one unit, and clears the fixed button", async ({
  page,
}) => {
  expect(layoutEntry, "an addressable article with a right rail").toBeTruthy();
  for (const width of [1180, 1181]) {
    for (const height of [789, 820, 821, 900]) {
      await page.setViewportSize({ width, height });
      await page.goto(`/e/${layoutEntry!.id}/`);
      const rail = page.locator(".layout.entry-layout > aside.right");
      if (width === 1180) {
        await expect(rail, `${width}x${height}: the rail is hidden`).toBeHidden();
        await expect(page.locator(".ed-tldr-label .ed-read")).toBeVisible();
        continue;
      }
      await expect(page.locator(".ed-tldr-label .ed-read")).toBeHidden();
      const maxScroll = await page.evaluate(() => document.documentElement.scrollHeight - innerHeight);
      for (const fraction of [0, 0.25, 0.5, 0.75, 1]) {
        for (const railEnd of [false, true]) {
          await page.evaluate((top) => scrollTo({ top, behavior: "instant" }),
            Math.round(maxScroll * fraction));
          await rail.evaluate((node, end) => { node.scrollTop = end ? node.scrollHeight : 0; }, railEnd);
          await page.evaluate(() => new Promise<void>((resolve) => {
            requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
          }));
          const state = await rail.evaluate((node) => {
            const box = node.getBoundingClientRect();
            const style = getComputedStyle(node);
            const inside = [...node.querySelectorAll<HTMLElement>("*")];
            const cards = [...node.querySelectorAll<HTMLElement>(":scope > .side-card")]
              .map((card) => card.getBoundingClientRect());
            return {
              position: style.position,
              overflowY: style.overflowY,
              scrolls: node.scrollHeight > node.clientHeight,
              bottom: box.bottom,
              top: box.top,
              headerBottom: document.querySelector(".crumb-inner")!.getBoundingClientRect().bottom,
              fabTop: document.querySelector("#ed-fab")!.getBoundingClientRect().top,
              nestedSticky: inside.filter((child) =>
                ["sticky", "fixed"].includes(getComputedStyle(child).position)).length,
              nestedScrollers: inside.filter((child) =>
                ["auto", "scroll"].includes(getComputedStyle(child).overflowY)).length,
              cardOverlaps: cards.slice(1)
                .filter((card, index) => card.top < cards[index].bottom - 0.5).length,
              overflow: document.documentElement.scrollWidth - innerWidth,
            };
          });
          const scope = `${width}x${height} scroll ${fraction} rail ${railEnd ? "end" : "start"}`;
          expect(state.position, scope).toBe("sticky");
          expect(state.overflowY, scope).toBe("auto");
          expect(state.scrolls, `${scope}: rail content scrolls inside the rail`).toBe(true);
          // The full-width hero sits above the layout, so before the rail
          // sticks it can start below the fold or under the fixed button. It
          // then adds no more than its floor (RAIL_MIN_HEIGHT, portal.css)
          // past either line (it grows as it scrolls up), instead of running
          // its sticky-height scroller off screen. Since 2026-12-20 it never
          // collapses to 0px: a tall hero made the rail vanish at 1181px.
          expect(state.bottom - state.top, `${scope}: rail is never collapsed`)
            .toBeGreaterThan(0);
          expect(state.bottom, `${scope}: rail fits the viewport`)
            .toBeLessThanOrEqual(Math.max(height, state.top + RAIL_MIN_HEIGHT));
          expect(state.bottom, `${scope}: rail ends above the fixed button`)
            .toBeLessThanOrEqual(Math.max(state.fabTop, state.top + RAIL_MIN_HEIGHT));
          if (fraction > 0 && fraction < 1) {
            expect(state.top, `${scope}: rail clears the sticky header`)
              .toBeGreaterThanOrEqual(state.headerBottom);
          }
          expect(state.nestedSticky, `${scope}: no card sticks on its own`).toBe(0);
          expect(state.nestedScrollers, `${scope}: no nested scroller`).toBe(0);
          expect(state.cardOverlaps, `${scope}: cards do not overlap`).toBe(0);
          expect(state.overflow, scope).toBeLessThanOrEqual(0);
        }
      }
    }
  }
});

test("article supporting links, actions, and reactions follow one reading order", async ({ page }) => {
  expect(layoutEntry, "an addressable article with dialogue and topics").toBeTruthy();
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`/e/${layoutEntry!.id}/`);
  const state = await page.evaluate(() => {
    const hrefs = (selector: string) => [...document.querySelectorAll<HTMLAnchorElement>(selector)]
      .map((link) => link.href);
    const follows = (before: string, after: string) => Boolean(
      document.querySelector(before)!.compareDocumentPosition(document.querySelector(after)!)
        & Node.DOCUMENT_POSITION_FOLLOWING,
    );
    const color = (selector: string) => getComputedStyle(document.querySelector(selector)!)
      .getPropertyValue("--cat-color").trim();
    return {
      main: hrefs(".ed-pn-card, .ed-rel-card"),
      rail: hrefs(".rail-list a"),
      reactionAfterChat: follows("[data-article-chat]", ".ed-reaction-panel"),
      reactionBeforeTopics: follows(".ed-reaction-panel", ".ed-topics"),
      colors: [".ed-pn", ".toc-card"].map(color),
      expectedColor: color(".reading-card"),
      clamps: [...document.querySelectorAll(".ed-pn-title, .ed-rel-title")]
        .map((node) => getComputedStyle(node).webkitLineClamp),
      arrow: [...document.querySelectorAll(".ed-pn-arrow")].map((node) => {
        const style = getComputedStyle(node);
        return [style.width, style.height, style.borderRadius];
      }),
    };
  });
  expect(new Set(state.rail).size, "the rail never repeats an article").toBe(state.rail.length);
  expect(state.rail.filter((href) => state.main.includes(href)), "the main column wins").toEqual([]);
  expect(state.reactionAfterChat).toBe(true);
  expect(state.reactionBeforeTopics).toBe(true);
  expect(state.expectedColor).not.toBe("");
  expect(state.colors).toEqual([state.expectedColor, state.expectedColor]);
  expect(state.clamps.length).toBeGreaterThan(0);
  expect(new Set(state.clamps)).toEqual(new Set(["3"]));
  for (const arrow of state.arrow) expect(arrow).toEqual(["38px", "38px", "8px"]);
  await expect(page.locator(".ed-tldr-title.i18n-ja")).toHaveText("この記事の要約");
  await expect(page.locator(".ed-tldr-label .ai-badge")).toHaveCount(0);
  await expect(page.locator(".ed-byline .ed-host, .rail-published")).toHaveCount(0);
  // The labelled day of publication, above the title; the time of day is in
  // "Article details".
  await expect(page.locator(".hd-kicker .hd-published .i18n-ja")).toHaveText("公開");
  await expect(page.locator(".ed-published")).toHaveText(
    /^\s*\d{4}\/\d{2}\/\d{2}\s*\S.*$/,
  );
  await expect(page.locator(".ed-byline .ed-published, .ed-byline-date")).toHaveCount(0);

  for (const [width, minHeight] of [[1440, 46], [721, 46], [720, 52], [320, 52]] as const) {
    await page.setViewportSize({ width, height: 900 });
    const shapes = await page.locator(
      '.ed-header-cta, .article-share[data-share-variant="detail"], .reaction-control.variant-detail .reaction-button',
    ).evaluateAll((nodes) => nodes.map((node) => {
      const style = getComputedStyle(node);
      return {
        like: node.classList.contains("reaction-button"),
        minHeight: style.minBlockSize,
        shape: [style.paddingLeft, style.paddingRight, style.fontSize, style.fontWeight,
          style.borderTopWidth, style.borderTopLeftRadius, style.columnGap],
      };
    }));
    expect(shapes, `${width}px: source, share, and like`).toHaveLength(3);
    for (const { like, minHeight: actual, shape } of shapes) {
      expect(actual, `${width}px`).toBe(like ? "46px" : `${minHeight}px`);
      expect(shape, `${width}px`).toEqual(["16px", "16px", "13px", "700", "1px", "8px", "8px"]);
    }
    expect(new Set(await page.locator(".ed-pn-title, .ed-rel-title").evaluateAll((nodes) =>
      nodes.map((node) => getComputedStyle(node).webkitLineClamp))), `${width}px`)
      .toEqual(new Set(["3"]));
  }
});

test("article return control stays visible at one viewport anchor throughout reading", async ({ page }) => {
  expect(layoutEntry, "an addressable article with bilingual dialogue").toBeTruthy();
  await page.goto(`/e/${layoutEntry!.id}/`);
  const fab = page.locator("#ed-fab");
  await expect(fab).toHaveCount(1);
  await expect(fab).toHaveAttribute("href", "#");
  await expect(page.locator("#ed-back-to-top")).toHaveCount(0);

  for (const width of [320, 390, 768, 948, 1000, 1180, 1181, 1280, 1440, 1680, 2000]) {
    await page.setViewportSize({ width, height: width <= 720 ? 844 : 900 });
    let widthAnchor: { right: number; bottom: number } | null = null;
    for (const lang of ["ja", "en"] as const) {
      await page.locator(`.lang-btn[data-lang="${lang}"]`).click();
      const maxScroll = await page.evaluate(() => document.documentElement.scrollHeight - innerHeight);
      for (const fraction of [0, 0.25, 0.5, 0.75, 1]) {
        await page.evaluate((top) => scrollTo({ top, behavior: "instant" }),
          Math.round(maxScroll * fraction));
        await page.evaluate(() => new Promise<void>((resolve) => {
          requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
        }));
        const state = await page.evaluate(() => {
          const action = document.querySelector<HTMLAnchorElement>("#ed-fab")!;
          const rect = action.getBoundingClientRect();
          const tabbar = document.querySelector<HTMLElement>(".mobile-tabbar");
          const nav = tabbar && getComputedStyle(tabbar).display !== "none"
            ? tabbar.getBoundingClientRect() : null;
          const footer = document.querySelector<HTMLElement>(".footer-bar");
          const foot = footer && getComputedStyle(footer).display !== "none"
            ? footer.getBoundingClientRect() : null;
          const center = document.elementFromPoint(
            rect.left + rect.width / 2, rect.top + rect.height / 2,
          );
          const outsideCircle = document.elementFromPoint(rect.left + 1, rect.top + 1);
          return {
            hidden: action.hidden,
            inert: action.inert,
            tabIndex: action.tabIndex,
            position: getComputedStyle(action).position,
            placement: action.dataset.position,
            tooltipPlacement: action.dataset.tooltip,
            anchor: {
              right: Number.parseFloat(action.style.right),
              bottom: Number.parseFloat(action.style.bottom),
            },
            viewport: {
              width: document.documentElement.clientWidth,
              height: innerHeight,
            },
            rect: {
              left: rect.left, top: rect.top,
              right: rect.right, bottom: rect.bottom,
            },
            width: rect.width,
            height: rect.height,
            insideViewport: rect.left >= 0 && rect.right <= innerWidth
              && rect.top >= 0 && rect.bottom <= innerHeight,
            tabbarGap: nav ? nav.top - rect.bottom : null,
            tabbarHeight: nav?.height ?? null,
            footerHeight: foot?.height ?? 0,
            footerGap: foot && foot.top < innerHeight && foot.bottom > 0
              ? foot.top - rect.bottom : null,
            centerOwned: action === center || action.contains(center),
            outsideCircleOwned: action === outsideCircle || action.contains(outsideCircle),
            overflow: document.documentElement.scrollWidth - innerWidth,
          };
        });
        const scope = `${width}px ${lang} scroll ${fraction}`;
        expect(state.position, `${scope}: fixed when JavaScript is active`).toBe("fixed");
        expect(state.anchor.right, `${scope}: right offset belongs to viewport alone`)
          .toBe(width <= 720 ? 16 : 24);
        expect(state.anchor.bottom, `${scope}: fixed bottom offset`)
          .toBeCloseTo(state.tabbarHeight === null
            ? Math.max(24, state.footerHeight + 12)
            : state.tabbarHeight + 12, 1);
        if (widthAnchor === null) widthAnchor = state.anchor;
        expect(state.anchor, `${scope}: no position change across scroll or language`)
          .toEqual(widthAnchor);
        expect(state.tooltipPlacement, `${scope}: tooltip never relocates`).toBe("above");
        expect(state.overflow, `${scope}: no horizontal scroll`).toBeLessThanOrEqual(0);
        expect(state.hidden, `${scope}: article text cannot hide the action`).toBe(false);
        expect(state.inert, `${scope}: action remains keyboard-operable`).toBe(false);
        expect(state.tabIndex, `${scope}: action stays in keyboard order`).toBeGreaterThanOrEqual(0);
        await expect(fab).toHaveAccessibleName(
          lang === "ja" ? "ページ上部へ" : "Scroll to top",
        );
        expect(state.placement, `${scope}: no reading-gutter fallback`).toBe("corner");
        expect(state.rect.right, `${scope}: fixed right edge`)
          .toBeCloseTo(state.viewport.width - widthAnchor.right, 1);
        expect(state.rect.bottom, `${scope}: fixed bottom edge`)
          .toBeCloseTo(state.viewport.height - widthAnchor.bottom, 1);
        expect(state.width, `${scope}: touch target width`).toBeGreaterThanOrEqual(52);
        expect(state.height, `${scope}: touch target height`).toBeGreaterThanOrEqual(52);
        expect(state.insideViewport, `${scope}: within viewport`).toBe(true);
        expect(state.centerOwned, `${scope}: center receives pointer`).toBe(true);
        expect(state.outsideCircleOwned, `${scope}: outside the round control is not a click target`)
          .toBe(false);
        if (state.tabbarGap !== null) {
          expect(state.tabbarGap, `${scope}: clears mobile navigation`)
            .toBeGreaterThanOrEqual(8);
        }
        if (state.footerGap !== null) {
          expect(state.footerGap, `${scope}: footer remains usable at page end`)
            .toBeGreaterThanOrEqual(8);
        }
      }
    }
  }

  await page.setViewportSize({ width: 390, height: 844 });
  for (const [lang, name] of [["ja", "ページ上部へ"], ["en", "Scroll to top"]] as const) {
    await page.locator(`.lang-btn[data-lang="${lang}"]`).click();
    await page.evaluate(() => scrollTo({
      top: (document.documentElement.scrollHeight - innerHeight) / 2,
      behavior: "instant",
    }));
    await page.evaluate(() => new Promise<void>((resolve) => {
      requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
    }));
    await expect(fab).toBeVisible();
    await expect(fab).toHaveAccessibleName(name);
    await fab.hover();
    const tooltip = await fab.locator(".ed-fab-label").evaluate((label) => {
      const rect = label.getBoundingClientRect();
      return { text: label.textContent?.trim(), clip: getComputedStyle(label).clipPath,
        width: rect.width, insideViewport: rect.left >= 0 && rect.right <= innerWidth };
    });
    expect(tooltip.clip, `${lang}: hover shows the native-language label`).toBe("none");
    expect(tooltip.width, `${lang}: readable hover label`).toBeGreaterThan(60);
    expect(tooltip.insideViewport, `${lang}: tooltip stays on screen`).toBe(true);
    await page.keyboard.press("A");
    await fab.focus();
    await expect(fab).toBeFocused();
    await expect.poll(() => fab.locator(".ed-fab-label").evaluate((label) =>
      getComputedStyle(label).clipPath)).toBe("none");
    await page.keyboard.press("Enter");
    await page.waitForURL((url) => url.href.endsWith("#"));
    await expect.poll(() => page.evaluate(() => scrollY)).toBe(0);
    await expect(page.locator("body > header .logo")).toBeFocused();
    expect(new URL(page.url()).pathname).toBe(`${lang === "en" ? "/en" : ""}/e/${layoutEntry!.id}/`);
  }
});

test("article floating action preserves a readable in-flow fallback without JavaScript", async ({
  browser, page,
}) => {
  expect(layoutEntry, "an addressable detail route for no-script navigation").toBeTruthy();
  await page.goto(`/e/${layoutEntry!.id}/`);
  const context = await browser.newContext({
    javaScriptEnabled: false,
    viewport: { width: 390, height: 844 },
  });
  await serveExternalImagesLocally(context);
  try {
    const noScript = await context.newPage();
    await noScript.goto(page.url());
    const back = noScript.getByRole("link", { name: "ページ上部へ" });
    await expect(back).toHaveAttribute("href", "#");
    expect(await back.evaluate((node) => getComputedStyle(node).position)).toBe("static");
    await expect(back.locator(".ed-fab-label")).toBeVisible();
    await back.scrollIntoViewIfNeeded();
    expect(await noScript.evaluate(() => scrollY)).toBeGreaterThan(0);
    await back.click();
    await expect.poll(() => noScript.evaluate(() => scrollY)).toBe(0);
    expect(new URL(noScript.url()).pathname).toBe(`/e/${layoutEntry!.id}/`);
  } finally {
    await context.close();
  }
});

test("article floating action stays focused and visible over moving text and media", async ({
  page,
}) => {
  expect(layoutEntry, "an addressable article with bilingual dialogue").toBeTruthy();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/e/${layoutEntry!.id}/`);
  const fab = page.locator("#ed-fab");
  await page.evaluate(() => scrollTo({
    top: (document.documentElement.scrollHeight - innerHeight) / 2,
    behavior: "instant",
  }));
  await expect(fab).toBeVisible();
  await fab.focus();
  await expect(fab).toBeFocused();
  const original = await fab.boundingBox();
  expect(original).not.toBeNull();

  await page.evaluate(() => {
    const action = document.querySelector<HTMLAnchorElement>("#ed-fab")!;
    const rect = action.getBoundingClientRect();
    action.dataset.hideTransitions = "0";
    new MutationObserver(() => {
      action.dataset.hideTransitions = String(Number(action.dataset.hideTransitions) + 1);
    }).observe(action, { attributes: true, attributeFilter: ["hidden"] });
    const text = document.createElement("span");
    text.id = "fab-test-text";
    text.textContent = "記事本文の文字列";
    Object.assign(text.style, {
      position: "fixed", left: `${rect.left}px`, top: `${rect.top}px`,
      width: `${rect.width}px`, height: `${rect.height}px`,
      fontSize: "16px", zIndex: "1",
    });
    const image = document.createElement("img");
    image.id = "fab-test-media";
    image.alt = "Visible test image";
    image.src = "data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' width='52' height='52'></svg>";
    Object.assign(image.style, {
      position: "fixed", left: `${rect.left}px`, top: `${rect.top}px`,
      width: `${rect.width}px`, height: `${rect.height}px`, zIndex: "1",
    });
    document.querySelector(".entry-main")!.append(text, image);
  });
  const overlay = await page.evaluate(() => {
    const action = document.querySelector<HTMLAnchorElement>("#ed-fab")!;
    const text = document.querySelector("#fab-test-text")!.firstChild!;
    const range = document.createRange();
    range.selectNodeContents(text);
    const button = action.getBoundingClientRect();
    const word = range.getBoundingClientRect();
    const media = document.querySelector("#fab-test-media")!.getBoundingClientRect();
    const hit = document.elementFromPoint(button.left + button.width / 2, button.top + button.height / 2);
    const intersects = (a: DOMRect, b: DOMRect) =>
      a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
    return {
      textOverlaps: intersects(button, word),
      imageOverlaps: intersects(button, media),
      centerOwned: action === hit || action.contains(hit),
    };
  });
  expect(overlay, "content overlap is intentional, but the control remains operable").toEqual({
    textOverlaps: true, imageOverlaps: true, centerOwned: true,
  });

  for (const fraction of [0, 0.25, 0.5, 0.75, 1]) {
    await page.evaluate((value) => scrollTo({
      top: (document.documentElement.scrollHeight - innerHeight) * value,
      behavior: "instant",
    }), fraction);
    await page.evaluate(() => new Promise<void>((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    await expect(fab, `${fraction}: scrolling text never hides the action`).toBeVisible();
    await expect(fab).toBeFocused();
    const rect = await fab.boundingBox();
    expect(rect).not.toBeNull();
    expect(rect!.x).toBeCloseTo(original!.x, 1);
    expect(rect!.y).toBeCloseTo(original!.y, 1);
  }
  await expect(fab).toHaveAttribute("data-hide-transitions", "0");
  await page.locator("#fab-test-text, #fab-test-media").evaluateAll((nodes) =>
    nodes.forEach((node) => node.remove()));

  await page.setViewportSize({ width: 1280, height: 900 });
  await page.locator('.lang-btn[data-lang="en"]').click();
  await page.evaluate(() => scrollTo({
    top: (document.documentElement.scrollHeight - innerHeight) / 2,
    behavior: "instant",
  }));
  await expect(fab, "rail content cannot hide the fixed action").toBeVisible();
  const rail = await page.evaluate(() => {
    const button = document.querySelector("#ed-fab")!.getBoundingClientRect();
    const right = document.querySelector(".layout.entry-layout > aside.right")!.getBoundingClientRect();
    return {
      overlapsRailColumn: button.left < right.right && button.right > right.left,
      rightOffset: innerWidth - button.right,
      centerOwned: document.querySelector("#ed-fab")!.contains(
        document.elementFromPoint(button.left + button.width / 2, button.top + button.height / 2),
      ),
    };
  });
  expect(rail.overlapsRailColumn).toBe(true);
  expect(rail.rightOffset).toBe(24);
  expect(rail.centerOwned).toBe(true);
});

test("fixed article action leaves a usable right-rail link target outside its circle", async ({
  page,
}) => {
  expect(layoutEntry, "an addressable article with a right rail").toBeTruthy();
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(`/e/${layoutEntry!.id}/`);
  const fab = page.locator("#ed-fab");
  await page.evaluate(() => scrollTo({
    top: (document.documentElement.scrollHeight - innerHeight) / 2,
    behavior: "instant",
  }));
  const hit = await page.evaluate(() => {
    const action = document.querySelector<HTMLAnchorElement>("#ed-fab")!;
    const rect = action.getBoundingClientRect();
    const rail = document.querySelector<HTMLElement>(".layout.entry-layout > aside.right")!;
    const link = document.createElement("a");
    link.id = "fab-rail-link-fixture";
    link.href = "#rail-link-activated";
    link.textContent = "Reading rail link";
    Object.assign(link.style, {
      position: "fixed", left: `${rect.left - 149}px`, top: `${rect.top - 40}px`,
      width: "198px", height: "110px", zIndex: "1",
    });
    rail.append(link);
    const linkBox = link.getBoundingClientRect();
    const clearHit = document.elementFromPoint(linkBox.left + 24, linkBox.top + 24);
    const roundHit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
    const cornerHit = document.elementFromPoint(rect.left + 1, rect.top + 1);
    return {
      actionVisible: !action.hidden,
      clearLinkWidth: rect.left - linkBox.left,
      linkReachable: link === clearHit || link.contains(clearHit),
      roundOwned: action === roundHit || action.contains(roundHit),
      outsideCircleReachable: link === cornerHit || link.contains(cornerHit),
    };
  });
  expect(hit.actionVisible).toBe(true);
  expect(hit.clearLinkWidth, "matches the measured clear width beside a 1280px rail link")
    .toBe(149);
  expect(hit.clearLinkWidth, "rail action keeps a full-size target beside the circle")
    .toBeGreaterThanOrEqual(44);
  expect(hit.linkReachable).toBe(true);
  expect(hit.roundOwned).toBe(true);
  expect(hit.outsideCircleReachable, "the round corner does not steal rail link clicks")
    .toBe(true);

  await fab.hover();
  await fab.focus();
  const whileFocused = await page.evaluate(() => {
    const fab = document.querySelector<HTMLAnchorElement>("#ed-fab")!;
    const round = fab.getBoundingClientRect();
    const tooltip = fab.querySelector<HTMLElement>(".ed-fab-label")!;
    const label = tooltip.getBoundingClientRect();
    const link = document.querySelector<HTMLAnchorElement>("#fab-rail-link-fixture")!;
    const rail = link.getBoundingClientRect();
    const text = document.createRange();
    text.selectNodeContents(link);
    const textBox = text.getBoundingClientRect();
    const leftHit = document.elementFromPoint(rail.left + 24, round.top + round.height / 2);
    const underTooltip = document.elementFromPoint(rail.left + 24, label.top + label.height / 2);
    return {
      focused: document.activeElement === fab,
      tooltipVisible: getComputedStyle(tooltip).clipPath === "none",
      tooltipPointerEvents: getComputedStyle(tooltip).pointerEvents,
      labelOverlapsLink: label.left < rail.right && label.right > rail.left
        && label.top < rail.bottom && label.bottom > rail.top,
      clearTextVisible: textBox.right < round.left && textBox.width > 0,
      clearButtonSide: leftHit === link || link.contains(leftHit),
      clearTooltipSide: underTooltip === link || link.contains(underTooltip),
    };
  });
  expect(whileFocused).toEqual({
    focused: true,
    tooltipVisible: true,
    tooltipPointerEvents: "none",
    labelOverlapsLink: true,
    clearTextVisible: true,
    clearButtonSide: true,
    clearTooltipSide: true,
  });
  const priorRailAction = page.locator(
    ".layout.entry-layout > aside.right a:visible, .layout.entry-layout > aside.right button:visible, .layout.entry-layout > aside.right summary:visible",
  ).nth(-2);
  await priorRailAction.focus();
  await page.keyboard.press("Tab");
  await expect(page.locator("#fab-rail-link-fixture")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/#rail-link-activated$/);
});

test("article return tooltip stays localized, visible and pointer-transparent", async ({ page }) => {
  expect(layoutEntry, "an article with bilingual body and dialogue").toBeTruthy();
  await page.goto(`/e/${layoutEntry!.id}/`);
  const fab = page.locator("#ed-fab");
  for (const width of [320, 390, 948, 1181, 1280, 1440, 2000]) {
    await page.setViewportSize({ width, height: width <= 720 ? 844 : 900 });
    for (const lang of ["ja", "en"] as const) {
      await page.locator(`.lang-btn[data-lang="${lang}"]`).click();
      await page.evaluate(() => scrollTo({
        top: (document.documentElement.scrollHeight - innerHeight) / 2,
        behavior: "instant",
      }));
      await expect(fab).toBeVisible();
      await fab.hover();
      const tooltip = await fab.evaluate((action) => {
        const label = action.querySelector<HTMLElement>(".ed-fab-label")!;
        const rect = label.getBoundingClientRect();
        return {
          placement: action.dataset.tooltip,
          clip: getComputedStyle(label).clipPath,
          pointerEvents: getComputedStyle(label).pointerEvents,
          text: label.innerText,
          width: rect.width,
          withinViewport: rect.left >= 0 && rect.right <= innerWidth
            && rect.top >= 0 && rect.bottom <= innerHeight,
        };
      });
      expect(tooltip.placement, `${width}px ${lang}: tooltip stays above`).toBe("above");
      expect(tooltip.clip, `${width}px ${lang}: tooltip is visually available`).toBe("none");
      expect(tooltip.pointerEvents, `${width}px ${lang}: label never steals clicks`).toBe("none");
      expect(tooltip.text).toContain(lang === "ja" ? "ページ上部へ" : "Scroll to top");
      expect(tooltip.width, `${width}px ${lang}: readable label`).toBeGreaterThan(60);
      expect(tooltip.withinViewport, `${width}px ${lang}: label stays on screen`).toBe(true);
      await page.mouse.move(1, 1);
    }
  }

  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator('.lang-btn[data-lang="ja"]').click();
  await page.evaluate(() => scrollTo({
    top: (document.documentElement.scrollHeight - innerHeight) / 2,
    behavior: "instant",
  }));
  await expect(fab).toBeVisible();
  await fab.focus();
  await expect(fab).toHaveAttribute("data-tooltip", "above");
  await page.evaluate(() => {
    const label = document.querySelector("#ed-fab .ed-fab-label")!.getBoundingClientRect();
    const underlay = document.createElement("a");
    underlay.id = "fab-tooltip-underlay";
    underlay.href = "#underlay";
    underlay.textContent = "読書リンク";
    Object.assign(underlay.style, {
      position: "fixed", left: `${label.left}px`, top: `${label.top}px`,
      width: `${label.width}px`, height: `${label.height}px`,
      background: "#252321", zIndex: "1", textAlign: "center",
    });
    document.querySelector(".entry-main")!.append(underlay);
  });
  await expect(fab).toBeVisible();
  const underlayHit = await page.evaluate(() => {
    const label = document.querySelector("#ed-fab .ed-fab-label")!.getBoundingClientRect();
    const hit = document.elementFromPoint(label.left + label.width / 2, label.top + label.height / 2);
    return hit?.id;
  });
  expect(underlayHit, "the tooltip leaves the adjacent link clickable").toBe("fab-tooltip-underlay");
  await expect(fab.locator(".ed-fab-label")).toBeVisible();
  await page.locator("#fab-tooltip-underlay").evaluate((node) => node.remove());
});

test("narrow and desktop first views keep a labeled return action visible", async ({
  page,
}) => {
  expect(layoutEntry, "an addressable article").toBeTruthy();
  await page.goto(`/e/${layoutEntry!.id}/`);
  const fab = page.locator("#ed-fab");
  for (const { width, height, lang } of [
    { width: 320, height: 568, lang: "ja" },
    { width: 375, height: 667, lang: "ja" },
    { width: 375, height: 667, lang: "en" },
    { width: 1280, height: 900, lang: "en" },
  ]) {
    await page.setViewportSize({ width, height });
    await page.locator(`.lang-btn[data-lang="${lang}"]`).click();
    for (const atEnd of [false, true]) {
      await page.evaluate((end) => scrollTo({
        top: end ? document.documentElement.scrollHeight : 0, behavior: "instant",
      }), atEnd);
      await page.evaluate(() => new Promise<void>((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
      }));
      const scope = `${width}x${height} ${lang} ${atEnd ? "end" : "start"}`;
      await expect(fab, `${scope}: first-view or page-end action is always visible`).toBeVisible();
      await fab.hover();
      const label = await fab.evaluate((node) => {
        const text = node.querySelector<HTMLElement>(".ed-fab-label")!;
        const rect = text.getBoundingClientRect();
        return {
          placement: node.dataset.tooltip,
          clip: getComputedStyle(text).clipPath,
          width: rect.width,
          withinViewport: rect.left >= 0 && rect.right <= innerWidth
            && rect.top >= 0 && rect.bottom <= innerHeight,
        };
      });
      expect(label.placement, `${scope}: tooltip stays at its fixed offset`).toBe("above");
      expect(label.clip, `${scope}: label is visible on hover`).toBe("none");
      expect(label.width, `${scope}: label has real text width`).toBeGreaterThan(60);
      expect(label.withinViewport, `${scope}: label remains on-screen`).toBe(true);
      await page.mouse.move(1, 1);
    }
  }
});

test("short viewport and modal navigation never trap or cover the article return action", async ({
  page,
}) => {
  expect(layoutEntry, "an addressable article").toBeTruthy();
  await page.goto(`/e/${layoutEntry!.id}/`);
  const fab = page.locator("#ed-fab");
  for (const { width, height } of [
    { width: 320, height: 568 },
    { width: 375, height: 667 },
    { width: 390, height: 667 },
    { width: 721, height: 600 },
    { width: 948, height: 600 },
    { width: 1280, height: 720 },
  ]) {
    await page.setViewportSize({ width, height });
    await page.evaluate(() => scrollTo({ top: document.documentElement.scrollHeight, behavior: "instant" }));
    await page.evaluate(() => new Promise<void>((resolve) => {
      requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
    }));
    const state = await fab.evaluate((action) => {
      const rect = action.getBoundingClientRect();
      const nav = document.querySelector<HTMLElement>(".mobile-tabbar");
      const navRect = nav && getComputedStyle(nav).display !== "none"
        ? nav.getBoundingClientRect() : null;
      const footer = document.querySelector<HTMLElement>(".footer-bar");
      const footerRect = footer && getComputedStyle(footer).display !== "none"
        ? footer.getBoundingClientRect() : null;
      const hit = document.elementFromPoint(
        rect.left + rect.width / 2, rect.top + rect.height / 2,
      );
      return {
        hidden: action.hidden, inert: action.inert, tabIndex: action.tabIndex,
        rect: { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom,
          width: rect.width, height: rect.height },
        navTop: navRect?.top ?? null,
        footerTop: footerRect?.top ?? null,
        ownsHit: hit === action || action.contains(hit),
        overflow: document.documentElement.scrollWidth - innerWidth,
      };
    });
    expect(state.overflow, `${width}x${height}: no horizontal overflow`).toBeLessThanOrEqual(0);
    expect(state.hidden, `${width}x${height}: action remains visible while reading`).toBe(false);
    expect(state.inert, `${width}x${height}: action remains operable`).toBe(false);
    expect(state.tabIndex, `${width}x${height}: action remains tabbable`).toBeGreaterThanOrEqual(0);
    expect(state.rect.width, `${width}x${height}: hit width`).toBeGreaterThanOrEqual(52);
    expect(state.rect.height, `${width}x${height}: hit height`).toBeGreaterThanOrEqual(52);
    expect(state.rect.left, `${width}x${height}: no left clipping`).toBeGreaterThanOrEqual(8);
    expect(state.rect.right, `${width}x${height}: no right clipping`).toBeLessThanOrEqual(width - 8);
    expect(state.rect.top, `${width}x${height}: no top clipping`).toBeGreaterThanOrEqual(8);
    expect(state.rect.bottom, `${width}x${height}: no bottom clipping`).toBeLessThanOrEqual(height - 8);
    expect(state.ownsHit, `${width}x${height}: actual pointer reaches action`).toBe(true);
    if (state.navTop !== null) {
      expect(state.navTop - state.rect.bottom, `${width}x${height}: tabbar clearance`)
        .toBeGreaterThanOrEqual(8);
    }
    if (state.footerTop !== null) {
      expect(state.footerTop - state.rect.bottom, `${width}x${height}: footer clearance`)
        .toBeGreaterThanOrEqual(8);
    }
  }

  await page.setViewportSize({ width: 390, height: 844 });
  await page.evaluate(() => scrollTo({
    top: (document.documentElement.scrollHeight - innerHeight) / 2,
    behavior: "instant",
  }));
  await expect(fab).toBeVisible();
  await page.locator(".mobile-tabbar button[data-menu-trigger]").click();
  await expect(page.locator("#site-menu")).toBeVisible();
  await expect(fab).toBeHidden();
  await expect(fab).toHaveAttribute("inert", "");
  await page.keyboard.press("Escape");
  await expect(page.locator("#site-menu")).toBeHidden();
  await expect(fab).toBeVisible();
});

test("article sticky rails, contents links, and mobile controls remain reachable", async ({
  page,
}) => {
  expect(layoutEntry, "an addressable article with a contents rail").toBeTruthy();
  await page.goto(`/e/${layoutEntry!.id}/`);
  for (const width of [948, 1100, 1181, 1280, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await page.evaluate(() => scrollTo({ top: 550, behavior: "instant" }));
    await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(resolve)));
    const clearance = await page.evaluate(() => {
      const headerBottom = document.querySelector("body > header")!.getBoundingClientRect().bottom;
      const left = document.querySelector<HTMLElement>(".layout.entry-layout > aside.left");
      const right = document.querySelector<HTMLElement>(".layout.entry-layout > aside.right");
      return {
        headerBottom,
        leftTop: left && getComputedStyle(left).display !== "none"
          ? left.getBoundingClientRect().top : null,
        rightTop: right && getComputedStyle(right).display !== "none"
          ? right.getBoundingClientRect().top : null,
      };
    });
    if (width >= 1181) {
      expect(clearance.leftTop, `${width}px category rail is present`).not.toBeNull();
      expect(clearance.leftTop!, `${width}px category rail clears the site header`)
        .toBeGreaterThanOrEqual(clearance.headerBottom + 8);
      expect(clearance.rightTop, `${width}px right rail is present`).not.toBeNull();
      expect(clearance.rightTop!, `${width}px reading rail clears the site header`)
        .toBeGreaterThanOrEqual(clearance.headerBottom + 8);
    } else {
      expect(clearance.leftTop, `${width}px panel has no off-center sidebar`).toBeNull();
      expect(clearance.rightTop, `${width}px panel defers the context rail`).toBeNull();
    }
  }

  await page.setViewportSize({ width: 1280, height: 900 });
  const firstTocLink = page.locator(".toc-list.i18n-ja a").first();
  await expect(firstTocLink).toBeVisible();
  const tocTarget = (await firstTocLink.getAttribute("href"))!.slice(1);
  expect((await firstTocLink.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await firstTocLink.focus();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(new RegExp(`#${tocTarget}$`));
  await expect.poll(() => page.evaluate((id) =>
    document.getElementById(id)!.getBoundingClientRect().top, tocTarget,
  )).toBeLessThanOrEqual(180);
  const anchor = await page.evaluate((id) => ({
    targetTop: document.getElementById(id)!.getBoundingClientRect().top,
    headerBottom: document.querySelector("body > header")!.getBoundingClientRect().bottom,
  }), tocTarget);
  expect(anchor.targetTop, "the section heading is not obscured by the site header")
    .toBeGreaterThanOrEqual(anchor.headerBottom + 8);
  await page.evaluate(() => {
    const chat = document.querySelector(".ed-chat")!;
    scrollTo({ top: chat.getBoundingClientRect().top + scrollY + 100, behavior: "instant" });
  });
  const headerHit = await page.evaluate(() => {
    const main = document.querySelector(".entry-main")!.getBoundingClientRect();
    const hit = document.elementFromPoint((main.left + main.right) / 2, 12);
    return document.querySelector("body > header")?.contains(hit) ?? false;
  });
  expect(headerHit, "the conversation heading no longer overlays site navigation").toBe(true);

  for (const width of [320, 390, 768, 900]) {
    await page.setViewportSize({ width, height: width <= 720 ? 844 : 900 });
    const targets = await page.evaluate(() => {
      const dimensions = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)]
        .map((node) => {
          const rect = node.getBoundingClientRect();
          return { width: rect.width, height: rect.height };
        });
      return {
        crumb: dimensions(".crumb-inner a"),
        topics: dimensions(".ed-topic-links a"),
        moreTopics: dimensions(".ed-topic-more summary"),
        overflow: document.documentElement.scrollWidth - innerWidth,
      };
    });
    expect(targets.crumb.length, `${width}px has Home and lane breadcrumb links`)
      .toBeGreaterThanOrEqual(2);
    expect(targets.topics.length, `${width}px has article topic links`).toBeGreaterThan(0);
    for (const [kind, boxes] of Object.entries({
      crumb: targets.crumb, topic: targets.topics, more: targets.moreTopics,
    })) {
      for (const box of boxes) {
        expect(box.height, `${width}px ${kind} target height`).toBeGreaterThanOrEqual(44);
        expect(box.width, `${width}px ${kind} target width`).toBeGreaterThanOrEqual(44);
      }
    }
    expect(targets.overflow, `${width}px with larger targets`).toBeLessThanOrEqual(0);
  }
});

test("at 1180px and below the hidden rails' contents and trending topics stay reachable", async ({
  page,
}) => {
  expect(layoutEntry, "an addressable article with a contents rail").toBeTruthy();
  await page.goto(`/e/${layoutEntry!.id}/`);
  const inlineToc = page.locator(".entry-toc-inline");
  const railItems = await page.locator("#toc-list-ja a").evaluateAll((links) =>
    links.map((link) => ({ href: link.getAttribute("href"), label: link.textContent?.trim() })));
  expect(railItems.length, "the article has a contents list").toBeGreaterThan(0);

  // Above 1180px the rail TOC is the one contents list (no change there).
  for (const width of [1181, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await expect(inlineToc, `${width}px has no folded contents`).toBeHidden();
    await expect(page.locator("#toc-list-ja"), `${width}px keeps the rail contents`).toBeVisible();
  }

  for (const width of [1180, 1024, 768, 390]) {
    await page.setViewportSize({ width, height: width <= 720 ? 844 : 900 });
    await page.evaluate(() => scrollTo({ top: 0, behavior: "instant" }));
    await expect(page.locator("#toc-list-ja"), `${width}px hides the rail contents`).toBeHidden();
    await expect(inlineToc, `${width}px folds the contents above the body`).toBeVisible();
    await expect(inlineToc, `${width}px starts closed`).not.toHaveAttribute("open", "");
    const summary = inlineToc.locator("summary");
    expect((await summary.boundingBox())!.height, `${width}px summary target`).toBeGreaterThanOrEqual(44);
    const order = await page.evaluate(() => {
      const top = (selector: string) => document.querySelector(selector)!.getBoundingClientRect().top;
      return { toc: top(".entry-toc-inline"), body: top(".ed-body") };
    });
    expect(order.toc, `${width}px contents sit before the body`).toBeLessThan(order.body);

    await summary.focus();
    await page.keyboard.press("Enter");
    await expect(inlineToc, `${width}px opens from the keyboard`).toHaveAttribute("open", "");
    const inlineItems = await inlineToc.locator(".entry-toc-list.i18n-ja a").evaluateAll((links) =>
      links.map((link) => ({ href: link.getAttribute("href"), label: link.textContent?.trim() })));
    expect(inlineItems, `${width}px lists the rail's contents`).toEqual(railItems);
    for (const box of await inlineToc.locator(".entry-toc-list.i18n-ja a").evaluateAll((links) =>
      links.map((link) => link.getBoundingClientRect().toJSON() as DOMRect))) {
      expect(box.height, `${width}px contents link target`).toBeGreaterThanOrEqual(44);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth),
      `${width}px open contents overflow`).toBeLessThanOrEqual(0);

    await page.keyboard.press("Tab");
    const firstLink = inlineToc.locator(".entry-toc-list.i18n-ja a").first();
    await expect(firstLink, `${width}px Tab reaches the first contents link`).toBeFocused();
    await page.keyboard.press("Enter");
    const target = railItems[0]!.href!.slice(1);
    await expect(page).toHaveURL(new RegExp(`#${target}$`));
    await expect.poll(() => page.evaluate((id) => {
      const rect = document.getElementById(id)!.getBoundingClientRect();
      return rect.top >= 0 && rect.top < innerHeight;
    }, target), `${width}px jumps to the section`).toBe(true);
    await expect(inlineToc, `${width}px closes once a link is followed`).not.toHaveAttribute("open", "");
    // A menu over the text: Escape closes it and gives the focus back.
    await summary.press("Enter");
    await page.keyboard.press("Tab");
    await page.keyboard.press("Escape");
    await expect(inlineToc, `${width}px Escape closes the contents`).not.toHaveAttribute("open", "");
    await expect(summary, `${width}px the focus is back on the switch`).toBeFocused();
  }

  // The switch shares the summary's label row: nothing in it may overlap.
  for (const prefix of ["", "/en"]) {
    for (const width of [320, 360, 375, 390, 430]) {
      await page.setViewportSize({ width, height: 844 });
      await page.goto(`${prefix}/e/${layoutEntry!.id}/`);
      const row = await page.evaluate(() => {
        const label = [...document.querySelectorAll<HTMLElement>(".ed-tldr-title, .ed-read")]
          .filter((node) => node.getClientRects().length > 0)
          .map((node) => node.getBoundingClientRect().right);
        const title = [...document.querySelectorAll<HTMLElement>(".entry-toc-title")]
          .find((node) => node.getClientRects().length > 0)!;
        return { labelEnd: Math.max(...label), switchStart: title.getBoundingClientRect().left };
      });
      expect(row.labelEnd, `${prefix}/ ${width}px: the label row fits`).toBeLessThanOrEqual(row.switchStart);
    }
  }
  await page.evaluate(() => localStorage.clear());
  await page.context().clearCookies();

  await page.goto("/");
  const narrowTopics = page.locator("main.home-main .narrow-topics");
  const railTopics = await page
    .locator('[data-rail-ranking="topics"] .home-ranked-label')
    .allTextContents();
  expect(railTopics.length, "home has trending topics").toBeGreaterThan(0);
  for (const width of [1181, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await expect(narrowTopics, `${width}px keeps topics in the rail only`).toBeHidden();
    await expect(page.locator('[data-rail-ranking="topics"]')).toBeVisible();
  }
  for (const width of [1180, 1024, 768, 390]) {
    await page.setViewportSize({ width, height: width <= 720 ? 844 : 900 });
    await expect(page.locator('[data-rail-ranking="topics"]'), `${width}px hides the rail card`).toBeHidden();
    await expect(narrowTopics, `${width}px shows the topic chips`).toBeVisible();
    const chips = narrowTopics.locator("a.narrow-topic-chip");
    // Since 2026-12-26 the chips fold behind the header toggle at <=720px
    // (smoke.spec.ts covers the fold); open it so the same chip contract is
    // still checked on a phone. Above 720px there is no toggle to press.
    const foldToggle = narrowTopics.locator("[data-narrow-topics-toggle]");
    if (width <= 720) {
      await expect(chips.first(), `${width}px starts folded`).toBeHidden();
      if ((await foldToggle.getAttribute("aria-expanded")) !== "true") await foldToggle.click();
      await expect(foldToggle).toHaveAttribute("aria-expanded", "true");
    } else {
      await expect(foldToggle, `${width}px renders no fold toggle`).toBeHidden();
    }
    await expect(chips.first(), `${width}px shows the chips`).toBeVisible();
    const chipData = await chips.evaluateAll((links) => links.map((link) => {
      const rect = link.getBoundingClientRect();
      return {
        tag: link.firstChild?.textContent?.trim() ?? "",
        href: link.getAttribute("href") ?? "",
        width: rect.width,
        height: rect.height,
      };
    }));
    expect(chipData.map((chip) => chip.tag), `${width}px chips follow the rail ranking`)
      .toEqual(railTopics.map((tag) => tag.trim()));
    for (const chip of chipData) {
      expect(chip.href, `${chip.tag} links to its tag page`).toMatch(/^\/t\//);
      expect(chip.height, `${width}px ${chip.tag} target height`).toBeGreaterThanOrEqual(44);
      expect(chip.width, `${width}px ${chip.tag} target width`).toBeGreaterThanOrEqual(44);
    }
    const placement = await page.evaluate(() => {
      const box = (selector: string) => document.querySelector(selector)!.getBoundingClientRect();
      return {
        filterBottom: box("main.home-main .cat-filter").bottom,
        topicsTop: box("main.home-main .narrow-topics").top,
        topicsBottom: box("main.home-main .narrow-topics").bottom,
        timelineTop: box("#timeline").top,
        overflow: document.documentElement.scrollWidth - innerWidth,
      };
    });
    expect(placement.topicsTop, `${width}px chips follow the category filter`)
      .toBeGreaterThanOrEqual(placement.filterBottom);
    expect(placement.topicsBottom, `${width}px chips precede the article list`)
      .toBeLessThanOrEqual(placement.timelineTop);
    expect(placement.overflow, `${width}px home overflow`).toBeLessThanOrEqual(0);
  }
});

test("article-only width rules do not change Home or category layouts", async ({ page }) => {
  for (const route of ["/", "/categories/"]) {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(route);
    const desktop = await page.evaluate(() => {
      const grid = document.querySelector<HTMLElement>(".layout")!;
      return {
        articleRule: grid.classList.contains("entry-layout"),
        columns: getComputedStyle(grid).gridTemplateColumns.split(/\s+/).length,
        overflow: document.documentElement.scrollWidth - innerWidth,
      };
    });
    expect(desktop.articleRule, `${route} has no article layout override`).toBe(false);
    expect(desktop.columns, `${route} keeps its own desktop grid`)
      .toBe(route === "/" ? 3 : 2);
    expect(desktop.overflow, `${route} desktop overflow`).toBeLessThanOrEqual(0);
    await page.setViewportSize({ width: 1000, height: 900 });
    await expect(page.locator(".layout > aside.left")).toBeVisible();
    const panel = await page.evaluate(() => ({
      columns: getComputedStyle(document.querySelector(".layout")!).gridTemplateColumns
        .split(/\s+/).length,
      overflow: document.documentElement.scrollWidth - innerWidth,
    }));
    expect(panel.columns, `${route} retains its own two-column panel layout`).toBe(2);
    expect(panel.overflow, `${route} panel overflow`).toBeLessThanOrEqual(0);
    await page.setViewportSize({ width: 390, height: 844 });
    const mobile = await page.evaluate(() => {
      const grid = document.querySelector<HTMLElement>(".layout")!;
      return {
        columns: getComputedStyle(grid).gridTemplateColumns.split(/\s+/).length,
        overflow: document.documentElement.scrollWidth - innerWidth,
      };
    });
    expect(mobile.columns, `${route} retains a single mobile column`).toBe(1);
    expect(mobile.overflow, `${route} mobile overflow`).toBeLessThanOrEqual(0);
  }
});

test("article topics stay routable and detailed metadata remains accessible but quiet", async ({
  page,
}) => {
  const target =
    entries.find((entry) => entry.id === "60582ab80f6848d9" && entry.tags.length > 5)
    ?? entries.find((entry) => isAddressableDetailEntry(entry) && entry.tags.length > 5);
  expect(target, "an article with more than five topic tags").toBeTruthy();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/e/${target!.id}/`);

  // No badges or importance in the opening: "Article details" has them.
  await expect(page.locator("#ed-hero").locator("[data-source-authority], [data-importance-level], .ai-badge"))
    .toHaveCount(0);
  await expect(page.locator("#ed-hero .ed-src-name")).toBeVisible();
  await expect(page.locator(".ed-published[datetime]")).toHaveAttribute(
    "datetime",
    target!.publishedAt,
  );
  await expect(page.locator(".ed-disclaim")).toBeVisible();

  const topics = page.getByRole("navigation", { name: "関連トピック" });
  const moreTopics = topics.locator(".ed-topic-more");
  await expect(topics.locator(".ed-topic-links").first().locator("a")).toHaveCount(5);
  await expect(moreTopics.locator(".ed-topic-links")).toBeHidden();
  await moreTopics.locator("summary").focus();
  await page.keyboard.press("Enter");
  await expect(moreTopics).toHaveAttribute("open", "");
  await expect(moreTopics.locator(".ed-topic-links")).toBeVisible();
  const links = await topics.locator("a[data-tag-key]").evaluateAll((nodes) =>
    nodes.map((node) => ({
      key: node.getAttribute("data-tag-key") ?? "",
      label: node.textContent?.trim() ?? "",
      href: node.getAttribute("href") ?? "",
    })),
  );
  expect(links.map((link) => link.key)).toEqual(target!.tags);
  for (const link of links) {
    expect(link.label).toBe(tagLabel(link.key));
    const key = normalizeTagKey(link.key);
    const url = new URL(link.href, page.url());
    expect(
      url.pathname === `/t/${encodeURIComponent(key)}`
        || (url.pathname === "/search" && url.searchParams.get("tag") === key),
      `tag ${link.key} retains a canonical article/topic destination`,
    ).toBe(true);
  }
  const rawMeta = await page.locator('meta[property="article:tag"]').evaluateAll((nodes) =>
    nodes.map((node) => node.getAttribute("content")),
  );
  expect(rawMeta).toEqual(target!.tags);
  const structured = JSON.parse(
    (await page.locator('script[type="application/ld+json"]').textContent()) ?? "{}",
  ) as { keywords?: string };
  expect(structured.keywords).toBe(target!.tags.join(", "));

  const details = page.locator(".ed-meta-details");
  await expect(details.locator(".ed-meta-strip")).toBeHidden();
  const trigger = details.locator("summary");
  await trigger.focus();
  await page.keyboard.press("Space");
  await expect(trigger).toBeFocused();
  await expect(details).toHaveAttribute("open", "");
  await expect(details.locator(".ed-meta-strip")).toBeVisible();
  await expect(details.locator('[data-meta-field="published"] time')).toHaveAttribute(
    "datetime",
    target!.publishedAt,
  );
  await expect(details.locator('[data-meta-field="collected"] time')).toHaveAttribute(
    "datetime",
    target!.collectedAt,
  );
  const sample = details.locator("[data-source-sample-count]");
  const listedCount = Number(await sample.getAttribute("data-source-sample-count"));
  expect(listedCount).toBeGreaterThan(0);
  expect(listedCount).toBeLessThanOrEqual(30);
  await expect(sample.locator("dt .i18n-ja")).toContainText(`掲載直近 ${listedCount} 件`);
  await expect(sample.locator("dd")).toContainText("/ 3");
  await expect(sample.locator("dd")).toContainText("1=情報 · 2=中 · 3=高");

  await page.locator('.lang-btn[data-lang="en"]').click();
  await expect(page.getByRole("navigation", { name: "Related topics" })).toBeVisible();
  await expect(trigger).toHaveText(/Article details & collection record/);
  await expect(sample.locator("dt .i18n-en")).toBeVisible();
  await expect(sample.locator("dt .i18n-en")).toContainText(`last ${listedCount} listed`);
  await expect(sample.locator("dd .i18n-en")).toContainText("1=Info · 2=Medium · 3=High");
  await page.evaluate(() => {
    document.querySelector(".ed-meta-details > summary")?.scrollIntoView({ block: "center" });
  });
  const safeArea = await page.evaluate(() => {
    const summary = document.querySelector(".ed-meta-details > summary")!.getBoundingClientRect();
    const tabbar = document.querySelector(".mobile-tabbar")!.getBoundingClientRect();
    const hit = document.elementFromPoint(summary.left + summary.width / 2, summary.top + summary.height / 2);
    return {
      summaryBottom: summary.bottom,
      tabbarTop: tabbar.top,
      hitSummary: Boolean(hit?.closest(".ed-meta-details > summary")),
      overflow: document.documentElement.scrollWidth - innerWidth,
    };
  });
  expect(safeArea.summaryBottom).toBeLessThan(safeArea.tabbarTop - 8);
  expect(safeArea.hitSummary).toBe(true);
  expect(safeArea.overflow).toBeLessThanOrEqual(0);
});

// The lane name and a long title share one line on a phone. The links used to
// shrink below their text, which ran over the separators (2027-01-02).
test("the breadcrumb's parts stay apart and only the title is cut short", async ({ page }) => {
  const longLane = entries
    .filter((entry) => isAddressableDetailEntry(entry) && entry.category === "local-llm")
    .sort((a, b) => b.title.length - a.title.length)[0];
  expect(longLane, "an addressable article in a lane with a long name").toBeTruthy();
  for (const prefix of ["", "/en"]) {
    for (const width of [320, 360, 375, 390, 768, 1440]) {
      await page.setViewportSize({ width, height: 844 });
      await page.goto(`${prefix}/e/${longLane!.id}/`);
      const parts = await page.locator(".crumb-inner > *").evaluateAll((nodes) => nodes.map((node) => {
        const box = node.getBoundingClientRect();
        // The text itself, which can be wider than its box.
        const range = document.createRange();
        range.selectNodeContents(node);
        const text = range.getBoundingClientRect();
        const cut = node.classList.contains("current");
        return {
          left: cut ? box.left : Math.min(box.left, text.left),
          right: cut ? box.right : Math.max(box.right, text.right),
          width: box.width,
          height: box.height,
        };
      }));
      const at = `${prefix}/ ${width}px`;
      expect(parts, `${at}: home, lane and page with two separators`).toHaveLength(5);
      for (const [index, part] of parts.entries()) {
        expect(part.width, `${at}: part ${index} is shown`).toBeGreaterThan(0);
        if (index > 0) expect(part.left, `${at}: part ${index} starts after the one before it`)
          .toBeGreaterThanOrEqual(parts[index - 1]!.right);
      }
      expect(parts[4]!.width, `${at}: the title keeps a readable start`).toBeGreaterThanOrEqual(48);
      // The crumb names the article as its heading does, in the language shown.
      expect(await page.locator(".crumb-inner .current").innerText(), `${at}: the title's language`)
        .toBe(await page.locator(".ed-title-text:visible").innerText());
      expect(parts[4]!.height, `${at}: one line`).toBeLessThanOrEqual(24);
      expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), at)
        .toBeLessThanOrEqual(0);
    }
  }
});

// Reader feedback 2026-12-26: "I want the whole article, not only a short
// summary — the body first, and the summary as the summary of it." With a body
// the summary is a standfirst (no panel, quieter than the prose) and the body
// follows it; without one the summary keeps its panel and the page says so.
test("the body is the article and the summary is its summary", async ({ page }) => {
  expect(layoutEntry, "an addressable article with a body").toBeTruthy();
  for (const width of [390, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(`/e/${layoutEntry!.id}/`);
    const scope = `${width}px`;
    const lead = page.locator(".ed-tldr");
    await expect(lead, `${scope}: one summary`).toHaveCount(1);
    await expect(lead).toHaveAttribute("data-summary-role", "lead");
    await expect(lead.locator(".ed-tldr-title.i18n-ja")).toHaveText("この記事の要約");
    await expect(page.locator(".ed-summary-only"), `${scope}: no "summary only" note beside a body`).toHaveCount(0);
    const look = await page.evaluate(() => {
      const summary = document.querySelector<HTMLElement>(".ed-tldr")!;
      const summaryText = summary.querySelector<HTMLElement>(".ed-tldr-body.i18n-ja li, .ed-tldr-body.i18n-ja p")!;
      const prose = document.querySelector<HTMLElement>(".ed-body-prose.i18n-ja")!;
      const paragraph = prose.querySelector<HTMLElement>("p")!;
      const summaryStyle = getComputedStyle(summary);
      return {
        summaryBottom: summary.getBoundingClientRect().bottom,
        proseTop: prose.getBoundingClientRect().top,
        summaryHeight: summary.getBoundingClientRect().height,
        proseHeight: prose.getBoundingClientRect().height,
        panel: [summaryStyle.backgroundImage, summaryStyle.borderTopWidth, summaryStyle.borderRightWidth],
        summaryFont: Number.parseFloat(getComputedStyle(summaryText).fontSize),
        proseFont: Number.parseFloat(getComputedStyle(paragraph).fontSize),
        summaryColor: getComputedStyle(summaryText).color,
        proseColor: getComputedStyle(paragraph).color,
      };
    });
    expect(look.summaryBottom, `${scope}: the summary stands above the body`).toBeLessThanOrEqual(look.proseTop);
    expect(look.panel, `${scope}: the summary is not a panel`).toEqual(["none", "0px", "0px"]);
    expect(look.proseFont, `${scope}: the body is set larger than its summary`).toBeGreaterThan(look.summaryFont);
    expect(look.summaryColor, `${scope}: the summary is quieter than the body`).not.toBe(look.proseColor);
    expect(look.proseHeight, `${scope}: the body is the larger block`).toBeGreaterThan(look.summaryHeight);
  }

  // Without a body the summary is all there is: it keeps its panel and its
  // "AI summary" name, and the note under it says which kind of page this is.
  expect(summaryOnlyEntry, "an addressable summary-only article").toBeTruthy();
  await page.goto(`/e/${summaryOnlyEntry!.id}/`);
  await expect(page.locator(".ed-tldr")).toHaveAttribute("data-summary-role", "main");
  await expect(page.locator(".ed-tldr-title.i18n-ja")).toHaveText("AI 要約");
  expect(
    await page.locator(".ed-tldr").evaluate((node) => getComputedStyle(node).borderTopWidth),
    "the only summary on the page keeps its panel",
  ).toBe("1px");

  const waitingHref = await page.evaluate(async (ids) => {
    for (const id of ids) {
      const html = await (await fetch(`/e/${id}/`)).text();
      if (html.includes('data-body-state="waiting"')) return `/e/${id}/`;
    }
    return null;
  }, entries
    .filter((entry) => isAddressableDetailEntry(entry) && hasUsableDetailSummary(entry) && !bodies[entry.id])
    .slice(0, 40)
    .map((entry) => entry.id));
  // A corpus where every eligible article has its body is valid.
  if (!waitingHref) return;
  await page.goto(waitingHref);
  const waiting = page.locator(".ed-summary-only.ed-body-waiting");
  await expect(waiting).toBeVisible();
  await expect(page.locator(".ed-body-prose")).toHaveCount(0);
  await expect(waiting.locator(".ed-summary-only-head .i18n-ja")).toHaveText("解説本文は生成待ち");
  await expect(waiting.locator(".ed-summary-only-note .i18n-ja")).toContainText("現在 AI 要約のみ");
  await expect(waiting.locator(".ed-summary-only-note .i18n-ja")).toContainText("完了時刻は確約できない");
  await expect(page.locator('a.ed-header-cta[target="_blank"]'), "the source link stays").toBeVisible();
});

// Reader request 2026-12-26: "the body, and on top of it a summary of about
// three bullet points." The page lists the stored prose one sentence per point,
// at most three, with and without a body. The prose itself is unchanged: the
// search metadata of the same page carries it without a marker, and the list
// drops none of it.
test("the summary is listed as at most three points and loses nothing", async ({ page }) => {
  type SummaryFixture = ArticleFixture & { summaryJa?: string | null; summaryEn?: string | null };
  const squash = (text: string) => text.replace(/\s+/g, "");
  const listMarker = /^(?:[・•‣▪●◦]|[*\-–—]\s|\d{1,2}[.)]\s|[①-⑩])/u;
  const usable = (entry: SummaryFixture) =>
    isAddressableDetailEntry(entry)
    && hasUsableDetailSummary(entry)
    && Boolean(entry.summaryJa && entry.summaryEn)
    // A stage-2 record shows its own longer summary; this test reads the index one.
    && !(bodies[entry.id] as { summaryJa?: string } | undefined)?.summaryJa;
  const sentences = (entry: SummaryFixture) => summaryPoints(entry.summaryJa, "ja").length;
  const pool = entries as SummaryFixture[];
  const withBody = pool.find((entry) => usable(entry) && hasBothBodies(entry) && sentences(entry) >= 2);
  const withoutBody = pool.find((entry) => usable(entry) && !bodies[entry.id] && sentences(entry) >= 2);
  const oneSentence = pool.find((entry) => usable(entry) && sentences(entry) === 1);
  expect(withBody, "an article with a body and a summary of two or more sentences").toBeTruthy();
  expect(withoutBody, "a summary-only article with a summary of two or more sentences").toBeTruthy();

  for (const [entry, role, title] of [
    [withBody!, "lead", "この記事の要約"],
    [withoutBody!, "main", "AI 要約"],
  ] as const) {
    await page.goto(`/e/${entry.id}/`);
    const summary = page.locator(".ed-tldr");
    await expect(summary).toHaveAttribute("data-summary-role", role);
    await expect(summary.locator(".ed-tldr-title.i18n-ja")).toHaveText(title);
    const prose = await page.locator('meta[data-pagefind-meta="summaryJa[content]"]').getAttribute("content");
    expect(prose, `${role}: the page's search metadata carries the summary`).toBeTruthy();
    expect(prose!, `${role}: the stored summary is prose, not a list`).not.toMatch(/\n/);
    expect(prose!.trim(), `${role}: the stored summary starts with no list marker`).not.toMatch(listMarker);

    const expected = summaryPoints(prose, "ja");
    const items = summary.locator(".ed-tldr-body.i18n-ja .ed-tldr-list > li");
    await expect(items, `${role}: one point per sentence`).toHaveCount(expected.length);
    expect(expected.length, `${role}: two or three points`).toBeGreaterThanOrEqual(2);
    expect(expected.length, `${role}: two or three points`).toBeLessThanOrEqual(3);
    const texts = await items.allTextContents();
    expect(texts.map((text) => text.trim()), `${role}: the points are the sentences, in order`).toEqual(expected);
    expect(squash(texts.join("")), `${role}: nothing of the summary is dropped`).toBe(squash(prose!));
    for (const text of texts) expect(text.trim(), `${role}: the marker is drawn by the page, not typed`).not.toMatch(listMarker);
    await expect(summary.locator(".ed-tldr-body.i18n-ja .ed-tldr-single"), `${role}: not also a paragraph`).toHaveCount(0);

    // The English summary of the same page follows the same rule.
    await page.locator('.lang-btn[data-lang="en"]').click();
    const proseEn = await page.locator('meta[data-pagefind-meta="summaryEn[content]"]').getAttribute("content");
    const expectedEn = summaryPoints(proseEn, "en");
    const itemsEn = summary.locator(".ed-tldr-body.i18n-en .ed-tldr-list > li");
    expect(proseEn, `${role}: the fixture has an English summary`).toBeTruthy();
    if (expectedEn.length >= 2) {
      await expect(itemsEn).toHaveCount(expectedEn.length);
      expect((await itemsEn.allTextContents()).map((text) => text.trim())).toEqual(expectedEn);
    } else {
      await expect(itemsEn).toHaveCount(0);
      await expect(summary.locator(".ed-tldr-body.i18n-en .ed-tldr-single")).toHaveText(proseEn!.trim());
    }
    await page.locator('.lang-btn[data-lang="ja"]').click();

    // At phone width the list stays inside the summary and the page does not scroll sideways.
    await page.setViewportSize({ width: 390, height: 844 });
    const fit = await page.evaluate(() => {
      const box = document.querySelector<HTMLElement>(".ed-tldr")!.getBoundingClientRect();
      const points = [...document.querySelectorAll<HTMLElement>(".ed-tldr-body.i18n-ja .ed-tldr-list > li")];
      return {
        inside: points.every((li) => {
          const rect = li.getBoundingClientRect();
          return rect.left >= box.left - 0.5 && rect.right <= box.right + 0.5 && rect.height > 0;
        }),
        overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      };
    });
    expect(fit.inside, `${role}: every point sits inside the summary at 390px`).toBe(true);
    expect(fit.overflow, `${role}: no sideways scroll at 390px`).toBeLessThanOrEqual(0);
    await page.setViewportSize({ width: 1280, height: 900 });
  }

  // A one-sentence summary is one point: it stays a paragraph, not a list of one.
  if (oneSentence) {
    await page.goto(`/e/${oneSentence.id}/`);
    await expect(page.locator(".ed-tldr-body.i18n-ja .ed-tldr-list")).toHaveCount(0);
    await expect(page.locator(".ed-tldr-body.i18n-ja .ed-tldr-single")).toHaveCount(1);
  }

  // Lists outside the article page keep the prose: no card excerpt on Home
  // starts with a list marker.
  await page.goto("/");
  const cardTexts = await page.locator("#timeline .hd-sum:not(.hd-sum-pending)").allTextContents();
  expect(cardTexts.length, "Home shows card excerpts").toBeGreaterThan(0);
  for (const text of cardTexts) expect(text.trim()).not.toMatch(listMarker);
});

test("canonical source provenance and summary-only details retain their honest states", async ({
  page,
}) => {
  const redirected = entries.find((entry) =>
    isAddressableDetailEntry(entry)
    && canonicalSourceUrl(entry.url) !== entry.url,
  );
  if (redirected) {
    await page.goto(`/e/${redirected.id}/`);
    await expect(page.locator(".ed-src-name")).toHaveText(
      sourceLabel(redirected.source, redirected.url),
    );
    await expect(page.locator(".ed-header-cta")).toHaveAttribute(
      "href",
      canonicalSourceUrl(redirected.url),
    );
    const collection = page.locator("[data-collection-source]");
    await expect(collection).toHaveCount(1);
    if (sourceLabel(redirected.source) === sourceLabel(redirected.source, redirected.url)) {
      await expect(collection, "same source stays in the disclosure").toBeHidden();
      await page.locator(".ed-meta-details > summary").click();
    }
    await expect(collection).toBeVisible();
    await expect(collection).toContainText(sourceLabel(redirected.source));
  }

  expect(summaryOnlyEntry, "an addressable summary-only article").toBeTruthy();
  await page.goto(`/e/${summaryOnlyEntry!.id}/`);
  await expect(page.locator("article.entry-detail")).toHaveAttribute("data-summary-state", "ready");
  await expect(page.locator(".ed-body-prose")).toHaveCount(0);
  await expect(page.locator(".ed-tldr")).toBeVisible();
  await expect(page.locator(".ed-summary-only")).toBeVisible();
  await expect(page.locator(".ed-pending-summary")).toHaveCount(0);
  await expect(page.locator(".ed-disclaim")).toBeVisible();
  await expect(page.locator(".ed-disclaim")).toHaveAttribute("data-disclosure-state", "generated");
  await expect(page.locator(".ed-meta-strip")).toBeHidden();
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.locator(".ed-meta-details > summary").click();
  await expect(page.locator(".ed-meta-strip")).toBeVisible();
  await expect(page.locator(".ed-meta-details > summary")).toBeFocused();

  // The third honest state: no summary yet. The page says so, shows no AI
  // summary block or "AI summary only" note, and its one disclosure describes
  // what is really there instead of calling the page AI-generated.
  // Fully summarized data is a valid state with no such page to visit.
  if (!summaryPendingEntry) return;
  await page.goto(`/e/${summaryPendingEntry.id}/`);
  await expect(page.locator("article.entry-detail")).toHaveAttribute("data-summary-state", "pending");
  await expect(page.locator(".ed-body-prose")).toHaveCount(0);
  await expect(page.locator(".ed-tldr")).toHaveCount(0);
  await expect(page.locator(".ed-summary-only")).toHaveCount(0);
  await expect(page.locator(".ed-pending-summary")).toBeVisible();
  await expect(page.locator(".ed-pending-summary .i18n-ja").first()).toHaveText("AI 要約 準備待ち");
  const pendingDisclosure = page.locator(".ed-disclaim");
  await expect(pendingDisclosure).toHaveCount(1);
  await expect(pendingDisclosure).toBeVisible();
  await expect(pendingDisclosure).toHaveAttribute("data-disclosure-state", "summary-pending");
  await expect(pendingDisclosure).not.toHaveAttribute("data-generation-scope", /.*/);
  const pendingExcerpt = page.locator(".ed-pending-summary [data-source-excerpt]");
  await expect(pendingDisclosure.locator(".i18n-ja")).toContainText(
    (await pendingExcerpt.count()) > 0 ? "タイトルと収集元の抜粋" : "タイトルだけ",
  );
  await expect(pendingDisclosure.locator(".i18n-ja")).toContainText(
    /AI 生成の要約・解説はまだありません.*転載・翻訳ではありません.*元記事/,
  );
  const [pendingBox, disclosureBox] = await Promise.all([
    page.locator(".ed-pending-summary").boundingBox(),
    pendingDisclosure.boundingBox(),
  ]);
  expect(disclosureBox!.y, "the disclosure follows the pending state")
    .toBeGreaterThanOrEqual(pendingBox!.y + pendingBox!.height);
  await expect(page.locator(".ed-header-cta")).toBeVisible();
  await expect(page.locator("[data-ad-placement]")).toHaveCount(0);
});
