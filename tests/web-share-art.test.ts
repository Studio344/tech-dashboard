import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { writeShareArt } from "../web/scripts/share-art.mjs";

describe("writeShareArt", () => {
  let directory = "";
  beforeEach(() => { directory = mkdtempSync(path.join(tmpdir(), "share-art-")); });
  afterEach(() => { rmSync(directory, { recursive: true, force: true }); });

  it("replaces every SVG source with a PNG of the same name", async () => {
    for (let i = 0; i < 20; i += 1) writeFileSync(path.join(directory, `a-${i}.svg`), `svg ${i}`);
    const count = await writeShareArt({
      directory,
      toPng: async (svg, file) => writeFileSync(file, `png of ${svg}`),
    });
    expect(count).toBe(20);
    expect(readdirSync(directory).sort()).toEqual(Array.from({ length: 20 }, (_, i) => `a-${i}.png`).sort());
    expect(readFileSync(path.join(directory, "a-7.png"), "utf8")).toBe("png of svg 7");
  });

  it("fails the build when there is nothing to draw or a drawing fails", async () => {
    await expect(writeShareArt({ directory, toPng: async () => {} })).rejects.toThrow(/no SVG source/);
    writeFileSync(path.join(directory, "broken.svg"), "<svg");
    await expect(writeShareArt({ directory, toPng: async () => { throw new Error("broken drawing"); } }))
      .rejects.toThrow("broken drawing");
  });
});
