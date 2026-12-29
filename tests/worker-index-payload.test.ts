import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { normalize } from "../harness/pipeline/normalize.ts";
import type { ImageRef, NormalizedEntry } from "../harness/types.ts";
import { bodyShardDigests } from "../web/src/lib/body-shard-integrity.ts";
import { serializeBodyShards } from "../web/src/lib/body-shards.ts";
import { indexSizeWarning, toPublishedIndexEntry } from "../worker/src/index-payload.ts";
import { runHarness, type PublisherEnv } from "../worker/src/index.ts";
import { enrichOgImages } from "../worker/src/og-image.ts";

const SRC = "https://cdn.example.com/card.png";
const ORIGINAL = "https://origin.example.com/card.png";

/** The image text data/index.json holds. Change detection compares it as a string. */
const STORED_IMAGE = JSON.stringify({ src: SRC, alt: "Post title", width: 0, height: 0, source: "og" });

function image(origSrc: string): ImageRef {
  return { src: SRC, origSrc, alt: "Post title", width: 0, height: 0, source: "og" };
}

/** Its source is not in the registry, so a publisher run leaves the row as stored. */
function entry(overrides: Partial<NormalizedEntry> = {}): NormalizedEntry {
  return {
    id: "0000000000000001",
    source: "unregistered-source",
    sourceType: "blog",
    url: "https://example.com/post",
    title: "Post title",
    titleJa: "記事の題名",
    titleEn: "Post title",
    summaryJa: "日本語の要約。",
    summaryEn: "English summary.",
    bodyJa: "日本語の本文。",
    bodyEn: "English body.",
    image: image(SRC),
    lang: "en",
    publishedAt: "2026-12-20T00:00:00.000Z",
    collectedAt: "2026-12-20T01:00:00.000Z",
    tags: ["ai"],
    category: "tech-news",
    importance: 2,
    archiveTier: "hot",
    ...overrides,
  };
}

function withoutKeys(source: NormalizedEntry, ...keys: Array<keyof NormalizedEntry>): NormalizedEntry {
  return Object.fromEntries(
    Object.entries(source).filter(([key]) => !keys.includes(key as keyof NormalizedEntry)),
  ) as unknown as NormalizedEntry;
}

describe("toPublishedIndexEntry", () => {
  it("drops image.origSrc when it only repeats image.src", () => {
    expect(JSON.stringify(toPublishedIndexEntry(entry()).image)).toBe(STORED_IMAGE);
  });

  it("keeps an origSrc that differs from src", () => {
    expect(toPublishedIndexEntry(entry({ image: image(ORIGINAL) })).image).toEqual(image(ORIGINAL));
  });

  it("adds no image to an entry without one", () => {
    expect(toPublishedIndexEntry(withoutKeys(entry(), "image"))).not.toHaveProperty("image");
  });

  it("blanks both bodies, also when the entry has no body fields", () => {
    expect(toPublishedIndexEntry(entry())).toMatchObject({ bodyJa: "", bodyEn: "" });
    expect(toPublishedIndexEntry(withoutKeys(entry(), "bodyJa", "bodyEn")))
      .toMatchObject({ bodyJa: "", bodyEn: "" });
  });

  it("does not mutate the entry or its image", () => {
    const input = entry();
    toPublishedIndexEntry(input);
    expect(input).toEqual(entry());
  });

  it("keeps the key order of the entry", () => {
    const input = entry();
    expect(Object.keys(toPublishedIndexEntry(input))).toEqual(Object.keys(input));
  });

  it.each([
    ["a duplicate", entry()],
    ["a differing origSrc", entry({ image: image(ORIGINAL) })],
    ["no image", withoutKeys(entry(), "image")],
    ["no body fields", withoutKeys(entry(), "bodyJa", "bodyEn")],
  ])("changes nothing the second time: %s", (_label, input) => {
    const once = toPublishedIndexEntry(input);
    expect(JSON.stringify(toPublishedIndexEntry(once))).toBe(JSON.stringify(once));
  });
});

// A writer that differs from the published shape, even only in key order, would
// make every re-collected entry look changed.
describe("image writers store the published shape", () => {
  it("normalize", () => {
    const { image: stored } = normalize(
      {
        externalId: "1",
        url: "https://example.com/post",
        title: "Post title",
        publishedAt: "2026-12-20T00:00:00.000Z",
        mediaThumbnail: SRC,
      },
      {
        id: "unregistered-source",
        displayName: "Example",
        category: "tech-news",
        sourceType: "blog",
        defaultLang: "en",
        autoTags: [],
        feedUrl: "https://example.com/feed.xml",
        collect: async () => [],
        tier: 1,
      },
      "2026-12-20T01:00:00.000Z",
    );
    expect(JSON.stringify(stored)).toBe(STORED_IMAGE.replace('"og"', '"media"'));
  });

  it("the og:image lane", async () => {
    const { entries } = await enrichOgImages(
      [withoutKeys(entry(), "image")],
      { "https://example.com/post": { src: SRC, checkedAt: "2026-12-20T00:00:00.000Z" } },
      { budget: 0, now: new Date("2026-12-21T00:00:00.000Z") },
    );
    expect(JSON.stringify(entries[0]!.image)).toBe(STORED_IMAGE);
  });

  it("scripts/backfill-og.mjs", () => {
    const root = mkdtempSync(join(tmpdir(), "backfill-og-"));
    try {
      const indexPath = join(root, "data/index.json");
      mkdirSync(join(root, "data"));
      writeFileSync(indexPath, JSON.stringify({ entries: [withoutKeys(entry(), "image")] }));
      // Served as HTML, as a real article page is: the script reads the page
      // through the lane's fetchOgImage, which skips a non-HTML response.
      const fetchStub = `globalThis.fetch = async () => new Response('<meta property="og:image" content="${SRC}">', { headers: { "content-type": "text/html; charset=utf-8" } });`;
      const result = spawnSync(
        process.execPath,
        [
          "--import",
          `data:text/javascript,${encodeURIComponent(fetchStub)}`,
          join(process.cwd(), "scripts/backfill-og.mjs"),
        ],
        { cwd: root, encoding: "utf8", timeout: 30_000 },
      );
      expect(result.status, result.stderr).toBe(0);
      const { entries } = JSON.parse(readFileSync(indexPath, "utf8")) as { entries: NormalizedEntry[] };
      expect(JSON.stringify(entries[0]!.image)).toBe(STORED_IMAGE);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("indexSizeWarning", () => {
  it("is silent below the warning mark", () => {
    expect(indexSizeWarning(7_499_999)).toBeNull();
  });

  it.each([
    ["at the mark", 7_500_000, "7,500,000 bytes", "500,000 bytes left"],
    ["above the mark", 7_930_258, "7,930,258 bytes", "69,742 bytes left"],
    ["exactly at the limit, which the gate still accepts", 8_000_000, "8,000,000 bytes", "0 bytes left"],
  ])("gives the size, the limit and the bytes left %s", (_label, bytes, size, left) => {
    const warning = indexSizeWarning(bytes);
    expect(warning).toContain(size);
    expect(warning).toContain(left);
    expect(warning).toContain("8,000,000-byte limit");
    expect(warning).not.toContain("blocked");
  });

  it("says publishing is blocked once the file is over the limit", () => {
    const warning = indexSizeWarning(8_000_001);
    expect(warning).toContain("8,000,001 bytes");
    expect(warning).toContain("1 over the 8,000,000-byte limit");
    expect(warning).toContain("publishing is blocked");
    expect(warning).not.toContain("left");
  });
});

const SHA = "a".repeat(40);
const HOUR = 3600_000;
const T0 = Date.parse("2026-12-24T00:00:00.000Z");

/** An in-memory main branch. Every feed, article page and image is unreachable. */
function createMain(entries: NormalizedEntry[]) {
  const generatedAt = new Date(T0 - 10 * HOUR).toISOString();
  const shards = serializeBodyShards({ generatedAt, count: 0, bodies: {} });
  const health = {
    bodyStorageMode: "shards-v1",
    bodyShardDigests: bodyShardDigests(shards.map(({ content }) => content)),
  };
  const files = new Map(shards.map(({ path, content }): [string, string] => [path, content]));
  files.set("data/index.json", JSON.stringify({ generatedAt, count: entries.length, health, entries }));
  files.set("worker/publisher-contract.json", readFileSync("worker/publisher-contract.json", "utf8"));

  vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
    const { host, pathname } = new URL(input instanceof Request ? input.url : input);
    if (pathname.endsWith("/git/ref/heads/main")) return Response.json({ object: { sha: SHA } });
    const isApi = host === "api.github.com";
    const path = isApi
      ? pathname.split("/contents/")[1]
      : host === "raw.githubusercontent.com" ? pathname.split(`/${SHA}/`)[1] : undefined;
    if (!path) return new Response("unavailable", { status: 503 });
    const content = files.get(path);
    if (content === undefined) return new Response("not found", { status: 404 });
    return isApi
      ? Response.json({ sha: SHA, encoding: "base64", content: Buffer.from(content).toString("base64") })
      : new Response(content);
  });

  const env: PublisherEnv = {
    GH_TOKEN: "test-token",
    GITHUB_OWNER: "Studio344",
    GITHUB_REPO: "tech-dashboard",
    GITHUB_BRANCH: "main",
    SUMMARY_CACHE: { get: async () => null, put: async () => {} },
    COPILOT_PAT: "",
    SUMMARIZE_MODEL: "",
    SUMMARIZE_MAX_NEW: "0",
    OG_BUDGET_PER_RUN: "0",
    ARTICLE_FETCH_CAP: "0",
  };

  /** Runs the publisher at T0 + offsetMs and returns the committed paths. */
  async function runAt(offsetMs: number): Promise<string[]> {
    vi.setSystemTime(T0 + offsetMs);
    const committed: string[] = [];
    await runHarness(env, {
      commitFiles: async (_env, _message, changes) => {
        for (const { path, content } of changes) {
          files.set(path, content);
          committed.push(path);
        }
        return SHA;
      },
    });
    return committed;
  }

  const index = () => files.get("data/index.json")!;
  const entriesText = () =>
    JSON.stringify((JSON.parse(index()) as { entries: NormalizedEntry[] }).entries);
  return { runAt, index, entriesText };
}

describe("runHarness publishes data/index.json", () => {
  const logged = () => vi.mocked(console.log).mock.calls.map(([line]) => String(line));

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("drops a stored duplicate once and changes no entry on the next run", async () => {
    const main = createMain([entry()]);
    const published = JSON.stringify([toPublishedIndexEntry(entry())]);

    expect(await main.runAt(0)).toEqual(
      expect.arrayContaining(["data/index.json", "data/stats.json"]),
    );
    expect(main.entriesText()).toBe(published);

    // The index is recommitted because health holds the run time. An entry
    // change would also have refreshed the archive and stats.
    expect(await main.runAt(3 * HOUR)).toEqual(["data/index.json"]);
    expect(main.entriesText()).toBe(published);
    expect(logged().filter((line) => line.startsWith("::"))).toEqual([]);
  });

  it("logs the size in UTF-8 bytes and announces it near the limit", async () => {
    // Three bytes but one UTF-16 unit per character: json.length reads 2.5 MB.
    const main = createMain([entry({ raw: "あ".repeat(2_500_000) })]);
    await main.runAt(0);

    const bytes = Buffer.byteLength(main.index());
    expect(bytes).toBeGreaterThan(7_500_000);
    expect(logged()).toContainEqual(expect.stringMatching(new RegExp(`payload ready .* bytes=${bytes}$`)));
    // The runner reads an annotation only at the start of a line.
    expect(logged()).toContain(`::warning::${indexSizeWarning(bytes)}`);
  });
});
