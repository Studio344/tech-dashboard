/**
 * `data/lab/_index.json`: what the site needs to list products and releases
 * without importing lab code (the web build is self-contained).
 *
 * A product on publication hold appears with its hold reason and no releases,
 * so the site can say why it is absent without showing any of its names.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { compareVersions } from "./fetch.ts";
import type { ArtifactSource, ClaimKind, ProductConfig, ReleaseReport } from "./types.ts";

export interface SiteIndexRelease {
  version: string;
  from: string;
  publishedAt: string | null;
  generatedAt: string;
  claims: number;
  byKind: Partial<Record<ClaimKind, number>>;
  /** Claims the complete official notes do not name. `null` when no complete notes were read. */
  notNamed: number | null;
}

export interface SiteIndexProduct {
  id: string;
  name: string;
  vendor: string;
  homepage: string;
  license: { spdx: string; quotePolicy: ProductConfig["license"]["quotePolicy"] };
  hold: { reason: { ja: string; en: string } } | null;
  artifacts: {
    id: string;
    label: { ja: string; en: string };
    kind: ArtifactSource["kind"];
    layout: ProductConfig["artifacts"][number]["layout"];
    /** Public repository and tag template, so a page can link a file at the released tag. */
    repo: string | null;
    tagTemplate: string | null;
  }[];
  releases: SiteIndexRelease[];
}

export interface SiteIndex {
  schemaVersion: 1;
  products: SiteIndexProduct[];
}

export function readReports(dataDir: string, productId: string): ReleaseReport[] {
  const dir = join(dataDir, productId);
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((name) => name.endsWith(".json"))
    .map((name) => JSON.parse(readFileSync(join(dir, name), "utf8")) as ReleaseReport)
    .sort((a, b) => compareVersions(b.to, a.to));
}

/** No timestamp of its own: the same reports always produce the same index. */
export function buildSiteIndex(products: readonly ProductConfig[], dataDir: string): SiteIndex {
  return {
    schemaVersion: 1,
    products: products.map((product) => {
      const held = product.hold !== undefined;
      const reports = held ? [] : readReports(dataDir, product.id);
      return {
        id: product.id,
        name: product.name,
        vendor: product.vendor,
        homepage: product.homepage,
        license: product.license,
        hold: product.hold ?? null,
        artifacts: product.artifacts.map((artifact) => ({
          id: artifact.id,
          label: artifact.label,
          kind: artifact.source.kind,
          layout: artifact.layout,
          repo: "repo" in artifact.source ? artifact.source.repo : null,
          tagTemplate: "tagTemplate" in artifact.source ? artifact.source.tagTemplate : null,
        })),
        releases: reports.map((report) => {
          const byKind: Partial<Record<ClaimKind, number>> = {};
          for (const claim of report.claims) byKind[claim.kind] = (byKind[claim.kind] ?? 0) + 1;
          return {
            version: report.to,
            from: report.from,
            publishedAt: report.publishedAt ?? null,
            generatedAt: report.generatedAt,
            claims: report.claims.length,
            byKind,
            notNamed: report.notes.complete
              ? report.claims.filter((claim) => claim.notes.status === "not-named").length
              : null,
          };
        }),
      };
    }),
  };
}
