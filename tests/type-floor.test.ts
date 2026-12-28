import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// Lettering floor and touch targets left open by the design audit of
// 2026-12-27, closed on 2026-12-28:
//   - no interface text under 12px (badges were 9.5-9.8px, the tab bar label
//     10.5px, 263 declarations in 28 files in all). 12px is the label floor
//     of Material 3 label-medium, Carbon label-01, Fluent 2 caption-1 and
//     Atlassian small text.
//   - the list card title is 16px / 24px at every width (15.2px on desktop
//     and 14px at 593-720px before).
//   - the card tags are 44px touch targets; the category filter is 44px for a
//     touch pointer above 768px and keeps 30px rows (34px targets) in the
//     folded phone panel, which may take 300px (tests/e2e/smoke.spec.ts).
// This file checks the stylesheets; the rendered result is checked in
// tests/e2e/a11y-type-residuals.spec.ts.

const WEB_SRC = fileURLToPath(new URL("../web/src", import.meta.url));
// The root is 14.5px (portal.css, `html`), so a rem size is under 12px below 0.83rem.
const ROOT_PX = 14.5;
const FLOOR_PX = 12;

function sources(dir: string): string[] {
  const found: string[] = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) found.push(...sources(path));
    else if (/\.(css|astro)$/.test(name)) found.push(path);
  }
  return found;
}

const withoutComments = (text: string): string =>
  text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/<!--[\s\S]*?-->/g, "");

interface Declared {
  file: string;
  declaration: string;
  px: number;
}

function declaredSizes(): Declared[] {
  const found: Declared[] = [];
  for (const path of sources(WEB_SRC)) {
    const text = withoutComments(readFileSync(path, "utf8"));
    const file = path.slice(WEB_SRC.length + 1);
    for (const match of text.matchAll(/font-size:\s*([0-9.]+)(px|rem)\b/g)) {
      const value = Number(match[1]);
      found.push({ file, declaration: match[0], px: match[2] === "rem" ? value * ROOT_PX : value });
    }
    // `font: 600 11px/1 ...` shorthand.
    for (const match of text.matchAll(/font:\s*[^;{}]*?\b([0-9.]+)px(?:\/[0-9.]+(?:px)?)?\s+[^;{}]+;/g)) {
      found.push({ file, declaration: match[0].slice(0, 40), px: Number(match[1]) });
    }
  }
  return found;
}

describe("lettering floor", () => {
  const sizes = declaredSizes();

  it("reads the stylesheets", () => {
    expect(sizes.length).toBeGreaterThan(400);
    expect(sizes.some((size) => size.file === "styles/portal.css")).toBe(true);
    expect(sizes.some((size) => size.file.startsWith("components/"))).toBe(true);
    expect(sizes.some((size) => size.file.startsWith("pages/"))).toBe(true);
  });

  it("the root size the rem floor is computed from is 14.5px", () => {
    const portal = withoutComments(readFileSync(join(WEB_SRC, "styles/portal.css"), "utf8"));
    expect(portal).toMatch(/\bfont:\s*14\.5px\/1\.55 /);
  });

  it("no px or rem font size is under 12px", () => {
    // `font-size: 0` hides the text of a colour dot (DailySummary .b-cat);
    // it is not lettering.
    const small = sizes
      .filter((size) => size.px > 0 && size.px < FLOOR_PX - 0.01)
      .map((size) => `${size.file}: ${size.declaration}`);
    // The one exception: the two lane links of the Research card on
    // /categories/ (name 10.5px, note 8.5px, unit 8px). At 12px the card is
    // 249px (1280px, English) and 269px (390px), over the 220px and 230px
    // tests/e2e/smoke.spec.ts allows. Left as a decision for the owner.
    expect(small).toEqual([
      "pages/categories.astro: font-size: 10.5px",
      "pages/categories.astro: font-size: 8.5px",
      "pages/categories.astro: font-size: 8px",
    ]);
  });
});

describe("list card title", () => {
  const portal = withoutComments(readFileSync(join(WEB_SRC, "styles/portal.css"), "utf8"));

  it("is 16px / 24px and no later rule gives it another size", () => {
    const rules = [...portal.matchAll(/(?:^|\})\s*\.card \.title\s*\{([^}]*)\}/g)].map((match) => match[1]!);
    expect(rules.length).toBeGreaterThanOrEqual(2);
    const sized = rules.filter((rule) => /font-size:/.test(rule));
    expect(sized).toHaveLength(1);
    expect(sized[0]).toMatch(/font-size:\s*16px;/);
    expect(sized[0]).toMatch(/line-height:\s*1\.5;/);
  });
});

describe("touch targets of the filter and the tags", () => {
  const portal = withoutComments(readFileSync(join(WEB_SRC, "styles/portal.css"), "utf8"));

  it("the folded category filter keeps 30px chips whose target fills the 34px row pitch", () => {
    const block = portal.match(/@media \(max-width: 768px\)\s*\{[\s\S]*?\.cat-filter-chips\s*\{([^}]*)\}[\s\S]*?\.cat-filter-chip\s*\{([^}]*)\}\s*\.cat-filter-chip::after\s*\{([^}]*)\}/);
    expect(block).not.toBeNull();
    expect(block![1]).toMatch(/gap:\s*4px 6px;/);
    expect(block![2]).toMatch(/min-height:\s*30px;/);
    expect(block![2]).toMatch(/position:\s*relative;/);
    expect(block![2]).toMatch(/font-size:\s*12px;/);
    // Half of the 4px row gap, counted from the padding box (1px inside the
    // border): the targets of two rows meet and do not overlap. Not sideways,
    // where it would give the grid a horizontal scroll.
    expect(block![3]).toMatch(/inset:\s*-3px 0;/);
  });

  it("a touch pointer above 768px gets 44px filter chips", () => {
    const block = portal.match(/@media \(min-width: 769px\) and \(pointer: coarse\)\s*\{\s*\.cat-filter-chip,\s*main\.home-main > aside\.home-right \.cat-filter-chip\s*\{([^}]*)\}/);
    expect(block).not.toBeNull();
    expect(block![1]).toMatch(/min-height:\s*44px;/);
  });

  it("a card tag is 24px with a pointer and a 44px target on touch", () => {
    const base = portal.match(/(?:^|\})\s*\.card \.tag-chip\s*\{([^}]*)\}/);
    expect(base).not.toBeNull();
    // 16px line + 2 x 3px padding + 2 x 1px border = 24px (WCAG 2.5.8).
    expect(base![1]).toMatch(/padding:\s*3px 8px;/);
    expect(base![1]).toMatch(/line-height:\s*16px;/);
    expect(base![1]).toMatch(/font-size:\s*12px;/);

    const touch = portal.match(
      /@media \(max-width: 720px\), \(pointer: coarse\)\s*\{\s*\.card \.tag-row\s*\{([^}]*)\}\s*\.card \.tag-chip\s*\{([^}]*)\}\s*\.card \.tag-chip::after\s*\{([^}]*)\}/,
    );
    expect(touch).not.toBeNull();
    // Chip 32px (16 + 2 x 7 + 2 x 1) + a 6px band above and below = 44px;
    // rows 12px apart, so two bands meet and do not overlap. The inset counts
    // from the padding box, 1px inside the border.
    expect(touch![1]).toMatch(/gap:\s*12px 8px;/);
    expect(touch![2]).toMatch(/padding:\s*7px 8px;/);
    expect(touch![2]).toMatch(/position:\s*relative;/);
    expect(touch![3]).toMatch(/inset:\s*-7px -5px;/);
  });
});
