/**
 * tests/web-summary-points.test.ts
 *
 * The article page lists a summary as points (reader request 2026-12-26: "the
 * body, and on top of it a summary of about three bullet points"). The list is
 * made at render time from the stored prose; the stored string never carries a
 * list marker, because cards, feeds, search and meta descriptions print it.
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  SUMMARY_POINT_LIMIT,
  splitSummarySentences,
  summaryPoints,
} from "../web/src/lib/summary-points.ts";

const squash = (text: string) => text.replace(/\s+/g, "");

describe("summaryPoints — 日本語", () => {
  it("1 文 1 項目で、最大 3 項目", () => {
    expect(SUMMARY_POINT_LIMIT).toBe(3);
    expect(summaryPoints("変更点を述べる文です。詳細を述べる文です。誰に役立つかの文です。", "ja")).toEqual([
      "変更点を述べる文です。",
      "詳細を述べる文です。",
      "誰に役立つかの文です。",
    ]);
    expect(summaryPoints("変更点を述べる文です。誰に役立つかの文です。", "ja")).toHaveLength(2);
    expect(summaryPoints("一文だけの要約は一項目のままです。", "ja")).toEqual(["一文だけの要約は一項目のままです。"]);
  });

  it("かぎ括弧の中の句点では分けない", () => {
    const text =
      "「採点は教師が行う。」という短い一文を例に、三通りの読み方が成り立つことを示します。取り決め文で意図を明示すべき理由を考えます。";
    expect(summaryPoints(text, "ja")).toEqual([
      "「採点は教師が行う。」という短い一文を例に、三通りの読み方が成り立つことを示します。",
      "取り決め文で意図を明示すべき理由を考えます。",
    ]);
  });

  it("記号で終わる製品名や見出し風の短い断片は、次の文と一緒にする", () => {
    expect(
      summaryPoints("保育士バンク！MCPは、仕様と設計判断を一度に参照できるコネクタです。情報収集が簡素化されます。", "ja"),
    ).toEqual(["保育士バンク！MCPは、仕様と設計判断を一度に参照できるコネクタです。", "情報収集が簡素化されます。"]);
    expect(summaryPoints("知識蒸留とは？ 大規模AIモデルの能力を小規模モデルに引き継ぐ仕組み", "ja")).toEqual([
      "知識蒸留とは？大規模AIモデルの能力を小規模モデルに引き継ぐ仕組み",
    ]);
  });

  it("「！？」のように続く記号の間では分けない", () => {
    expect(summaryPoints("本当に速くなったのか！？計測の結果を三つの条件で比べています。", "ja")).toEqual([
      "本当に速くなったのか！？",
      "計測の結果を三つの条件で比べています。",
    ]);
  });

  it("4 文以上は順番のまま 3 項目にまとめ、1 文も落とさない", () => {
    const sentences = [
      "新しいモデルが公開されました。",
      "対象は有料プランの利用者です。",
      "提供は来月から段階的に始まります。",
      "料金は据え置きです。",
      "既存の API はそのまま使えます。",
      "旧モデルは半年後に終了します。",
    ];
    const text = sentences.join("");
    const points = summaryPoints(text, "ja");
    expect(points).toHaveLength(3);
    expect(points.join("")).toBe(text);
    // Balanced: six sentences of similar length fall two to a point.
    expect(points.map((point) => splitSummarySentences(point, "ja").length)).toEqual([2, 2, 2]);
  });

  it("長さの違う文でも、いちばん長い項目が最短になる分け方をする", () => {
    const long = "これはとても長い一文で、ほかの文をいくつか合わせたよりも長くなるように書いてあります。";
    const text = `${long}短い文その一です。短い文その二です。短い文その三です。`;
    const points = summaryPoints(text, "ja");
    expect(points[0]).toBe(long);
    expect(points.join("")).toBe(text);
    expect(points).toHaveLength(3);
  });
});

describe("summaryPoints — English", () => {
  it("one sentence per point", () => {
    expect(
      summaryPoints("Zed 1.10.1 adds GPT 5.6 models. It also fixes a crash on startup. Teams on Linux benefit most.", "en"),
    ).toEqual(["Zed 1.10.1 adds GPT 5.6 models.", "It also fixes a crash on startup.", "Teams on Linux benefit most."]);
  });

  it("does not split after an abbreviation, a dotted acronym, or a version number", () => {
    expect(
      summaryPoints("HP Inc. has formed a partnership with OpenAI, bringing AI to HP's hardware and services.", "en"),
    ).toHaveLength(1);
    expect(
      summaryPoints("Sam Altman urged the U.S. to create a federal agency. U.S. Government staff would run it.", "en"),
    ).toEqual(["Sam Altman urged the U.S. to create a federal agency.", "U.S. Government staff would run it."]);
    expect(summaryPoints("Node.js 22.4 ships today, e.g. with a new test runner. It is an LTS line.", "en")).toEqual([
      "Node.js 22.4 ships today, e.g. with a new test runner.",
      "It is an LTS line.",
    ]);
    expect(summaryPoints("See rule No. 5 for details. It is short.", "en")).toEqual(["See rule No. 5 for details.", "It is short."]);
  });

  it("keeps a short real sentence as its own point", () => {
    expect(summaryPoints("A wallet broke under 8 concurrent requests. Fixes use WAL.", "en")).toEqual([
      "A wallet broke under 8 concurrent requests.",
      "Fixes use WAL.",
    ]);
  });

  it("groups more than three sentences into three and drops none", () => {
    const text = "One thing changed. A second thing changed. A third followed. Then a fourth. And a fifth closed it.";
    const points = summaryPoints(text, "en");
    expect(points).toHaveLength(3);
    expect(points.join(" ")).toBe(text);
  });
});

describe("summaryPoints — 記号と空の入力", () => {
  it("箇条書きで届いた要約の記号と改行は項目に残さない", () => {
    expect(summaryPoints("・一つ目の要点を述べる文です。\n・二つ目の要点を述べる文です。\n・三つ目の要点を述べる文です。", "ja")).toEqual([
      "一つ目の要点を述べる文です。",
      "二つ目の要点を述べる文です。",
      "三つ目の要点を述べる文です。",
    ]);
    expect(summaryPoints("- First point here.\n- Second point here.\n3. Third point here.", "en")).toEqual([
      "First point here.",
      "Second point here.",
      "Third point here.",
    ]);
    // A hyphen or a digit inside the text is not a marker.
    expect(summaryPoints("GPT-5 is out. 3 new models ship.", "en")).toEqual(["GPT-5 is out.", "3 new models ship."]);
  });

  it("空・null・undefined は項目なし", () => {
    expect(summaryPoints("", "ja")).toEqual([]);
    expect(summaryPoints("   ", "en")).toEqual([]);
    expect(summaryPoints(null, "ja")).toEqual([]);
    expect(summaryPoints(undefined, "en")).toEqual([]);
  });
});

describe("summaryPoints — 実データ (data/index.json)", () => {
  const entries = (JSON.parse(readFileSync("data/index.json", "utf8")) as {
    entries: Array<{ id: string; summaryJa?: string; summaryEn?: string }>;
  }).entries;
  const marker = /^(?:[・•‣▪●◦]|[*\-–—]\s|\d{1,2}[.)]\s|[①-⑩])/u;

  it("既存の要約は、どれも 3 項目以内で、1 文字も落ちない", () => {
    let checked = 0;
    for (const entry of entries) {
      for (const [lang, text] of [["ja", entry.summaryJa], ["en", entry.summaryEn]] as const) {
        if (!text) continue;
        const points = summaryPoints(text, lang);
        expect(points.length, `${entry.id} ${lang}`).toBeGreaterThanOrEqual(1);
        expect(points.length, `${entry.id} ${lang}`).toBeLessThanOrEqual(SUMMARY_POINT_LIMIT);
        expect(squash(points.join("")), `${entry.id} ${lang}`).toBe(squash(text));
        for (const point of points) expect(point, `${entry.id} ${lang}`).not.toMatch(marker);
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(0);
  });

  it("保存されている要約に、箇条書き記号と改行は無い", () => {
    for (const entry of entries) {
      for (const text of [entry.summaryJa, entry.summaryEn]) {
        if (!text) continue;
        expect(text, entry.id).not.toMatch(/\n/);
        expect(text.trim(), entry.id).not.toMatch(marker);
      }
    }
  });
});

describe("箇条書きは記事ページだけ", () => {
  function sourceFiles(dir: string): string[] {
    return readdirSync(dir).flatMap((name) => {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) return sourceFiles(path);
      return /\.(astro|ts|mjs)$/.test(name) ? [path] : [];
    });
  }

  it("summary-points.ts を読み込むのは記事ページ 1 つ (カード・RSS・検索・メタ説明は文のまま)", () => {
    const importers = sourceFiles("web/src")
      .filter((path) => !path.endsWith(join("lib", "summary-points.ts")))
      .filter((path) => readFileSync(path, "utf8").includes("summary-points"))
      .map((path) => path.split("\\").join("/"));
    expect(importers).toEqual(["web/src/pages/e/[id].astro"]);
  });

  it("記事ページは 2 項目以上をリストで、1 項目は段落で出し、項目を切り捨てない", () => {
    const page = readFileSync("web/src/pages/e/[id].astro", "utf8");
    expect(page).toContain("summaryPoints(tldrJa, tldrJaLang)");
    expect(page).toContain("summaryPoints(tldrEn, tldrEnLang)");
    expect(page).toContain("{pointsJa.length > 1 ? (");
    expect(page).toContain("{pointsEn.length > 1 ? (");
    expect(page).toContain("{pointsJa.map((p) => <li>{p}</li>)}");
    expect(page).toContain("{pointsEn.map((p) => <li>{p}</li>)}");
    expect(page).not.toMatch(/points(?:Ja|En)\.slice\(0,/);
    // The meta description, JSON-LD and search metadata keep the prose string.
    expect(page).toContain('<meta data-pagefind-meta="summaryJa[content]" content={indexedSummaryJa} />');
  });
});
