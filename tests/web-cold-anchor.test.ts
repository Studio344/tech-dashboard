/**
 * tests/web-cold-anchor.test.ts
 *
 * /e/<id>/ of a cold article without a page goes to its card on the monthly
 * archive (docs/08-cold-article-links.md, option C).
 */
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  coldAnchorArchivePath,
  coldAnchorShardPath,
  coldArchiveRedirectLocation,
} from "../web/functions/_shared/cold-anchor.ts";
import { ENTRY_ID_REDIRECTS } from "../web/functions/_shared/entry-id-redirects.ts";
import { onRequestGet, onRequestHead } from "../web/functions/e/[id].ts";
import { onRequest as onEnglishRequest } from "../web/functions/en/[[path]].ts";
import { ARCHIVE_BY_MONTH, ARCHIVE_ROUTE_MONTHS, ARCHIVE_WARM_ENTRIES } from "../web/src/lib/archive.ts";
import {
  COLD_ANCHOR_SHARDS,
  COLD_ANCHOR_SHARD_KEYS,
  buildColdAnchorShards,
} from "../web/src/lib/cold-anchor-shards.ts";
import { hasRealBody } from "../web/src/lib/bodies.ts";
import { coldArchiveAnchorId } from "../web/src/lib/cold-archive-search-core.ts";
import { DETAIL_PAGE_ENTRIES } from "../web/src/lib/data.ts";
import { collectAddressableDetailEntries } from "../web/src/lib/detail-addressability.ts";
import { GET as getShard, getStaticPaths } from "../web/src/pages/cold-anchors/[shard].json.ts";

const ORIGIN = "https://techdb.example";
const COLD_ID = "c01dc01dc01dc01d";
const OLD_ID = "01d01d01d01d01d0";
const MOVED_TARGET_WITH_PAGE = "fedcba9876543210";
const UNKNOWN_ID = "aaaaaaaaaaaaaaaa";
const ANCHOR = "0123456789abcdef";
const redirects = {
  [OLD_ID]: { to: COLD_ID, url: "example.com/cold" },
  "0ddba11000000000": { to: MOVED_TARGET_WITH_PAGE, url: "example.com/warm" },
};

type Shards = Record<string, unknown>;

/** The asset server: built shards as JSON, a 404 for everything else. */
function assets(shards: Shards = { c: { [COLD_ID]: `2026-06#${ANCHOR}` } }) {
  const requested: string[] = [];
  return {
    requested,
    fetch: async (request: Request) => {
      const { pathname } = new URL(request.url);
      requested.push(pathname);
      const key = pathname.match(/^\/cold-anchors\/([0-9a-f])\.json$/)?.[1];
      if (!key || !Object.hasOwn(shards, key)) return new Response("not found", { status: 404 });
      const body = shards[key];
      return new Response(typeof body === "string" ? body : JSON.stringify(body), {
        headers: { "content-type": "application/json" },
      });
    },
  };
}

const notFound = () => new Response("not found", { status: 404 });

afterEach(() => {
  vi.restoreAllMocks();
});

describe("coldArchiveRedirectLocation", () => {
  it("sends a cold id to its card on the monthly archive and keeps the query", async () => {
    expect(await coldArchiveRedirectLocation(`${ORIGIN}/e/${COLD_ID}/?lang=en`, assets(), redirects))
      .toBe(`${ORIGIN}/archive/2026-06/?lang=en#archive-entry-${ANCHOR}`);
    expect(await coldArchiveRedirectLocation(`${ORIGIN}/e/${COLD_ID}`, assets(), redirects))
      .toBe(`${ORIGIN}/archive/2026-06/#archive-entry-${ANCHOR}`);
  });

  it("sends an article without a card to the page of its month, without an anchor", async () => {
    const server = () => assets({ c: { [COLD_ID]: "2026-06" } });
    expect(await coldArchiveRedirectLocation(`${ORIGIN}/e/${COLD_ID}/`, server(), redirects))
      .toBe(`${ORIGIN}/archive/2026-06/`);
    expect(await coldArchiveRedirectLocation(`${ORIGIN}/e/${COLD_ID}/?lang=en`, server(), redirects))
      .toBe(`${ORIGIN}/archive/2026-06/?lang=en`);
  });

  it("looks an id that moved up under its current id, so the reader arrives in one hop", async () => {
    const server = assets();
    expect(await coldArchiveRedirectLocation(`${ORIGIN}/e/${OLD_ID}/`, server, redirects))
      .toBe(`${ORIGIN}/archive/2026-06/#archive-entry-${ANCHOR}`);
    expect(server.requested).toEqual([coldAnchorShardPath(COLD_ID)]);
  });

  it("has no destination for an id the shard does not list, a missing shard, or another path", async () => {
    const server = assets();
    expect(await coldArchiveRedirectLocation(`${ORIGIN}/e/c000000000000000/`, server, redirects)).toBeNull();
    expect(await coldArchiveRedirectLocation(`${ORIGIN}/e/${UNKNOWN_ID}/`, server, redirects)).toBeNull();
    expect(await coldArchiveRedirectLocation(`${ORIGIN}/e/constructor/`, server, redirects)).toBeNull();
    expect(await coldArchiveRedirectLocation(`${ORIGIN}/e/${COLD_ID}/extra/`, server, redirects)).toBeNull();
    expect(server.requested).toEqual(["/cold-anchors/c.json", "/cold-anchors/a.json"]);
  });

  it.each([
    ["is not JSON", { c: "<html>not json</html>" }],
    ["is not an object", { c: [`2026-06#${ANCHOR}`] }],
    ["has a malformed destination", { c: { [COLD_ID]: "//evil.example/#x" } }],
    ["has a destination of another type", { c: { [COLD_ID]: { month: "2026-06" } } }],
  ])("reports a shard that %s and has no destination", async (_case, shards) => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await coldArchiveRedirectLocation(`${ORIGIN}/e/${COLD_ID}/`, assets(shards), redirects)).toBeNull();
    expect(error).toHaveBeenCalledTimes(1);
    expect(String(error.mock.calls[0]![0])).toContain("/cold-anchors/c.json");
  });

  it("reports an asset server that fails and has no destination", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const failing = { fetch: async () => new Response("boom", { status: 500 }) };
    const throwing = { fetch: async (): Promise<Response> => { throw new Error("offline"); } };
    expect(await coldArchiveRedirectLocation(`${ORIGIN}/e/${COLD_ID}/`, failing, redirects)).toBeNull();
    expect(await coldArchiveRedirectLocation(`${ORIGIN}/e/${COLD_ID}/`, throwing, redirects)).toBeNull();
    expect(error.mock.calls.map(([message]) => String(message))).toEqual([
      "cold-anchor: /cold-anchors/c.json is unreadable: HTTP 500",
      "cold-anchor: /cold-anchors/c.json is unreadable: offline",
    ]);
  });

  it("only ever builds a path on this site", () => {
    expect(coldAnchorArchivePath(`2026-06#${ANCHOR}`)).toBe(`/archive/2026-06/#archive-entry-${ANCHOR}`);
    // An article the monthly page does not list has no card to point at.
    expect(coldAnchorArchivePath("2026-06")).toBe("/archive/2026-06/");
    for (const value of ["2026-6", "2026-06#", "2026-06/", `2026-6#${ANCHOR}`, `2026-06#${ANCHOR}0`, `2026-06/../x#${ANCHOR}`, "", null, 1]) {
      expect(coldAnchorArchivePath(value)).toBeNull();
    }
  });
});

describe("/e/[id] Pages Function with the cold archive lookup", () => {
  // A real pair from the table: an old id whose current id is listed in a shard.
  const shardIds = new Map(
    Object.values(COLD_ANCHOR_SHARDS).flatMap((shard) => Object.entries(shard)),
  );
  const movedToCold = Object.entries(ENTRY_ID_REDIRECTS).find(([, { to }]) => shardIds.has(to));
  const movedToPage = Object.entries(ENTRY_ID_REDIRECTS).find(([, { to }]) => !shardIds.has(to));
  const builtShards = assets(COLD_ANCHOR_SHARDS as Shards);

  function context(path: string, response: Response, method = "GET") {
    return {
      request: new Request(`${ORIGIN}${path}`, { method }),
      next: vi.fn(async () => response),
      env: { ASSETS: builtShards },
    };
  }

  it("has real ids of every kind to test with", () => {
    expect(shardIds.size).toBeGreaterThan(0);
    expect(movedToCold).toBeDefined();
    expect(movedToPage).toBeDefined();
  });

  it("302-redirects a cold id to its place in the archive, without letting the browser remember it", async () => {
    const [id, value] = [...shardIds][0]!;
    const response = await onRequestGet(context(`/e/${id}/?lang=en`, notFound()));
    expect(response.status).toBe(302);
    const expected = new URL(coldAnchorArchivePath(value)!, ORIGIN);
    expected.search = "?lang=en";
    expect(response.headers.get("location")).toBe(expected.href);
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  it("302-redirects an old id straight to the archive card of its current id", async () => {
    const [from, { to }] = movedToCold!;
    const response = await onRequestGet(context(`/e/${from}/`, notFound()));
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe(`${ORIGIN}${coldAnchorArchivePath(shardIds.get(to))}`);
  });

  it("keeps the 301 for an old id whose current id is not in the archive shards", async () => {
    const [from, { to }] = movedToPage!;
    const response = await onRequestGet(context(`/e/${from}/`, notFound()));
    expect(response.status).toBe(301);
    expect(response.headers.get("location")).toBe(`${ORIGIN}/e/${to}/`);
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  it("serves a built page without reading a shard, even for a listed id", async () => {
    const [id] = [...shardIds][0]!;
    const page = new Response("<html></html>", { status: 200, headers: { "content-type": "text/html" } });
    const before = builtShards.requested.length;
    expect(await onRequestGet(context(`/e/${id}/`, page))).toBe(page);
    expect(builtShards.requested).toHaveLength(before);
  });

  it("keeps the 404 for an id that is nowhere", async () => {
    const missing = notFound();
    expect(await onRequestGet(context(`/e/${UNKNOWN_ID}/`, missing))).toBe(missing);
  });

  it("answers as before when the shard is broken or the asset binding is absent", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const [id] = [...shardIds][0]!;
    const [from, { to }] = movedToCold!;
    const broken = { ASSETS: assets(Object.fromEntries(COLD_ANCHOR_SHARD_KEYS.map((key) => [key, "{"]))) };

    const missing = notFound();
    expect(await onRequestGet({ ...context(`/e/${id}/`, missing), env: broken })).toBe(missing);
    const moved = await onRequestGet({ ...context(`/e/${from}/`, notFound()), env: broken });
    expect(moved.status).toBe(301);
    expect(moved.headers.get("location")).toBe(`${ORIGIN}/e/${to}/`);
    expect(error).toHaveBeenCalledTimes(2);

    const withoutEnv = await onRequestGet({ ...context(`/e/${from}/`, notFound()), env: undefined });
    expect(withoutEnv.status).toBe(301);
  });

  it("answers HEAD with the status and Location of GET, and no body", async () => {
    const [id] = [...shardIds][0]!;
    const [oldToCold] = movedToCold!;
    const [oldToPage] = movedToPage!;
    for (const path of [`/e/${id}/`, `/e/${oldToCold}/`, `/e/${oldToPage}/`, `/e/${UNKNOWN_ID}/`]) {
      const get = await onRequestGet(context(path, notFound()));
      const head = await onRequestHead(context(path, notFound(), "HEAD"));
      expect([path, head.status, head.headers.get("location")])
        .toEqual([path, get.status, get.headers.get("location")]);
      expect(await head.text()).toBe("");
    }
    const page = new Response("<html></html>", { status: 200, headers: { "content-type": "text/html" } });
    const head = await onRequestHead(context(`/e/${id}/`, page, "HEAD"));
    expect(head.status).toBe(200);
    expect(head.headers.get("content-type")).toBe("text/html");
    expect(await head.text()).toBe("");
  });

  it("sends /en/e/<id>/ to the same card under /en/archive/", async () => {
    const [id, value] = [...shardIds][0]!;
    const [from, { to }] = movedToCold!;
    const env = { ASSETS: builtShards };
    const cold = await onEnglishRequest({ request: new Request(`${ORIGIN}/en/e/${id}/`), env });
    expect(cold.status).toBe(302);
    expect(cold.headers.get("location")).toBe(`${ORIGIN}/en${coldAnchorArchivePath(value)}`);
    expect(cold.headers.get("cache-control")).toBe("no-store");

    const moved = await onEnglishRequest({ request: new Request(`${ORIGIN}/en/e/${from}/`), env });
    expect(moved.status).toBe(302);
    expect(moved.headers.get("location")).toBe(`${ORIGIN}/en${coldAnchorArchivePath(shardIds.get(to))}`);

    const head = await onEnglishRequest({
      request: new Request(`${ORIGIN}/en/e/${id}/`, { method: "HEAD" }),
      env,
    });
    expect([head.status, head.headers.get("location")]).toEqual([cold.status, cold.headers.get("location")]);
  });
});

describe("cold anchor shards", () => {
  const pageIds = new Set(
    collectAddressableDetailEntries(DETAIL_PAGE_ENTRIES, ARCHIVE_WARM_ENTRIES).map((entry) => entry.id),
  );

  it("are one file per first hex digit, each holding only ids that start with it", () => {
    expect(getStaticPaths().map(({ params }) => params.shard)).toEqual([..."0123456789abcdef"]);
    expect(Object.keys(COLD_ANCHOR_SHARDS)).toEqual([..."0123456789abcdef"]);
    for (const [key, shard] of Object.entries(COLD_ANCHOR_SHARDS)) {
      for (const id of Object.keys(shard)) {
        expect(id).toMatch(/^[0-9a-f]{16}$/);
        expect(id[0]).toBe(key);
      }
    }
  });

  it("list every cold article without a page, and none that has one", () => {
    const expected = new Set<string>();
    for (const file of Object.values(ARCHIVE_BY_MONTH)) {
      // Listed or not: the URL of an article withheld for want of a body works too.
      for (const entry of file.retainedEntries) {
        if (entry.archiveTier === "cold" && /^[0-9a-f]{16}$/.test(entry.id) && !pageIds.has(entry.id)) {
          expected.add(entry.id);
        }
      }
    }
    const listed = Object.values(COLD_ANCHOR_SHARDS).flatMap((shard) => Object.keys(shard));
    expect(expected.size).toBeGreaterThan(0);
    expect(new Set(listed)).toEqual(expected);
    expect(listed).toHaveLength(expected.size);
    expect(listed.filter((id) => pageIds.has(id))).toEqual([]);
  });

  it("point at the card the monthly archive page renders, or at the month when it lists no card", () => {
    // Premise, counted from the data instead of assumed: cold articles that are
    // listed and have no page. The monthly pages list them with or without an
    // explainer body (isArchiveListableEntry), so their cards include articles
    // without one, and each of those points at its card too.
    const withCard = new Set(
      Object.values(ARCHIVE_BY_MONTH).flatMap((file) => file.entries)
        .filter((entry) =>
          entry.archiveTier === "cold" && /^[0-9a-f]{16}$/.test(entry.id) && !pageIds.has(entry.id))
        .map((entry) => entry.id),
    );
    let checked = 0;
    let withoutCard = 0;
    for (const shard of Object.values(COLD_ANCHOR_SHARDS)) {
      for (const [id, value] of Object.entries(shard)) {
        const [month, anchor] = value.split("#");
        const entry = ARCHIVE_BY_MONTH[month!]?.entries.find((candidate) => candidate.id === id);
        if (anchor === undefined) {
          // Only an article that no monthly page lists goes to the bare page of
          // its month, and that page is built.
          expect(Object.values(ARCHIVE_BY_MONTH).some((file) =>
            file.entries.some((candidate) => candidate.id === id)), id).toBe(false);
          expect(ARCHIVE_BY_MONTH[month!]?.retainedEntries.some((candidate) =>
            candidate.id === id && candidate.archiveTier === "cold"), id).toBe(true);
          expect(ARCHIVE_ROUTE_MONTHS, id).toContain(month);
          expect(coldAnchorArchivePath(value)).toBe(`/archive/${month}/`);
          withoutCard++;
          continue;
        }
        expect(entry?.archiveTier, `${id} in ${month}`).toBe("cold");
        // archive/[month].astro gives a cold card the id coldArchiveAnchorId(url).
        expect(coldArchiveAnchorId(entry!.url)).toBe(`archive-entry-${anchor}`);
        expect(coldAnchorArchivePath(value)).toBe(`/archive/${month}/#archive-entry-${anchor}`);
        checked++;
      }
    }
    expect(checked).toBe(withCard.size);
    expect(checked).toBeGreaterThan(0);
    const bodylessWithCard = [...withCard].filter((id) => {
      const entry = Object.values(ARCHIVE_BY_MONTH).flatMap((file) => file.entries)
        .find((candidate) => candidate.id === id);
      return !hasRealBody(entry!);
    });
    expect(bodylessWithCard.length, "cold cards without a body in this snapshot").toBeGreaterThan(0);
    // A summarized cold article is always on its monthly page now; a bare
    // month destination is left only for one that is not (the fixture tests
    // cover that path), and this snapshot has as many as the data says.
    const unlisted = Object.values(ARCHIVE_BY_MONTH).flatMap((file) => {
      const listed = new Set(file.entries);
      return file.retainedEntries.filter((entry) =>
        entry.archiveTier === "cold" && !listed.has(entry)
        && /^[0-9a-f]{16}$/.test(entry.id) && !pageIds.has(entry.id));
    });
    expect(withoutCard).toBe(new Set(unlisted.map((entry) => entry.id).filter((id) => !withCard.has(id))).size);
  });

  it("leave out ids with a page and ids that are no /e/ route, and keep the first month of a repeated id", () => {
    const record = (entryId: string, archiveMonth: string, hash = ANCHOR) =>
      ({ entryId, archiveMonth, anchorId: `archive-entry-${hash}` });
    const shards = buildColdAnchorShards(
      [
        record(COLD_ID, "2026-06"),
        record(COLD_ID, "2026-05", "f".repeat(16)),
        record(MOVED_TARGET_WITH_PAGE, "2026-06"),
        record("legacy-source-id", "2026-04"),
        // Withheld from the monthly list: no card, so only the month.
        { entryId: UNKNOWN_ID, archiveMonth: "2026-05", anchorId: null },
      ],
      new Set([MOVED_TARGET_WITH_PAGE]),
    );
    expect(Object.fromEntries(Object.values(shards).flatMap((shard) => Object.entries(shard))))
      .toEqual({ [COLD_ID]: `2026-06#${ANCHOR}`, [UNKNOWN_ID]: "2026-05" });
    expect(() => buildColdAnchorShards([{ entryId: COLD_ID, archiveMonth: "2026-06", anchorId: "x" }], new Set()))
      .toThrow(/Unexpected cold archive anchor/);
  });

  it("are served as static JSON that is never cached", async () => {
    const response = getShard({ params: { shard: "0" } });
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("content-type")).toBe("application/json; charset=utf-8");
    expect(await response.json()).toEqual(COLD_ANCHOR_SHARDS["0"]);
    const headers = readFileSync(new URL("../web/public/_headers", import.meta.url), "utf8");
    expect(headers).toContain("/cold-anchors/*\n  Cache-Control: no-store");
  });

  it("give every redirect whose target lost its page a destination, except targets without a summary", () => {
    const shardIds = new Set(Object.values(COLD_ANCHOR_SHARDS).flatMap((shard) => Object.keys(shard)));
    const dead = Object.entries(ENTRY_ID_REDIRECTS).filter(([, { to }]) => !pageIds.has(to));
    const unreachable = dead.filter(([, { to }]) => !shardIds.has(to));
    // A target that is in neither set has no summary any more (the monthly
    // archive keeps summarized articles only), so there is nothing to show.
    const summarizedColdIds = new Set(
      Object.values(ARCHIVE_BY_MONTH).flatMap((file) => file.retainedEntries)
        .filter((entry) => entry.archiveTier === "cold")
        .map((entry) => entry.id),
    );
    expect(unreachable.filter(([, { to }]) => summarizedColdIds.has(to))).toEqual([]);
  });
});
