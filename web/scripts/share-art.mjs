import { readdir, readFile, unlink } from "node:fs/promises";
import path from "node:path";

const CONCURRENCY = 8;

/**
 * Replaces every SVG in `directory` with a PNG of the same name: social sites
 * take no SVG. Any file that cannot be drawn fails the build, because a page
 * already names it in its metadata.
 *
 * @param {{ directory: string, toPng: (svg: Buffer, file: string) => Promise<unknown> }} options
 * @returns {Promise<number>} number of files written
 */
export async function writeShareArt({ directory, toPng }) {
  const sources = (await readdir(directory)).filter((name) => name.endsWith(".svg")).sort();
  if (sources.length === 0) throw new Error(`share art: no SVG source in ${directory}`);
  const queue = [...sources];
  await Promise.all(Array.from({ length: CONCURRENCY }, async () => {
    for (let name = queue.shift(); name; name = queue.shift()) {
      const source = path.join(directory, name);
      await toPng(await readFile(source), source.replace(/\.svg$/, ".png"));
      await unlink(source);
    }
  }));
  return sources.length;
}

/** Flat shapes of a few colours: a palette PNG keeps them exact at a fraction of the size. */
export async function sharpToPng(svg, file) {
  const { default: sharp } = await import("sharp");
  await sharp(svg).png({ palette: true, effort: 4 }).toFile(file);
}
