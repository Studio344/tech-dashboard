/**
 * art-ledger.ts: which motif (hero-art.ts) each listed article is drawn with,
 * once and for good. `data/art-motifs.json` keeps the choice: the Publisher
 * adds the articles that a data commit lists for the first time, and never
 * changes one that is there, so an article keeps its drawing whatever comes or
 * goes around it. The Web build fills in what the file does not have yet in
 * the same way.
 *
 * The file holds the number of the motif in its category, so new motifs go at
 * the end of their list in hero-art.ts.
 */
import { heroArtMotifCount, motifOfId } from "./hero-art.ts";
import { isArxivEntry } from "./research-lane.ts";

export const ART_LEDGER_PATH = "data/art-motifs.json";

/** Entry id to the number of its motif. */
export type ArtLedger = Readonly<Record<string, number>>;

export interface ArtLedgerEntry {
  id: string;
  category: string;
  source: string;
  sourceType: string;
  url: string;
  publishedAt: string;
  importance: number;
}

/** How bad the same motif is on the nearest article of the lane, the second nearest, and so on. */
const NEIGHBOUR_COST = [100, 60, 30, 10];
/** The home page shows important articles of some days side by side, in the lead and the Top 3. */
const IMPORTANT_DAYS = 3;
const IMPORTANT_COST = 40;

const isMotif = (value: unknown): value is number => Number.isInteger(value) && Number(value) >= 0;

export function parseArtLedger(value: unknown): ArtLedger {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`${ART_LEDGER_PATH}: expected an object`);
  for (const [id, motif] of Object.entries(value)) {
    if (!isMotif(motif)) throw new Error(`${ART_LEDGER_PATH}: "${id}" has no motif number`);
  }
  return value as ArtLedger;
}

/** One article to a line, so that a commit shows only what it added. */
export const serializeArtLedger = (ledger: ArtLedger): string => `${JSON.stringify(ledger, null, 1)}\n`;

/**
 * The ledger with the listed articles that it does not have yet. Such an
 * article takes the motif of its own id, or the next one that the articles
 * around it in its category leave free, where they leave one.
 */
export function fillArtLedger(ledger: ArtLedger, listed: readonly ArtLedgerEntry[]): ArtLedger {
  const filled: Record<string, number> = { ...ledger };
  const lanes = new Map<string, { category: string; rows: ArtLedgerEntry[] }>();
  for (const entry of [...listed].sort((a, b) =>
    Date.parse(a.publishedAt) - Date.parse(b.publishedAt) || (a.id < b.id ? -1 : 1))) {
    // arXiv papers have lists of their own, apart from the research articles.
    const arxiv = isArxivEntry(entry);
    const name = arxiv ? "arxiv" : entry.category;
    const lane = lanes.get(name) ?? { category: arxiv ? "research" : entry.category, rows: [] };
    lanes.set(name, lane);
    lane.rows.push(entry);
  }
  for (const { category, rows } of lanes.values()) {
    const count = heroArtMotifCount(category);
    const important = rows.filter((entry) => entry.importance === 3);
    rows.forEach((entry, at) => {
      if (Object.hasOwn(filled, entry.id)) return;
      const cost = Array.from({ length: count }, () => 0);
      const avoid = (other: ArtLedgerEntry | undefined, weight: number) => {
        const motif = other && filled[other.id];
        if (motif !== undefined) cost[motif % count]! += weight;
      };
      NEIGHBOUR_COST.forEach((weight, i) => {
        avoid(rows[at - i - 1], weight);
        avoid(rows[at + i + 1], weight);
      });
      if (entry.importance === 3) {
        const day = Date.parse(entry.publishedAt) / 86_400_000;
        for (const other of important) {
          const apart = Math.abs(Date.parse(other.publishedAt) / 86_400_000 - day);
          if (apart <= IMPORTANT_DAYS) avoid(other, IMPORTANT_COST);
        }
      }
      const own = motifOfId(category, entry.id);
      const cheapest = Math.min(...cost);
      let motif = own;
      while (cost[motif] !== cheapest) motif = (motif + 1) % count;
      filled[entry.id] = motif;
    });
  }
  return filled;
}
