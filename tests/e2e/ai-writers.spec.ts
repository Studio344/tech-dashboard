import { expect, test } from "./hermetic-test.ts";

// The writers' page (/writers/): the three AI writers who sign the feature
// articles. A byline on an article page links here (tests/ai-writers.test.ts
// covers the byline markup; no feature article is in the repository's data).

const WRITERS = [
  { id: "fukamachi", ja: "深町レン", en: "Ren Fukamachi" },
  { id: "kairo", ja: "回路ミナ", en: "Mina Kairo" },
  { id: "machida", ja: "待田ソウ", en: "Sou Machida" },
] as const;

const VIEWPORTS = [
  { name: "390px phone", width: 390, height: 844 },
  { name: "320px phone", width: 320, height: 568 },
  { name: "1440px desktop", width: 1440, height: 900 },
] as const;

const FACTS = ["genres", "traits", "style", "themes", "school"] as const;

test.describe("AI writers page", () => {
  for (const viewport of VIEWPORTS) {
    test(`introduces the three writers without horizontal scrolling at ${viewport.name}`, async ({ page }) => {
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      const response = await page.goto("/writers/");
      expect(response?.status()).toBe(200);
      // Each text exists once per language; only the selected one is shown.
      await expect(page.locator("h1 > .i18n-ja")).toHaveText("AI ライター紹介");
      await expect(page.locator("h1 > .i18n-ja")).toBeVisible();
      await expect(page.locator("h1 > .i18n-en")).toBeHidden();

      const cards = page.locator("[data-writer-profile]");
      await expect(cards).toHaveCount(WRITERS.length);
      for (const writer of WRITERS) {
        const card = page.locator(`article#${writer.id}`);
        await expect(card.locator("h2 > .i18n-ja")).toHaveText(writer.ja);
        await expect(card.locator("h2 > .i18n-ja")).toBeVisible();
        // Every name carries the AI badge.
        await expect(card.locator("h2 [data-ai-badge] .i18n-ja")).toHaveText("AI ライター");
        await expect(card.locator("h2 [data-ai-badge] .i18n-ja")).toBeVisible();
        for (const fact of FACTS) {
          const row = card.locator(`[data-writer-fact="${fact}"]`);
          await expect(row.locator("dt")).toBeVisible();
          expect((await row.locator("dd").innerText()).trim().length).toBeGreaterThan(8);
        }
        // The avatar is loaded, round, and says what it is.
        const avatar = card.locator("[data-writer-avatar] img.i18n-ja");
        await avatar.scrollIntoViewIfNeeded();
        await expect(avatar).toHaveAttribute("alt", new RegExp(`^AIライター「${writer.ja}」のアバター（.+のイラスト）$`));
        await expect.poll(() => avatar.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth)).toBe(320);
        const box = await avatar.boundingBox();
        expect(box).not.toBeNull();
        expect(Math.round(box!.width)).toBe(Math.round(box!.height));
        expect(box!.width).toBeGreaterThanOrEqual(80);
      }

      // The disclosure: AI, no biography, abstracted traditions, no real names.
      const note = page.locator("[data-writers-disclosure]");
      await expect(note).toContainText("実在の人物ではありません");
      await expect(note).toContainText("経歴や前職はなく");
      await expect(note).toContainText("流派の型として抽象化");
      await expect(note).toContainText("実在の人物名や媒体名は、書き手の設定にも記事にも使っていません");
      await expect(note.locator('.i18n-ja a[href="/editorial-policy/#ai-writers"]')).toBeVisible();

      // Sizes run page title > writer name > lead > text > label.
      const sizes = await page.evaluate(() => {
        const px = (selector: string) => {
          const element = Array.from(document.querySelectorAll<HTMLElement>(selector))
            .find((candidate) => candidate.getClientRects().length > 0);
          if (!element) throw new Error(`not rendered: ${selector}`);
          return Number.parseFloat(getComputedStyle(element).fontSize);
        };
        return {
          title: px("h1 .i18n-ja"),
          name: px(".writer-name"),
          lead: px(".writer-lead"),
          text: px(".writer-fact dd"),
          label: px(".writer-fact dt"),
        };
      });
      expect(sizes.title).toBeGreaterThan(sizes.name);
      expect(sizes.name).toBeGreaterThan(sizes.lead);
      expect(sizes.lead).toBeGreaterThanOrEqual(sizes.text);
      expect(sizes.text).toBeGreaterThan(sizes.label);

      const overflow = await page.evaluate(() => ({
        scroll: document.documentElement.scrollWidth,
        client: document.documentElement.clientWidth,
      }));
      expect(overflow.scroll).toBeLessThanOrEqual(overflow.client);
    });
  }

  test("a byline's link lands on its writer, below the fixed header", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/writers/#machida");
    const card = page.locator("article#machida");
    await expect(card).toBeInViewport();
    const top = await card.evaluate((element) => element.getBoundingClientRect().top);
    const headerBottom = await page.locator("header").first().evaluate((element) => element.getBoundingClientRect().bottom);
    expect(top).toBeGreaterThanOrEqual(headerBottom);
  });

  test("the English page names the writers in English and keeps the disclosure", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const response = await page.goto("/en/writers/");
    expect(response?.status()).toBe(200);
    await expect(page.locator("h1 > .i18n-en")).toHaveText("The AI writers");
    await expect(page.locator("h1 > .i18n-en")).toBeVisible();
    await expect(page.locator("h1 > .i18n-ja")).toBeHidden();
    for (const writer of WRITERS) {
      const card = page.locator(`article#${writer.id}`);
      await expect(card.locator("h2 > .i18n-en")).toHaveText(writer.en);
      await expect(card.locator("h2 > .i18n-en")).toBeVisible();
      await expect(card.locator("h2 [data-ai-badge] .i18n-en")).toHaveText("AI writer");
      await expect(card.locator("h2 [data-ai-badge] .i18n-en")).toBeVisible();
      await expect(card.locator("[data-writer-avatar] img.i18n-en")).toHaveAttribute(
        "alt",
        new RegExp(`^Avatar of the AI writer ${writer.en} \\(.+ illustration\\)$`),
      );
    }
    await expect(page.locator("[data-writers-disclosure]")).toContainText("None of them is a real person");
    const overflow = await page.evaluate(() => ({
      scroll: document.documentElement.scrollWidth,
      client: document.documentElement.clientWidth,
    }));
    expect(overflow.scroll).toBeLessThanOrEqual(overflow.client);
  });

  test("is reachable from the menu and from the editorial policy", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto("/");
    await page.locator("header .menu-trigger").click();
    const menu = page.locator("#site-menu");
    await expect(menu).toBeVisible();
    await menu.getByRole("link", { name: /Writers/ }).click();
    await expect(page).toHaveURL(/\/writers\/?$/);
    await expect(page.locator("h1 > .i18n-ja")).toHaveText("AI ライター紹介");

    await page.goto("/editorial-policy/");
    const link = page.locator('#ai-writers a[href="/writers/"]').first();
    await expect(link).toBeVisible();
    await link.click();
    await expect(page).toHaveURL(/\/writers\/?$/);
  });
});
