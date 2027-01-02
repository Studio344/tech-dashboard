/**
 * Lab command line.
 *
 *   tsx lab/cli.ts products
 *   tsx lab/cli.ts list <product> [--count N]
 *   tsx lab/cli.ts run <product> <from> <to> [--out <dir>] [--no-notes] [--explain]
 *   tsx lab/cli.ts latest <product> [--count N] [--out <dir>]
 *   tsx lab/cli.ts sweep [--count N] [--out <dir>] [--include-held]
 *   tsx lab/cli.ts verify <report.json>...
 *   tsx lab/cli.ts index [--out <dir>]
 *
 * A report is written only after an independent recount of every claim
 * agrees with it (`lab/verify.ts`). A report that fails is not written.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { compareVersions, listVersions, type VersionInfo } from "./fetch.ts";
import { PRODUCTS, productById } from "./products.ts";
import { runPair, type RunOptions } from "./run.ts";
import { buildSiteIndex } from "./site-index.ts";
import type { ProductConfig, ReleaseReport } from "./types.ts";
import { verifyReport, type VerifyResult } from "./verify.ts";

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
  // A dedicated name on purpose: an ambient GITHUB_TOKEN is usually scoped to
  // one repository and must not be sent along with requests about others.
  if (process.env.LAB_GITHUB_TOKEN) options.githubToken = process.env.LAB_GITHUB_TOKEN;
  return options;
}

export async function stableVersions(product: ProductConfig, options: RunOptions): Promise<VersionInfo[]> {
  const source = product.artifacts[product.versionsFrom];
  if (!source) throw new Error(`${product.id}: versionsFrom is out of range`);
  const stable = new RegExp(product.stableVersion);
  const all = (await listVersions(source.source, options)).filter((item) => stable.test(item.version));
  if (product.datesFrom) {
    const dates = new Map((await listVersions(product.datesFrom, options)).map((item) => [item.version, item.publishedAt]));
    for (const item of all) item.publishedAt ??= dates.get(item.version);
  }
  return all.sort((a, b) => compareVersions(a.version, b.version));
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

function printFailures(result: VerifyResult): void {
  for (const failure of result.failures) {
    const subject = failure.claim ? `${failure.claim.kind} ${failure.claim.change} ${failure.claim.name}` : "artifact";
    console.log(`  FAIL ${subject}: ${failure.reason}`);
  }
}

/** Run one pair, recount it independently, and write it only if the recount agrees. */
async function runAndWrite(
  product: ProductConfig,
  from: string,
  to: string,
  out: string,
  options: RunOptions,
): Promise<boolean> {
  const report = await runPair(product, from, to, options);
  const recount = await verifyReport(product, report, options);
  console.log(`${summarize(report)} recount=${recount.confirmed}/${recount.total}`);
  if (recount.failures.length > 0) {
    printFailures(recount);
    console.log(`  NOT WRITTEN: ${product.id} ${to} failed its recount`);
    return false;
  }
  const path = reportPath(out, product.id, to);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(report, null, 2)}\n`);
  return true;
}

/** Verify the newest `count` releases of one product that have no report yet. */
async function latest(product: ProductConfig, count: number, out: string, options: RunOptions): Promise<number> {
  const versions = await stableVersions(product, options);
  let failed = 0;
  for (let i = Math.max(1, versions.length - count); i < versions.length; i += 1) {
    const from = versions[i - 1] as VersionInfo;
    const to = versions[i] as VersionInfo;
    if (existsSync(reportPath(out, product.id, to.version))) continue;
    const runOptions: RunOptions = { ...options };
    if (to.publishedAt) runOptions.publishedAt = to.publishedAt;
    try {
      if (!(await runAndWrite(product, from.version, to.version, out, runOptions))) failed += 1;
    } catch (error) {
      // One unreadable release must not stop the others; it is reported and counted.
      failed += 1;
      console.log(`  ERROR ${product.id} ${from.version} -> ${to.version}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return failed;
}

function writeIndex(out: string): void {
  const path = join(out, "_index.json");
  mkdirSync(out, { recursive: true });
  writeFileSync(path, `${JSON.stringify(buildSiteIndex(PRODUCTS, out), null, 2)}\n`);
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const command = args.shift();
  const out = flag(args, "--out") ?? DEFAULT_OUT;
  const count = Number(flag(args, "--count") ?? "0");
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
    const versions = await stableVersions(productById(args[0] ?? ""), options);
    for (const item of versions.slice(-(count || 20))) console.log(`${item.version}\t${item.publishedAt ?? ""}`);
    return;
  }
  if (command === "run") {
    const [id, from, to] = args;
    if (!id || !from || !to) throw new Error("usage: run <product> <from> <to>");
    const product = productById(id);
    // Same publication time as `latest` and `sweep` record, so a rerun does not lose it.
    const publishedAt = (await stableVersions(product, options)).find((item) => item.version === to)?.publishedAt;
    if (publishedAt) options.publishedAt = publishedAt;
    if (!(await runAndWrite(product, from, to, out, options))) process.exitCode = 1;
    return;
  }
  if (command === "latest") {
    if ((await latest(productById(args[0] ?? ""), count || 1, out, options)) > 0) process.exitCode = 1;
    return;
  }
  if (command === "sweep") {
    const includeHeld = toggle(args, "--include-held");
    let failed = 0;
    for (const product of PRODUCTS) {
      // A held product is not written next to publishable data unless asked.
      if (product.hold && !includeHeld) continue;
      try {
        failed += await latest(product, count || 1, out, options);
      } catch (error) {
        failed += 1;
        console.log(`  ERROR ${product.id}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    writeIndex(out);
    if (failed > 0) process.exitCode = 1;
    return;
  }
  if (command === "verify") {
    let failed = 0;
    for (const path of args) {
      const report = JSON.parse(readFileSync(path, "utf8")) as ReleaseReport;
      const result = await verifyReport(productById(report.product), report, options);
      console.log(`${report.product} ${report.from} -> ${report.to}: ${result.confirmed}/${result.total} claims re-confirmed`);
      printFailures(result);
      failed += result.failures.length;
    }
    if (failed > 0) process.exitCode = 1;
    return;
  }
  if (command === "index") {
    writeIndex(out);
    return;
  }
  throw new Error("usage: lab <products|list|run|latest|sweep|verify|index> ...");
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? (error.stack ?? error.message) : String(error));
  process.exit(1);
});
