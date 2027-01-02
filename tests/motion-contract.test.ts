import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// Motion added 2027-01-02 (web/src/styles/motion.css). The page must be
// readable without waiting for it: see the rules at the top of that file. The
// rendered behaviour is checked in tests/e2e/motion.spec.ts.
const css = readFileSync(new URL("../web/src/styles/motion.css", import.meta.url), "utf8")
  .replace(/\/\*[\s\S]*?\*\//g, "");

/** The top-level blocks of the stylesheet: prelude and body. */
function blocks(source: string): { prelude: string; body: string }[] {
  const found: { prelude: string; body: string }[] = [];
  let depth = 0;
  let start = 0;
  let open = 0;
  for (let i = 0; i < source.length; i++) {
    if (source[i] === "{" && depth++ === 0) open = i;
    if (source[i] === "}" && --depth === 0) {
      found.push({ prelude: source.slice(start, open).trim(), body: source.slice(open + 1, i) });
      start = i + 1;
    }
  }
  return found;
}

describe("motion stylesheet", () => {
  const top = blocks(css);

  it("starts animations and transitions only where motion is welcome", () => {
    const moving = top.filter(({ body }) => /(?:^|[;{\s])(?:animation|transition|view-transition-name)\s*:|@view-transition/.test(body));
    expect(moving.length).toBeGreaterThan(0);
    for (const { prelude } of moving) {
      expect(prelude).toContain("(prefers-reduced-motion: no-preference)");
    }
  });

  it("hides nothing outside that condition", () => {
    for (const { prelude, body } of top) {
      if (prelude.startsWith("@keyframes") || prelude.includes("no-preference")) continue;
      expect(body, prelude).not.toMatch(/opacity:\s*0/);
    }
  });

  it("leaves page changes to the browser, whose transition layer would swallow taps", () => {
    expect(css).not.toMatch(/@view-transition|::view-transition/);
  });

  it("animates opacity and transform only", () => {
    const keyframes = top.filter(({ prelude }) => prelude.startsWith("@keyframes"));
    expect(keyframes.length).toBeGreaterThan(0);
    for (const { prelude, body } of keyframes) {
      const properties = [...body.matchAll(/([a-z-]+)\s*:/g)].map((match) => match[1]!);
      expect(properties.length, prelude).toBeGreaterThan(0);
      for (const property of properties) expect(["opacity", "transform"], prelude).toContain(property);
    }
  });

  it("takes every duration and curve from the tokens, and no animation repeats", () => {
    const root = top.find(({ prelude }) => prelude === ":root")!.body;
    for (const [token, value] of [["fast", 120], ["base", 200], ["slow", 320], ["media", 480]] as const) {
      expect(root).toContain(`--motion-${token}: ${value}ms`);
    }
    const rest = css.replace(root, "");
    expect(rest).not.toMatch(/cubic-bezier|\bease(?:-in|-out)?\b(?!-)|infinite/);
    for (const match of rest.matchAll(/(?:animation|transition):\s*([^;]+);/g)) {
      if (match[1]!.trim() === "none") continue;
      expect(match[1]).toMatch(/var\(--motion-(?:fast|base|slow|media)\)/);
    }
  });
});
