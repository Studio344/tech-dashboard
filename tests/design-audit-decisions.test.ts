import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { isPanelNavigationClick, PANEL_OWN_CONTROLS } from "../web/src/lib/panel-click.ts";
import { initCategoryVisibility } from "../web/src/lib/category-visibility-client.ts";

// Source half of the 2026-12-26 design audit decisions. The rendered half is
// in tests/e2e/design-audit-decisions.spec.ts.

const read = (path: string): string =>
  readFileSync(new URL(`../${path}`, import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");

const portal = read("web/src/styles/portal.css");
const articlePage = read("web/src/pages/e/[id].astro");
const dailySummary = read("web/src/components/DailySummary.astro");

function px(block: string | undefined, token: string): number {
  const match = block?.match(new RegExp(`${token}:\\s*([0-9.]+)px`));
  if (!match) throw new Error(`${token} is not defined in px`);
  return Number(match[1]);
}

describe("article title step", () => {
  const desktop = portal.match(/:root\s*\{[^}]*--type-banner[^}]*\}/)?.[0];
  const phone = portal.match(/@media \(max-width: 720px\)\s*\{\s*:root\s*\{[^}]*--type-banner[^}]*\}/)?.[0];
  const steps = [...portal.matchAll(/@media \(max-width: (\d+)px\)\s*\{\s*:root\s*\{\s*--type-article-title:\s*([0-9.]+)px;\s*\}/g)]
    .map((match) => ({ width: Number(match[1]), size: Number(match[2]) }));

  it("is 28px (32px until 2027-01-02, 40px until 2026-12-27) and above the page title on desktop", () => {
    const size = px(desktop, "--type-article-title");
    expect(size).toBe(28);
    expect(size).toBeGreaterThan(px(desktop, "--type-page-title"));
  });

  it("is the page-title step on phones, above section headings and card titles", () => {
    const size = px(phone, "--type-article-title");
    expect(size).toBe(px(phone, "--type-page-title"));
    expect(size).toBeLessThanOrEqual(px(phone, "--type-banner"));
    expect(size).toBeGreaterThan(px(phone, "--type-section"));
  });

  it("only shrinks as the screen narrows", () => {
    expect(steps.length).toBeGreaterThan(0);
    const sizes = [px(desktop, "--type-article-title"), ...steps.sort((a, b) => b.width - a.width).map((step) => step.size), px(phone, "--type-article-title")];
    for (let index = 1; index < sizes.length; index += 1) {
      expect(sizes[index]!, `step ${index}`).toBeLessThanOrEqual(sizes[index - 1]!);
    }
  });

  it("the article h1 takes its size from the step, with no hard-coded size in a later rule", () => {
    const rules = [...articlePage.matchAll(/([^{}]*\.ed-title[^{}]*)\{([^{}]*)\}/g)]
      .filter((match) => /font-size|\bfont:/.test(match[2]!))
      .map((match) => match[2]!.match(/font-size:\s*([^;]+)/)?.[1]?.trim());
    expect(rules).toEqual(["var(--type-article-title)"]);
  });
});

describe("home top stories on phones", () => {
  it("wrap to two lines instead of a hard cut at the right edge", () => {
    // The phone layout is its own container step above the 300px desktop
    // side column, which keeps its one-line rows.
    const start = dailySummary.indexOf("@container digest (min-width: 301px) and (max-width: 560px)");
    const end = dailySummary.indexOf("@container digest (max-width: 300px)", start);
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    const phone = dailySummary.slice(start, end);
    const row = phone.match(/\.board \.b-row\s*\{([^}]*)\}/)?.[1] ?? "";
    const title = phone.match(/\.board \.b-title\s*\{([^}]*)\}/)?.[1] ?? "";
    expect(row).toMatch(/-webkit-line-clamp:\s*2/);
    expect(title).toMatch(/white-space:\s*normal/);
    expect(phone).not.toMatch(/white-space:\s*nowrap/);
    expect(phone).not.toMatch(/text-overflow:\s*clip/);
    // No earlier phone rule may bring the one-line cut back.
    expect(dailySummary).not.toMatch(/text-overflow:\s*clip/);
  });
});

describe("panel click", () => {
  const base = { defaultPrevented: false, onOwnControl: false, selectedText: "" };

  it("follows the title for a click on the panel's own surface", () => {
    expect(isPanelNavigationClick(base)).toBe(true);
    expect(isPanelNavigationClick({ ...base, selectedText: "  \n" })).toBe(true);
  });

  it("leaves controls, handled clicks and text selections alone", () => {
    expect(isPanelNavigationClick({ ...base, onOwnControl: true })).toBe(false);
    expect(isPanelNavigationClick({ ...base, defaultPrevented: true })).toBe(false);
    expect(isPanelNavigationClick({ ...base, selectedText: "Claude Code" })).toBe(false);
  });

  it("treats links, buttons and disclosures as the panel's own controls", () => {
    for (const control of ["a", "button", "summary", "details", "input", "label", "[role='button']"]) {
      expect(PANEL_OWN_CONTROLS.split(",").map((part) => part.trim())).toContain(control);
    }
  });

  it("is opted into by the article list card and the digest row, whose title is the only heading link", () => {
    const card = read("web/src/components/EntryCard.astro");
    const digest = read("web/src/components/DigestBoard.astro");
    expect(card).toMatch(/<article[^>]*\n(?:[^>]*\n)*?\s*data-panel-click\b/);
    expect(digest).toMatch(/class="md-item"[\s\S]{0,80}data-panel-click\b/);
    // The panel gains no role, label or tab stop: the title link is announced once.
    expect(card.match(/<article[\s\S]*?>/)?.[0]).not.toMatch(/role=|aria-label=/);
    expect(read("web/src/layouts/Portal.astro")).toMatch(/initPanelClick\(\);/);
  });
});

interface FakeEl {
  dataset: Record<string, string>;
  hidden: boolean;
  textContent: string;
  querySelector: (selector: string) => FakeEl | null;
  querySelectorAll: (selector: string) => FakeEl[];
  addEventListener: () => void;
}

function el(init: { dataset?: Record<string, string>; textContent?: string; children?: Record<string, FakeEl[]> } = {}): FakeEl {
  const children = init.children ?? {};
  return {
    dataset: init.dataset ?? {},
    hidden: false,
    textContent: init.textContent ?? "",
    querySelector: (selector) => children[selector]?.[0] ?? null,
    querySelectorAll: (selector) => children[selector] ?? [],
    addEventListener: () => {},
  };
}

describe("localized day counter", () => {
  it("rewrites only the number, leaving the unit to the language spans", () => {
    const cards = [
      el({ dataset: { category: "claude", catvis: "visible" } }),
      el({ dataset: { category: "cline", catvis: "visible" } }),
      el({ dataset: { category: "copilot", catvis: "visible" } }),
    ];
    const number = el({ textContent: "3" });
    const count = el({ textContent: "3 件 entries", children: { "[data-day-count-number]": [number] } });
    const group = el({ children: { "article.card[data-category]": cards, ".day-count": [count] } });
    const scope = el({ children: { "article.card[data-category]": cards, "[data-day-group]": [group] } });
    initCategoryVisibility(el() as unknown as Element, scope as unknown as Element);
    expect(number.textContent).toBe("2 / 3");
    // The counter's own text (the unit spans) is not replaced.
    expect(count.textContent).toBe("3 件 entries");
  });

  it("the home timeline renders the number apart from its unit", () => {
    const timeline = read("web/src/components/HybridTimeline.astro");
    expect(timeline).toMatch(/class="day-count"><span data-day-count-number>\{items\.length\}<\/span><span class="i18n-ja"> 件<\/span><span class="i18n-en" lang="en"> entries<\/span>/);
  });
});

describe("category list labels", () => {
  it("every category hero metric and action has a Japanese and an English label", () => {
    for (const path of ["web/src/pages/c/[slug].astro", "web/src/pages/c/[slug]/page/[page].astro", "web/src/pages/t/[tag].astro", "web/src/pages/t/[tag]/page/[page].astro"]) {
      const source = read(path);
      const hero = source.match(/<PageHero[\s\S]*?\/>/)?.[0] ?? "";
      const labels = [...hero.matchAll(/\blabel:\s*"([^"]+)"(,\s*labelEn:\s*"[^"]+")?/g)];
      expect(labels.length, path).toBeGreaterThan(3);
      for (const label of labels) {
        expect(label[2], `${path}: "${label[1]}" has an English label`).toBeTruthy();
        expect(label[1], `${path}: "${label[1]}" is the Japanese label`).toMatch(/[\u3040-\u30ff\u4e00-\u9fff]/);
      }
      expect(hero, `${path}: the count chip is localized`).toMatch(/countEn=/);
    }
  });

  it("the trend panel carries both languages for its heading and KPIs", () => {
    const trend = read("web/src/components/TrendChart.astro");
    for (const [ja, en] of [["推移", "Trend"], ["今週", "This week"], ["先週", "Last week"], ["1日平均", "Daily avg"], ["最大", "Peak"]]) {
      expect(trend).toContain(`<span class="i18n-ja">${ja}</span><span class="i18n-en" lang="en">${en}</span>`);
    }
  });
});

describe("folded contents above the article body", () => {
  // Owner decision 2026-12-25: pointing at an item changes its background and
  // nothing else. Until 2027-01-01 the rule also stepped the text colour.
  it("an item's hover changes the background only", () => {
    const hoverRules = [portal, articlePage]
      .flatMap((source) => [...source.matchAll(/([^{}]*\.entry-toc-list a:hover[^{}]*)\{([^{}]*)\}/g)])
      .map((match) => match[2]!.split(";").map((line) => line.trim()).filter(Boolean)
        .map((line) => line.slice(0, line.indexOf(":")).trim()));
    expect(hoverRules).toEqual([["background"]]);
  });

  it("an item has no transition, so the hover cannot animate another property in", () => {
    const base = articlePage.match(/\.entry-toc-list a\s*\{([^{}]*)\}/)?.[1] ?? "";
    expect(base).not.toBe("");
    expect(base).not.toMatch(/transition|border-left|text-decoration:\s*underline/);
  });
});
