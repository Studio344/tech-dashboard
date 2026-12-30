import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// LL-510. On 2026-12-30 web/src/styles/portal.css held 36 rules (227 lines)
// for classes that no page had used for weeks: the old hero statistics
// (`.stat`), the old Home priority list (`.home-priority-*`), the footer body
// queue (`.footer-body-queue`), the about card of the phone block and others.
// The markup had been removed and its rules left behind, so the phone block
// kept overrides for cards that no longer exist and every later audit had to
// rule them out again. They were removed with no change in any computed style
// (120 page/width snapshots, 253,508 elements compared before and after).
//
// This test keeps the sheet from collecting such rules again: every class a
// selector of the shared stylesheets names must be written somewhere in the
// markup or scripts that can put it on an element.

const ROOT = process.cwd();
const STYLE_DIR = join(ROOT, "web", "src", "styles");
/** Where a class name can come from: pages, components, client scripts, the English Pages Function. */
const MARKUP_DIRS = ["web/src", "web/functions", "web/scripts"];

/**
 * Classes that selectors name and no source file writes, each with the reason
 * it stays. Keep this list short: a rule for removed markup belongs in the same
 * change that removes the markup.
 */
const KNOWN_UNUSED: Readonly<Record<string, string>> = {
  // tests/mobile-list-card-picture-led.test.ts pins the selector list of the
  // rule that hides a failed picture; this is its third selector.
  "image-src-mark": "pinned selector list of the failed-picture rule",
};

function filesUnder(dir: string, pattern: RegExp, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      if (name !== "node_modules") filesUnder(path, pattern, out);
    } else if (pattern.test(name)) {
      out.push(path);
    }
  }
  return out;
}

interface MarkupNames {
  /** Every identifier-like word of the markup and scripts. A class that is written out anywhere is in it. */
  words: Set<string>;
  /** The fixed start of a class that a template assembles, e.g. `rank-` of `rank-${i + 1}`. */
  prefixes: string[];
}

export function namesIn(sources: readonly string[]): MarkupNames {
  const words = new Set<string>();
  const prefixes = new Set<string>();
  for (const source of sources) {
    for (const word of source.match(/[A-Za-z_][A-Za-z0-9_-]*/g) ?? []) words.add(word);
    for (const match of source.matchAll(/([A-Za-z_][A-Za-z0-9_-]*-)\$\{/g)) prefixes.add(match[1]!);
  }
  return { words, prefixes: [...prefixes] };
}

function markupNames(): MarkupNames {
  return namesIn(
    MARKUP_DIRS.flatMap((dir) => filesUnder(join(ROOT, dir), /\.(astro|ts|mjs|js|html)$/))
      .map((file) => readFileSync(file, "utf8")),
  );
}

export function canProduce(names: MarkupNames, className: string): boolean {
  return names.words.has(className)
    || names.prefixes.some((prefix) => className.length > prefix.length && className.startsWith(prefix));
}

interface StyleRule {
  selector: string;
  line: number;
}

/** The style rules of a sheet with their line. Rules inside @keyframes and @font-face are not selectors. */
export function styleRules(css: string): StyleRule[] {
  const rules: StyleRule[] = [];
  const atRules: string[] = [];
  let prelude = "";
  let preludeLine = 1;
  let line = 1;
  for (let i = 0; i < css.length; i += 1) {
    const ch = css[i]!;
    if (ch === "/" && css[i + 1] === "*") {
      const end = css.indexOf("*/", i + 2);
      const comment = css.slice(i, end < 0 ? css.length : end + 2);
      line += comment.split("\n").length - 1;
      i += comment.length - 1;
      continue;
    }
    if (ch === "\n") line += 1;
    if (ch === "{") {
      const head = prelude.trim();
      if (head.startsWith("@")) {
        atRules.push(head);
      } else {
        const end = css.indexOf("}", i);
        const body = css.slice(i, end < 0 ? css.length : end);
        if (!atRules.some((at) => /^@(keyframes|font-face)/.test(at))) {
          rules.push({ selector: head, line: preludeLine });
        }
        line += body.split("\n").length - 1;
        i += body.length;
      }
      prelude = "";
      continue;
    }
    if (ch === "}") {
      atRules.pop();
      prelude = "";
      continue;
    }
    if (ch === ";") {
      prelude = "";
      continue;
    }
    if (prelude.trim() === "" && !/\s/.test(ch)) preludeLine = line;
    prelude += ch;
  }
  return rules;
}

/** The classes a selector needs on some element; those inside :not() need not exist. */
export function requiredClasses(selector: string): string[] {
  let positive = selector;
  // :not() can nest (":not(:has(.a))"), so strip the innermost first.
  for (let previous = ""; previous !== positive;) {
    previous = positive;
    positive = positive.replace(/:not\([^()]*(?:\([^()]*\)[^()]*)*\)/g, "");
  }
  // An attribute value (`[href$=".pdf"]`) is not a class.
  positive = positive.replace(/\[[^\]]*\]/g, "");
  return [...positive.matchAll(/\.(-?[A-Za-z_][A-Za-z0-9_-]*)/g)].map((match) => match[1]!);
}

describe("shared stylesheets name only classes that the markup can produce (LL-510)", () => {
  const names = markupNames();
  const sheets = filesUnder(STYLE_DIR, /\.css$/);

  it("reads the rules of a sheet and the classes of a selector", () => {
    const rules = styleRules(
      "/* .gone { } */\n.a,\n.b:not(.c) .d { color: red; }\n@media (max-width: 720px) {\n  .e { top: 0; }\n}\n"
      + "@keyframes spin { from { opacity: 0.5; } to { opacity: 1; } }\n.f::before { content: \"}\"; }\n",
    );
    expect(rules.map((rule) => `${rule.line}:${rule.selector.replace(/\s+/g, " ")}`)).toEqual([
      "2:.a, .b:not(.c) .d",
      "5:.e",
      "8:.f::before",
    ]);
    expect(requiredClasses(".a.b:not(.c):is(:has(> .d), .e) .f:not(:has(.g))")).toEqual(["a", "b", "d", "e", "f"]);
    expect(requiredClasses("a[href$=\".pdf\"] .x1 > li:nth-child(2n + 1)")).toEqual(["x1"]);
  });

  it("counts a class as producible when it is written out or assembled from a written prefix", () => {
    const sample = namesIn(['<li class={`top-rank-item rank-${i + 1}`}>', 'class="card has-image"']);
    expect(canProduce(sample, "has-image")).toBe(true);
    expect(canProduce(sample, "rank-2")).toBe(true);
    // A class that merely shares letters with a prefix or a word is not produced.
    expect(canProduce(sample, "ranked")).toBe(false);
    expect(canProduce(sample, "top-rank")).toBe(false);
    expect(canProduce(sample, "stat")).toBe(false);
  });

  it("finds the shared stylesheets", () => {
    expect(sheets.map((file) => file.slice(STYLE_DIR.length + 1))).toContain("portal.css");
  });

  it("has no rule for a class that no page, component or script writes", () => {
    const unused: string[] = [];
    for (const sheet of sheets) {
      const name = sheet.slice(ROOT.length + 1);
      for (const rule of styleRules(readFileSync(sheet, "utf8"))) {
        for (const className of requiredClasses(rule.selector)) {
          if (canProduce(names, className) || className in KNOWN_UNUSED) continue;
          unused.push(`${name}:${rule.line} .${className}`);
        }
      }
    }
    // A hit means: the markup that used the class is gone (delete the rule in
    // the same change), or the class is assembled from parts at run time
    // in a way this test cannot read (write the full name where it is
    // assembled, as Sidebar.astro does for the `bt-*` tiles, or assemble it
    // as `prefix-${value}` in a template).
    expect(unused).toEqual([]);
  });

  it("lists as known-unused only classes that are still unused and still in a sheet", () => {
    const named = new Set(
      sheets.flatMap((sheet) => styleRules(readFileSync(sheet, "utf8")).flatMap((rule) => requiredClasses(rule.selector))),
    );
    for (const className of Object.keys(KNOWN_UNUSED)) {
      expect(named.has(className), `${className} is no longer in a stylesheet`).toBe(true);
      expect(canProduce(names, className), `${className} is used again`).toBe(false);
    }
  });
});
