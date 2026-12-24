/**
 * Product ledger for the verification lab.
 *
 * Adding a tool is a data change: one entry here, no code. Each entry says
 * where the published bytes live, how its strings are laid out, where its
 * official notes are, and what its licence lets the site quote.
 */
import type { ProductConfig } from "./types.ts";

const SEMVER_STABLE = "^\\d+\\.\\d+\\.\\d+$";

export const PRODUCTS: readonly ProductConfig[] = [
  {
    id: "codex-cli",
    name: "Codex CLI",
    vendor: "OpenAI",
    homepage: "https://github.com/openai/codex",
    license: { spdx: "Apache-2.0", quotePolicy: "quote-with-attribution" },
    versionsFrom: 0,
    stableVersion: SEMVER_STABLE,
    artifacts: [
      {
        id: "source",
        label: { ja: "公開ソース (GitHub タグ)", en: "Public source (GitHub tag)" },
        source: { kind: "github-tag", repo: "openai/codex", tagTemplate: "rust-v{version}" },
        layout: "text",
        firstPartySource: true,
        manifestPaths: ["codex-rs/Cargo.toml"],
        schemaFiles: ["^codex-rs/core/config\\.schema\\.json$"],
        trackFiles: false,
      },
    ],
    notes: [
      { kind: "github-release", repo: "openai/codex", tagTemplate: "rust-v{version}" },
      {
        kind: "changelog",
        url: "https://developers.openai.com/codex/changelog",
        heading: "^Codex CLI {version}$",
        anyHeading: "^(?:\\d{4}-\\d{2}-\\d{2}|Codex CLI \\d[\\w.-]*)$",
      },
    ],
    envPrefixes: ["CODEX_"],
  },
  {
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
  },
  {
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
  },
];

export function productById(id: string): ProductConfig {
  const product = PRODUCTS.find((item) => item.id === id);
  if (!product) throw new Error(`unknown product: ${id}`);
  return product;
}
