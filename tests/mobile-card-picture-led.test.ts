import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// Picture-led phone card, from site-owner feedback on 2026-12-26 (read on a
// phone: "the top page reads as all text; the card summary may not be needed,
// or put the title and summary inside the picture").
//
// Contract of the one-column phone card (`@container hd-days (max-width:
// 560px)` in hybrid.css):
//   - the picture is a 16:9 row of its own and the title sits under it on the
//     card surface, so nothing but the two kicker chips is printed on a picture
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

  it("gives the picture a 16:9 row of its own and puts the title in the row under it", () => {
    expect(declarations(phone, ".hd-grid")).toMatch(/--hd-media-h:\s*clamp\(160px,\s*56\.25cqi,\s*300px\)/);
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
