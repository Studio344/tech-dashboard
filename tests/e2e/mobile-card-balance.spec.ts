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
    const rhythmGap = (card: (typeof cards)[number]) =>
      card.summaryToMeta - Math.max(2 - card.titleLines, 0) * card.lineHeight;
    for (const [index, card] of cards.entries()) {
      const label = `card ${index + 1}`;
      // Title: same large size and colour as before, lighter face, open leading.
      expect(card.titleSize, `${label} title size`).toBe(16);
      // 600 since 2026-12-27 (700 before): the article-title weight, portal.css.
      expect(card.titleWeight, `${label} title weight`).toBe(600);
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
        "width", "paddingTop", "paddingBottom", "topToTitle", "titleToSummary", "metaToBottom",
      ] as const) {
        expect(Math.abs(card[key] - first[key]), `${label} ${key} equals card 1`).toBeLessThanOrEqual(0.5);
      }
      // The summary-to-meta gap is compared without the spare line of a
      // one-line title: that card sits on the two-line floor and its unused
      // 24px title line is between the summary and the source row (hybrid.css;
      // the forced mix below pins it). Which card has a one-line title is
      // data (CI run 52271709942: card 3, "MuseにGISを渡してみた").
      expect(
        Math.abs(rhythmGap(card) - rhythmGap(first)),
        `${label} summaryToMeta equals card 1 (less the spare line of a one-line title)`,
      ).toBeLessThanOrEqual(0.5);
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
    // The one-line card sits on the two-line floor, so its spare 24px line
    // is between the summary and the source row, and nowhere else.
    expect(
      Math.abs(forced[0]!.summaryToMeta - forced[1]!.summaryToMeta - 24),
      "one-line card keeps the two-line card's summary-to-meta gap plus its spare title line",
    ).toBeLessThanOrEqual(0.5);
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
// 2026-12-27: the title is the article-title weight (600) in the multi-weight
// family at every width; it was 800 in the single-weight W8 face until then.
test("Top 3 picture cards above the phone breakpoint keep their 17px title and share one height", async ({ page }) => {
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
      // An 84px drawing above the text since 2027-01-02 (196px cards before);
      // the card with the longest title sets the height of all three.
      expect(Math.abs(card.height - cards[0]!.height), `${label} height`).toBeLessThanOrEqual(0.5);
      expect(card.height, `${label} height with four title lines at most`).toBeLessThanOrEqual(252);
      expect(card.padding, `${label} block padding`).toBe("10px 11px");
      expect(card.title, `${label} title font`).toBe("600 17px/23.46px");
      expect(card.family, `${label} title is not set in the single-weight W8 face`)
        .not.toContain("Hiragino Kaku Gothic StdN");
    }
  }
});

test("mobile card title is never on a see-through plate over a picture and has no empty strip", async ({ page }) => {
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
      const bandBox = band.getBoundingClientRect();
      const media = node.querySelector(".hd-media")!.getBoundingClientRect();
      const card = node.getBoundingClientRect();
      const picture = node.querySelector(".hd-media img, .hd-media > .hd-init")!.getBoundingClientRect();
      return {
        id: node.getAttribute("data-entry-id"),
        kind: node.getAttribute("data-card-kind"),
        bandBackground: style.backgroundColor,
        bandBackdrop: style.backdropFilter,
        bandHeight: bandBox.height,
        bandRight: bandBox.right,
        padding:
          parseFloat(style.paddingTop)
          + parseFloat(style.paddingBottom)
          + parseFloat(style.borderBottomWidth),
        textHeight,
        pictureLeft: picture.left,
        pictureWidth: picture.width,
        pictureHeight: picture.height,
        mediaHeight: media.height,
        belowMedia: card.bottom - media.bottom,
      };
    }),
  );
  expect(measured.length).toBeGreaterThan(0);
  for (const card of measured) {
    // 2026-12-25: picture lettering showed through a 0.68 plate behind the
    // title. 2026-12-27 (list row): the title has no plate at all because it
    // is not on the picture; it sits beside it, on the page background.
    expect(alphaOf(card.bandBackground), `${card.id} title has no plate`).toBe(0);
    expect(card.bandBackdrop, `${card.id} title has no blur plate`).toBe("none");
    expect(card.bandRight, `${card.id} title ends before the picture`).toBeLessThanOrEqual(card.pictureLeft - 15.5);
    // Band = title lines + its padding; a few px of line-box slack, no spare line.
    expect(card.bandHeight - card.textHeight - card.padding, `${card.id} empty strip`).toBeLessThan(10);
    // The picture (photo) or the category tile (cover) is one 96x72 box, so
    // the text is never a tall block next to a missing picture.
    expect(Math.abs(card.pictureWidth - 96), `${card.id} picture box width`).toBeLessThanOrEqual(0.5);
    expect(Math.abs(card.pictureHeight - 72), `${card.id} picture box height`).toBeLessThanOrEqual(0.5);
    // The source/share row under the text and picture stays compact: at most
    // 49px (8 + the 28px share pill + 12 + the 1px line), 65px with a pending badge.
    expect(card.mediaHeight, `${card.id} text and picture block`).toBeGreaterThanOrEqual(72);
    expect(card.belowMedia, `${card.id} rows under the text and picture`).toBeLessThanOrEqual(72);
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

// ---------------------------------------------------------------------------
// 2026-12-26 phone feedback (site owner, on a phone): "the top page reads as
// all text; the card summary may not be needed, or put the title and summary
// inside the picture". Adopted: the picture-led card. On the one-column phone
// list the picture is a row of its own (16:9 then, 1.905:1 since 2026-12-27,
// the shape of a 1200x630 og:image), the title sits under it on the
// card surface and the summary is not displayed.
//
// Later on 2026-12-27 the site owner chose the list row "F" from the
// comparison shots: one article = one row without a box, the category line
// and the full title at the left, a 96x72 picture (a category tile for a
// cover card) at the right, source/time/share under both and a 1px line
// under the row; a three-line title gives a 157px row. The summary is still
// not displayed. The stylesheet half of the contract is in
// tests/mobile-card-picture-led.test.ts.
//
// Data premises, stated where they matter: which cards have a picture, which
// are still waiting for a summary and how long titles are all depend on the
// day's data, so every rule is asserted per card kind and state, and the edge
// cases (long title, failed picture) are forced on a real card.

type Box = { left: number; right: number; top: number; bottom: number; width: number; height: number };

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
  return page.locator(VISIBLE_CARD).evaluateAll((nodes) => nodes
    .filter((node) => node.getClientRects().length > 0)
    .map((node) => {
      const box = (element: Element | null): Box | null => {
        if (!element || element.getClientRects().length === 0) return null;
        const rect = element.getBoundingClientRect();
        return {
          left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom, width: rect.width, height: rect.height,
        };
      };
      const title = node.querySelector<HTMLElement>(".hd-t")!;
      const titleStyle = getComputedStyle(title);
      const kind = node.getAttribute("data-card-kind");
      const picture = kind === "photo"
        ? node.querySelector(node.classList.contains("is-img-failed") ? ".hd-fallback" : ".hd-media img")
        : null;
      const chip = node.querySelector(".hd-kicker > span")!;
      // What is painted behind the card's text: the first opaque background
      // from the card outwards (the phone row has none of its own).
      let surface = "rgba(0, 0, 0, 0)";
      for (let element: Element | null = node; element; element = element.parentElement) {
        const background = getComputedStyle(element).backgroundColor;
        const parts = background.match(/[\d.]+/g)?.map(Number) ?? [];
        if (parts.length < 4 || parts[3] === 1) {
          surface = background;
          break;
        }
      }
      return {
        // Cover card on a phone: the category tile that stands in for a picture.
        tile: box(kind === "cover" ? node.querySelector(".hd-media > .hd-init") : null),
        chipBackground: getComputedStyle(chip).backgroundColor,
        surface,
        shadow: getComputedStyle(node).boxShadow,
        rule: parseFloat(getComputedStyle(node).borderBottomWidth),
        ruleColor: getComputedStyle(node).borderBottomColor,
        paddingTop: parseFloat(getComputedStyle(node).paddingTop),
        paddingBottom: parseFloat(getComputedStyle(node).paddingBottom),
        titleLines: Math.round((title.getBoundingClientRect().height - parseFloat(titleStyle.paddingTop))
          / parseFloat(titleStyle.lineHeight)),
        id: node.getAttribute("data-entry-id"),
        kind,
        state: node.getAttribute("data-summary-state"),
        card: box(node)!,
        media: box(node.querySelector(".hd-media"))!,
        picture: box(picture),
        kicker: box(node.querySelector(".hd-kicker"))!,
        chips: [...node.querySelectorAll(".hd-kicker > span")].map((chip) => box(chip)!),
        chipFont: parseFloat(getComputedStyle(node.querySelector(".hd-kicker")!).fontSize),
        // The "·" between the two labels: a box hung left of the source type.
        separator: (() => {
          const second = node.querySelector(".hd-kicker > span + span");
          const style = second ? getComputedStyle(second, "::before") : null;
          return style ? { content: style.content, left: parseFloat(style.marginLeft), width: parseFloat(style.width) } : null;
        })(),
        kickerOverflow: getComputedStyle(node.querySelector(".hd-kicker")!).overflowX,
        overPicture: getComputedStyle(node.querySelector(".hd-media")!, "::after").content,
        radius: getComputedStyle(node).borderTopLeftRadius,
        title: box(title)!,
        text: box(node.querySelector(".hd-text")),
        foot: box(node.querySelector(".hd-foot"))!,
        share: box(node.querySelector(".hd-foot .article-share")),
        badge: box(node.querySelector(".summary-pending-badge")),
        shownSummaries: [...node.querySelectorAll(".hd-sum:not(.hd-sum-pending)")]
          .filter((element) => element.getClientRects().length > 0).length,
        titleColor: titleStyle.color,
        titleBackground: titleStyle.backgroundColor,
        titleBackdrop: titleStyle.backdropFilter,
        titleShadow: titleStyle.textShadow,
        titleHidden: title.scrollHeight - title.clientHeight,
        titleInset: parseFloat(titleStyle.paddingLeft),
        cardBackground: getComputedStyle(node).backgroundColor,
        cardGap: parseFloat(getComputedStyle(node).marginBottom),
        links: node.querySelectorAll("a[href]").length,
      };
    }));
}

const spread = (values: number[]): number => (values.length === 0 ? 0 : Math.max(...values) - Math.min(...values));
/** hybrid.css, phone row: the picture box, the gap beside it and the row's own insets. */
const PICTURE = { width: 96, height: 72 };
const PICTURE_GAP = 16;
const ROW_INSET = { top: 16, bottom: 12, rule: 1 };
/**
 * Height of a summarized row: 16 above, the taller of the picture (72) and
 * the text (category line, 16px on one line, + 4 + 24 a title line), 8 + the
 * 28px share pill, 12 under, the 1px line. Three title lines give 157px.
 */
const rowHeightFor = (titleLines: number, categoryLine = 16): number =>
  ROW_INSET.top + Math.max(PICTURE.height, categoryLine + 4 + titleLines * 24) + 8 + 28 + ROW_INSET.bottom + ROW_INSET.rule;

async function expectNoSidewaysScroll(page: Page): Promise<void> {
  expect(
    await page.evaluate(() => Math.max(document.documentElement.scrollWidth, document.body.scrollWidth)
      <= window.innerWidth),
    "no horizontal scroll",
  ).toBe(true);
}

for (const { width, height, path } of [
  { width: 390, height: 844, path: "/" },
  { width: 390, height: 844, path: "/en/" },
  { width: 390, height: 844, path: "/page/2/" },
  { width: 320, height: 568, path: "/" },
  { width: 320, height: 568, path: "/en/" },
  // 593-720px since 2026-12-28: the row runs up to 720px (592px before).
  { width: 593, height: 900, path: "/" },
  { width: 656, height: 900, path: "/en/" },
  { width: 720, height: 1024, path: "/" },
  { width: 720, height: 1024, path: "/en/" },
]) {
  test(`phone card is a row with the title beside a 96x72 picture at ${width}px on ${path}`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await page.goto(path);
    await expect(page.locator(VISIBLE_CARD).first()).toBeVisible();
    const cards = await measureCards(page);
    expect(cards.length, "the list has cards to measure").toBeGreaterThan(0);

    for (const card of cards) {
      const label = `${card.id} (${card.kind}, ${card.state})`;
      // A row, not a box: no plate, no shadow, no radius, a 1px line under it.
      expect(alphaOf(card.cardBackground), `${label} row has no plate`).toBe(0);
      expect(card.shadow, `${label} row has no shadow`).toBe("none");
      expect(card.radius, `${label} row has no radius`).toBe("0px");
      expect(card.rule, `${label} 1px line under the row`).toBe(1);
      expect(alphaOf(card.ruleColor), `${label} the line under the row is drawn`).toBe(1);
      expect(card.ruleColor, `${label} the line differs from the page`).not.toBe(card.surface);
      expect(card.paddingTop, `${label} space above the row content`).toBe(ROW_INSET.top);
      expect(card.paddingBottom, `${label} space under the row content`).toBe(ROW_INSET.bottom);
      // The picture (photo) or the category tile (cover): one 96x72 box at the
      // top right of the row, the title 16px to its left.
      const pictureBox = card.kind === "photo" ? card.picture : card.tile;
      expect(pictureBox, `${label} picture box is rendered`).not.toBeNull();
      expect(Math.abs(pictureBox!.width - PICTURE.width), `${label} picture box width`).toBeLessThanOrEqual(0.5);
      expect(Math.abs(pictureBox!.height - PICTURE.height), `${label} picture box height`).toBeLessThanOrEqual(0.5);
      expect(Math.abs(pictureBox!.top - card.media.top), `${label} picture box starts the row content`).toBeLessThanOrEqual(0.5);
      expect(Math.abs(card.media.top - card.card.top - ROW_INSET.top), `${label} row content starts 16px under the row top`)
        .toBeLessThanOrEqual(0.5);
      expect(Math.abs(card.card.right - pictureBox!.right), `${label} picture box is at the right edge`)
        .toBeLessThanOrEqual(0.5);
      expect(Math.abs(pictureBox!.left - card.title.right - PICTURE_GAP), `${label} 16px between the title and the picture`)
        .toBeLessThanOrEqual(0.5);
      // Category line: plain lettering at the left, above the title, never on the picture.
      expect(Math.abs(card.kicker.top - card.media.top), `${label} category line starts the row content`).toBeLessThanOrEqual(0.5);
      expect(card.kicker.bottom, `${label} category line ends above the title`).toBeLessThanOrEqual(card.title.top + 0.5);
      expect(Math.abs(card.kicker.left - card.card.left), `${label} category line starts at the row edge`).toBeLessThanOrEqual(0.5);
      expect(card.kicker.right, `${label} category line ends before the picture`).toBeLessThanOrEqual(pictureBox!.left + 0.5);
      expect(card.chips, `${label} category and source type`).toHaveLength(2);
      // The two labels and the "·" between them. On one line the "·" is in
      // the 20px between the labels. A pair that is wider than the title
      // column (a long English category at 320px: 176px) puts the source type
      // on a second line, at the row edge; the "·" then hangs outside the
      // category line's box, which clips it, so no line starts with a "·".
      // Nothing else may wrap the pair, and neither label breaks inside.
      const [category, sourceType] = [card.chips[0]!, card.chips[1]!];
      const column = pictureBox!.left - PICTURE_GAP - card.card.left;
      expect(card.separator, `${label} separator`).toEqual({ content: '"·"', left: -20, width: 20 });
      expect(category.height, `${label} category is one line`).toBeLessThanOrEqual(16.5);
      expect(sourceType.height, `${label} source type is one line`).toBeLessThanOrEqual(16.5);
      if (sourceType.top < category.bottom - 0.5) {
        expect(Math.abs(sourceType.top - category.top), `${label} the two are on one line`).toBeLessThanOrEqual(0.5);
        expect(Math.abs(sourceType.left - category.right - 20), `${label} 20px between the two, for the "·"`)
          .toBeLessThanOrEqual(0.5);
      } else {
        expect(category.width + 20 + sourceType.width, `${label} wraps only when the pair does not fit ${column}px`)
          .toBeGreaterThan(column);
        expect(Math.abs(sourceType.top - category.bottom), `${label} source type is the next line`).toBeLessThanOrEqual(0.5);
        expect(Math.abs(sourceType.left - card.kicker.left), `${label} wrapped source type starts at the row edge`)
          .toBeLessThanOrEqual(0.5);
        expect(sourceType.left + card.separator!.left + card.separator!.width, `${label} the "·" is outside the wrapped line`)
          .toBeLessThanOrEqual(card.kicker.left + 0.5);
        expect(card.kickerOverflow, `${label} the "·" outside the line is clipped`).toBe("hidden");
      }
      expect(card.chips[1]!.right, `${label} source type ends before the picture`).toBeLessThanOrEqual(pictureBox!.left + 0.5);
      expect(card.chipFont, `${label} category lettering`).toBe(12);
      expect(alphaOf(card.chipBackground), `${label} category lettering has no chip plate`).toBe(0);
      // Nothing is drawn over a picture (no colour bar, no gradient, no chips).
      if (card.kind === "photo") expect(card.overPicture, `${label} nothing drawn over the picture`).toBe("none");
      // The title is on the page background: its contrast is the same
      // whatever the picture is (AAA, 7:1; the tokens give about 15:1).
      expect(alphaOf(card.titleBackground), `${label} title has no plate`).toBe(0);
      expect(alphaOf(card.surface), `${label} the surface behind the title is opaque`).toBe(1);
      expect(card.titleBackdrop, `${label} no blur plate`).toBe("none");
      expect(card.titleShadow, `${label} no text shadow`).toBe("none");
      expect(contrastRatio(card.titleColor, card.surface), `${label} title contrast`).toBeGreaterThanOrEqual(7);
      // Full title, inside the card.
      expect(card.titleHidden, `${label} title is not clipped`).toBeLessThanOrEqual(1);
      expect(card.title.left, `${label} title inside the card`).toBeGreaterThanOrEqual(card.card.left - 0.5);
      expect(card.title.right, `${label} title inside the card`).toBeLessThanOrEqual(card.card.right + 0.5);
      expect(card.title.bottom, `${label} title ends inside the media block`).toBeLessThanOrEqual(card.media.bottom + 0.5);
      // Summary: not displayed once it exists; the pending state stays visible.
      if (card.state === "ready") {
        expect(card.text, `${label} has no summary row`).toBeNull();
        expect(card.shownSummaries, `${label} shows no summary text`).toBe(0);
        expect(Math.abs(card.foot.top - card.media.bottom), `${label} source row follows the title`).toBeLessThanOrEqual(0.5);
      } else {
        expect(card.badge, `${label} keeps its pending badge`).not.toBeNull();
        expect(card.badge!.top, `${label} pending badge is under the title`).toBeGreaterThanOrEqual(card.media.bottom - 0.5);
      }
      expect(card.foot.bottom, `${label} source row is on the card`).toBeLessThanOrEqual(card.card.bottom + 0.5);
      // One link per card (the title); the share control is its own 44px target.
      expect(card.links, `${label} has one link`).toBe(1);
      if (card.share) {
        expect(card.share.width, `${label} share width`).toBeGreaterThanOrEqual(44);
        expect(card.share.height, `${label} share height`).toBeGreaterThanOrEqual(44);
        expect(card.share.right, `${label} share inside the card`).toBeLessThanOrEqual(card.card.right + 0.5);
        expect(card.share.bottom, `${label} share target ends inside the row`).toBeLessThanOrEqual(card.card.bottom + 0.5);
        expect(card.share.top, `${label} share target clears the title`).toBeGreaterThanOrEqual(card.title.bottom - 0.5);
        expect(card.share.top, `${label} share target clears the picture`).toBeGreaterThanOrEqual(pictureBox!.bottom - 0.5);
        // The row is as tall as its lines need and no taller: 157px for a
        // three-line title, 137px for one or two lines (the picture's height).
        // The text-and-picture block is the taller of the two, the row is
        // that block plus the source row and the row's insets, nothing more.
        expect(
          Math.abs(card.media.height - Math.max(PICTURE.height, card.kicker.height + 4 + card.titleLines * 24)),
          `${label} text and picture block height`,
        ).toBeLessThanOrEqual(1);
        if (card.state === "ready") {
          expect(
            Math.abs(card.card.height
              - (ROW_INSET.top + card.media.height + card.foot.height + ROW_INSET.bottom + ROW_INSET.rule)),
            `${label} row is its content plus its insets`,
          ).toBeLessThanOrEqual(1);
          // A one-line category line and a one-line source row (the usual
          // case; a long source name may wrap at 320px) give the nominal height.
          if (card.kicker.height <= 16.5 && card.foot.height <= 36.5) {
            expect(Math.abs(card.card.height - rowHeightFor(card.titleLines)),
              `${label} row height for ${card.titleLines} title lines`).toBeLessThanOrEqual(1);
          }
        }
      }
    }
    expect(rowHeightFor(3), "a three-line row").toBe(157);
    expect(rowHeightFor(2), "a two-line row").toBe(137);

    // Repeated parts have one size.
    expect(spread(cards.map((card) => card.card.width)), "card widths").toBeLessThanOrEqual(0.5);
    // One title column down the list, with a picture or with a category tile.
    expect(spread(cards.map((card) => card.title.width)), "title column widths").toBeLessThanOrEqual(0.5);
    expect(spread(cards.map((card) => card.titleInset)), "title insets").toBe(0);
    expect(spread(cards.map((card) => card.cardGap)), "gaps under cards").toBe(0);
    // Rows touch: the 1px line separates them (24px between boxed cards
    // before), and the text starts at the row edge (16px inset inside a box before).
    expect(cards[0]!.cardGap, "no space under a row").toBe(0);
    expect(cards[0]!.titleInset, "text starts at the row edge").toBe(0);
    expect(spread(cards.filter((card) => card.share).map((card) => card.share!.height)), "share target heights")
      .toBeLessThanOrEqual(0.5);
    await expectNoSidewaysScroll(page);
  });
}

test("phone card opens from the picture, the title and the source row; share stays its own control", async ({ page }) => {
  await openHome(page);
  const card = page.locator(VISIBLE_CARD).first();
  const hits = await card.evaluate((node) => {
    node.scrollIntoView({ block: "center", behavior: "instant" });
    const link = node.querySelector<HTMLAnchorElement>(".hd-t a")!;
    const media = node.querySelector(".hd-media")!.getBoundingClientRect();
    const title = node.querySelector(".hd-t")!.getBoundingClientRect();
    const centre = (selector: string): [number, number] => {
      const rect = node.querySelector(selector)!.getBoundingClientRect();
      return [rect.left + rect.width / 2, rect.top + rect.height / 2];
    };
    const hit = ([x, y]: [number, number]) => {
      const element = document.elementFromPoint(x, y);
      return { link: element?.closest("a") === link, share: Boolean(element?.closest(".article-share")) };
    };
    const focusable = [...node.querySelectorAll<HTMLElement>("a[href], button, input, select, textarea, [tabindex]")]
      .filter((element) => element.tabIndex >= 0 && element.getClientRects().length > 0)
      .map((element) => (element === link ? "title" : element.matches(".article-share") ? "share" : element.tagName));
    return {
      // Middle of the picture (or of the category tile of a cover card).
      picture: hit(centre(".hd-media img, .hd-media > .hd-init")),
      // The category line above the title.
      category: hit([media.left + 8, (media.top + title.top) / 2]),
      title: hit(centre(".hd-t")),
      source: hit(centre(".hd-foot b")),
      time: hit(centre(".hd-foot time")),
      share: node.querySelector(".hd-foot .article-share")?.getClientRects().length
        ? hit(centre(".hd-foot .article-share"))
        : null,
      focusable,
      nestedLinks: node.querySelectorAll("a a").length,
      imageAlts: [...node.querySelectorAll<HTMLImageElement>(".hd-media img")].map((image) => image.alt),
      labels: [node, link].map((element) => element.getAttribute("aria-label") ?? element.getAttribute("title")),
      // The link's rendered text: the title, in one language.
      linkText: link.innerText.trim(),
      titleSpans: [...link.querySelectorAll(":scope > span")]
        .filter((element) => element.getClientRects().length > 0).length,
    };
  });
  for (const part of ["picture", "category", "title", "source", "time"] as const) {
    expect(hits[part].link, `a tap on the ${part} opens the article`).toBe(true);
  }
  if (hits.share) {
    expect(hits.share.share, "a tap on the share control reaches the control").toBe(true);
    expect(hits.share.link, "the share control is not covered by the card link").toBe(false);
  }
  // One keyboard stop for the article (the title link), then the share control.
  expect(hits.focusable.filter((name) => name === "title")).toHaveLength(1);
  expect(hits.focusable.filter((name) => name !== "title" && name !== "share")).toEqual([]);
  expect(hits.nestedLinks).toBe(0);
  // The title is announced once: decorative picture, no label repeating it.
  for (const alt of hits.imageAlts) expect(alt).toBe("");
  expect(hits.labels).toEqual([null, null]);
  expect(hits.titleSpans, "one language of the title is rendered").toBe(1);
  expect(hits.linkText.length).toBeGreaterThan(0);

  // Keyboard: focus lands on the title link and the ring is drawn round the card.
  const titleLink = card.locator(".hd-t a");
  await titleLink.focus();
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.press("Tab");
  await expect(titleLink).toBeFocused();
  const outline = await card.evaluate((node) => {
    const style = getComputedStyle(node);
    return { style: style.outlineStyle, width: parseFloat(style.outlineWidth) };
  });
  expect(outline.style).toBe("solid");
  expect(outline.width).toBeGreaterThanOrEqual(2);

  // A real tap on the picture follows the title link.
  const internal = page.locator(`${VISIBLE_CARD}[data-detail-destination="internal"]`).first();
  test.skip((await internal.count()) === 0, "premise: the first page has a card that opens an article page");
  const href = await internal.locator(".hd-t a").getAttribute("href");
  const point = await internal.evaluate((node) => {
    node.scrollIntoView({ block: "center", behavior: "instant" });
    const picture = node.querySelector(".hd-media img, .hd-media > .hd-init")!.getBoundingClientRect();
    return { x: picture.left + picture.width / 2, y: picture.top + picture.height / 2 };
  });
  await Promise.all([
    page.waitForURL((url) => url.pathname === new URL(href!, url).pathname),
    page.mouse.click(point.x, point.y),
  ]);
});

test("phone card holds a very long title and a failed picture without breaking", async ({ page }) => {
  await openHome(page);
  const photo = page.locator(`${VISIBLE_CARD}[data-card-kind="photo"]`).first();
  test.skip((await photo.count()) === 0, "premise: the first page has a card with a picture");
  const id = await photo.getAttribute("data-entry-id");
  const before = (await measureCards(page)).find((card) => card.id === id)!;

  await photo.evaluate((node) => {
    // Forced: a title far longer than any real one, in both languages.
    for (const span of node.querySelectorAll<HTMLElement>(".hd-t a > span")) {
      span.textContent = "とても長いタイトルが何行にも折り返す場合の確認 LongUnbrokenTokenWithoutSpaces ".repeat(6);
    }
    // Forced: the publisher picture fails to load.
    node.querySelector(".hd-media img")!.dispatchEvent(new Event("error"));
  });
  await expect(photo).toHaveClass(/is-img-failed/);
  const after = (await measureCards(page)).find((card) => card.id === id)!;
  // The fallback tile takes the picture's box; the title grows beside it.
  expect(after.picture, "fallback is rendered in the picture box").not.toBeNull();
  expect(Math.abs(after.picture!.height - before.picture!.height), "picture box keeps its height").toBeLessThanOrEqual(0.5);
  expect(Math.abs(after.picture!.width - before.picture!.width), "picture box keeps its width").toBeLessThanOrEqual(0.5);
  expect(Math.abs(after.picture!.left - before.picture!.left), "picture box keeps its place").toBeLessThanOrEqual(0.5);
  expect(Math.abs(after.picture!.top - after.media.top), "picture box stays at the top of the row").toBeLessThanOrEqual(0.5);
  expect(Math.abs(after.picture!.left - after.title.right - PICTURE_GAP), "long title keeps 16px to the picture box")
    .toBeLessThanOrEqual(0.5);
  expect(after.title.height, "title grows with its lines").toBeGreaterThan(before.title.height + 60);
  expect(after.titleHidden, "long title is not clipped").toBeLessThanOrEqual(1);
  expect(after.title.right, "long title stays inside the card").toBeLessThanOrEqual(after.card.right + 0.5);
  expect(after.foot.bottom, "source row stays on the card").toBeLessThanOrEqual(after.card.bottom + 0.5);
  expect(after.foot.top, "source row stays under the title").toBeGreaterThanOrEqual(after.title.bottom - 0.5);
  expect(contrastRatio(after.titleColor, after.surface), "title contrast beside the fallback").toBeGreaterThanOrEqual(7);
  await expectNoSidewaysScroll(page);
});

// The row layout is the one-column card only (up to 720px since 2026-12-28;
// 720px is checked with the row above). From the widths where cards share a
// row, the card is unchanged: title band over the media, summary under it.
// 1181px: both rails are open and the card column is 661px, narrower than the
// 688px column of a 720px viewport, and the cards still share a row.
for (const viewport of [
  { width: 721, height: 1024 },
  { width: 1181, height: 900 },
  { width: 1440, height: 900 },
]) {
  test(`multi-column card keeps the title band over the media and its summary at ${viewport.width}px`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await page.goto("/");
    await expect(page.locator(VISIBLE_CARD).first()).toBeVisible();
    const columns = await page.locator(".hd-grid").first().evaluate((node) =>
      getComputedStyle(node).gridTemplateColumns.split(" ").length);
    expect(columns, "premise: cards share a row at this width").toBeGreaterThan(1);
    const cards = await measureCards(page);
    expect(cards.length, "the list has cards to measure").toBeGreaterThan(0);
    for (const card of cards) {
      const label = `${viewport.width}px ${card.id}`;
      expect(Math.abs(card.title.bottom - card.media.bottom), `${label} title band is flush with the media bottom`)
        .toBeLessThanOrEqual(0.5);
      if (card.picture) {
        expect(Math.abs(card.picture.height - card.media.height), `${label} picture fills the media`).toBeLessThanOrEqual(0.5);
      }
      expect(alphaOf(card.titleBackground), `${label} title band plate`).toBeCloseTo(0.86, 2);
      expect(card.text, `${label} keeps its text row`).not.toBeNull();
      if (card.state === "ready") expect(card.shownSummaries, `${label} shows its summary`).toBe(1);
    }
    await expectNoSidewaysScroll(page);
  });
}
