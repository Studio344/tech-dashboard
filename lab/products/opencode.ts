import { SEMVER_STABLE } from "./shared.ts";
import type { ProductConfig } from "../types.ts";

const product: ProductConfig = {
  id: "opencode",
  name: "OpenCode",
  vendor: "Anomaly",
  homepage: "https://github.com/anomalyco/opencode",
  license: { spdx: "MIT", quotePolicy: "quote-with-attribution" },
  versionsFrom: 0,
  // Git tags carry no date; the npm package is published with each release.
  datesFrom: { kind: "npm", package: "@opencode/cli" },
  stableVersion: SEMVER_STABLE,
  artifacts: [
    {
      id: "source",
      label: { ja: "公開ソース (GitHub タグ)", en: "Public source (GitHub tag)" },
      source: { kind: "github-tag", repo: "anomalyco/opencode", tagTemplate: "v{version}" },
      layout: "text",
      firstPartySource: true,
      // The repository also holds the desktop app, the web services and build scripts.
      ignore: [
        // Model catalogs of other vendors, refreshed by a script.
        "^packages/ai/src/providers/catalog/",
        "^(?!packages/(?:ai|cli|client|codemode|core|plugin|plugins|process-daemon|protocol|schema|server|tui|util)/)",
      ],
      flagSources: ["^packages/cli/src/"],
      manifestPaths: ["packages/cli/package.json"],
      // Settings are declared in TypeScript; the JSON schemas in the tree describe other things.
      schemaFiles: ["^$"],
      trackFiles: false,
    },
  ],
  notes: [
    { kind: "github-release", repo: "anomalyco/opencode", tagTemplate: "v{version}" },
    {
      kind: "changelog",
      url: "https://raw.githubusercontent.com/anomalyco/opencode/v{version}/CHANGELOG.md",
      heading: "^## v{version}(?:\\s|$)",
      anyHeading: "^## v\\d",
    },
  ],
  envPrefixes: ["OPENCODE_"],
};

export default product;
