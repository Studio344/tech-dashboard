import type { Locator, Page } from "@playwright/test";
import { expect, test } from "./hermetic-test.ts";

// /digest/ lists the major updates of one finished day in Japan time. These
// tests hold the page to sections 5 and 6 of docs/08-morning-digest-design.md.
//
// The page is built from live data, so a quiet day has few rows and most days
// lack some section. The tests therefore check how the parts relate to each
// other, and openDigest() fails when a page without rows does not say so.

type Lang = "ja" | "en";

/** Section names, in reading order. */
const SECTIONS = {
  lead: { ja: "まず読む", en: "Read first" },
  late: { ja: "あとから届いた重要な更新", en: "Important updates that arrived late" },
  more: { ja: "あわせて確認", en: "Also worth checking" },
  "catch-up": { ja: "直前3日間のおさらい", en: "Recap of the previous three days" },
} as const;
type SectionName = keyof typeof SECTIONS;
const READING_ORDER = Object.keys(SECTIONS) as SectionName[];

const HIGH_CHIP = { ja: "重要度 高", en: "High priority" } as const;
const TITLE_LINK = "li[data-digest-item] h3 > a";

const ONE_COLUMN_MAX_WIDTH = 980;
const VIEWPORTS = [
  { width: 390, height: 844 },
  { width: 375, height: 667 },
  { width: 768, height: 1024 },
  { width: 980, height: 900 },
  { width: 981, height: 900 },
  { width: 1180, height: 900 },
  { width: 1181, height: 900 },
  { width: 1440, height: 900 },
];

const JAPANESE = /[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}]/u;
const WITHOUT_JAPANESE = /^[^\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}]+$/u;

/**
 * A text that is nothing but a date, a clock time or a relative day, such as
 * 12月21日公開, 09:00 or 昨日. A summary that mentions one has other words too.
 */
const WHEN_LABEL = /^(?=.*(?:\d[:/月-]\d|[昨今本]日))[\d:/\s()年月日火水木金土公開昨今本-]+$/u;

const DAY_MS = 86_400_000;
const noonInJapan = (day: string): number => Date.parse(`${day}T12:00:00+09:00`);

/** The YYYY-MM-DD day that a moment falls on in Japan. */
const jstDay = (timeMs: number): string =>
  new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Tokyo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(timeMs);

const daysBefore = (day: string, count: number): string =>
  jstDay(noonInJapan(day) - count * DAY_MS);

const formatDay = (day: string, locale: string, fields: Intl.DateTimeFormatOptions): string =>
  new Intl.DateTimeFormat(locale, { timeZone: "Asia/Tokyo", ...fields }).format(noonInJapan(day));

/** 12月23日 */
const monthAndDay = (day: string): string =>
  formatDay(day, "ja-JP", { month: "long", day: "numeric" });

/** 12月23日(水)の主要更新 / Major updates for Wednesday, December 23 */
const headingFor = (day: string): Record<Lang, string> => ({
  ja: `${monthAndDay(day)}(${formatDay(day, "ja-JP", { weekday: "short" })})の主要更新`,
  en: `Major updates for ${formatDay(day, "en-US", { weekday: "long", month: "long", day: "numeric" })}`,
});

interface Row {
  section: string;
  id: string;
  level: string;
  day: string;
  href: string;
  /** Links to the articles about the same story that were merged into this row. */
  merged: string[];
  /** Visible High chips. */
  highChips: number;
  /** Visible <time> elements. */
  dates: Array<{ datetime: string; text: string }>;
}

async function openDigest(
  page: Page,
  viewport = { width: 1280, height: 900 },
): Promise<{ main: Locator; day: string; rows: Row[] }> {
  await page.setViewportSize(viewport);
  const response = await page.goto("/digest/");
  expect(response?.status(), "/digest/ is a built page").toBe(200);

  const main = page.locator("main[data-morning-digest]");
  await expect(main).toHaveAttribute("data-digest-day", /^\d{4}-\d{2}-\d{2}$/);
  const day = (await main.getAttribute("data-digest-day"))!;

  const rows = await main.locator("li[data-digest-item]").evaluateAll((items: HTMLElement[]) =>
    items.map((item) => ({
      section:
        item.closest<HTMLElement>("section[data-digest-section]")?.dataset.digestSection ?? "",
      id: item.dataset.entryId ?? "",
      level: item.dataset.importanceLevel ?? "",
      day: item.dataset.dayKey ?? "",
      href: item.querySelector("h3 > a")?.getAttribute("href") ?? "",
      merged: Array.from(
        item.querySelectorAll("[data-digest-related] a"),
        (link) => link.getAttribute("href") ?? "",
      ),
      highChips: Array.from(item.querySelectorAll(".importance-badge.high"))
        .filter((chip) => chip.checkVisibility()).length,
      dates: Array.from(item.querySelectorAll("time"))
        .filter((time) => time.checkVisibility())
        .map((time) => ({ datetime: time.getAttribute("datetime") ?? "", text: time.innerText })),
    })),
  );
  if (rows.length === 0) {
    await expect(
      main.locator("[data-digest-empty]"),
      "a page without a single row says that there was nothing",
    ).toBeVisible();
  }
  return { main, day, rows };
}

async function switchLanguage(page: Page, lang: Lang): Promise<void> {
  await page.locator(`.lang-btn[data-lang="${lang}"]`).click();
  await expect(page.locator("html")).toHaveAttribute("data-lang", lang);
}

interface VisibleText {
  text: string;
  /** "row" is text inside a story, except for its date. */
  place: "page" | "row" | "date";
}

/** Every visible text in the hero and in main, one entry per text node. */
const visibleTexts = (page: Page): Promise<VisibleText[]> =>
  page.locator(".page-hero, main[data-morning-digest]").evaluateAll((roots) =>
    roots.flatMap((root) => {
      const texts: VisibleText[] = [];
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      while (walker.nextNode()) {
        const parent = walker.currentNode.parentElement;
        const text = walker.currentNode.textContent?.trim();
        if (!text || !parent?.checkVisibility()) continue;
        const inRow = parent.closest("li[data-digest-item]") !== null;
        texts.push({ text, place: parent.closest("time") ? "date" : inRow ? "row" : "page" });
      }
      return texts;
    }),
  );

/** The id in an article link such as /e/1a2b3c4d5e6f7a8b/, null for any other address. */
const articleId = (href: string): string | null =>
  /^\/e\/([^/?#]+)\/?(?:[?#]|$)/.exec(href)?.[1] ?? null;

const SHOWN_ARTICLE = 'article:not([data-catvis="muted"])';

/**
 * The first timeline page that shows an article of `day`, null when none does.
 * The pages run from the newest day to the oldest. Articles in a lane that is
 * muted by default are in the document, but hidden together with their day.
 */
const timelinePageOf = (page: Page, day: string): Promise<string | null> =>
  page.evaluate(
    async ({ wanted, shownArticle }) => {
      for (let number = 1; ; number += 1) {
        const path = number === 1 ? "/" : `/page/${number}/`;
        const response = await fetch(path);
        if (response.status === 404) return null;
        const timeline = new DOMParser().parseFromString(await response.text(), "text/html");
        const groups = Array.from(timeline.querySelectorAll<HTMLElement>("[data-day-group]"));
        if (groups.length === 0) throw new Error(`${path} does not group its articles by day`);
        const isShown = groups.some((group) =>
          group.dataset.dayGroup === wanted && group.querySelector(shownArticle) !== null);
        if (isShown) return path;
        if (groups.at(-1)!.dataset.dayGroup! < wanted) return null;
      }
    },
    { wanted: day, shownArticle: SHOWN_ARTICLE },
  );

const sectionBoxes = (main: Locator) =>
  main.locator("section[data-digest-section]").evaluateAll((sections: HTMLElement[]) =>
    sections.map((section) => {
      const { top, right, bottom, left } = section.getBoundingClientRect();
      return { name: section.dataset.digestSection, top, right, bottom, left };
    }),
  );

/** The links lower than `minHeight`, by address so that a failure names them. */
const linksLowerThan = (links: Locator, minHeight: number) =>
  links.evaluateAll(
    (elements, min) =>
      elements
        .map((element) => ({
          href: element.getAttribute("href"),
          height: element.getBoundingClientRect().height,
        }))
        // Layout positions are rounded to 1/64px.
        .filter(({ height }) => height < min - 0.01),
    minHeight,
  );

test("the page names its day in both languages and never calls it yesterday or today", async ({ page, request }) => {
  const { day } = await openDigest(page);
  const metrics = (await (await request.get("/metrics.json")).json()) as { indexGeneratedAt: string };
  expect(day, "the last day that had ended in Japan when the data was generated").toBe(
    jstDay(Date.parse(metrics.indexGeneratedAt) - DAY_MS),
  );

  for (const lang of ["ja", "en"] as const) {
    await switchLanguage(page, lang);
    await expect(page.locator("h1#digest-heading")).toHaveAccessibleName(headingFor(day)[lang]);
    await expect(page.getByRole("main"), "the hero with the heading is outside of main")
      .toHaveAccessibleName(headingFor(day)[lang]);

    // Between midnight and the first data update the page still shows an older
    // day, so a relative day would be wrong. Only the page's own wording is
    // held to that: titles and summaries quote the article, and a headline may
    // well say 「本日から利用可能に」.
    const ownWording = (await visibleTexts(page))
      .filter(({ place }) => place !== "row")
      .map(({ text }) => text);
    expect(ownWording, `${lang}: the hero and its kicker were read`).toContain("Morning digest");
    expect(
      ownWording.filter((text) => /昨日|今日|本日|yesterday|today/i.test(text)),
      `${lang}: relative days in the page's own wording`,
    ).toEqual([]);
  }
});

test("every section holds only what its rule allows and no article appears twice", async ({ page }) => {
  const { main, day, rows } = await openDigest(page);
  const inSection = (name: SectionName) => rows.filter((row) => row.section === name);
  const isHigh = (row: Row) => row.level === "3";
  const lead = inSection("lead");
  const late = inSection("late");
  const more = inSection("more");
  const catchUp = inSection("catch-up");

  const rendered = await main
    .locator("section[data-digest-section]:visible")
    .evaluateAll((sections: HTMLElement[]) => sections.map((section) => section.dataset.digestSection));
  expect(rendered, "the sections that have rows, and only those, in reading order").toEqual(
    READING_ORDER.filter((name) => inSection(name).length > 0),
  );
  expect(
    lead.length + late.length + more.length + catchUp.length,
    "every row belongs to a section",
  ).toBe(rows.length);

  const intro = await page.locator(".page-hero-description").innerText();
  const [, ready, picked] = /記事(\d+)件から(\d+)件を選びました/.exec(intro) ?? [];
  if (picked) {
    expect(Number(picked), `the page shows what it announces: ${intro}`).toBe(lead.length + more.length);
    expect(Number(ready), `a selection is smaller than the whole: ${intro}`).toBeGreaterThan(Number(picked));
  }

  const emptyNote = main.locator("[data-digest-empty]");
  if (lead.length === 0) {
    expect(more, "nothing follows when nothing leads").toEqual([]);
    // An article of the day may stand under the late story it is about.
    if (late.every((row) => row.merged.length === 0)) {
      await expect(emptyNote, "a day without major updates says so").toBeVisible();
    }
  } else {
    expect(lead.length, "Read first has up to three stories").toBeLessThanOrEqual(3);
    if (more.length > 0) expect(lead.length, "Read first fills up before the next section starts").toBe(3);
    await expect(emptyNote).toBeHidden();
  }
  expect(
    [...lead, ...more].filter((row) => row.day !== day),
    "both sections of the day hold that day's stories only",
  ).toEqual([]);

  expect(late.filter((row) => !isHigh(row)), "only High stories are listed late").toEqual([]);
  expect(
    late.filter((row) => row.day >= day || row.day < daysBefore(day, 7)),
    "late stories are one to seven days older than the digest day",
  ).toEqual([]);
  expect(
    catchUp.filter((row) => row.day >= day || row.day < daysBefore(day, 3)),
    "earlier updates come from the three days before the digest day",
  ).toEqual([]);
  if (catchUp.length > 0) {
    expect(lead.length + more.length, "only a quiet day lists earlier updates").toBeLessThan(5);
  }

  // A High story of the day is never left out for lack of room, so only High
  // rows may take that section past its limit. High rows also come first.
  expect(more.length <= 7 || more.every(isHigh), `${more.length} rows in more`).toBe(true);
  expect(catchUp.length, "earlier updates stay few").toBeLessThanOrEqual(5);
  for (const section of [lead, more, catchUp]) {
    const levels = section.map((row) => row.level);
    expect(levels, "High rows lead their section").toEqual([...levels].sort().reverse());
  }

  const articles = rows.flatMap((row) => [row.id, ...row.merged.map((href) => articleId(href) ?? href)]);
  expect(
    articles.filter((id, index) => articles.indexOf(id) !== index),
    "articles listed twice, counting the merged ones",
  ).toEqual([]);
});

test("rows show the High chip and a date only where they belong, and no clock times, images or share buttons", async ({ page }) => {
  const { main, rows } = await openDigest(page);

  for (const row of rows) {
    const label = `${row.section} row ${row.id}`;
    expect(["2", "3"], `${label} is a major update`).toContain(row.level);
    expect(row.highChips, `${label} has importance ${row.level}`).toBe(row.level === "3" ? 1 : 0);

    if (row.section === "late" || row.section === "catch-up") {
      expect(row.dates.map(({ datetime }) => datetime), `${label} is dated`).toEqual([row.day]);
      expect(row.dates[0]!.text, `${label} shows that date`).toContain(monthAndDay(row.day));
      expect(row.dates[0]!.text, `${label} shows no clock time`).not.toMatch(/\d:\d/);
    } else {
      expect(row.dates, `${label} needs no date`).toEqual([]);
    }
  }
  const labels = (await visibleTexts(page))
    .filter(({ place }) => place === "row")
    .flatMap(({ text }) => text.split("·"));
  expect(
    labels.filter((text) => WHEN_LABEL.test(text.trim())),
    "dates and clock times shown outside a <time> element",
  ).toEqual([]);

  await expect(main.locator("img, picture")).toHaveCount(0);
  await expect(
    page.locator("[data-article-share]").or(main.getByRole("button", { name: /シェア|共有|share/i })),
  ).toHaveCount(0);
});

test("every title and merged link leads to an article on this site", async ({ page }) => {
  const { main, rows } = await openDigest(page);

  // Rule 5.2 admits only articles that have a page here. So a title leads to
  // its own article, and a merged link never leaves the site. The build itself
  // fails on a link to an article page that does not exist.
  expect(rows.map((row) => articleId(row.href)), "titles lead to their own article").toEqual(
    rows.map((row) => row.id),
  );
  expect(
    rows.flatMap((row) => row.merged).filter((href) => articleId(href) === null),
    "merged links that leave the site",
  ).toEqual([]);
  await expect(
    main.locator("[data-digest-related]:not(:has(a))"),
    "a row without merged articles has no line for them",
  ).toHaveCount(0);
});

/** Whether an edge of an element is on the screen with nothing lying over it. */
const isInView = (target: Locator, edge: "top" | "bottom" = "top") =>
  target.evaluate((element, side) => {
    const { left, top, bottom, width } = element.getBoundingClientRect();
    const y = side === "top" ? top + 2 : bottom - 2;
    return element.contains(document.elementFromPoint(left + width / 2, y));
  }, edge);

test("the full-day link opens the timeline at the digest day, clear of the header", async ({ page }) => {
  const { day } = await openDigest(page);
  const fullDayLink = page.locator("a[data-digest-all]");
  const timelinePage = await timelinePageOf(page, day);
  if (timelinePage === null) {
    await expect(fullDayLink, `the timeline shows no article of ${day}`).toHaveCount(0);
    return;
  }
  await expect(fullDayLink).toHaveAttribute("href", `${timelinePage}#hd-day-${day}`);

  for (const viewport of [
    { width: 390, height: 844 },
    { width: 768, height: 1024 },
    { width: 1440, height: 900 },
  ]) {
    await openDigest(page, viewport);
    await fullDayLink.click();
    await expect(page).toHaveURL((url) => url.hash === `#hd-day-${day}`);
    for (const [name, target] of [
      ["day", page.locator(`#hd-day-${day}`)],
      ["first article", page.locator(`[data-day-group="${day}"] ${SHOWN_ARTICLE}`).first()],
    ] as const) {
      await expect
        .poll(() => isInView(target), { message: `${viewport.width}px: the ${name} is in view` })
        .toBe(true);
    }
  }
});

test("the closing note leads to the rule behind the order, clear of the header", async ({ page }) => {
  const { main, rows } = await openDigest(page);
  const ruleLink = main.locator('a[href="/editorial-policy/#policy-importance-heading"]:visible');
  await expect(ruleLink, "the note explains the order of the rows").toHaveCount(rows.length > 0 ? 1 : 0);
  if (rows.length === 0) return;

  await ruleLink.click();
  await expect
    .poll(() => isInView(page.locator("#policy-importance-heading")), { message: "the rule is in view" })
    .toBe(true);
});

test("English mode switches the headings, section names, High chips and the full-day link", async ({ page }) => {
  const { main, rows } = await openDigest(page);
  const sections = READING_ORDER.filter((name) => rows.some((row) => row.section === name));
  const highRows = rows.filter((row) => row.level === "3");
  const fullDayLink = page.locator("a[data-digest-all]");
  const hasFullDayLink = (await fullDayLink.count()) > 0;

  // Japanese first: it proves that the English texts below are a change.
  for (const lang of ["ja", "en"] as const) {
    await switchLanguage(page, lang);
    for (const name of sections) {
      const section = main.locator(`section[data-digest-section="${name}"]`);
      await expect(section).toHaveAccessibleName(SECTIONS[name][lang]);
      await expect(section.getByRole("heading", { level: 2 })).toHaveAccessibleName(SECTIONS[name][lang]);
    }
    await expect(main.locator(TITLE_LINK), `${lang}: every title has text`).toHaveText(
      rows.map(() => /\S/),
      { useInnerText: true },
    );
    await expect(main.locator(".importance-badge.high")).toHaveText(
      highRows.map(() => HIGH_CHIP[lang]),
      { useInnerText: true },
    );
    if (hasFullDayLink) {
      await expect(fullDayLink).toHaveText(lang === "ja" ? JAPANESE : WITHOUT_JAPANESE, {
        useInnerText: true,
      });
    }

    const inactive = lang === "ja" ? "en" : "ja";
    await expect(main.locator(`.i18n-${lang}:visible`)).not.toHaveCount(0);
    await expect(main.locator(`.i18n-${inactive}:visible`)).toHaveCount(0);
  }
});

/**
 * Rows, by article id, where a tap goes astray: beside the headline it opens the
 * story, on the link of a merged article it opens that article.
 */
const rowsWithStrayTaps = (main: Locator) =>
  main.locator("li[data-digest-item]").evaluateAll((rows: HTMLElement[]) => {
    const linkAt = (x: number, y: number) => document.elementFromPoint(x, y)?.closest("a");
    const linkAtCentreOf = (target: Element) => {
      // The middle of the screen is clear of the sticky header and the tab bar.
      target.scrollIntoView({ block: "center", behavior: "instant" });
      const { left, top, width, height } = target.getBoundingClientRect();
      return linkAt(left + width / 2, top + height / 2);
    };
    return rows
      .filter((row) => {
        const title = row.querySelector("h3 > a")!;
        const summary = Array.from(row.querySelectorAll("p[lang]")).find((text) => text.checkVisibility())!;
        const merged = Array.from(row.querySelectorAll("[data-digest-related] a"));
        if (linkAtCentreOf(title) !== title) return true;
        // With the title in the middle, the corner of its row is on the screen too.
        const corner = row.getBoundingClientRect();
        return linkAt(corner.left + 4, corner.top + 4) !== title
          || linkAtCentreOf(summary) !== title
          || merged.some((link) => linkAtCentreOf(link) !== link);
      })
      .map((row) => row.dataset.entryId);
  });

/** Most days merge no articles, so the first story gets a merged one to measure. */
const addMergedLink = (main: Locator) =>
  main.locator("li[data-digest-item] h3").first().evaluate((title) => {
    const styleScope = title.getAttributeNames().find((name) => name.startsWith("data-astro-cid-"))!;
    const block = document.createElement("template");
    block.innerHTML = '<div class="md-related" data-digest-related><span>Same story</span>'
      + '<ul role="list"><li><a href="/digest/">Source</a></li></ul></div>';
    for (const element of block.content.querySelectorAll("*")) element.setAttribute(styleScope, "");
    title.parentElement!.append(block.content);
  });

test("the page fits every width, reads in one column up to 980px and has links big enough to tap", async ({ page }) => {
  const { main } = await openDigest(page);
  await addMergedLink(main);

  for (const viewport of VIEWPORTS) {
    const at = `${viewport.width}x${viewport.height}`;
    await page.setViewportSize(viewport);
    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), {
        message: `${at}: no horizontal scroll`,
      })
      .toBeLessThanOrEqual(0);

    if (viewport.width <= ONE_COLUMN_MAX_WIDTH) {
      const boxes = await sectionBoxes(main);
      expect(
        boxes.filter((box, index) => index > 0 && box.top < boxes[index - 1]!.bottom),
        `${at}: sections that do not start below the one before them`,
      ).toEqual([]);
      expect(await rowsWithStrayTaps(main), `${at}: the whole row opens its story`).toEqual([]);
      expect(
        await linksLowerThan(main.locator("[data-digest-related] a:visible"), 44),
        `${at}: links to the same story under 44px`,
      ).toEqual([]);
    }
    // 24px is the smallest target WCAG 2.2 AA accepts.
    expect(await linksLowerThan(main.locator("a:visible"), 24), `${at}: links under 24px`).toEqual([]);
  }
});

test("from 981px up, Also worth checking stands to the right of Read first", async ({ page }) => {
  const { main, rows } = await openDigest(page);
  test.skip(
    !rows.some((row) => row.section === "more"),
    "the digest day has three major updates or fewer, so there is no second section to place",
  );

  for (const viewport of VIEWPORTS.filter(({ width }) => width > ONE_COLUMN_MAX_WIDTH)) {
    const at = `${viewport.width}x${viewport.height}`;
    await page.setViewportSize(viewport);
    const boxes = await sectionBoxes(main);
    const lead = boxes.find(({ name }) => name === "lead")!;
    const more = boxes.find(({ name }) => name === "more")!;
    expect(more.left, `${at}: the second section is on the right`).toBeGreaterThanOrEqual(lead.right);
    expect(Math.abs(more.top - lead.top), `${at}: both start at the same height`).toBeLessThanOrEqual(4);
  }
});

test("on a phone reading starts near the top and the tab bar never covers the end", async ({ page }) => {
  const { main } = await openDigest(page, { width: 390, height: 844 });

  const cutOff = await page
    .locator(".page-hero-description")
    .evaluate((intro) => intro.scrollHeight - intro.clientHeight);
  expect(cutOff, "the sentence on what the page shows is complete").toBeLessThanOrEqual(1);

  // A day without major updates starts with the note that says so.
  const start = main.locator(`${TITLE_LINK}:visible, [data-digest-empty]:visible`).first();
  expect((await start.boundingBox())!.y, "the first title starts high on the screen").toBeLessThan(420);

  await expect(page.locator(".mobile-tabbar")).toBeVisible();
  await page.evaluate(() =>
    window.scrollTo({ top: document.documentElement.scrollHeight, behavior: "instant" }),
  );
  await expect
    .poll(
      () =>
        main.evaluate((element) => {
          const ends = Array.from(
            element.querySelectorAll("[data-digest-item], [data-digest-empty], a[data-digest-all]"),
            (node) => node.getBoundingClientRect().bottom,
          );
          const tabbar = document.querySelector(".mobile-tabbar")!.getBoundingClientRect();
          return Math.max(...ends) - tabbar.top;
        }),
      { message: "at the end of the page, the last row is above the tab bar" },
    )
    .toBeLessThanOrEqual(0);
});

for (const { width, height, trigger } of [
  { width: 1280, height: 900, trigger: "header .menu-trigger" },
  { width: 390, height: 844, trigger: ".mobile-tabbar button[data-menu-trigger]" },
]) {
  test(`at ${width}px the Digest menu item opens the page, and only Menu shows as active there`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await page.goto("/");
    await page.locator(trigger).click();
    const menu = page.locator("#site-menu");
    const menuPaths = await menu
      .locator("nav a")
      .evaluateAll((links) => links.map((link) => link.getAttribute("href")));
    expect(menuPaths.slice(0, 2), "Digest comes right after Timeline").toEqual(["/", "/digest"]);
    const menuItem = menu.locator('a[href="/digest"]');
    await expect(menuItem).toContainText("Digest");
    await menuItem.click();
    await expect(page).toHaveURL((url) => /^\/digest\/?$/.test(url.pathname));
    await expect(page.locator("#digest-heading")).toBeVisible();

    // The layout marks the current place on the tab bar's Menu button, which
    // is in the document at every width. The header's button has no such state.
    await expect(page.locator(".mobile-tabbar button[data-menu-trigger]")).toHaveClass(/active/);
    await expect(page.locator(".mobile-tabbar .active, header .nav-shortcut.active")).toHaveCount(1);
    await expect(
      page.locator(".mobile-tabbar [aria-current], header .nav-shortcut[aria-current]"),
    ).toHaveCount(0);
    await expect(menu.locator("a.active")).toHaveAttribute("href", "/digest");
    await expect(menu.locator("a[aria-current]")).toHaveAttribute("href", "/digest");

    const breadcrumb = page.locator(".crumb-bar");
    await expect(breadcrumb).toContainText("Digest");
    await breadcrumb.locator('a[href="/"]').click();
    await expect(page).toHaveURL((url) => url.pathname === "/");
  });
}

test("search engines and the site search leave the page out", async ({ page }) => {
  await openDigest(page);
  await expect(page.locator('meta[name="robots"]')).toHaveAttribute("content", "noindex, follow");
  await expect(page.locator('link[rel="canonical"]')).toHaveAttribute(
    "href",
    "https://techdb.studio344.net/digest/",
  );
  // Site search indexes only the pages that mark a searchable region.
  await expect(page.locator("[data-pagefind-body]")).toHaveCount(0);
});

test("the keyboard reaches the first story from the skip link and shows a focus ring on it", async ({ page }) => {
  const { main, rows } = await openDigest(page);
  test.skip(rows.length === 0, "the page lists no story for this day");
  const firstStory = main.locator(TITLE_LINK).first();

  await page.keyboard.press("Tab");
  await expect(page.locator(".skip-link")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.locator("#content-start")).toBeFocused();

  // The hero lies between the two and may hold a link or two of its own.
  for (let stops = 0; stops < 5; stops += 1) {
    await page.keyboard.press("Tab");
    if (await firstStory.evaluate((link) => link === document.activeElement)) break;
  }
  await expect(firstStory, "reached within five Tab stops").toBeFocused();
  await expect(firstStory).toBeInViewport();
  await expect(firstStory).not.toHaveCSS("outline-style", "none");
  await expect(firstStory).not.toHaveCSS("outline-color", "rgba(0, 0, 0, 0)");
  await expect
    .poll(() => firstStory.evaluate((link) => Number.parseFloat(getComputedStyle(link).outlineWidth)))
    .toBeGreaterThanOrEqual(2);
});

test("a link reached with the keyboard stops clear of the sticky header and the footer line", async ({ page }) => {
  const { main } = await openDigest(page, { width: 1440, height: 900 });
  const links = await main.locator("a:visible").all();
  test.skip(links.length < 2, "the page has nothing to move between on this day");

  for (const [key, stops] of [["Tab", links], ["Shift+Tab", links.toReversed()]] as const) {
    await stops[0]!.focus();
    for (const link of stops.slice(1)) {
      await page.keyboard.press(key);
      await expect(link).toBeFocused();
      for (const edge of ["top", "bottom"] as const) {
        await expect
          .poll(() => isInView(link, edge), { message: `${key}: the ${edge} of ${await link.innerText()} is in view` })
          .toBe(true);
      }
    }
  }
});
