import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { NormalizedEntry } from "../harness/types.ts";
import {
  DEFAULT_OG_BUDGET_PER_RUN,
  enrichOgImages,
  fetchOgImage,
  githubRepoUrlForRelease,
  isOgRetryDue,
  ogLookupUrl,
  ogRetryAtMs,
  OG_FETCH_CONCURRENCY,
  OG_FETCH_TIMEOUT_MS,
  OG_RETRY_MAX_MS,
  youtubeThumbnailUrl,
  youtubeVideoId,
  type OgCacheBlob,
} from "../worker/src/og-image.ts";

const NOW = new Date("2026-12-10T00:00:00.000Z");
const DAY = 24 * 60 * 60 * 1000;

function entry(url: string, overrides: Partial<NormalizedEntry> = {}): NormalizedEntry {
  return {
    id: url,
    source: "test-source",
    sourceType: "blog",
    url,
    title: `title ${url}`,
    titleJa: "",
    titleEn: "",
    summaryJa: "",
    summaryEn: "",
    lang: "en",
    publishedAt: "2026-12-09T00:00:00.000Z",
    collectedAt: "2026-12-09T00:00:00.000Z",
    tags: [],
    category: "tech-news",
    importance: 1,
    ...overrides,
  };
}

function html(meta: string): string {
  return `<!doctype html><html><head>${meta}</head><body></body></html>`;
}

/** fetch stub keyed by URL; unknown URLs fail the test loudly. */
function stubFetch(routes: Record<string, () => Response | Promise<Response>>) {
  const calls: string[] = [];
  const impl = (async (input: RequestInfo | URL) => {
    const url = String(input);
    calls.push(url);
    const route = routes[url];
    if (!route) throw new Error(`unexpected fetch ${url}`);
    return route();
  }) as typeof fetch;
  return { impl, calls };
}

const htmlResponse = (body: string, status = 200) =>
  new Response(body, { status, headers: { "content-type": "text/html; charset=utf-8" } });

describe("budget rationale", () => {
  it("keeps the worst-case run time bounded at the default budget", () => {
    // 24 hourly runs/day × budget must exceed the measured backlog (~510).
    expect(DEFAULT_OG_BUDGET_PER_RUN * 24).toBeGreaterThan(510);
    // Every fetch timing out still finishes well inside one Publisher run.
    const worstCaseMs = Math.ceil(DEFAULT_OG_BUDGET_PER_RUN / OG_FETCH_CONCURRENCY) * OG_FETCH_TIMEOUT_MS;
    expect(worstCaseMs).toBeLessThanOrEqual(30_000);
  });
});

describe("youtubeVideoId / youtubeThumbnailUrl", () => {
  it.each([
    ["https://www.youtube.com/watch?v=sof3vW4mHTs", "sof3vW4mHTs"],
    ["https://m.youtube.com/watch?v=sof3vW4mHTs&t=10", "sof3vW4mHTs"],
    ["https://www.youtube.com/shorts/uVS88gnaxcg", "uVS88gnaxcg"],
    ["https://youtu.be/JDsFHmq9hlA?si=x", "JDsFHmq9hlA"],
    ["https://www.youtube.com/embed/DdCEmlAydcw", "DdCEmlAydcw"],
    ["https://www.youtube.com/live/ROF2Nv_KjOM", "ROF2Nv_KjOM"],
  ])("extracts the id from %s", (url, id) => {
    expect(youtubeVideoId(url)).toBe(id);
  });

  it.each([
    "https://www.youtube.com/@anthropic-ai",
    "https://www.youtube.com/watch?v=short",
    "https://notyoutube.com/watch?v=sof3vW4mHTs",
    "https://example.com/youtu.be/sof3vW4mHTs",
    "not a url",
  ])("returns null for %s", (url) => {
    expect(youtubeVideoId(url)).toBeNull();
  });

  it("builds the i.ytimg.com hqdefault URL", () => {
    expect(youtubeThumbnailUrl("sof3vW4mHTs")).toBe("https://i.ytimg.com/vi/sof3vW4mHTs/hqdefault.jpg");
  });
});

describe("ogLookupUrl", () => {
  it("maps GitHub Releases URLs to the repository page", () => {
    expect(githubRepoUrlForRelease("https://github.com/ollama/ollama/releases/tag/v0.30.1")).toBe("https://github.com/ollama/ollama");
    expect(githubRepoUrlForRelease("https://github.com/OpenHands/OpenHands/releases")).toBe("https://github.com/OpenHands/OpenHands");
    expect(ogLookupUrl("https://github.com/zed-industries/zed/releases/tag/v1.2.3")).toBe("https://github.com/zed-industries/zed");
  });

  it("leaves non-release GitHub pages and articles alone", () => {
    expect(githubRepoUrlForRelease("https://github.com/ollama/ollama/pull/1")).toBeNull();
    expect(ogLookupUrl("https://github.com/ollama/ollama/pull/1")).toBe("https://github.com/ollama/ollama/pull/1");
    expect(ogLookupUrl("https://example.com/post")).toBe("https://example.com/post");
  });

  it("skips logo-only hosts and non-http URLs", () => {
    expect(ogLookupUrl("https://arxiv.org/abs/2501.00001")).toBeNull();
    expect(ogLookupUrl("https://export.arxiv.org/abs/2501.00001")).toBeNull();
    expect(ogLookupUrl("mailto:a@example.com")).toBeNull();
    expect(ogLookupUrl("not a url")).toBeNull();
  });
});

describe("retry schedule", () => {
  const at = (iso: string) => Date.parse(iso);

  it("never retries successes", () => {
    expect(ogRetryAtMs({ src: "https://x/y.png", checkedAt: NOW.toISOString() })).toBeNull();
    expect(isOgRetryDue({ src: "https://x/y.png", checkedAt: "2020-01-01T00:00:00Z" }, NOW.getTime())).toBe(false);
  });

  it("makes legacy failures (no kind) due after a day instead of never", () => {
    const legacy = { src: null, checkedAt: "2026-12-08T00:00:00.000Z" };
    expect(ogRetryAtMs(legacy)).toBe(at("2026-12-09T00:00:00.000Z"));
    expect(isOgRetryDue(legacy, NOW.getTime())).toBe(true);
  });

  it("backs off per kind and per attempt, capped at 30 days", () => {
    const checkedAt = "2026-12-01T00:00:00.000Z";
    expect(ogRetryAtMs({ src: null, checkedAt, failure: "timeout", attempts: 1 })).toBe(at(checkedAt) + DAY / 4);
    expect(ogRetryAtMs({ src: null, checkedAt, failure: "timeout", attempts: 3 })).toBe(at(checkedAt) + DAY);
    expect(ogRetryAtMs({ src: null, checkedAt, failure: "blocked", attempts: 1 })).toBe(at(checkedAt) + 7 * DAY);
    expect(ogRetryAtMs({ src: null, checkedAt, failure: "blocked", attempts: 4 })).toBe(at(checkedAt) + OG_RETRY_MAX_MS);
    expect(ogRetryAtMs({ src: null, checkedAt, failure: "low-quality" })).toBe(at(checkedAt) + 30 * DAY);
  });

  it("retries a record with an unreadable timestamp immediately", () => {
    expect(isOgRetryDue({ src: null, checkedAt: "garbage", failure: "no-image" }, NOW.getTime())).toBe(true);
  });
});

describe("fetchOgImage failure kinds", () => {
  const url = "https://example.com/post";

  it("returns an absolute og:image (twitter:image fallback)", async () => {
    const og = stubFetch({ [url]: () => htmlResponse(html('<meta property="og:image" content="/img/hero.png">')) });
    expect(await fetchOgImage(url, og.impl)).toEqual({ ok: true, src: "https://example.com/img/hero.png" });
    const tw = stubFetch({ [url]: () => htmlResponse(html('<meta name="twitter:image" content="https://cdn.example.com/a.jpg">')) });
    expect(await fetchOgImage(url, tw.impl)).toEqual({ ok: true, src: "https://cdn.example.com/a.jpg" });
  });

  // Regression (2026-12-29): share-image tags the old quoted-attribute regex
  // missed or cut short. Each shape is what a publisher's own <head> declares;
  // none of them is an image taken from the article body.
  it("reads unquoted attribute values (minified HTML)", async () => {
    const f = stubFetch({
      [url]: () => htmlResponse(html("<meta property=og:image content=https://cdn.example.com/min.png><meta name=viewport content=width=device-width>")),
    });
    expect(await fetchOgImage(url, f.impl)).toEqual({ ok: true, src: "https://cdn.example.com/min.png" });
  });

  it("keeps an apostrophe inside a double-quoted URL instead of cutting the URL there", async () => {
    const f = stubFetch({
      [url]: () => htmlResponse(html(`<meta property="og:image" content="https://cdn.example.com/what's-new.png">`)),
    });
    expect(await fetchOgImage(url, f.impl)).toEqual({ ok: true, src: "https://cdn.example.com/what's-new.png" });
  });

  it.each([
    ['<meta property="og:image:secure_url" content="https://cdn.example.com/secure.png">', "https://cdn.example.com/secure.png"],
    ['<meta property="og:image:url" content="https://cdn.example.com/url.png">', "https://cdn.example.com/url.png"],
    ['<meta name="twitter:image:src" content="https://cdn.example.com/tw-src.png">', "https://cdn.example.com/tw-src.png"],
    ['<META CONTENT="https://cdn.example.com/upper.png" PROPERTY="OG:IMAGE">', "https://cdn.example.com/upper.png"],
  ])("reads the share-image variant %s", async (meta, src) => {
    const f = stubFetch({ [url]: () => htmlResponse(html(meta)) });
    expect(await fetchOgImage(url, f.impl)).toEqual({ ok: true, src });
  });

  it("prefers og:image over the other share-image tags, whatever their order", async () => {
    const f = stubFetch({
      [url]: () => htmlResponse(html(
        '<meta name="twitter:image" content="https://cdn.example.com/tw.png"><meta property="og:image:secure_url" content="https://cdn.example.com/secure.png"><meta property="og:image" content="https://cdn.example.com/og.png">',
      )),
    });
    expect(await fetchOgImage(url, f.impl)).toEqual({ ok: true, src: "https://cdn.example.com/og.png" });
  });

  it("falls through an unusable or placeholder og:image to the next declared share image", async () => {
    const unusable = stubFetch({
      [url]: () => htmlResponse(html(
        '<meta property="og:image" content="javascript:alert(1)"><meta name="twitter:image" content="https://cdn.example.com/tw.png">',
      )),
    });
    expect(await fetchOgImage(url, unusable.impl)).toEqual({ ok: true, src: "https://cdn.example.com/tw.png" });
    const placeholder = stubFetch({
      [url]: () => htmlResponse(html(
        '<meta property="og:image" content="https://blog.github.com/changelog-social/improvements.jpg"><meta name="twitter:image" content="https://cdn.example.com/real.png">',
      )),
    });
    expect(await fetchOgImage(url, placeholder.impl)).toEqual({ ok: true, src: "https://cdn.example.com/real.png" });
  });

  it("stays low-quality when every declared share image is a placeholder", async () => {
    const f = stubFetch({
      [url]: () => htmlResponse(html(
        '<meta property="og:image" content="https://blog.github.com/changelog-social/improvements.jpg"><meta name="twitter:image" content="https://blog.github.com/changelog-social/improvements.jpg">',
      )),
    });
    expect(await fetchOgImage(url, f.impl)).toEqual({ ok: false, failure: "low-quality" });
  });

  it("ignores a share-image tag without a content value and an image tag of another property", async () => {
    const f = stubFetch({
      [url]: () => htmlResponse(html(
        '<meta property="og:image" content=""><meta property="og:image:width" content="1200"><meta property="article:og:image" content="https://cdn.example.com/other.png">',
      )),
    });
    expect(await fetchOgImage(url, f.impl)).toEqual({ ok: false, failure: "no-image" });
  });

  it.each([401, 403, 429, 451])("classifies HTTP %i as blocked", async (status) => {
    const f = stubFetch({ [url]: () => htmlResponse("denied", status) });
    expect(await fetchOgImage(url, f.impl)).toEqual({ ok: false, failure: "blocked", status });
  });

  it("classifies other non-2xx statuses as http-error", async () => {
    const f = stubFetch({ [url]: () => htmlResponse("gone", 404) });
    expect(await fetchOgImage(url, f.impl)).toEqual({ ok: false, failure: "http-error", status: 404 });
  });

  it("classifies a page without og/twitter image, or a non-HTML body, as no-image", async () => {
    const noMeta = stubFetch({ [url]: () => htmlResponse(html("<title>x</title>")) });
    expect(await fetchOgImage(url, noMeta.impl)).toEqual({ ok: false, failure: "no-image" });
    const pdf = stubFetch({ [url]: () => new Response("%PDF", { headers: { "content-type": "application/pdf" } }) });
    expect(await fetchOgImage(url, pdf.impl)).toEqual({ ok: false, failure: "no-image" });
    const js = stubFetch({ [url]: () => htmlResponse(html('<meta property="og:image" content="javascript:alert(1)">')) });
    expect(await fetchOgImage(url, js.impl)).toEqual({ ok: false, failure: "no-image" });
  });

  it("classifies a placeholder og:image as low-quality", async () => {
    const f = stubFetch({
      [url]: () => htmlResponse(html('<meta property="og:image" content="https://blog.github.com/changelog-social/improvements.jpg">')),
    });
    expect(await fetchOgImage(url, f.impl)).toEqual({ ok: false, failure: "low-quality" });
  });

  it("classifies an abort by its own timer as timeout", async () => {
    const hanging = ((_input: RequestInfo | URL, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
      })) as typeof fetch;
    expect(await fetchOgImage(url, hanging, 20)).toEqual({ ok: false, failure: "timeout" });
  });

  it("classifies connection errors as network", async () => {
    const broken = (async () => {
      throw new TypeError("fetch failed");
    }) as typeof fetch;
    expect(await fetchOgImage(url, broken)).toEqual({ ok: false, failure: "network" });
  });

  it("does not spoof a browser user agent", async () => {
    let ua = "";
    const f = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      ua = new Headers(init?.headers).get("user-agent") ?? "";
      return htmlResponse(html(""));
    }) as typeof fetch;
    await fetchOgImage(url, f);
    expect(ua).toContain("tech-dashboard-bot");
  });
});

describe("enrichOgImages", () => {
  const avatar = {
    src: "https://avatars.githubusercontent.com/in/15368?s=60&v=4",
    origSrc: "https://avatars.githubusercontent.com/in/15368?s=60&v=4",
    alt: "",
    width: 0,
    height: 0,
    source: "media" as const,
  };

  it("B2: replaces release avatars with one repository og:image shared by all releases", async () => {
    const card = "https://opengraph.githubassets.com/abc/ollama/ollama";
    const f = stubFetch({
      "https://github.com/ollama/ollama": () => htmlResponse(html(`<meta property="og:image" content="${card}">`)),
    });
    const blob: OgCacheBlob = {};
    const result = await enrichOgImages(
      [
        entry("https://github.com/ollama/ollama/releases/tag/v0.30.1", { image: avatar }),
        entry("https://github.com/ollama/ollama/releases/tag/v0.30.0", { image: avatar }),
      ],
      blob,
      { budget: 24, now: NOW, fetchImpl: f.impl },
    );
    expect(f.calls).toEqual(["https://github.com/ollama/ollama"]);
    expect(result.entries.map((e) => e.image?.src)).toEqual([card, card]);
    expect(result.entries[0]!.image?.source).toBe("og");
    expect(result.stats.stripped).toBe(2);
    expect(blob["https://github.com/ollama/ollama"]).toEqual({ src: card, checkedAt: NOW.toISOString() });
    expect(result.blobChanged).toBe(true);
  });

  it("B2: later releases reuse the cached repository card without fetching", async () => {
    const card = "https://opengraph.githubassets.com/abc/ollama/ollama";
    const f = stubFetch({});
    const blob: OgCacheBlob = { "https://github.com/ollama/ollama": { src: card, checkedAt: "2026-12-01T00:00:00Z" } };
    const result = await enrichOgImages(
      [entry("https://github.com/ollama/ollama/releases/tag/v0.31.0", { image: avatar })],
      blob,
      { budget: 24, now: NOW, fetchImpl: f.impl },
    );
    expect(f.calls).toEqual([]);
    expect(result.entries[0]!.image?.src).toBe(card);
    expect(result.stats.cacheApplied).toBe(1);
    expect(result.blobChanged).toBe(false);
  });

  it("B3: derives YouTube thumbnails without fetching or touching the blob", async () => {
    const f = stubFetch({});
    const blob: OgCacheBlob = {};
    const result = await enrichOgImages([entry("https://www.youtube.com/shorts/uVS88gnaxcg")], blob, {
      budget: 24,
      now: NOW,
      fetchImpl: f.impl,
    });
    expect(f.calls).toEqual([]);
    expect(result.entries[0]!.image).toMatchObject({
      src: "https://i.ytimg.com/vi/uVS88gnaxcg/hqdefault.jpg",
      source: "media",
    });
    expect(result.stats.youtube).toBe(1);
    expect(blob).toEqual({});
    expect(result.blobChanged).toBe(false);
  });

  it("B3: retries due failures, records typed failures with attempts, and skips not-due ones", async () => {
    const due = "https://due.example.com/a";
    const notDue = "https://notdue.example.com/b";
    const legacy = "https://legacy.example.com/c";
    const f = stubFetch({
      [due]: () => htmlResponse("busy", 503),
      [legacy]: () => htmlResponse(html('<meta property="og:image" content="https://legacy.example.com/c.png">')),
    });
    const blob: OgCacheBlob = {
      [due]: { src: null, checkedAt: "2026-12-01T00:00:00.000Z", failure: "timeout", attempts: 1 },
      [notDue]: { src: null, checkedAt: "2026-12-09T00:00:00.000Z", failure: "blocked", attempts: 1, status: 403 },
      // Written by the previous lane: failed once, never retried until now.
      [legacy]: { src: null, checkedAt: "2026-10-01T00:00:00.000Z" },
    };
    const result = await enrichOgImages([entry(due), entry(notDue), entry(legacy)], blob, {
      budget: 24,
      now: NOW,
      fetchImpl: f.impl,
    });
    expect(f.calls.sort()).toEqual([due, legacy].sort());
    expect(blob[due]).toEqual({ src: null, checkedAt: NOW.toISOString(), failure: "http-error", attempts: 2, status: 503 });
    expect(blob[notDue]!.checkedAt).toBe("2026-12-09T00:00:00.000Z");
    expect(blob[legacy]).toEqual({ src: "https://legacy.example.com/c.png", checkedAt: NOW.toISOString() });
    expect(result.entries[2]!.image?.src).toBe("https://legacy.example.com/c.png");
    expect(result.stats.failures).toEqual({ "http-error": 1 });
    expect(result.stats.deferred).toBe(1);
  });

  it("B3: never-checked URLs go first, then the run budget and per-host cap bound fetches", async () => {
    const urls = [
      ...Array.from({ length: 6 }, (_, i) => `https://same.example.com/${i}`),
      "https://other.example.com/x",
      "https://retry.example.com/y",
    ];
    const routes = Object.fromEntries(urls.map((u) => [u, () => htmlResponse(html(""))]));
    const f = stubFetch(routes);
    const blob: OgCacheBlob = {
      "https://retry.example.com/y": { src: null, checkedAt: "2026-01-01T00:00:00.000Z", failure: "no-image", attempts: 1 },
    };
    const result = await enrichOgImages(urls.map((u) => entry(u)), blob, {
      budget: 5,
      now: NOW,
      fetchImpl: f.impl,
      perHostCap: 4,
    });
    expect(f.calls.sort()).toEqual([
      "https://other.example.com/x",
      "https://same.example.com/0",
      "https://same.example.com/1",
      "https://same.example.com/2",
      "https://same.example.com/3",
    ]);
    expect(result.stats.failures).toEqual({ "no-image": 5 });
    expect(result.stats.deferred).toBe(3);
  });

  it("budget 0 fetches nothing and leaves the blob unchanged", async () => {
    const f = stubFetch({});
    const blob: OgCacheBlob = {};
    const result = await enrichOgImages([entry("https://example.com/a")], blob, { budget: 0, now: NOW, fetchImpl: f.impl });
    expect(f.calls).toEqual([]);
    expect(result.blobChanged).toBe(false);
    expect(result.stats.deferred).toBe(1);
  });

  it("B1: strips placeholder images and does not refetch arXiv logo pages", async () => {
    const f = stubFetch({});
    const logo = "https://arxiv.org/static/browse/0.3.4/images/arxiv-logo-fb.png";
    const content = "https://example.com/content.png";
    const result = await enrichOgImages(
      [
        entry("https://arxiv.org/abs/2501.00001", {
          image: { src: logo, origSrc: logo, alt: "", width: 0, height: 0, source: "og" },
        }),
        entry("https://example.com/keep", {
          image: { src: content, origSrc: content, alt: "", width: 0, height: 0, source: "og" },
        }),
      ],
      {},
      { budget: 24, now: NOW, fetchImpl: f.impl },
    );
    expect(f.calls).toEqual([]);
    expect(result.entries[0]!.image).toBeUndefined();
    expect(result.entries[1]!.image?.src).toBe(content);
    expect(result.stats.stripped).toBe(1);
  });

  it("B1: a cached placeholder hit becomes a low-quality failure instead of being applied", async () => {
    const f = stubFetch({});
    const url = "https://github.blog/changelog/2026-12-01-x";
    const blob: OgCacheBlob = {
      [url]: { src: "https://blog.github.com/changelog-social/improvements.jpg", checkedAt: "2026-11-01T00:00:00.000Z" },
    };
    const result = await enrichOgImages([entry(url)], blob, { budget: 24, now: NOW, fetchImpl: f.impl });
    expect(result.entries[0]!.image).toBeUndefined();
    expect(blob[url]).toEqual({ src: null, checkedAt: NOW.toISOString(), failure: "low-quality", attempts: 1 });
    expect(f.calls).toEqual([]);
    expect(result.blobChanged).toBe(true);
  });

  it("does not mutate the input entries", async () => {
    const input = [entry("https://github.com/a/b/releases/tag/v1", { image: avatar })];
    await enrichOgImages(input, { "https://github.com/a/b": { src: "https://opengraph.githubassets.com/1/a/b", checkedAt: NOW.toISOString() } }, {
      budget: 0,
      now: NOW,
    });
    expect(input[0]!.image).toBe(avatar);
  });
});

// scripts/backfill-og.mjs used to carry its own copy of the <meta> parsing
// (quoted attributes and og:image / twitter:image only), which fell behind the
// lane. It now calls fetchOgImage, and these tests keep the two from parting.
describe("scripts/backfill-og.mjs reads a page the way the lane does", () => {
  const SCRIPT = join(process.cwd(), "scripts/backfill-og.mjs");
  const CARD = "https://cdn.example.com/card.png";
  const PLACEHOLDER = "https://blog.github.com/changelog-social/improvements.jpg";
  const PAGES: Array<[label: string, html: string]> = [
    ["a quoted og:image", `<meta property="og:image" content="${CARD}">`],
    ["unquoted attribute values", `<meta property=og:image content=${CARD}>`],
    ["og:image:secure_url alone", `<meta property="og:image:secure_url" content="${CARD}">`],
    ["twitter:image:src alone", `<meta name="twitter:image:src" content="${CARD}">`],
    ["an apostrophe inside a double-quoted URL", `<meta property="og:image" content="https://cdn.example.com/it's.png">`],
    [
      "a placeholder og:image followed by a usable twitter:image",
      `<meta property="og:image" content="${PLACEHOLDER}"><meta name="twitter:image" content="${CARD}">`,
    ],
    ["only a placeholder", `<meta property="og:image" content="${PLACEHOLDER}">`],
    ["no share image", "<title>nothing</title>"],
  ];
  const respond = (html: string) =>
    (async () => new Response(html, { headers: { "content-type": "text/html" } })) as typeof fetch;

  function runScript(html: string): string | null {
    const root = mkdtempSync(join(tmpdir(), "backfill-og-parity-"));
    try {
      mkdirSync(join(root, "data"));
      const indexPath = join(root, "data/index.json");
      writeFileSync(indexPath, JSON.stringify({ entries: [{ url: "https://example.com/post", title: "Post" }] }));
      const stub =
        `globalThis.fetch = async () => new Response(${JSON.stringify(html)}, { headers: { "content-type": "text/html" } });`;
      const result = spawnSync(
        process.execPath,
        ["--import", `data:text/javascript,${encodeURIComponent(stub)}`, SCRIPT],
        { cwd: root, encoding: "utf8", timeout: 30_000 },
      );
      expect(result.status, result.stderr).toBe(0);
      const { entries } = JSON.parse(readFileSync(indexPath, "utf8")) as { entries: Array<{ image?: { src: string } }> };
      return entries[0]!.image?.src ?? null;
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }

  it.each(PAGES)("stores what fetchOgImage returns for %s", async (_label, html) => {
    const lane = await fetchOgImage("https://example.com/post", respond(html));
    expect(runScript(html)).toBe(lane.ok ? lane.src : null);
  });

  it("covers hits and misses, so the comparison above is not null against null", async () => {
    const results = await Promise.all(PAGES.map(([, html]) => fetchOgImage("https://example.com/post", respond(html))));
    expect(results.map((result) => result.ok)).toEqual([true, true, true, true, true, true, false, false]);
    expect(results[6]).toEqual({ ok: false, failure: "low-quality" });
  });

  it("has no <meta> parsing of its own", () => {
    const source = readFileSync(SCRIPT, "utf8").replace(/^\s*\/\/.*$/gm, "");
    expect(source).toContain('import { fetchOgImage } from "../worker/src/og-image.ts";');
    expect(source).not.toMatch(/<meta|og:image|twitter:image|new RegExp|\.match\(/);
  });
});
