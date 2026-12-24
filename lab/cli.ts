/**
 * Lab command line.
 *
 *   tsx lab/cli.ts list <product>
 *   tsx lab/cli.ts run <product> <from> <to> [--out <dir>] [--no-notes] [--explain]
 *   tsx lab/cli.ts latest <product> [--count N] [--out <dir>]
 *   tsx lab/cli.ts verify <report.json>...
 */
import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { compareVersions, listVersions, type VersionInfo } from "./fetch.ts";
import { PRODUCTS, productById } from "./products.ts";
import { runPair, type RunOptions } from "./run.ts";
import type { ProductConfig, ReleaseReport } from "./types.ts";
import { verifyReport } from "./verify.ts";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const DEFAULT_OUT = join(ROOT, "data", "lab");

function flag(args: string[], name: string): string | undefined {
  const at = args.indexOf(name);
  if (at < 0) return undefined;
  const value = args[at + 1];
  args.splice(at, 2);
  return value;
}

function toggle(args: string[], name: string): boolean {
  const at = args.indexOf(name);
  if (at < 0) return false;
  args.splice(at, 1);
  return true;
}

function fetchOptions(): RunOptions {
  const options: RunOptions = {
    cacheDir: process.env.LAB_CACHE_DIR ?? join(ROOT, ".lab-cache"),
  };
  if (process.env.GITHUB_TOKEN) options.githubToken = process.env.GITHUB_TOKEN;
  return options;
}

export async function stableVersions(product: ProductConfig, options: RunOptions): Promise<VersionInfo[]> {
  const source = product.artifacts[product.versionsFrom];
  if (!source) throw new Error(`${product.id}: versionsFrom is out of range`);
  const stable = new RegExp(product.stableVersion);
  const all = await listVersions(source.source, options);
  return all
    .filter((item) => stable.test(item.version))
    .sort((a, b) => compareVersions(a.version, b.version));
}

function reportPath(out: string, product: string, version: string): string {
  return join(out, product, `${version}.json`);
}

function summarize(report: ReleaseReport): string {
  const byKind = new Map<string, number>();
  for (const claim of report.claims) byKind.set(claim.kind, (byKind.get(claim.kind) ?? 0) + 1);
  const notNamed = report.claims.filter((claim) => claim.notes.status === "not-named").length;
  const kinds = [...byKind].map(([kind, count]) => `${kind}=${count}`).join(" ");
  return `${report.product} ${report.from} -> ${report.to}: raw=${report.funnel.rawCandidates} published=${report.claims.length} (${kinds}) notes=${report.notes.status} not-named=${notNamed}`;
}

async function runAndWrite(
  product: ProductConfig,
  from: string,
  to: string,
  out: string,
  options: RunOptions,
): Promise<ReleaseReport> {
  const report = await runPair(product, from, to, options);
  const path = reportPath(out, product.id, to);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(report, null, 2)}\n`);
  console.log(summarize(report));
  return report;
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const command = args.shift();
  const out = flag(args, "--out") ?? DEFAULT_OUT;
  const options = fetchOptions();
  if (toggle(args, "--no-notes")) options.skipNotes = true;
  if (toggle(args, "--explain")) {
    options.onReject = (rejection) =>
      console.log(`  rejected ${rejection.reason}: ${rejection.artifact} ${rejection.kind ?? ""} ${rejection.name ?? ""}`);
  }

  if (command === "products") {
    for (const product of PRODUCTS) console.log(`${product.id}\t${product.name}\t${product.vendor}`);
    return;
  }
  if (command === "list") {
    const product = productById(args[0] ?? "");
    const versions = await stableVersions(product, options);
    for (const item of versions.slice(-Number(flag(args, "--count") ?? "20"))) {
      console.log(`${item.version}\t${item.publishedAt ?? ""}`);
    }
    return;
  }
  if (command === "run") {
    const [id, from, to] = args;
    if (!id || !from || !to) throw new Error("usage: run <product> <from> <to>");
    await runAndWrite(productById(id), from, to, out, options);
    return;
  }
  if (command === "latest") {
    const count = Number(flag(args, "--count") ?? "1");
    const product = productById(args[0] ?? "");
    const versions = await stableVersions(product, options);
    const start = Math.max(1, versions.length - count);
    for (let i = start; i < versions.length; i += 1) {
      const from = versions[i - 1] as VersionInfo;
      const to = versions[i] as VersionInfo;
      if (existsSync(reportPath(out, product.id, to.version))) {
        console.log(`${product.id} ${to.version}: already verified`);
        continue;
      }
      const runOptions: RunOptions = { ...options };
      if (to.publishedAt) runOptions.publishedAt = to.publishedAt;
      await runAndWrite(product, from.version, to.version, out, runOptions);
    }
    return;
  }
  if (command === "verify") {
    let failed = 0;
    for (const path of args) {
      const report = JSON.parse(readFileSync(path, "utf8")) as ReleaseReport;
      const result = await verifyReport(productById(report.product), report, options);
      console.log(
        `${report.product} ${report.from} -> ${report.to}: ${result.confirmed}/${result.total} claims re-confirmed`,
      );
      for (const failure of result.failures) {
        failed += 1;
        console.log(`  FAIL ${failure.claim.kind} ${failure.claim.change} ${failure.claim.name}: ${failure.reason}`);
      }
    }
    if (failed > 0) process.exitCode = 1;
    return;
  }
  throw new Error("usage: lab <products|list|run|latest|verify> ...");
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? (error.stack ?? error.message) : String(error));
  process.exit(1);
});
