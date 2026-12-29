import type { CDPSession, Page } from "@playwright/test";
import { expect, test } from "./hermetic-test.ts";

// The priority the browser gives the home lead photo when it first asks for it.
// Above 720px the photo is the large half of the lead and the LCP element: the
// head preload (fetchpriority="high", media="(min-width: 721px)") asks for it
// at high priority, once. At 720px and below it is a 100px thumb beside the
// lead's text, and must not start at high priority next to the render-blocking
// stylesheets, which is why the <img> carries no fetchpriority of its own.
// The source-level half of this contract is in tests/hybrid-design.test.ts.

const LEAD_IMAGE = "article.featured.hd-lead .featured-thumb img";

interface SentRequest {
  url: string;
  initialPriority: string;
}

async function recordRequests(page: Page): Promise<{ cdp: CDPSession; sent: SentRequest[] }> {
  const cdp = await page.context().newCDPSession(page);
  const sent: SentRequest[] = [];
  cdp.on("Network.requestWillBeSent", (event) => {
    sent.push({ url: event.request.url, initialPriority: event.request.initialPriority });
  });
  // Each test has a fresh context, so nothing is cached before the navigation.
  await cdp.send("Network.enable");
  return { cdp, sent };
}

async function leadPhotoRequests(page: Page, width: number, height: number): Promise<SentRequest[] | null> {
  await page.setViewportSize({ width, height });
  const { cdp, sent } = await recordRequests(page);
  await page.goto("/", { waitUntil: "load" });
  const lead = page.locator("article.featured.hd-lead");
  await expect(lead).toHaveCount(1);
  if ((await lead.getAttribute("data-lead-kind")) !== "photo") return null;
  const src = await page.locator(LEAD_IMAGE).evaluate((img: HTMLImageElement) => img.currentSrc);
  expect(src, "the lead photo has a URL").not.toBe("");
  await cdp.detach();
  return sent.filter((request) => request.url === src);
}

test.describe("home lead photo request priority", () => {
  test("is asked for once, at high priority, where it is the large half of the lead", async ({ page }) => {
    const requests = await leadPhotoRequests(page, 1440, 900);
    test.skip(requests === null, "current data builds a cover lead; there is no photo to request");
    // One request: the <img> takes the preloaded response instead of asking again.
    expect(requests!.map((request) => request.initialPriority)).toEqual(["High"]);
    await expect(page.locator('head link[rel="preload"][as="image"]')).toHaveAttribute("media", "(min-width: 721px)");
    await expect(page.locator(LEAD_IMAGE)).not.toHaveAttribute("fetchpriority", /.*/);
  });

  for (const [width, height] of [[720, 1000], [390, 844]] as const) {
    test(`does not start at high priority at ${width}px, where it is a small thumb`, async ({ page }) => {
      const requests = await leadPhotoRequests(page, width, height);
      test.skip(requests === null, "current data builds a cover lead; there is no photo to request");
      expect(requests!.length).toBeGreaterThanOrEqual(1);
      for (const request of requests!) {
        expect(["VeryHigh", "High"], `initial priority ${request.initialPriority}`).not.toContain(request.initialPriority);
      }
      const box = await page.locator(LEAD_IMAGE).boundingBox();
      expect(box!.width, "the photo is the small thumb column here").toBeLessThan(width / 2);
    });
  }
});
