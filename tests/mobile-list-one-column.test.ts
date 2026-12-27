import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// Phone article lists stay in one column (decision of 2026-12-27 on the
// site-owner proposal "show the mobile list thumbnails in two columns").
// Measured with the proposal injected into that day's build: at 390px a
// two-column card is 174px wide and its 14px title line holds 11 characters
// (median 4-5 lines, 80-88% of titles cut by a three-line clamp); at 320px it
// is 139px and 8.5 characters (median 5-6 lines, 92-97% cut). The one-column
// card of that day held 20.6 and 16.3 characters at 16px and cut no title;
// with the 16px text inset of 2026-12-27 (14px before) it holds 20.4 and 16.0.
// The rendered lists are checked in tests/e2e/mobile-list-one-column.spec.ts;
// this file checks the stylesheets that decide the column count.

const read = (path: string): string => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const withoutComments = (css: string): string => css.replace(/\/\*[\s\S]*?\*\//g, "");

const portal = withoutComments(read("web/src/styles/portal.css"));
const hybrid = withoutComments(read("web/src/styles/hybrid.css"));

/** Body of the first top-level block that starts with `query`. */
function block(css: string, query: string): string {
  const start = css.indexOf(query);
  if (start < 0) throw new Error(`${query} is not in the stylesheet`);
  const open = css.indexOf("{", start);
  let depth = 0;
  for (let index = open; index < css.length; index += 1) {
    if (css[index] === "{") depth += 1;
    if (css[index] === "}") {
      depth -= 1;
      if (depth === 0) return css.slice(open + 1, index);
    }
  }
  throw new Error(`${query} is not closed`);
}

function declarations(css: string, selector: string): string {
  const found = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    .filter((match) => match[1]!.split(",").map((part) => part.trim()).includes(selector))
    .map((match) => match[2]!);
  if (found.length === 0) throw new Error(`no rule for ${selector}`);
  return found.join(";");
}

function px(css: string, property: string): number[] {
  const match = css.match(new RegExp(`(?:^|[;\\s])${property}:\\s*([^;]+)`));
  if (!match) throw new Error(`${property} is not set`);
  const values = match[1]!.trim().split(/\s+/).map((value) => {
    if (!/^-?[0-9.]+px$/.test(value) && value !== "0") throw new Error(`${property}: ${value} is not a px length`);
    return parseFloat(value);
  });
  return values;
}

/** Characters (em) a title line must hold; the 320px one-column card has 16 (256px / 16px). */
const MIN_TITLE_CHARS_PER_LINE = 16;
const PAGE_GUTTER = 16;

describe("phone article lists stay in one column", () => {
  const homePhone = block(hybrid, "@container hd-days (max-width: 560px)");
  const listPhone = block(portal, "@media (max-width: 592px)");

  it("keeps the Home timeline grid at one column inside the phone container", () => {
    expect(declarations(homePhone, ".hd-grid")).toMatch(/--hd-cols:\s*1\s*;/);
    // The double-width (importance 3) card does not ask for a second column.
    expect(declarations(homePhone, ".hd-card.hd-w2")).toMatch(/grid-column:\s*auto/);
    // The column count is set once in the phone container block.
    expect(homePhone.match(/--hd-cols:/g) ?? []).toHaveLength(1);
  });

  it("adds no column layout for the list card in the phone block", () => {
    // The list card is a block in the page flow: nothing in the phone block
    // lays cards side by side.
    expect(listPhone).not.toMatch(/grid-template-columns/);
    expect(listPhone).not.toMatch(/column-count|columns:/);
    expect(listPhone).not.toMatch(/float:/);
    // The card itself keeps its single track (the <=720px rule, unchanged).
    expect(portal).toMatch(/@media \(max-width: 720px\)\s*\{[\s\S]*?\.card\.has-thumb\s*\{\s*grid-template-columns:\s*minmax\(0, 1fr\);/);
  });

  it("gives a one-column title line 16 characters at 320px, which two columns cannot reach in the phone range", () => {
    const fontSize = px(declarations(listPhone, ".card.has-thumb .title"), "font-size")[0]!;
    const [, inline] = px(declarations(listPhone, ".card.has-thumb .card-body"), "padding") as [number, number, number];
    const titleChars = (cardWidth: number): number => (cardWidth - inline * 2) / fontSize;
    const oneColumn = (viewport: number): number => titleChars(viewport - PAGE_GUTTER * 2);
    // Two columns at their most generous: no gap between the cards.
    const twoColumns = (viewport: number): number => titleChars((viewport - PAGE_GUTTER * 2) / 2);

    expect(fontSize).toBe(16);
    expect(oneColumn(320)).toBeGreaterThanOrEqual(MIN_TITLE_CHARS_PER_LINE);
    expect(oneColumn(390)).toBeGreaterThanOrEqual(20);
    // 592px is the widest viewport of the phone card (portal.css) and of the
    // Home phone container (560px + both gutters).
    expect(560 + PAGE_GUTTER * 2).toBe(592);
    expect(twoColumns(592)).toBeLessThan(MIN_TITLE_CHARS_PER_LINE);
    expect(twoColumns(390)).toBeLessThan(10);
    expect(twoColumns(320)).toBeLessThan(8);
  });
});
