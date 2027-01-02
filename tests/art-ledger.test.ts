import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
// @ts-expect-error plain .mjs script without type declarations
import { lostDrawings } from "../scripts/check-art-ledger.mjs";
import { prepareArtLedgerFile } from "../scripts/publisher-art-ledger.ts";
import { fillArtLedger, parseArtLedger, serializeArtLedger, type ArtLedgerEntry } from "../web/src/lib/art-ledger.ts";
import { BODY_SHARD_PATHS, bodyShardIndex } from "../web/src/lib/body-shards.ts";
import { CATEGORY_META } from "../web/src/lib/category-meta.ts";
import { heroArtMotifCount, motifOfId } from "../web/src/lib/hero-art.ts";

const HOUR = 3_600_000;
const START = Date.parse("2027-01-01T00:00:00Z");

function article(n: number, over: Partial<ArtLedgerEntry> = {}): ArtLedgerEntry {
  return {
    id: `article-${n}`,
    category: "claude",
    source: "zenn-claude",
    sourceType: "blog",
    url: `https://example.com/${n}`,
    publishedAt: new Date(START + n * HOUR).toISOString(),
    importance: 1,
    ...over,
  };
}

const articles = (count: number, over: Partial<ArtLedgerEntry> = {}) => Array.from({ length: count }, (_, n) => article(n, over));

describe("fillArtLedger: one drawing for good, and no neighbour with the same", () => {
  // Three of six neighbouring Claude cards showed the same pencil.
  it("gives an article another motif than the articles around it", () => {
    for (const { slug } of CATEGORY_META) {
      const listed = articles(240, { category: slug });
      const ledger = fillArtLedger({}, listed);
      const motifs = listed.map(({ id }) => ledger[id]!);
      const count = heroArtMotifCount(slug);
      const back = Math.min(4, count - 1);
      motifs.forEach((motif, i) => {
        expect(motif).toBeLessThan(count);
        expect(motifs.slice(Math.max(0, i - back), i), `${slug} ${i}`).not.toContain(motif);
      });
      expect(new Set(motifs).size, `${slug}: all motifs are used`).toBe(count);
    }
  });

  it("keeps the motif of an article's own id where no neighbour has it", () => {
    const listed = articles(240);
    const ledger = fillArtLedger({}, listed);
    expect(listed.filter(({ id }) => ledger[id] === motifOfId("claude", id)).length).toBeGreaterThan(listed.length / 3);
  });

  // Site owner, 2027-01-02: MCP Servers went from containers to a key overnight.
  it("never changes the drawing of an article, whatever comes, goes or is corrected around it", () => {
    const listed = articles(60);
    const first = fillArtLedger({}, listed.filter((_, n) => n % 3 !== 1));
    const later = fillArtLedger(first, [
      ...listed.filter((_, n) => n % 3 !== 0).map((entry) => ({ ...entry, importance: 3, category: "mcp" })),
      ...articles(20).map((entry) => ({ ...entry, id: `late-${entry.id}` })),
    ]);
    expect(later).toMatchObject(first);
    expect(Object.keys(later)).toHaveLength(80);
  });

  it("sets a late article between two that have their drawing already apart from both", () => {
    const listed = articles(61);
    for (let late = 2; late < 59; late++) {
      const before = fillArtLedger({}, listed.filter((_, n) => n !== late));
      const ledger = fillArtLedger(before, listed);
      for (const near of [late - 2, late - 1, late + 1, late + 2]) {
        expect(ledger[`article-${late}`], `${late} beside ${near}`).not.toBe(ledger[`article-${near}`]);
      }
    }
  });

  // The home page showed one key in the lead and the same key in the Top 3.
  it("keeps the important articles of three days apart, since the home page shows them together", () => {
    const listed = articles(40, { category: "mcp" }).map((entry, n) => n % 10 === 0 ? { ...entry, importance: 3 } : entry);
    const ledger = fillArtLedger({}, listed);
    const important = listed.filter((entry) => entry.importance === 3).map(({ id }) => ledger[id]);
    expect(new Set(important).size).toBe(important.length);
  });

  it("counts arXiv papers apart from the research articles", () => {
    const all = articles(80, { category: "research" });
    const blogs = all.filter((_, n) => n % 2 === 0);
    const papers = all.filter((_, n) => n % 2 === 1);
    const alone = fillArtLedger({}, blogs);
    const inOneLane = fillArtLedger({}, all);
    expect(blogs.some(({ id }) => inOneLane[id] !== alone[id])).toBe(true);
    const arxiv = papers.map((paper) => ({ ...paper, source: "arxiv-cs-ai", sourceType: "paper" }));
    expect(fillArtLedger({}, [...blogs, ...arxiv])).toMatchObject(alone);
  });

  it("reads back what it writes, one article to a line, and refuses anything else", () => {
    const ledger = fillArtLedger({}, articles(3));
    expect(parseArtLedger(JSON.parse(serializeArtLedger(ledger)))).toEqual(ledger);
    expect(serializeArtLedger(ledger).trimEnd().split("\n")).toHaveLength(5);
    for (const broken of [null, [], "x", { a: -1 }, { a: 1.5 }, { a: "1" }]) {
      expect(() => parseArtLedger(broken)).toThrow(/art-motifs\.json/);
    }
  });

  it("finds a valid file in the repository", () => {
    expect(() => parseArtLedger(JSON.parse(readFileSync("data/art-motifs.json", "utf8")))).not.toThrow();
  });
});

describe("check-art-ledger.mjs: a release keeps the drawings that main has", () => {
  it("names the rows that are gone or changed, and accepts new ones", () => {
    expect(lostDrawings({ a: 1, b: 2, c: 3 }, { a: 1, b: 0, d: 4 })).toEqual(["b", "c"]);
    expect(lostDrawings({ a: 1 }, { a: 1, b: 2 })).toEqual([]);
    expect(readFileSync(".github/workflows/ci.yml", "utf8")).toContain("node scripts/check-art-ledger.mjs HEAD^1");
  });
});

describe("prepareArtLedgerFile: the Publisher adds what a commit lists for the first time", () => {
  const body = "この記事は、実際に確かめた手順と結果を、読者が自分の環境で試せるように順を追って説明します。".repeat(12);
  const row = (n: number) => ({
    ...article(n),
    title: `Release notes ${n}`,
    titleJa: `リリースの要点 ${n}`,
    titleEn: `Release notes ${n}`,
    summaryJa: "実際の機能と対象を説明する、十分な長さの要約です。導入の条件も示します。",
    summaryEn: "A usable summary of the feature, its availability and its requirements.",
    contentSnippet: "The release adds a feature that reads the configuration, checks it and reports every problem it finds to the user.",
    lang: "en",
    tags: ["claude"],
    collectedAt: article(n).publishedAt,
  });
  const json = (value: unknown) => JSON.stringify(value);
  const shards = (ids: string[]) => BODY_SHARD_PATHS.map((path, i) => {
    const own = ids.filter((id) => bodyShardIndex(id) === i);
    return [path, json({
      generatedAt: row(0).publishedAt,
      count: own.length,
      bodies: Object.fromEntries(own.map((id) => [id, { bodyJa: body, bodyEn: "", model: "claude-sonnet-5", generatedAt: row(0).publishedAt }])),
    })] as const;
  });
  const main = (ledger: unknown, ids: string[], rows = [row(1), row(2), row(3)]) => new Map<string, string>([
    ["data/art-motifs.json", json(ledger)],
    ["data/index.json", json({ entries: rows })],
    ...shards(ids),
  ]);
  const run = (files: Map<string, string>, changes: Array<{ path: string; content: string }> = []) =>
    prepareArtLedgerFile({ readAtRef: (path) => files.get(path) ?? null, changes });

  it("leaves out an article without an explainer, and adds it with the commit that brings one", () => {
    const [file] = run(main({ gone: 3 }, ["article-1"]));
    expect(file?.path).toBe("data/art-motifs.json");
    const ledger = JSON.parse(file!.content) as Record<string, number>;
    expect(Object.keys(ledger)).toEqual(["gone", "article-1"]);
    expect(ledger.gone).toBe(3);

    const next = run(main(ledger, ["article-1"]), shards(["article-1", "article-2"]).map(([path, content]) => ({ path, content })));
    const after = JSON.parse(next[0]!.content) as Record<string, number>;
    expect(after).toMatchObject(ledger);
    expect(Object.keys(after)).toEqual(["gone", "article-1", "article-2"]);
  });

  // The site is already built from main, with the gaps of the file filled the same way.
  it("first keeps what the site shows now, then adds what the commit brings", () => {
    const rows = Array.from({ length: 30 }, (_, n) => row(n));
    const ids = rows.map(({ id }) => id);
    const shown = fillArtLedger({}, rows);
    const after = [{ ...row(3), id: "late", url: "https://example.com/late" }, ...rows.slice(1)];
    expect(fillArtLedger({}, after)).not.toMatchObject(fillArtLedger({}, rows.slice(1)));
    const [file] = run(main({}, ids, rows), [
      { path: "data/index.json", content: json({ entries: after }) },
      ...shards([...ids, "late"]).map(([path, content]) => ({ path, content })),
    ]);
    const ledger = JSON.parse(file!.content) as Record<string, number>;
    expect(ledger).toMatchObject(shown);
    expect(Object.keys(ledger)).toHaveLength(31);
  });

  it("writes no file when nothing is new, and stops on a missing or broken one", () => {
    expect(run(main({ "article-1": 4 }, ["article-1"]))).toEqual([]);
    const missing = main({}, []);
    missing.delete("data/art-motifs.json");
    expect(() => run(missing)).toThrow(/missing data\/art-motifs\.json/);
    expect(() => run(main([], []))).toThrow(/expected an object/);
  });
});
