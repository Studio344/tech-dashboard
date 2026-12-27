import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// Picture-led phone card for the category, tag and archive lists (EntryCard),
// the follow-up to the Home card of tests/mobile-card-picture-led.test.ts
// (site-owner feedback on 2026-12-26: "the top page reads as all text; the
// card summary may not be needed", then "review the other places too").
//
// Contract of the one-column phone EntryCard (`@media (max-width: 592px)` in
// portal.css, the viewport where Home's card column reaches its 560px
// container threshold):
//   - the picture is a full-bleed 1.905:1 row and the title sits under it
//     (16:9 until 2026-12-27; a 1200x630 og:image shows whole at 1.905:1, the
//     reasons are in tests/mobile-card-picture-led.test.ts)
//   - 2026-12-27 refinement: nothing is drawn over a picture, the plate has
//     no drawn outline, and every length of the card is on the 4px scale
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

const PHONE_QUERY = "@media (max-width: 592px)";

/** Body of every top-level `@media (max-width: 592px)` block in portal.css. */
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

describe("picture-led phone list card (EntryCard)", () => {
  const blocks = phoneBlocks();

  it("has one phone block, and it changes at the width where the Home card does", () => {
    expect(blocks).toHaveLength(1);
    // Home: `@container hd-days (max-width: 560px)`; the card column is the
    // viewport minus the 16px page padding on each side.
    expect(hybrid).toContain("@container hd-days (max-width: 560px)");
    expect(560 + 16 * 2).toBe(592);
  });

  const phone = blocks[0]!;

  it("gives the picture a full-bleed 1.905:1 row with the same height rule as the Home card", () => {
    const plate = declarations(phone, ".card.has-thumb");
    expect(plate).toMatch(/container-type:\s*inline-size/);
    expect(plate).toMatch(/padding:\s*0/);
    expect(plate).toMatch(/border:\s*0/);
    const picture = declarations(phone, ".card.has-thumb .card-thumb");
    expect(picture).toMatch(/display:\s*grid/);
    expect(picture).toMatch(/width:\s*100%/);
    expect(picture).toMatch(/height:\s*clamp\(144px,\s*52\.5cqi,\s*300px\)/);
    expect(hybrid).toMatch(/--hd-media-h:\s*clamp\(144px,\s*52\.5cqi,\s*300px\)/);
    expect(declarations(phone, ".card.has-thumb .card-thumb img")).toMatch(/object-fit:\s*cover/);
    // Nothing is drawn over a picture (2026-12-27: the 4px colour bar is
    // gone and no gradient is added; a 44px fade ran over the author line
    // inside Qiita pictures in the comparison shots).
    expect(phone).not.toMatch(/\.card-thumb\.has-image::after/);
    expect(phone).not.toMatch(/gradient\(/);
  });

  it("keeps every length of the phone list card on the 4px scale, like the Home card", () => {
    const lengths = [...phone.matchAll(/(?:^|[;{\s])(margin(?:-[a-z]+)?|padding(?:-[a-z]+)?|gap|border-radius|inset-block|line-height)\s*:\s*([^;}]+)/g)]
      .flatMap((match) => (match[2]!.match(/-?[0-9.]+px/g) ?? []).map((value) => ({ property: match[1]!, px: Math.abs(parseFloat(value)) })))
      .filter(({ px }) => px !== 0);
    expect(lengths.length).toBeGreaterThan(8);
    expect(lengths.filter(({ px }) => px % 4 !== 0)).toEqual([
      // Share target: 46px hit area around a 28px pill (see the share test
      // below); the meta row's 6px row gap between wrapped badge lines.
      { property: "gap", px: 6 },
      { property: "margin-block", px: 9 },
      { property: "inset-block", px: 9 },
    ]);
    const plate = declarations(phone, ".card.has-thumb");
    expect(plate).toMatch(/border-radius:\s*16px/);
    expect(plate).toMatch(/margin-bottom:\s*24px/);
    expect(plate).not.toMatch(/inset 0 0 0 1px/);
    // The same plate as the Home card.
    const home = hybrid.match(/article\.card\.hd-card,\s*article\.card\.hd-card:hover\s*\{([^}]*)\}/)![1]!;
    for (const property of ["border-radius", "margin-bottom"]) {
      const value = (css: string): string => css.match(new RegExp(`${property}:\\s*([^;]+)`))![1]!.trim();
      expect(value(plate), property).toBe(value(home));
    }
    expect(declarations(phone, ".card.has-thumb .card-body")).toMatch(/padding:\s*16px 16px 16px/);
    // 11px is the smallest lettering on the card (badges 9.5-9.8px, tags 10px before).
    expect(declarations(phone, ".card.has-thumb .badge")).toMatch(/font-size:\s*11px/);
    expect(declarations(phone, ".card.has-thumb .tag-chip")).toMatch(/font-size:\s*11px/);
  });

  it("shows a category-colour line, not a decoration block, for a card without a picture", () => {
    const line = declarations(phone, ".card.has-thumb .card-thumb.fallback");
    expect(line).toMatch(/height:\s*4px/);
    expect(line).toMatch(/background:\s*var\(--cat-color/);
    expect(declarations(phone, ".card.has-thumb .card-thumb.fallback svg")).toMatch(/display:\s*none/);
    // A picture that failed to load keeps the picture row: nothing in the
    // phone block resizes or hides `.failed`.
    expect(phone).not.toMatch(/\.failed/);
  });

  it("puts the full title first under the picture on the opaque card surface", () => {
    const title = declarations(phone, ".card.has-thumb .title");
    expect(title).toMatch(/order:\s*-1/);
    expect(title).toMatch(/font-size:\s*16px/);
    // 1.5 (1.45 until 2026-12-27): a 24px line, on the 4px scale.
    expect(title).toMatch(/line-height:\s*1\.5;/);
    expect(declarations(phone, ".card.has-thumb")).toMatch(/background:\s*var\(--surface\)/);
    // The phone title is not clamped (the <=720px rule, unchanged).
    expect(portal).toMatch(/\.card \.title a\s*\{[^}]*-webkit-line-clamp:\s*unset/);
    expect(phone).not.toMatch(/line-clamp/);
  });

  it("keeps the title at AAA contrast on the card surface (colour tokens)", () => {
    // `.card .title a` is var(--text); the phone plate is var(--surface).
    expect(portal).toMatch(/\.card \.title a\s*\{[^}]*color:\s*var\(--text\)/);
    expect(contrast(rootToken("--text"), rootToken("--surface"))).toBeGreaterThanOrEqual(7);
    expect(contrast(rootToken("--muted-2"), rootToken("--surface")), "meta row on the card surface")
      .toBeGreaterThanOrEqual(4.5);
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
      ".card.has-thumb .card-thumb.has-image::before",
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
    // Outside the phone block the timeline share control is as it was.
    const base = portal.replace(phone, "")
      .match(/\.article-share\[data-share-variant="card"\]\s*\{([^}]*)\}/)![1]!;
    expect(px(base, "min-block-size")).toBe(44);
    expect(px(base, "margin-block")).toBe(-8);
  });

  it("leaves the card outside the phone block as it was", () => {
    const outside = portal.replace(phone, "");
    // 593-720px: text-first, no picture. From 721px: 118px thumbnail.
    expect(outside).toMatch(/@media \(max-width: 720px\)\s*\{[\s\S]*?\.card-thumb\s*\{\s*display:\s*none;\s*\}/);
    expect(outside).toMatch(/\.card\.has-thumb\s*\{[^}]*grid-template-columns:\s*minmax\(0, 1fr\) 118px/);
    expect(outside).toMatch(/\.card-thumb img\s*\{[^}]*object-fit:\s*contain/);
    expect(outside).not.toMatch(/\.summary-stack\s*\{[^}]*display:\s*none/);
    expect(outside).not.toMatch(/\.card-insight\s*\{[^}]*display:\s*none/);
    expect(outside).not.toMatch(/\.card \.url\s*\{[^}]*display:\s*none/);
  });
});
