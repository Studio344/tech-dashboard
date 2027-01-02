/**
 * Independent re-verification of a published report.
 *
 * Given only a report and the product ledger, download the same two versions
 * again and re-evaluate every claim's check from the bytes. String counts use
 * a plain `indexOf` loop here on purpose: it shares no code with the
 * Aho-Corasick counter that produced the report, so a bug in one counter
 * shows up as a disagreement instead of confirming itself.
 */
import { readArchive, type Corpus } from "./archive.ts";
import { extractFromText, isCandidateFile, looksBinary } from "./extract.ts";
import { fetchBytes, resolveArtifactUrl } from "./fetch.ts";
import { extractManifestFacts } from "./manifests.ts";
import { rawName, type RunOptions } from "./run.ts";
import type { ArtifactConfig, Claim, ClaimCheck, ProductConfig, ReleaseReport } from "./types.ts";

export interface VerifyFailure {
  /** Absent when the failure concerns an artifact as a whole. */
  claim?: Claim;
  reason: string;
}

export interface VerifyResult {
  total: number;
  confirmed: number;
  failures: VerifyFailure[];
  /** Artifacts whose bytes no longer hash to what the report recorded. */
  changedArtifacts: string[];
}

function countBytes(needle: string, corpus: Corpus): number {
  const pattern = Buffer.from(needle, "utf8");
  let total = 0;
  for (const file of corpus.files) {
    for (let at = file.data.indexOf(pattern); at !== -1; at = file.data.indexOf(pattern, at + 1)) total += 1;
  }
  return total;
}

function definitionSites(
  product: ProductConfig,
  artifact: ArtifactConfig,
  corpus: Corpus,
  extractor: string,
  name: string,
): number {
  const ignore = (artifact.ignore ?? []).map((source) => new RegExp(source));
  const only = (artifact.only ?? []).map((source) => new RegExp(source));
  const flagSources = (artifact.flagSources ?? []).map((source) => new RegExp(source));
  const sites = new Set<string>();
  for (const file of corpus.files) {
    if (looksBinary(file.data) || !isCandidateFile(file.path, ignore, only)) continue;
    if (flagSources.length > 0 && !flagSources.some((re) => re.test(file.path))) continue;
    const candidates = extractFromText(file.path, file.data.toString("utf8"), {
      layout: artifact.layout,
      envPrefixes: product.envPrefixes,
    });
    for (const candidate of candidates) {
      if (candidate.basis === "definition" && candidate.extractor === extractor && candidate.name === name && !candidate.hidden) {
        sites.add(`${candidate.file}:${candidate.line ?? 0}`);
      }
    }
  }
  return sites.size;
}

function manifestValue(artifact: ArtifactConfig, corpus: Corpus, file: string, key: string): string | null {
  const facts = extractManifestFacts(corpus.files, {
    manifestPaths: artifact.manifestPaths,
    schemaFiles: (artifact.schemaFiles ?? []).map((source) => new RegExp(source)),
  });
  return facts.find((fact) => fact.file === file && fact.key === key)?.value ?? null;
}

function exclusive(oldCount: number, newCount: number, change: Claim["change"]): string | null {
  if (change === "added" && !(oldCount === 0 && newCount >= 1)) return `expected old=0 new>=1, saw old=${oldCount} new=${newCount}`;
  if (change === "removed" && !(oldCount >= 1 && newCount === 0)) return `expected old>=1 new=0, saw old=${oldCount} new=${newCount}`;
  return null;
}

function evaluate(
  product: ProductConfig,
  artifact: ArtifactConfig,
  claim: Claim,
  check: ClaimCheck,
  oldCorpus: Corpus,
  newCorpus: Corpus,
): string | null {
  if (check.type === "string-count") {
    const oldCount = countBytes(check.needle, oldCorpus);
    const newCount = countBytes(check.needle, newCorpus);
    if (oldCount !== check.old || newCount !== check.new) {
      return `count mismatch for "${check.needle}": report old=${check.old} new=${check.new}, bytes old=${oldCount} new=${newCount}`;
    }
    return exclusive(oldCount, newCount, claim.change);
  }
  if (check.type === "definition") {
    const oldCount = definitionSites(product, artifact, oldCorpus, check.extractor, check.name);
    const newCount = definitionSites(product, artifact, newCorpus, check.extractor, check.name);
    if (oldCount !== check.old || newCount !== check.new) {
      return `definition mismatch for ${check.name}: report old=${check.old} new=${check.new}, source old=${oldCount} new=${newCount}`;
    }
    return exclusive(oldCount, newCount, claim.change);
  }
  if (check.type === "manifest") {
    const oldValue = manifestValue(artifact, oldCorpus, check.file, check.key);
    const newValue = manifestValue(artifact, newCorpus, check.file, check.key);
    if (oldValue !== check.old || newValue !== check.new) {
      return `manifest mismatch for ${check.file}#${check.key}: report ${check.old} -> ${check.new}, file ${oldValue} -> ${newValue}`;
    }
    if (oldValue === newValue) return "manifest value did not change";
    return null;
  }
  if (check.type === "file") {
    const oldSize = oldCorpus.files.find((file) => file.path === check.path)?.data.length ?? null;
    const newSize = newCorpus.files.find((file) => file.path === check.path)?.data.length ?? null;
    if (oldSize !== check.old || newSize !== check.new) {
      return `file mismatch for ${check.path}: report ${check.old} -> ${check.new}, archive ${oldSize} -> ${newSize}`;
    }
    if ((oldSize === null) === (newSize === null)) return "file is present in both or neither version";
    return null;
  }
  const measure = (corpus: Corpus) =>
    check.metric === "archiveBytes" ? corpus.archiveBytes : check.metric === "unpackedBytes" ? corpus.unpackedBytes : corpus.files.length;
  const oldValue = measure(oldCorpus);
  const newValue = measure(newCorpus);
  // GitHub regenerates tag archives, so their compressed size is not a stable fact to re-check.
  if (check.metric === "archiveBytes" && artifact.source.kind === "github-tag") return null;
  if (oldValue !== check.old || newValue !== check.new) {
    return `metric mismatch for ${check.metric}: report ${check.old} -> ${check.new}, archive ${oldValue} -> ${newValue}`;
  }
  return null;
}

export async function verifyReport(
  product: ProductConfig,
  report: ReleaseReport,
  options: RunOptions,
): Promise<VerifyResult> {
  const result: VerifyResult = { total: report.claims.length, confirmed: 0, failures: [], changedArtifacts: [] };
  const failed = new Set<string>();
  const seen = new Set<string>();
  const load =
    options.loadArchive ??
    (async (artifact: ArtifactConfig, version: string) => {
      const url = await resolveArtifactUrl(artifact.source, version, options);
      return { url, bytes: await fetchBytes(url, options) };
    });

  for (const artifact of product.artifacts) {
    const claims = report.claims.filter((claim) => claim.artifact === artifact.id);
    const agreeing = report.claims.filter((claim) =>
      (claim.corroboration ?? []).some((check) => check.artifact === artifact.id),
    );
    if (claims.length === 0 && agreeing.length === 0) continue;
    const read = { rawName: rawName(artifact) };
    const oldCorpus = readArchive((await load(artifact, report.from)).bytes, read);
    const newCorpus = readArchive((await load(artifact, report.to)).bytes, read);
    const recorded = report.artifacts.find((pair) => pair.new.id === artifact.id);
    if (recorded && artifact.source.kind !== "github-tag") {
      if (recorded.old.sha256 !== oldCorpus.archiveSha256) result.changedArtifacts.push(`${artifact.id}@${report.from}`);
      if (recorded.new.sha256 !== newCorpus.archiveSha256) result.changedArtifacts.push(`${artifact.id}@${report.to}`);
    }
    for (const claim of claims) {
      seen.add(claim.id);
      const reason = evaluate(product, artifact, claim, claim.check, oldCorpus, newCorpus);
      if (reason !== null) {
        failed.add(claim.id);
        result.failures.push({ claim, reason });
      }
    }
    // What a page shows as agreement must hold too, on the artifact it names.
    for (const claim of agreeing) {
      for (const check of claim.corroboration ?? []) {
        if (check.artifact !== artifact.id) continue;
        const reason = evaluate(product, artifact, claim, check, oldCorpus, newCorpus);
        if (reason !== null) {
          failed.add(claim.id);
          result.failures.push({ claim, reason: `corroboration: ${reason}` });
        }
      }
    }
  }
  for (const claim of report.claims) {
    if (!seen.has(claim.id)) {
      failed.add(claim.id);
      result.failures.push({ claim, reason: `unknown artifact "${claim.artifact}"` });
    }
  }
  for (const artifact of result.changedArtifacts) {
    result.failures.push({ reason: `published bytes of ${artifact} differ from the recorded sha256` });
  }
  result.confirmed = result.total - failed.size;
  return result;
}
