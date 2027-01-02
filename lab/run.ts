/**
 * One release pair -> one verified report.
 *
 * Pipeline: download both versions -> read in memory -> propose candidates ->
 * diff -> GATE -> compare against official notes.
 *
 * The gate is the only thing that decides publication, and it is the same
 * rule for every product:
 *
 *   added:   the name is absent from the old version and present in the new
 *   removed: the name is present in the old version and absent from the new
 *
 * "Absent" is checked on the raw bytes of every file in the archive with an
 * exact substring count, not on extractor output, so a string that merely
 * moved, or that an extractor failed to recognise on one side, cannot become
 * a claim.
 */
import { createHash } from "node:crypto";
import { countOccurrences } from "./aho.ts";
import { readArchive, type Corpus, type CorpusFile } from "./archive.ts";
import {
  extractFromPackedBinary,
  extractFromText,
  isCandidateFile,
  looksBinary,
  type Candidate,
} from "./extract.ts";
import { fetchBytes, resolveArtifactUrl, type FetchOptions } from "./fetch.ts";
import { extractManifestFacts, type ManifestFact } from "./manifests.ts";
import { loadNotes, notesStatusFor } from "./notes.ts";
import type {
  ArtifactConfig,
  ArtifactVersionInfo,
  Claim,
  ClaimCheck,
  Corroboration,
  ClaimKind,
  Evidence,
  ProductConfig,
  ReleaseReport,
} from "./types.ts";

export const LAB_VERSION = "2";

/** Text files larger than this are not scanned for candidates (they are still counted). */
const MAX_TEXT_SCAN_BYTES = 80 * 1024 * 1024;
const BINARY_CHUNK = 48 * 1024 * 1024;
const BINARY_OVERLAP = 4096;
const MIN_PACKED_BINARY_BYTES = 256 * 1024;
const MAX_FILE_CLAIMS_PER_SIDE = 12;
const SIZE_CHANGE_RATIO = 0.05;
const SIZE_CHANGE_MIN_BYTES = 1024 * 1024;

interface SideScan {
  corpus: Corpus;
  info: ArtifactVersionInfo;
  candidates: Candidate[];
  manifest: ManifestFact[];
}

function compile(patterns: readonly string[] | undefined): RegExp[] {
  return (patterns ?? []).map((source) => new RegExp(source));
}

function scanSide(
  product: ProductConfig,
  artifact: ArtifactConfig,
  corpus: Corpus,
  url: string,
): SideScan {
  const ignore = compile(artifact.ignore);
  const only = compile(artifact.only);
  const options = { layout: artifact.layout, envPrefixes: product.envPrefixes };
  const candidates: Candidate[] = [];
  for (const file of corpus.files) {
    const binary = looksBinary(file.data);
    if (binary) {
      if (artifact.layout !== "packed-binary" || file.data.length < MIN_PACKED_BINARY_BYTES) continue;
      if (ignore.some((re) => re.test(file.path))) continue;
      if (only.length > 0 && !only.some((re) => re.test(file.path))) continue;
      for (let start = 0; start < file.data.length; start += BINARY_CHUNK) {
        const end = Math.min(file.data.length, start + BINARY_CHUNK + BINARY_OVERLAP);
        const chunk = file.data.toString("latin1", start, end);
        for (const candidate of extractFromPackedBinary(file.path, chunk, start, options)) {
          candidates.push(candidate);
        }
      }
      continue;
    }
    if (file.data.length > MAX_TEXT_SCAN_BYTES) continue;
    if (!isCandidateFile(file.path, ignore, only)) continue;
    for (const candidate of extractFromText(file.path, file.data.toString("utf8"), options)) {
      candidates.push(candidate);
    }
  }
  return {
    corpus,
    info: {
      id: artifact.id,
      url,
      archiveBytes: corpus.archiveBytes,
      unpackedBytes: corpus.unpackedBytes,
      fileCount: corpus.files.length,
      sha256: corpus.archiveSha256,
    },
    candidates,
    manifest: extractManifestFacts(corpus.files, {
      manifestPaths: artifact.manifestPaths,
      schemaFiles: compile(artifact.schemaFiles),
    }),
  };
}

/** File name a raw (single-file) artifact is read under. */
export function rawName(artifact: ArtifactConfig): string | undefined {
  if (artifact.format !== "raw") return undefined;
  return artifact.source.kind === "github-release-asset" ? artifact.source.asset.replaceAll("{version}", "VERSION") : artifact.id;
}

function buffers(corpus: Corpus): Uint8Array[] {
  return corpus.files.map((file) => file.data);
}

type Basis = Candidate["basis"];
const BASIS_RANK: Record<Basis, number> = { definition: 3, context: 2, string: 1 };

interface Grouped {
  kind: ClaimKind;
  name: string;
  best: Candidate;
  /** Distinct definition sites (file:line) per extractor that a user can reach. */
  definitionSites: Map<string, Set<string>>;
  /** Why the other definition sites were left out. */
  unreachable?: "hidden-by-vendor" | "helper-program-flag";
}

/** Why a user cannot type a declared flag, or `undefined` when they can. */
function unreachableFlag(candidate: Candidate, flagSources: readonly RegExp[]): Grouped["unreachable"] {
  if (flagSources.length > 0 && !flagSources.some((re) => re.test(candidate.file))) return "helper-program-flag";
  return candidate.hidden === true ? "hidden-by-vendor" : undefined;
}

function group(candidates: readonly Candidate[], flagSources: readonly RegExp[]): Map<string, Grouped> {
  const out = new Map<string, Grouped>();
  for (const candidate of candidates) {
    const key = `${candidate.kind}\u0000${candidate.name}`;
    let entry = out.get(key);
    if (!entry) {
      entry = { kind: candidate.kind, name: candidate.name, best: candidate, definitionSites: new Map() };
      out.set(key, entry);
    } else if (BASIS_RANK[candidate.basis] > BASIS_RANK[entry.best.basis]) {
      entry.best = candidate;
    }
    if (candidate.basis === "definition" && candidate.extractor) {
      const unreachable = unreachableFlag(candidate, flagSources);
      if (unreachable !== undefined) {
        entry.unreachable ??= unreachable;
        continue;
      }
      // The evidence shown must be a declaration that counts.
      if (entry.definitionSites.size === 0) entry.best = candidate;
      let sites = entry.definitionSites.get(candidate.extractor);
      if (!sites) {
        sites = new Set();
        entry.definitionSites.set(candidate.extractor, sites);
      }
      sites.add(`${candidate.file}:${candidate.line ?? candidate.offset ?? 0}`);
    }
  }
  return out;
}

function claimId(product: string, to: string, artifact: string, kind: string, change: string, name: string): string {
  return createHash("sha256")
    .update([product, to, artifact, kind, change, name].join("\u0000"))
    .digest("hex")
    .slice(0, 16);
}

function evidenceOf(candidate: Candidate, side: "old" | "new", quote: boolean): Evidence {
  const evidence: Evidence = { side, file: candidate.file };
  if (candidate.line !== undefined) evidence.line = candidate.line;
  if (candidate.offset !== undefined) evidence.offset = candidate.offset;
  if (quote && candidate.snippet) evidence.snippet = candidate.snippet;
  return evidence;
}

/** Distinct byte contexts that follow `needle`, capped at two (all we ask is "more than one"). */
function distinctRightContexts(needle: string, files: readonly CorpusFile[]): number {
  const pattern = Buffer.from(needle, "utf8");
  const seen = new Set<string>();
  for (const file of files) {
    for (let at = file.data.indexOf(pattern); at !== -1; at = file.data.indexOf(pattern, at + 1)) {
      const end = at + pattern.length;
      seen.add(file.data.toString("latin1", end, Math.min(file.data.length, end + 6)));
      if (seen.size >= 2) return seen.size;
    }
  }
  return seen.size;
}

/** `chunk-AB12CD34.js` style names differ on every build; compare them by shape. */
function stableFileKey(path: string): string {
  return path.replace(/([-._])[A-Za-z0-9_]{8}(?=\.[a-z0-9]+$)/g, (whole, sep: string) => {
    const body = whole.slice(1);
    const looksHashed = /[0-9]/.test(body) ? /[A-Za-z]/.test(body) : /^[A-Z0-9]{8}$/.test(body);
    return looksHashed ? `${sep}*` : whole;
  });
}

interface Funnel {
  rawCandidates: number;
  rejected: Record<string, number>;
  /** Optional listener, so a person can see which names the gate threw away. */
  onReject?: (rejection: Rejection) => void;
}

export interface Rejection {
  reason: string;
  artifact: string;
  kind?: ClaimKind;
  name?: string;
}

function reject(funnel: Funnel, reason: string, detail: Omit<Rejection, "reason">, count = 1): void {
  funnel.rejected[reason] = (funnel.rejected[reason] ?? 0) + count;
  funnel.onReject?.({ reason, ...detail });
}

function tokenClaims(
  product: ProductConfig,
  artifact: ArtifactConfig,
  to: string,
  oldSide: SideScan,
  newSide: SideScan,
  funnel: Funnel,
): Claim[] {
  const quote = product.license.quotePolicy === "quote-with-attribution";
  const flagSources = compile(artifact.flagSources);
  const oldGroups = group(oldSide.candidates, flagSources);
  const newGroups = group(newSide.candidates, flagSources);
  const proposals: { change: "added" | "removed"; entry: Grouped }[] = [];
  for (const [key, entry] of newGroups) if (!oldGroups.has(key)) proposals.push({ change: "added", entry });
  for (const [key, entry] of oldGroups) if (!newGroups.has(key)) proposals.push({ change: "removed", entry });
  funnel.rawCandidates += proposals.length;

  const needles = [...new Set(proposals.map((proposal) => proposal.entry.name))];
  const oldCounts = countOccurrences(needles, buffers(oldSide.corpus));
  const newCounts = countOccurrences(needles, buffers(newSide.corpus));

  const claims: Claim[] = [];
  for (const { change, entry } of proposals) {
    const oldCount = oldCounts.get(entry.name) ?? 0;
    const newCount = newCounts.get(entry.name) ?? 0;
    const presentCount = change === "added" ? newCount : oldCount;
    const absentCount = change === "added" ? oldCount : newCount;
    const presentSide = change === "added" ? newSide : oldSide;
    const side = change === "added" ? "new" : "old";

    // THE GATE. Everything above only proposes.
    const detail = { artifact: artifact.id, kind: entry.kind, name: entry.name };
    if (absentCount !== 0) {
      reject(funnel, "present-in-both-versions", detail);
      continue;
    }
    const basis = entry.best.basis;
    let check: ClaimCheck;
    if (entry.kind === "flag") {
      if (basis === "definition") {
        if (entry.definitionSites.size === 0) {
          reject(funnel, entry.unreachable ?? "flag-without-declaration", detail);
          continue;
        }
        const extractor = entry.best.extractor ?? "definition";
        const sites = entry.definitionSites.get(extractor)?.size ?? 1;
        check = {
          type: "definition",
          extractor,
          name: entry.name,
          old: change === "added" ? 0 : sites,
          new: change === "added" ? sites : 0,
        };
      } else if (basis === "string" && artifact.layout === "packed-binary") {
        if (presentCount < 1) {
          reject(funnel, "not-found-as-bytes", detail);
          continue;
        }
        if (distinctRightContexts(entry.name, presentSide.corpus.files) < 2) {
          reject(funnel, "packed-token-boundary-unproven", detail);
          continue;
        }
        check = { type: "string-count", needle: entry.name, old: oldCount, new: newCount };
      } else {
        // A quoted "--x" in source can be an argument this tool passes to
        // another program. Without a declaration it is not published as a flag.
        reject(funnel, "flag-without-declaration", detail);
        continue;
      }
    } else {
      if (presentCount < 1) {
        reject(funnel, "not-found-as-bytes", detail);
        continue;
      }
      if (basis === "string" && distinctRightContexts(entry.name, presentSide.corpus.files) < 2) {
        reject(funnel, "packed-token-boundary-unproven", detail);
        continue;
      }
      check = { type: "string-count", needle: entry.name, old: oldCount, new: newCount };
    }

    const claim: Claim = {
      id: claimId(product.id, to, artifact.id, entry.kind, change, entry.name),
      kind: entry.kind,
      change,
      name: entry.name,
      artifact: artifact.id,
      basis,
      check,
      evidence: [evidenceOf(entry.best, side, quote)],
      notes: { status: "unchecked" },
    };
    // A declared flag whose literal spelling also occurs (help text, docs) on
    // the present side only: a second, simpler check that agrees. A flag that
    // is only ever derived from a declaration has no literal to count.
    if (check.type === "definition" && presentCount >= 1) {
      claim.corroboration = [
        { artifact: artifact.id, type: "string-count", needle: entry.name, old: oldCount, new: newCount },
      ];
    }
    claims.push(claim);
  }
  return claims;
}

function manifestClaims(
  product: ProductConfig,
  artifact: ArtifactConfig,
  from: string,
  to: string,
  oldSide: SideScan,
  newSide: SideScan,
  funnel: Funnel,
): Claim[] {
  const key = (fact: ManifestFact) => `${fact.kind}\u0000${fact.file}\u0000${fact.key}`;
  const oldFacts = new Map(oldSide.manifest.map((fact) => [key(fact), fact]));
  const newFacts = new Map(newSide.manifest.map((fact) => [key(fact), fact]));
  const oldFiles = new Set(oldSide.corpus.files.map((file) => file.path));
  const newFiles = new Set(newSide.corpus.files.map((file) => file.path));
  const claims: Claim[] = [];
  const push = (fact: ManifestFact, change: Claim["change"], oldValue: string | null, newValue: string | null) => {
    funnel.rawCandidates += 1;
    // A key that "appears" only because the whole manifest file is new or gone
    // says nothing about the setting itself.
    if (!oldFiles.has(fact.file) || !newFiles.has(fact.file)) {
      reject(funnel, "manifest-file-not-in-both-versions", { artifact: artifact.id, kind: fact.kind, name: fact.name });
      return;
    }
    // A platform package pinned to the product's own version moves with every
    // release by construction; it restates the version number.
    if (fact.kind === "dependency" && oldValue === from && newValue === to) {
      reject(funnel, "own-version-pin", { artifact: artifact.id, kind: fact.kind, name: fact.name });
      return;
    }
    claims.push({
      id: claimId(product.id, to, artifact.id, fact.kind, change, `${fact.file}#${fact.key}`),
      kind: fact.kind,
      change,
      name: fact.name,
      artifact: artifact.id,
      basis: "definition",
      check: { type: "manifest", file: fact.file, key: fact.key, old: oldValue, new: newValue },
      evidence: [{ side: change === "removed" ? "old" : "new", file: fact.file }],
      notes: { status: "unchecked" },
    });
  };
  // A setting that arrives with its whole parent object is implied by the
  // parent; listing every child would restate one change several times.
  const impliedByParent = (fact: ManifestFact, present: Map<string, ManifestFact>, absent: Map<string, ManifestFact>) => {
    if (fact.kind !== "config-key") return false;
    const parts = fact.key.split(".");
    for (let depth = parts.length - 1; depth >= 1; depth -= 1) {
      const parent = `${fact.kind}\u0000${fact.file}\u0000${parts.slice(0, depth).join(".")}`;
      if (present.has(parent) && !absent.has(parent)) return true;
    }
    return false;
  };
  for (const [id, fact] of newFacts) {
    const before = oldFacts.get(id);
    if (!before) {
      if (impliedByParent(fact, newFacts, oldFacts)) continue;
      push(fact, "added", null, fact.value);
    } else if (before.value !== fact.value && fact.kind === "dependency") push(fact, "changed", before.value, fact.value);
  }
  for (const [id, fact] of oldFacts) {
    if (newFacts.has(id) || impliedByParent(fact, oldFacts, newFacts)) continue;
    push(fact, "removed", fact.value, null);
  }
  return claims;
}

function fileAndSizeClaims(
  product: ProductConfig,
  artifact: ArtifactConfig,
  to: string,
  oldSide: SideScan,
  newSide: SideScan,
  funnel: Funnel,
): Claim[] {
  const claims: Claim[] = [];
  const metric = (name: "archiveBytes" | "unpackedBytes" | "fileCount", minDelta: number) => {
    const before = oldSide.info[name];
    const after = newSide.info[name];
    const delta = Math.abs(after - before);
    if (delta < minDelta || delta < Math.max(before, 1) * SIZE_CHANGE_RATIO) return;
    funnel.rawCandidates += 1;
    claims.push({
      id: claimId(product.id, to, artifact.id, "size", "changed", name),
      kind: "size",
      change: "changed",
      name,
      artifact: artifact.id,
      basis: "definition",
      check: { type: "metric", metric: name, old: before, new: after },
      evidence: [],
      notes: { status: "not-applicable" },
    });
  };
  metric("archiveBytes", SIZE_CHANGE_MIN_BYTES);
  metric("unpackedBytes", SIZE_CHANGE_MIN_BYTES);
  metric("fileCount", 5);

  if (artifact.trackFiles === false) return claims;
  const index = (files: readonly CorpusFile[]) => {
    const map = new Map<string, CorpusFile>();
    for (const file of files) map.set(stableFileKey(file.path), file);
    return map;
  };
  const oldIndex = index(oldSide.corpus.files);
  const newIndex = index(newSide.corpus.files);
  const side = (
    change: "added" | "removed",
    present: Map<string, CorpusFile>,
    absent: Map<string, CorpusFile>,
    absentPaths: Set<string>,
  ) => {
    const hits = [...present.entries()]
      .filter(([stable, file]) => !absent.has(stable) && !absentPaths.has(file.path))
      .map(([, file]) => file)
      .sort((a, b) => b.data.length - a.data.length || (a.path < b.path ? -1 : 1));
    funnel.rawCandidates += hits.length;
    if (hits.length > MAX_FILE_CLAIMS_PER_SIDE) {
      reject(funnel, "file-change-beyond-listing-limit", { artifact: artifact.id, kind: "file" }, hits.length - MAX_FILE_CLAIMS_PER_SIDE);
    }
    for (const file of hits.slice(0, MAX_FILE_CLAIMS_PER_SIDE)) {
      claims.push({
        id: claimId(product.id, to, artifact.id, "file", change, file.path),
        kind: "file",
        change,
        name: file.path,
        artifact: artifact.id,
        basis: "definition",
        check: {
          type: "file",
          path: file.path,
          old: change === "added" ? null : file.data.length,
          new: change === "added" ? file.data.length : null,
        },
        evidence: [{ side: change === "added" ? "new" : "old", file: file.path }],
        notes: { status: "unchecked" },
      });
    }
  };
  side("added", newIndex, oldIndex, new Set(oldSide.corpus.files.map((file) => file.path)));
  side("removed", oldIndex, newIndex, new Set(newSide.corpus.files.map((file) => file.path)));
  return claims;
}

const KIND_ORDER: ClaimKind[] = ["flag", "command", "env", "config-key", "model-id", "dependency", "file", "size"];

export interface RunOptions extends FetchOptions {
  /** Injected for tests: returns the archive bytes of one artifact version. */
  loadArchive?: (artifact: ArtifactConfig, version: string) => Promise<{ url: string; bytes: Buffer }>;
  /** Skip the official notes lookup (claims are then "unchecked"). */
  skipNotes?: boolean;
  now?: () => Date;
  publishedAt?: string;
  /** Called for every candidate the gate rejects. */
  onReject?: (rejection: Rejection) => void;
}

export async function runPair(
  product: ProductConfig,
  from: string,
  to: string,
  options: RunOptions,
): Promise<ReleaseReport> {
  const funnel: Funnel = { rawCandidates: 0, rejected: {}, onReject: options.onReject };
  const claims: Claim[] = [];
  const artifacts: ReleaseReport["artifacts"] = [];
  const load =
    options.loadArchive ??
    (async (artifact: ArtifactConfig, version: string) => {
      const url = await resolveArtifactUrl(artifact.source, version, options);
      return { url, bytes: await fetchBytes(url, options) };
    });

  // The vendor's own source tree goes first: other artifacts are checked against it.
  const ordered = [...product.artifacts].sort(
    (a, b) => Number(b.firstPartySource === true) - Number(a.firstPartySource === true),
  );
  const firstParty: Corpus[] = [];
  const firstPartyClaims = new Set<string>();
  // Flags the vendor's source declares as hidden or for a helper program. A
  // minified bundle can lose that mark, so the source decides for it too.
  const unreachableInSource = new Map<string, string>();
  const claimKey = (claim: Claim) => `${claim.kind}\u0000${claim.change}\u0000${claim.name}`;
  const perArtifact = new Map<string, Claim[]>();
  for (const artifact of ordered) {
    const oldArchive = await load(artifact, from);
    const newArchive = await load(artifact, to);
    const read = { rawName: rawName(artifact) };
    const oldSide = scanSide(product, artifact, readArchive(oldArchive.bytes, read), oldArchive.url);
    const newSide = scanSide(product, artifact, readArchive(newArchive.bytes, read), newArchive.url);
    artifacts.push({ old: oldSide.info, new: newSide.info });
    let tokens = tokenClaims(product, artifact, to, oldSide, newSide, funnel);
    if (artifact.firstPartySource === true) {
      const flagSources = compile(artifact.flagSources);
      for (const side of [oldSide, newSide]) {
        for (const entry of group(side.candidates, flagSources).values()) {
          if (entry.unreachable && entry.definitionSites.size === 0) unreachableInSource.set(entry.name, entry.unreachable);
        }
      }
      firstParty.push(oldSide.corpus, newSide.corpus);
      for (const claim of tokens) firstPartyClaims.add(claimKey(claim));
    } else if (firstParty.length > 0 && tokens.length > 0) {
      // A name the vendor's own source neither declares nor spells, in either
      // version, was brought in by a bundled library. True, but not a change
      // of this product.
      const inSource = countOccurrences(
        [...new Set(tokens.map((claim) => claim.name))],
        firstParty.flatMap((corpus) => buffers(corpus)),
      );
      tokens = tokens.filter((claim) => {
        const unreachable = claim.kind === "flag" ? unreachableInSource.get(claim.name) : undefined;
        if (unreachable !== undefined && !firstPartyClaims.has(claimKey(claim))) {
          reject(funnel, unreachable, { artifact: artifact.id, kind: claim.kind, name: claim.name });
          return false;
        }
        if (firstPartyClaims.has(claimKey(claim)) || (inSource.get(claim.name) ?? 0) > 0) return true;
        reject(funnel, "only-in-bundled-dependency", { artifact: artifact.id, kind: claim.kind, name: claim.name });
        return false;
      });
    }
    perArtifact.set(artifact.id, [
      ...tokens,
      ...manifestClaims(product, artifact, from, to, oldSide, newSide, funnel),
      ...fileAndSizeClaims(product, artifact, to, oldSide, newSide, funnel),
    ]);
  }
  // Report order follows the product ledger, not the scan order.
  artifacts.sort(
    (a, b) =>
      product.artifacts.findIndex((item) => item.id === a.new.id) -
      product.artifacts.findIndex((item) => item.id === b.new.id),
  );
  for (const artifact of product.artifacts) claims.push(...(perArtifact.get(artifact.id) ?? []));

  // The same name can surface from two artifacts (source tag and shipped
  // package). Keep the strongest basis and remember the other as agreement.
  const byName = new Map<string, Claim>();
  const merged: Claim[] = [];
  for (const claim of claims) {
    if (claim.kind === "file" || claim.kind === "size" || claim.kind === "config-key") {
      merged.push(claim);
      continue;
    }
    // One dependency bumped identically in several workspace manifests is one change.
    const values = claim.check.type === "manifest" ? `\u0000${claim.check.old}\u0000${claim.check.new}` : "";
    const key = `${claim.kind}\u0000${claim.change}\u0000${claim.name}${values}`;
    const existing = byName.get(key);
    if (!existing) {
      byName.set(key, claim);
      merged.push(claim);
      continue;
    }
    // Strongest basis wins; on a tie the vendor's own source is the primary.
    const rank = (item: Claim) =>
      BASIS_RANK[item.basis] * 2 +
      Number(product.artifacts.find((artifact) => artifact.id === item.artifact)?.firstPartySource === true);
    const [keep, other] = rank(claim) > rank(existing) ? [claim, existing] : [existing, claim];
    const agreeing: Corroboration[] = [{ artifact: other.artifact, ...other.check }, ...(other.corroboration ?? [])];
    keep.corroboration = [...(keep.corroboration ?? []), ...agreeing];
    keep.evidence = [...keep.evidence, ...other.evidence];
    if (keep !== existing) {
      merged[merged.indexOf(existing)] = keep;
      byName.set(key, keep);
    }
  }

  const notes = options.skipNotes
    ? { info: { status: "unavailable" as const, complete: false, sources: [] }, text: "" }
    : await loadNotes(product.notes, to, options);
  for (const claim of merged) claim.notes = notesStatusFor(claim, notes);

  merged.sort(
    (a, b) =>
      KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind) ||
      (a.change < b.change ? -1 : a.change > b.change ? 1 : 0) ||
      (a.name < b.name ? -1 : a.name > b.name ? 1 : 0),
  );

  const report: ReleaseReport = {
    schemaVersion: 1,
    product: product.id,
    from,
    to,
    generatedAt: (options.now?.() ?? new Date()).toISOString(),
    labVersion: LAB_VERSION,
    artifacts,
    notes: notes.info,
    claims: merged,
    funnel: { rawCandidates: funnel.rawCandidates, rejected: funnel.rejected, published: merged.length },
  };
  const publishedAt = options.publishedAt ?? ("publishedAt" in notes ? notes.publishedAt : undefined);
  if (publishedAt) report.publishedAt = publishedAt;
  return report;
}
