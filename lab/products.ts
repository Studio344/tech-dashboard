/**
 * Product ledger for the verification lab.
 *
 * Adding a tool is a data change: one file under `products/` and one line
 * here, no pipeline code. Each entry says where the published bytes live, how
 * its strings are laid out, where its official notes are, and what its
 * licence lets the site quote.
 */
import codexCli from "./products/codex-cli.ts";
import geminiCli from "./products/gemini-cli.ts";
import opencode from "./products/opencode.ts";
import clineCli from "./products/cline-cli.ts";
import claudeCode from "./products/claude-code.ts";
import type { ProductConfig } from "./types.ts";

export const PRODUCTS: readonly ProductConfig[] = [
  codexCli,
  geminiCli,
  opencode,
  clineCli,
  claudeCode,
];

export function productById(id: string): ProductConfig {
  const product = PRODUCTS.find((item) => item.id === id);
  if (!product) throw new Error(`unknown product: ${id}`);
  return product;
}
