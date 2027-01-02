import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { CATEGORY_META } from "../web/src/lib/category-meta.ts";
import { HERO_ART_CATEGORIES, cardArt, heroArt, heroArtMotifCount, shareArt } from "../web/src/lib/hero-art.ts";

const ID = "8b2915e88d690d05";
const IDS = Array.from({ length: 240 }, (_, i) => `article-${i}`);

describe("heroArt: the drawing that opens every article", () => {
  it("has a drawing of its own for every category", () => {
    expect(CATEGORY_META.map((category) => category.slug).filter((slug) => !HERO_ART_CATEGORIES.includes(slug)))
      .toEqual([]);
  });

  it("is the same on every build, and differs between articles and categories", () => {
    expect(heroArt("claude", "#fbbf24", ID)).toBe(heroArt("claude", "#fbbf24", ID));
    expect(heroArt("claude", "#fbbf24", ID)).not.toBe(heroArt("claude", "#fbbf24", "fe0cc6e0d6e15ccf"));
    expect(heroArt("claude", "#fbbf24", ID)).not.toBe(heroArt("mcp", "#fbbf24", ID));
  });

  it("draws only flat shapes: no text, link, script or outside picture, and no broken number", () => {
    for (const category of CATEGORY_META) for (const id of IDS) {
      const svg = heroArt(category.slug, category.color, id);
      expect(svg, category.slug).toMatch(/^<svg [^>]*aria-hidden="true"[^>]*>(?:<(?:rect|circle|ellipse|path) [^<>]*\/>|<g transform="[^"<>]*">|<\/g>)+<\/svg>$/);
      expect(svg, category.slug).not.toMatch(/NaN|undefined|Infinity|href|url\(/);
      expect(svg.length, `${category.slug}: page weight`).toBeLessThan(5000);
    }
  });

  // Site owner, 2027-01-02: own drawings for every article, and more of them,
  // so that the articles of one category do not all look the same.
  it("varies the motif, the colouring and the composition within a category", () => {
    for (const { slug, color } of CATEGORY_META) {
      const svgs = IDS.map((id) => heroArt(slug, color, id));
      expect(new Set(svgs).size, `${slug}: every article differs`).toBe(IDS.length);
      expect(heroArtMotifCount(slug), `${slug}: motifs`).toBeGreaterThanOrEqual(4);
      const grounds = new Set(svgs.map((svg) => svg.match(/fill="(#[0-9a-f]{6})"/)?.[1]));
      expect(grounds.size, `${slug}: grounds`).toBeGreaterThanOrEqual(10);
      const places = svgs.map((svg) => svg.match(/scale\((-?)([\d.]+)/)!);
      expect(new Set(places.map((place) => place[2])).size, `${slug}: sizes`).toBe(3);
    }
  });

  it("falls back to the neutral drawing for an unknown category and refuses a broken colour", () => {
    expect(heroArt("no-such-lane", "#8a847e", ID)).toBe(heroArt("gemini", "#8a847e", ID));
    expect(heroArt("constructor", "#8a847e", ID)).toBe(heroArt("gemini", "#8a847e", ID));
    expect(() => heroArt("claude", "red", ID)).toThrow(/#rrggbb/);
  });
});

describe("the same drawing on cards and shared links", () => {
  const shapes = (svg: string) => svg.replaceAll("'", '"').match(/translate\(-600 -315\)">(.*)<\/g><\/svg>$/)![1];

  it("shows the shapes and the ground of the article's opening on its card", () => {
    for (const { slug, color } of CATEGORY_META) for (const id of IDS.slice(0, 40)) {
      const uri = cardArt(slug, color, id);
      // Safe inside src="…": nothing to escape, no second URL, no outside picture.
      expect(uri, slug).toMatch(/^data:image\/svg\+xml,%3Csvg xmlns='http:\/\/www\.w3\.org\/2000\/svg'[^"<>#]*$/);
      const card = decodeURIComponent(uri.slice("data:image/svg+xml,".length));
      const opening = heroArt(slug, color, id);
      expect(shapes(card), slug).toBe(shapes(opening));
      expect(card).toContain(`style='background:${opening.match(/fill="(#[0-9a-f]{6})"/)![1]}'`);
      expect(uri.length, `${slug}: page weight`).toBeLessThan(6000);
    }
  });

  it("gives articles with the same motif, colours and side one file, so the number of files has a ceiling", () => {
    const files = new Map<string, string>();
    for (const { slug, color } of CATEGORY_META) for (let i = 0; i < 2000; i += 1) {
      const { key, svg } = shareArt(slug, color, `article-${i}`);
      expect(key).toMatch(/^[a-z-]+-[0-9a-f]{6}-\d{3}m?$/);
      expect(files.get(key) ?? svg, key).toBe(svg);
      files.set(key, svg);
    }
    const motifs = CATEGORY_META.reduce((sum, { slug }) => sum + heroArtMotifCount(slug), 0);
    expect(files.size).toBeLessThanOrEqual(motifs * 24);
    for (const svg of files.values()) {
      expect(svg).toMatch(/^<svg xmlns="[^"]+" width="1200" height="630" viewBox="0 0 1200 630">/);
      expect(svg).not.toMatch(/NaN|undefined|Infinity|href|url\(|<text/);
    }
  });
});

// WCAG relative luminance.
function luminance(rgb: readonly number[]): number {
  const [r, g, b] = rgb.map((value) => {
    const c = value / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

describe("labels over the picture", () => {
  it("keep 4.5:1 in every lane colour, also over a white picture", () => {
    const page = readFileSync("web/src/pages/e/[id].astro", "utf8");
    const number = (pattern: RegExp) => {
      const value = page.match(pattern)?.[1];
      expect(value, String(pattern)).toBeDefined();
      return Number(value);
    };
    const tint = number(/\.hd-ahead \.hd-kicker \{[^}]*color-mix\(in srgb, var\(--c\) (\d+)%, #fff\)/) / 100;
    // The shade where the text begins: under the labels' top edge on a phone
    // (56px, the panel's top padding) and at the text column's end elsewhere.
    expect(page).toContain("padding: 56px var(--hero-pad-x) var(--hero-pad-y);");
    const shades = [
      number(/rgb\(var\(--hero-ink\) \/ ([\d.]+)\) 56px/),
      number(/rgb\(var\(--hero-ink\) \/ ([\d.]+)\) var\(--hero-text\)/),
    ];
    for (const alpha of shades) {
      const shade = luminance([12, 11, 10].map((value) => value * alpha + 255 * (1 - alpha)));
      for (const { slug, color } of CATEGORY_META) {
        const label = [1, 3, 5].map((at) => Number.parseInt(color.slice(at, at + 2), 16) * tint + 255 * (1 - tint));
        expect((luminance(label) + 0.05) / (shade + 0.05), `${slug} on ${alpha}`).toBeGreaterThanOrEqual(4.5);
      }
      // --muted (#b8b2ac): the quietest text in the column.
      expect((luminance([184, 178, 172]) + 0.05) / (shade + 0.05), `muted on ${alpha}`).toBeGreaterThanOrEqual(4.5);
    }
  });
});
