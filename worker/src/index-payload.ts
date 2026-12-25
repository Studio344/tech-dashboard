/**
 * worker/src/index-payload.ts
 *
 * Published shape and size limits of data/index.json. Free of Cloudflare and
 * Node types, same as bodies-budget.ts, so tests can import it directly.
 */
import { stripUndecodableDeep } from "../../harness/pipeline/stored-text.ts";
import type { NormalizedEntry } from "../../harness/types.ts";

/** Gate in tests/data-schema.test.ts: above this the Publisher commits nothing. */
export const INDEX_MAX_BYTES = 8_000_000;

/**
 * Growth is uneven: from 8 to 19 December 2026 the file gained about 390 KB,
 * 240 KB of it in one day. Hence 500 KB of room between warning and gate.
 */
export const INDEX_WARN_BYTES = 7_500_000;

/**
 * The form an entry takes in data/index.json: long-form bodies live in the body
 * shards, an image.origSrc that only repeats image.src is left out, and no
 * text carries U+FFFD or a lone surrogate (stored-text.ts). Key order must stay
 * stable, because change detection compares the JSON text.
 */
export function toPublishedIndexEntry(entry: NormalizedEntry): NormalizedEntry {
  const published = { ...entry, bodyJa: "", bodyEn: "" };
  if (entry.image && entry.image.origSrc === entry.image.src) {
    const { origSrc: _duplicate, ...image } = entry.image;
    published.image = image;
  }
  return stripUndecodableDeep(published);
}

/** One-line warning for the Publisher log, or null while there is room to grow. */
export function indexSizeWarning(bytes: number): string | null {
  if (bytes < INDEX_WARN_BYTES) return null;
  const format = (value: number) => value.toLocaleString("en-US");
  const limit = `the ${format(INDEX_MAX_BYTES)}-byte limit`;
  return bytes > INDEX_MAX_BYTES
    ? `data/index.json is ${format(bytes)} bytes, ${format(bytes - INDEX_MAX_BYTES)} over ${limit}: publishing is blocked until it shrinks`
    : `data/index.json is ${format(bytes)} bytes, ${format(INDEX_MAX_BYTES - bytes)} bytes left before ${limit} stops publishing`;
}
