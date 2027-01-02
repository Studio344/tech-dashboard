/**
 * Shared types for the release verification lab.
 *
 * The lab downloads two published versions of a tool, reads them (never runs
 * them), and emits claims of the form "X exists in one version and not the
 * other". Every claim carries the mechanical check that produced it, so a
 * reader or an auditor can re-run the same check on the same published bytes.
 */

export type ArtifactSource =
  | {
      kind: "npm";
      /** Registry package name, e.g. "@google/gemini-cli". */
      package: string;
      /** Registry version for a product version; "{version}" is substituted. */
      versionTemplate?: string;
    }
  | {
      kind: "github-tag";
      /** "owner/repo" */
      repo: string;
      /** Tag for a product version; "{version}" is substituted. */
      tagTemplate: string;
    }
  | {
      /** One file attached to a GitHub release, e.g. a platform binary archive. */
      kind: "github-release-asset";
      repo: string;
      tagTemplate: string;
      /** Asset file name; "{version}" is substituted. */
      asset: string;
    }
  | {
      kind: "pypi";
      package: string;
      /** Which distribution to read. Wheels are zips, sdists are tar.gz. */
      dist: "sdist" | "wheel";
    }
  | {
      kind: "openvsx";
      namespace: string;
      name: string;
    };

/** How strings are laid out in the artifact, which decides how much we trust a token boundary. */
export type ArtifactLayout =
  /** Source files or unminified/minified JS: string literals keep their quotes. */
  | "text"
  /** Compiled binary whose string table packs literals with no delimiter. */
  | "packed-binary";

export interface ArtifactConfig {
  /** Stable id within the product, used in claim references. */
  id: string;
  label: { ja: string; en: string };
  source: ArtifactSource;
  layout: ArtifactLayout;
  /**
   * "raw": the download is one bare file (a single executable), not an
   * archive. Must be stated: the lab never guesses that unknown bytes are a
   * binary, because an HTML error page would then be "read" as the product.
   */
  format?: "raw";
  /** Regexes (on the stripped path) of files to ignore for candidate extraction. Counting always uses every file. */
  ignore?: string[];
  /** Only these files are scanned for candidates, when set. */
  only?: string[];
  /**
   * True for the vendor's own source tree. When a product has one, a name that
   * only ever occurs in another artifact (a bundle) comes from a bundled
   * third-party library and is not reported as a change of this product.
   */
  firstPartySource?: boolean;
  /**
   * Regexes of the files that declare the flags of the program a user starts.
   * A source tree can hold many other programs (sandbox helpers, test
   * clients); a flag declared only outside these files is not reported.
   */
  flagSources?: string[];
  /** Manifest files to read for dependencies. Defaults to the ones at the archive root. */
  manifestPaths?: string[];
  /** Regexes of JSON Schema files whose property paths are settings keys. Defaults to any `*schema*.json` outside test or vendored trees. */
  schemaFiles?: string[];
  /** Report added and removed files. Off for source trees, where file churn is not a user-visible change. */
  trackFiles?: boolean;
}

export type NotesSource =
  | {
      kind: "github-release";
      repo: string;
      tagTemplate: string;
      coverage?: NotesCoverage;
    }
  | {
      /** A changelog file with one heading per version. */
      kind: "changelog";
      coverage?: NotesCoverage;
      /** "{version}" is substituted, for a changelog read at the release's own tag. */
      url: string;
      /** Regex source matching the heading line of "{version}" (substituted, regex-escaped). */
      heading: string;
      /** Regex source matching any version heading line, which ends the section. */
      anyHeading: string;
    };

/**
 * "full": the source lists every change the vendor announces for a version.
 * "highlights": an excerpt. A name missing from an excerpt proves nothing, so
 * "not in the official notes" is only ever concluded from a "full" source.
 */
export type NotesCoverage = "full" | "highlights";

export type QuotePolicy =
  /** Permissive licence: short source lines may be quoted with attribution. */
  | "quote-with-attribution"
  /** Proprietary: publish identifier names only, never surrounding text. */
  | "identifiers-only";

export interface ProductConfig {
  id: string;
  name: string;
  vendor: string;
  homepage: string;
  license: { spdx: string; quotePolicy: QuotePolicy };
  /** Where the version list comes from (index into `artifacts`). */
  versionsFrom: number;
  /** A registry that knows publication times, when the version source (git tags) does not. */
  datesFrom?: ArtifactSource;
  /** Regex source a version must match to count as a stable release. */
  stableVersion: string;
  artifacts: ArtifactConfig[];
  notes: NotesSource[];
  /** Upper-case prefixes that mark this product's environment variables. */
  envPrefixes: string[];
  /**
   * Site publication hold. The lab still computes and stores results, but the
   * site does not render this product until the owner lifts the hold.
   */
  hold?: { reason: { ja: string; en: string } };
}

export type ClaimKind =
  | "flag"
  | "env"
  | "command"
  | "config-key"
  | "model-id"
  | "dependency"
  | "file"
  | "size";

export type ClaimChange = "added" | "removed" | "changed";

/** "This byte string occurs N times across every file of the version." */
export interface StringCountCheck {
  type: "string-count";
  needle: string;
  old: number;
  new: number;
}

/** "This definition (found by a named extractor) exists N times." */
export interface DefinitionCheck {
  type: "definition";
  extractor: string;
  name: string;
  old: number;
  new: number;
}

/** "This key of this manifest file has this value." `null` means absent. */
export interface ManifestCheck {
  type: "manifest";
  file: string;
  key: string;
  old: string | null;
  new: string | null;
}

/** "This file exists with this byte size." `null` means absent. */
export interface FileCheck {
  type: "file";
  path: string;
  old: number | null;
  new: number | null;
}

/** "The archive as a whole measures this." */
export interface MetricCheck {
  type: "metric";
  metric: "archiveBytes" | "unpackedBytes" | "fileCount";
  old: number;
  new: number;
}

export type ClaimCheck =
  | StringCountCheck
  | DefinitionCheck
  | ManifestCheck
  | FileCheck
  | MetricCheck;

/** A second check that agrees with the primary one, on the artifact it names. */
export type Corroboration = ClaimCheck & { artifact: string };

export interface Evidence {
  /** Which side the location is on. */
  side: "old" | "new";
  file: string;
  line?: number;
  /** Byte offset, for files without meaningful lines. */
  offset?: number;
  /** One source line, only when the licence allows quoting. */
  snippet?: string;
}

export type NotesStatus =
  /** The name (or a spelling variant) appears in the official notes text. */
  | "named"
  /** The official notes were read and no variant of the name appears. */
  | "not-named"
  /**
   * No complete official notes could be read (or only an excerpt was), so
   * nothing is claimed about what they omit.
   */
  | "unchecked"
  /**
   * The name is an ordinary word ("storage") that the notes use in prose, so a
   * literal search cannot tell whether they mean this item.
   */
  | "indeterminate"
  /** The claim is not something notes would name (sizes, file counts). */
  | "not-applicable";

export interface Claim {
  id: string;
  kind: ClaimKind;
  change: ClaimChange;
  /** What changed, as the user would type or read it. */
  name: string;
  /** Artifact id inside the product. */
  artifact: string;
  /** How the claim was located. "definition" > "context" > "string". */
  basis: "definition" | "context" | "string";
  check: ClaimCheck;
  /** Additional checks that agree with the primary one (e.g. the shipped binary). */
  corroboration?: Corroboration[];
  evidence: Evidence[];
  notes: { status: NotesStatus; matched?: string };
}

export interface ArtifactVersionInfo {
  id: string;
  url: string;
  archiveBytes: number;
  unpackedBytes: number;
  fileCount: number;
  sha256: string;
}

export interface NotesInfo {
  status: "read" | "unavailable";
  /** True when at least one "full" source was read, which is what "not-named" needs. */
  complete: boolean;
  sources: { kind: string; url: string; coverage: NotesCoverage; sha256?: string; chars?: number; error?: string }[];
}

export interface ReleaseReport {
  schemaVersion: 1;
  product: string;
  from: string;
  to: string;
  /** ISO time the newer version was published, when the registry says. */
  publishedAt?: string;
  generatedAt: string;
  labVersion: string;
  artifacts: { old: ArtifactVersionInfo; new: ArtifactVersionInfo }[];
  notes: NotesInfo;
  claims: Claim[];
  /** What the gate threw away, by reason. Kept so the funnel stays visible. */
  funnel: {
    rawCandidates: number;
    rejected: Record<string, number>;
    published: number;
  };
}
