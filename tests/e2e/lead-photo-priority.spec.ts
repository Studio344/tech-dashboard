import { expect, test } from "./hermetic-test.ts";

// The home lead's picture is this site's own drawing and travels inside the
// page (hero-art.ts cardArt), so it costs no request at any width and there is
// nothing to preload or to put before the stylesheets. Until 2027-01-02 it was
// a publisher picture, preloaded at high priority above 720px.

const LEAD_IMAGE = "article.featured.hd-lead .featured-thumb img";

for (const [width, height] of [[1440, 900], [720, 1000], [390, 844]] as const) {
  test(`the home cards and the lead show their drawings without asking for a picture at ${width}px`, async ({ page }) => {
    const asked: string[] = [];
    page.on("request", (request) => {
      if (request.resourceType() === "image" && !request.url().startsWith("data:")) asked.push(request.url());
    });
    await page.setViewportSize({ width, height });
    await page.goto("/", { waitUntil: "load" });
    const lead = page.locator(LEAD_IMAGE);
    await expect(lead).toBeVisible();
    await expect.poll(() => lead.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0)).toBe(true);
    await expect(page.locator('head link[rel="preload"][as="image"]')).toHaveCount(0);
    const sources = await page.locator(`${LEAD_IMAGE}, .hd-media img, .rank-bg img`).evaluateAll((images) =>
      images.map((image) => image.getAttribute("src") ?? ""));
    expect(sources.length).toBeGreaterThan(3);
    expect(sources.filter((src) => !src.startsWith("data:image/svg+xml,"))).toEqual([]);
    // Source favicons are the only pictures the home page still asks for.
    expect(asked.filter((url) => !/favicon|icon/i.test(url))).toEqual([]);
  });
}
