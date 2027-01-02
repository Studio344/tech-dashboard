import { readFileSync } from "node:fs";
import { expect, test } from "./hermetic-test.ts";
import { readBodyStorageFromDisk } from "../../scripts/body-storage-node.mjs";
import { topicWriterForEntry } from "../../web/src/lib/ai-writers.ts";
import { isAddressableDetailEntry, type DetailAddressableEntry } from "../../web/src/lib/detail-addressability.ts";

// The writers' page (/writers/): the three AI writers who sign the feature
// articles. A byline on an article page links here (tests/ai-writers.test.ts
// covers the byline markup). The opening of an article page is at the end.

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

// The opening of an article page (2027-01-02): the day of publication among
// the labels above the title, and a writer under it. A feature article shows
// its writer as a byline; every other article names the writer whose topics
// it falls under, labelled as that, so nobody is shown as having written what
// they did not write.
const indexEntries = (JSON.parse(readFileSync("data/index.json", "utf8")) as {
  entries: (DetailAddressableEntry & { id: string; category: string; sourceType: string; tags?: string[] })[];
}).entries;
const storedBodies = (readBodyStorageFromDisk() as {
  bodies: Record<string, { bodyJa?: string; bodyEn?: string; writer?: string }>;
}).bodies;
const addressable = indexEntries.filter((entry) => isAddressableDetailEntry(entry));
const standardArticle = addressable.find((entry) => {
  const body = storedBodies[entry.id];
  return Boolean(body?.bodyJa) && Boolean(body?.bodyEn) && !body?.writer;
});
const featureArticle = addressable.find(
  (entry) => Boolean(storedBodies[entry.id]?.writer) && Boolean(storedBodies[entry.id]?.bodyJa),
);

test.describe("article opening: date and writer", () => {
  for (const viewport of [VIEWPORTS[0], VIEWPORTS[2]]) {
    test(`names the writer of the topic, as AI and not as the author, at ${viewport.name}`, async ({ page }) => {
      expect(standardArticle, "an article with a body that is not a feature").toBeTruthy();
      const expected = topicWriterForEntry(standardArticle!);
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      await page.goto(`/e/${standardArticle!.id}/`);

      const date = page.locator("#ed-hero .hd-kicker .hd-published");
      await expect(date).toBeVisible();
      await expect(date.locator(".i18n-ja")).toHaveText("公開");
      await expect(date.locator("time .mono")).toHaveText(/^\d{4}\/\d{2}\/\d{2}$/);

      const desk = page.locator(".ed-head .ed-desk");
      await expect(desk).toHaveCount(1);
      await expect(desk).toHaveAttribute("data-article-topic-writer", expected.id);
      await expect(desk.locator(".i18n-ja .ed-desk-label")).toHaveText("分野担当");
      await expect(desk.locator(".i18n-ja .ed-writer-name")).toHaveText(expected.nameJa);
      await expect(page.locator("#ed-hero .ai-badge")).toHaveCount(0);
      await expect(desk.locator(".writer-avatar img.i18n-ja")).toHaveAttribute("alt", /AIライター/);
      await expect(page.locator(".ed-head .ed-writer")).toHaveCount(0);
      const link = desk.locator("[data-article-topic-writer-link]");
      await expect(link).toHaveAttribute("href", `/writers/#${expected.id}`);

      const geometry = await page.evaluate(() => {
        const box = (selector: string) => document.querySelector(selector)!.getBoundingClientRect();
        const target = document.querySelector<HTMLElement>("[data-article-topic-writer-link]")!;
        return {
          desk: box(".ed-desk"),
          credit: box(".ed-credit"),
          panelBottom: box(".hd-ahead").bottom,
          summaryTop: box(".ed-tldr").top,
          target: parseFloat(getComputedStyle(target, "::after").height),
          overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        };
      });
      // Under the title panel, before the source credit and the summary.
      expect(geometry.desk.top).toBeGreaterThanOrEqual(geometry.panelBottom);
      expect(geometry.desk.bottom).toBeLessThanOrEqual(geometry.summaryTop);
      expect(geometry.desk.top).toBeLessThanOrEqual(geometry.credit.top + 2);
      // No taller than the source credit's row, and still a 44px target.
      expect(geometry.desk.height).toBeLessThanOrEqual(24);
      expect(geometry.target).toBe(44);
      expect(geometry.overflow).toBeLessThanOrEqual(0);

      // No badge by the name: the note at the end says what the name is.
      await expect(page.locator(".ed-disclaim")).toContainText(`当サイトの AI ライター（${expected.nameJa}）`);
      await expect(page.locator(".ed-disclaim")).toContainText("この記事の書き手でも元記事の著者でもありません");

      // English: same parts, and still no "by".
      await page.evaluate(() => document.documentElement.setAttribute("data-lang", "en"));
      await expect(date.locator(".i18n-en")).toHaveText("Published");
      await expect(desk.locator(".i18n-en .ed-desk-label")).toHaveText("Covers this topic");
      await expect(desk.locator(".i18n-en .ed-writer-name")).toHaveText(expected.nameEn);

      await link.click();
      await expect(page).toHaveURL(new RegExp(`/writers/#${expected.id}$`));
      await expect(page.locator(`[data-writer-profile="${expected.id}"]`)).toBeVisible();
    });
  }

  test("a feature article keeps its byline and gains no second writer", async ({ page }) => {
    test.skip(!featureArticle, "no feature article in this data");
    const writer = storedBodies[featureArticle!.id]!.writer!;
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`/e/${featureArticle!.id}/`);
    await expect(page.locator("#ed-hero .hd-kicker .hd-published time .mono")).toHaveText(/^\d{4}\/\d{2}\/\d{2}$/);
    const byline = page.locator(".ed-head .ed-writer");
    await expect(byline).toHaveAttribute("data-article-writer", writer);
    await expect(page.locator("#ed-hero .ai-badge")).toHaveCount(0);
    await expect(page.locator(".ed-disclaim .i18n-ja")).toContainText("実在の人物ではありません");
    await expect(byline.locator(".writer-avatar")).toBeVisible();
    await expect(byline.locator("[data-article-writer-link]")).toHaveAttribute("href", `/writers/#${writer}`);
    await expect(page.locator(".ed-desk")).toHaveCount(0);
    await expect(page.locator(".ed-byline .ed-published")).toHaveCount(0);
  });
});
