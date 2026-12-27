import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// Picture-led phone card, from site-owner feedback on 2026-12-26 (read on a
// phone: "the top page reads as all text; the card summary may not be needed,
// or put the title and summary inside the picture").
//
// Contract of the one-column phone card (`@container hd-days (max-width:
// 560px)` in hybrid.css):
//   - the picture is a 1.905:1 row of its own and the title sits under it on
//     the card surface, so nothing but the two kicker chips is printed on a
//     picture. (The row was 16:9 until 2026-12-27. A publisher picture is a
//     1200x630 og:image; a 16:9 row cut 12.8px a side off it at a 358px card,
//     which clipped lettering in Qiita and Zenn cards. At 1.905:1 it shows
//     whole.)
//   - 2026-12-27 refinement: the chips sit one at each top corner on a plate
//     dark enough for their lettering, no bar or gradient is drawn over the
//     picture, and every length of the card is on the 4px scale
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

/** Body of the first `@container hd-days (max-width: 560px)` block. */
function phoneBlock(): string {
  const start = hybrid.indexOf("@container hd-days (max-width: 560px)");
  if (start < 0) throw new Error("the phone card container query is missing from hybrid.css");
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

describe("picture-led phone card", () => {
  const phone = phoneBlock();

  it("gives the picture a 1.905:1 row of its own and puts the title in the row under it", () => {
    // 52.5cqi = 630 / 1200 of the card width. The 144px floor is under the
    // 151.2px a 288px card (320px phone) needs, so the ratio holds there too.
    expect(declarations(phone, ".hd-grid")).toMatch(/--hd-media-h:\s*clamp\(144px,\s*52\.5cqi,\s*300px\)/);
    expect(630 / 1200).toBe(0.525);
    expect(288 * 0.525).toBeGreaterThan(144);
    expect(declarations(phone, ".hd-card .hd-media")).toMatch(
      /grid-template:\s*var\(--hd-media-h\) auto \/ minmax\(0, 1fr\)/,
    );
    // The overlay box is dropped, so chips and title are media grid items.
    expect(declarations(phone, ".hd-card .hd-over")).toMatch(/display:\s*contents/);
    expect(declarations(phone, ".hd-photo:not(.is-img-failed) .hd-over")).toMatch(/display:\s*contents/);
    expect(declarations(phone, ".hd-card .hd-media .hd-kicker")).toMatch(/grid-area:\s*1 \/ 1/);
    expect(declarations(phone, ".hd-card .hd-t")).toMatch(/grid-area:\s*2 \/ 1/);
    expect(declarations(phone, ".hd-card.hd-w2 .hd-t")).toMatch(/grid-area:\s*2 \/ 1/);
  });

  it("sets the title on the opaque card surface, not on a translucent plate over the picture", () => {
    const title = declarations(phone, ".hd-card .hd-t");
    expect(title).toMatch(/background:\s*var\(--surface\)/);
    expect(title).toMatch(/color:\s*var\(--text\)/);
    expect(title).toMatch(/backdrop-filter:\s*none/);
    expect(title).toMatch(/text-shadow:\s*none/);
    // Full titles on a phone: no clamp in the one-column card.
    expect(title).toMatch(/-webkit-line-clamp:\s*none/);
    expect(declarations(phone, "article.card.hd-card")).toMatch(/background:\s*var\(--surface\)/);
  });

  it("keeps the title at AAA contrast on the card surface (colour tokens)", () => {
    const ratio = contrast(rootToken("--text"), rootToken("--surface"));
    // #f5f5f4 on #2d2a26 is 13.1:1; 7:1 is WCAG AAA for body text.
    expect(ratio).toBeGreaterThanOrEqual(7);
    const meta = contrast(rootToken("--muted-2"), rootToken("--surface"));
    expect(meta, "source line time on the card surface").toBeGreaterThanOrEqual(4.5);
  });

  it("keeps the chips at the two top corners and draws nothing else over the picture", () => {
    // 2026-12-27 comparison shots: left-aligned chips sat on the publisher
    // logo in the middle of a Qiita picture, and a 44px fade at the foot of
    // the picture ran over the author line inside it.
    const kicker = declarations(phone, ".hd-card .hd-media .hd-kicker");
    // `.hd-kicker` spreads its two chips to the ends; the phone block must not
    // gather them on one side.
    expect(hybrid).toMatch(/\.hd-kicker\s*\{[^}]*justify-content:\s*space-between/);
    expect(phone).not.toMatch(/justify-content:\s*(?:flex-start|start|center)/);
    expect(kicker).toMatch(/margin:\s*12px 12px 0/);
    expect(kicker).toMatch(/font-size:\s*11px/);
    // No bar across the top and no gradient: the photo's `::after` is off.
    expect(declarations(phone, ".hd-photo .hd-media::after")).toMatch(/content:\s*none/);
    expect(phone).not.toMatch(/gradient\(/);
  });

  it("gives the chip lettering 4.5:1 on its plate over a white picture, for every category colour", () => {
    const alpha = Number(declarations(phone, ".hd-card .hd-kicker > span").match(/background:\s*rgba\(14, 12, 10, ([0-9.]+)\)/)![1]);
    // Worst case behind the plate: a pure white picture (the blur cannot
    // lighten it further). Plate = rgba(14, 12, 10, alpha) over #ffffff.
    const over = (channel: number): number => Math.round(channel * alpha + 255 * (1 - alpha));
    const hex = (channels: number[]): string => `#${channels.map((value) => value.toString(16).padStart(2, "0")).join("")}`;
    const plate = hex([over(14), over(12), over(10)]);
    // Lettering: `color-mix(in srgb, var(--c) 45%, #fff)` (hybrid.css).
    expect(hybrid).toMatch(/\.hd-card \.hd-media \.hd-kicker\s*\{[^}]*color:\s*color-mix\(in srgb, var\(--c, #8a847e\) 45%, #fff\)/);
    const colours = [...read("web/src/lib/category-meta.ts").matchAll(/color: "(#[0-9a-fA-F]{6})"/g)].map((match) => match[1]!);
    expect(colours.length).toBeGreaterThanOrEqual(13);
    for (const colour of [...colours, "#8a847e"]) {
      const tint = hex([1, 3, 5].map((offset) => Math.round(parseInt(colour.slice(offset, offset + 2), 16) * 0.45 + 255 * 0.55)));
      expect(contrast(tint, plate), `${colour} chip lettering on ${plate}`).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("keeps every length of the phone card on the 4px scale", () => {
    // Spacing in multiples of 4px (the picture row and the cover strip are
    // ratios of the card width and are not spacing). 1px is a hairline.
    const lengths = [...phone.matchAll(/(?:^|[;{\s])(margin(?:-[a-z]+)?|padding(?:-[a-z]+)?|gap|border-radius|--hd-band-pad-[xy]|line-height)\s*:\s*([^;}]+)/g)]
      .flatMap((match) => (match[2]!.match(/-?[0-9.]+px/g) ?? []).map((value) => ({ property: match[1]!, px: Math.abs(parseFloat(value)) })))
      .filter(({ px }) => px !== 0 && px !== 999);
    expect(lengths.length).toBeGreaterThan(10);
    expect(lengths.filter(({ px }) => px % 4 !== 0)).toEqual([
      // Pending card: the share target is pulled up beside the badge by its
      // own 44px geometry (unchanged, mobile-card-balance.spec.ts).
      { property: "margin-block", px: 30 },
    ]);
    // Inside < between: 16px text inset, 24px under a card.
    expect(declarations(phone, ".hd-card")).toMatch(/--hd-band-pad-x:\s*16px/);
    expect(declarations(phone, ".hd-card")).toMatch(/--hd-band-lh:\s*1\.5\b/);
    expect(declarations(phone, "article.card.hd-card")).toMatch(/margin-bottom:\s*24px/);
    expect(declarations(phone, "article.card.hd-card")).toMatch(/border-radius:\s*16px/);
    // No outline is drawn round the plate.
    expect(declarations(phone, "article.card.hd-card")).not.toMatch(/inset 0 0 0 1px/);
  });

  it("does not display the summary of a summarized card and keeps the pending badge", () => {
    expect(declarations(phone, '.hd-card[data-summary-state="ready"] .hd-text')).toMatch(/display:\s*none/);
    // Nothing in the phone block hides a pending card's text row or badge.
    const hidden = [...phone.matchAll(/([^{}]+)\{([^{}]*display:\s*none[^{}]*)\}/g)].map((match) => match[1]!.trim());
    expect(hidden).toEqual(['.hd-card[data-summary-state="ready"] .hd-text']);
  });

  it("hides the summary by style only: the card markup still carries both languages", () => {
    expect(card).toContain('<p class="hd-sum i18n-ja"');
    expect(card).toContain('<p class="hd-sum i18n-en"');
    expect(card).toContain('data-summary-state={hasSummary ? "ready" : "pending"}');
    // One link per card: the title link, stretched over the card in hybrid.css.
    expect(card.match(/<a\s/g) ?? []).toHaveLength(1);
    expect(hybrid).toMatch(/\.hd-card \.hd-t a::after\s*\{[^}]*position:\s*absolute;[^}]*inset:\s*0/);
  });

  it("leaves the multi-column card as it was: title band over the media, summary shown", () => {
    const outside = hybrid.replace(phone, "");
    expect(outside).toMatch(/\.hd-grid\s*\{[^}]*--hd-media-h:\s*clamp\(150px, 22cqi, 200px\)/);
    expect(outside).toMatch(/\.hd-card \.hd-t\s*\{[^}]*background:\s*rgba\(14, 12, 10, 0\.86\)/);
    expect(outside).not.toMatch(/\.hd-text\s*\{[^}]*display:\s*none/);
    expect(outside).not.toMatch(/\.hd-over\s*\{[^}]*display:\s*contents/);
  });
});
