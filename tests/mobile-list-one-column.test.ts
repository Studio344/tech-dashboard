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
//
// Later on 2026-12-27 the site owner chose the list row "F" from the
// comparison shots: one article per row, the title at the left of a 96x72
// picture. The lists are still one column of articles. The picture and its
// 16px gap take 112px of the row, so a title line holds 15.4 characters at
// 390px and 11.0 at 320px (20.4 and 16.0 before); the 16-character floor of
// the picture-led card is replaced by these two numbers. No title is cut: it
// wraps to more lines. Two columns stay well under the row at every phone
// width (7.0 characters at 320px, 9.2 at 390px).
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

/** Characters (em) a title line must hold; the 320px row has 11 (176px / 16px). */
const MIN_TITLE_CHARS_PER_LINE = 11;
const PAGE_GUTTER = 16;
/** Text inset of a card that carries its picture on top (the two-column proposal). */
const BOXED_CARD_INSET = 16;

describe("phone article lists stay in one column", () => {
  // The row blocks (<=720px since 2026-12-28; 592px and a 560px container
  // before), found with their first rule: both stylesheets have other
  // `@media (max-width: 720px)` blocks.
  const homePhone = block(hybrid, "@media (max-width: 720px) {\n  .hd-grid { --hd-cols: 1; }");
  const listPhone = block(portal, "@media (max-width: 720px) {\n  .card.has-thumb,\n  .card.has-thumb:hover,");

  it("keeps the Home timeline grid at one column inside the phone container", () => {
    expect(declarations(homePhone, ".hd-grid")).toMatch(/--hd-cols:\s*1\s*;/);
    // The double-width (importance 3) card does not ask for a second column.
    expect(declarations(homePhone, ".hd-card.hd-w2")).toMatch(/grid-column:\s*auto/);
    // The column count is set once in the phone container block.
    expect(homePhone.match(/--hd-cols:/g) ?? []).toHaveLength(1);
  });

  it("lays no list cards side by side in the phone block", () => {
    // The list card is a block in the page flow. The only column template in
    // the phone block is the row's own: the title and its 96px picture.
    expect(listPhone.match(/grid-template-columns:[^;]+/g) ?? [])
      .toEqual(["grid-template-columns: minmax(0, 1fr) 96px"]);
    expect(declarations(listPhone, ".card.has-thumb")).toMatch(/grid-template-columns:\s*minmax\(0, 1fr\) 96px/);
    expect(listPhone).not.toMatch(/column-count|(?:^|[;{\s])columns:/);
    expect(listPhone).not.toMatch(/float:/);
    // The rows are not turned into inline or flex items of a shared line.
    expect(declarations(listPhone, ".card.has-thumb")).not.toMatch(/(?:^|[;\s])display:/);
    // The row block is the only phone layout of the list card. The single
    // text track that the 720px mobile block had for 593-720px, and the rule
    // that hid the picture there, were removed on 2026-12-28: since the row
    // reaches 720px nothing displayed them, and a rule left behind would come
    // back to life if the row block moved.
    expect(portal).not.toMatch(/\.card\.has-thumb\s*\{\s*grid-template-columns:\s*(?:1fr|minmax\(0, 1fr\));/);
    expect(portal).not.toMatch(/(?:^|\s)\.card-thumb\s*\{\s*display:\s*none;/);
    // The desktop card keeps its two tracks: the text and the 118px picture.
    expect(portal).toMatch(/\n\.card\.has-thumb\s*\{[^}]*grid-template-columns:\s*minmax\(0, 1fr\) 118px;/);
  });

  it("gives a row title line 11 characters at 320px and 15 at 390px, more than two columns at any phone width", () => {
    const fontSize = px(declarations(listPhone, ".card.has-thumb .title"), "font-size")[0]!;
    const [, columnGap] = px(declarations(listPhone, ".card.has-thumb"), "gap") as [number, number];
    const picture = px(declarations(listPhone, ".card.has-thumb .card-thumb"), "width")[0]!;
    const [, inline] = px(declarations(listPhone, ".card.has-thumb"), "padding") as [number, number, number];
    // Row: the list column minus the picture and its gap; the row has no side inset.
    const row = (viewport: number): number => (viewport - PAGE_GUTTER * 2 - inline * 2 - picture - columnGap) / fontSize;
    // Two columns at their most generous: no gap between the cards, the
    // picture on top, the 16px text inset of a boxed card.
    const twoColumns = (viewport: number): number => ((viewport - PAGE_GUTTER * 2) / 2 - BOXED_CARD_INSET * 2) / fontSize;

    expect(fontSize).toBe(16);
    expect([picture, columnGap, inline]).toEqual([96, 16, 0]);
    expect(row(320)).toBeGreaterThanOrEqual(MIN_TITLE_CHARS_PER_LINE);
    expect(row(320)).toBe(11);
    expect(row(390)).toBeGreaterThanOrEqual(15);
    // The Home row has the same picture width and gap, so the same title line.
    expect(declarations(homePhone, ".hd-card .hd-media")).toMatch(/grid-template:\s*max-content 1fr \/ minmax\(0, 1fr\) 96px/);
    expect(declarations(homePhone, ".hd-card .hd-media")).toMatch(/column-gap:\s*16px/);
    // 720px is the widest viewport of the phone row (portal.css) and of the
    // Home row (hybrid.css) since 2026-12-28; 592px was until then.
    for (const viewport of [320, 360, 390, 430, 592, 656, 720]) {
      expect(row(viewport), `${viewport}px: the row holds more of a title line than two columns`)
        .toBeGreaterThan(twoColumns(viewport) * 1.5);
    }
    expect(twoColumns(390)).toBeLessThan(10);
    expect(twoColumns(320)).toBeLessThan(8);
  });
});
