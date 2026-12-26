#!/usr/bin/env node
/**
 * Refresh web/redirects/entry-id-redirects.data.ts: old article id → the id the
 * same canonical URL has now (backlog 17).
 *
 * An entry id is sha256(source.id + url). Until the canonical merge kept the
 * published id (withEstablishedIdentity), a URL carried by two sources
 * (openai-blog / openai-news, github-blog-ai / github-copilot, ...) switched id
 * whenever the other source collected it, and the old /e/<id>/ became a 404.
 * This script reads every committed data/index.json on <ref> since <since>,
 * collects the ids each canonical URL was published under, and redirects those
 * that no longer have a page. planRedirects() holds the rules.
 *
 * Existing mappings are kept and re-pointed by URL, so a refresh never loses a
 * redirect that an earlier, wider history window found. The table was filled once
 * with --since 2026-05-07, the day article pages began; the default window only
 * has to find what moved since then.
 *
 * The output is a TypeScript module rather than JSON so that both Node ESM
 * (Playwright imports web/functions/e/[id].ts directly) and the Cloudflare
 * Pages Functions bundler load it without a JSON import attribute, which older
 * wrangler/esbuild versions reject (`Expected ";" but found "with"`). It lives
 * outside web/functions because that folder is part of the Publisher
 * fingerprint (worker/publisher-contract.json): a refresh must not force a
 * Worker rollout.
 *
 * Usage (exit code 0 = current or applied, 2 = a dry run found changes, 1 = error):
 *   npm run redirects:refresh -- --dry-run
 *   npm run redirects:refresh -- --apply
 */
import { execFileSync, spawn } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { canonicalUrlKey } from "../harness/pipeline/url.ts";
import {
  hasUsableDetailSummary,
  isAddressableDetailEntry as hasDetailRoute,
} from "../web/src/lib/detail-addressability.ts";

/**
 * A redirect target should be the page a reader gains something from: one
 * with its summary. Summary-pending entries have a route too since 2026-12-25
 * (detail-addressability.ts), but the planner keeps preferring a summarized
 * page of the same URL, so the rules below and the redirect table are
 * unchanged by that.
 */
const isAddressableDetailEntry = (row) =>
  hasDetailRoute(row) && hasUsableDetailSummary(row);

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const INDEX_PATH = "data/index.json";
const ARCHIVE_DIR = "data/archive/";
const HISTORY_STREAMS = 4;
const MODES = { "--dry-run": "dry-run", "--apply": "apply", "--help": "help", "-h": "help" };

export const OUTPUT_PATH = "web/redirects/entry-id-redirects.data.ts";

/** An input this command must not guess about: reported in one line, nothing is written. */
class RefreshError extends Error {}

export function parseCliArgs(args) {
  const fail = (message) => ({ ok: false, exitCode: 1, message: `ERR: ${message}` });
  const modes = [];
  const options = { ref: "origin/main", since: "2026-11-20", fetch: true };
  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    if (Object.hasOwn(MODES, arg)) {
      modes.push(MODES[arg]);
    } else if (arg === "--no-fetch") {
      options.fetch = false;
    } else if (arg === "--ref" || arg === "--since") {
      const value = args[++index];
      if (!value || value.startsWith("-")) return fail(`${arg} needs a value`);
      options[arg.slice(2)] = value;
    } else {
      return fail(`unknown argument: ${arg}`);
    }
  }
  if (modes.length !== 1) return fail("use exactly one of --dry-run, --apply, or --help");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(options.since) || Number.isNaN(Date.parse(options.since))) {
    return fail(`--since needs a date like 2026-11-20, not ${options.since}`);
  }
  return { ok: true, mode: modes[0], ...options };
}

function usage() {
  console.log("Usage: npm run redirects:refresh -- --dry-run [options]");
  console.log("       npm run redirects:refresh -- --apply [options]");
  console.log("       npm run redirects:refresh -- --help");
  console.log("Options: --ref <ref>          commit to read (default origin/main)");
  console.log("         --since <YYYY-MM-DD> start of the history window (default 2026-11-20)");
  console.log("         --no-fetch           do not fetch origin/<branch> first");
}

function urlKey(url) {
  return canonicalUrlKey(url) ?? url;
}

function addTo(sets, key, value) {
  const set = sets.get(key);
  if (set) set.add(value);
  else sets.set(key, new Set([value]));
}

/**
 * Decide where every id that a URL no longer uses should go.
 *
 * - An id keeps its own page, and gets no redirect, while it is live or has an
 *   addressable row in the warm archive (the rows that web/src/pages/e/[id].astro
 *   builds). A live id counts even while its summary is pending: its page is
 *   about to appear.
 * - The target is an id of the same URL that has a page, the live one first; a
 *   live id whose summary is pending is the target only when no other has one.
 * - With neither, the target is the id of the cold archive row that carries the
 *   summary: it has no page, but the monthly archive lists it, and /e/<id>/
 *   sends the reader to that card (web/functions/_shared/cold-anchor.ts,
 *   docs/08-cold-article-links.md). That id itself gets no redirect.
 * - With none of these, an existing redirect keeps its target and no new one is made.
 * - An id that was published under several URLs gets no new redirect and is no
 *   new target: which article it stands for is unknown. (On 2026-05-07 and
 *   2026-05-15 main's index put 26 ids on another article's URL for a while.)
 * - An existing redirect follows the URL it was made for, even when the history
 *   shows its id under another one.
 *
 * <live> and <archive> are data rows, <idsByUrl> maps a canonical URL to the ids
 * it was published under, <previous> is the current table.
 */
export function planRedirects({ live, archive, idsByUrl, previous }) {
  const liveIds = new Set(live.map((row) => row.id));
  const pageIds = new Set();
  const targetByUrl = new Map();
  const listedByUrl = new Map();
  const archivedById = new Map();
  const archivedByUrl = new Map();
  const knownIds = new Map([...idsByUrl].map(([url, ids]) => [url, new Set(ids)]));

  for (const row of archive) {
    const url = urlKey(row.url);
    archivedById.set(row.id, row);
    archivedByUrl.set(url, row);
    // The archive keeps the established id even when the live index has another.
    addTo(knownIds, url, row.id);
    if (row.archiveTier === "warm" && isAddressableDetailEntry(row)) {
      pageIds.add(row.id);
      targetByUrl.set(url, row.id);
    } else if (row.archiveTier === "cold" && hasUsableDetailSummary(row)) {
      listedByUrl.set(url, row.id);
    }
  }
  for (const row of live) {
    const url = urlKey(row.url);
    const hasPage = isAddressableDetailEntry(row);
    if (hasPage) pageIds.add(row.id);
    if (hasPage || !targetByUrl.has(url)) targetByUrl.set(url, row.id);
  }
  for (const [url, id] of listedByUrl) {
    if (!targetByUrl.has(url)) targetByUrl.set(url, id);
  }
  const urlsById = new Map();
  for (const [url, ids] of knownIds) for (const id of ids) addTo(urlsById, id, url);
  for (const [from, { to, url }] of Object.entries(previous)) {
    addTo(knownIds, url, from);
    addTo(knownIds, url, to);
  }

  const keepsPage = (id) => liveIds.has(id) || pageIds.has(id);
  const isUnclear = (id) => urlsById.get(id)?.size > 1;
  const planned = new Map();
  const undecided = new Set();
  for (const [url, ids] of knownIds) {
    const to = targetByUrl.get(url);
    if (to === undefined) continue;
    for (const from of ids) {
      if (keepsPage(from) || from === to) continue;
      const unclear = [from, to].filter(isUnclear);
      for (const id of unclear) undecided.add(id);
      if (unclear.length === 0) planned.set(from, { to, url });
    }
  }
  for (const [from, { to, url }] of Object.entries(previous)) {
    if (keepsPage(from)) continue;
    const target = targetByUrl.get(url);
    // The archive card of this URL is filed under <from> itself now.
    if (target === from) continue;
    planned.set(from, { to: target === undefined || isUnclear(target) ? to : target, url });
  }

  // A kept target can have moved on under another URL key: point past it.
  const redirects = {};
  for (const from of [...planned.keys()].sort()) {
    const passed = new Set([from]);
    let { to, url } = planned.get(from);
    while (planned.has(to)) {
      if (passed.has(to)) throw new RefreshError(`redirect loop at ${to} (${url})`);
      passed.add(to);
      to = planned.get(to).to;
    }
    redirects[from] = { to, url };
  }

  const archiveTier = (row) => (row ? `archive ${row.archiveTier}` : "not in the data");
  const withoutPage = Object.entries(redirects)
    .filter(([, { to }]) => !pageIds.has(to))
    .map(([from, { to, url }]) => ({
      from,
      to,
      url,
      tier: liveIds.has(to) ? "live, summary pending" : archiveTier(archivedById.get(to)),
    }));

  const targets = new Set(Object.values(redirects).map(({ to }) => to));
  const nowhere = [];
  for (const url of [...knownIds.keys()].sort()) {
    const ids = knownIds.get(url);
    if (ids.size < 2 || targetByUrl.has(url)) continue;
    const row = archivedByUrl.get(url);
    const stranded = [...ids].sort()
      .filter((id) => id !== row?.id && !targets.has(id) && !Object.hasOwn(redirects, id));
    if (stranded.length > 0) {
      nowhere.push({ url, ids: stranded, archivedAs: row?.id ?? null, tier: archiveTier(row) });
    }
  }
  const ambiguous = [...undecided].filter((id) => !Object.hasOwn(redirects, id)).sort()
    .map((id) => ({ id, urls: [...urlsById.get(id)].sort() }));
  return { redirects, withoutPage, nowhere, ambiguous };
}

export function diffRedirects(previous, next) {
  const kept = Object.keys(next).filter((id) => Object.hasOwn(previous, id));
  return {
    added: Object.keys(next).filter((id) => !Object.hasOwn(previous, id)),
    repointed: kept.filter((id) =>
      next[id].to !== previous[id].to || next[id].url !== previous[id].url),
    removed: Object.keys(previous).filter((id) => !Object.hasOwn(next, id)),
  };
}

export function renderRedirectModule(source, redirects) {
  return [
    "// Generated by scripts/generate-entry-id-redirects.mjs; do not edit by hand.",
    "",
    `export const ENTRY_ID_REDIRECTS_SOURCE = ${JSON.stringify(source, null, 2)} as const;`,
    "",
    "export const ENTRY_ID_REDIRECTS_DATA: Readonly<Record<string, { to: string; url: string }>> = "
      + `${JSON.stringify(redirects, null, 2)};`,
    "",
  ].join("\n");
}

/** Parsed, not imported: an import would be cached, and would run the file. */
function readTable(root) {
  const path = join(root, OUTPUT_PATH);
  if (!existsSync(path)) {
    throw new RefreshError(
      `${OUTPUT_PATH} is missing; restore it from git, because it holds redirects that the history no longer shows`,
    );
  }
  const json = readFileSync(path, "utf8")
    .match(/\nexport const ENTRY_ID_REDIRECTS_DATA: .* = (\{[\s\S]*\});\n$/)?.[1];
  const table = json === undefined ? null : parseJson(json, OUTPUT_PATH);
  if (table === null || Object.values(table).some((mapping) =>
    typeof mapping?.to !== "string" || typeof mapping?.url !== "string")) {
    throw new RefreshError(`${OUTPUT_PATH} is not a generated table; restore it from git`);
  }
  return table;
}

function parseJson(text, name) {
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new RefreshError(`${name} is not valid JSON: ${error.message}`, { cause: error });
  }
}

function parseRows(blob, name) {
  const rows = parseJson(blob.toString("utf8"), name)?.entries;
  if (!Array.isArray(rows)) throw new RefreshError(`${name} has no entries array`);
  if (rows.some((row) => typeof row?.id !== "string" || typeof row?.url !== "string")) {
    throw new RefreshError(`${name} has an entry without a string id and url`);
  }
  return rows;
}

/** The environment without an enclosing git hook's repository: <root> decides. */
function gitEnv() {
  const env = { ...process.env };
  for (const name of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR", "GIT_NAMESPACE", "GIT_PREFIX"]) {
    delete env[name];
  }
  return env;
}

function git(root, args) {
  try {
    return execFileSync("git", args, {
      cwd: root,
      env: gitEnv(),
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch (error) {
    throw new RefreshError(`git ${args[0]} failed: ${(error.stderr || error.message).trim()}`, { cause: error });
  }
}

/**
 * Hand the files <names> ("<commit>:<path>") to <onFile> in order, holding one
 * at a time in memory. Anything but a file for every name is an error: a gap in
 * the history would silently cost a redirect.
 */
async function readFiles(root, names, onFile, signal) {
  const child = spawn("git", ["cat-file", "--batch"], { cwd: root, env: gitEnv() });
  let stderr = "";
  child.stderr.setEncoding("utf8").on("data", (text) => { stderr += text; });
  const exited = new Promise((done) => {
    child.on("error", (error) => done(error.message));
    child.on("close", (code, killedBy) => done(code ?? killedBy));
  });
  // When git stops early, its exit status below says why; the broken pipe does not.
  child.stdin.on("error", () => {});
  child.stdin.end(`${names.join("\n")}\n`);

  let chunks = [];
  let buffered = 0;
  let size = null; // of the file being read, null until its header line is complete
  let done = 0;
  const take = (length) => {
    const joined = Buffer.concat(chunks);
    chunks = [joined.subarray(length)];
    buffered = joined.length - length;
    return joined;
  };
  try {
    for await (const chunk of child.stdout) {
      signal?.throwIfAborted();
      chunks.push(chunk);
      buffered += chunk.length;
      while (buffered > 0) {
        if (size === null) {
          const lineEnd = take(0).indexOf("\n");
          if (lineEnd === -1) break;
          const header = take(lineEnd + 1).toString("utf8", 0, lineEnd);
          const [, type, bytes] = header.split(" ");
          if (type !== "blob") throw new RefreshError(`${names[done]} is not a file: git says "${header}"`);
          size = Number(bytes);
        }
        if (buffered < size + 1) break; // git ends every file with a newline
        onFile(take(size + 1).subarray(0, size), names[done]);
        done += 1;
        size = null;
      }
    }
  } catch (error) {
    child.kill();
    await exited;
    throw error;
  }
  const status = await exited;
  if (status !== 0) throw new RefreshError(`git cat-file failed (${status}): ${stderr.trim()}`);
  if (done !== names.length) throw new RefreshError(`git cat-file returned ${done} of ${names.length} files`);
}

/** Canonical URL → every id it had in the index versions <shas>. */
async function readPublishedIds(root, shas) {
  const idsByUrl = new Map();
  const urlById = new Map(); // most rows repeat from commit to commit; skip those
  const onIndex = (blob, name) => {
    for (const { id, url } of parseRows(blob, name)) {
      if (urlById.get(id) === url) continue;
      urlById.set(id, url);
      addTo(idsByUrl, urlKey(url), id);
    }
  };
  // Neighbouring commits share git deltas, so every stream gets one unbroken range.
  const length = Math.ceil(shas.length / HISTORY_STREAMS);
  const failure = new AbortController();
  const streams = [];
  for (let start = 0; start < shas.length; start += length) {
    const names = shas.slice(start, start + length).map((sha) => `${sha}:${INDEX_PATH}`);
    streams.push(readFiles(root, names, onIndex, failure.signal).catch((error) => failure.abort(error)));
  }
  await Promise.all(streams);
  failure.signal.throwIfAborted();
  return idsByUrl;
}

function printByTier(title, items, describe) {
  console.log(`${title}: ${items.length}`);
  for (const tier of [...new Set(items.map((item) => item.tier))].sort()) {
    const group = items.filter((item) => item.tier === tier);
    console.log(`  ${tier}: ${group.length}`);
    for (const item of group) console.log(`    ${describe(item)}`);
  }
}

function printChanges(kind, ids, table) {
  for (const id of ids) console.log(`  ${kind}: ${id} -> ${table[id].to}  ${table[id].url}`);
}

async function refresh(root, { mode, ref, since, fetch }) {
  const previous = readTable(root);
  if (git(root, ["rev-parse", "--is-shallow-repository"]).trim() !== "false") {
    throw new RefreshError("shallow repository: its history is cut off (git fetch --unshallow)");
  }
  // Both names in full: a plain fetch moves origin/<branch> only in a clone that
  // tracks it, and a local branch may be called origin/<branch> too.
  const branch = ref.match(/^origin\/(.+)$/)?.[1];
  const fullRef = branch ? `refs/remotes/origin/${branch}` : ref;
  if (branch && fetch) {
    git(root, ["fetch", "--quiet", "--no-tags", "origin", `+refs/heads/${branch}:${fullRef}`]);
  }
  const sha = git(root, ["rev-parse", "--verify", `${fullRef}^{commit}`]).trim();
  // git reads a bare date as "that day at the current local time", and without
  // --full-history it follows only one side of a merge that kept that side's index.
  const shas = git(root, ["rev-list", "--full-history", `--since=${since}T00:00:00Z`, sha, "--", INDEX_PATH])
    .split("\n").filter(Boolean);
  if (shas.length === 0) throw new RefreshError(`no ${INDEX_PATH} commits on ${ref} since ${since}`);
  const months = git(root, ["ls-tree", "--name-only", sha, ARCHIVE_DIR])
    .split("\n").filter((path) => /\/\d{4}-\d{2}\.json$/.test(path));
  if (months.length === 0) throw new RefreshError(`no monthly files in ${ARCHIVE_DIR} on ${ref}`);

  const idsByUrl = await readPublishedIds(root, shas);
  const current = [];
  await readFiles(root, [INDEX_PATH, ...months].map((path) => `${sha}:${path}`), (blob, name) => {
    current.push(parseRows(blob, name));
  });
  const [live, ...archive] = current;
  const { redirects, withoutPage, nowhere, ambiguous } = planRedirects({
    live, archive: archive.flat(), idsByUrl, previous,
  });

  const { added, repointed, removed } = diffRedirects(previous, redirects);
  const changed = added.length + repointed.length + removed.length > 0;
  console.log(`Entry-id redirects: ${changed ? "CHANGED" : "CURRENT"}`);
  console.log(`Redirects: ${Object.keys(redirects).length} (${added.length} added,`
    + ` ${repointed.length} re-pointed, ${removed.length} removed)`);
  printChanges("added", added, redirects);
  printChanges("re-pointed", repointed, redirects);
  printChanges("removed", removed, previous);
  console.log(`Source: ${ref} ${sha}, ${shas.length} index commits since ${since}`);
  printByTier("Redirects whose target has no page now", withoutPage,
    ({ from, to, url }) => `${from} -> ${to}  ${url}`);
  printByTier("Moved URLs with nowhere to go", nowhere,
    ({ ids, archivedAs, url }) =>
      `${ids.join(", ")}${archivedAs ? ` (archived as ${archivedAs})` : ""}  ${url}`);
  if (ambiguous.length > 0) {
    console.log(`Left out, published under several URLs: ${ambiguous.length}`);
    for (const { id, urls } of ambiguous) console.log(`    ${id}  ${urls.join("  ")}`);
  }

  if (mode === "dry-run") {
    console.log("DRY RUN ONLY: no files written");
    if (changed) console.log("Next: npm run redirects:refresh -- --apply, then put the table in a PR to develop");
    return changed ? 2 : 0;
  }
  // The header alone (a newer sha, more commits) is not worth a diff.
  if (changed) {
    writeFileSync(
      join(root, OUTPUT_PATH),
      renderRedirectModule({ ref, sha, since, indexCommits: shas.length }, redirects),
    );
    console.log(`APPLIED: ${OUTPUT_PATH}`);
  }
  return 0;
}

export async function runCli(args, options = {}) {
  const parsed = parseCliArgs(args);
  if (!parsed.ok) {
    console.error(parsed.message);
    return parsed.exitCode;
  }
  if (parsed.mode === "help") {
    usage();
    return 0;
  }
  try {
    return await refresh(options.root ?? ROOT, parsed);
  } catch (error) {
    if (!(error instanceof RefreshError)) throw error;
    console.error(`ERR: ${error.message}`);
    return 1;
  }
}

const isDirectInvocation =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (isDirectInvocation) {
  process.exitCode = await runCli(process.argv.slice(2));
}
