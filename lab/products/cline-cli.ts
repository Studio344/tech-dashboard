import { SEMVER_STABLE } from "./shared.ts";
import type { ProductConfig } from "../types.ts";

const product: ProductConfig = {
  id: "cline-cli",
  name: "Cline CLI",
  vendor: "Cline",
  homepage: "https://github.com/cline/cline",
  license: { spdx: "Apache-2.0", quotePolicy: "quote-with-attribution" },
  versionsFrom: 0,
  // Git tags carry no date; the npm launcher is published with each release.
  datesFrom: { kind: "npm", package: "cline" },
  stableVersion: SEMVER_STABLE,
  artifacts: [
    {
      id: "source",
      label: { ja: "公開ソース (GitHub タグ)", en: "Public source (GitHub tag)" },
      source: { kind: "github-tag", repo: "cline/cline", tagTemplate: "cli-v{version}" },
      layout: "text",
      firstPartySource: true,
      ignore: [
        // The editor extension lives in the same repository and has its own versions.
        "^(?!apps/cli/|sdk/packages/)",
        // Build scripts, and the model catalogs of other vendors that a script refreshes.
        "^apps/cli/(?:script/|bun\\.mts$)",
        "\\.generated\\.ts$",
      ],
      flagSources: ["^apps/cli/src/"],
      manifestPaths: ["apps/cli/package.json"],
      schemaFiles: ["^$"],
      trackFiles: false,
    },
  ],
  notes: [
    {
      kind: "changelog",
      url: "https://raw.githubusercontent.com/cline/cline/cli-v{version}/apps/cli/CHANGELOG.md",
      heading: "^## {version}\\s*$",
      anyHeading: "^## \\d",
    },
  ],
  envPrefixes: ["CLINE_"],
};

export default product;
