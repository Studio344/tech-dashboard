import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { dropCapKind } from "../web/src/lib/drop-cap.ts";

describe("drop cap of the opening paragraph", () => {
  it("is set for a kanji, hiragana or katakana opening", () => {
    expect(dropCapKind("光学設計の現場では")).toBe("cjk");
    expect(dropCapKind("この記事では")).toBe("cjk");
    expect(dropCapKind("レーザー共振器の")).toBe("cjk");
  });

  it("is set for an uppercase Latin opening", () => {
    expect(dropCapKind("BeamWeft 2.0.2は")).toBe("latin");
    expect(dropCapKind("LLMに計算を任せると")).toBe("latin");
    expect(dropCapKind("Étude in English")).toBe("latin");
  });

  it("is not set where a large first character would break the word", () => {
    // A number would be cut in two, a lowercase name would lose its shape.
    expect(dropCapKind("2026年12月30日、")).toBeNull();
    expect(dropCapKind("119番元素の合成を")).toBeNull();
    expect(dropCapKind("langchain-core 1.7 は")).toBeNull();
    expect(dropCapKind("vLLM が速いのは")).toBeNull();
  });

  it("is not set for brackets, symbols, emoji or full-width capitals", () => {
    expect(dropCapKind("「AIエージェント」と")).toBeNull();
    expect(dropCapKind("『読んでつなげる』は")).toBeNull();
    expect(dropCapKind(".NET 10 では")).toBeNull();
    expect(dropCapKind("🚀 リリース")).toBeNull();
    expect(dropCapKind("ＡＩの話")).toBeNull();
    expect(dropCapKind("ーという")).toBeNull();
    expect(dropCapKind("ゃ")).toBeNull();
  });

  it("ignores leading whitespace and answers null for an empty paragraph", () => {
    expect(dropCapKind("  \n本文")).toBe("cjk");
    expect(dropCapKind("")).toBeNull();
    expect(dropCapKind("   ")).toBeNull();
  });

  it("is drawn by CSS on the paragraph, so the first character is read once", () => {
    const page = readFileSync("web/src/pages/e/[id].astro", "utf8");
    // The cap is ::first-letter of the paragraph that carries the attribute.
    expect(page).toMatch(/\.ed-body-prose p\[data-dropcap\]::first-letter\s*\{[^}]*float:\s*left/);
    expect(page).toContain("data-dropcap={p.dropCap ?? undefined}");
    // No copy of the letter in the markup: nothing hidden from, or added for, assistive technology.
    expect(page).not.toMatch(/class="ed-dropcap/);
    expect(page).not.toMatch(/data-dropcap[^>]*aria-hidden/);
  });
});
