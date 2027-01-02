/**
 * entry-motifs.ts: which motif each article is drawn with (hero-art.ts
 * spreadMotifs), worked out over all articles that have a page, so that every
 * surface of an article shows the same one.
 */
import { ARCHIVE_WARM_ENTRIES } from "./archive.ts";
import { DETAIL_PAGE_ENTRIES } from "./data.ts";
import { spreadMotifs } from "./hero-art.ts";
import { isArxivEntry } from "./research-lane.ts";

export const ENTRY_MOTIFS: ReadonlyMap<string, number> = (() => {
  const entries = new Map([...ARCHIVE_WARM_ENTRIES, ...DETAIL_PAGE_ENTRIES].map((entry) => [entry.id, entry]));
  const lanes = new Map<string, { category: string; ids: string[] }>();
  const oldestFirst = [...entries.values()].sort((a, b) =>
    Date.parse(a.publishedAt) - Date.parse(b.publishedAt) || (a.id < b.id ? -1 : 1));
  for (const entry of oldestFirst) {
    // arXiv papers have lists of their own, apart from the research articles.
    const arxiv = isArxivEntry(entry);
    const name = arxiv ? "arxiv" : entry.category;
    const lane = lanes.get(name) ?? { category: arxiv ? "research" : entry.category, ids: [] };
    lanes.set(name, lane);
    lane.ids.push(entry.id);
  }
  return new Map([...lanes.values()].flatMap(({ category, ids }) => {
    const motifs = spreadMotifs(category, ids);
    return ids.map((id, i) => [id, motifs[i]!] as const);
  }));
})();
