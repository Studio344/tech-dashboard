import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// Phone list row for the category, tag, archive and arXiv lists (EntryCard),
// the same row as the Home timeline (tests/mobile-card-picture-led.test.ts).
// The file keeps the name of the layout it first guarded (the picture-led
// card of 2026-12-26).
//
// 2026-12-27, site-owner decision after the comparison shots: "F, the
// horizontal list". Contract of the one-column phone EntryCard (the `@media
// (max-width: 720px)` block of portal.css that opens with `.card.has-thumb`;
// 592px until 2026-12-28. The Home row changes at the same width):
//   - one article = one row without a box, a 1px line under each row
//   - row 1: the full title (16px / 24px) at the left, a 96x72 picture (4:3,
//     12px radius) at the right; without a picture, or when it failed, a
//     category tile of the same size
//   - row 2: badges, time, source; row 3: tags and share (44px target)
//   - 16px above the row content, 12px under it; every length on the 4px scale
//   - the summary of a summarized card is not displayed; it stays in the
//     markup (search index, article page and feeds read the data, not the card)
//   - a pending card keeps its state badge
//   - the destination pill, which repeats the title link, is not displayed,
//     so the article has one keyboard stop
// This file checks the stylesheet and the markup; the rendered layout is
// checked in tests/e2e/mobile-list-card.spec.ts.

const read = (path: string): string => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const withoutComments = (css: string): string => css.replace(/\/\*[\s\S]*?\*\//g, "");

const portal = withoutComments(read("web/src/styles/portal.css"));
const hybrid = withoutComments(read("web/src/styles/hybrid.css"));
const card = read("web/src/components/EntryCard.astro");

// The query with the block's first rule: portal.css has other
// `@media (max-width: 720px)` blocks, and this one is the row's.
const PHONE_QUERY = "@media (max-width: 720px) {\n  .card.has-thumb,\n  .card.has-thumb:hover,";

/** Body of every top-level block of portal.css that starts with PHONE_QUERY. */
function phoneBlocks(): string[] {
  const blocks: string[] = [];
  let from = 0;
  for (;;) {
    const start = portal.indexOf(PHONE_QUERY, from);
    if (start < 0) return blocks;
    const open = portal.indexOf("{", start);
    let depth = 0;
    let end = -1;
    for (let index = open; index < portal.length; index += 1) {
      if (portal[index] === "{") depth += 1;
      if (portal[index] === "}") {
        depth -= 1;
        if (depth === 0) {
          end = index;
          break;
        }
      }
    }
    if (end < 0) throw new Error("the phone list card media query is not closed");
    blocks.push(portal.slice(open + 1, end));
    from = end;
  }
}

/** Declarations of every rule in `block` whose selector list has `selector`. */
function declarations(block: string, selector: string): string {
  const found: string[] = [];
  for (const match of block.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const selectors = match[1]!.split(",").map((part) => part.trim());
    if (selectors.includes(selector)) found.push(match[2]!);
  }
  if (found.length === 0) throw new Error(`no phone rule for ${selector}`);
  return found.join(";");
}

function rootToken(name: string): string {
  const match = portal.match(new RegExp(`:root\\s*\\{[^}]*${name}:\\s*(#[0-9a-fA-F]{6})`));
  if (!match) throw new Error(`${name} is not a six-digit hex colour in :root`);
  return match[1]!;
}

function luminance(hex: string): number {
  const channel = (offset: number): number => {
    const value = parseInt(hex.slice(offset, offset + 2), 16) / 255;
    return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5);
}

function contrast(foreground: string, background: string): number {
  const [light, dark] = [luminance(foreground), luminance(background)].sort((a, b) => b - a) as [number, number];
  return (light + 0.05) / (dark + 0.05);
}

const ROW_STATES = [
  ".card.has-thumb",
  ".card.has-thumb:hover",
  ".card.has-thumb.important",
  ".card.has-thumb.important:hover",
];

describe("phone list row (EntryCard)", () => {
  const blocks = phoneBlocks();

  it("has one phone block, and it changes at the width where the Home row does", () => {
    expect(blocks).toHaveLength(1);
    // Home: the 720px block of hybrid.css that sets the one-column grid.
    expect(hybrid).toContain("@media (max-width: 720px) {\n  .hd-grid { --hd-cols: 1; }");
    // No row block is left at the 592px / 560px-column breakpoint of 2026-12-27.
    expect(portal).not.toContain("@media (max-width: 592px)");
    expect(hybrid).not.toContain("@container hd-days (max-width: 560px)");
  });

  const phone = blocks[0]!;

  it("draws a row, not a box: a 1px line under it, no plate, no shadow, no space between rows", () => {
    for (const selector of ROW_STATES) {
      const row = declarations(phone, selector);
      expect(row, selector).toMatch(/padding:\s*16px 0 12px/);
      expect(row, selector).toMatch(/border:\s*0;/);
      expect(row, selector).toMatch(/border-bottom:\s*1px solid var\(--border\)/);
      expect(row, selector).toMatch(/border-radius:\s*0\b/);
      expect(row, selector).toMatch(/background:\s*none/);
      expect(row, selector).toMatch(/box-shadow:\s*none/);
      expect(row, selector).toMatch(/margin-bottom:\s*0\b/);
    }
    // The same row as the Home timeline.
    const home = hybrid.match(/article\.card\.hd-card,\s*article\.card\.hd-card:hover\s*\{([^}]*)\}/)![1]!;
    const row = declarations(phone, ".card.has-thumb");
    for (const property of ["padding", "border-bottom", "border-radius", "margin-bottom", "background", "box-shadow"]) {
      const value = (css: string): string => css.match(new RegExp(`(?:^|[;\\s])${property}:\\s*([^;]+)`))![1]!.trim();
      expect(value(row), property).toBe(value(home));
    }
    // The importance side bar would hang in the page gutter of a row without a box.
    expect(declarations(phone, ".card.has-thumb.important::before")).toMatch(/display:\s*none/);
  });

  it("keeps touching rows still while they are revealed and marks the row opened from search", () => {
    // Rows have no margin between them: the 6px reveal slide would put a row
    // over the next one. The base rule outranks `.card.has-thumb`, so the
    // phone rule repeats its selector.
    expect(portal).toMatch(/html\.motion-ready \[data-reveal\]\s*\{[^}]*transform:\s*translateY\(6px\)/);
    for (const selector of [
      "html.motion-ready .card.has-thumb[data-reveal]",
      "html.motion-ready .card.has-thumb[data-reveal].is-visible",
    ]) {
      expect(declarations(phone, selector), selector).toMatch(/transform:\s*none/);
    }
    // `box-shadow: none` of the row must not remove the mark of the archive
    // search target: its rule comes after the row rule, with a shadow.
    const target = ".card.has-thumb[data-archive-search-anchor]:target";
    const mark = declarations(phone, target);
    expect(mark).toMatch(/box-shadow:\s*0 0 0 8px color-mix\(/);
    expect(mark).toMatch(/background:\s*color-mix\(/);
    expect(phone.indexOf(target)).toBeGreaterThan(phone.indexOf(".card.has-thumb.important:hover"));
  });

  it("puts the title at the left and a 96x72 picture at the right of the first row", () => {
    const row = declarations(phone, ".card.has-thumb");
    expect(row).toMatch(/grid-template-columns:\s*minmax\(0, 1fr\) 96px/);
    expect(row).toMatch(/(?:^|[;\s])gap:\s*8px 16px/);
    expect(row).toMatch(/align-items:\s*start/);
    // The body box is dropped from the layout, so the title sits beside the
    // picture and the meta and footer rows run under both.
    expect(declarations(phone, ".card.has-thumb .card-body")).toMatch(/display:\s*contents/);
    // Since 2026-12-27 the category line is the first row of the text column
    // and the title the second; the picture spans both, so the title is
    // still beside it (tests/category-color-contrast.test.ts).
    expect(declarations(phone, ".card.has-thumb .card-kicker")).toMatch(/grid-area:\s*1 \/ 1/);
    expect(declarations(phone, ".card.has-thumb .title")).toMatch(/grid-area:\s*2 \/ 1/);
    const picture = declarations(phone, ".card.has-thumb .card-thumb");
    expect(picture).toMatch(/grid-area:\s*1 \/ 2 \/ 3 \/ 3/);
    expect(picture).toMatch(/display:\s*grid/);
    expect(picture).toMatch(/(?:^|[;\s])width:\s*96px/);
    expect(picture).toMatch(/(?:^|[;\s])height:\s*72px/);
    expect(picture).toMatch(/border-radius:\s*12px/);
    expect(picture).toMatch(/border:\s*0;/);
    expect(declarations(phone, ".card.has-thumb .card-thumb img")).toMatch(/object-fit:\s*cover/);
    for (const selector of [".card.has-thumb .meta", ".card.has-thumb .pending-summary-stack", ".card.has-thumb .card-footer"]) {
      expect(declarations(phone, selector), selector).toMatch(/grid-column:\s*1 \/ -1/);
    }
    // The picture box of the Home row is the same size.
    expect(hybrid).toMatch(/\.hd-card \.hd-media > \.hd-init\s*\{[^}]*width:\s*96px;[^}]*height:\s*72px;[^}]*border-radius:\s*12px/);
    // Nothing is drawn over a picture.
    expect(declarations(phone, ".card.has-thumb .card-thumb.has-image::before")).toMatch(/display:\s*none/);
    expect(phone).not.toMatch(/\.card-thumb\.has-image::after/);
    expect(phone).not.toMatch(/gradient\(/);
  });

  it("keeps every length of the phone list row on the 4px scale, like the Home row", () => {
    const lengths = [...phone.matchAll(/(?:^|[;{\s])(margin(?:-[a-z]+)?|padding(?:-[a-z]+)?|gap|border-radius|inset-block|line-height|width|height)\s*:\s*([^;}]+)/g)]
      .flatMap((match) => (match[2]!.match(/-?[0-9.]+px/g) ?? []).map((value) => ({ property: match[1]!, px: Math.abs(parseFloat(value)) })))
      .filter(({ px }) => px !== 0);
    expect(lengths.length).toBeGreaterThan(8);
    expect(lengths.filter(({ px }) => px % 4 !== 0)).toEqual([
      // Share target: 46px hit area around a 28px pill (see the share test below).
      { property: "margin-block", px: 9 },
      { property: "inset-block", px: 9 },
    ]);
    // 12px is the smallest lettering on the row since 2026-12-27 (11px before;
    // badges 9.5-9.8px and tags 10px before that), the share label included.
    for (const selector of [".card.has-thumb .badge", ".card.has-thumb .tag-chip", '.card.has-thumb .article-share[data-share-variant="card"]']) {
      expect(declarations(phone, selector), selector).toMatch(/font-size:\s*12px/);
    }
    expect(phone.match(/font-size:\s*([0-9.]+)px/g)!.map((size) => parseFloat(size.split(":")[1]!)).every((size) => size >= 12)).toBe(true);
  });

  it("shows a category tile of the picture's size for a card without a picture or with a failed one", () => {
    // The tile is the picture box itself (same 96x72, same tint as the Home
    // tile) with the category initials from `data-initial`; the desktop cover
    // drawing is not shown at this size.
    expect(declarations(phone, ".card.has-thumb .card-thumb"))
      .toMatch(/background:\s*color-mix\(in srgb, var\(--cat-color, #8a847e\) 17%, #1c1a17\)/);
    for (const state of [".card.has-thumb .card-thumb.fallback", ".card.has-thumb .card-thumb.has-image.failed"]) {
      expect(declarations(phone, `${state} svg`), state).toMatch(/display:\s*none/);
      const initials = declarations(phone, `${state}::after`);
      expect(initials, state).toMatch(/content:\s*attr\(data-initial\)/);
      expect(initials, state).toMatch(/place-self:\s*center/);
      expect(initials, state).toMatch(/font:\s*900 40px\/1 /);
    }
    // Nothing in the phone block resizes or hides the box of a failed picture.
    expect(phone).not.toMatch(/\.failed\s*\{/);
    expect(card).toContain("data-initial={catInitial}");
    expect(card).toContain("const catInitial = catMeta?.initial ?? entry.category.slice(0, 2);");
    // The failed picture itself is hidden by the base rule (unchanged).
    expect(portal).toMatch(/\.card-thumb\.has-image\.failed img,[^{]*\{\s*display:\s*none/);
  });

  it("sets the full title at 16px / 24px on the page background", () => {
    const title = declarations(phone, ".card.has-thumb .title");
    expect(title).toMatch(/font-size:\s*16px/);
    // Semibold since 2026-12-27 (700 before): --weight-title is 600 (tests/type-weight.test.ts).
    expect(title).toMatch(/font-weight:\s*var\(--weight-title\)/);
    expect(title).toMatch(/line-height:\s*24px/);
    // The phone title is not clamped and wraps a long token (the <=720px rules, unchanged).
    expect(portal).toMatch(/\.card \.title a\s*\{[^}]*-webkit-line-clamp:\s*unset/);
    expect(portal).toMatch(/\.card \.title\s*\{[^}]*overflow-wrap:\s*anywhere/);
    expect(phone).not.toMatch(/line-clamp/);
  });

  it("keeps the title at AAA contrast on the page background (colour tokens)", () => {
    // `.card .title a` is var(--text); the row has no plate, so it is on var(--bg).
    expect(portal).toMatch(/\.card \.title a\s*\{[^}]*color:\s*var\(--text\)/);
    expect(contrast(rootToken("--text"), rootToken("--bg"))).toBeGreaterThanOrEqual(7);
    expect(contrast(rootToken("--muted-2"), rootToken("--bg")), "meta row on the page background")
      .toBeGreaterThanOrEqual(4.5);
    expect(contrast(rootToken("--border"), rootToken("--bg")), "the rule under a row is visible").toBeGreaterThanOrEqual(1.5);
  });

  it("does not display the summary, the priority row, the excerpt or the repeated destination link", () => {
    const hidden = [...phone.matchAll(/([^{}]+)\{([^{}]*display:\s*none[^{}]*)\}/g)]
      .flatMap((match) => match[1]!.split(",").map((part) => part.trim()))
      .sort();
    // Everything the phone block hides, and nothing else. A pending card's
    // state badge (`.pending-summary-stack .summary-state`) is not in the list.
    expect(hidden).toEqual([
      ".card.has-thumb .card-footer .tag-more",
      ".card.has-thumb .card-footer .url",
      ".card.has-thumb .card-insight",
      ".card.has-thumb .card-thumb.fallback svg",
      ".card.has-thumb .card-thumb.has-image.failed svg",
      ".card.has-thumb .card-thumb.has-image::before",
      // The category is named by the line above the title on the phone row.
      ".card.has-thumb .meta > .badge.cat",
      ".card.has-thumb .meta > .spacer",
      ".card.has-thumb .meta > span:not([class])",
      ".card.has-thumb .source-excerpt",
      ".card.has-thumb.important::before",
      '.card.has-thumb[data-summary-state="ready"] .summary-stack',
    ]);
  });

  it("hides by style only: the card markup still carries the summary and one title link", () => {
    expect(card).toContain('class="summary summary-ja i18n-ja"');
    expect(card).toContain('class="summary summary-en i18n-en"');
    expect(card).toContain('data-summary-state={hasSummary ? "ready" : "pending"}');
    expect(card).toContain('<div class="card-insight"');
    expect(card).toContain("data-panel-click");
    // The title link and the destination pill share one href; tags have their own.
    expect(card.match(/<a\s/g) ?? []).toHaveLength(3);
    expect(card).toMatch(/<h3 class="title">\s*<a\s+href=\{href\}/);
    expect(card).toMatch(/<a\s+class="url"\s+href=\{href\}/);
    expect(card).toContain('<a class="tag-chip" href={tagHref(t, entry.id)}>');
  });

  it("marks the picture as decorative so the title is announced once", () => {
    expect(card).toMatch(/<div aria-hidden="true" class:list=\{\["card-thumb"/);
  });

  it("gives the share target more than 44px, so a fractional page offset cannot measure it short", () => {
    // CI measured 43.999755859375px for a share box of exactly 44px at 320px
    // on /en/c/claude/. The pill (hit area minus both insets) stays 28px and
    // the negative margin cancels the inset, so the footer row is not taller.
    const SHARE = '.card.has-thumb .card-footer .article-share[data-share-variant="card"]';
    const px = (css: string, property: string): number => {
      const match = css.match(new RegExp(`(?:^|[;\\s])${property}:\\s*(-?[0-9.]+)px`));
      if (!match) throw new Error(`${property} is not set in px`);
      return Number(match[1]);
    };
    const target = declarations(phone, SHARE);
    const inset = px(declarations(phone, `${SHARE}::before`), "inset-block");
    expect(px(target, "min-block-size")).toBeGreaterThanOrEqual(45);
    expect(px(target, "min-inline-size")).toBeGreaterThanOrEqual(45);
    expect(px(target, "min-block-size") - inset * 2).toBe(28);
    expect(px(target, "margin-block")).toBe(-inset);
    // The 9px overhang under the footer row stays inside the row's 12px bottom padding.
    expect(inset).toBeLessThanOrEqual(12);
    // Outside the phone block the timeline share control is as it was.
    const base = portal.replace(phone, "")
      .match(/\.article-share\[data-share-variant="card"\]\s*\{([^}]*)\}/)![1]!;
    expect(px(base, "min-block-size")).toBe(44);
    expect(px(base, "margin-block")).toBe(-8);
  });

  it("leaves the card outside the phone block as it was", () => {
    const outside = portal.replace(phone, "");
    // The text-first rules that the 720px mobile block had for 593-720px
    // were removed on 2026-12-28 (the row block is the only phone layout of
    // the card, so nothing displayed them). From 721px: 118px thumbnail.
    expect(outside).not.toMatch(/\.card-thumb\s*\{\s*display:\s*none;\s*\}/);
    expect(outside).not.toMatch(/\.card-thumb\s*\{[^}]*height:\s*140px/);
    expect(outside).toMatch(/\.card\.has-thumb\s*\{[^}]*grid-template-columns:\s*minmax\(0, 1fr\) 118px/);
    expect(outside).toMatch(/\.card-thumb img\s*\{[^}]*object-fit:\s*contain/);
    expect(outside).not.toMatch(/\.summary-stack\s*\{[^}]*display:\s*none/);
    expect(outside).not.toMatch(/\.card-insight\s*\{[^}]*display:\s*none/);
    expect(outside).not.toMatch(/\.card \.url\s*\{[^}]*display:\s*none/);
    expect(outside).not.toMatch(/\.card-body\s*\{[^}]*display:\s*contents/);
    // The picture box gets its initials in the phone block only (the sidebar
    // brand tile is the one other user of `data-initial`).
    expect(outside).not.toMatch(/\.card-thumb[^{}]*::after/);
    expect(outside.match(/attr\(data-initial\)/g) ?? []).toHaveLength(1);
  });
});
