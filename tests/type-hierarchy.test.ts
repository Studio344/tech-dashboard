import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// Type scale contract, from reader feedback on 2026-12-26 ("article titles
// are larger than the banner at the top of the site"). On every page and at
// every width the sizes run
//   banner / page title  >  section heading  >  article title  >  summary  >  meta
// The levels above the article title are tokens in portal.css; this file
// checks the tokens and that the headings use them (a hard-coded size in a
// later rule is how the order broke before). The rendered order is checked in
// tests/e2e/type-hierarchy.spec.ts.

const read = (path: string): string =>
  readFileSync(new URL(`../${path}`, import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");

const portal = read("web/src/styles/portal.css");
const hybrid = read("web/src/styles/hybrid.css");
const digest = read("web/src/components/DigestBoard.astro");

const TOKENS = ["--type-banner", "--type-page-title", "--type-section", "--type-lead-title"] as const;
type Scale = Record<(typeof TOKENS)[number], number>;

function scaleFrom(block: string, label: string): Scale {
  const scale = {} as Scale;
  for (const token of TOKENS) {
    const match = block.match(new RegExp(`${token}:\\s*([0-9.]+)px`));
    if (!match) throw new Error(`${label}: ${token} is not defined in px`);
    scale[token] = Number(match[1]);
  }
  return scale;
}

function tokenBlocks(): { desktop: Scale; phone: Scale } {
  const desktop = portal.match(/:root\s*\{[^}]*--type-banner[^}]*\}/);
  const phone = portal.match(/@media \(max-width: 720px\)\s*\{\s*:root\s*\{[^}]*--type-banner[^}]*\}/);
  if (!desktop || !phone) throw new Error("type scale tokens are missing from portal.css");
  return { desktop: scaleFrom(desktop[0], "desktop"), phone: scaleFrom(phone[0], "phone") };
}

/** Every `font-size` declared for a selector that matches, with its rule. */
function fontSizes(css: string, selector: RegExp): string[] {
  const found: string[] = [];
  for (const match of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const selectors = match[1]!.trim();
    if (!selector.test(selectors)) continue;
    const size = match[2]!.match(/(?:^|;|\s)font(?:-size)?:\s*([^;]+)/);
    if (size && /font-size|\bfont:/.test(match[2]!)) found.push(`${selectors} => ${size[1]!.trim()}`);
  }
  return found;
}

// Article titles whose size is fixed by other contracts
// (tests/e2e/mobile-card-balance.spec.ts): Top 3 17px / 16px, cards 16px.
const ARTICLE_TITLE = { desktop: 17, phone: 16 };

describe("type scale tokens", () => {
  const { desktop, phone } = tokenBlocks();

  for (const [name, scale, title] of [
    ["desktop", desktop, ARTICLE_TITLE.desktop],
    ["phone", phone, ARTICLE_TITLE.phone],
  ] as const) {
    it(`${name}: banner and page title are above the section heading`, () => {
      expect(scale["--type-banner"]).toBeGreaterThan(scale["--type-section"]);
      expect(scale["--type-page-title"]).toBeGreaterThan(scale["--type-section"]);
      expect(scale["--type-banner"]).toBeGreaterThanOrEqual(scale["--type-page-title"]);
    });

    it(`${name}: the section heading is above every article title`, () => {
      expect(scale["--type-section"]).toBeGreaterThan(scale["--type-lead-title"]);
      expect(scale["--type-section"]).toBeGreaterThan(title);
    });

    it(`${name}: the lead is an article title, not a second banner`, () => {
      expect(scale["--type-lead-title"]).toBeGreaterThanOrEqual(title);
      expect(scale["--type-lead-title"]).toBeLessThan(scale["--type-section"]);
    });
  }
});

describe("headings take their size from the scale", () => {
  it("banner, page title and section headings have no hard-coded size outside the tablet step", () => {
    const banner = fontSizes(portal, /(^|,|\s)\.banner h1\s*$/m);
    expect(banner.length).toBeGreaterThan(0);
    // One tablet step (721-760px) sits between the phone and desktop tokens.
    const { desktop, phone } = tokenBlocks();
    for (const rule of banner) {
      if (rule.includes("var(--type-banner)")) continue;
      const px = Number(rule.match(/=> ([0-9.]+)px/)?.[1]);
      expect(px, rule).toBeGreaterThan(phone["--type-banner"]);
      expect(px, rule).toBeLessThanOrEqual(desktop["--type-banner"]);
    }
    expect(banner.some((rule) => rule.includes("var(--type-banner)"))).toBe(true);

    for (const [selector, token] of [
      [/(^|,|\s)\.page-hero h1\s*$/m, "--type-page-title"],
      [/(^|,|\s)\.section-header(\.primary)? h2\s*$/m, "--type-section"],
      [/(^|,|\s)\.top-rank-title\s*$/m, "--type-section"],
    ] as const) {
      const rules = fontSizes(portal, selector);
      expect(rules.length, String(selector)).toBeGreaterThan(0);
      // Exactly the token: no offset and no second size in a later rule.
      for (const rule of rules) expect(rule, rule).toMatch(new RegExp(`=> var\\(${token}\\)$`));
    }
  });

  it("the home lead title uses the lead-title step at every width", () => {
    const desktopLead = fontSizes(hybrid, /article\.featured\.hd-lead \.featured-title\s*$/m);
    for (const rule of desktopLead) expect(rule, rule).toContain("var(--type-lead-title)");
    expect(desktopLead.some((rule) => rule.includes("var(--type-lead-title)"))).toBe(true);
    expect(hybrid, "no viewport-scaled lead title").not.toMatch(/featured-title[^}]*\{[^}]*font-size:\s*clamp/);
    const phoneLead = fontSizes(portal, /^\s*\.featured-title\s*$/m).filter((rule) => !rule.includes("18px"));
    expect(phoneLead.some((rule) => rule.includes("var(--type-lead-title)"))).toBe(true);
  });

  it("timeline card titles are 16px on phones and at most the lead step when double-width", () => {
    // Leading 1.5 (1.45 until 2026-12-27): a 24px line, on the 4px scale. The
    // size, which is what this file orders, is unchanged. Since the list row
    // of 2026-12-27 the phone title states both lengths itself (the band
    // tokens size the desktop title band only), single and double width alike.
    const phoneStart = hybrid.indexOf("@media (max-width: 720px) {\n  .hd-grid { --hd-cols: 1; }");
    expect(phoneStart).toBeGreaterThan(0);
    expect(hybrid.slice(phoneStart))
      .toMatch(/\.hd-card \.hd-t,\s*\.hd-card\.hd-w2 \.hd-t\s*\{[^}]*font-size:\s*16px;[^}]*line-height:\s*24px;/);
    expect(hybrid).toMatch(/\.hd-card\s*\{[^}]*--hd-band-fs:\s*16px;/);
    expect(hybrid).not.toMatch(/--hd-band-fs:\s*17px/);
    const wide = hybrid.match(/\.hd-card\.hd-w2 \.hd-t\s*\{[^}]*font-size:\s*([0-9.]+)px/);
    expect(wide).not.toBeNull();
    expect(Number(wide![1])).toBeLessThanOrEqual(tokenBlocks().desktop["--type-lead-title"]);
  });

  it("the digest follows the same scale", () => {
    expect(digest).toMatch(/\.md-section h2\s*\{[^}]*var\(--type-section\)/);
    expect(digest).toMatch(/\[data-digest-section="lead"\] \.md-title\s*\{[^}]*var\(--type-lead-title\)/);
    const numerals = [...digest.matchAll(/\.md-number\s*\{[^}]*?(?:font:\s*900\s*|font-size:\s*)([0-9.]+)px/g)]
      .map((match) => Number(match[1]));
    expect(numerals).toHaveLength(2);
    const { desktop, phone } = tokenBlocks();
    expect(numerals[0]).toBeLessThanOrEqual(desktop["--type-page-title"]);
    expect(numerals[1]).toBeLessThanOrEqual(phone["--type-page-title"]);
  });
});

describe("decoration stays behind the text", () => {
  it("digest same-story links are not underlined at rest", () => {
    const rule = digest.match(/\n\s*\.md-related a\s*\{([^}]*)\}/g) ?? [];
    expect(rule.join("\n")).toContain("text-decoration: none");
    // The underline is a pointer-hover and keyboard-focus cue only.
    expect(digest).toMatch(/@media \(hover: hover\)\s*\{\s*\.md-related a:hover\s*\{[^}]*text-decoration: underline/);
    expect(digest).toMatch(/\.md-related a:focus-visible\s*\{[^}]*text-decoration: underline/);
  });

  // The drawing used to be blurred behind the title and could not be made out.
  it("desktop Top 3 cards set the text on a plain ground below the drawing", () => {
    expect(hybrid).toMatch(/\n\.top-rank \.top-rank-item \.rank-bg img\s*\{[^}]*height:\s*var\(--rk-band\)/);
    expect(hybrid).toMatch(/\n\.top-rank \.top-rank-item::after\s*\{[^}]*inset:\s*var\(--rk-band\) 0 0;[^}]*background:\s*#15130f/);
    expect(hybrid).not.toMatch(/\.top-rank-item[^{]*::before/);
  });

  // Site owner 2027-01-02: the picture is the opening and the title is set over
  // it. The labels and the title stay readable whatever the picture is.
  it("sets the article's labels in a light tint of the lane colour and the title in white", () => {
    const page = read("web/src/pages/e/[id].astro");
    expect(page).toMatch(/\.hd-ahead \.hd-kicker\s*\{[^}]*color:\s*color-mix\(in srgb, var\(--c\) 55%, #fff\)/);
    expect(page).toMatch(/\n  \.hd-ahead \{[^}]*color:\s*#fff/);
    expect(page).not.toContain("hd-init");
  });

  // Reader feedback 2027-01-02: "too little room in the header" (20px around
  // a 28px title, 16px under the breadcrumb). The panel's spacing is on the
  // 4px / 8px scale and the inset is not less than one line of the title.
  it("article opening has room around the title, on the spacing scale", () => {
    const page = read("web/src/pages/e/[id].astro");
    const desktop = page.match(/\n  \.hd-ahero \{([^}]*)\}/);
    expect(desktop).not.toBeNull();
    const px = (rule: string, property: string) => {
      const value = rule.match(new RegExp(`${property}:\\s*(\\d+)px`));
      expect(value, property).not.toBeNull();
      return Number(value![1]);
    };
    const padX = px(desktop![1], "--hero-pad-x");
    const padY = px(desktop![1], "--hero-pad-y");
    const above = px(desktop![1], "margin");
    expect(padX).toBeGreaterThanOrEqual(32);
    expect(padY).toBeGreaterThanOrEqual(32);
    expect(above).toBeGreaterThanOrEqual(24);
    const panel = page.match(/\n  \.hd-ahead \{([^}]*)\}/);
    expect(panel).not.toBeNull();
    expect(panel![1]).toMatch(/padding:\s*var\(--hero-pad-y\) 0 0 var\(--hero-pad-x\)/);
    const gap = px(panel![1], "gap");
    expect(gap).toBeGreaterThanOrEqual(16);

    const phone = page.match(/\n    \.hd-ahero \{([^}]*--hero-pad-y[^}]*)\}/);
    expect(phone).not.toBeNull();
    const phonePadY = px(phone![1], "--hero-pad-y");
    // On a phone the picture starts at the breadcrumb; the room is under the title.
    expect(phone![1]).toMatch(/margin-top:\s*0;/);
    expect(phonePadY).toBeGreaterThanOrEqual(16);
    const byline = page.match(/\n    \.ed-head \{([^}]*)\}/);
    expect(byline).not.toBeNull();
    const underPanel = px(byline![1], "padding-top");
    expect(underPanel).toBeGreaterThanOrEqual(12);

    for (const value of [padX, padY, above, gap, phonePadY, underPanel]) {
      expect(value % 4, `${value}px is on the 4px scale`).toBe(0);
    }
  });
});
