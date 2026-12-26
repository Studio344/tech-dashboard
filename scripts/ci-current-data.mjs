import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  appendFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { readBodyStorageSnapshot } from "./body-storage-node.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SHA_RE = /^[0-9a-f]{40}$/;
const DIGEST_RE = /^[0-9a-f]{64}$/;
const ARCHIVE_PATH_RE = /^data\/archive\/(?:_index|\d{4}-\d{2})\.json$/;
const BODY_SHARD_PATH_RE = /^data\/bodies-[0-3]\.json$/;
const BODY_SHARD_PATHS = Array.from({ length: 4 }, (_, index) => `data/bodies-${index}.json`);
const SNAPSHOT_PATH_RE = /^data\/(?:index|bodies|stats|approved-entries)\.json$/;
const REQUIRED_PATHS = [
  "data/approved-entries.json",
  "data/archive/_index.json",
  "data/bodies.json",
  "data/index.json",
  "data/stats.json",
];
export const MAX_DATA_AGE_HOURS = 36;

const ABSENT = "absent";

function gitEnv() {
  const env = { ...process.env };
  for (const key of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR", "GIT_NAMESPACE", "GIT_PREFIX"]) {
    delete env[key];
  }
  return env;
}

function git(root, args, buffer = false) {
  return execFileSync("git", args, {
    cwd: root,
    env: gitEnv(),
    encoding: buffer ? null : "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
}

function digest(contents) {
  return createHash("sha256").update(contents).digest("hex");
}

function assertSha(value, label) {
  if (typeof value !== "string" || !SHA_RE.test(value)) {
    throw new Error(`CI data snapshot: invalid ${label}`);
  }
  return value;
}

function snapshotPath(path) {
  return SNAPSHOT_PATH_RE.test(path) || BODY_SHARD_PATH_RE.test(path) || ARCHIVE_PATH_RE.test(path);
}

export function assertFreshIndex(contents, now = Date.now()) {
  let data;
  try {
    data = JSON.parse(contents.toString("utf8"));
  } catch {
    throw new Error("CI data snapshot: invalid main data/index.json");
  }
  const generatedAt = data?.generatedAt;
  const timestamp = typeof generatedAt === "string" ? Date.parse(generatedAt) : NaN;
  if (!Number.isFinite(timestamp) || new Date(timestamp).toISOString() !== generatedAt) {
    throw new Error("CI data snapshot: main index is missing a UTC generatedAt");
  }
  const ageHours = (now - timestamp) / 3_600_000;
  if (ageHours > MAX_DATA_AGE_HOURS || ageHours < -5 / 60) {
    throw new Error(`CI data snapshot: remote main index is stale or future-dated (${ageHours.toFixed(2)} hours)`);
  }
  return generatedAt;
}

export function assertSnapshotPaths(paths) {
  const shardCount = paths.filter((path) => BODY_SHARD_PATH_RE.test(path)).length;
  if (new Set(paths).size !== paths.length
    || paths.some((path) => !snapshotPath(path))
    || REQUIRED_PATHS.some((path) => !paths.includes(path))
    || (shardCount !== 0 && shardCount !== BODY_SHARD_PATHS.length)) {
    throw new Error("CI data snapshot: incomplete or unexpected main data paths");
  }
  return [...paths].sort();
}

export function assertNoGeneratedEdits(paths) {
  const conflicts = paths.filter((path) =>
    snapshotPath(path) || /^data\/bodies-[^/]+\.json$/.test(path) || path.startsWith("data/archive/")
  );
  if (conflicts.length) {
    throw new Error(`CI data snapshot: refusing to replace PR-modified data: ${conflicts.join(", ")}`);
  }
}

function listGitPaths(root, ref, pathspecs) {
  return git(root, ["ls-tree", "-r", "-z", "--name-only", ref, "--", ...pathspecs])
    .split("\0").filter(Boolean);
}

// Returns the given paths whose state at `headSha` (file mode plus blob, or
// absence) never existed at that same path anywhere in `mainSha`'s history.
// Paths are passed as literal pathspecs so a name with glob characters cannot
// match a sibling, and renames stay an add plus a delete on both sides.
function pathsOutsideMainHistory(root, headSha, mainSha, paths) {
  if (!paths.length) return [];
  const headStates = new Map();
  for (const record of git(root, ["--literal-pathspecs", "ls-tree", "-r", "-z", headSha, "--", ...paths])
    .split("\0").filter(Boolean)) {
    const tab = record.indexOf("\t");
    const [mode, , blob] = record.slice(0, tab).split(" ");
    headStates.set(record.slice(tab + 1), `${mode} ${blob}`);
  }
  // `-m` diffs a merge against each parent, so a version that reached main
  // only through a merge commit is still listed; root commits are listed too.
  const tokens = execFileSync("git", [
    "-c", "log.showRoot=true", "--literal-pathspecs", "log", "--raw", "-m", "--no-renames",
    "--no-abbrev", "--format=", "-z", mainSha, "--", ...paths,
  ], { cwd: root, env: gitEnv(), encoding: "utf8", maxBuffer: 512 * 1024 * 1024 }).split("\0");
  const mainStates = new Set();
  for (let index = 0; index < tokens.length; index += 1) {
    const match = /^\s*:\d{6} (\d{6}) [0-9a-f]+ ([0-9a-f]+) ([A-Z])/.exec(tokens[index]);
    if (!match) continue;
    index += 1;
    mainStates.add(`${tokens[index]}\0${match[3] === "D" ? ABSENT : `${match[1]} ${match[2]}`}`);
  }
  return paths.filter((path) => !mainStates.has(`${path}\0${headStates.get(path) ?? ABSENT}`));
}

function readGitFile(root, ref, path) {
  const mode = git(root, ["ls-tree", ref, "--", path]).trim().split(/\s+/)[0];
  if (mode !== "100644") {
    throw new Error(`CI data snapshot: ${path} is not a regular tracked JSON file`);
  }
  return git(root, ["show", `${ref}:${path}`], true);
}

function validateBodySnapshot(files) {
  const indexContent = files.get("data/index.json");
  const legacyContent = files.get("data/bodies.json");
  if (!indexContent || !legacyContent) {
    throw new Error("CI data snapshot: body storage files are missing");
  }
  let index;
  try {
    index = JSON.parse(indexContent.toString("utf8"));
  } catch {
    throw new Error("CI data snapshot: invalid main data/index.json");
  }
  readBodyStorageSnapshot(
    index,
    legacyContent.toString("utf8"),
    BODY_SHARD_PATHS.map((path) => files.get(path)?.toString("utf8") ?? null),
  );
}

function walkFiles(root, prefix = "") {
  return readdirSync(join(root, prefix), { withFileTypes: true }).flatMap((item) => {
    const path = prefix ? `${prefix}/${item.name}` : item.name;
    if (item.isDirectory()) return walkFiles(root, path);
    if (!item.isFile() || item.isSymbolicLink()) {
      throw new Error(`CI data snapshot: non-regular artifact member ${path}`);
    }
    return [path];
  });
}

function readSnapshot(root, expectedMainSha, now) {
  if (!existsSync(root) || !lstatSync(root).isDirectory() || lstatSync(root).isSymbolicLink()) {
    throw new Error("CI data snapshot: artifact directory is missing or unsafe");
  }
  const manifestPath = join(root, "snapshot.json");
  if (!existsSync(manifestPath) || !lstatSync(manifestPath).isFile()
    || lstatSync(manifestPath).isSymbolicLink()) {
    throw new Error("CI data snapshot: artifact manifest is missing or unsafe");
  }
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  if (manifest?.schemaVersion !== 1 || !SHA_RE.test(manifest.headSha)
    || manifest.mainSha !== assertSha(expectedMainSha, "expected main SHA")
    || !manifest.files || typeof manifest.files !== "object" || Array.isArray(manifest.files)) {
    throw new Error("CI data snapshot: artifact identity is invalid");
  }
  const paths = assertSnapshotPaths(Object.keys(manifest.files));
  const actual = walkFiles(root).sort();
  if (JSON.stringify(actual) !== JSON.stringify(["snapshot.json", ...paths].sort())) {
    throw new Error("CI data snapshot: artifact file inventory differs from manifest");
  }
  for (const path of paths) {
    if (!DIGEST_RE.test(manifest.files[path])
      || digest(readFileSync(join(root, path))) !== manifest.files[path]) {
      throw new Error(`CI data snapshot: digest mismatch for ${path}`);
    }
  }
  if (assertFreshIndex(readFileSync(join(root, "data/index.json")), now) !== manifest.generatedAt) {
    throw new Error("CI data snapshot: generatedAt differs from manifest");
  }
  validateBodySnapshot(new Map(
    ["data/index.json", "data/bodies.json", ...BODY_SHARD_PATHS.filter((path) => paths.includes(path))]
      .map((path) => [path, readFileSync(join(root, path))]),
  ));
  return { manifest, paths };
}

export function prepareCurrentData(root, snapshotRoot, baseSha, now = Date.now()) {
  const base = assertSha(baseSha, "base SHA");
  const destination = resolve(snapshotRoot);
  if (!isAbsolute(snapshotRoot) || destination === root || relative(root, destination) === ""
    || (!relative(root, destination).startsWith(`..${sep}`) && relative(root, destination) !== "..")
    || existsSync(destination)) {
    throw new Error("CI data snapshot: output must be a new directory outside the checkout");
  }
  const headSha = assertSha(git(root, ["rev-parse", "HEAD"]).trim(), "checkout HEAD");
  git(root, ["cat-file", "-e", `${base}^{commit}`]);
  git(root, ["fetch", "--quiet", "--no-tags", "origin", "main"]);
  const mainSha = assertSha(git(root, ["rev-parse", "FETCH_HEAD"]).trim(), "remote main SHA");
  // The integration base can lag hundreds of main's data-only commits. A
  // branch based on main has not edited generated data just because its PR
  // differs from develop; inspect only changes since its shared main ancestor.
  const commonMain = assertSha(git(root, ["merge-base", headSha, mainSha]).trim(), "common main SHA");
  const diffPaths = (from) => git(root, ["diff", "--no-renames", "--name-only", from, headSha, "--", "data"])
    .split("\n").filter(Boolean);
  // A backsync brings main's data commits into the integration branch without
  // moving the merge base, so those paths differ from the ancestor while
  // holding bytes main itself produced. Main keeps publishing afterwards, so
  // the backsynced bytes soon stop matching current main as well. A path is an
  // edit the snapshot would mask only when it differs from the ancestor, from
  // current main, and from every version main's history holds for that path.
  const differsFromMain = new Set(diffPaths(mainSha));
  const changed = diffPaths(commonMain).filter((path) => differsFromMain.has(path));
  assertNoGeneratedEdits(pathsOutsideMainHistory(root, headSha, mainSha, changed));
  const dataPaths = listGitPaths(root, mainSha, ["data"])
    .filter((path) => path.startsWith("data/archive/") || /^data\/bodies-.*\.json$/.test(path));
  const paths = assertSnapshotPaths([
    ...REQUIRED_PATHS.filter((path) => path !== "data/archive/_index.json"),
    ...dataPaths,
  ]);
  const contents = new Map(paths.map((path) => [path, readGitFile(root, mainSha, path)]));
  const generatedAt = assertFreshIndex(contents.get("data/index.json"), now);
  validateBodySnapshot(contents);
  const manifest = {
    schemaVersion: 1,
    headSha,
    mainSha,
    generatedAt,
    files: Object.fromEntries(paths.map((path) => [path, digest(contents.get(path))])),
  };
  mkdirSync(destination);
  for (const [path, value] of contents) {
    const target = join(destination, path);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, value, { flag: "wx" });
  }
  writeFileSync(join(destination, "snapshot.json"), `${JSON.stringify(manifest, null, 2)}\n`, { flag: "wx" });
  readSnapshot(destination, mainSha, now);
  return manifest;
}

export function applyCurrentData(root, snapshotRoot, expectedMainSha, now = Date.now()) {
  const { manifest, paths } = readSnapshot(resolve(snapshotRoot), expectedMainSha, now);
  if (git(root, ["rev-parse", "HEAD"]).trim() !== manifest.headSha) {
    throw new Error("CI data snapshot: checkout HEAD changed after snapshot capture");
  }
  const trackedPaths = [
    "data/index.json", "data/bodies.json", "data/stats.json",
    "data/approved-entries.json", "data/archive", ...BODY_SHARD_PATHS,
  ];
  if (git(root, ["status", "--porcelain=v1", "--untracked-files=all", "--", ...trackedPaths]).trim()) {
    throw new Error("CI data snapshot: checkout generated data was edited before hydration");
  }
  const archiveDir = join(root, "data/archive");
  const existingArchive = readdirSync(archiveDir, { withFileTypes: true }).map((item) => {
    if (!item.isFile() || item.isSymbolicLink() || !ARCHIVE_PATH_RE.test(`data/archive/${item.name}`)) {
      throw new Error(`CI data snapshot: unsafe checkout archive member ${item.name}`);
    }
    return `data/archive/${item.name}`;
  });
  const required = new Set(paths);
  for (const path of BODY_SHARD_PATHS) {
    if (!required.has(path) && existsSync(join(root, path))) rmSync(join(root, path));
  }
  for (const path of existingArchive) {
    if (!required.has(path)) rmSync(join(root, path));
  }
  for (const path of paths) {
    const target = join(root, path);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, readFileSync(join(snapshotRoot, path)));
    if (digest(readFileSync(target)) !== manifest.files[path]) {
      throw new Error(`CI data snapshot: hydration failed for ${path}`);
    }
  }
  const finalArchive = readdirSync(archiveDir).map((name) => `data/archive/${name}`).sort();
  if (JSON.stringify(finalArchive) !== JSON.stringify(paths.filter((path) => path.startsWith("data/archive/")))) {
    throw new Error("CI data snapshot: hydrated archive is not the pinned main archive");
  }
  return manifest;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const [mode, snapshotRoot, revision] = process.argv.slice(2);
    if (process.argv.length !== 5 || !["prepare", "apply"].includes(mode)) {
      throw new Error("usage: node scripts/ci-current-data.mjs <prepare|apply> <artifact-dir> <base-SHA|main-SHA>");
    }
    const manifest = mode === "prepare"
      ? prepareCurrentData(ROOT, snapshotRoot, revision)
      : applyCurrentData(ROOT, snapshotRoot, revision);
    if (mode === "prepare" && process.env.GITHUB_OUTPUT) {
      appendFileSync(process.env.GITHUB_OUTPUT, `main_sha=${manifest.mainSha}\n`);
    }
    console.log(`CI data snapshot: ${mode} ${manifest.mainSha} (${Object.keys(manifest.files).length} files, ${manifest.generatedAt})`);
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
