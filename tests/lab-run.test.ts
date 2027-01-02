import { describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runPair, type Rejection } from "../lab/run.ts";
import { buildSiteIndex } from "../lab/site-index.ts";
import type { ArtifactConfig, ProductConfig, ReleaseReport } from "../lab/types.ts";
import { verifyReport } from "../lab/verify.ts";
import { tarGz, type Tree } from "./lab-archives.ts";

/**
 * A made-up product with a source tree and a shipped bundle, so every gate
 * decision is exercised on bytes this test controls.
 */
const PRODUCT: ProductConfig = {
  id: "acme-cli",
  name: "Acme CLI",
  vendor: "Acme",
  homepage: "https://example.test/acme",
  license: { spdx: "Apache-2.0", quotePolicy: "quote-with-attribution" },
  versionsFrom: 0,
  stableVersion: "^\\d+\\.\\d+\\.\\d+$",
  artifacts: [
    {
      id: "package",
      label: { ja: "npm パッケージ", en: "npm package" },
      source: { kind: "npm", package: "acme-cli" },
      layout: "text",
    },
    {
      id: "source",
      label: { ja: "公開ソース", en: "Public source" },
      source: { kind: "github-tag", repo: "acme/cli", tagTemplate: "v{version}" },
      layout: "text",
      firstPartySource: true,
      flagSources: ["^src/"],
      schemaFiles: ["^schemas/settings\\.schema\\.json$"],
      trackFiles: false,
    },
  ],
  notes: [],
  envPrefixes: ["ACME_"],
};

const schema = (keys: string[]) =>
  JSON.stringify({ $schema: "x", properties: Object.fromEntries(keys.map((key) => [key, { type: "boolean" }])) });

const SOURCE: Record<string, Tree> = {
  "1.0.0": {
    "package.json": '{"version":"1.0.0","dependencies":{"ws":"8.22.0","acme-linux-x64":"1.0.0"}}',
    "src/cli.ts": [
      ".option('model', { type: 'string' })",
      "const home = process.env.ACME_HOME;",
      "const old = process.env.ACME_LEGACY_LOG;",
      "// ACME_TRACE_FILE is planned",
      'run("git", ["--no-index"]);',
    ].join("\n"),
    "schemas/settings.schema.json": schema(["theme"]),
  },
  "1.1.0": {
    "package.json": '{"version":"1.1.0","dependencies":{"ws":"8.23.0","acme-linux-x64":"1.1.0"}}',
    "src/cli.ts": [
      ".option('model', { type: 'string' })",
      ".option('skip-trust', { type: 'boolean' })",
      ".option('inner-fd', { type: 'number', hidden: true })",
      "const home = process.env.ACME_HOME;",
      "const trace = process.env.ACME_TRACE_FILE;",
      'run("git", ["--no-index", "--attr-source"]);',
    ].join("\n"),
    "helper/main.ts": ".option('proxy-port', { type: 'number' })",
    "schemas/settings.schema.json": schema(["theme", "sandbox"]),
  },
};

const PACKAGE: Record<string, Tree> = {
  "1.0.0": {
    "package.json": '{"version":"1.0.0"}',
    "bundle/chunk-AB12CD34.js":
      'x.option("model",{});process.env.ACME_HOME;process.env.ACME_LEGACY_LOG;process.env.TAR_FAKE_PLATFORM;warn("ACME_TRACE_FILE is not supported yet");',
  },
  "1.1.0": {
    "package.json": '{"version":"1.1.0"}',
    "bundle/chunk-ZZ99YY88.js": 'x.option("model",{});x.option("skip-trust",{});x.option("inner-fd",{hidden:!0});x.option("proxy-port",{});process.env.ACME_HOME;process.env.ACME_TRACE_FILE;',
  },
};

async function loadArchive(artifact: ArtifactConfig, version: string): Promise<{ url: string; bytes: Buffer }> {
  const tree = (artifact.id === "source" ? SOURCE : PACKAGE)[version];
  if (!tree) throw new Error(`no fixture for ${artifact.id} ${version}`);
  return { url: `https://example.test/${artifact.id}/${version}.tgz`, bytes: tarGz(tree) };
}

async function run(): Promise<{ report: ReleaseReport; rejections: Rejection[] }> {
  const rejections: Rejection[] = [];
  const report = await runPair(PRODUCT, "1.0.0", "1.1.0", {
    cacheDir: "unused",
    loadArchive,
    skipNotes: true,
    now: () => new Date("2026-12-24T00:00:00Z"),
    onReject: (rejection) => rejections.push(rejection),
  });
  return { report, rejections };
}

const line = (report: ReleaseReport) => report.claims.map((claim) => `${claim.kind} ${claim.change} ${claim.name}`).sort();

describe("lab gate", () => {
  it("publishes only what is absent from one version and present in the other", async () => {
    const { report } = await run();
    expect(line(report)).toEqual([
      "config-key added sandbox",
      "dependency changed ws",
      "env removed ACME_LEGACY_LOG",
      "flag added --skip-trust",
    ]);
    expect(report.funnel.published).toBe(4);
  });

  it("rejects a name that was already spelled in the old version, even outside code", async () => {
    // ACME_TRACE_FILE only became a real accessor in 1.1.0, but 1.0.0 already
    // contains the bytes (a comment in the source, a message in the bundle).
    // The lab cannot call that "added" from either artifact.
    const { report, rejections } = await run();
    expect(line(report)).not.toContain("env added ACME_TRACE_FILE");
    for (const artifact of ["source", "package"]) {
      expect(rejections).toContainEqual({
        reason: "present-in-both-versions",
        artifact,
        kind: "env",
        name: "ACME_TRACE_FILE",
      });
    }
  });

  it("does not publish a quoted flag that has no declaration", async () => {
    const { report, rejections } = await run();
    expect(line(report)).not.toContain("flag added --attr-source");
    expect(rejections.some((r) => r.reason === "flag-without-declaration" && r.name === "--attr-source")).toBe(true);
  });

  it("reports neither hidden flags nor flags of a helper program, even when a bundle lost the mark", async () => {
    const { report, rejections } = await run();
    expect(line(report).filter((item) => /inner-fd|proxy-port/.test(item))).toEqual([]);
    for (const artifact of ["source", "package"]) {
      expect(rejections).toContainEqual({ reason: "hidden-by-vendor", artifact, kind: "flag", name: "--inner-fd" });
      expect(rejections).toContainEqual({ reason: "helper-program-flag", artifact, kind: "flag", name: "--proxy-port" });
    }
  });

  it("drops names that only a bundled library spells", async () => {
    const { report, rejections } = await run();
    expect(line(report)).not.toContain("env removed TAR_FAKE_PLATFORM");
    expect(rejections).toContainEqual({
      reason: "only-in-bundled-dependency",
      artifact: "package",
      kind: "env",
      name: "TAR_FAKE_PLATFORM",
    });
  });

  it("does not report a platform package pinned to the product's own version", async () => {
    const { report, rejections } = await run();
    expect(line(report)).not.toContain("dependency changed acme-linux-x64");
    expect(rejections.some((r) => r.reason === "own-version-pin" && r.name === "acme-linux-x64")).toBe(true);
  });

  it("does not report rebuilt hashed chunk names as added or removed files", async () => {
    const { report } = await run();
    expect(report.claims.filter((claim) => claim.kind === "file")).toEqual([]);
  });

  it("keeps the source declaration as the primary check and the bundle as agreement", async () => {
    const { report } = await run();
    const flag = report.claims.find((claim) => claim.name === "--skip-trust");
    expect(flag?.artifact).toBe("source");
    expect(flag?.check).toEqual({ type: "definition", extractor: "js-cli-option", name: "--skip-trust", old: 0, new: 1 });
    // The source only ever derives the flag from `.option('skip-trust')`, so
    // there is no literal to count there; the bundle's declaration agrees.
    expect(flag?.corroboration).toEqual([
      { artifact: "package", type: "definition", extractor: "js-cli-option", name: "--skip-trust", old: 0, new: 1 },
    ]);
    expect(flag?.evidence[0]).toMatchObject({ side: "new", file: "src/cli.ts", line: 2 });
  });

  it("omits source snippets for identifiers-only products", async () => {
    const report = await runPair(
      { ...PRODUCT, license: { spdx: "LicenseRef-Proprietary", quotePolicy: "identifiers-only" } },
      "1.0.0",
      "1.1.0",
      { cacheDir: "unused", loadArchive, skipNotes: true },
    );
    expect(report.claims.length).toBeGreaterThan(0);
    expect(report.claims.flatMap((claim) => claim.evidence).some((evidence) => evidence.snippet !== undefined)).toBe(false);
  });

  it("marks every claim unchecked against notes when no notes were read", async () => {
    const { report } = await run();
    expect(new Set(report.claims.map((claim) => claim.notes.status))).toEqual(new Set(["unchecked"]));
  });
});

describe("lab independent re-verification", () => {
  it("re-confirms every claim of an honest report", async () => {
    const { report } = await run();
    const result = await verifyReport(PRODUCT, report, { cacheDir: "unused", loadArchive });
    expect(result.failures).toEqual([]);
    expect(result.confirmed).toBe(report.claims.length);
  });

  it("fails a claim whose name is in fact present in both versions", async () => {
    const { report } = await run();
    const forged: ReleaseReport = {
      ...report,
      claims: [
        ...report.claims,
        {
          id: "forged",
          kind: "env",
          change: "added",
          name: "ACME_HOME",
          artifact: "source",
          basis: "context",
          check: { type: "string-count", needle: "ACME_HOME", old: 0, new: 1 },
          evidence: [],
          notes: { status: "unchecked" },
        },
      ],
    };
    const result = await verifyReport(PRODUCT, forged, { cacheDir: "unused", loadArchive });
    expect(result.failures.map((failure) => failure.claim.id)).toEqual(["forged"]);
  });

  it("fails a claim for a version the report did not read", async () => {
    const { report } = await run();
    const tampered = structuredClone(report);
    const dep = tampered.claims.find((claim) => claim.kind === "dependency");
    if (dep?.check.type !== "manifest") throw new Error("fixture has no dependency claim");
    dep.check.new = "9.0.0";
    const result = await verifyReport(PRODUCT, tampered, { cacheDir: "unused", loadArchive });
    expect(result.failures).toHaveLength(1);
  });
});

describe("lab agreement checks", () => {
  it("records which artifact an agreeing check was taken on", async () => {
    const { report } = await run();
    const env = report.claims.find((claim) => claim.name === "ACME_LEGACY_LOG");
    expect(env?.artifact).toBe("source");
    expect(env?.corroboration).toEqual([
      { artifact: "package", type: "string-count", needle: "ACME_LEGACY_LOG", old: 1, new: 0 },
    ]);
  });

  it("fails a claim whose agreeing check is wrong", async () => {
    const { report } = await run();
    const tampered = structuredClone(report);
    const flag = tampered.claims.find((claim) => claim.name === "--skip-trust");
    const agreeing = flag?.corroboration?.find((check) => check.artifact === "package");
    if (agreeing?.type !== "definition") throw new Error("fixture has no bundle corroboration");
    agreeing.new += 1;
    const result = await verifyReport(PRODUCT, tampered, { cacheDir: "unused", loadArchive });
    expect(result.failures.map((failure) => failure.claim?.name)).toEqual(["--skip-trust"]);
    expect(result.failures[0]?.reason).toMatch(/^corroboration: /);
  });
});

describe("lab site index", () => {
  it("lists releases of publishable products and none of a held product", async () => {
    const { report } = await run();
    const dir = mkdtempSync(join(tmpdir(), "lab-index-"));
    for (const id of ["acme-cli", "held-cli"]) {
      mkdirSync(join(dir, id), { recursive: true });
      writeFileSync(join(dir, id, "1.1.0.json"), JSON.stringify({ ...report, product: id }));
    }
    const held: ProductConfig = { ...PRODUCT, id: "held-cli", hold: { reason: { ja: "保留", en: "On hold" } } };
    const index = buildSiteIndex([PRODUCT, held], dir);
    expect(index.products.map((product) => [product.id, product.releases.length, product.hold !== null])).toEqual([
      ["acme-cli", 1, false],
      ["held-cli", 0, true],
    ]);
    const release = index.products[0]?.releases[0];
    expect(release).toMatchObject({ version: "1.1.0", from: "1.0.0", claims: 4, notNamed: null });
    expect(release?.byKind).toEqual({ flag: 1, env: 1, "config-key": 1, dependency: 1 });
  });
});
