import { ART_LEDGER_PATH, fillArtLedger, parseArtLedger, serializeArtLedger, type ArtLedgerEntry } from "../web/src/lib/art-ledger.ts";
import { hasRenderableBody, type BodyTextRecord } from "../web/src/lib/body-quality.ts";
import { BODY_SHARD_PATHS, combineBodyShards } from "../web/src/lib/body-shards.ts";
import { isListableEntry, type PublicationEntry } from "../web/src/lib/entry-publication.ts";
import type { UpdatePreparationInput } from "./publisher-updates.ts";

/**
 * The drawings of the articles that this data commit lists for the first time
 * (web/src/lib/art-ledger.ts), for the same commit. Articles that have one
 * keep it, also once they are no longer listed.
 */
export function prepareArtLedgerFile({ readAtRef, changes }: UpdatePreparationInput): UpdatePreparationInput["changes"] {
  const changed = new Map(changes.map((file) => [file.path, file.content]));
  const read = (path: string): unknown => {
    const content = changed.get(path) ?? readAtRef(path);
    if (content === null) throw new Error(`publisher drawings: missing ${path} in captured main snapshot`);
    try {
      return JSON.parse(content) as unknown;
    } catch {
      throw new Error(`publisher drawings: invalid JSON in ${path}`);
    }
  };
  const ledger = parseArtLedger(read(ART_LEDGER_PATH));
  const index = read("data/index.json") as { entries?: unknown } | null;
  if (!Array.isArray(index?.entries)) throw new Error("publisher drawings: invalid data/index.json");
  const bodies = combineBodyShards<BodyTextRecord>(BODY_SHARD_PATHS.map(read)).bodies;
  const listed = (index.entries as Array<ArtLedgerEntry & PublicationEntry>)
    .filter((entry) => isListableEntry(entry, { hasBody: hasRenderableBody(entry, bodies[entry.id]) }));
  const filled = fillArtLedger(ledger, listed);
  if (Object.keys(filled).length === Object.keys(ledger).length) return [];
  return [{ path: ART_LEDGER_PATH, content: serializeArtLedger(filled) }];
}
