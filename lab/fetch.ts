/**
 * Artifact download and version discovery.
 *
 * Everything is fetched over HTTPS from the publisher's own distribution
 * point (npm registry, GitHub tag archive, PyPI, Open VSX) and cached by URL.
 * Bytes are only ever handed to archive.ts for in-memory reading.
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ArtifactSource } from "./types.ts";

export class FetchError extends Error {
  constructor(
    message: string,
    readonly url: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = "FetchError";
  }
}

export interface FetchOptions {
  cacheDir: string;
  /** Sent as User-Agent. Generic on purpose: no operator or project detail. */
  userAgent?: string;
  /** Token for api.github.com. Without it the lab makes no GitHub API call at all. */
  githubToken?: string;
}

const DEFAULT_UA = "release-verification-lab/1";
const MAX_ARTIFACT_BYTES = 600 * 1024 * 1024;

function cachePath(cacheDir: string, url: string): string {
  const digest = createHash("sha256").update(url).digest("hex").slice(0, 32);
  return join(cacheDir, digest);
}

async function request(url: string, options: FetchOptions, accept?: string): Promise<Response> {
  const headers: Record<string, string> = { "user-agent": options.userAgent ?? DEFAULT_UA };
  if (accept) headers.accept = accept;
  if (options.githubToken && new URL(url).hostname === "api.github.com") {
    headers.authorization = `Bearer ${options.githubToken}`;
  }
  let lastError: unknown;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const response = await fetch(url, { headers, redirect: "follow" });
      if (response.status >= 500 || response.status === 429) {
        lastError = new FetchError(`HTTP ${response.status}`, url, response.status);
        await new Promise((resolve) => setTimeout(resolve, 1500 * (attempt + 1)));
        continue;
      }
      return response;
    } catch (error) {
      lastError = error;
      await new Promise((resolve) => setTimeout(resolve, 1500 * (attempt + 1)));
    }
  }
  if (lastError instanceof FetchError) throw lastError;
  throw new FetchError(`network error: ${String(lastError)}`, url);
}

/** Download a binary artifact, with an on-disk cache keyed by URL. */
export async function fetchBytes(url: string, options: FetchOptions): Promise<Buffer> {
  mkdirSync(options.cacheDir, { recursive: true });
  const path = cachePath(options.cacheDir, url);
  if (existsSync(path)) return readFileSync(path);
  const response = await request(url, options);
  if (!response.ok) throw new FetchError(`HTTP ${response.status}`, url, response.status);
  const declared = Number(response.headers.get("content-length") ?? "0");
  if (declared > MAX_ARTIFACT_BYTES) {
    throw new FetchError(`artifact too large: ${declared} bytes`, url);
  }
  const data = Buffer.from(await response.arrayBuffer());
  if (data.length > MAX_ARTIFACT_BYTES) throw new FetchError(`artifact too large: ${data.length} bytes`, url);
  const temp = `${path}.${process.pid}.tmp`;
  writeFileSync(temp, data);
  renameSync(temp, path);
  return data;
}

export async function fetchText(url: string, options: FetchOptions, accept?: string): Promise<string> {
  const response = await request(url, options, accept);
  if (!response.ok) throw new FetchError(`HTTP ${response.status}`, url, response.status);
  return await response.text();
}

async function fetchJson(url: string, options: FetchOptions): Promise<unknown> {
  return JSON.parse(await fetchText(url, options, "application/json")) as unknown;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export interface VersionInfo {
  version: string;
  publishedAt?: string;
}

function template(value: string | undefined, version: string): string {
  return (value ?? "{version}").replaceAll("{version}", version);
}

function npmDocUrl(name: string): string {
  return `https://registry.npmjs.org/${name.replace("/", "%2F")}`;
}

const npmDocs = new Map<string, Promise<Record<string, unknown>>>();

function npmDoc(name: string, options: FetchOptions): Promise<Record<string, unknown>> {
  let doc = npmDocs.get(name);
  if (!doc) {
    doc = fetchJson(npmDocUrl(name), options).then((value) => {
      if (!isRecord(value)) throw new FetchError("npm: unexpected registry document", npmDocUrl(name));
      return value;
    });
    npmDocs.set(name, doc);
  }
  return doc;
}

/** Every published version the source knows, unsorted and unfiltered. */
export async function listVersions(source: ArtifactSource, options: FetchOptions): Promise<VersionInfo[]> {
  if (source.kind === "npm") {
    const doc = await npmDoc(source.package, options);
    const versions = isRecord(doc.versions) ? Object.keys(doc.versions) : [];
    const time = isRecord(doc.time) ? doc.time : {};
    const suffix = template(source.versionTemplate, "\u0000").split("\u0000");
    const prefix = suffix[0] ?? "";
    const tail = suffix[1] ?? "";
    const out: VersionInfo[] = [];
    for (const registryVersion of versions) {
      if (!registryVersion.startsWith(prefix) || !registryVersion.endsWith(tail)) continue;
      const version = registryVersion.slice(prefix.length, registryVersion.length - tail.length);
      const publishedAt = time[registryVersion];
      out.push({ version, publishedAt: typeof publishedAt === "string" ? publishedAt : undefined });
    }
    return out;
  }
  if (source.kind === "github-tag" || source.kind === "github-release-asset") {
    // Anonymous git read of a public repository; needs no API access.
    const text = execFileSync(
      "git",
      ["ls-remote", "--tags", "--refs", `https://github.com/${source.repo}.git`],
      { encoding: "utf8", maxBuffer: 64 * 1024 * 1024, timeout: 120_000 },
    );
    const parts = source.tagTemplate.split("{version}");
    const prefix = parts[0] ?? "";
    const tail = parts[1] ?? "";
    const out: VersionInfo[] = [];
    for (const line of text.split("\n")) {
      const ref = line.split("\t")[1];
      if (!ref?.startsWith("refs/tags/")) continue;
      const tag = ref.slice("refs/tags/".length);
      if (!tag.startsWith(prefix) || !tag.endsWith(tail)) continue;
      out.push({ version: tag.slice(prefix.length, tag.length - tail.length) });
    }
    return out;
  }
  if (source.kind === "pypi") {
    const doc = await fetchJson(`https://pypi.org/pypi/${source.package}/json`, options);
    const releases = isRecord(doc) && isRecord(doc.releases) ? doc.releases : {};
    const out: VersionInfo[] = [];
    for (const [version, files] of Object.entries(releases)) {
      if (!Array.isArray(files) || files.length === 0) continue;
      const first = files.find((file) => isRecord(file) && typeof file.upload_time_iso_8601 === "string");
      out.push({
        version,
        publishedAt: isRecord(first) ? (first.upload_time_iso_8601 as string) : undefined,
      });
    }
    return out;
  }
  const doc = await fetchJson(
    `https://open-vsx.org/api/${source.namespace}/${source.name}`,
    options,
  );
  const all = isRecord(doc) && isRecord(doc.allVersions) ? doc.allVersions : {};
  return Object.keys(all)
    .filter((version) => /^\d/.test(version))
    .map((version) => ({ version }));
}

/** The download URL of one version of one artifact. */
export async function resolveArtifactUrl(
  source: ArtifactSource,
  version: string,
  options: FetchOptions,
): Promise<string> {
  if (source.kind === "npm") {
    const registryVersion = template(source.versionTemplate, version);
    const doc = await npmDoc(source.package, options);
    const entry = isRecord(doc.versions) ? doc.versions[registryVersion] : undefined;
    const dist = isRecord(entry) && isRecord(entry.dist) ? entry.dist : undefined;
    const tarball = dist?.tarball;
    if (typeof tarball !== "string" || !tarball.startsWith("https://registry.npmjs.org/")) {
      throw new FetchError(`npm: no tarball for ${source.package}@${registryVersion}`, npmDocUrl(source.package));
    }
    return tarball;
  }
  if (source.kind === "github-tag") {
    const tag = source.tagTemplate.replaceAll("{version}", version);
    return `https://codeload.github.com/${source.repo}/tar.gz/refs/tags/${encodeURIComponent(tag)}`;
  }
  if (source.kind === "github-release-asset") {
    const tag = source.tagTemplate.replaceAll("{version}", version);
    const asset = source.asset.replaceAll("{version}", version);
    return `https://github.com/${source.repo}/releases/download/${encodeURIComponent(tag)}/${encodeURIComponent(asset)}`;
  }
  if (source.kind === "pypi") {
    const url = `https://pypi.org/pypi/${source.package}/${version}/json`;
    const doc = await fetchJson(url, options);
    const urls = isRecord(doc) && Array.isArray(doc.urls) ? doc.urls : [];
    const wanted = source.dist === "sdist" ? "sdist" : "bdist_wheel";
    const file = urls.find((item) => isRecord(item) && item.packagetype === wanted);
    const target = isRecord(file) ? file.url : undefined;
    if (typeof target !== "string" || !target.startsWith("https://files.pythonhosted.org/")) {
      throw new FetchError(`pypi: no ${source.dist} for ${source.package} ${version}`, url);
    }
    return target;
  }
  const url = `https://open-vsx.org/api/${source.namespace}/${source.name}/${version}`;
  const doc = await fetchJson(url, options);
  const files = isRecord(doc) && isRecord(doc.files) ? doc.files : {};
  const download = files.download;
  if (typeof download !== "string" || !download.startsWith("https://open-vsx.org/")) {
    throw new FetchError(`openvsx: no download for ${source.namespace}.${source.name} ${version}`, url);
  }
  return download;
}

/** Compare dotted numeric versions; non-numeric tails sort after the numeric core. */
export function compareVersions(a: string, b: string): number {
  const split = (v: string) => v.split(/[.+-]/).map((part) => (/^\d+$/.test(part) ? Number(part) : part));
  const left = split(a);
  const right = split(b);
  for (let i = 0; i < Math.max(left.length, right.length); i += 1) {
    const x = left[i];
    const y = right[i];
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    if (x === y) continue;
    if (typeof x === "number" && typeof y === "number") return x - y;
    if (typeof x === "number") return 1;
    if (typeof y === "number") return -1;
    return x < y ? -1 : 1;
  }
  return 0;
}
