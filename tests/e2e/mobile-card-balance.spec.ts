import type { Page } from "@playwright/test";
import { expect, test } from "./hermetic-test.ts";

// Guards for the 2026-12-25 mobile feedback:
//  1. picture lettering showed through the Top 3 scrim and the card title band
//  2. the card title band had an empty strip and the source/share rows were
//     tall next to a short picture
// Geometry and computed overlay values are asserted, not pixels, so the
// checks do not depend on which articles are in today's data.

const MOBILE = { width: 390, height: 844 };
// Default-muted categories are in the DOM but hidden by the category filter.
const VISIBLE_CARD = 'main article.hd-card:not([data-catvis="muted"])';

/** Alpha of every colour stop in a computed gradient, in order. */
function gradientAlphas(backgroundImage: string): number[] {
  return [...backgroundImage.matchAll(/rgba?\(([^)]+)\)/g)].map((match) => {
    const parts = match[1].split(",").map((part) => Number(part.trim()));
    return parts.length === 4 ? parts[3] : 1;
  });
}

function alphaOf(color: string): number {
  const parts = color.match(/[\d.]+/g)?.map(Number) ?? [];
  return parts.length === 4 ? parts[3] : 1;
}

async function openHome(page: Page): Promise<void> {
  await page.setViewportSize(MOBILE);
  await page.goto("/");
  await expect(page.locator(`${VISIBLE_CARD}`).first()).toBeVisible();
}

test("mobile Top 3 scrim is dense behind the whole text block", async ({ page }) => {
  await openHome(page);
  const items = page.locator(".top-rank-item");
  await expect(items.first()).toBeVisible();
  const scrims = await items.evaluateAll((nodes) =>
    nodes.map((node) => ({
      kind: node.getAttribute("data-card-kind"),
      scrim: getComputedStyle(node, "::after").backgroundImage,
      filter: (() => {
        const img = node.querySelector(".rank-bg img");
        return img ? getComputedStyle(img).filter : null;
      })(),
    })),
  );
  for (const item of scrims) {
    const alphas = gradientAlphas(item.scrim);
    expect(alphas.length, item.scrim).toBeGreaterThanOrEqual(3);
    if (item.kind === "photo") {
      // White text on a white picture needs about 0.6 for 4.5:1; the title
      // starts at the very top of the compact card, so the lightest stop counts.
      expect(Math.min(...alphas), item.scrim).toBeGreaterThanOrEqual(0.7);
      expect(item.filter, "the picture behind the text is softened").toContain("blur");
    } else {
      expect(Math.min(...alphas), item.scrim).toBeGreaterThanOrEqual(0.5);
    }
  }
});

// 2026-12-26 mobile feedback: "can the card be taller? the text is too strong
// and it looks like there is no room". Before: 104 / 125px cards with 8px
// insets, 2px / 5px gaps and a W8 title at 1.34 leading (text = 80% of the
// card height). The three cards must share one rhythm whatever their titles.
for (const { width, height, path } of [
  { width: 390, height: 844, path: "/" },
  { width: 390, height: 844, path: "/en/" },
  { width: 320, height: 568, path: "/" },
  { width: 320, height: 568, path: "/en/" },
]) {
  test(`mobile Top 3 cards share one roomy rhythm at ${width}px on ${path}`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await page.goto(path);
    const items = page.locator(".top-rank-item");
    await expect(items).toHaveCount(3);

    const measure = () => items.evaluateAll((nodes) => nodes.map((node) => {
      const card = node.getBoundingClientRect();
      const style = getComputedStyle(node);
      const title = node.querySelector<HTMLElement>(".rank-title")!;
      const titleStyle = getComputedStyle(title);
      const titleBox = title.getBoundingClientRect();
      const summary = node.querySelector<HTMLElement>(".rank-summary")!.getBoundingClientRect();
      const meta = node.querySelector<HTMLElement>(".rank-meta")!.getBoundingClientRect();
      const numeral = node.querySelector<HTMLElement>(".rank-num")!.getBoundingClientRect();
      const lineHeight = parseFloat(titleStyle.lineHeight);
      return {
        width: card.width,
        height: card.height,
        paddingTop: parseFloat(style.paddingTop),
        paddingBottom: parseFloat(style.paddingBottom),
        titleSize: parseFloat(titleStyle.fontSize),
        titleWeight: Number(titleStyle.fontWeight),
        titleFamily: titleStyle.fontFamily,
        titleColor: titleStyle.color,
        lineHeight,
        titleLines: Math.round(titleBox.height / lineHeight),
        topToTitle: titleBox.top - card.top,
        numeralToTitle: Math.abs(numeral.top - titleBox.top),
        titleToSummary: summary.top - titleBox.bottom,
        summaryToMeta: meta.top - summary.bottom,
        metaToBottom: card.bottom - meta.bottom,
        textShare: (titleBox.height + summary.height + meta.height) / card.height,
        metaInside: meta.bottom <= card.bottom + 0.5 && meta.right <= card.right + 0.5,
        titleInside: titleBox.right <= card.right + 0.5 && titleBox.left >= card.left - 0.5,
      };
    }));

    const cards = await measure();
    const first = cards[0]!;
    for (const [index, card] of cards.entries()) {
      const label = `card ${index + 1}`;
      // Title: same large size and colour as before, lighter face, open leading.
      expect(card.titleSize, `${label} title size`).toBe(16);
      expect(card.titleWeight, `${label} title weight`).toBe(700);
      expect(card.titleFamily, `${label} title is not set in the single-weight W8 face`)
        .not.toContain("Hiragino Kaku Gothic StdN");
      expect(card.titleColor, `${label} title colour`).toBe("rgb(251, 248, 242)");
      expect(card.lineHeight, `${label} title leading`).toBeCloseTo(24, 1);
      expect(card.titleLines, `${label} title lines`).toBeLessThanOrEqual(3);
      // Room around the text.
      expect(card.paddingTop, `${label} top inset`).toBeGreaterThanOrEqual(14);
      expect(card.paddingBottom, `${label} bottom inset`).toBeGreaterThanOrEqual(12);
      expect(card.titleToSummary, `${label} title-to-summary gap`).toBeGreaterThanOrEqual(6);
      expect(card.summaryToMeta, `${label} summary-to-meta gap`).toBeGreaterThanOrEqual(10);
      expect(card.textShare, `${label} text share of the card height`).toBeLessThanOrEqual(0.72);
      expect(card.numeralToTitle, `${label} numeral is level with the first title line`).toBeLessThanOrEqual(1);
      expect(card.metaInside, `${label} source row stays inside the card`).toBe(true);
      expect(card.titleInside, `${label} title stays inside the card`).toBe(true);
      // One rhythm: every inset and gap equals card 1.
      for (const key of [
        "width", "paddingTop", "paddingBottom", "topToTitle", "titleToSummary", "summaryToMeta", "metaToBottom",
      ] as const) {
        expect(Math.abs(card[key] - first[key]), `${label} ${key} equals card 1`).toBeLessThanOrEqual(0.5);
      }
      // Height follows the title lines and nothing else: 129px for two
      // lines, one 24px line more for three.
      const expected = 129 + (Math.max(card.titleLines, 2) - 2) * 24;
      expect(Math.abs(card.height - expected), `${label} height for ${card.titleLines} title lines`)
        .toBeLessThanOrEqual(1);
    }

    // The same three cards with a one-, two- and three-line title (the data
    // of the day decides the real mix, so each case is forced here).
    await items.evaluateAll((nodes) => {
      const texts = [
        "短い題",
        "二行目へ折り返す長さに調整した確認用の見出し文字",
        "三行を超える長さのタイトル。".repeat(8),
      ];
      nodes.forEach((node, index) => {
        for (const span of node.querySelectorAll<HTMLElement>(".rank-title > span")) {
          span.textContent = texts[index]!;
        }
        // CI run 51930244781: the "重要度 高" chip is taller than the plain
        // source row and moved it by 0.90625px on a three-line card. Which
        // cards carry the chip is data too, so the mix is forced: none on
        // the two-line card, one on the three-line card.
        const chip = node.querySelector(":scope > .rank-chip");
        if (index === 1) chip?.remove();
        if (index === 2 && !chip) {
          const forcedChip = document.createElement("span");
          forcedChip.className = "badge importance-badge high rank-chip";
          forcedChip.textContent = "重要度 高";
          node.insertBefore(forcedChip, node.querySelector(":scope > .rank-content-link"));
        }
      });
    });
    const forced = await measure();
    expect(forced.map((card) => card.titleLines), "forced title lines").toEqual([1, 2, 3]);
    // One line sits on the two-line floor; three lines are clamped there.
    expect(Math.abs(forced[0]!.height - forced[1]!.height), "one-line card equals the two-line card")
      .toBeLessThanOrEqual(1);
    expect(Math.abs(forced[1]!.height - 129), "two-line card height").toBeLessThanOrEqual(1);
    expect(Math.abs(forced[2]!.height - 153), "three-line (clamped) card height").toBeLessThanOrEqual(1);
    // The one-line card is left out: it sits on the two-line floor, so its
    // spare 24px line is between the summary and the source row.
    expect(
      Math.abs(forced[2]!.summaryToMeta - forced[1]!.summaryToMeta),
      "three-line card with the chip keeps the two-line card's summary-to-meta gap",
    ).toBeLessThanOrEqual(0.5);
    for (const [index, card] of forced.entries()) {
      expect(card.numeralToTitle, `forced card ${index + 1} numeral is level with the title`).toBeLessThanOrEqual(1);
      expect(Math.abs(card.topToTitle - forced[1]!.topToTitle), `forced card ${index + 1} title offset`)
        .toBeLessThanOrEqual(0.5);
      expect(Math.abs(card.metaToBottom - forced[1]!.metaToBottom), `forced card ${index + 1} source row offset`)
        .toBeLessThanOrEqual(0.5);
      expect(card.metaInside, `forced card ${index + 1} source row stays inside the card`).toBe(true);
    }
    expect(
      await page.evaluate(() => Math.max(document.documentElement.scrollWidth, document.body.scrollWidth)
        <= window.innerWidth),
      "no horizontal scroll",
    ).toBe(true);
  });
}

// The roomier phone card must not reach the >=721px picture cards.
test("Top 3 picture cards above the phone breakpoint keep their heavy title and 196px height", async ({ page }) => {
  for (const viewport of [{ width: 721, height: 1024 }, { width: 768, height: 1024 }, { width: 1440, height: 900 }]) {
    await page.setViewportSize(viewport);
    await page.goto("/");
    const cards = await page.locator(".top-rank-item").evaluateAll((nodes) => nodes.map((node) => {
      const style = getComputedStyle(node);
      const title = getComputedStyle(node.querySelector(".rank-title")!);
      return {
        height: node.getBoundingClientRect().height,
        padding: `${style.paddingTop} ${style.paddingBottom}`,
        title: `${title.fontWeight} ${title.fontSize}/${title.lineHeight}`,
        family: title.fontFamily,
      };
    }));
    expect(cards).toHaveLength(3);
    for (const [index, card] of cards.entries()) {
      const label = `${viewport.width}px card ${index + 1}`;
      expect(Math.abs(card.height - 196), `${label} height`).toBeLessThanOrEqual(0.5);
      expect(card.padding, `${label} block padding`).toBe("10px 11px");
      expect(card.title, `${label} title font`).toBe("800 17px/23.46px");
      expect(card.family, `${label} title face`).toContain("Hiragino Kaku Gothic StdN");
    }
  }
});

test("mobile card title band is opaque enough and has no empty strip", async ({ page }) => {
  await openHome(page);
  const cards = page.locator(VISIBLE_CARD);
  const measured = await cards.evaluateAll((nodes) =>
    nodes.slice(0, 12).map((node) => {
      const band = node.querySelector<HTMLElement>(".hd-t")!;
      const link = band.querySelector("a")!;
      const range = document.createRange();
      range.selectNodeContents(link);
      const rects = [...range.getClientRects()].filter((rect) => rect.width > 0 && rect.height > 0);
      const textHeight = Math.max(...rects.map((rect) => rect.bottom)) - Math.min(...rects.map((rect) => rect.top));
      const style = getComputedStyle(band);
      const media = node.querySelector(".hd-media")!.getBoundingClientRect();
      const card = node.getBoundingClientRect();
      return {
        id: node.getAttribute("data-entry-id"),
        bandBackground: style.backgroundColor,
        bandHeight: band.getBoundingClientRect().height,
        // The bottom inset is a transparent border (hybrid.css), the top one padding.
        padding:
          parseFloat(style.paddingTop)
          + parseFloat(style.paddingBottom)
          + parseFloat(style.borderBottomWidth),
        textHeight,
        mediaHeight: media.height,
        belowMedia: card.bottom - media.bottom,
      };
    }),
  );
  expect(measured.length).toBeGreaterThan(0);
  for (const card of measured) {
    expect(alphaOf(card.bandBackground), `${card.id} band alpha`).toBeGreaterThanOrEqual(0.8);
    // Band = title lines + its padding; a few px of line-box slack, no spare line.
    expect(card.bandHeight - card.textHeight - card.padding, `${card.id} empty strip`).toBeLessThan(10);
    // Picture-led: the media is at least 208px and outweighs the rows under it.
    expect(card.mediaHeight, `${card.id} media height`).toBeGreaterThanOrEqual(208);
    expect(card.mediaHeight, `${card.id} media vs text rows`).toBeGreaterThan(card.belowMedia * 1.5);
  }
});

test("mobile pending card keeps a 44px share target beside a compact source row", async ({ page }) => {
  await openHome(page);
  const pending = page.locator(`${VISIBLE_CARD}[data-summary-state="pending"]`).first();
  test.skip((await pending.count()) === 0, "fully summarized homepage data is a valid state");
  await pending.scrollIntoViewIfNeeded();
  const box = await pending.evaluate((node) => {
    const rect = (el: Element) => {
      const r = el.getBoundingClientRect();
      return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height };
    };
    return {
      card: rect(node),
      media: rect(node.querySelector(".hd-media")!),
      badge: rect(node.querySelector(".summary-pending-badge")!),
      source: rect(node.querySelector(".hd-foot b")!),
      time: rect(node.querySelector(".hd-foot time")!),
      share: rect(node.querySelector(".hd-foot .article-share")!),
    };
  });
  expect(box.share.width).toBeGreaterThanOrEqual(44);
  expect(box.share.height).toBeGreaterThanOrEqual(44);
  // The hit area stays inside the card and under the picture.
  expect(box.share.top).toBeGreaterThanOrEqual(box.media.bottom - 0.5);
  expect(box.share.bottom).toBeLessThanOrEqual(box.card.bottom + 0.5);
  expect(box.share.right).toBeLessThanOrEqual(box.card.right);
  // It does not cover the badge, the source or the time.
  for (const [name, other] of [["badge", box.badge], ["source", box.source], ["time", box.time]] as const) {
    expect(other.right, `${name} clears the share target`).toBeLessThanOrEqual(box.share.left);
  }
  // Badge + source rows together are no taller than 72px (was 80px).
  expect(box.card.bottom - box.media.bottom).toBeLessThanOrEqual(72);
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth))
    .toBe(true);
});
