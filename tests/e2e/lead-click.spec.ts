import type { Locator, Page } from "@playwright/test";
import { expect, test } from "./hermetic-test.ts";

declare global {
  interface Window {
    capturedLeadShare?: ShareData;
  }
}

// The home Spotlight lead (.featured.hd-lead) is clickable as a whole: a click
// on the photo or the panel follows the title link (internal article page or
// external source), while the share button and the source disclosure keep
// their own behaviour and the title link stays the single focus stop.

const LEAD = "article.featured.hd-lead";

async function openHome(page: Page, width: number, height: number): Promise<Locator> {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "share", {
      configurable: true,
      value: async (data: ShareData) => { window.capturedLeadShare = data; },
    });
    Object.defineProperty(navigator, "canShare", { configurable: true, value: () => true });
  });
  await page.setViewportSize({ width, height });
  await page.goto("/", { waitUntil: "domcontentloaded" });
  const lead = page.locator(LEAD);
  await expect(lead).toHaveCount(1);
  await expect(lead).toHaveAttribute("data-lead-clickable", "");
  return lead;
}

async function expectClickFollowsTitle(page: Page, lead: Locator, target: Locator): Promise<void> {
  const titleLink = lead.locator(".featured-title a");
  const href = await titleLink.getAttribute("href");
  expect(href, "lead title exposes a destination").toBeTruthy();
  const external = (await titleLink.getAttribute("data-detail-destination")) === "source";
  await target.scrollIntoViewIfNeeded();
  if (external) {
    const [popup] = await Promise.all([page.waitForEvent("popup"), target.click()]);
    expect(popup.url()).toBe(href);
    await popup.close();
  } else {
    await Promise.all([page.waitForURL((url) => url.pathname === new URL(href!, url).pathname), target.click()]);
  }
}

test("clicking the lead panel follows the title link on desktop", async ({ page }) => {
  const lead = await openHome(page, 1440, 900);
  await expectClickFollowsTitle(page, lead, lead.locator(".featured-body .featured-label"));
});

test("clicking the lead photo follows the title link when the lead has a photo", async ({ page }) => {
  const lead = await openHome(page, 1440, 900);
  const kind = await lead.getAttribute("data-lead-kind");
  test.skip(kind !== "photo", `current data builds a ${kind} lead; the panel test covers it`);
  await expectClickFollowsTitle(page, lead, lead.locator(".hd-lead-media"));
});

test("clicking the lead summary follows the title link on mobile", async ({ page }) => {
  const lead = await openHome(page, 390, 844);
  await expectClickFollowsTitle(page, lead, lead.locator(".featured-summary:visible").first());
});

test("the lead share button and source disclosure do not navigate", async ({ page }) => {
  const lead = await openHome(page, 1440, 900);
  const startUrl = page.url();
  let popups = 0;
  page.on("popup", () => { popups += 1; });

  await lead.locator("[data-article-share]").click();
  await expect.poll(() => page.evaluate(() => window.capturedLeadShare?.url ?? "")).not.toBe("");

  const disclosure = lead.locator(".featured-src.source-disclosure");
  await disclosure.locator("summary").click();
  await expect(disclosure).toHaveAttribute("open", "");
  await disclosure.locator("strong[data-source-disclosure-full]").click();

  expect(page.url()).toBe(startUrl);
  expect(popups).toBe(0);
});

test("keyboard focus stays on the title link and rings the whole lead", async ({ page }) => {
  const lead = await openHome(page, 1440, 900);
  const titleLink = lead.locator(".featured-title a");
  await expect(lead.locator(`a[href="${await titleLink.getAttribute("href")}"]`)).toHaveCount(1);
  await expect(lead.locator("a a")).toHaveCount(0);
  await titleLink.focus();
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.press("Tab");
  await expect(titleLink).toBeFocused();
  const outline = await lead.evaluate((node) => {
    const style = getComputedStyle(node);
    return { style: style.outlineStyle, width: parseFloat(style.outlineWidth) };
  });
  expect(outline.style).toBe("solid");
  expect(outline.width).toBeGreaterThanOrEqual(2);
});
