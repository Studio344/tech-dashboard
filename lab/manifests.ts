/**
 * Structural facts read straight from manifest files.
 *
 * These do not need heuristics: a dependency version is the value of a key in
 * a file both versions ship. Each fact is addressed as (file, key) so the same
 * lookup can be repeated by hand.
 */
import type { CorpusFile } from "./archive.ts";

export interface ManifestFact {
  kind: "dependency" | "config-key";
  file: string;
  /** Address of the value inside the file. */
  key: string;
  /** User-facing name: the package or the dotted setting path. */
  name: string;
  value: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseJson(file: CorpusFile): unknown {
  try {
    return JSON.parse(file.data.toString("utf8")) as unknown;
  } catch {
    return undefined;
  }
}

const NPM_DEP_SECTIONS = ["dependencies", "optionalDependencies", "peerDependencies"] as const;

function npmFacts(file: CorpusFile, out: ManifestFact[]): void {
  const doc = parseJson(file);
  if (!isRecord(doc)) return;
  for (const section of NPM_DEP_SECTIONS) {
    const deps = doc[section];
    if (!isRecord(deps)) continue;
    for (const [name, version] of Object.entries(deps)) {
      if (typeof version !== "string") continue;
      out.push({ kind: "dependency", file: file.path, key: `${section}.${name}`, name, value: version });
    }
  }
  const engines = doc.engines;
  if (isRecord(engines)) {
    for (const [name, version] of Object.entries(engines)) {
      if (typeof version !== "string") continue;
      out.push({ kind: "dependency", file: file.path, key: `engines.${name}`, name: `engines.${name}`, value: version });
    }
  }
}

/**
 * `[workspace.dependencies]` / `[dependencies]` of a Cargo.toml, for entries
 * that pin a version. A full TOML parser is not needed for these two shapes:
 *   name = "1.2"
 *   name = { version = "1.2", ... }
 */
function cargoFacts(file: CorpusFile, out: ManifestFact[]): void {
  const lines = file.data.toString("utf8").split(/\r?\n/);
  let section = "";
  for (const raw of lines) {
    const line = raw.replace(/\s+#.*$/, "").trim();
    const header = /^\[([^\]]+)\]$/.exec(line);
    if (header) {
      section = (header[1] as string).trim();
      continue;
    }
    if (section !== "workspace.dependencies" && section !== "dependencies") continue;
    const simple = /^([A-Za-z0-9_-]+)\s*=\s*"([^"]+)"$/.exec(line);
    const table = /^([A-Za-z0-9_-]+)\s*=\s*\{.*?\bversion\s*=\s*"([^"]+)"/.exec(line);
    const hit = simple ?? table;
    if (!hit) continue;
    const name = hit[1] as string;
    out.push({ kind: "dependency", file: file.path, key: `${section}.${name}`, name, value: hit[2] as string });
  }
}

/** Direct requirements of a go.mod (lines without `// indirect`). */
function goModFacts(file: CorpusFile, out: ManifestFact[]): void {
  const lines = file.data.toString("utf8").split(/\r?\n/);
  let inRequire = false;
  for (const raw of lines) {
    const line = raw.trim();
    if (/^require\s*\($/.test(line)) {
      inRequire = true;
      continue;
    }
    if (inRequire && line === ")") {
      inRequire = false;
      continue;
    }
    const single = /^require\s+(\S+)\s+(\S+)(.*)$/.exec(line);
    const inner = inRequire ? /^(\S+)\s+(\S+)(.*)$/.exec(line) : null;
    const hit = single ?? inner;
    if (!hit || /\/\/\s*indirect/.test(hit[3] ?? "")) continue;
    const name = hit[1] as string;
    out.push({ kind: "dependency", file: file.path, key: `require.${name}`, name, value: hit[2] as string });
  }
  const goVersion = /^go\s+(\S+)$/m.exec(file.data.toString("utf8"));
  if (goVersion?.[1]) {
    out.push({ kind: "dependency", file: file.path, key: "go", name: "go (toolchain)", value: goVersion[1] });
  }
}

/** `dependencies = [ "name>=1.2", ... ]` under `[project]` in pyproject.toml. */
function pyprojectFacts(file: CorpusFile, out: ManifestFact[]): void {
  const text = file.data.toString("utf8");
  const block = /^\[project\]\s*$([\s\S]*?)(?=^\[[^\]]+\]\s*$|(?![\s\S]))/m.exec(text);
  if (!block) return;
  const deps = /^dependencies\s*=\s*\[([\s\S]*?)^\s*\]/m.exec(block[1] as string);
  if (!deps) return;
  for (const m of (deps[1] as string).matchAll(/["']([^"']+)["']/g)) {
    const spec = (m[1] as string).split(";")[0]?.trim() ?? "";
    const parsed = /^([A-Za-z0-9_.-]+)(\[[^\]]*\])?\s*(.*)$/.exec(spec);
    if (!parsed) continue;
    const name = (parsed[1] as string).toLowerCase();
    const constraint = (parsed[3] ?? "").trim() || "*";
    out.push({ kind: "dependency", file: file.path, key: `project.dependencies.${name}`, name, value: constraint });
  }
}

const MAX_SCHEMA_BYTES = 8 * 1024 * 1024;
const MAX_SCHEMA_DEPTH = 12;

/** Flatten a JSON Schema's settings into dotted paths ("tools.sandbox"). */
function schemaPaths(
  node: unknown,
  root: Record<string, unknown>,
  prefix: string,
  depth: number,
  seen: Set<unknown>,
  out: Map<string, string>,
): void {
  if (!isRecord(node) || depth > MAX_SCHEMA_DEPTH) return;
  if (typeof node.$ref === "string" && node.$ref.startsWith("#/")) {
    if (seen.has(node.$ref)) return;
    let target: unknown = root;
    for (const part of node.$ref.slice(2).split("/")) {
      target = isRecord(target) ? target[part.replace(/~1/g, "/").replace(/~0/g, "~")] : undefined;
    }
    const next = new Set(seen);
    next.add(node.$ref);
    schemaPaths(target, root, prefix, depth + 1, next, out);
    return;
  }
  for (const combinator of ["allOf", "anyOf", "oneOf"] as const) {
    const list = node[combinator];
    if (Array.isArray(list)) for (const item of list) schemaPaths(item, root, prefix, depth + 1, seen, out);
  }
  const properties = node.properties;
  if (!isRecord(properties)) return;
  for (const [name, child] of Object.entries(properties)) {
    const path = prefix ? `${prefix}.${name}` : name;
    const type = isRecord(child) && typeof child.type === "string" ? child.type : "";
    if (!out.has(path)) out.set(path, type);
    schemaPaths(child, root, path, depth + 1, seen, out);
  }
}

function schemaFacts(file: CorpusFile, out: ManifestFact[]): void {
  if (file.data.length > MAX_SCHEMA_BYTES) return;
  const doc = parseJson(file);
  if (!isRecord(doc)) return;
  if (!isRecord(doc.properties) || (typeof doc.$schema !== "string" && !isRecord(doc.definitions) && !isRecord(doc.$defs))) {
    return;
  }
  const paths = new Map<string, string>();
  schemaPaths(doc, doc, "", 0, new Set(), paths);
  for (const [path, type] of paths) {
    out.push({ kind: "config-key", file: file.path, key: path, name: path, value: type || "present" });
  }
}

const SKIP_DIR = /(^|\/)(node_modules|vendor|third[-_]party|tests?|__tests__|testdata|fixtures?|examples?|samples?)(\/|$)/i;

export interface ManifestOptions {
  /** Exact paths of dependency manifests. Defaults to the ones at the archive root. */
  manifestPaths?: readonly string[];
  /** Schema files to flatten. Defaults to any `*schema*.json` outside test or vendored trees. */
  schemaFiles?: readonly RegExp[];
}

const DEFAULT_MANIFESTS = ["package.json", "Cargo.toml", "go.mod", "pyproject.toml"];

/**
 * Only named manifests are read (by default the ones at the archive root), so
 * a monorepo's hundreds of package.json files do not turn into hundreds of
 * near-identical dependency claims.
 */
export function extractManifestFacts(files: readonly CorpusFile[], options: ManifestOptions = {}): ManifestFact[] {
  const out: ManifestFact[] = [];
  const manifests = new Set(options.manifestPaths ?? DEFAULT_MANIFESTS);
  const schemaFiles = options.schemaFiles ?? [];
  for (const file of files) {
    const path = file.path;
    const base = path.split("/").pop() ?? path;
    if (manifests.has(path)) {
      if (base === "package.json") npmFacts(file, out);
      else if (base === "Cargo.toml") cargoFacts(file, out);
      else if (base === "go.mod") goModFacts(file, out);
      else if (base === "pyproject.toml") pyprojectFacts(file, out);
      continue;
    }
    if (schemaFiles.length > 0) {
      if (schemaFiles.some((re) => re.test(path))) schemaFacts(file, out);
    } else if (/schema[^/]*\.json$/i.test(path) && !SKIP_DIR.test(path)) schemaFacts(file, out);
  }
  return out;
}
