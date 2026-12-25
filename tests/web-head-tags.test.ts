/**
 * tests/web-head-tags.test.ts
 *
 * 記事タイトルは外部の文章で、`<meta …>` や `<body>` を含むことがある。Astro は属性値の
 * `&` と `"` しかエスケープしないため、それらは属性値の中にそのまま残る。英語版の head を
 * 書き換える時に、値の中の文字をタグや属性と読み違えないことを HTML パーサーで確かめる。
 */
import { describe, expect, it } from "vitest";

import { onRequest as englishRoute } from "../web/functions/en/[[path]].ts";
import { onRequestGet as articleRoute } from "../web/functions/e/[id].ts";
import { readHead } from "../web/functions/_shared/head-tags.ts";
import { REQUIRED_LOCALIZED_META_KEYS } from "../web/functions/_shared/localized-metadata.ts";
import { parse, type DefaultTreeAdapterTypes } from "../web/node_modules/parse5/dist/index.js";

const ORIGIN = "https://techdb.example";

interface Titles {
  ja: string;
  en: string;
}

// What Astro does to a value in an attribute, and to text between tags.
const attribute = (value: string) => value.replaceAll("&", "&#38;").replaceAll('"', "&#34;");
const text = (value: string) =>
  attribute(value).replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll("'", "&#39;");

/** The value of each localized head field, in both languages. */
function headFields(path: string, { ja, en }: Titles): Record<string, Titles> {
  return {
    title: { ja: `${ja} - TECH Dashboard`, en: `${en} - TECH Dashboard` },
    description: { ja: `要約 ${ja}`, en: `Summary ${en}` },
    "og:title": { ja, en },
    "og:description": { ja: `要約 ${ja}`, en: `Summary ${en}` },
    "og:url": { ja: `${ORIGIN}${path}`, en: `${ORIGIN}/en${path}` },
    "og:image:alt": { ja: `画像 ${ja}`, en: `Image ${en}` },
    "og:locale": { ja: "ja_JP", en: "en_US" },
    "og:locale:alternate": { ja: "en_US", en: "ja_JP" },
    "twitter:title": { ja, en },
    "twitter:description": { ja: `要約 ${ja}`, en: `Summary ${en}` },
    "twitter:image:alt": { ja: `画像 ${ja}`, en: `Image ${en}` },
  };
}

const LISTING_TITLES: Titles = { ja: "記事一覧", en: "All articles" };

/** A page in the shape of web/src/layouts/Portal.astro. Only an article page has the titles in its head. */
function page(path: string, titles: Titles, kind: "article" | "listing"): string {
  const fields = headFields(path, kind === "article" ? titles : LISTING_TITLES);
  const marker = (key: string) =>
    ` data-meta-key="${key}" data-meta-content-ja="${attribute(fields[key]!.ja)}" data-meta-content-en="${attribute(fields[key]!.en)}"`;
  const meta = (key: string) => {
    const name = /^(?:description|twitter:)/.test(key) ? "name" : "property";
    return `<meta ${name}="${key}" content="${attribute(fields[key]!.ja)}"${marker(key)}>`;
  };
  const social = REQUIRED_LOCALIZED_META_KEYS.filter((key) => key !== "title" && key !== "description");
  return `<!DOCTYPE html><html lang="ja"><head><meta charset="UTF-8"><title${marker("title")}>${text(fields.title!.ja)}</title>${meta("description")}`
    + `<link rel="canonical" href="${ORIGIN}${path}" data-meta-key="canonical" data-meta-content-ja="${ORIGIN}${path}" data-meta-content-en="${ORIGIN}/en${path}">`
    + `<script>if (1 < 2) document.querySelectorAll("[data-meta-key]");</script>`
    + (kind === "article" ? `<meta property="og:type" content="article">${social.map(meta).join("")}` : "")
    + `</head><body class="page"><article data-share-title-ja="${attribute(titles.ja)}" data-share-title-en="${attribute(titles.en)}"><h2>${text(titles.ja)}</h2></article></body></html>`;
}

const respond = (html: string) => new Response(html, { headers: { "Content-Type": "text/html; charset=utf-8" } });

const SURFACES = [
  {
    name: "/en/ article page",
    kind: "article",
    path: "/e/abc/",
    get: (html: string) => englishRoute({
      request: new Request(`${ORIGIN}/en/e/abc/`),
      env: { ASSETS: { fetch: async () => respond(html) } },
    }),
  },
  {
    name: "/en/ listing page",
    kind: "listing",
    path: "/page/2/",
    get: (html: string) => englishRoute({
      request: new Request(`${ORIGIN}/en/page/2/`),
      env: { ASSETS: { fetch: async () => respond(html) } },
    }),
  },
  {
    name: "?lang=en article page",
    kind: "article",
    path: "/e/abc/",
    get: (html: string) => articleRoute({
      request: new Request(`${ORIGIN}/e/abc/?lang=en`),
      next: async () => respond(html),
    }),
  },
] as const;

type Node = DefaultTreeAdapterTypes.Node;

function elements(html: string): DefaultTreeAdapterTypes.Element[] {
  const found: DefaultTreeAdapterTypes.Element[] = [];
  const visit = (node: Node) => {
    if ("tagName" in node) found.push(node);
    if ("childNodes" in node) node.childNodes.forEach(visit);
  };
  visit(parse(html));
  return found;
}

/** Every element with the names of its attributes, in document order. */
const structure = (html: string) =>
  elements(html).map(({ tagName, attrs }) => `${tagName} ${attrs.map(({ name }) => name).join(" ")}`);

/** What a reader or crawler sees for each localized field. */
function shownFields(html: string): Record<string, string | undefined> {
  const shown: Record<string, string | undefined> = {};
  for (const { tagName, attrs, childNodes } of elements(html)) {
    const values = Object.fromEntries(attrs.map(({ name, value }) => [name, value]));
    const key = values["data-meta-key"];
    if (!key) continue;
    const child = childNodes[0];
    shown[key] = tagName === "title"
      ? child && "value" in child ? child.value : ""
      : values[tagName === "link" ? "href" : "content"];
  }
  return shown;
}

const SCRIPT = "<script>alert(1)</script>";
const PLAIN: Titles = { ja: "ふつうの題名", en: "A plain title" };

describe("readHead", () => {
  it("finds the tags that an HTML parser finds, up to the body", () => {
    const body = '<body class="real"><meta name="in-body"></body></html>';
    const html = `<!DOCTYPE html><!-- <meta name="in-comment"> --><html lang=ja><head>
      <META Name='a>b' CONTENT="it's" content="second" data-empty data-url=/x/?a=1><meta charset = "utf-8" />
      <script>const tag = "<meta name='in-script'><body>";</script><style>/* <body> */</style>
      <title data-x="<body>">1 < 2 <body></title><noscript><meta name="in-noscript"></noscript></head >${body}`;
    const parsed = elements(html);
    const inFrontOfBody = parsed.slice(0, parsed.findIndex(({ tagName }) => tagName === "body"));

    const { tags, bodyStart } = readHead(html);
    expect(html.slice(bodyStart)).toBe(body);
    expect(tags.map(({ name, attributes }) =>
      [name, [...attributes].map(([attributeName, { value }]) => [attributeName, value])],
    )).toEqual(inFrontOfBody.map(({ tagName, attrs }) =>
      [tagName, attrs.map(({ name, value }) => [name, value])],
    ));
  });

  it.each([
    ["a value", '<html lang="ja"><meta content="1 > 0 <body>'],
    ["a tag", '<html lang="ja"><meta content='],
    ["a title", '<html lang="ja"><title>About <body>'],
    ["a comment", '<html lang="ja"><!-- <body>'],
  ])("does not guess where the body starts when the text ends inside %s", (_name, html) => {
    const { tags, bodyStart } = readHead(html);
    expect(tags.map(({ name }) => name)).toEqual(["html"]);
    expect(bodyStart).toBe(-1);
  });
});

describe("an article title stays text on the English page", () => {
  describe.each(SURFACES)("$name", ({ kind, path, get }) => {
    async function expectOnlyValuesToChange(titles: Titles) {
      const source = page(path, titles, kind);
      const response = await get(source);
      expect(response.status, JSON.stringify(titles)).toBe(200);
      const served = await response.text();

      const [html, ...others] = structure(source);
      expect(structure(served), JSON.stringify(titles)).toEqual([`${html} data-lang`, ...others]);
      const body = '<body class="page">';
      expect(served.slice(served.lastIndexOf(body))).toBe(source.slice(source.lastIndexOf(body)));
      const fields = Object.entries(headFields(path, kind === "article" ? titles : LISTING_TITLES))
        .filter(([key]) => kind === "article" || key === "title" || key === "description");
      expect(shownFields(served), JSON.stringify(titles)).toEqual({
        ...Object.fromEntries(fields.map(([key, { en }]) => [key, en])),
        canonical: `${ORIGIN}/en${path}`,
      });
    }

    it.each([
      ["a tag with a marker, two quotes and a script", `<meta data-meta-key='twitter:title' data-meta-content-en='x' content=''a'>${SCRIPT}'><body`],
      ["a tag with a marker, an end tag and a script", `<meta data-meta-key='description' data-meta-content-en='x' content=''a'></title>${SCRIPT}`],
      ["an odd number of quotes", `it's <meta data-meta-key='description' data-meta-content-en=' content='>${SCRIPT}`],
      ["the body tag", "Why <body> and <body class='x'> matter"],
      ["a second title", `</title><title data-meta-key='title' data-meta-content-en='x'>${SCRIPT}`],
      ["a canonical link", "<link data-meta-key='canonical' data-meta-content-en='//evil.example/' href=''>"],
      ["the names of the marker attributes", "How data-meta-key='og:title' data-meta-content-en='x' content='y' work"],
      ["an open comment, entities and double quotes", "<!-- \"a\" &#39; &amp; &quot; <'"],
    ])("holds %s", async (_name, title) => {
      await expectOnlyValuesToChange({ ja: title, en: title });
      await expectOnlyValuesToChange({ ...PLAIN, ja: title });
      await expectOnlyValuesToChange({ ...PLAIN, en: title });
    });

    it("holds any mix of quotes, brackets and tag names", async () => {
      const pieces = [
        "'", "'", '"', ">", "<", "=", " ", "/", "&", "x", "<!--", "-->", "<meta ", "<body", "<title ", "<link ", "</title>",
        "</head>", SCRIPT, "content=", "data-meta-key=", "'title'", "'og:title'", "'description'", "data-meta-content-en=",
      ];
      let seed = 20261225;
      const next = (limit: number) => {
        seed = (seed * 48_271) % 2_147_483_647;
        return Math.floor((seed / 2_147_483_647) * limit);
      };
      const mix = () => Array.from({ length: next(16) }, () => pieces[next(pieces.length)]).join("");
      for (let round = 0; round < 250; round += 1) await expectOnlyValuesToChange({ ja: mix(), en: mix() });
    });
  });
});
