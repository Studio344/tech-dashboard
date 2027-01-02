import indexJson from "../../../data/lab/_index.json";

interface LabCheck {
  type: string;
  metric?: string;
  old: string | number | null;
  new: string | number | null;
}

export interface LabClaim {
  id: string;
  kind: string;
  change: "added" | "removed" | "changed";
  name: string;
  artifact: string;
  check: LabCheck;
  evidence: { side: "old" | "new"; file: string; line?: number }[];
  notes: { status: string; matched?: string };
}

interface LabReport {
  product: string;
  from: string;
  to: string;
  publishedAt?: string;
  notes: { complete: boolean; sources: { url: string; error?: string }[] };
  claims: LabClaim[];
}

const modules = import.meta.glob<LabReport>("../../../data/lab/*/*.json", { eager: true, import: "default" });

export const LAB_PRODUCTS = indexJson.products
  .filter((product) => product.hold === null)
  .map((product) => ({
    ...product,
    reports: product.releases.map((release) => {
      const report = Object.values(modules).find((item) => item.product === product.id && item.to === release.version);
      if (!report) throw new Error(`LAB_REPORT_MISSING: ${product.id} ${release.version}`);
      return report;
    }),
  }));

export type LabProduct = (typeof LAB_PRODUCTS)[number];

/** Every release changes its size and bumps dependencies, so only the names a user types or sets are counted. */
export function changedNames(product: LabProduct): string[] {
  return product.reports
    .flatMap((report) => report.claims)
    .filter((claim) => ["flag", "env", "config-key", "model-id"].includes(claim.kind))
    .map((claim) => claim.name);
}

/** The file at the released tag, or `null` when the claim is not about a public source tree. */
export function evidenceUrl(product: LabProduct, report: LabReport, claim: LabClaim): string | null {
  const place = claim.evidence[0];
  const artifact = product.artifacts.find((item) => item.id === claim.artifact);
  if (!place || !artifact?.repo || !artifact.tagTemplate) return null;
  const tag = artifact.tagTemplate.replaceAll("{version}", place.side === "old" ? report.from : report.to);
  return `https://github.com/${artifact.repo}/blob/${tag}/${place.file}${place.line ? `#L${place.line}` : ""}`;
}
