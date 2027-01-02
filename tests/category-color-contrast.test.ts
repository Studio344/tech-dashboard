import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { CATEGORY_META } from "../web/src/lib/category-meta.ts";

// Category colour on the phone list rows, from site-owner feedback on
// 2026-12-27 ("the article lists should show more of the category colour").
// Every phone row (Home timeline, category, tag, archive and arXiv lists)
// opens with a category line: an 8px dot and the label, both in the category
// colour itself. Before, the Home label was a 45% tint of the colour (nearer
// white than the colour) and the other lists named the category in a pill
// under the title.
// The colour is used as lettering, so every category colour has to reach
// WCAG 1.4.3 (4.5:1) on the page background, and 3:1 (1.4.11) as the dot.

const read = (path: string): string =>
  readFileSync(new URL(`../${path}`, import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");

const portal = read("web/src/styles/portal.css");
const hybrid = read("web/src/styles/hybrid.css");
const card = readFileSync(new URL("../web/src/components/EntryCard.astro", import.meta.url), "utf8");

const FALLBACK = "#8a847e";

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((offset) => {
    const channel = parseInt(hex.slice(offset, offset + 2), 16) / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a: string, b: string): number {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (light + 0.05) / (dark + 0.05);
}

const pageBackground = portal.match(/:root\s*\{[^}]*--bg:\s*(#[0-9a-fA-F]{6});/)?.[1];

describe("category colours as lettering", () => {
  it("covers all 13 categories with distinct 6-digit colours", () => {
    expect(CATEGORY_META).toHaveLength(13);
    for (const meta of CATEGORY_META) expect(meta.color, meta.slug).toMatch(/^#[0-9a-f]{6}$/);
    expect(new Set(CATEGORY_META.map((meta) => meta.color)).size).toBe(13);
  });

  it("reads the page background from the stylesheet", () => {
    expect(pageBackground).toBe("#1c1a17");
  });

  for (const { slug, color } of [...CATEGORY_META, { slug: "(fallback)", color: FALLBACK }]) {
    it(`${slug} ${color} is 4.5:1 or better on the page background`, () => {
      expect(contrast(color, pageBackground!)).toBeGreaterThanOrEqual(4.5);
    });
  }
});

// Article body accents of 2027-01-02 (e/[id].astro): the section number of a
// heading (13px bold, small text: 4.5:1) and the drop cap (46px and more, large
// text: 3:1) are set in the category colour. Above 720px the body sits on the
// article card (--surface), which is lighter than the page background.
describe("category colours as article body accents", () => {
  const surface = portal.match(/:root\s*\{[^}]*--surface:\s*(#[0-9a-fA-F]{6});/)?.[1];
  const page = readFileSync(new URL("../web/src/pages/e/[id].astro", import.meta.url), "utf8");

  it("reads the article card background from the stylesheet", () => {
    expect(surface).toBe("#2d2a26");
  });

  it("sets the section number and the drop cap in the category colour", () => {
    expect(page).toMatch(/\.ed-sec-h::before\s*\{[^}]*color:\s*var\(--cat-color\)/);
    expect(page).toMatch(/\.ed-body-prose p\[data-dropcap\]::first-letter\s*\{[^}]*color:\s*var\(--cat-color\)/);
  });

  for (const { slug, color } of CATEGORY_META) {
    it(`${slug} ${color} is 4.5:1 or better on the article card`, () => {
      expect(contrast(color, surface!)).toBeGreaterThanOrEqual(4.5);
    });
  }

  it("keeps the fallback colour legible as a drop cap on the article card", () => {
    expect(contrast(FALLBACK, surface!)).toBeGreaterThanOrEqual(3);
  });
});

// --muted-2 is the quietest text tone (dates, counts, source types, notes). At
// #9f9993 it measured 4.51:1 on --surface-2, 0.01 above the WCAG 1.4.3 floor;
// since 2026-12-29 it is #a8a29c (5.03:1 there). It must stay the darkest of
// the four text tones, so the order of the tones is fixed here as well.
describe("muted text tones", () => {
  const token = (name: string): string => {
    const value = portal.match(new RegExp(`:root\\s*\\{[^}]*${name}:\\s*(#[0-9a-fA-F]{6});`))?.[1];
    if (!value) throw new Error(`${name} is not a six-digit hex colour in :root`);
    return value;
  };
  const muted2 = token("--muted-2");

  it("--muted-2 is #a8a29c", () => {
    expect(muted2).toBe("#a8a29c");
  });

  it.each([
    ["--bg", 6.87],
    ["--bg-2", 6.26],
    ["--surface", 5.65],
    ["--surface-2", 5.03],
  ])("--muted-2 on %s measures %f:1, above 4.5:1", (background, measured) => {
    const ratio = contrast(muted2, token(background));
    expect(ratio).toBeGreaterThanOrEqual(4.5);
    expect(Math.round(ratio * 100) / 100).toBe(measured);
  });

  it("keeps the order of the text tones: text > text-2 > muted > muted-2", () => {
    const tones = ["--text", "--text-2", "--muted", "--muted-2"].map((name) => luminance(token(name)));
    expect([...tones].sort((a, b) => b - a)).toEqual(tones);
    expect(new Set(tones).size).toBe(4);
    // The step between the two muted tones stays visible (1.34 before, 1.20 now).
    expect(contrast(token("--muted"), muted2)).toBeGreaterThanOrEqual(1.2);
    expect(contrast(token("--muted"), token("--surface-2"))).toBeGreaterThan(contrast(muted2, token("--surface-2")));
  });
});

describe("category line of the phone list rows", () => {
  // The phone row blocks (<=720px since 2026-12-28), found by their first rule:
  // both stylesheets have other `@media (max-width: 720px)` blocks.
  const homeStart = hybrid.indexOf("@media (max-width: 720px) {\n  .hd-grid { --hd-cols: 1; }");
  const homePhone = hybrid.slice(homeStart);
  const listStart = portal.indexOf("@media (max-width: 720px) {\n  .card.has-thumb,\n  .card.has-thumb:hover,");

  it("finds both phone row blocks", () => {
    expect(homeStart).toBeGreaterThan(0);
    expect(listStart).toBeGreaterThan(0);
  });
  const listPhone = portal.slice(listStart, portal.indexOf("@media (min-width: 761px) and (max-height: 820px)", listStart));

  it("Home row: the label is the category colour, led by an 8px dot of it", () => {
    const label = homePhone.match(/\.hd-card \.hd-kicker > span:first-child\s*\{([^}]*)\}/)?.[1];
    expect(label).toMatch(/color:\s*var\(--c, #8a847e\)/);
    const dot = homePhone.match(/\.hd-card \.hd-kicker > span:first-child::before\s*\{([^}]*)\}/)?.[1];
    expect(dot).toMatch(/width:\s*8px/);
    expect(dot).toMatch(/height:\s*8px/);
    expect(dot).toMatch(/border-radius:\s*50%/);
    expect(dot).toMatch(/background:\s*currentColor/);
    // The source type beside it stays in the muted tone.
    expect(homePhone).toMatch(/\.hd-card \.hd-kicker > span \+ span\s*\{\s*color:\s*var\(--muted-2\)/);
  });

  it("category, tag and archive rows: the same line above the title", () => {
    expect(listStart).toBeGreaterThan(0);
    const line = listPhone.match(/\.card\.has-thumb \.card-kicker\s*\{([^}]*)\}/)?.[1];
    expect(line).toMatch(/grid-area:\s*1 \/ 1/);
    expect(line).toMatch(/color:\s*var\(--cat-color, #8a847e\)/);
    expect(line).toMatch(/font-size:\s*12px/);
    expect(line).toMatch(/line-height:\s*16px/);
    const dot = listPhone.match(/\.card\.has-thumb \.card-kicker::before\s*\{([^}]*)\}/)?.[1];
    expect(dot).toMatch(/width:\s*8px/);
    expect(dot).toMatch(/height:\s*8px/);
    expect(dot).toMatch(/background:\s*currentColor/);
    // The title follows it and the picture spans both rows, so the title
    // line keeps the full width beside the picture.
    expect(listPhone).toMatch(/\.card\.has-thumb \.title\s*\{[^}]*grid-area:\s*2 \/ 1/);
    expect(listPhone).toMatch(/\.card\.has-thumb \.card-thumb\s*\{[^}]*grid-area:\s*1 \/ 2 \/ 3 \/ 3/);
    expect(listPhone).toMatch(/\.card\.has-thumb\s*\{\s*grid-template-rows:\s*max-content 1fr;/);
  });

  it("Home row: no lettering under 12px", () => {
    // The phone container block ends where the Top 3 rules start.
    const end = homePhone.indexOf("\n.top-rank {");
    expect(end).toBeGreaterThan(0);
    const sizes = [...homePhone.slice(0, end).matchAll(/font-size:\s*([0-9.]+)px/g)].map((match) => Number(match[1]));
    expect(sizes.length).toBeGreaterThan(3);
    expect(Math.min(...sizes)).toBe(12);
    expect(homePhone).toMatch(/\.hd-card \.hd-foot \.article-share\[data-share-variant="card"\]\s*\{\s*font-size:\s*12px;/);
  });

  it("names the category once at every width", () => {
    // Phone: the line is shown and the pill of the meta row is not.
    expect(listPhone).toMatch(/\.card\.has-thumb \.meta > \.badge\.cat\s*\{\s*display:\s*none;/);
    // From 721px: the pill is shown and the line is not.
    expect(portal.slice(0, listStart)).toMatch(/\n\.card-kicker\s*\{\s*display:\s*none;/);
    expect(card).toContain('<p class="card-kicker" data-category={entry.category} data-pagefind-ignore>{catShortLabel}</p>');
    expect(card.indexOf('class="card-kicker"')).toBeLessThan(card.indexOf('<h3 class="title">'));
  });
});
