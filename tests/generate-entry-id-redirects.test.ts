import { execFileSync, spawnSync } from "node:child_process";
import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  OUTPUT_PATH,
  diffRedirects,
  parseCliArgs,
  planRedirects,
  renderRedirectModule,
  runCli,
} from "../scripts/generate-entry-id-redirects.mjs";
import {
  ENTRY_ID_REDIRECTS_DATA,
  ENTRY_ID_REDIRECTS_SOURCE,
} from "../web/redirects/entry-id-redirects.data.ts";

type Redirects = Record<string, { to: string; url: string }>;
type Row = Record<string, unknown> & { id: string };

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const [A, B, C, D, E, F] = ["a", "b", "c", "d", "e", "f"].map((digit) => digit.repeat(16)) as [
  string, string, string, string, string, string,
];
const URL_1 = "https://www.example.com/post/?utm_source=feed";
const KEY_1 = "example.com/post";
const URL_2 = "https://example.com/other";
const KEY_2 = "example.com/other";

/** An index or archive row that carries a real summary. */
function row(id: string, overrides: Record<string, unknown> = {}): Row {
  return {
    id,
    url: URL_1,
    source: "example",
    title: "Example post",
    summaryJa: "例の記事の要約です。",
    summaryEn: "A summary of the example post.",
    archiveTier: "hot",
    ...overrides,
  };
}

const PENDING = { summaryJa: "", summaryEn: "" };

function plan(input: {
  live?: Row[];
  archive?: Row[];
  history?: Record<string, string[]>;
  previous?: Redirects;
}) {
  const { live = [], archive = [], history = {}, previous = {} } = input;
  return planRedirects({
    live,
    archive,
    idsByUrl: new Map(Object.entries(history).map(([url, ids]) => [url, new Set(ids)])),
    previous,
  });
}

describe("planRedirects", () => {
  it("sends every id a URL lost to its live id", () => {
    expect(plan({ live: [row(C)], history: { [KEY_1]: [B, A, C] } }).redirects).toEqual({
      [A]: { to: C, url: KEY_1 },
      [B]: { to: C, url: KEY_1 },
    });
  });

  it("never redirects a live id, and accepts it as a target while its summary is pending", () => {
    const result = plan({
      live: [row(B, PENDING)],
      history: { [KEY_1]: [A, B] },
      previous: { [B]: { to: A, url: KEY_1 } },
    });
    expect(result.redirects).toEqual({ [A]: { to: B, url: KEY_1 } });
    expect(result.withoutPage).toEqual([
      { from: A, to: B, url: KEY_1, tier: "live, summary pending" },
    ]);
  });

  it("leaves an id alone while the warm archive still has its page", () => {
    const result = plan({
      live: [row(B)],
      archive: [row(A, { archiveTier: "warm" })],
      history: { [KEY_1]: [A, B, C] },
      previous: { [A]: { to: B, url: KEY_1 } },
    });
    expect(result.redirects).toEqual({ [C]: { to: B, url: KEY_1 } });
  });

  it.each([
    ["hot", { archiveTier: "hot" }],
    ["cold", { archiveTier: "cold" }],
    ["dropped", { archiveTier: "dropped" }],
    ["warm but without a summary", { archiveTier: "warm", ...PENDING }],
  ])("redirects an archived id without a page (%s), even if the history window never saw it", (_tier, overrides) => {
    const result = plan({
      live: [row(B)],
      archive: [row(A, overrides)],
      history: { [KEY_1]: [B] },
    });
    expect(result.redirects).toEqual({ [A]: { to: B, url: KEY_1 } });
  });

  it("falls back to the warm archive page once the URL has left the live index", () => {
    const result = plan({
      archive: [row(B, { archiveTier: "warm" })],
      history: { [KEY_1]: [A, B] },
    });
    expect(result.redirects).toEqual({ [A]: { to: B, url: KEY_1 } });
    expect(result.withoutPage).toEqual([]);
    expect(result.nowhere).toEqual([]);
  });

  it("prefers the warm archive page to a live id whose own page is still to come", () => {
    const input = {
      archive: [row(B, { archiveTier: "warm" })],
      history: { [KEY_1]: [A, B, C] },
    };
    expect(plan({ ...input, live: [row(C, PENDING)] }).redirects).toEqual({ [A]: { to: B, url: KEY_1 } });
    expect(plan({ ...input, live: [row(C)] }).redirects).toEqual({ [A]: { to: C, url: KEY_1 } });
  });

  it("does not guess where an id goes that was published under two URLs", () => {
    const input = {
      live: [row(C), row(D, { url: URL_2 })],
      history: { [KEY_1]: [A, B, C], [KEY_2]: [A, D] },
    };
    const result = plan(input);
    expect(result.redirects).toEqual({ [B]: { to: C, url: KEY_1 } });
    expect(result.ambiguous).toEqual([{ id: A, urls: [KEY_2, KEY_1] }]);

    // A mapping that is already in the table names its URL, so it stays.
    for (const mapping of [{ to: C, url: KEY_1 }, { to: D, url: KEY_2 }]) {
      const kept = plan({ ...input, previous: { [A]: mapping } });
      expect(kept.redirects).toEqual({ [A]: mapping, [B]: { to: C, url: KEY_1 } });
      expect(kept.ambiguous).toEqual([]);
    }
  });

  it("keeps a mapping on its own URL when the history shows its id only under another one", () => {
    const previous = { [A]: { to: B, url: KEY_1 } };
    const result = plan({
      live: [row(B), row(D, { url: URL_2 })],
      history: { [KEY_1]: [B], [KEY_2]: [A, D] },
      previous,
    });
    expect(result.redirects).toEqual(previous);
  });

  it("creates no redirect to an id that was published under two URLs", () => {
    const input = { live: [row(C)], history: { [KEY_1]: [A, C], [KEY_2]: [C] } };
    const result = plan(input);
    expect(result.redirects).toEqual({});
    expect(result.ambiguous).toEqual([{ id: C, urls: [KEY_2, KEY_1] }]);

    const previous = { [A]: { to: B, url: KEY_1 } };
    expect(plan({ ...input, previous }).redirects).toEqual(previous);
  });

  it("does not report an id with two URLs while it has its own page", () => {
    const result = plan({ live: [row(A)], history: { [KEY_1]: [A], [KEY_2]: [A] } });
    expect(result.redirects).toEqual({});
    expect(result.ambiguous).toEqual([]);
  });

  it.each([
    ["without a summary", { archiveTier: "cold", ...PENDING }],
    ["that is hot", { archiveTier: "hot" }],
  ])("keeps an old target but creates no new mapping when the URL only has an archive row %s", (_case, overrides) => {
    const result = plan({
      archive: [row(B, overrides)],
      history: { [KEY_1]: [A, B, C] },
      previous: { [A]: { to: B, url: KEY_1 } },
    });
    const tier = `archive ${overrides.archiveTier}`;
    expect(result.redirects).toEqual({ [A]: { to: B, url: KEY_1 } });
    expect(result.withoutPage).toEqual([{ from: A, to: B, url: KEY_1, tier }]);
    expect(result.nowhere).toEqual([{ url: KEY_1, ids: [C], archivedAs: B, tier }]);
  });

  // docs/08-cold-article-links.md: /e/<id>/ of a cold article goes to its card
  // on the monthly archive, so that id is somewhere to send the old ids.
  it("sends the ids a URL lost to the cold archive row that carries its summary", () => {
    const result = plan({
      archive: [row(B, { archiveTier: "cold" })],
      history: { [KEY_1]: [A, B, C] },
    });
    expect(result.redirects).toEqual({
      [A]: { to: B, url: KEY_1 },
      [C]: { to: B, url: KEY_1 },
    });
    // The card is not a page: the report still says so.
    expect(result.withoutPage.map(({ from, tier }) => [from, tier]))
      .toEqual([[A, "archive cold"], [C, "archive cold"]]);
    expect(result.nowhere).toEqual([]);
  });

  it("prefers any id with a page, and a live id, to the cold archive row", () => {
    const cold = row(B, { archiveTier: "cold" });
    const history = { [KEY_1]: [A, B, C] };
    expect(plan({ archive: [cold], live: [row(C)], history }).redirects).toEqual({
      [A]: { to: C, url: KEY_1 },
      [B]: { to: C, url: KEY_1 },
    });
    expect(plan({ archive: [cold], live: [row(C, PENDING)], history }).redirects).toEqual({
      [A]: { to: C, url: KEY_1 },
      [B]: { to: C, url: KEY_1 },
    });
  });

  it("drops a mapping whose own id is the cold archive row now, and points its old target there", () => {
    const result = plan({
      archive: [row(A, { archiveTier: "cold" })],
      previous: { [A]: { to: B, url: KEY_1 } },
    });
    expect(result.redirects).toEqual({ [B]: { to: A, url: KEY_1 } });
  });

  it("creates no redirect to a cold archive row whose id was published under two URLs", () => {
    const result = plan({
      archive: [row(B, { archiveTier: "cold" })],
      history: { [KEY_1]: [A, B], [KEY_2]: [B] },
    });
    expect(result.redirects).toEqual({});
    expect(result.ambiguous).toEqual([{ id: B, urls: [KEY_2, KEY_1] }]);
  });

  it("re-points a mapping by URL, and its old target with it, without help from the history", () => {
    const result = plan({ live: [row(C)], previous: { [A]: { to: B, url: KEY_1 } } });
    expect(result.redirects).toEqual({
      [A]: { to: C, url: KEY_1 },
      [B]: { to: C, url: KEY_1 },
    });
  });

  it("re-points a mapping to the live id even while its old target still has a warm page", () => {
    const result = plan({
      live: [row(C)],
      archive: [row(B, { archiveTier: "warm" })],
      previous: { [A]: { to: B, url: KEY_1 } },
    });
    expect(result.redirects).toEqual({ [A]: { to: C, url: KEY_1 } });
  });

  it("collapses a chain so that a target is never itself redirected", () => {
    const result = plan({
      live: [row(C)],
      history: { [KEY_1]: [B, C] },
      previous: { [A]: { to: B, url: "retired-url-key.example/post" } },
    });
    expect(result.redirects).toEqual({
      [A]: { to: C, url: "retired-url-key.example/post" },
      [B]: { to: C, url: KEY_1 },
    });
  });

  it("rejects a table that loops", () => {
    const previous = { [A]: { to: B, url: KEY_1 }, [B]: { to: A, url: KEY_1 } };
    expect(() => plan({ previous })).toThrow(/redirect loop/);
  });

  it("reports a target that has left the data as a dead target, not as a stranded URL too", () => {
    const previous = { [A]: { to: B, url: KEY_1 } };
    const result = plan({ history: { [KEY_1]: [A, B] }, previous });
    expect(result.redirects).toEqual(previous);
    expect(result.withoutPage).toEqual([{ from: A, to: B, url: KEY_1, tier: "not in the data" }]);
    expect(result.nowhere).toEqual([]);
  });

  it("reports a moved URL that is in neither the index nor the archive, but not a URL that kept its id", () => {
    const result = plan({
      live: [row(F, { url: "https://example.com/unrelated" })],
      archive: [row(E, { url: "https://example.com/aged-out", archiveTier: "cold" })],
      history: {
        [KEY_2]: [D, C],
        "example.com/aged-out": [E],
        "example.com/purged": [A],
        "example.com/unrelated": [F],
      },
    });
    expect(result.redirects).toEqual({});
    expect(result.nowhere).toEqual([
      { url: KEY_2, ids: [C, D], archivedAs: null, tier: "not in the data" },
    ]);
  });

  it("gives the same answer when it runs again on its own result", () => {
    const input = {
      live: [row(C), row(D, { url: URL_2, ...PENDING })],
      archive: [
        row(B, { archiveTier: "cold" }),
        row(F, { url: "https://example.com/gone", archiveTier: "cold" }),
      ],
      history: { [KEY_1]: [A, B, C], [KEY_2]: [D, E] },
      previous: { "0000000000000000": { to: F, url: "example.com/gone" } },
    };
    const first = plan(input);
    const second = plan({ ...input, previous: first.redirects });
    expect(Object.keys(first.redirects)).toHaveLength(4);
    expect(second).toEqual(first);
    expect(diffRedirects(first.redirects, second.redirects))
      .toEqual({ added: [], repointed: [], removed: [] });
  });
});

describe("diffRedirects", () => {
  it("separates added, re-pointed and removed mappings", () => {
    const previous = {
      [A]: { to: F, url: KEY_1 },
      [B]: { to: F, url: KEY_1 },
      [C]: { to: F, url: KEY_1 },
    };
    const next = {
      [A]: { to: F, url: KEY_1 },
      [B]: { to: E, url: KEY_1 },
      [D]: { to: E, url: KEY_1 },
    };
    expect(diffRedirects(previous, next)).toEqual({ added: [D], repointed: [B], removed: [C] });
  });
});

describe("the generated module", () => {
  it("is rendered byte for byte like the committed table", () => {
    expect(renderRedirectModule(ENTRY_ID_REDIRECTS_SOURCE, ENTRY_ID_REDIRECTS_DATA))
      .toBe(readFileSync(join(ROOT, OUTPUT_PATH), "utf8"));
  });

  it("lives outside the Publisher fingerprint, so a refresh never forces a Worker rollout", () => {
    const { criticalPaths } = JSON.parse(
      readFileSync(join(ROOT, "worker", "publisher-contract.json"), "utf8"),
    ) as { criticalPaths: string[] };
    expect(criticalPaths).toContain("web/functions");
    expect(criticalPaths.filter((path) => `${OUTPUT_PATH}/`.startsWith(`${path}/`))).toEqual([]);
  });
});

describe("parseCliArgs", () => {
  it("defaults to a freshly fetched origin/main", () => {
    expect(parseCliArgs(["--dry-run"])).toEqual({
      ok: true, mode: "dry-run", ref: "origin/main", since: "2026-11-20", fetch: true,
    });
    expect(parseCliArgs(["--ref", "main", "--apply", "--since", "2026-12-01", "--no-fetch"])).toEqual({
      ok: true, mode: "apply", ref: "main", since: "2026-12-01", fetch: false,
    });
    expect(parseCliArgs(["--help"])).toMatchObject({ ok: true, mode: "help" });
  });

  it.each([
    ["no mode", []],
    ["options without a mode", ["--no-fetch"]],
    ["two modes", ["--dry-run", "--apply"]],
    ["a repeated mode", ["--apply", "--apply"]],
    ["an unknown flag", ["--dry-run", "--force"]],
    ["a stray argument", ["--dry-run", "origin/main"]],
    ["a missing ref", ["--dry-run", "--ref"]],
    ["a flag in place of a ref", ["--ref", "--dry-run"]],
    ["a missing date", ["--dry-run", "--since"]],
    ["a relative date", ["--dry-run", "--since", "2 weeks ago"]],
    ["an impossible date", ["--dry-run", "--since", "2026-13-01"]],
  ])("rejects %s", (_name, args) => {
    expect(parseCliArgs(args)).toEqual({
      ok: false, exitCode: 1, message: expect.stringMatching(/^ERR: /),
    });
  });
});

describe("redirects:refresh", { timeout: 30_000 }, () => {
  const directories: string[] = [];
  const env = {
    ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_"))),
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
  };

  afterEach(() => {
    vi.unstubAllEnvs();
    for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
  });

  function temporaryDirectory(): string {
    const directory = mkdtempSync(join(tmpdir(), "techdb-redirects-"));
    directories.push(directory);
    return directory;
  }

  function git(root: string, ...args: string[]): string {
    return execFileSync("git", args, { cwd: root, encoding: "utf8", env: { ...env }, stdio: ["ignore", "pipe", "pipe"] })
      .trim();
  }

  function write(root: string, path: string, contents: string): void {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), contents);
  }

  /** A repository with its own identity, no signing, no hooks, and a table holding <previous>. */
  function createRepo(previous: Redirects = {}): string {
    const root = temporaryDirectory();
    git(root, "init", "-q", "-b", "main", "--template=");
    appendFileSync(join(root, ".git", "config"), [
      "[user]", "name = Fixture", "email = fixture@example.invalid",
      "[commit]", "gpgSign = false",
      "[core]", "hooksPath = /dev/null",
      "",
    ].join("\n"));
    const source = { ref: "origin/main", sha: "0".repeat(40), since: "2026-11-20", indexCommits: 1 };
    write(root, OUTPUT_PATH, renderRedirectModule(source, previous));
    return root;
  }

  function commit(root: string, date = new Date().toISOString()): void {
    git(root, "add", "-A");
    execFileSync("git", ["commit", "-qm", "data"], {
      cwd: root,
      env: { ...env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date },
    });
  }

  function publish(root: string, live: Row[], archive: Row[] = [], date?: string): void {
    // Larger than one pipe read, with characters that a chunk border can split.
    const padding = "要約".repeat(20_000);
    write(root, "data/index.json", JSON.stringify({ padding, entries: live }));
    write(root, "data/archive/2026-11.json", JSON.stringify({ entries: archive }));
    commit(root, date);
  }

  /** A clone whose origin/main still shows <A>, after another machine pushed <B>. */
  function createStaleClone(): { root: string; stale: string } {
    const root = createRepo();
    const remote = temporaryDirectory();
    git(remote, "init", "-q", "--bare", "--template=");
    git(root, "remote", "add", "origin", remote);
    publish(root, [row(A)]);
    const stale = git(root, "rev-parse", "main");
    publish(root, [row(B)]);
    git(root, "push", "-q", "origin", "main");
    git(root, "update-ref", "refs/remotes/origin/main", stale);
    return { root, stale };
  }

  const table = (root: string) => readFileSync(join(root, OUTPUT_PATH), "utf8");
  const changedFiles = (root: string) => git(root, "status", "--porcelain");

  async function refresh(root: string, ...args: string[]) {
    const lines: string[] = [];
    const collect = (line: unknown) => void lines.push(String(line));
    const log = vi.spyOn(console, "log").mockImplementation(collect);
    const error = vi.spyOn(console, "error").mockImplementation(collect);
    try {
      const code = await runCli(args, { root });
      return { code, output: lines.join("\n") };
    } finally {
      log.mockRestore();
      error.mockRestore();
    }
  }

  it("writes nothing in a dry run, applies once, and is current afterwards", async () => {
    const root = createRepo();
    publish(root, [row(A)]);
    publish(root, [row(B)]);

    const dryRun = await refresh(root, "--dry-run", "--ref", "main");
    expect(dryRun.code).toBe(2);
    expect(dryRun.output).toMatch(/^Entry-id redirects: CHANGED\n/);
    expect(dryRun.output).toContain(`\n  added: ${A} -> ${B}  ${KEY_1}\n`);
    expect(dryRun.output).toMatch(/\nNext: npm run redirects:refresh -- --apply, .*\bPR to develop$/);
    expect(changedFiles(root)).toBe("");

    expect((await refresh(root, "--apply", "--ref", "main")).code).toBe(0);
    expect(table(root)).toBe(renderRedirectModule(
      { ref: "main", sha: git(root, "rev-parse", "main"), since: "2026-11-20", indexCommits: 2 },
      { [A]: { to: B, url: KEY_1 } },
    ));
    expect(changedFiles(root)).toBe(`M ${OUTPUT_PATH}`);

    const again = await refresh(root, "--dry-run", "--ref", "main");
    expect(again.code).toBe(0);
    expect(again.output).toMatch(/^Entry-id redirects: CURRENT\n/);
  });

  it.each<[string, Row, string]>([
    ["re-pointed", row(C), C],
    ["removed", row(A), B],
  ])("reports a table with nothing but a %s mapping as CHANGED", async (kind, live, to) => {
    const root = createRepo({ [A]: { to: B, url: KEY_1 } });
    publish(root, [live], [row(B, { archiveTier: "warm" })]);

    const result = await refresh(root, "--dry-run", "--ref", "main");
    expect(result.code).toBe(2);
    expect(result.output).toMatch(/^Entry-id redirects: CHANGED\n/);
    expect(result.output).toContain(`\n  ${kind}: ${A} -> ${to}  ${KEY_1}\n`);
  });

  it("leaves the file byte-identical when the ref moved but no id did", async () => {
    const root = createRepo({ [A]: { to: B, url: KEY_1 } });
    publish(root, [row(A)]);
    publish(root, [row(B)]);
    publish(root, [row(B, { summaryEn: "A rewritten summary of the example post." })]);

    const result = await refresh(root, "--apply", "--ref", "main");
    expect(result.code).toBe(0);
    expect(result.output).toMatch(/^Entry-id redirects: CURRENT\n/);
    expect(changedFiles(root)).toBe("");
  });

  it("reads every index version, however the history is split over the streams", async () => {
    const root = createRepo();
    const ids = Array.from({ length: 7 }, (_, index) => String(index).repeat(16));
    for (const id of ids) publish(root, [row(id)]);

    const result = await refresh(root, "--apply", "--ref", "main");
    expect(result.output).toContain("Redirects: 6 (6 added, 0 re-pointed, 0 removed)");
    for (const id of ids.slice(0, -1)) expect(table(root)).toContain(`"${id}": {\n    "to": "${ids[6]}"`);
  });

  it("reads both sides of a merge that kept one side's index", async () => {
    const root = createRepo();
    publish(root, [row(A)]);
    git(root, "branch", "develop");
    publish(root, [row(B)]);
    publish(root, [row(C)]);
    git(root, "switch", "-q", "develop");
    publish(root, [row(D)]);
    git(root, "switch", "-q", "main");
    git(root, "merge", "-q", "--no-ff", "-X", "theirs", "-m", "release", "develop");

    const result = await refresh(root, "--apply", "--ref", "main");
    expect(result.output).toContain("Redirects: 3 (3 added, 0 re-pointed, 0 removed)");
    for (const id of [A, B, C]) expect(table(root)).toContain(`"${id}": {\n    "to": "${D}"`);
  });

  it("reads every archive month, and only the month files", async () => {
    const root = createRepo();
    write(root, "data/archive/_index.json", "{}");
    write(root, "data/archive/2026-10.json", JSON.stringify({ entries: [row(A, { archiveTier: "warm" })] }));
    publish(root, [row(A), row(C, { url: URL_2 })]);
    publish(root, [row(B)], [row(D, { url: URL_2, archiveTier: "warm" })]);

    // A still has its page in the older month; C moved to the page in the newer one.
    expect((await refresh(root, "--apply", "--ref", "main")).code).toBe(0);
    expect(table(root)).toBe(renderRedirectModule(
      { ref: "main", sha: git(root, "rev-parse", "main"), since: "2026-11-20", indexCommits: 2 },
      { [C]: { to: D, url: KEY_2 } },
    ));
  });

  it("starts the window at midnight UTC, whatever the time of day and zone it runs in", async () => {
    vi.stubEnv("TZ", "Asia/Tokyo");
    const root = createRepo();
    publish(root, [row(A)], [], "2026-11-30T23:30:00Z");
    publish(root, [row(B)], [], "2026-12-01T00:30:00Z");
    publish(root, [row(C)], [], "2026-12-02T12:00:00Z");

    await refresh(root, "--apply", "--ref", "main", "--since", "2026-12-01");
    expect(table(root)).toBe(renderRedirectModule(
      { ref: "main", sha: git(root, "rev-parse", "main"), since: "2026-12-01", indexCommits: 2 },
      { [B]: { to: C, url: KEY_1 } },
    ));
  });

  it("lists dead targets and stranded URLs by archive tier without failing", async () => {
    const root = createRepo({ [A]: { to: B, url: KEY_1 } });
    publish(root, [row(C, { url: URL_2 })]);
    publish(root, [row(F, { url: "https://example.com/unrelated" })], [
      row(B, { archiveTier: "cold" }),
      row(D, { url: URL_2, archiveTier: "hot" }),
    ]);

    const result = await refresh(root, "--dry-run", "--ref", "main");
    expect(result.code).toBe(0);
    expect(result.output.split("\n")).toEqual([
      "Entry-id redirects: CURRENT",
      "Redirects: 1 (0 added, 0 re-pointed, 0 removed)",
      `Source: main ${git(root, "rev-parse", "main")}, 2 index commits since 2026-11-20`,
      "Redirects whose target has no page now: 1",
      "  archive cold: 1",
      `    ${A} -> ${B}  ${KEY_1}`,
      "Moved URLs with nowhere to go: 1",
      "  archive hot: 1",
      `    ${C} (archived as ${D})  ${KEY_2}`,
      "DRY RUN ONLY: no files written",
    ]);
  });

  it("lists an id it left out because two articles were published under it", async () => {
    const root = createRepo();
    publish(root, [row(A)]);
    publish(root, [row(A, { url: URL_2 })]);
    publish(root, [row(B), row(C, { url: URL_2 })]);

    const result = await refresh(root, "--dry-run", "--ref", "main");
    expect(result.code).toBe(0);
    expect(result.output).toContain([
      "Left out, published under several URLs: 1",
      `    ${A}  ${KEY_2}  ${KEY_1}`,
      "DRY RUN ONLY: no files written",
    ].join("\n"));
  });

  it("fetches the branch first unless told not to, and stops when the fetch fails", async () => {
    const { root } = createStaleClone();
    expect((await refresh(root, "--dry-run", "--no-fetch")).code).toBe(0);
    expect((await refresh(root, "--dry-run")).code).toBe(2);

    git(root, "remote", "set-url", "origin", join(root, "gone"));
    const failed = await refresh(root, "--apply");
    expect(failed.code).toBe(1);
    expect(failed.output).toMatch(/^ERR: git fetch failed: /);
    expect(changedFiles(root)).toBe("");
  });

  it("judges the remote's branch in a clone that does not track it and has a local branch of that name", async () => {
    const { root, stale } = createStaleClone();
    git(root, "config", "--replace-all", "remote.origin.fetch", "+refs/heads/develop:refs/remotes/origin/develop");
    git(root, "update-ref", "refs/heads/origin/main", stale);

    expect((await refresh(root, "--dry-run")).code).toBe(2);
  });

  it("ignores the repository of an enclosing git hook", async () => {
    const root = createRepo();
    publish(root, [row(A)]);
    publish(root, [row(B)]);
    vi.stubEnv("GIT_DIR", join(root, "hook", ".git"));
    vi.stubEnv("GIT_INDEX_FILE", join(root, "hook", ".git", "index"));

    expect((await refresh(root, "--dry-run", "--ref", "main")).code).toBe(2);
  });

  it.each<[string, (root: string) => void, RegExp]>([
    ["invalid JSON", (root) => write(root, "data/index.json", "{"), /not valid JSON/],
    ["an index without entries", (root) => write(root, "data/index.json", "{}"), /no entries array/],
    [
      "an entry without an id",
      (root) => write(root, "data/index.json", JSON.stringify({ entries: [{ url: URL_1 }] })),
      /without a string id and url/,
    ],
    [
      "an entry whose URL is not a string",
      (root) => write(root, "data/index.json", JSON.stringify({ entries: [{ id: C, url: null }] })),
      /without a string id and url/,
    ],
    ["a deleted index", (root) => rmSync(join(root, "data/index.json")), /missing/],
    [
      "a folder in place of the index",
      (root) => {
        rmSync(join(root, "data/index.json"));
        write(root, "data/index.json/part.json", "{}");
      },
      / tree /,
    ],
  ])("stops without writing on %s anywhere in the history", async (_name, damage, message) => {
    const root = createRepo();
    publish(root, [row(A)]);
    damage(root);
    commit(root);
    const damaged = git(root, "rev-parse", "main");
    rmSync(join(root, "data/index.json"), { recursive: true, force: true });
    publish(root, [row(B)]);

    const result = await refresh(root, "--apply", "--ref", "main");
    expect(result.code).toBe(1);
    expect(result.output).toContain(`ERR: ${damaged}:data/index.json `);
    expect(result.output).toMatch(message);
    expect(changedFiles(root)).toBe("");
  });

  it("stops without writing when git dies in the middle of a file", async () => {
    const root = createRepo();
    publish(root, [row(A)]);
    publish(root, [row(B)]);
    const id = git(root, "rev-parse", "main~1:data/index.json");
    const object = join(root, ".git", "objects", id.slice(0, 2), id.slice(2));
    const contents = readFileSync(object);
    rmSync(object); // git keeps its objects read-only
    writeFileSync(object, contents.subarray(0, Math.floor(contents.length / 2)));

    const result = await refresh(root, "--apply", "--ref", "main");
    expect(result.code).toBe(1);
    expect(result.output).toMatch(/^ERR: git cat-file failed \(128\): /);
    expect(changedFiles(root)).toBe("");
  });

  it("stops without writing on a shallow clone", async () => {
    const origin = createRepo();
    publish(origin, [row(A)]);
    publish(origin, [row(B)]);
    const shallow = join(temporaryDirectory(), "clone");
    git(origin, "clone", "-q", "--depth", "1", `file://${origin}`, shallow);

    const result = await refresh(shallow, "--apply", "--no-fetch");
    expect(result.code).toBe(1);
    expect(result.output).toMatch(/^ERR: shallow repository/);
    expect(changedFiles(shallow)).toBe("");
  });

  it("stops without writing on an unknown ref, an empty window, or a ref without an archive", async () => {
    const root = createRepo();
    write(root, "data/index.json", JSON.stringify({ entries: [row(A)] }));
    commit(root);
    git(root, "tag", "no-archive");
    publish(root, [row(B)]);

    const failures: Array<[string[], RegExp]> = [
      [["--ref", "no-such-branch"], /^ERR: git rev-parse failed: /],
      [["--ref", "main", "--since", "2099-01-01"], /^ERR: no data\/index\.json commits on main since 2099-01-01/],
      [["--ref", "no-archive"], /^ERR: no monthly files in data\/archive\/ on no-archive/],
    ];
    for (const [args, message] of failures) {
      const result = await refresh(root, "--apply", ...args);
      expect(result.code).toBe(1);
      expect(result.output).toMatch(message);
    }
    expect(changedFiles(root)).toBe("");
  });

  it("stops without writing when the current table is edited or missing", async () => {
    const root = createRepo({ [A]: { to: B, url: KEY_1 } });
    publish(root, [row(A)]);
    publish(root, [row(C)]);

    const edited = `${table(root)}export const extra = 1;\n`;
    write(root, OUTPUT_PATH, edited);
    const malformed = await refresh(root, "--apply", "--ref", "main");
    expect(malformed.code).toBe(1);
    expect(malformed.output).toContain("is not a generated table");
    expect(table(root)).toBe(edited);

    rmSync(join(root, OUTPUT_PATH));
    const missing = await refresh(root, "--apply", "--ref", "main");
    expect(missing.code).toBe(1);
    expect(missing.output).toContain("is missing; restore it from git");
    expect(changedFiles(root)).toBe(`D ${OUTPUT_PATH}`);
  });

  it("passes its exit code on when it is run as a command", () => {
    const run = spawnSync(
      process.execPath,
      ["--import", "tsx", join(ROOT, "scripts", "generate-entry-id-redirects.mjs")],
      { cwd: ROOT, encoding: "utf8", timeout: 30_000 },
    );
    expect(run.stderr).toMatch(/^ERR: use exactly one of --dry-run, --apply, or --help/m);
    expect(run.status).toBe(1);
  });
});
