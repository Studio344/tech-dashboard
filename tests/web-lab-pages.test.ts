import { describe, expect, it } from "vitest";
import { LAB_PRODUCTS, evidenceUrl } from "../web/src/lib/lab-data.ts";
import { NOINDEX_PATHS } from "../web/src/lib/route-inventory.ts";

describe("release lab pages", () => {
  it("lists exactly the published products as noindex routes", () => {
    const expected = ["/lab/", ...LAB_PRODUCTS.map((product) => `/lab/${product.id}/`)].sort();
    expect(NOINDEX_PATHS.filter((path) => path.startsWith("/lab/"))).toEqual(expected);
  });

  it("publishes no product that is on hold and at least one report for each", () => {
    for (const product of LAB_PRODUCTS) {
      expect(product.hold, product.id).toBeNull();
      expect(product.reports.length, product.id).toBeGreaterThan(0);
    }
  });

  it("links a removed name to the older tag and an added one to the newer tag", () => {
    let removed = 0;
    for (const product of LAB_PRODUCTS) {
      for (const report of product.reports) {
        for (const claim of report.claims) {
          const url = evidenceUrl(product, report, claim);
          if (!url) continue;
          const version = claim.evidence[0]!.side === "old" ? report.from : report.to;
          if (claim.change === "removed") removed += 1;
          expect(url, `${product.id} ${report.to} ${claim.name}`).toContain(version);
          if (claim.change === "removed") expect(claim.evidence[0]!.side).toBe("old");
          if (claim.change === "added") expect(claim.evidence[0]!.side).toBe("new");
        }
      }
    }
    expect(removed).toBeGreaterThan(0);
  });
});
