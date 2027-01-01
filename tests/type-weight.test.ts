import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// Weight contract, from site-owner feedback on 2026-12-27 ("the lettering
// feels large / heavy everywhere"). Measured before: article titles in the
// lists were 800 in `--hd-heavy`, whose first face is a single-weight W8, and
// the stylesheets also declared 650, 720, 750, 800 and 900.
//   400  body, summaries, metadata
//   600  article titles in lists and cards, small labels
//   700  page, section and lead headings
// Nothing above 700. Titles are set in `--font-title`, a family with real
// 600 and 700 faces. The W8 face stays for decorative initials and numerals
// that are drawn behind or beside the text (listed below).
// The rendered weights are checked in tests/e2e/mobile-card-balance.spec.ts
// and tests/e2e/mobile-list-card.spec.ts.

const WEB_SRC = fileURLToPath(new URL("../web/src", import.meta.url));
const withoutComments = (text: string): string => text.replace(/\/\*[\s\S]*?\*\//g, "");

function styleSources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return styleSources(path);
    return /\.(css|astro)$/.test(entry.name) ? [path] : [];
  });
}

const sources = styleSources(WEB_SRC).map((path) => ({
  path: path.slice(WEB_SRC.length + 1),
  text: withoutComments(readFileSync(path, "utf8")),
}));
const portal = sources.find((source) => source.path === "styles/portal.css")!.text;
const hybrid = sources.find((source) => source.path === "styles/hybrid.css")!.text;

/** Decorative glyphs (category initials, digest numeral): graphics, not text to read. */
const DECORATIVE = [
  "styles/hybrid.css => font: 900 140px/1 var(--hd-heavy)",
  'styles/portal.css => font: 900 40px/1 var(--hd-heavy, "Hiragino Sans", "Noto Sans JP", sans-serif)',
  "components/DigestBoard.astro => font: 900 24px/1.1 var(--hd-heavy)",
];

describe("weight steps", () => {
  it("defines the title and heading weights and a multi-weight title family", () => {
    const root = portal.match(/:root\s*\{[^}]*--weight-title[^}]*\}/)?.[0];
    expect(root).toBeDefined();
    expect(root).toMatch(/--weight-title:\s*600;/);
    expect(root).toMatch(/--weight-heading:\s*700;/);
    const family = root!.match(/--font-title:\s*([^;]+);/)?.[1];
    expect(family).toBeDefined();
    // The single-weight W8 face ignores font-weight, so it is not in the family.
    expect(family).not.toContain("StdN");
    expect(family).toContain('"Hiragino Sans"');
  });

  it("declares no weight above 700 outside the decorative glyphs", () => {
    const heavy: string[] = [];
    for (const { path, text } of sources) {
      for (const match of text.matchAll(/font-weight:\s*(\d{3})\b|font:\s*(\d{3})\s[^;]+/g)) {
        const weight = Number(match[1] ?? match[2]);
        if (weight > 700) heavy.push(`${path} => ${match[0].trim()}`);
      }
    }
    expect(heavy.sort()).toEqual([...DECORATIVE].sort());
  });

  it("uses only the 400 / 500 / 600 / 700 steps", () => {
    const odd: string[] = [];
    for (const { path, text } of sources) {
      for (const match of text.matchAll(/font-weight:\s*(\d{3})\b/g)) {
        if (![400, 500, 600, 700, 900].includes(Number(match[1]))) odd.push(`${path} => ${match[0]}`);
      }
    }
    expect(odd).toEqual([]);
  });

  it("sets article titles in the title family at the title weight", () => {
    // Timeline card and row title (Home, digest, article hero base).
    const title = hybrid.match(/\n\.hd-t\s*\{([^}]*)\}/)?.[1];
    expect(title).toMatch(/font-family:\s*var\(--font-title\)/);
    expect(title).toMatch(/font-weight:\s*var\(--weight-title\)/);
    // Top 3 title, every width: no later rule restates a weight or the W8 face.
    const rank = [...hybrid.matchAll(/\.top-rank \.top-rank-item \.rank-title\s*\{([^}]*)\}/g)].map((match) => match[1]!);
    expect(rank.length).toBeGreaterThanOrEqual(2);
    expect(rank[0]).toMatch(/font:\s*var\(--weight-title\) 17px\/1\.38 var\(--font-title\)/);
    for (const rule of rank.slice(1)) expect(rule).not.toMatch(/font-weight|font-family|font:/);
    // List card title (category, tag, archive lists), desktop and phone row.
    expect(portal).toMatch(/\n\.card \.title\s*\{[^}]*font-weight:\s*var\(--weight-title\)/);
    expect(portal).toMatch(/\.card\.has-thumb \.title\s*\{[^}]*font-weight:\s*var\(--weight-title\)/);
  });

  it("keeps headings at the heading weight", () => {
    expect(hybrid).toMatch(/article\.featured\.hd-lead \.featured-title\s*\{[^}]*font-weight:\s*var\(--weight-heading\)/);
    expect(portal).toMatch(/\n\.banner h1\s*\{[^}]*font-weight:\s*700/);
    const article = sources.find((source) => source.path === "pages/e/[id].astro")!.text;
    expect(article).toMatch(/\.hd-ahead \.ed-title\s*\{[^}]*font-weight:\s*var\(--weight-heading\)/);
  });

  // 48px / 32px until 2027-01-02 (type scale one step smaller).
  it("dates a day group with a 40px numeral, 28px on phones, not a poster", () => {
    expect(hybrid).toMatch(/\n\.hd-day-num\s*\{[^}]*font:\s*700 40px\/1 var\(--font-title\)/);
    expect(hybrid).toMatch(/@container hd-days \(max-width: 760px\)\s*\{[^@]*\.hd-day-num\s*\{\s*font-size:\s*28px;/);
  });
});
