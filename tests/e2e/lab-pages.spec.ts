import { expect, test } from "./hermetic-test.ts";

test.describe("release lab", () => {
  test("is reached from the menu and opens a product page", async ({ page }) => {
    await page.goto("/");
    await page.getByRole("button", { name: /menu/i }).filter({ visible: true }).first().click();
    await page.locator('#site-menu a[href="/lab"]').click();
    await expect(page).toHaveURL(/\/lab\/?$/);
    await expect(page.locator('meta[name="robots"]')).toHaveAttribute("content", /noindex/);

    const row = await page.locator(".lab-index li").filter({ hasText: "Codex CLI" }).innerText();
    const count = row.match(/(\d+)件/)?.[1];
    expect(count).toBeTruthy();
    await page.locator(".lab-index").getByRole("link", { name: "Codex CLI" }).click();
    await expect(page).toHaveURL(/\/lab\/codex-cli\/?$/);
    await expect(page.locator(".lab-release").first()).toBeVisible();
    await expect(page.locator(".page-hero-description")).toContainText(`${count}件`);
    await expect(page.locator('.lab-products a[aria-current="page"]')).toHaveText("Codex CLI");
  });

  for (const path of ["/lab/", "/lab/codex-cli/", "/lab/cline-cli/"]) {
    test(`${path} fits a 360px phone without sideways scrolling`, async ({ page }) => {
      await page.setViewportSize({ width: 360, height: 780 });
      await page.goto(path);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      expect(overflow).toBeLessThanOrEqual(0);
    });
  }
});
