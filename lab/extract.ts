/**
 * Candidate extraction.
 *
 * Extractors only PROPOSE names. Nothing an extractor returns is published
 * until run.ts has re-counted it in both versions (see the gate there). That
 * split is deliberate: extraction can be heuristic and language-specific,
 * while the publication rule stays one mechanical statement.
 *
 * Two families:
 *  - "definition" extractors parse a declaration (clap `#[arg(long)]`, cobra
 *    `Flags().Bool("x")`, yargs `.option("x")`, argparse `add_argument`),
 *    where the user-visible flag is derived from the declaration and may
 *    never appear verbatim (clap derives `--read-memories` from a field).
 *  - "literal" extractors take a quoted token that is already spelled the way
 *    the user sees it (`"--flag"`, `process.env.NAME`, a model id).
 */
import type { ArtifactLayout, ClaimKind } from "./types.ts";

export interface Candidate {
  kind: ClaimKind;
  /** User-visible name: "--flag", "ENV_NAME", "model-id". */
  name: string;
  basis: "definition" | "context" | "string";
  /** Name of the definition extractor, for definition candidates. */
  extractor?: string;
  /** The declaration itself says the flag is left out of the help text. */
  hidden?: boolean;
  file: string;
  line?: number;
  offset?: number;
  snippet?: string;
}

const TEST_OR_VENDOR_PATH =
  /(^|\/)(tests?|__tests__|__mocks__|__snapshots__|testdata|test-data|fixtures?|snapshots?|e2e|integration[-_]tests?|evals?|benches|benchmarks?|examples?|samples?|third[-_]party|vendor|node_modules|docs?|documentation|website|site|\.github|scripts)(\/|$)|(\.|_|-)(tests?|spec|snap|stories|e2e|mock|mocks)\.[a-z0-9]+$|(^|\/)test_[^/]+\.py$|\.snap$|\.md$|\.mdx$|\.rst$|\.txt$|(^|\/)(CHANGELOG|HISTORY|README|NOTICE|LICENSE)[^/]*$/i;

const TEXT_EXTENSIONS =
  /\.(rs|go|py|pyi|ts|tsx|mts|cts|js|jsx|mjs|cjs|json|toml|ya?ml|sh|bash|zsh|fish|ps1|kt|java|swift|c|cc|cpp|h|hpp|cs|rb|php|lua|ex|exs|sql)$/i;

export function isCandidateFile(path: string, ignore: readonly RegExp[], only: readonly RegExp[]): boolean {
  if (only.length > 0) return only.some((re) => re.test(path));
  if (ignore.some((re) => re.test(path))) return false;
  if (TEST_OR_VENDOR_PATH.test(path)) return false;
  return TEXT_EXTENSIONS.test(path);
}

function kebab(identifier: string): string {
  return identifier.replace(/^r#/, "").replace(/_/g, "-").toLowerCase();
}

const FLAG_NAME = /^--[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
const ENV_NAME = /^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+$/;

/** Flag names that are tooling noise in almost every repository. */
const GENERIC_FLAG_NOISE = new Set([
  "--help",
  "--version",
  "--verbose",
  "--quiet",
  "--debug",
]);

interface LineIndex {
  /** Offsets of line starts. */
  starts: number[];
}

function buildLineIndex(text: string): LineIndex {
  const starts = [0];
  for (let i = text.indexOf("\n"); i !== -1; i = text.indexOf("\n", i + 1)) starts.push(i + 1);
  return { starts };
}

function lineOf(index: LineIndex, offset: number): number {
  let lo = 0;
  let hi = index.starts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if ((index.starts[mid] as number) <= offset) lo = mid;
    else hi = mid - 1;
  }
  return lo + 1;
}

function lineText(text: string, index: LineIndex, line: number): string {
  const start = index.starts[line - 1] ?? 0;
  const end = index.starts[line] ?? text.length;
  return text.slice(start, end).replace(/\r?\n$/, "");
}

const MAX_SNIPPET = 200;

function snippetAt(text: string, index: LineIndex, line: number): string | undefined {
  const value = lineText(text, index, line).trim();
  if (value.length === 0 || value.length > MAX_SNIPPET) return undefined;
  return value;
}

/* ------------------------------------------------------------------ */
/* Definition extractors                                               */
/* ------------------------------------------------------------------ */

/** The text between the bracket at `open` and its partner, skipping string literals. Empty when unbalanced. */
function balanced(text: string, open: number, limit = 6000): string {
  let depth = 0;
  for (let i = open; i < text.length && i < open + limit; i += 1) {
    const ch = text[i] as string;
    if (ch === '"' || ch === "'" || ch === "`") {
      i += 1;
      while (i < text.length && text[i] !== ch) i += text[i] === "\\" ? 2 : 1;
    } else if (ch === "(" || ch === "{" || ch === "[") depth += 1;
    else if (ch === ")" || ch === "}" || ch === "]") {
      depth -= 1;
      if (depth === 0) return text.slice(open, i + 1);
    }
  }
  return "";
}

/** clap derive: `#[arg(long)] field: T` and `#[arg(long = "name")]`. */
function rustClap(path: string, text: string, index: LineIndex, out: Candidate[]): void {
  const attr = /#\[\s*(?:arg|clap)\s*\(/g;
  for (let match = attr.exec(text); match !== null; match = attr.exec(text)) {
    // Find the end of this attribute by bracket depth.
    let depth = 0;
    let end = -1;
    for (let i = match.index + 2; i < text.length && i < match.index + 4000; i += 1) {
      const ch = text[i];
      if (ch === "[") depth += 1;
      else if (ch === "]") {
        if (depth === 0) {
          end = i;
          break;
        }
        depth -= 1;
      } else if (ch === '"') {
        // Skip string literal.
        i += 1;
        while (i < text.length && text[i] !== '"') {
          if (text[i] === "\\") i += 1;
          i += 1;
        }
      }
    }
    if (end < 0) continue;
    const body = text.slice(match.index, end + 1);
    const line = lineOf(index, match.index);
    const names: string[] = [];
    const hidden = /\bhide\s*=\s*true\b/.test(body);
    const explicit = /\blong\s*=\s*"([^"]+)"/.exec(body);
    const bareLong = /\blong\b(?!\s*=)/.test(body);
    for (const alias of body.matchAll(/\b(?:visible_alias|alias)\s*=\s*"([^"]+)"/g)) {
      if (alias[1]) names.push(`--${alias[1]}`);
    }
    if (explicit?.[1]) names.push(`--${explicit[1]}`);
    else if (bareLong) {
      // The field this attribute decorates: skip further attributes and doc comments.
      let cursor = end + 1;
      for (let guard = 0; guard < 40; guard += 1) {
        const rest = text.slice(cursor, cursor + 600);
        const skip = /^\s*(?:\/\/[^\n]*\n|#\[[^\]]*\]\s*)/.exec(rest);
        if (!skip) break;
        cursor += skip[0].length;
      }
      const field = /^\s*(?:pub(?:\s*\([^)]*\))?\s+)?((?:r#)?[a-z_][a-z0-9_]*)\s*:/.exec(
        text.slice(cursor, cursor + 300),
      );
      if (field?.[1]) names.push(`--${kebab(field[1])}`);
    }
    for (const name of names) {
      if (!FLAG_NAME.test(name)) continue;
      out.push({
        kind: "flag",
        name,
        basis: "definition",
        extractor: "rust-clap-long",
        ...(hidden ? { hidden } : {}),
        file: path,
        line,
        snippet: snippetAt(text, index, line),
      });
    }
  }
  for (const m of text.matchAll(/\.long\(\s*"([a-z][a-z0-9-]*)"\s*\)/g)) {
    const name = `--${m[1]}`;
    if (!FLAG_NAME.test(name)) continue;
    const line = lineOf(index, m.index);
    out.push({
      kind: "flag",
      name,
      basis: "definition",
      extractor: "rust-clap-long",
      file: path,
      line,
      snippet: snippetAt(text, index, line),
    });
  }
}

/** cobra / pflag / stdlib flag: `Flags().Bool("name", ...)`, `flag.String("name", ...)`. */
function goFlags(path: string, text: string, index: LineIndex, out: Candidate[]): void {
  const re =
    /\b(?:Flags\(\)|PersistentFlags\(\)|flag|pflag|fs|flags|flagSet|cmd\.Flags\(\))\.(?:Bool|String|Int|Int32|Int64|Uint|Uint32|Uint64|Float64|Duration|StringSlice|StringArray|StringToString|IntSlice|Count|Var)(?:Var)?P?\(\s*(?:&?[\w.\[\]]+\s*,\s*)?"([a-z][a-z0-9-]*)"/g;
  for (const m of text.matchAll(re)) {
    const name = `--${m[1]}`;
    if (!FLAG_NAME.test(name)) continue;
    const line = lineOf(index, m.index);
    out.push({
      kind: "flag",
      name,
      basis: "definition",
      extractor: "go-flag",
      file: path,
      line,
      snippet: snippetAt(text, index, line),
    });
  }
}

/** argparse / click / typer: `add_argument("--name")`, `@click.option("--name")`, `typer.Option(..., "--name")`. */
function pythonFlags(path: string, text: string, index: LineIndex, out: Candidate[]): void {
  const call = /\b(?:add_argument|option|Option|add_option)\s*\(/g;
  for (let match = call.exec(text); match !== null; match = call.exec(text)) {
    const window = text.slice(match.index, match.index + 400);
    const head = /^[^)]*?(?=\b(?:help|default|type|action|dest|metavar|nargs|choices|required|env_var|envvar|is_flag|show_default)\s*=|\))/s.exec(
      window,
    );
    const scope = head ? head[0] : window.slice(0, 160);
    const line = lineOf(index, match.index);
    for (const m of scope.matchAll(/["'](--[a-z][a-z0-9-]*)(?:\/--[a-z][a-z0-9-]*)?["']/g)) {
      const name = m[1] as string;
      if (!FLAG_NAME.test(name)) continue;
      out.push({
        kind: "flag",
        name,
        basis: "definition",
        extractor: "python-argparse",
        file: path,
        line,
        snippet: snippetAt(text, index, line),
      });
    }
  }
}

/** commander `.option("-x, --name <v>")` and yargs `.option("name", {...})`. */
function jsFlags(path: string, text: string, index: LineIndex, out: Candidate[]): void {
  const commander =
    /(?:\.(?:option|requiredOption)|\bnew\s+\w*Option)\s*\(\s*["'`](?:-\w,?\s*)?(--[a-z][a-z0-9-]*)/g;
  for (const m of text.matchAll(commander)) {
    const name = m[1] as string;
    if (!FLAG_NAME.test(name)) continue;
    const open = text.indexOf("(", m.index);
    const after = open + balanced(text, open).length;
    const hidden =
      m[0].startsWith("new") && /^(?:\s*\.\w+\([^()]*\))*?\s*\.hideHelp\(\s*\)/.test(text.slice(after, after + 600));
    const line = lineOf(index, m.index);
    out.push({
      kind: "flag",
      name,
      basis: "definition",
      extractor: "js-cli-option",
      ...(hidden ? { hidden } : {}),
      file: path,
      line,
      snippet: snippetAt(text, index, line),
    });
  }
  const yargs = /\.(?:option|positional)\s*\(\s*["'`]([a-z][a-z0-9-]*)["'`]\s*,\s*\{/g;
  for (const m of text.matchAll(yargs)) {
    const name = `--${m[1]}`;
    if (!FLAG_NAME.test(name)) continue;
    // `.positional` declares an argument, not a flag: only `.option` is a flag.
    if (/^\.positional/.test(m[0])) continue;
    const hidden = /\bhidden\s*:\s*true\b/.test(balanced(text, m.index + m[0].length - 1));
    const line = lineOf(index, m.index);
    out.push({
      kind: "flag",
      name,
      basis: "definition",
      extractor: "js-cli-option",
      ...(hidden ? { hidden } : {}),
      file: path,
      line,
      snippet: snippetAt(text, index, line),
    });
  }
  // Effect CLI: `Flag.Boolean("name").pipe(..., Flag.withHidden)`. The module
  // import is required, because `Flag.X("y")` alone could be anything.
  if (!/["'](?:@effect\/cli|effect\/(?:unstable\/)?cli)[^"']*["']/.test(text)) return;
  for (const m of text.matchAll(/\b(?:Flag\.[A-Z]\w*|CliFlag\.[a-z]\w*)\(\s*["'`]([a-z][a-z0-9-]*)["'`]/g)) {
    const name = `--${m[1]}`;
    if (!FLAG_NAME.test(name)) continue;
    const open = text.indexOf("(", m.index);
    const after = open + balanced(text, open).length;
    const pipe = /^\s*\.pipe\(/.exec(text.slice(after, after + 80));
    const hidden = pipe !== null && /\bFlag\.withHidden\b/.test(balanced(text, after + pipe[0].length - 1));
    const line = lineOf(index, m.index);
    out.push({
      kind: "flag",
      name,
      basis: "definition",
      extractor: "effect-cli-flag",
      ...(hidden ? { hidden } : {}),
      file: path,
      line,
      snippet: snippetAt(text, index, line),
    });
  }
}

/* ------------------------------------------------------------------ */
/* Literal extractors                                                  */
/* ------------------------------------------------------------------ */

const ENV_ACCESSORS: RegExp[] = [
  /\bprocess\.env\.([A-Z][A-Z0-9_]{2,})\b/g,
  /\bprocess\.env\[\s*["'`]([A-Z][A-Z0-9_]{2,})["'`]\s*\]/g,
  /\bimport\.meta\.env\.([A-Z][A-Z0-9_]{2,})\b/g,
  /\benv::(?:var|var_os|remove_var|set_var)\(\s*"([A-Z][A-Z0-9_]{2,})"/g,
  /\benv\s*=\s*"([A-Z][A-Z0-9_]{2,})"/g,
  /\b(?:std::)?env!\(\s*"([A-Z][A-Z0-9_]{2,})"/g,
  /\bos\.(?:Getenv|LookupEnv|Setenv|Unsetenv)\(\s*"([A-Z][A-Z0-9_]{2,})"/g,
  /\bos\.environ(?:\.get|\.pop|\.setdefault)?\s*[\[(]\s*["']([A-Z][A-Z0-9_]{2,})["']/g,
  /\bos\.getenv\(\s*["']([A-Z][A-Z0-9_]{2,})["']/g,
  /\b(?:env_var|envvar|env)\s*=\s*["']([A-Z][A-Z0-9_]{2,})["']/g,
  /\bgetenv\(\s*"([A-Z][A-Z0-9_]{2,})"/g,
];

/** Model identifiers of the families this site tracks, as complete quoted literals. */
const MODEL_ID =
  /["'`]((?:claude-(?:opus|sonnet|haiku|fable|mythos|instant|[0-9])[a-z0-9.-]*|gpt-[0-9][a-z0-9.-]*|o[1-9](?:-[a-z0-9.]+)+|gemini-[0-9][a-z0-9.-]*|gemma-?[0-9][a-z0-9.:-]*|text-embedding-[a-z0-9.-]+|grok-[0-9][a-z0-9.-]*|mistral-[a-z0-9.-]+|llama-?[0-9][a-z0-9.:-]*|deepseek-[a-z0-9.-]+|qwen[0-9-][a-z0-9.:-]*))["'`]/g;

const QUOTED_FLAG = /["'`](--[a-z][a-z0-9]*(?:-[a-z0-9]+)*)(?=["'`=\s<[])/g;

export interface ExtractOptions {
  layout: ArtifactLayout;
  envPrefixes: readonly string[];
}

function envPrefixPattern(prefixes: readonly string[]): RegExp | null {
  if (prefixes.length === 0) return null;
  const alternation = prefixes.map((p) => p.replace(/[^A-Z0-9_]/g, "")).filter(Boolean).join("|");
  if (!alternation) return null;
  return new RegExp(`["'\`]((?:${alternation})[A-Z0-9_]*[A-Z0-9])["'\`]`, "g");
}

/** Extract candidates from one text file. */
export function extractFromText(path: string, text: string, options: ExtractOptions): Candidate[] {
  const out: Candidate[] = [];
  const index = buildLineIndex(text);
  const ext = /\.([a-z0-9]+)$/i.exec(path)?.[1]?.toLowerCase() ?? "";

  if (ext === "rs") rustClap(path, text, index, out);
  if (ext === "go") goFlags(path, text, index, out);
  if (ext === "py" || ext === "pyi") pythonFlags(path, text, index, out);
  if (/^(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/.test(ext)) jsFlags(path, text, index, out);

  for (const m of text.matchAll(QUOTED_FLAG)) {
    const name = m[1] as string;
    if (GENERIC_FLAG_NOISE.has(name)) continue;
    const line = lineOf(index, m.index);
    out.push({ kind: "flag", name, basis: "context", file: path, line, snippet: snippetAt(text, index, line) });
  }

  for (const re of ENV_ACCESSORS) {
    for (const m of text.matchAll(re)) {
      const name = m[1] as string;
      if (!ENV_NAME.test(name)) continue;
      const line = lineOf(index, m.index);
      out.push({ kind: "env", name, basis: "context", file: path, line, snippet: snippetAt(text, index, line) });
    }
  }
  const prefixed = envPrefixPattern(options.envPrefixes);
  if (prefixed) {
    for (const m of text.matchAll(prefixed)) {
      const name = m[1] as string;
      if (!ENV_NAME.test(name)) continue;
      const line = lineOf(index, m.index);
      out.push({ kind: "env", name, basis: "context", file: path, line, snippet: snippetAt(text, index, line) });
    }
  }

  for (const m of text.matchAll(MODEL_ID)) {
    const name = m[1] as string;
    if (name.length < 6 || /[.-]$/.test(name)) continue;
    const line = lineOf(index, m.index);
    out.push({ kind: "model-id", name, basis: "context", file: path, line, snippet: snippetAt(text, index, line) });
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* Packed binaries                                                     */
/* ------------------------------------------------------------------ */

/**
 * In a compiled string table literals sit back to back with no delimiter, so
 * a regex token can swallow the start of the next literal. A token is only
 * proposed when BOTH of its ends touch a byte that cannot belong to any
 * neighbouring word: whitespace, a quote, or punctuation that a sentence
 * would put there. run.ts adds the cross-version checks on top.
 */
const PACKED_FLAG = /(?<=[\s"'`(\[=|,:])(--[a-z][a-z0-9]*(?:-[a-z0-9]+)*)(?=[\s"'`)\]=|,<\[]|\.\s)/g;

export function extractFromPackedBinary(
  path: string,
  latin1: string,
  baseOffset: number,
  options: ExtractOptions,
): Candidate[] {
  const out: Candidate[] = [];
  for (const m of latin1.matchAll(PACKED_FLAG)) {
    const name = m[1] as string;
    if (GENERIC_FLAG_NOISE.has(name)) continue;
    out.push({ kind: "flag", name, basis: "string", file: path, offset: baseOffset + m.index });
  }
  if (options.envPrefixes.length > 0) {
    const alternation = options.envPrefixes.map((p) => p.replace(/[^A-Z0-9_]/g, "")).filter(Boolean).join("|");
    const env = new RegExp(
      `(?<=[\\s"'\`(\\[=|,:$\{])((?:${alternation})[A-Z0-9_]*[A-Z0-9])(?=[\\s"'\`)\\]=|,}]|\\.\\s)`,
      "g",
    );
    // "ACME_HOMEACME_TRACE": a second prefix glued to the end of a word is two
    // neighbouring literals read as one name.
    const fused = new RegExp(`[A-Z0-9](?:${alternation})`);
    for (const m of latin1.matchAll(env)) {
      const name = m[1] as string;
      if (!ENV_NAME.test(name) || fused.test(name)) continue;
      out.push({ kind: "env", name, basis: "string", file: path, offset: baseOffset + m.index });
    }
  }
  for (const m of latin1.matchAll(MODEL_ID)) {
    const name = m[1] as string;
    if (name.length < 6 || /[.-]$/.test(name)) continue;
    out.push({ kind: "model-id", name, basis: "string", file: path, offset: baseOffset + m.index });
  }
  return out;
}

/** A file is treated as binary when it has a NUL in its first 8 KiB. */
export function looksBinary(data: Uint8Array): boolean {
  const limit = Math.min(data.length, 8192);
  for (let i = 0; i < limit; i += 1) if (data[i] === 0) return true;
  return false;
}
