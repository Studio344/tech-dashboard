/**
 * tests/web-english-pages-markup.test.ts
 *
 * Article titles come from third-party feeds. Astro escapes only & and " in an
 * attribute, so a title that contains markup reaches the page's head as it is.
 * Switching a page to English may change values, never the elements, and an
 * HTML parser is the judge of that.
 */
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

import {
  REQUIRED_LOCALIZED_META_KEYS,
  handleLocalizedMetadataRequest,
} from "../web/functions/_shared/localized-metadata.ts";
import { onRequest } from "../web/functions/en/[[path]].ts";

interface Node {
  nodeName: string;
  value?: string;
  attrs?: { name: string; value: string }[];
  childNodes?: Node[];
}

// parse5 is a dependency of web/ only.
const { parse } = createRequire(new URL("../web/package.json", import.meta.url))("parse5") as {
  parse(html: string): Node;
};

const ORIGIN = "https://techdb.example";
const SCRIPT = "<script src=//evil.example></script>";

/** Astro's attribute escaping. */
const attr = (value: string) => value.replaceAll("&", "&#38;").replaceAll('"', "&#34;");
/** Astro's text escaping. */
const text = (value: string) =>
  value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&#39;");

/** The markers of Portal.astro, in its attribute order. */
function page(path: string, titles: { ja: string; en: string }, options: { social: boolean; card?: string }): string {
  const values = (key: string) => {
    if (key === "title" || key.endsWith(":title")) return titles;
    if (key === "canonical" || key === "og:url") return { ja: `${ORIGIN}${path}`, en: `${ORIGIN}/en${path}` };
    return { ja: `ja ${key}`, en: `en ${key}` };
  };
  const markers = (key: string) =>
    `data-meta-key="${key}" data-meta-content-ja="${attr(values(key).ja)}" data-meta-content-en="${attr(values(key).en)}"`;
  const keys = options.social ? REQUIRED_LOCALIZED_META_KEYS : (["title", "description"] as const);
  const tags = keys.map((key) =>
    key === "title"
      ? `<title ${markers(key)}>${text(titles.ja)}</title>`
      : `<meta name="${key}" content="${attr(values(key).ja)}" ${markers(key)}>`);
  return `<!doctype html><html lang="ja"><head><meta charset="utf-8">${tags.join("")}<link rel="canonical" href="${ORIGIN}${path}" ${
    markers("canonical")
  }><style>a{color:red}</style></head><body class="portal">${
    options.card === undefined ? "" : `<article data-share-title-en="${attr(options.card)}">card</article>`
  }<p>body</p></body></html>`;
}

function* elements(node: Node): Generator<Node> {
  if (node.attrs) yield node;
  for (const child of node.childNodes ?? []) yield* elements(child);
}

/** Every element with the names of its attributes, in document order. */
function structure(html: string): string[] {
  return [...elements(parse(html))].map((node) =>
    `${node.nodeName} ${node.attrs!.map(({ name }) => name).filter((name) => name !== "data-lang").sort().join(" ")}`);
}

/** What the head declares, by data-meta-key. */
function declared(html: string): Record<string, string | undefined> {
  const values: Record<string, string | undefined> = {};
  for (const node of elements(parse(html))) {
    const attrs = Object.fromEntries(node.attrs!.map(({ name, value }) => [name, value]));
    const key = attrs["data-meta-key"];
    if (key) values[key] = key === "title" ? node.childNodes?.[0]?.value : (attrs.content ?? attrs.href);
  }
  return values;
}

const TITLES = {
  "leaves a quote open": `<meta content=''a'></title>${SCRIPT}`,
  "closes its quotes": `<meta content=''a'></title>${SCRIPT}' notes on attribute quoting >`,
  "claims the description": `<meta data-meta-key='description' data-meta-content-en='x' content=''a'></title>${SCRIPT}`,
  "claims a social title": `<meta data-meta-key='twitter:title' data-meta-content-en='x' content=''a'>${SCRIPT}'><body`,
  "claims the canonical URL": `<link data-meta-key='canonical' data-meta-content-en='//evil.example' href=''a'>${SCRIPT}'>`,
  "claims the title": `<title data-meta-key='title' data-meta-content-en='x'>${SCRIPT}</title>`,
  "names an attribute": `How data-meta-content-en='x' and content='y' and href='z' work`,
  "opens the body": `<body class='x'>${SCRIPT}`,
  "opens the html tag": `<html lang='x' data-lang='x'>${SCRIPT}`,
  "closes the head": `</title></head><body>${SCRIPT}`,
  "opens a comment": `<!-- ${SCRIPT}`,
  "opens a style": `<style>${SCRIPT}`,
  "uses replacement patterns": "Costs $& $1 $' $` $$ less",
  "uses every quote": `"a" 'b' &quot;c&quot; &#39;d&#39; <e> & f`,
};

const serve = (path: string, html: string) =>
  onRequest({
    request: new Request(`${ORIGIN}/en${path}`),
    env: {
      ASSETS: {
        fetch: async () => new Response(html, { headers: { "Content-Type": "text/html; charset=utf-8" } }),
      },
    },
  });

describe("an article title that contains markup", () => {
  const cases = Object.entries(TITLES).flatMap(([name, title]) => [
    [name, "in English", { ja: "日本語の題", en: title }] as const,
    [name, "in Japanese", { ja: title, en: "en title" }] as const,
  ]);

  it.each(cases)("changes only values on an article page when it %s (%s)", async (_name, _lang, titles) => {
    const source = page("/e/abc/", titles, { social: true });
    const response = await serve("/e/abc/", source);
    expect(response.status).toBe(200);
    const served = await response.text();
    expect(structure(served)).toEqual(structure(source));
    expect(declared(served)).toEqual({
      ...Object.fromEntries(REQUIRED_LOCALIZED_META_KEYS.map((key) => [key, `en ${key}`])),
      title: titles.en,
      "og:title": titles.en,
      "twitter:title": titles.en,
      "og:url": `${ORIGIN}/en/e/abc/`,
      canonical: `${ORIGIN}/en/e/abc/`,
    });
  });

  it.each(Object.entries(TITLES))("changes only values on a listing page whose card %s", async (_name, title) => {
    const source = page("/page/2/", { ja: "一覧", en: "List" }, { social: false, card: title });
    const response = await serve("/page/2/", source);
    expect(response.status).toBe(200);
    const served = await response.text();
    expect(structure(served)).toEqual(structure(source));
    expect(declared(served)).toEqual({
      title: "List",
      description: "en description",
      canonical: `${ORIGIN}/en/page/2/`,
    });
    expect(served.slice(served.indexOf("</head>"))).toBe(source.slice(source.indexOf("</head>")));
  });

  // The older address of the English pages.
  it.each(cases)("changes only values at ?lang=en when it %s (%s)", async (_name, _lang, titles) => {
    const source = page("/e/abc/", titles, { social: true, card: titles.en });
    const response = await handleLocalizedMetadataRequest({
      request: new Request(`${ORIGIN}/e/abc/?lang=en`),
      next: async () => new Response(source, { headers: { "Content-Type": "text/html; charset=utf-8" } }),
    });
    expect(response.status).toBe(200);
    const served = await response.text();
    expect(structure(served)).toEqual(structure(source));
    expect(declared(served)["og:title"]).toBe(titles.en);
  });
});
