#!/usr/bin/env node
/**
 * Build web/functions/_shared/entry-id-redirects.json: old article id → the
 * id the same canonical URL has now (backlog 17).
 *
 * An entry id is sha256(source.id + url). Until the canonical merge kept the
 * published id (withEstablishedIdentity), a URL carried by two sources
 * (openai-blog / openai-news, github-blog-ai / github-copilot, ...) switched id
 * whenever the other source collected it, and the old /e/<id>/ became a 404.
 * This script reads every committed data/index.json on <ref> since <since>,
 * finds canonical URLs that were published under more than one id, and maps
 * each id that no longer exists in <ref>'s data (index + archive) to the id
 * the URL has in <ref>'s data/index.json.
 *
 * Existing mappings are kept and re-pointed by URL, so a regeneration never
 * loses a redirect that an earlier, wider history window found. A mapping
 * whose URL left <ref>'s index keeps its previous target.
 *
 * Reads git history only; writes one JSON file. No network.
 *
 * Usage:
 *   npx tsx scripts/generate-entry-id-redirects.mjs --ref origin/main --since 2026-11-20
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { canonicalUrlKey } from "../harness/pipeline/url.ts";

const OUTPUT = "web/functions/_shared/entry-id-redirects.json";

function arg(name, fallback) {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? process.argv[index + 1] : fallback;
}

const ref = arg("ref", "origin/main");
const since = arg("since", "2026-11-20");

function git(args) {
  return execFileSync("git", args, { maxBuffer: 1 << 30, encoding: "utf8" });
}

function urlKey(url) {
  return canonicalUrlKey(url) ?? url;
}

const refSha = git(["rev-parse", ref]).trim();
const shas = git(["rev-list", `--since=${since}`, refSha, "--", "data/index.json"])
  .trim().split("\n").filter(Boolean);
if (shas.length === 0) throw new Error(`no data/index.json commits on ${ref} since ${since}`);

/** canonical URL key → Set of ids it was published under */
const idsByKey = new Map();
for (const sha of shas) {
  const index = JSON.parse(git(["show", `${sha}:data/index.json`]));
  for (const entry of index.entries) {
    const key = urlKey(entry.url);
    const ids = idsByKey.get(key) ?? new Set();
    ids.add(entry.id);
    idsByKey.set(key, ids);
  }
}

const current = JSON.parse(git(["show", `${refSha}:data/index.json`]));
const currentIdByKey = new Map(current.entries.map((entry) => [urlKey(entry.url), entry.id]));
const idsInData = new Set(current.entries.map((entry) => entry.id));
const archiveFiles = git(["ls-tree", "--name-only", refSha, "data/archive/"])
  .trim().split("\n").filter((path) => /\/\d{4}-\d{2}\.json$/.test(path));
for (const path of archiveFiles) {
  for (const entry of JSON.parse(git(["show", `${refSha}:${path}`])).entries) idsInData.add(entry.id);
}

const previous = existsSync(OUTPUT) ? JSON.parse(readFileSync(OUTPUT, "utf8")).redirects : {};
const redirects = {};
for (const [from, { url }] of Object.entries(previous)) {
  if (idsInData.has(from)) continue;
  const to = currentIdByKey.get(url) ?? previous[from].to;
  if (to !== from) redirects[from] = { to, url };
}
let skippedNotInIndex = 0;
for (const [key, ids] of idsByKey) {
  if (ids.size < 2) continue;
  const to = currentIdByKey.get(key);
  if (!to) {
    skippedNotInIndex++;
    continue;
  }
  for (const from of ids) {
    if (from === to || idsInData.has(from)) continue;
    redirects[from] = { to, url: key };
  }
}

const sorted = Object.fromEntries(Object.entries(redirects).sort(([a], [b]) => a.localeCompare(b)));
writeFileSync(OUTPUT, `${JSON.stringify({
  source: { ref, sha: refSha, since, indexCommits: shas.length },
  redirects: sorted,
}, null, 2)}\n`);
console.log(
  `[entry-id-redirects] ${Object.keys(sorted).length} redirects from ${shas.length} index commits`
  + ` (${skippedNotInIndex} multi-id URLs skipped: not in ${ref} data/index.json)`,
);
