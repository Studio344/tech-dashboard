import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// Phone list row of the Home timeline (HybridCard). The file keeps the name of
// the layout it first guarded (the picture-led card of 2026-12-26).
//
// 2026-12-27, site-owner decision after the comparison shots: "F, the
// horizontal list". Contract of the one-column phone row (the `@media
// (max-width: 720px)` block of hybrid.css that sets `--hd-cols: 1`; a
// container query at a 560px column, i.e. a 592px viewport, until 2026-12-28):
//   - one article = one row without a box, a 1px line under each row
//   - left: a category line (12px / 16px), then the full title (16px / 24px)
//   - right: a 96x72 picture (4:3, 12px radius); a card without a picture, or
//     whose picture failed, shows a category tile of the same size
//   - under both: source, time, share (44px target)
//   - 16px above the row content, 12px under it; every length on the 4px scale
//   - nothing is printed over a picture
//   - the summary of a summarized card is not displayed; it stays in the
//     markup (search index, article page and feeds read the data, not the card)
//   - a pending card keeps its state badge
// This file checks the stylesheet and the markup; the rendered layout is
// checked in tests/e2e/mobile-card-balance.spec.ts.

const read = (path: string): string => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const withoutComments = (css: string): string => css.replace(/\/\*[\s\S]*?\*\//g, "");

const hybrid = withoutComments(read("web/src/styles/hybrid.css"));
const portal = withoutComments(read("web/src/styles/portal.css"));
const card = read("web/src/components/HybridCard.astro");

/** First rule of the phone row block; hybrid.css has other 720px blocks. */
const PHONE_BLOCK_START = "@media (max-width: 720px) {\n  .hd-grid { --hd-cols: 1; }";

/** Body of the `@media (max-width: 720px)` block that holds the phone row. */
function phoneBlock(): string {
  const start = hybrid.indexOf(PHONE_BLOCK_START);
  if (start < 0) throw new Error("the phone row media query is missing from hybrid.css");
  const open = hybrid.indexOf("{", start);
  let depth = 0;
  for (let index = open; index < hybrid.length; index += 1) {
    if (hybrid[index] === "{") depth += 1;
    if (hybrid[index] === "}") {
      depth -= 1;
      if (depth === 0) return hybrid.slice(open + 1, index);
    }
  }
  throw new Error("the phone card container query is not closed");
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

const PICTURE_BOXES = [
  ".hd-card.hd-photo .hd-media img",
  ".hd-card .hd-media > .hd-fallback",
  ".hd-card .hd-media > .hd-init",
];

describe("phone list row (Home timeline)", () => {
  const phone = phoneBlock();

  it("puts the category line and the title at the left and a 96x72 picture at the right", () => {
    for (const media of [".hd-card .hd-media", ".hd-card .hd-media.hd-cover-art"]) {
      const grid = declarations(phone, media);
      // Two columns: text, then the 96px picture; two rows: category line, title.
      // The category row is `max-content`, never `auto`: the category line
      // clips its overflow (automatic minimum height 0), and an `auto` row
      // made a one- or two-line title's block 88px tall instead of 72px.
      expect(grid).toMatch(/grid-template:\s*max-content 1fr \/ minmax\(0, 1fr\) 96px/);
      expect(grid).toMatch(/column-gap:\s*16px/);
      expect(grid).toMatch(/height:\s*auto/);
    }
    // The overlay box is dropped, so the category line and the title are media grid items.
    expect(declarations(phone, ".hd-card .hd-over")).toMatch(/display:\s*contents/);
    expect(declarations(phone, ".hd-photo:not(.is-img-failed) .hd-over")).toMatch(/display:\s*contents/);
    expect(declarations(phone, ".hd-card .hd-media .hd-kicker")).toMatch(/grid-area:\s*1 \/ 1/);
    expect(declarations(phone, ".hd-card .hd-t")).toMatch(/grid-area:\s*2 \/ 1/);
    expect(declarations(phone, ".hd-card.hd-w2 .hd-t")).toMatch(/grid-area:\s*2 \/ 1/);
    // The picture, the failed-picture fill and the category tile are one box:
    // second column, both rows, 96x72 (4:3), 12px radius, top of the row.
    for (const selector of PICTURE_BOXES) {
      const box = declarations(phone, selector);
      expect(box, selector).toMatch(/grid-area:\s*1 \/ 2 \/ -1 \/ 3/);
      expect(box, selector).toMatch(/(?:^|[;\s])width:\s*96px/);
      expect(box, selector).toMatch(/(?:^|[;\s])height:\s*72px/);
      expect(box, selector).toMatch(/border-radius:\s*12px/);
      expect(box, selector).toMatch(/align-self:\s*start/);
    }
    expect(96 / 72).toBeCloseTo(4 / 3, 10);
    // A 4:3 box shows 70% of a 1200x630 picture's width, a square 52.5%.
    expect((630 * 4) / 3 / 1200).toBeCloseTo(0.7, 10);
  });

  it("sets the full title at 16px / 24px on the page background, with no plate", () => {
    for (const selector of [".hd-card .hd-t", ".hd-card.hd-w2 .hd-t"]) {
      const title = declarations(phone, selector);
      expect(title).toMatch(/font-size:\s*16px/);
      expect(title).toMatch(/line-height:\s*24px/);
      expect(title).toMatch(/background:\s*none/);
      expect(title).toMatch(/color:\s*var\(--text\)/);
      expect(title).toMatch(/backdrop-filter:\s*none/);
      expect(title).toMatch(/text-shadow:\s*none/);
      // Full titles on a phone: no clamp in the one-column row.
      expect(title).toMatch(/-webkit-line-clamp:\s*none/);
      expect(title).toMatch(/overflow:\s*visible/);
    }
    // The base title wraps a long unbroken token instead of running under the picture.
    expect(hybrid).toMatch(/\.hd-t\s*\{[^}]*overflow-wrap:\s*anywhere/);
    // Site-owner preference: no underline under a list title.
    expect(declarations(phone, ".hd-card .hd-t a:hover")).toMatch(/text-decoration:\s*none/);
  });

  it("draws a row, not a box: a 1px line under it, no plate, no shadow, no space between rows", () => {
    for (const selector of ["article.card.hd-card", "article.card.hd-card:hover"]) {
      const row = declarations(phone, selector);
      expect(row).toMatch(/padding:\s*16px 0 12px/);
      expect(row).toMatch(/border-bottom:\s*1px solid var\(--border\)/);
      expect(row).toMatch(/border-radius:\s*0\b/);
      expect(row).toMatch(/background:\s*none/);
      expect(row).toMatch(/box-shadow:\s*none/);
      expect(row).toMatch(/margin-bottom:\s*0\b/);
    }
    // The rule is visible on the page background (3:1 is not required of a
    // separator; it must not vanish: at least 1.5:1).
    expect(contrast(rootToken("--border"), rootToken("--bg"))).toBeGreaterThanOrEqual(1.5);
  });

  it("keeps the title at AAA contrast and the small lettering at AA on the page background", () => {
    const page = rootToken("--bg");
    // #f5f5f4 on #1c1a17 is about 15.8:1; 7:1 is WCAG AAA for body text.
    expect(contrast(rootToken("--text"), page)).toBeGreaterThanOrEqual(7);
    expect(contrast(rootToken("--muted-2"), page), "source type, time").toBeGreaterThanOrEqual(4.5);
    expect(declarations(phone, ".hd-card .hd-kicker > span + span")).toMatch(/color:\s*var\(--muted-2\)/);
    // The "·" hangs in the 20px gap left of the source type and the line clips
    // what is outside it, so a wrapped source type does not start with a "·".
    const kicker = declarations(phone, ".hd-card .hd-media .hd-kicker");
    expect(kicker).toMatch(/flex-wrap:\s*wrap/);
    expect(kicker).toMatch(/gap:\s*0 20px/);
    expect(kicker).toMatch(/overflow:\s*hidden/);
    const separator = declarations(phone, ".hd-card .hd-kicker > span + span::before");
    expect(separator).toMatch(/display:\s*inline-block/);
    expect(separator).toMatch(/margin-left:\s*-20px/);
    expect(separator).toMatch(/width:\s*20px/);
    // Category lettering: `color-mix(in srgb, var(--c) 45%, #fff)` (hybrid.css),
    // 4.5:1 on the page background for every category colour.
    expect(hybrid).toMatch(/\.hd-card \.hd-media \.hd-kicker\s*\{[^}]*color:\s*color-mix\(in srgb, var\(--c, #8a847e\) 45%, #fff\)/);
    const hex = (channels: number[]): string => `#${channels.map((value) => value.toString(16).padStart(2, "0")).join("")}`;
    const colours = [...read("web/src/lib/category-meta.ts").matchAll(/color: "(#[0-9a-fA-F]{6})"/g)].map((match) => match[1]!);
    expect(colours.length).toBeGreaterThanOrEqual(13);
    for (const colour of [...colours, "#8a847e"]) {
      const tint = hex([1, 3, 5].map((offset) => Math.round(parseInt(colour.slice(offset, offset + 2), 16) * 0.45 + 255 * 0.55)));
      expect(contrast(tint, page), `${colour} category lettering on ${page}`).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("prints nothing over a picture: the category line is plain lettering beside it", () => {
    const kicker = declarations(phone, ".hd-card .hd-media .hd-kicker");
    expect(kicker).toMatch(/justify-content:\s*flex-start/);
    expect(kicker).toMatch(/margin:\s*0\b/);
    expect(kicker).toMatch(/font-size:\s*12px/);
    expect(kicker).toMatch(/line-height:\s*16px/);
    const chip = declarations(phone, ".hd-card .hd-kicker > span");
    expect(chip).toMatch(/padding:\s*0\b/);
    expect(chip).toMatch(/background:\s*none/);
    expect(chip).toMatch(/backdrop-filter:\s*none/);
    // No colour bar, no cover pattern and no gradient in the row.
    expect(declarations(phone, ".hd-photo .hd-media::after")).toMatch(/content:\s*none/);
    expect(declarations(phone, ".hd-card .hd-media.hd-cover-art::before")).toMatch(/content:\s*none/);
    expect(declarations(phone, ".hd-card .hd-media.hd-cover-art")).toMatch(/background:\s*none/);
    expect(phone).not.toMatch(/gradient\(/);
  });

  it("shows a category tile of the picture's size when there is no picture or it failed", () => {
    // Cover card: its initials become the tile. Failed picture: the fallback
    // box takes the picture's place and centres the same initials.
    for (const selector of [".hd-card .hd-media > .hd-init", ".hd-card .hd-fallback .hd-init"]) {
      const tile = declarations(phone, selector);
      expect(tile, selector).toMatch(/position:\s*static/);
      expect(tile, selector).toMatch(/background:\s*color-mix\(in srgb, var\(--c, #8a847e\) 17%, #1c1a17\)/);
      expect(tile, selector).toMatch(/font-size:\s*40px/);
      expect(tile, selector).toMatch(/opacity:\s*1\b/);
    }
    const fallback = declarations(phone, ".hd-card .hd-media > .hd-fallback");
    expect(fallback).toMatch(/align-items:\s*center/);
    expect(fallback).toMatch(/justify-content:\s*center/);
    // Nothing in the phone block displays the fallback of a picture that
    // loaded, or hides the one of a picture that failed (base rules, unchanged).
    expect(hybrid).toMatch(/\.hd-card \.hd-fallback\s*\{[^}]*display:\s*none/);
    expect(hybrid).toMatch(/\.hd-card\.is-img-failed \.hd-fallback\s*\{[^}]*display:\s*flex/);
    expect(fallback).not.toMatch(/display:/);
  });

  it("keeps every length of the phone row on the 4px scale", () => {
    // Spacing in multiples of 4px. 1px is the rule under the row.
    const lengths = [...phone.matchAll(/(?:^|[;{\s])(margin(?:-[a-z]+)?|padding(?:-[a-z]+)?|(?:column-)?gap|border-radius|line-height|width|height|font-size)\s*:\s*([^;}]+)/g)]
      .flatMap((match) => (match[2]!.match(/-?[0-9.]+px/g) ?? []).map((value) => ({ property: match[1]!, px: Math.abs(parseFloat(value)) })))
      .filter(({ px }) => px !== 0);
    expect(lengths.length).toBeGreaterThan(15);
    expect(lengths.filter(({ px }) => px % 4 !== 0)).toEqual([
      // Pending card: the share target is pulled up beside the badge by its
      // own 44px geometry (unchanged, mobile-card-balance.spec.ts).
      { property: "margin-block", px: 30 },
    ]);
    // Row height for a three-line title: 16 (top) + 16 (category line) + 4 +
    // 3 x 24 (title) + 8 + 28 (source row, the share pill) + 12 (bottom) + 1
    // (rule) = 157px. A title of one or two lines is as tall as the picture.
    expect(declarations(phone, ".hd-card .hd-t")).toMatch(/padding:\s*4px 0 0/);
    expect(declarations(phone, ".hd-card .hd-foot")).toMatch(/padding:\s*8px 0 0/);
    expect(16 + 16 + 4 + 3 * 24 + 8 + 28 + 12 + 1).toBe(157);
    expect(16 + Math.max(72, 16 + 4 + 2 * 24) + 8 + 28 + 12 + 1).toBe(137);
  });

  it("gives the title line at least 11 full-width characters at 320px and 15 at 390px", () => {
    // Column = viewport - 2 x 16px page gutter; the picture and its gap take
    // 96 + 16 = 112px of it. The picture-led card held 16 and 20 characters
    // (tests/mobile-list-one-column.test.ts); the row trades them for the
    // picture beside the title. No title is cut: it wraps to more lines.
    const titleChars = (viewport: number): number => (viewport - 16 * 2 - 96 - 16) / 16;
    expect(titleChars(320)).toBe(11);
    expect(titleChars(390)).toBeGreaterThanOrEqual(15);
    expect(titleChars(592)).toBe(28);
    // 720px, the widest viewport of the row since 2026-12-28.
    expect(titleChars(720)).toBe(36);
  });

  it("does not display the summary of a summarized card and keeps the pending badge", () => {
    expect(declarations(phone, '.hd-card[data-summary-state="ready"] .hd-text')).toMatch(/display:\s*none/);
    // Nothing else in the phone block is hidden: a pending card's text row and badge stay.
    const hidden = [...phone.matchAll(/([^{}]+)\{([^{}]*display:\s*none[^{}]*)\}/g)].map((match) => match[1]!.trim());
    expect(hidden).toEqual(['.hd-card[data-summary-state="ready"] .hd-text']);
    // The badge row leaves the width of the share control free beside it.
    expect(declarations(phone, '.hd-card[data-summary-state="pending"] .hd-text')).toMatch(/padding:\s*8px 96px 0 0/);
  });

  it("hides the summary by style only: the card markup still carries both languages", () => {
    expect(card).toContain('<p class="hd-sum i18n-ja"');
    expect(card).toContain('<p class="hd-sum i18n-en"');
    expect(card).toContain('data-summary-state={hasSummary ? "ready" : "pending"}');
    // One link per card: the title link, stretched over the row in hybrid.css.
    expect(card.match(/<a\s/g) ?? []).toHaveLength(1);
    expect(hybrid).toMatch(/\.hd-card \.hd-t a::after\s*\{[^}]*position:\s*absolute;[^}]*inset:\s*0/);
    // The media stays a non-containing block, so the stretched link covers the whole row.
    expect(phone).not.toMatch(/position:\s*(?:relative|absolute|sticky|fixed)/);
    // The picture is decorative (empty alt) and the tile is hidden from assistive technology.
    expect(card).toMatch(/<img\s+src=\{entryCardArt\(entry\)\}\s+alt=""/);
    expect(card).toContain('<div class="hd-fallback hd-cover-art" data-p={pattern} aria-hidden="true">');
  });

  it("leaves the multi-column card as it was: title band over the media, summary shown", () => {
    const outside = hybrid.replace(phone, "");
    expect(outside).toMatch(/\.hd-grid\s*\{[^}]*--hd-media-h:\s*clamp\(184px, 28cqi, 236px\)/);
    expect(outside).toMatch(/\.hd-card \.hd-t\s*\{[^}]*background:\s*rgba\(14, 12, 10, 0\.86\)/);
    expect(outside).toMatch(/\.hd-card \.hd-media,\s*\.hd-card \.hd-media\.hd-cover-art\s*\{[^}]*height:\s*var\(--hd-media-h\)/);
    // The drawing stands whole above the title band, and whole in the phone box.
    expect(outside).toMatch(/\.hd-photo \.hd-media img\s*\{[^}]*padding-bottom:\s*var\(--hd-band-h\);[^}]*object-fit:\s*fill/);
    expect(declarations(phone, ".hd-card.hd-photo .hd-media img")).toMatch(/padding:\s*0\b/);
    expect(outside).not.toMatch(/\.hd-text\s*\{[^}]*display:\s*none/);
    expect(outside).not.toMatch(/\.hd-over\s*\{[^}]*display:\s*contents/);
    // One phone row block, on the viewport. No container query sets the
    // column count: at 688px (720px minus the gutters) one would also match
    // the 661px desktop column of a 1181px viewport with both rails open.
    expect(hybrid.split(PHONE_BLOCK_START)).toHaveLength(2);
    expect(hybrid.match(/--hd-cols:\s*1\s*;/g) ?? []).toHaveLength(1);
    expect(hybrid.match(/@container hd-days \(max-width: (?:560|688)px\)/g) ?? []).toHaveLength(0);
  });
});
