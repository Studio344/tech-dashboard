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
