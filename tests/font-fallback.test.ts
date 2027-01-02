import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// Fixed-width fonts have no Japanese letters on a phone. A list that ends in
// `monospace` leaves those letters to whatever the device picks, which can be
// a Mincho face, so every list ends in `sans-serif`.

const WEB_SRC = fileURLToPath(new URL("../web/src", import.meta.url));

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sources(path);
    return /\.(css|astro)$/.test(name) ? [path] : [];
  });
}

const fontLists = sources(WEB_SRC).flatMap((path) => {
  const text = readFileSync(path, "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  return [...text.matchAll(/(?:^|[\s;{])(?:font-family|font|--font-[a-z]+|--hd-heavy):\s*([^;}]+,[^;}]+)[;}]/g)]
    .map((match) => `${path.slice(WEB_SRC.length + 1)}: ${match[1]!.trim()}`);
});

describe("Japanese text never depends on the device's own choice of font", () => {
  it("ends every font list in sans-serif", () => {
    expect(fontLists.length).toBeGreaterThan(70);
    const others = fontLists.filter((list) => !/,\s*sans-serif\)?$/.test(list));
    // The quote mark beside a pulled quote is a drawing of one Latin character.
    expect(others).toEqual(['pages/e/[id].astro: Georgia, "Times New Roman", serif']);
  });
});
