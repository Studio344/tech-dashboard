/**
 * tests/web-english-pages.test.ts
 *
 * `/en/<path>` を静的な `/<path>` から配信する Pages Function と、
 * 同じ Function を使うローカル preview のユニットテスト。
 */
import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";

import { ENTRY_ID_REDIRECTS } from "../web/functions/_shared/entry-id-redirects.ts";
import { REQUIRED_LOCALIZED_META_KEYS } from "../web/functions/_shared/localized-metadata.ts";
import { onRequest } from "../web/functions/en/[[path]].ts";
import { ROBOTS_DISALLOWED_PATTERNS } from "../web/src/pages/robots.txt.ts";
import { astroPreviewArgs, createPreviewServer } from "../web/scripts/preview.mjs";

const ORIGIN = "https://techdb.example";

function marker(key: string): string {
  const values = `data-meta-key="${key}" data-meta-content-ja="ja ${key}" data-meta-content-en="en ${key}"`;
  return key === "title"
    ? `<title ${values}>ja title</title>`
    : `<meta content="ja ${key}" ${values}>`;
}

function canonicalTag(path: string): string {
  return `<link rel="canonical" href="${ORIGIN}${path}" data-meta-key="canonical" data-meta-content-ja="${ORIGIN}${path}" data-meta-content-en="${ORIGIN}/en${path}">`;
}

function pageHtml(path: string, options: { social?: boolean; canonical?: boolean; robots?: string } = {}): string {
  const keys = options.social ? REQUIRED_LOCALIZED_META_KEYS : ["title", "description"];
  return `<!doctype html><html lang="ja"><head>${keys.map(marker).join("")}${
    options.canonical === false ? "" : canonicalTag(path)
  }<link rel="alternate" hreflang="ja" href="${ORIGIN}${path}"><link rel="alternate" hreflang="en" href="${ORIGIN}/en${path}"><link rel="alternate" hreflang="x-default" href="${ORIGIN}${path}">${
    options.robots ? `<meta name="robots" content="${options.robots}">` : ""
  }</head><body><a href="/about/">About</a></body></html>`;
}

function html(body: BodyInit, init: ResponseInit = {}): Response {
  return new Response(body, {
    ...init,
    headers: { "Content-Type": "text/html; charset=utf-8", ETag: '"ja"', "Cache-Control": "public, max-age=0", ...init.headers },
  });
}

async function get(
  path: string,
  respond: (request: Request) => Response,
  init: RequestInit = {},
) {
  const requested: Request[] = [];
  const response = await onRequest({
    request: new Request(`${ORIGIN}${path}`, init),
    env: {
      ASSETS: {
        fetch: async (request: Request) => {
          requested.push(request);
          return respond(request);
        },
      },
    },
  });
  return { response, requested };
}

describe("/en/ pages", () => {
  it.each([
    ["/en/", "/"],
    ["/en", "/"],
    ["/en/e/abc/", "/e/abc/"],
    ["/en/search/?q=a%20b", "/search/?q=a%20b"],
  ])("reads %s from the static page %s", async (path, basePath) => {
    const { response, requested } = await get(path, () => html(pageHtml("/")));
    expect(response.status).toBe(200);
    expect(requested.map((request) => request.url)).toEqual([`${ORIGIN}${basePath}`]);
    expect(requested[0]!.redirect).toBe("manual");
  });

  it("switches head, canonical and <html lang>, and keeps hreflang and body", async () => {
    const { response } = await get("/en/e/abc/", () => html(pageHtml("/e/abc/", { social: true })));
    const body = await response.text();
    expect(response.headers.get("content-language")).toBe("en");
    expect(response.headers.get("etag")).toBeNull();
    expect(response.headers.get("cache-control")).toBe("public, max-age=0");
    expect(body).toMatch(/<html lang="en" data-lang="en">/);
    expect(body).toContain(">en title</title>");
    expect(body).toContain('<meta content="en og:url"');
    expect(body).toContain(`<link rel="canonical" href="${ORIGIN}/en/e/abc/"`);
    expect(body).toContain(`hreflang="ja" href="${ORIGIN}/e/abc/"`);
    expect(body).toContain(`hreflang="en" href="${ORIGIN}/en/e/abc/"`);
    expect(body).toContain(`hreflang="x-default" href="${ORIGIN}/e/abc/"`);
    expect(body).toContain('<body><a href="/about/">About</a></body>');
  });

  // An archive month is 8 MB, and decoding it alone exceeds the CPU limit of a
  // free Pages Function. The byte 0xFF is not UTF-8: decoding would replace it.
  it("passes the body on as bytes, without decoding it", async () => {
    const page = Buffer.from(pageHtml("/e/abc/", { social: true }).replace(">About<", ">\xff<"), "latin1");
    const { response } = await get("/en/e/abc/", () => html(page));
    const served = Buffer.from(await response.arrayBuffer()).toString("latin1");
    expect(served).toContain(">en title</title>");
    expect(served).toContain('<body><a href="/about/">\xff</a></body></html>');
  });

  it.each([
    ["a Japanese title mentions the body tag", (page: string) =>
      page.replaceAll('"ja title"', '"<body> タグの話"')],
    ["it is longer than the part that is searched for its end", (page: string) =>
      page.replace("</head>", `<style>/*${"あ".repeat(100_000)}*/</style></head>`)],
  ])("localizes the whole head when %s", async (_name, change) => {
    const page = change(pageHtml("/e/abc/", { social: true }));
    const { response } = await get("/en/e/abc/", () => html(page));
    const served = await response.text();
    expect(served).toContain(">en title</title>");
    expect(served).toContain(`<link rel="canonical" href="${ORIGIN}/en/e/abc/"`);
    expect(served.slice(served.indexOf("</head>"))).toBe(page.slice(page.indexOf("</head>")));
  });

  it.each(["noindex, follow", "index, follow"])("passes robots=%s through unchanged", async (robots) => {
    const { response } = await get("/en/e/abc/", () => html(pageHtml("/e/abc/", { social: true, robots })));
    expect(await response.text()).toContain(`<meta name="robots" content="${robots}">`);
  });

  it("serves a noindex shell that has no canonical", async () => {
    const { response } = await get("/en/search/", () => html(pageHtml("/search/", { canonical: false })));
    expect(response.status).toBe(200);
    expect(await response.text()).not.toContain('rel="canonical"');
  });

  it("does not forward validators or ranges that belong to other bytes", async () => {
    const { requested } = await get("/en/", () => html(pageHtml("/")), {
      headers: { "If-None-Match": '"ja"', "If-Modified-Since": "x", Range: "bytes=0-1", Accept: "text/html" },
    });
    const { headers } = requested[0]!;
    expect([headers.get("if-none-match"), headers.get("if-modified-since"), headers.get("range")])
      .toEqual([null, null, null]);
    expect(headers.get("accept")).toBe("text/html");
  });

  it("keeps the asset server's trailing-slash redirect under /en/", async () => {
    const { response } = await get("/en/status?x=1", () =>
      new Response(null, { status: 308, headers: { Location: "/status/?x=1" } }));
    expect(response.status).toBe(308);
    expect(response.headers.get("location")).toBe(`${ORIGIN}/en/status/?x=1`);
  });

  it("never redirects to another origin", async () => {
    const { response, requested } = await get("/en//evil.example/", () =>
      new Response(null, { status: 308, headers: { Location: "//evil.example/" } }));
    expect(new URL(requested[0]!.url).origin).toBe(ORIGIN);
    expect(response.status).toBe(404);
    expect(response.headers.get("location")).toBeNull();
  });

  it("answers an unknown page with the localized 404 page", async () => {
    const { response } = await get("/en/nope/", () =>
      html(pageHtml("/404/", { canonical: false }), { status: 404 }));
    expect(response.status).toBe(404);
    expect(await response.text()).toContain(">en title</title>");
  });

  it("follows a moved article id within /en/", async () => {
    const [from, { to }] = Object.entries(ENTRY_ID_REDIRECTS)[0]!;
    const { response } = await get(`/en/e/${from}/`, () => html("missing", { status: 404 }));
    expect(response.status).toBe(301);
    expect(response.headers.get("location")).toBe(`${ORIGIN}/en/e/${to}/`);
    // An id can get its page back; a remembered 301 would then hide it.
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  it("sends files and redirect stubs without an English version to their only URL", async () => {
    const feed = await get("/en/rss.xml", () =>
      new Response("<rss/>", { headers: { "Content-Type": "application/rss+xml" } }));
    expect(feed.response.status).toBe(302);
    expect(feed.response.headers.get("location")).toBe(`${ORIGIN}/rss.xml`);

    const stub = await get("/en/t/rare/", () => html("<!doctype html><html><head><title>#rare</title></head></html>"));
    expect(stub.response.status).toBe(302);
    expect(stub.response.headers.get("location")).toBe(`${ORIGIN}/t/rare/`);
  });

  it.each([
    ["description", pageHtml("/").replace(marker("description"), "")],
    ["a social field", pageHtml("/", { social: true }).replace(marker("twitter:title"), "")],
    ["the canonical of a social page", pageHtml("/", { social: true, canonical: false })],
  ])("fails closed when %s cannot be localized", async (_name, body) => {
    const { response } = await get("/en/", () => html(body));
    expect(response.status).toBe(500);
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  it("answers HEAD without a body and rejects other methods", async () => {
    const head = await get("/en/", () => html(pageHtml("/")), { method: "HEAD" });
    expect(head.response.status).toBe(200);
    expect(head.response.headers.get("content-language")).toBe("en");
    expect(await head.response.text()).toBe("");
    const post = await get("/en/", () => html(pageHtml("/")), { method: "POST" });
    expect(post.response.status).toBe(405);
    expect(post.requested).toEqual([]);
  });
});

describe("language links in the page head", () => {
  const portal = readFileSync(new URL("../web/src/layouts/Portal.astro", import.meta.url), "utf8");

  it("emits a reciprocal ja / en / x-default set on every page with a canonical, except noindex routes", () => {
    expect(portal).toMatch(
      /\{canonicalUrl && !noindex && \(\s*<>\s*<link rel="alternate" hreflang="ja" href=\{canonicalUrl\} \/>\s*<link rel="alternate" hreflang="en" href=\{canonicalUrlEn\} \/>\s*<link rel="alternate" hreflang="x-default" href=\{canonicalUrl\} \/>/,
    );
    expect(portal).toContain('urlWithLang(canonicalUrl, "en")');
  });

  it("keeps the static robots directive exactly as before", () => {
    expect(portal).toContain('{noindex && <meta name="robots" content="noindex, follow" />}');
  });

  it("blocks the same search query variants in both languages", () => {
    expect([...ROBOTS_DISALLOWED_PATTERNS]).toEqual([
      "/search?",
      "/search/?",
      "/en/search?",
      "/en/search/?",
    ]);
  });
});

describe("local preview server", () => {
  const servers: Server[] = [];

  async function listen(server: Server): Promise<number> {
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    return (server.address() as AddressInfo).port;
  }

  afterEach(async () => {
    await Promise.all(servers.splice(0).map((server) =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(resolve);
      })));
  });

  // astro >= 7.5 detaches `astro preview` into the background when an AI
  // coding agent starts it, and refuses to start beside a leftover lock file.
  // Either way the wrapper would exit before anything listens (2027-01-01).
  it("starts the upstream astro preview in the foreground, on its own port, without the lock file", () => {
    expect(astroPreviewArgs(45_123)).toEqual([
      "preview", "--host", "127.0.0.1", "--port", "45123", "--ignore-lock",
    ]);
  });

  it("runs the real Function under /en/ and pipes everything else unchanged", async () => {
    const upstreamPort = await listen(createServer((request, response) => {
      if (request.url === "/status") {
        response.writeHead(301, { Location: "/status/" }).end();
      } else if (request.url === "/status/") {
        response.writeHead(200, { "Content-Type": "text/html" }).end(pageHtml("/status/"));
      } else {
        response.writeHead(404, { "Content-Type": "text/html" }).end(pageHtml("/404/", { canonical: false }));
      }
    }));
    const port = await listen(createPreviewServer({ upstreamPort, onEnglishRequest: onRequest }));
    const origin = `http://127.0.0.1:${port}`;

    const japanese = await fetch(`${origin}/status/`);
    expect(await japanese.text()).toBe(pageHtml("/status/"));

    const english = await fetch(`${origin}/en/status`);
    expect(english.url).toBe(`${origin}/en/status/`);
    expect(await english.text()).toContain('<html lang="en" data-lang="en">');

    expect((await fetch(`${origin}/en/nope/`)).status).toBe(404);
    expect((await fetch(`${origin}/entries/`)).status).toBe(404);
  });

  it("reports an unreachable Astro server as 502", async () => {
    const closed = createServer();
    const deadPort = await listen(closed);
    await new Promise((resolve) => closed.close(resolve));
    servers.length = 0;
    const port = await listen(createPreviewServer({ upstreamPort: deadPort, onEnglishRequest: onRequest }));
    expect((await fetch(`http://127.0.0.1:${port}/`)).status).toBe(502);
    expect((await fetch(`http://127.0.0.1:${port}/en/`)).status).toBe(502);
  });
});
