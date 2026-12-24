import { SEMVER_STABLE } from "./shared.ts";
import type { ProductConfig } from "../types.ts";

const product: ProductConfig = {
  id: "gemini-cli",
  name: "Gemini CLI",
  vendor: "Google",
  homepage: "https://github.com/google-gemini/gemini-cli",
  license: { spdx: "Apache-2.0", quotePolicy: "quote-with-attribution" },
  versionsFrom: 0,
  stableVersion: SEMVER_STABLE,
  artifacts: [
    {
      id: "package",
      label: { ja: "npm パッケージ", en: "npm package" },
      source: { kind: "npm", package: "@google/gemini-cli" },
      layout: "text",
      // Third-party tools shipped inside the bundle are not Gemini CLI's own surface.
      ignore: ["^bundle/bundled/"],
    },
    {
      id: "source",
      label: { ja: "公開ソース (GitHub タグ)", en: "Public source (GitHub tag)" },
      source: { kind: "github-tag", repo: "google-gemini/gemini-cli", tagTemplate: "v{version}" },
      layout: "text",
      firstPartySource: true,
      manifestPaths: ["packages/cli/package.json", "packages/core/package.json"],
      schemaFiles: ["^schemas/settings\\.schema\\.json$"],
      trackFiles: false,
    },
  ],
  notes: [
    { kind: "github-release", repo: "google-gemini/gemini-cli", tagTemplate: "v{version}" },
    {
      kind: "changelog",
      url: "https://raw.githubusercontent.com/google-gemini/gemini-cli/main/docs/changelogs/index.md",
      heading: "^## Announcements: v{version}\\b",
      anyHeading: "^## ",
      coverage: "highlights",
    },
    {
      // The full list, but only for whichever version is the latest stable.
      kind: "changelog",
      url: "https://raw.githubusercontent.com/google-gemini/gemini-cli/main/docs/changelogs/latest.md",
      heading: "^# Latest stable release: v{version}\\s*$",
      anyHeading: "^# ",
    },
  ],
  envPrefixes: ["GEMINI_"],
};

export default product;
