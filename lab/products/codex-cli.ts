import { SEMVER_STABLE } from "./shared.ts";
import type { ProductConfig } from "../types.ts";

const product: ProductConfig = {
  id: "codex-cli",
  name: "Codex CLI",
  vendor: "OpenAI",
  homepage: "https://github.com/openai/codex",
  license: { spdx: "Apache-2.0", quotePolicy: "quote-with-attribution" },
  versionsFrom: 0,
  // Git tags carry no date; the npm launcher is published with each release.
  datesFrom: { kind: "npm", package: "@openai/codex" },
  stableVersion: SEMVER_STABLE,
  artifacts: [
    {
      id: "source",
      label: { ja: "公開ソース (GitHub タグ)", en: "Public source (GitHub tag)" },
      source: { kind: "github-tag", repo: "openai/codex", tagTemplate: "rust-v{version}" },
      layout: "text",
      firstPartySource: true,
      // The crates behind `codex` and its subcommands. The workspace also builds
      // about twenty helpers (sandbox launcher, network proxy, test clients).
      flagSources: [
        "^codex-rs/(?:cli|exec|tui|utils/cli|app-server|execpolicy|exec-server-cli|tcp-tunnel|websocket-auth)/src/",
      ],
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
};

export default product;
