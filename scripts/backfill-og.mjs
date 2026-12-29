// One-shot backfill: fetch the share image for entries lacking entry.image.
// Usage: node --experimental-strip-types scripts/backfill-og.mjs
//
// The page is read by the Publisher's own og:image lane (fetchOgImage in
// worker/src/og-image.ts), so this script and the hourly run agree on which
// <meta> tags count (SHARE_IMAGE_META_KEYS), how their attributes are parsed,
// which images are placeholders, and how the fetch identifies itself. Do not
// copy the extraction here again: tests/worker-og-image.test.ts fails when
// this file parses <meta> tags on its own.
import fs from "node:fs";
import { fetchOgImage } from "../worker/src/og-image.ts";

const PATH = "data/index.json";
const CONCURRENCY = 12;
const TIMEOUT_MS = 7000;

/** The image URL, or null for every typed failure of the lane. */
async function fetchOg(url) {
  const result = await fetchOgImage(url, fetch, TIMEOUT_MS);
  return result.ok ? result.src : null;
}

async function runWithConcurrency(items, fn, concurrency) {
  const results = new Array(items.length);
  let next = 0;
  async function worker() {
    while (true) {
      const i = next++;
      if (i >= items.length) return;
      try { results[i] = await fn(items[i], i); } catch (e) { results[i] = null; }
    }
  }
  await Promise.all(Array.from({ length: concurrency }, () => worker()));
  return results;
}

const data = JSON.parse(fs.readFileSync(PATH, "utf8"));
const targets = data.entries.filter((e) => !(e.image && e.image.src));
console.error(`backfill start: total=${data.entries.length} targets=${targets.length}`);

let done = 0, hits = 0;
const t0 = Date.now();
await runWithConcurrency(targets, async (e) => {
  const src = await fetchOg(e.url);
  done++;
  if (src) {
    hits++;
    e.image = { src, alt: e.title || "", width: 0, height: 0, source: "og" };
  }
  if (done % 30 === 0) {
    process.stderr.write(`  progress ${done}/${targets.length} hits=${hits} elapsed=${((Date.now()-t0)/1000).toFixed(1)}s\n`);
  }
}, CONCURRENCY);

const json = JSON.stringify(data, null, 2) + "\n";
fs.writeFileSync(PATH, json);
console.error(`done: targets=${targets.length} hits=${hits} elapsed=${((Date.now()-t0)/1000).toFixed(1)}s`);
