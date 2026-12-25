/**
 * stored-text.ts — keep undecodable characters out of everything we persist.
 *
 * U+FFFD is what a lenient decoder (`Response.text()`, `TextDecoder` without
 * `fatal`) leaves behind for bytes it could not read: a feed or article page
 * served in another charset, a multi-byte character cut by an upstream byte
 * limit, or a page that already published the character. A lone surrogate is
 * the same defect one step earlier: `slice()` cut an astral character in half,
 * and it turns into U+FFFD as soon as the string is encoded as UTF-8.
 *
 * Neither carries information, and tests/data-schema.test.ts refuses to publish
 * data that contains U+FFFD, so one such character in one collected item used
 * to stop every data commit. Remove them where text enters (normalize, article
 * excerpts) and again where it is serialised (index and archive payloads), so
 * that text from any other path, including rows already stored, is covered.
 *
 * Free of Node and Cloudflare types: it runs in both.
 */

// With the `u` flag a surrogate range matches only UNPAIRED surrogates.
const UNDECODABLE_TEST_RE = /[\uFFFD\uD800-\uDFFF]/u;
const UNDECODABLE_RE = /[\uFFFD\uD800-\uDFFF]/gu;
const UNDECODABLE_BETWEEN_SPACES_RE = /([ \t])[\uFFFD\uD800-\uDFFF]+(?=[ \t])/gu;

/** Number of U+FFFD / lone-surrogate characters in `text`. */
export function countUndecodableChars(text: string): number {
  if (!UNDECODABLE_TEST_RE.test(text)) return 0;
  return text.match(UNDECODABLE_RE)?.length ?? 0;
}

/**
 * `text` without U+FFFD and lone surrogates. Clean text is returned as is.
 * A removed run that stood between two spaces takes one of them with it, so
 * the result does not gain a double space.
 */
export function stripUndecodableChars(text: string): string {
  if (!UNDECODABLE_TEST_RE.test(text)) return text;
  return text.replace(UNDECODABLE_BETWEEN_SPACES_RE, "").replace(UNDECODABLE_RE, "");
}

/**
 * `value` with every string in it (object values and array items, at any
 * depth) passed through stripUndecodableChars. Key order is preserved, the
 * input is not mutated, and a value with nothing to remove is returned by
 * reference, so change detection on the serialised JSON is unaffected.
 */
export function stripUndecodableDeep<T>(value: T): T {
  if (typeof value === "string") return stripUndecodableChars(value) as T;
  if (Array.isArray(value)) {
    let changed = false;
    const next = value.map((item) => {
      const cleaned = stripUndecodableDeep(item);
      if (cleaned !== item) changed = true;
      return cleaned;
    });
    return changed ? (next as T) : value;
  }
  if (value !== null && typeof value === "object") {
    let changed = false;
    const next: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
      const cleaned = stripUndecodableDeep(item);
      if (cleaned !== item) changed = true;
      next[key] = cleaned;
    }
    return changed ? (next as T) : value;
  }
  return value;
}
