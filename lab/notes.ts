/**
 * Official release notes: fetch the section for one version and test whether
 * a name appears in it.
 *
 * The only statement the lab makes about notes is literal: "this name, or one
 * of its mechanical spelling variants, does / does not occur in the official
 * notes text for this version". It never judges whether the notes describe
 * the change in other words. When no notes source can be read, every claim is
 * marked "unchecked" rather than "not-named".
 */
import { createHash } from "node:crypto";
import { FetchError, fetchText, type FetchOptions } from "./fetch.ts";
import type { Claim, NotesInfo, NotesSource, NotesStatus } from "./types.ts";

const ENTITY: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
};

function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, code: string) => {
    if (code.startsWith("#x") || code.startsWith("#X")) return String.fromCodePoint(Number.parseInt(code.slice(2), 16));
    if (code.startsWith("#")) return String.fromCodePoint(Number.parseInt(code.slice(1), 10));
    return ENTITY[code.toLowerCase()] ?? whole;
  });
}

/** Reduce an HTML page to text with one line per block element. */
export function htmlToText(html: string): string {
  const body = html
    .replace(/<(script|style|noscript|template|svg)\b[\s\S]*?<\/\1>/gi, " ")
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<\/?(?:h[1-6]|p|div|li|ul|ol|section|article|header|footer|br|tr|table|pre|blockquote|details|summary|time)\b[^>]*>/gi, "\n")
    .replace(/<[^>]+>/g, "");
  return decodeEntities(body)
    .split("\n")
    .map((line) => line.replace(/\s+/g, " ").trim())
    .filter((line) => line.length > 0)
    .join("\n");
}

function escapeRegex(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const MAX_SECTION_CHARS = 400_000;

/** Cut the section of `version` out of a changelog document. */
export function extractSection(
  document: string,
  version: string,
  heading: string,
  anyHeading: string,
): string | null {
  const text = /<html[\s>]|<body[\s>]|<!doctype html/i.test(document.slice(0, 2000)) ? htmlToText(document) : document;
  const lines = text.split(/\r?\n/);
  const start = new RegExp(heading.replaceAll("{version}", escapeRegex(version)));
  const any = new RegExp(anyHeading);
  const first = lines.findIndex((line) => start.test(line));
  if (first < 0) return null;
  const collected: string[] = [lines[first] as string];
  for (let i = first + 1; i < lines.length; i += 1) {
    const line = lines[i] as string;
    if (any.test(line) && !start.test(line)) break;
    collected.push(line);
  }
  const section = collected.join("\n").trim();
  return section.length > MAX_SECTION_CHARS ? section.slice(0, MAX_SECTION_CHARS) : section;
}

export interface LoadedNotes {
  info: NotesInfo;
  /** Publication time of the release, when a notes source states it. */
  publishedAt?: string;
  /** Concatenated official text for this version; empty when unavailable. */
  text: string;
}

export async function loadNotes(
  sources: readonly NotesSource[],
  version: string,
  options: FetchOptions,
): Promise<LoadedNotes> {
  const info: NotesInfo = { status: "unavailable", complete: false, sources: [] };
  const parts: string[] = [];
  let publishedAt: string | undefined;
  for (const source of sources) {
    const coverage = source.coverage ?? "full";
    if (source.kind === "github-release") {
      const tag = source.tagTemplate.replaceAll("{version}", version);
      const url = `https://api.github.com/repos/${source.repo}/releases/tags/${encodeURIComponent(tag)}`;
      const publicUrl = `https://github.com/${source.repo}/releases/tag/${tag}`;
      if (!options.githubToken) {
        // No call is made without a token: the release body is simply not read,
        // and every claim that depends on it stays "unchecked".
        info.sources.push({ kind: source.kind, url: publicUrl, coverage, error: "not read: LAB_GITHUB_TOKEN is not set" });
        continue;
      }
      try {
        const doc = JSON.parse(await fetchText(url, options, "application/vnd.github+json")) as unknown;
        const body =
          typeof doc === "object" && doc !== null && typeof (doc as { body?: unknown }).body === "string"
            ? ((doc as { body: string }).body)
            : null;
        if (body === null) throw new FetchError("release has no body", url);
        const published = (doc as { published_at?: unknown }).published_at;
        if (typeof published === "string") publishedAt = published;
        parts.push(body);
        if (coverage === "full") info.complete = true;
        info.sources.push({
          kind: source.kind,
          url: publicUrl,
          coverage,
          sha256: createHash("sha256").update(body).digest("hex"),
          chars: body.length,
        });
      } catch (error) {
        info.sources.push({ kind: source.kind, url: publicUrl, coverage, error: error instanceof Error ? error.message : String(error) });
      }
      continue;
    }
    // A tagged changelog is read as it was at that release.
    const url = source.url.replaceAll("{version}", version);
    try {
      const document = await fetchText(url, options);
      const section = extractSection(document, version, source.heading, source.anyHeading);
      if (section === null) throw new FetchError(`no section for ${version}`, url);
      parts.push(section);
      if (coverage === "full") info.complete = true;
      info.sources.push({
        kind: source.kind,
        url,
        coverage,
        sha256: createHash("sha256").update(section).digest("hex"),
        chars: section.length,
      });
    } catch (error) {
      info.sources.push({ kind: source.kind, url, coverage, error: error instanceof Error ? error.message : String(error) });
    }
  }
  if (parts.length > 0) info.status = "read";
  const loaded: LoadedNotes = { info, text: parts.join("\n\n") };
  if (publishedAt !== undefined) loaded.publishedAt = publishedAt;
  return loaded;
}

function camel(text: string): string {
  return text.replace(/[-_]+([a-z0-9])/g, (_, ch: string) => ch.toUpperCase());
}

/** True for an identifier that cannot be mistaken for prose: it has a separator, a digit or mixed case. */
function isDistinctive(word: string): boolean {
  return /[-_.0-9/@]/.test(word) || /[a-z][A-Z]/.test(word);
}

/** Spellings under which notes might name the same thing. */
export function nameVariants(claim: Pick<Claim, "kind" | "name">): string[] {
  const variants = new Set<string>();
  const name = claim.name;
  variants.add(name);
  if (claim.kind === "flag") {
    const bare = name.replace(/^--/, "");
    // A bare word such as "model" would match almost any notes text, so the
    // dash-less and identifier spellings are only tried for multi-word flags.
    if (bare.includes("-")) {
      variants.add(bare);
      variants.add(bare.replace(/-/g, "_"));
      variants.add(camel(bare));
    }
  } else if (claim.kind === "config-key") {
    const last = name.split(".").pop() ?? name;
    if (isDistinctive(last)) {
      variants.add(last);
      variants.add(last.replace(/_/g, "-"));
      variants.add(camel(last));
    }
  } else if (claim.kind === "dependency") {
    variants.add(name.replace(/^engines\./, ""));
  } else if (claim.kind === "file") {
    const base = name.split("/").pop() ?? name;
    if (isDistinctive(base)) variants.add(base);
  }
  return [...variants].filter((variant) => variant.length >= 3);
}

/** The plain-word form of a name, when its only short form is an ordinary word. */
function plainWord(claim: Pick<Claim, "kind" | "name">): string | undefined {
  const last =
    claim.kind === "config-key"
      ? claim.name.split(".").pop()
      : claim.kind === "dependency"
        ? claim.name
        : undefined;
  if (!last || last.length < 3) return undefined;
  if (claim.kind === "config-key" && isDistinctive(last)) return undefined;
  if (claim.kind === "dependency" && isDistinctive(last)) return undefined;
  return last;
}

function isWordChar(ch: string | undefined): boolean {
  return ch !== undefined && /[A-Za-z0-9_]/.test(ch);
}

/** Case-insensitive whole-token search, so "--effort" does not match "--efforts". */
export function findVariant(text: string, variants: readonly string[]): string | undefined {
  const haystack = text.toLowerCase();
  for (const variant of variants) {
    const needle = variant.toLowerCase();
    for (let at = haystack.indexOf(needle); at !== -1; at = haystack.indexOf(needle, at + 1)) {
      const before = haystack[at - 1];
      const after = haystack[at + needle.length];
      const leftOk = !isWordChar(needle[0]) || !isWordChar(before);
      const rightOk = !isWordChar(needle[needle.length - 1]) || (!isWordChar(after) && after !== "-");
      if (leftOk && rightOk) return variant;
    }
  }
  return undefined;
}

/**
 * A family written with a wildcard ("removed the `ACME_CAPTURE_*` variables")
 * names every member of it. The prefix must end at a separator.
 */
export function findWildcard(text: string, variants: readonly string[]): string | undefined {
  for (const m of text.matchAll(/(?<![\w.*-])(-{0,2}[A-Za-z][\w.-]*[_.-])\*(?![\w*])/g)) {
    const prefix = (m[1] as string).toLowerCase();
    if (variants.some((variant) => variant.length > prefix.length && variant.toLowerCase().startsWith(prefix))) return m[0];
  }
  return undefined;
}

export function notesStatusFor(
  claim: Pick<Claim, "kind" | "name">,
  notes: LoadedNotes,
): { status: NotesStatus; matched?: string } {
  if (claim.kind === "size") return { status: "not-applicable" };
  if (notes.info.status !== "read") return { status: "unchecked" };
  const variants = nameVariants(claim);
  // Too short to search for without matching unrelated text.
  if (variants.length === 0) return { status: "indeterminate" };
  const plain = plainWord(claim);
  const exact = findVariant(
    notes.text,
    variants.filter((variant) => variant !== plain),
  );
  if (exact !== undefined) return { status: "named", matched: exact };
  const family = findWildcard(notes.text, variants);
  if (family !== undefined) return { status: "named", matched: family };
  // An ordinary word is neither evidence that the notes name the item nor,
  // when it does occur, evidence that they do not.
  if (plain !== undefined && findVariant(notes.text, [plain]) !== undefined) return { status: "indeterminate" };
  // Absence can only be concluded from notes that list every change.
  if (!notes.info.complete) return { status: "unchecked" };
  return { status: "not-named" };
}
