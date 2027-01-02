/**
 * entry-motifs.ts: the motif of every listed article, from data/art-motifs.json
 * (art-ledger.ts). An article that is in no list yet keeps the motif of its own
 * id: counting it would take a motif away from the articles that are shown.
 */
import artMotifsJson from "../../../data/art-motifs.json";
import { ARCHIVE_WARM_ENTRIES } from "./archive.ts";
import { fillArtLedger, parseArtLedger, type ArtLedger } from "./art-ledger.ts";
import { hasRealBody } from "./bodies.ts";
import { ALL_ENTRIES } from "./data.ts";
import { isListableEntry } from "./entry-publication.ts";

export const ENTRY_MOTIFS: ArtLedger = (() => {
  const archived = ARCHIVE_WARM_ENTRIES.filter((entry) => isListableEntry(entry, { hasBody: hasRealBody(entry) }));
  const entries = new Map([...archived, ...ALL_ENTRIES].map((entry) => [entry.id, entry]));
  return fillArtLedger(parseArtLedger(artMotifsJson), [...entries.values()]);
})();
