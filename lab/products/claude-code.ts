import { SEMVER_STABLE } from "./shared.ts";
import type { ProductConfig } from "../types.ts";

const product: ProductConfig = {
  id: "claude-code",
  name: "Claude Code",
  vendor: "Anthropic",
  homepage: "https://github.com/anthropics/claude-code",
  license: { spdx: "LicenseRef-Proprietary", quotePolicy: "identifiers-only" },
  versionsFrom: 0,
  stableVersion: SEMVER_STABLE,
  artifacts: [
    {
      id: "binary",
      label: { ja: "配布バイナリ (linux-x64)", en: "Shipped binary (linux-x64)" },
      source: { kind: "npm", package: "@anthropic-ai/claude-code-linux-x64" },
      layout: "packed-binary",
    },
    {
      id: "package",
      label: { ja: "npm パッケージ (ランチャー)", en: "npm package (launcher)" },
      source: { kind: "npm", package: "@anthropic-ai/claude-code" },
      layout: "text",
    },
  ],
  notes: [
    {
      kind: "changelog",
      url: "https://raw.githubusercontent.com/anthropics/claude-code/main/CHANGELOG.md",
      heading: "^## {version}\\s*$",
      anyHeading: "^## \\d",
    },
  ],
  envPrefixes: ["CLAUDE_CODE_", "ANTHROPIC_"],
  hold: {
    reason: {
      ja: "公開ソースが無く全権利留保のため、識別子の掲載可否は運営者の判断待ちです。",
      en: "No public source and all rights reserved: publishing its identifiers awaits the operator's decision.",
    },
  },
};

export default product;
