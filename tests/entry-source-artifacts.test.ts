/**
 * Every stored row must belong to the source it names.
 *
 * A hand-made restore (1260a685, 2026-05-15) put the id and source of two Ars
 * Technica rows on Zenn articles. The collector cannot produce such a row, so
 * the only place to catch the next one is the stored data. This runs with the
 * full suite (CI, pre-push, daily reconcile) and stays out of the hourly
 * Publisher gate, where a wrong verdict would stop publishing.
 */
import { readFileSync, readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { entryIdFor } from "../harness/pipeline/normalize.ts";
import { canonicalUrlKey } from "../harness/pipeline/url.ts";

interface StoredRow {
  id: string;
  source: string;
  url: string;
}

/** A source that links to more hosts than this cannot be judged by host. */
const MAX_JUDGED_HOSTS = 3;

/**
 * The two rows of that restore, still stored until the site owner decides
 * whether to correct or delete them. Allowed, not required: the check keeps
 * passing once they are gone.
 */
const KNOWN_MISFILED_IDS = new Set(["834187cc3fbdb2b4", "1c240302ca5ef275"]);

const hostOf = (url: string): string => (canonicalUrlKey(url) ?? url).split("/")[0]!;

/**
 * Rows whose id was not made from their source and URL, on a host where that
 * source has no row of its own. The id alone proves nothing: a published row
 * keeps its id when a variant of its URL is collected (withEstablishedIdentity),
 * but its host is then still one the source uses.
 */
function misfiledRows(rows: readonly StoredRow[]): StoredRow[] {
  const isOwn = (row: StoredRow) => row.id === entryIdFor(row.source, row.url);
  const ownHosts = new Map<string, Set<string>>();
  for (const row of rows.filter(isOwn)) {
    ownHosts.set(row.source, (ownHosts.get(row.source) ?? new Set<string>()).add(hostOf(row.url)));
  }
  return rows.filter((row) => {
    const hosts = ownHosts.get(row.source);
    return !isOwn(row) && hosts !== undefined && hosts.size <= MAX_JUDGED_HOSTS && !hosts.has(hostOf(row.url));
  });
}

function storedRows(): StoredRow[] {
  const files = [
    "data/index.json",
    ...readdirSync("data/archive")
      .filter((name) => /^\d{4}-\d{2}\.json$/.test(name))
      .map((name) => `data/archive/${name}`),
  ];
  return files.flatMap((file) => (JSON.parse(readFileSync(file, "utf8")) as { entries: StoredRow[] }).entries);
}

describe("stored rows belong to the source they name", () => {
  const row = (source: string, url: string, idUrl = url): StoredRow => ({
    id: entryIdFor(source, idUrl),
    source,
    url,
  });
  const ars = row("ars-technica", "https://arstechnica.com/ai/2026/05/example/");

  it("finds a row that carries another article's id and source", () => {
    const misfiled = row(
      "ars-technica",
      "https://zenn.dev/someone/articles/example",
      "https://arstechnica.com/ai/2026/05/overwritten/",
    );
    expect(misfiledRows([ars, misfiled])).toEqual([misfiled]);
  });

  it("accepts a published id that stayed while the URL took another form", () => {
    const kept = row(
      "ars-technica",
      "https://www.arstechnica.com/ai/2026/05/kept/?utm_source=rss",
      "https://arstechnica.com/ai/2026/05/kept/",
    );
    expect(misfiledRows([ars, kept])).toEqual([]);
  });

  it("does not judge a source that links to many hosts", () => {
    const own = ["a", "b", "c", "d"].map((name) => row("microsoft-source", `https://${name}.example.com/post`));
    const kept = row("microsoft-source", "https://e.example.com/post?ref=x", "https://e.example.com/post");
    expect(misfiledRows([...own, kept])).toEqual([]);
  });

  it("holds for the live index and every archive month", () => {
    const rows = storedRows();
    expect(rows.length, "検証対象の保存データが空").toBeGreaterThan(0);
    const unexpected = misfiledRows(rows)
      .filter(({ id }) => !KNOWN_MISFILED_IDS.has(id))
      .map(({ id, source, url }) => `${id} ${source} ${url}`);
    expect(unexpected, "id と収集元が URL の記事のものではない行").toEqual([]);
  });
});
