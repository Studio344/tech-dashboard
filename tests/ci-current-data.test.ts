import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { describe, expect, it } from "vitest";
import { bodyShardDigests } from "../web/src/lib/body-shard-integrity.ts";
import {
  applyCurrentData,
  assertFreshIndex,
  assertNoGeneratedEdits,
  assertSnapshotPaths,
  prepareCurrentData,
} from "../scripts/ci-current-data.mjs";

const required = [
  "data/approved-entries.json",
  "data/archive/_index.json",
  "data/bodies.json",
  "data/index.json",
  "data/stats.json",
];
const shards = Array.from({ length: 4 }, (_, index) => `data/bodies-${index}.json`);
const cleanGitEnv = Object.fromEntries(
  Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_")),
);

function git(root: string, ...args: string[]): string {
  return execFileSync("git", args, {
    cwd: root,
    encoding: "utf8",
    env: cleanGitEnv,
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

function write(root: string, path: string, contents: string): void {
  const file = join(root, path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, contents);
}

function json(root: string, path: string, value: unknown): void {
  write(root, path, `${JSON.stringify(value)}\n`);
}

function setup(mainAgeMs = 60_000) {
  const directory = mkdtempSync(join(tmpdir(), "techdb-ci-data-"));
  const root = join(directory, "repo");
  const remote = join(directory, "remote.git");
  const snapshot = join(directory, "snapshot");
  mkdirSync(root);
  git(root, "init", "-q", "-b", "main");
  git(root, "config", "user.name", "Fixture");
  git(root, "config", "user.email", "fixture@example.invalid");
  git(root, "init", "--bare", "-q", remote);
  git(root, "remote", "add", "origin", remote);

  const oldClock = new Date(Date.now() - 200 * 3_600_000).toISOString();
  json(root, "data/index.json", { generatedAt: oldClock, count: 0, entries: [] });
  json(root, "data/bodies.json", { generatedAt: oldClock, count: 0, bodies: {} });
  json(root, "data/stats.json", { generatedAt: oldClock, totals: {} });
  json(root, "data/approved-entries.json", { version: 1, approvals: [] });
  json(root, "data/archive/_index.json", { generatedAt: oldClock, months: ["2026-08"] });
  json(root, "data/archive/2026-08.json", { month: "2026-08", entries: [] });
  git(root, "add", "data");
  git(root, "commit", "-qm", "old develop data");
  const baseSha = git(root, "rev-parse", "HEAD");
  git(root, "branch", "develop");

  const mainClock = new Date(Date.now() - mainAgeMs).toISOString();
  json(root, "data/index.json", { generatedAt: mainClock, count: 0, entries: [] });
  json(root, "data/bodies.json", { generatedAt: mainClock, count: 0, bodies: {} });
  json(root, "data/stats.json", { generatedAt: mainClock, totals: {} });
  json(root, "data/archive/_index.json", { generatedAt: mainClock, months: ["2026-09"] });
  rmSync(join(root, "data/archive/2026-08.json"));
  json(root, "data/archive/2026-09.json", { month: "2026-09", entries: [] });
  git(root, "add", "-A", "data");
  git(root, "commit", "-qm", "fresh main snapshot");
  const mainSha = git(root, "rev-parse", "HEAD");
  git(root, "push", "-q", "origin", "main");

  git(root, "switch", "-q", "-c", "tracker", "develop");
  const seed = '{"schemaVersion":1,"initializedAt":null}\n';
  write(root, "data/updates/_index.json", seed);
  write(root, "feature.txt", "tracker code\n");
  git(root, "add", "data/updates/_index.json", "feature.txt");
  git(root, "commit", "-qm", "add tracker seed and code");
  return { directory, root, snapshot, baseSha, mainSha, mainClock, seed };
}

describe("immutable main data for feature-branch CI", () => {
  it("keeps the 36-hour freshness gate and rejects malformed or future dates", () => {
    const generatedAt = "2026-09-25T00:00:00.000Z";
    const time = Date.parse(generatedAt);
    const index = JSON.stringify({ generatedAt });
    expect(assertFreshIndex(index, time + 36 * 3_600_000)).toBe(generatedAt);
    expect(() => assertFreshIndex(index, time + 36 * 3_600_000 + 1)).toThrow(/stale/);
    expect(() => assertFreshIndex(index, time - 5 * 60_000 - 1)).toThrow(/future-dated/);
    expect(() => assertFreshIndex('{"generatedAt":"invalid"}', time)).toThrow(/UTC generatedAt/);
  });

  it("only accepts an exact generated-data inventory, leaving the update seed outside it", () => {
    expect(assertSnapshotPaths([...required, "data/archive/2026-09.json"])).toHaveLength(6);
    expect(assertSnapshotPaths([...required, ...shards, "data/archive/2026-09.json"])).toHaveLength(10);
    expect(() => assertSnapshotPaths([...required, shards[0]!, "data/archive/2026-09.json"]))
      .toThrow(/incomplete/);
    expect(() => assertSnapshotPaths(required.slice(1))).toThrow(/incomplete/);
    expect(() => assertSnapshotPaths([...required, "data/archive/../updates/_index.json"]))
      .toThrow(/unexpected/);
    expect(() => assertSnapshotPaths([...required, "data/updates/_index.json"]))
      .toThrow(/unexpected/);
    expect(() => assertNoGeneratedEdits(["data/updates/_index.json"])).not.toThrow();
    expect(() => assertNoGeneratedEdits(["data/index.json"])).toThrow(/refusing to replace/);
    expect(() => assertNoGeneratedEdits(["data/bodies-0.json"])).toThrow(/refusing to replace/);
    expect(() => assertNoGeneratedEdits(["data/bodies-4.json"])).toThrow(/refusing to replace/);
    expect(() => assertNoGeneratedEdits(["data/approved-entries.json"])).toThrow(/refusing to replace/);
    expect(() => assertNoGeneratedEdits(["data/archive/2026-09.json"])).toThrow(/refusing to replace/);
  });

  it("uses one fresh main SHA across all generated files while preserving the tracker seed", () => {
    const fixture = setup();
    try {
      const manifest = prepareCurrentData(fixture.root, fixture.snapshot, fixture.baseSha);
      expect(manifest.mainSha).toBe(fixture.mainSha);
      expect(manifest.generatedAt).toBe(fixture.mainClock);
      expect(Object.keys(manifest.files)).toEqual([
        "data/approved-entries.json",
        "data/archive/2026-09.json",
        "data/archive/_index.json",
        "data/bodies.json",
        "data/index.json",
        "data/stats.json",
      ]);
      expect(Object.keys(manifest.files)).not.toContain("data/updates/_index.json");

      const applied = applyCurrentData(fixture.root, fixture.snapshot, fixture.mainSha);
      expect(applied.mainSha).toBe(fixture.mainSha);
      expect(readFileSync(join(fixture.root, "data/index.json"), "utf8"))
        .toBe(readFileSync(join(fixture.snapshot, "data/index.json"), "utf8"));
      expect(existsSync(join(fixture.root, "data/archive/2026-08.json"))).toBe(false);
      expect(existsSync(join(fixture.root, "data/archive/2026-09.json"))).toBe(true);
      expect(readFileSync(join(fixture.root, "data/updates/_index.json"), "utf8")).toBe(fixture.seed);
      expect(git(fixture.root, "rev-parse", "HEAD"))
        .not.toBe(fixture.mainSha);
    } finally {
      rmSync(fixture.directory, { recursive: true, force: true });
    }
  }, 20_000);

  it("pins all four shard files when main has migrated, never a partial set", () => {
    const fixture = setup();
    try {
      git(fixture.root, "switch", "-q", "main");
      for (const path of shards) {
        json(fixture.root, path, { generatedAt: fixture.mainClock, count: 0, bodies: {} });
      }
      const contents = shards.map((path) => readFileSync(join(fixture.root, path), "utf8"));
      json(fixture.root, "data/index.json", {
        generatedAt: fixture.mainClock,
        count: 0,
        entries: [],
        health: {
          bodyStorageMode: "shards-v1",
          bodyShardDigests: bodyShardDigests(contents),
        },
      });
      git(fixture.root, "add", "data/index.json", ...shards);
      git(fixture.root, "commit", "-qm", "migrate four body shards");
      git(fixture.root, "push", "-q", "origin", "main");
      const migratedSha = git(fixture.root, "rev-parse", "HEAD");
      git(fixture.root, "switch", "-q", "tracker");

      const manifest = prepareCurrentData(fixture.root, fixture.snapshot, fixture.baseSha);
      expect(manifest.mainSha).toBe(migratedSha);
      expect(shards.every((path) => path in manifest.files)).toBe(true);
      applyCurrentData(fixture.root, fixture.snapshot, migratedSha);
      for (const path of shards) {
        expect(readFileSync(join(fixture.root, path), "utf8"))
          .toBe(readFileSync(join(fixture.snapshot, path), "utf8"));
      }
    } finally {
      rmSync(fixture.directory, { recursive: true, force: true });
    }
  }, 20_000);

  it("rejects a main snapshot that lost all shards or has stale shard bytes", () => {
    const fixture = setup();
    try {
      git(fixture.root, "switch", "-q", "main");
      json(fixture.root, "data/index.json", {
        generatedAt: fixture.mainClock,
        count: 0,
        entries: [],
        health: { bodyStorageMode: "shards-v1" },
      });
      git(fixture.root, "add", "data/index.json");
      git(fixture.root, "commit", "-qm", "index expects body shards");
      git(fixture.root, "push", "-q", "origin", "main");
      git(fixture.root, "switch", "-q", "tracker");
      expect(() => prepareCurrentData(fixture.root, fixture.snapshot, fixture.baseSha))
        .toThrow(/body shards required by the index/);
      expect(existsSync(fixture.snapshot)).toBe(false);
    } finally {
      rmSync(fixture.directory, { recursive: true, force: true });
    }
  }, 20_000);

  it("rejects a complete but mixed main shard set before copying any files", () => {
    const fixture = setup();
    try {
      git(fixture.root, "switch", "-q", "main");
      for (const path of shards) {
        json(fixture.root, path, { generatedAt: fixture.mainClock, count: 0, bodies: {} });
      }
      const contents = shards.map((path) => readFileSync(join(fixture.root, path), "utf8"));
      json(fixture.root, "data/index.json", {
        generatedAt: fixture.mainClock,
        count: 0,
        entries: [],
        health: {
          bodyStorageMode: "shards-v1",
          bodyShardDigests: bodyShardDigests(contents),
        },
      });
      write(fixture.root, shards[0]!, `${contents[0]}\n`);
      git(fixture.root, "add", "data/index.json", ...shards);
      git(fixture.root, "commit", "-qm", "mixed shard snapshot");
      git(fixture.root, "push", "-q", "origin", "main");
      git(fixture.root, "switch", "-q", "tracker");
      expect(() => prepareCurrentData(fixture.root, fixture.snapshot, fixture.baseSha))
        .toThrow(/body shard digest mismatch/);
      expect(existsSync(fixture.snapshot)).toBe(false);
    } finally {
      rmSync(fixture.directory, { recursive: true, force: true });
    }
  }, 20_000);

  it("rejects an unknown shard name before creating the snapshot", () => {
    const fixture = setup();
    try {
      git(fixture.root, "switch", "-q", "main");
      json(fixture.root, "data/bodies-4.json", { generatedAt: fixture.mainClock, count: 0, bodies: {} });
      git(fixture.root, "add", "data/bodies-4.json");
      git(fixture.root, "commit", "-qm", "unexpected body shard");
      git(fixture.root, "push", "-q", "origin", "main");
      git(fixture.root, "switch", "-q", "tracker");
      expect(() => prepareCurrentData(fixture.root, fixture.snapshot, fixture.baseSha))
        .toThrow(/unexpected main data paths/);
      expect(existsSync(fixture.snapshot)).toBe(false);
    } finally {
      rmSync(fixture.directory, { recursive: true, force: true });
    }
  }, 20_000);

  it("allows a main-based code branch against older develop without masking its own generated-data edits", () => {
    const fixture = setup();
    try {
      git(fixture.root, "switch", "-q", "main");
      git(fixture.root, "switch", "-q", "-c", "main-based-feature");
      write(fixture.root, "feature.txt", "main-based code\n");
      git(fixture.root, "add", "feature.txt");
      git(fixture.root, "commit", "-qm", "implement code against current main");
      const snapshot = prepareCurrentData(fixture.root, fixture.snapshot, fixture.baseSha);
      expect(snapshot.mainSha).toBe(fixture.mainSha);
      expect(snapshot.files["data/bodies.json"]).toMatch(/^[a-f0-9]{64}$/);
    } finally {
      rmSync(fixture.directory, { recursive: true, force: true });
    }
  }, 20_000);

  it("refuses to mask intentionally changed generated files before capturing a snapshot", () => {
    const fixture = setup();
    try {
      json(fixture.root, "data/index.json", { generatedAt: fixture.mainClock, count: 1, entries: [] });
      git(fixture.root, "add", "data/index.json");
      git(fixture.root, "commit", "-qm", "intentionally change generated data");
      expect(() => prepareCurrentData(fixture.root, fixture.snapshot, fixture.baseSha))
        .toThrow(/refusing to replace PR-modified data: data\/index.json/);
      expect(existsSync(fixture.snapshot)).toBe(false);
    } finally {
      rmSync(fixture.directory, { recursive: true, force: true });
    }
  }, 20_000);

  it("accepts generated data that a backsync made byte-identical to current main", () => {
    const fixture = setup();
    try {
      backsyncMainData(fixture.root);
      expect(git(fixture.root, "merge-base", "HEAD", fixture.mainSha)).toBe(fixture.baseSha);
      expect(git(fixture.root, "diff", "--name-only", fixture.baseSha, "HEAD", "--", "data/index.json"))
        .toBe("data/index.json");
      const manifest = prepareCurrentData(fixture.root, fixture.snapshot, fixture.baseSha);
      expect(manifest.mainSha).toBe(fixture.mainSha);
      applyCurrentData(fixture.root, fixture.snapshot, fixture.mainSha);
      expect(git(fixture.root, "status", "--porcelain", "--", "data")).toBe("");
      expect(readFileSync(join(fixture.root, "data/updates/_index.json"), "utf8")).toBe(fixture.seed);
    } finally {
      rmSync(fixture.directory, { recursive: true, force: true });
    }
  }, 20_000);

  it("still refuses a backsynced branch whose generated data differs from current main", () => {
    const fixture = setup();
    try {
      backsyncMainData(fixture.root);
      json(fixture.root, "data/stats.json", { generatedAt: fixture.mainClock, totals: { edited: 1 } });
      git(fixture.root, "rm", "-q", "data/approved-entries.json");
      json(fixture.root, "data/archive/2026-10.json", { month: "2026-10", entries: [] });
      git(fixture.root, "add", "data");
      git(fixture.root, "commit", "-qm", "edit generated data after the backsync");
      expect(() => prepareCurrentData(fixture.root, fixture.snapshot, fixture.baseSha)).toThrow(
        /refusing to replace PR-modified data: data\/approved-entries\.json, data\/archive\/2026-10\.json, data\/stats\.json$/,
      );
      expect(existsSync(fixture.snapshot)).toBe(false);
    } finally {
      rmSync(fixture.directory, { recursive: true, force: true });
    }
  }, 20_000);

  it("accepts backsynced data after main publishes newer data, deletes a month and adds one", () => {
    const fixture = setup();
    try {
      backsyncMainData(fixture.root);
      advanceMain(fixture.root, () => {
        json(fixture.root, "data/stats.json", { generatedAt: fixture.mainClock, totals: { newer: 1 } });
        json(fixture.root, "data/archive/_index.json", { generatedAt: fixture.mainClock, months: ["2026-10"] });
        rmSync(join(fixture.root, "data/archive/2026-09.json"));
        json(fixture.root, "data/archive/2026-10.json", { month: "2026-10", entries: [] });
      });
      const newerMain = git(fixture.root, "rev-parse", "main");
      expect(git(fixture.root, "diff", "--name-only", newerMain, "HEAD", "--", "data/stats.json"))
        .toBe("data/stats.json");
      const manifest = prepareCurrentData(fixture.root, fixture.snapshot, fixture.baseSha);
      expect(manifest.mainSha).toBe(newerMain);
      applyCurrentData(fixture.root, fixture.snapshot, newerMain);
      expect(readFileSync(join(fixture.root, "data/stats.json"), "utf8")).toContain('"newer":1');
      expect(existsSync(join(fixture.root, "data/archive/2026-09.json"))).toBe(false);
      expect(existsSync(join(fixture.root, "data/archive/2026-10.json"))).toBe(true);
    } finally {
      rmSync(fixture.directory, { recursive: true, force: true });
    }
  }, 20_000);

  it("accepts a backsynced deletion after main restores the file through a merge commit", () => {
    const fixture = setup();
    try {
      // Main dropped 2026-08 after the shared ancestor and the backsync copies
      // that deletion; a merge commit on main then brings the month back.
      backsyncMainData(fixture.root);
      expect(existsSync(join(fixture.root, "data/archive/2026-08.json"))).toBe(false);
      git(fixture.root, "switch", "-q", "-c", "release", "main");
      json(fixture.root, "data/archive/2026-08.json", { month: "2026-08", entries: ["restored"] });
      git(fixture.root, "add", "-A", "data");
      git(fixture.root, "commit", "-qm", "restore the month on a release branch");
      git(fixture.root, "switch", "-q", "main");
      git(fixture.root, "merge", "-q", "--no-ff", "-m", "merge release", "release");
      git(fixture.root, "push", "-q", "origin", "main");
      git(fixture.root, "switch", "-q", "tracker");
      const mergedMain = git(fixture.root, "rev-parse", "main");
      expect(prepareCurrentData(fixture.root, fixture.snapshot, fixture.baseSha).mainSha).toBe(mergedMain);
    } finally {
      rmSync(fixture.directory, { recursive: true, force: true });
    }
  }, 20_000);

  it("accepts a backsynced version that reached main only through a merge commit", () => {
    const fixture = setup();
    try {
      git(fixture.root, "switch", "-q", "-c", "release", "main");
      write(fixture.root, "release.txt", "release\n");
      git(fixture.root, "add", "release.txt");
      git(fixture.root, "commit", "-qm", "release code");
      git(fixture.root, "switch", "-q", "main");
      git(fixture.root, "merge", "-q", "--no-ff", "--no-commit", "release");
      json(fixture.root, "data/stats.json", { generatedAt: fixture.mainClock, totals: { merged: 1 } });
      git(fixture.root, "add", "data/stats.json");
      git(fixture.root, "commit", "-qm", "merge release with regenerated stats");
      git(fixture.root, "push", "-q", "origin", "main");
      git(fixture.root, "switch", "-q", "tracker");
      backsyncMainData(fixture.root);
      advanceMain(fixture.root, () => {
        json(fixture.root, "data/stats.json", { generatedAt: fixture.mainClock, totals: { newer: 1 } });
      });
      const newerMain = git(fixture.root, "rev-parse", "main");
      expect(prepareCurrentData(fixture.root, fixture.snapshot, fixture.baseSha).mainSha).toBe(newerMain);
    } finally {
      rmSync(fixture.directory, { recursive: true, force: true });
    }
  }, 20_000);

  it("refuses data main's history never held, even after main has moved past the backsync", () => {
    const fixture = setup();
    try {
      backsyncMainData(fixture.root);
      // A hand edit, a deletion main never made, an addition main never had, and
      // main's own bytes moved to a path where main never stored them.
      json(fixture.root, "data/stats.json", { generatedAt: fixture.mainClock, totals: { edited: 1 } });
      git(fixture.root, "rm", "-q", "data/approved-entries.json");
      json(fixture.root, "data/archive/2026-11.json", { month: "2026-11", entries: [] });
      git(fixture.root, "mv", "data/archive/2026-09.json", "data/archive/2026-12.json");
      git(fixture.root, "add", "data");
      git(fixture.root, "commit", "-qm", "edit generated data after the backsync");
      advanceMain(fixture.root, () => {
        json(fixture.root, "data/stats.json", { generatedAt: fixture.mainClock, totals: { newer: 1 } });
        json(fixture.root, "data/index.json", { generatedAt: fixture.mainClock, count: 2, entries: [] });
      });
      expect(() => prepareCurrentData(fixture.root, fixture.snapshot, fixture.baseSha)).toThrow(
        /refusing to replace PR-modified data: data\/approved-entries\.json, data\/archive\/2026-11\.json, data\/archive\/2026-12\.json, data\/stats\.json$/,
      );
      expect(existsSync(fixture.snapshot)).toBe(false);
    } finally {
      rmSync(fixture.directory, { recursive: true, force: true });
    }
  }, 20_000);

  it("refuses main's bytes stored with a file mode main never used", () => {
    const fixture = setup();
    try {
      backsyncMainData(fixture.root);
      git(fixture.root, "config", "core.fileMode", "false");
      git(fixture.root, "update-index", "--chmod=+x", "data/stats.json");
      git(fixture.root, "commit", "-qm", "make generated data executable");
      advanceMain(fixture.root, () => {
        json(fixture.root, "data/stats.json", { generatedAt: fixture.mainClock, totals: { newer: 1 } });
      });
      expect(() => prepareCurrentData(fixture.root, fixture.snapshot, fixture.baseSha))
        .toThrow(/refusing to replace PR-modified data: data\/stats\.json$/);
      expect(existsSync(fixture.snapshot)).toBe(false);
    } finally {
      rmSync(fixture.directory, { recursive: true, force: true });
    }
  }, 20_000);

  it("fails closed when remote main itself is older than 36 hours", () => {
    const fixture = setup(50 * 3_600_000);
    try {
      expect(() => prepareCurrentData(fixture.root, fixture.snapshot, fixture.baseSha))
        .toThrow(/remote main index is stale/);
      expect(existsSync(fixture.snapshot)).toBe(false);
    } finally {
      rmSync(fixture.directory, { recursive: true, force: true });
    }
  }, 20_000);

  it("rejects a changed HEAD, edited checkout data, and a corrupted artifact before writing", () => {
    const fixture = setup();
    try {
      prepareCurrentData(fixture.root, fixture.snapshot, fixture.baseSha);
      expect(() => applyCurrentData(fixture.root, fixture.snapshot, fixture.baseSha))
        .toThrow(/artifact identity/);
      const checkoutIndex = readFileSync(join(fixture.root, "data/index.json"), "utf8");
      write(fixture.root, "data/index.json", '{"generatedAt":"locally changed"}\n');
      expect(() => applyCurrentData(fixture.root, fixture.snapshot, fixture.mainSha))
        .toThrow(/checkout generated data was edited/);
      expect(readFileSync(join(fixture.root, "data/index.json"), "utf8"))
        .toBe('{"generatedAt":"locally changed"}\n');
      write(fixture.root, "data/index.json", checkoutIndex);
      write(fixture.root, "feature.txt", "new commit\n");
      git(fixture.root, "add", "feature.txt");
      git(fixture.root, "commit", "-qm", "change checkout HEAD");
      expect(() => applyCurrentData(fixture.root, fixture.snapshot, fixture.mainSha))
        .toThrow(/HEAD changed/);
      write(fixture.snapshot, "data/stats.json", "corrupt artifact\n");
      expect(() => applyCurrentData(fixture.root, fixture.snapshot, fixture.mainSha))
        .toThrow(/digest mismatch/);
    } finally {
      rmSync(fixture.directory, { recursive: true, force: true });
    }
  }, 20_000);
});

// A backsync copies main's generated data onto the integration branch as an
// ordinary commit, so the merge base with main stays at the old ancestor.
// Declared after the suite so the line numbers cited by docs/lessons stay put.
function backsyncMainData(root: string): void {
  git(root, "restore", "--source", "main", "--staged", "--worktree", "--",
    "data/index.json", "data/bodies.json", "data/stats.json", "data/approved-entries.json", "data/archive");
  git(root, "commit", "-qm", "backsync main data");
}

// Publishes one more data commit on main and returns to the feature branch.
function advanceMain(root: string, edit: () => void): void {
  git(root, "switch", "-q", "main");
  edit();
  git(root, "add", "-A", "data");
  git(root, "commit", "-qm", "newer main data");
  git(root, "push", "-q", "origin", "main");
  git(root, "switch", "-q", "tracker");
}
