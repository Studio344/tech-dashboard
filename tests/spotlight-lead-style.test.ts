import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { CATEGORY_META } from "../web/src/lib/category-meta.ts";

// Style contracts of the home Spotlight lead (`article.featured.hd-lead`,
// hybrid.css), from reader feedback on 2026-12-26: the title is never
// underlined, and on phones the colour panel is a rounded sheet over the
// photo instead of a flat block beside a ruled photo column. These run
// without a browser; tests/e2e/spotlight-lead-style.spec.ts checks the
// rendered result.

const read = (path: string): string =>
  readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

interface Rule {
  /** Enclosing at-rules, outermost first, e.g. "@media (max-width: 720px)". */
  at: string[];
  selector: string;
  body: string;
}

/** Flat list of the style rules in a stylesheet, with their at-rule context. */
function parseRules(css: string): Rule[] {
  const source = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const rules: Rule[] = [];
  const walk = (start: number, end: number, at: string[]): void => {
    let cursor = start;
    while (cursor < end) {
      const open = source.indexOf("{", cursor);
      if (open === -1 || open >= end) return;
      let depth = 1;
      let close = open + 1;
      while (depth > 0) {
        if (close >= end) throw new Error("unbalanced braces in stylesheet");
        if (source[close] === "{") depth += 1;
        if (source[close] === "}") depth -= 1;
        close += 1;
      }
      const prelude = source.slice(cursor, open).trim().replace(/\s+/g, " ");
      const inner: [number, number] = [open + 1, close - 1];
      if (prelude.startsWith("@")) {
        if (/^@(media|container|supports)\b/.test(prelude)) walk(inner[0], inner[1], [...at, prelude]);
      } else {
        rules.push({ at, selector: prelude, body: source.slice(inner[0], inner[1]).trim() });
      }
      cursor = close;
    }
  };
  walk(0, source.length, []);
  return rules;
}

function declaration(rule: Rule, property: string): string | undefined {
  const match = rule.body.match(new RegExp(`(?:^|;)\\s*${property}\\s*:\\s*([^;]+)`));
  return match?.[1].trim().replace(/\s+/g, " ");
}

type Rgb = [number, number, number];

function hex(value: string): Rgb {
  const digits = value.replace("#", "");
  const full = digits.length === 3 ? [...digits].map((d) => d + d).join("") : digits;
  if (!/^[0-9a-f]{6}$/i.test(full)) throw new Error(`not a hex colour: ${value}`);
  return [0, 2, 4].map((i) => parseInt(full.slice(i, i + 2), 16)) as Rgb;
}

/** `color-mix(in srgb, a p%, b)`. */
function mix(a: Rgb, percent: number, b: Rgb): Rgb {
  return a.map((channel, i) => (channel * percent + b[i] * (100 - percent)) / 100) as Rgb;
}

function luminance(colour: Rgb): number {
  const [r, g, b] = colour.map((channel) => {
    const s = channel / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a: Rgb, b: Rgb): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

const hybrid = read("web/src/styles/hybrid.css");
const portal = read("web/src/styles/portal.css");
const rules = parseRules(hybrid);
const PHONE = "@media (max-width: 720px)";
const POINTER = "@media (hover: hover)";
const LEAD = "article.featured.hd-lead";

function token(css: string, name: string): string {
  const match = css.match(new RegExp(`${name}\\s*:\\s*(#[0-9a-fA-F]{3,6})\\s*;`));
  if (!match) throw new Error(`${name} is not a hex token`);
  return match[1];
}

function phoneRule(selector: string): Rule {
  const found = rules.filter((rule) => rule.selector === selector && rule.at.length === 1 && rule.at[0] === PHONE);
  expect(found, `${selector} inside ${PHONE}`).toHaveLength(1);
  return found[0];
}

/** Stops of a gradient written as `color-mix(in srgb, var(--c, …) P%, OTHER)` or `var(--c, …)`. */
function gradientStops(rule: Rule, categoryColour: Rgb, other: (name: string) => Rgb): Rgb[] {
  const image = declaration(rule, "background-image");
  expect(image, `${rule.selector} background-image`).toBeDefined();
  expect(image!, "every stop is opaque").not.toMatch(/transparent|rgba\(|hsla\(|\/\s*[0-9.]+%?\s*\)/);
  const stops: Rgb[] = [];
  const pattern = /color-mix\(in srgb, var\(--c, #[0-9a-f]{6}\) (\d+)%, ([^)]+\)?)\)|var\(--c, #[0-9a-f]{6}\)(?= \d+%)/g;
  for (const match of image!.matchAll(pattern)) {
    stops.push(match[1] ? mix(categoryColour, Number(match[1]), other(match[2].trim())) : categoryColour);
  }
  return stops;
}

describe("Spotlight lead title: no underline", () => {
  it("has no rule that underlines the lead title, in any state or width", () => {
    const titleRules = rules.filter((rule) => rule.selector.includes(".featured-title"));
    expect(titleRules.length).toBeGreaterThan(0);
    for (const rule of titleRules) {
      expect(rule.body, `${rule.at.join(" ")} ${rule.selector}`).not.toMatch(/underline/);
    }
    for (const rule of parseRules(portal).filter((r) => r.selector.includes(".featured-title"))) {
      expect(rule.body, `portal.css ${rule.selector}`).not.toMatch(/underline/);
    }
  });

  it("sets text-decoration: none for every link state of the lead title", () => {
    const rule = rules.find((r) => r.at.length === 0 && r.selector.startsWith(`${LEAD} .featured-title a,`));
    expect(rule, "state rule for the lead title link").toBeDefined();
    expect(declaration(rule!, "text-decoration")).toBe("none");
    for (const state of [":hover", ":focus", ":focus-visible", ":active", ":visited"]) {
      expect(rule!.selector).toContain(state);
    }
  });

  it("keeps a keyboard focus ring on the lead that is not an underline", () => {
    const ring = rules.find((r) => r.selector === `${LEAD}:has(.featured-title a:focus-visible)`);
    expect(ring, "focus ring rule").toBeDefined();
    expect(declaration(ring!, "outline")).toBe("3px solid var(--focus-ring)");
    expect(contrast(hex(token(portal, "--focus-ring")), hex(token(portal, "--bg")))).toBeGreaterThanOrEqual(3);
  });

  it("shows hover on the lead itself, for pointer devices only", () => {
    const hover = rules.filter((r) => r.selector.startsWith(`${LEAD}[data-lead-clickable]:hover`));
    expect(hover.length).toBeGreaterThan(0);
    for (const rule of hover) {
      const reducedMotion = rule.at.some((at) => at.includes("prefers-reduced-motion"));
      expect(reducedMotion || rule.at.includes(POINTER), `${rule.selector} is gated by ${POINTER}`).toBe(true);
    }
  });
});

describe("title underlines of the other panels are pointer-only", () => {
  // On a touch screen :hover stays on the last tapped element, so a hover
  // underline outside `(hover: hover)` is left on the title after a tap.
  it("gates every hover underline in hybrid.css behind (hover: hover)", () => {
    const hoverUnderlines = rules.filter((rule) => /:hover/.test(rule.selector) && /underline/.test(rule.body));
    expect(hoverUnderlines.map((rule) => rule.selector).sort()).toEqual([
      ".hd-t a:hover",
      ".top-rank .top-rank-item .rank-content-link:hover .rank-title",
    ]);
    for (const rule of hoverUnderlines) {
      expect(rule.at, rule.selector).toEqual([POINTER]);
    }
  });
});

describe("Spotlight lead on phones: rounded sheet over the photo", () => {
  it("rounds the lead and gives it the phone plate shadow", () => {
    const lead = phoneRule(LEAD);
    expect(declaration(lead, "border-radius")).toBe("16px");
    expect(declaration(lead, "--hd-lead-sheet-r")).toBe("22px");
    expect(declaration(lead, "box-shadow")).toBe("var(--hd-lead-shadow)");
  });

  it("replaces the ruled photo edge with the panel's curved edge", () => {
    const thumb = phoneRule(`${LEAD}.hd-lead-photo .featured-thumb`);
    expect(declaration(thumb, "border-right")).toBe("0");
    const sheet = phoneRule(`${LEAD}.hd-lead-photo .featured-body`);
    expect(declaration(sheet, "border-radius")).toBe("var(--hd-lead-sheet-r) 0 0 var(--hd-lead-sheet-r)");
    // The picture, not its box, runs under the sheet's corners by the radius.
    expect(declaration(thumb, "overflow")).toBe("visible");
    expect(declaration(phoneRule(`${LEAD}.hd-lead-photo .featured-thumb img`), "width"))
      .toBe("calc(100% + var(--hd-lead-sheet-r))");
  });

  it("leaves the phone lead's boxes to portal.css (compact photo column, panel beside it)", () => {
    // The padding of the <img> sets where the drawing stands inside its box, not the box.
    const phoneLeadRules = rules.filter((rule) =>
      rule.at.includes(PHONE) && rule.selector.startsWith(LEAD) && !rule.selector.endsWith(" img"));
    expect(phoneLeadRules.length).toBeGreaterThan(0);
    for (const rule of phoneLeadRules) {
      expect(rule.body, rule.selector).not.toMatch(/(?:^|;)\s*(?:grid-template-columns|margin[a-z-]*|padding[a-z-]*|min-height|height)\s*:/);
    }
    expect(portal).toContain("grid-template-columns: clamp(88px, 26vw, 104px) minmax(0, 1fr);");
  });

  it("applies the streamlined shapes to phones only", () => {
    const streamlined = rules.filter((rule) => /--hd-lead-sheet-r/.test(rule.body));
    expect(streamlined.length).toBeGreaterThan(0);
    for (const rule of streamlined) expect(rule.at, rule.selector).toEqual([PHONE]);
    const gradients = rules.filter((rule) => rule.selector.startsWith(LEAD) && /background-image/.test(rule.body));
    expect(gradients).toHaveLength(2);
    for (const rule of gradients) expect(rule.at, rule.selector).toEqual([PHONE]);
  });

  it("keeps panel text at 4.5:1 or better on every gradient stop, for every category colour", () => {
    const ink = hex(token(hybrid, "--hd-ink-on-color"));
    const text = hex(token(portal, "--text"));
    const other = (name: string): Rgb => {
      if (name === "var(--hd-ink-on-color)") return ink;
      return hex(name);
    };
    const tinted = phoneRule(`${LEAD} .featured-body.hd-cover-art`);
    const solid = phoneRule(`${LEAD} .featured-body.hd-cover-art.hd-hi`);
    const measured: { category: string; panel: string; ratio: number }[] = [];
    for (const category of CATEGORY_META) {
      const colour = hex(category.color);
      const tintedStops = gradientStops(tinted, colour, other);
      const solidStops = gradientStops(solid, colour, other);
      expect(tintedStops, "tinted panel stops").toHaveLength(3);
      expect(solidStops, "importance-3 panel stops").toHaveLength(3);
      for (const stop of tintedStops) {
        measured.push({ category: category.slug, panel: "tinted", ratio: contrast(text, stop) });
      }
      for (const stop of solidStops) {
        measured.push({ category: category.slug, panel: "solid", ratio: contrast(ink, stop) });
      }
    }
    for (const entry of measured) {
      expect(entry.ratio, `${entry.category} ${entry.panel}`).toBeGreaterThanOrEqual(4.5);
    }
  });
});
