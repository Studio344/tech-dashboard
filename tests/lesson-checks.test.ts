import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  applyKnownViolations,
  checkDocuments,
  checkRules,
  evaluateRule,
  globToRegExp,
  loadRules,
  openRepository,
  ROOT,
  withSample,
} from "../scripts/lesson-checks.mjs";

type Sample = { path: string; find?: string; replace?: string; append?: string };
type Rule = { id: string; kind: string; message: string; files: string[]; sample: Sample };

const rules = loadRules() as Rule[];
const repo = openRepository();
const HOLDOUT_PATH = join(ROOT, "tests/fixtures/lesson-checks-holdout.json");

/** sample を重ねた時に増える違反数。既存の既知違反は差し引く。 */
function detects(rule: Rule, sample: Sample): boolean {
  return evaluateRule(rule, withSample(repo, sample)).length > evaluateRule(rule, repo).length;
}

function memoryRepo(files: Record<string, string>) {
  return { paths: Object.keys(files), read: (path: string) => files[path] };
}

describe("lesson checks engine", () => {
  it("matches globs by path segment and treats brackets literally", () => {
    expect(globToRegExp("web/src/**/*.astro").test("web/src/index.astro")).toBe(true);
    expect(globToRegExp("web/src/**/*.astro").test("web/src/a/b/c.astro")).toBe(true);
    expect(globToRegExp("web/src/*.astro").test("web/src/a/b.astro")).toBe(false);
    expect(globToRegExp("web/src/pages/c/[slug].astro").test("web/src/pages/c/[slug].astro")).toBe(true);
    expect(globToRegExp("web/src/pages/c/[slug].astro").test("web/src/pages/c/s.astro")).toBe(false);
  });

  it("reports the line of a forbidden match and a missing required file", () => {
    const forbid = { id: "LL-1", kind: "forbid", files: ["*.ts"], pattern: "bad", message: "m" };
    expect(evaluateRule(forbid, memoryRepo({ "a.ts": "ok\nbad\nbad" }))).toMatchObject([
      { path: "a.ts", line: 2 },
      { path: "a.ts", line: 3 },
    ]);
    const required = { id: "LL-2", kind: "require", files: ["guard.ts"], pattern: "guard", message: "m" };
    expect(evaluateRule(required, memoryRepo({ "guard.ts": "guard()" }))).toEqual([]);
    expect(evaluateRule(required, memoryRepo({ "guard.ts": "" }))).toHaveLength(1);
    expect(evaluateRule(required, memoryRepo({}))).toHaveLength(1);
  });

  it("keeps known violations from growing and asks to unregister fixed ones", () => {
    const rule = {
      id: "LL-3",
      kind: "forbid",
      files: ["*.ts"],
      pattern: "bad",
      message: "m",
      knownViolations: [{ path: "a.ts", count: 1 }],
    };
    const run = (text: string) =>
      applyKnownViolations(rule, evaluateRule(rule, memoryRepo({ "a.ts": text })));
    expect(run("bad")).toEqual([]);
    expect(run("bad bad")).toHaveLength(2);
    expect(run("ok")[0].message).toContain("knownViolations");
  });

  it("rejects an unknown rule kind and a stale sample anchor", () => {
    expect(() => evaluateRule({ id: "LL-4", kind: "typo", files: [] }, memoryRepo({}))).toThrow("unknown kind");
    expect(() => withSample(memoryRepo({ "a.ts": "x" }), { path: "a.ts", find: "y", replace: "" })).toThrow(
      "must match once",
    );
  });
});

describe("lesson checks", () => {
  it("finds no violation in the repository", () => {
    expect(checkRules(rules, repo)).toEqual([]);
  }, 30_000);

  it("keeps lessons, registry, index, and always-loaded instructions in sync", () => {
    expect(checkDocuments()).toEqual([]);
  });

  it.each(rules.map((rule, index) => ({ name: `${rule.id} #${index} (${rule.kind})`, rule })))(
    "detects the deliberate violation for $name",
    ({ rule }) => {
      expect(detects(rule, rule.sample)).toBe(true);
    },
  );

  // 規則の pattern を見ずに、教訓の本文だけから書いた違反サンプル。
  it("detects the independently written violations", () => {
    expect(existsSync(HOLDOUT_PATH)).toBe(true);
    const holdout = JSON.parse(readFileSync(HOLDOUT_PATH, "utf8")) as Array<{ id: string; sample: Sample }>;
    // A sample whose anchor is gone throws. List it like a miss, so that one
    // stale sample does not hide the others.
    const missed = holdout.flatMap(({ id, sample }) => {
      try {
        const found = rules.some((rule) => rule.id === id && detects(rule, sample));
        return found ? [] : [`${id} ${sample.path}: not detected`];
      } catch (error) {
        return [`${id} ${(error as Error).message}`];
      }
    });
    console.info(`[lessons] holdout detection ${holdout.length - missed.length}/${holdout.length}`);
    expect(missed).toEqual([]);
  }, 30_000);
});
