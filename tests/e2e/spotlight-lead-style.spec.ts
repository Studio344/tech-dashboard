import type { Locator, Page } from "@playwright/test";
import { expect, test } from "./hermetic-test.ts";

// Rendered style contracts of the home Spotlight lead (.featured.hd-lead),
// from reader feedback on 2026-12-26:
//   - the title is never underlined (rest, hover, keyboard focus), and
//     keyboard focus is shown by the ring around the whole lead;
//   - on phones the colour panel is a rounded sheet over the photo (no ruled
//     photo edge), the panel stays opaque so the photo never shows behind the
//     text, and the page does not scroll sideways;
//   - the desktop lead keeps its shape.
// The stylesheet-level half of these contracts (every link state, every
// category colour's contrast) is in tests/spotlight-lead-style.test.ts.

const LEAD = "article.featured.hd-lead";

async function openHome(page: Page, path: string, width: number, height: number): Promise<Locator> {
  await page.addInitScript(() => {
    // The share button is only shown where the Web Share API exists.
    Object.defineProperty(navigator, "share", { configurable: true, value: async () => {} });
    Object.defineProperty(navigator, "canShare", { configurable: true, value: () => true });
  });
  await page.setViewportSize({ width, height });
  await page.goto(path, { waitUntil: "domcontentloaded" });
  const lead = page.locator(LEAD);
  await expect(lead).toHaveCount(1);
  await expect(lead).toHaveAttribute("data-lead-clickable", "");
  return lead;
}

function titleDecoration(lead: Locator): Promise<string> {
  return lead.locator(".featured-title a").evaluate((node) => getComputedStyle(node).textDecorationLine);
}

async function expectNoHorizontalScroll(page: Page, label: string): Promise<void> {
  const widths = await page.evaluate(() => ({
    document: document.documentElement.scrollWidth,
    body: document.body.scrollWidth,
    viewport: window.innerWidth,
  }));
  expect(widths.document, `${label}: document is not wider than the viewport`).toBeLessThanOrEqual(widths.viewport);
  expect(widths.body, `${label}: body is not wider than the viewport`).toBeLessThanOrEqual(widths.viewport);
}

// :hover is also the state a tap leaves behind on a touch screen.
async function expectTitleNotUnderlinedOnHover(page: Page, lead: Locator): Promise<void> {
  expect(await titleDecoration(lead), "at rest").toBe("none");
  await lead.locator(".featured-title a").hover();
  expect(await titleDecoration(lead), "pointer over the title").toBe("none");
  await lead.locator(".featured-label").hover();
  expect(await titleDecoration(lead), "pointer over the lead").toBe("none");
  await page.mouse.move(0, 0);
}

async function expectFocusRingWithoutUnderline(page: Page, lead: Locator): Promise<void> {
  const titleLink = lead.locator(".featured-title a");
  await titleLink.focus();
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.press("Tab");
  await expect(titleLink).toBeFocused();
  expect(await titleDecoration(lead), "keyboard focus").toBe("none");
  const ring = await lead.evaluate((node) => {
    const style = getComputedStyle(node);
    return { style: style.outlineStyle, width: parseFloat(style.outlineWidth) };
  });
  expect(ring.style, "keyboard focus is a ring around the lead").toBe("solid");
  expect(ring.width).toBeGreaterThanOrEqual(2);
}

for (const path of ["/", "/en/"]) {
  test(`the lead title is not underlined on a phone, at rest or in the hover state (${path})`, async ({ page }) => {
    const lead = await openHome(page, path, 390, 844);
    await expectTitleNotUnderlinedOnHover(page, lead);
  });

  for (const [width, height] of [[390, 844], [320, 568]] as const) {
    test(`the phone lead is a rounded sheet over the photo without sideways scroll (${path}, ${width}px)`, async ({ page }) => {
      const lead = await openHome(page, path, width, height);
      await expectNoHorizontalScroll(page, `${path} ${width}px`);
      await expect(lead.locator(".featured-title a")).toHaveAttribute("href", /^(\/en)?\/e\/[^/]+\/$|^https?:\/\//);

      const shape = await lead.evaluate((node) => {
        const style = getComputedStyle(node);
        const rect = node.getBoundingClientRect();
        const body = node.querySelector<HTMLElement>(".featured-body")!;
        const bodyStyle = getComputedStyle(body);
        return {
          radius: style.borderTopLeftRadius,
          overflow: style.overflow,
          shadow: style.boxShadow,
          left: rect.left,
          right: rect.right,
          viewport: window.innerWidth,
          bodyColor: bodyStyle.backgroundColor,
          bodyImage: bodyStyle.backgroundImage,
        };
      });
      expect(shape.radius).toBe("16px");
      expect(shape.overflow).toBe("hidden");
      expect(shape.shadow).not.toBe("none");
      expect(shape.left).toBeGreaterThanOrEqual(0);
      expect(shape.right).toBeLessThanOrEqual(shape.viewport);
      // The text panel is a gradient of opaque colours on an opaque colour.
      expect(shape.bodyImage).toContain("linear-gradient");
      for (const paint of [shape.bodyColor, shape.bodyImage]) {
        expect(paint, "panel paint has no transparency").not.toMatch(/transparent|rgba\(|\/\s*[0-9.]+%?\s*\)/);
      }

      const kind = await lead.getAttribute("data-lead-kind");
      test.skip(kind !== "photo", `current data builds a ${kind} lead; the photo edge does not exist`);

      // The share script reveals the button after load.
      await expect(lead.locator(".featured-thumb [data-article-share]")).toBeVisible();
      const edge = await lead.evaluate((node) => {
        const box = (selector: string) => node.querySelector<HTMLElement>(selector)!.getBoundingClientRect();
        const thumb = node.querySelector<HTMLElement>(".featured-thumb")!;
        const body = node.querySelector<HTMLElement>(".featured-body")!;
        const texts = [".featured-label", ".featured-title", ".featured-meta"].map((selector) => box(selector).left);
        const summary = Array.from(node.querySelectorAll<HTMLElement>(".featured-sum")).find((el) => el.offsetParent);
        if (summary) texts.push(summary.getBoundingClientRect().left);
        const share = thumb.querySelector<HTMLElement>("[data-article-share]");
        return {
          thumbLeft: thumb.getBoundingClientRect().left,
          thumbRight: thumb.getBoundingClientRect().right,
          imageRight: thumb.querySelector("img")!.getBoundingClientRect().right,
          thumbRule: getComputedStyle(thumb).borderRightWidth,
          bodyLeft: body.getBoundingClientRect().left,
          bodyTopLeftRadius: getComputedStyle(body).borderTopLeftRadius,
          bodyBottomLeftRadius: getComputedStyle(body).borderBottomLeftRadius,
          bodyTopRightRadius: getComputedStyle(body).borderTopRightRadius,
          minTextLeft: Math.min(...texts),
          shareRight: share!.getBoundingClientRect().right,
        };
      });
      expect(edge.thumbRule, "no ruled edge between photo and panel").toBe("0px");
      expect(edge.bodyTopLeftRadius).toBe("22px");
      expect(edge.bodyBottomLeftRadius).toBe("22px");
      expect(edge.bodyTopRightRadius).toBe("0px");
      // The boxes stay side by side; the picture runs under the sheet by the
      // sheet's radius, so it fills the sheet's rounded corners.
      expect(Math.abs(edge.bodyLeft - edge.thumbRight), "panel starts where the photo column ends").toBeLessThanOrEqual(1);
      expect(edge.imageRight - edge.bodyLeft, "picture continues under the sheet").toBeCloseTo(22, 0);
      // The visible photo keeps portal.css's compact column: clamp(88px, 26vw, 104px).
      const visiblePhoto = edge.bodyLeft - edge.thumbLeft;
      expect(visiblePhoto).toBeGreaterThanOrEqual(87.5);
      expect(visiblePhoto).toBeLessThanOrEqual(104.5);
      // Text starts on the panel, clear of the photo and of the corner curve.
      expect(edge.minTextLeft - edge.bodyLeft, "text is inset from the sheet edge").toBeGreaterThanOrEqual(11.5);
      expect(edge.shareRight, "share button is not under the sheet").toBeLessThanOrEqual(edge.bodyLeft + 0.5);
    });
  }
}

test("the desktop lead title is not underlined and the lead keeps its desktop shape", async ({ page }) => {
  const lead = await openHome(page, "/", 1440, 900);
  await expectNoHorizontalScroll(page, "/ 1440px");

  const shape = await lead.evaluate((node) => {
    const style = getComputedStyle(node);
    const body = node.querySelector<HTMLElement>(".featured-body")!;
    const bodyStyle = getComputedStyle(body);
    const thumb = node.querySelector<HTMLElement>(".featured-thumb");
    return {
      radius: style.borderTopLeftRadius,
      shadow: style.boxShadow,
      minHeight: style.minHeight,
      bodyRadius: bodyStyle.borderTopLeftRadius,
      bodyMargin: bodyStyle.marginLeft,
      bodyImage: bodyStyle.backgroundImage,
      bodyShadow: bodyStyle.boxShadow,
      bodyLeft: body.getBoundingClientRect().left,
      thumbRight: thumb ? thumb.getBoundingClientRect().right : null,
    };
  });
  expect(shape.radius).toBe("6px");
  expect(shape.shadow).toBe("none");
  expect(shape.bodyRadius).toBe("0px");
  expect(shape.bodyMargin).toBe("0px");
  expect(shape.bodyImage).toBe("none");
  expect(shape.bodyShadow).toBe("none");
  if (shape.thumbRight !== null) {
    expect(shape.bodyLeft, "photo and panel sit side by side").toBeGreaterThanOrEqual(shape.thumbRight - 0.5);
  }

  await expectTitleNotUnderlinedOnHover(page, lead);
  await expectFocusRingWithoutUnderline(page, lead);
});
