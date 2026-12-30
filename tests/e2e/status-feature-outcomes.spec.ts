import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "./hermetic-test.ts";
import { featureOutcomeDisplay } from "../../web/src/lib/feature-outcome-display.ts";

// 2026-12-30: `health.featureOutcomes` (what became of the signed feature
// articles that body jobs asked for) was published in data/index.json and
// shown nowhere, so "requested 0" could not be told apart from a record that
// is not written. The record was sound: it had been deployed for a day and one
// importance-3 article had got a new body since (1 requested, 1 fallback).
// /status/ now shows the counts in one row under the four detail cells.
// Measured on that day's build, 360-1440px, Japanese and English: the row is
// as wide as the grid, 12/14.5/12px as its neighbours, contrast 6.43 (label,
// note, reason code) and 14.9 (counts), nothing clipped, no sideways scroll.

const health = (JSON.parse(readFileSync(join(process.cwd(), "data", "index.json"), "utf8")) as {
  health?: { featureOutcomes?: unknown };
}).health;
const expected = featureOutcomeDisplay(health?.featureOutcomes);

for (const width of [390, 1440]) {
  test(`status shows the feature-article outcomes of the snapshot at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/status/");
    const row = page.locator('.status-detail-grid > [data-health-scope="feature-outcomes"]');
    if (!expected) {
      // A snapshot without the record shows no row, never a row of zeros.
      await expect(row).toHaveCount(0);
      return;
    }
    await expect(row).toBeVisible();
    await expect(row).toHaveAttribute("data-feature-requested", String(expected.requested));
    await expect(row).toHaveAttribute("data-feature-applied", String(expected.applied));
    await expect(row).toHaveAttribute("data-feature-fallback", String(expected.fallback));
    await expect(row).toHaveAttribute("data-feature-skipped", String(expected.skipped));
    await expect(row.locator("strong > .i18n-ja")).toHaveText(
      `依頼 ${expected.requested} · 掲載 ${expected.applied} · 標準形式 ${expected.fallback} · 見送り ${expected.skipped}`,
    );
    await expect(row.locator("code")).toHaveText(expected.reasons.map((item) => item.reason));

    const layout = await row.evaluate((element) => {
      const grid = element.parentElement!;
      const box = element.getBoundingClientRect();
      const gridBox = grid.getBoundingClientRect();
      const texts = [...element.querySelectorAll<HTMLElement>(".detail-label, strong, small")];
      return {
        rowWidth: box.width,
        gridWidth: gridBox.width,
        textPastRow: texts.some((text) => text.getBoundingClientRect().right > box.right + 0.5),
        pageScrollWidth: document.documentElement.scrollWidth,
        viewportWidth: window.innerWidth,
      };
    });
    expect(Math.abs(layout.rowWidth - layout.gridWidth)).toBeLessThanOrEqual(1);
    expect(layout.textPastRow).toBe(false);
    expect(layout.pageScrollWidth).toBeLessThanOrEqual(layout.viewportWidth);
  });
}
