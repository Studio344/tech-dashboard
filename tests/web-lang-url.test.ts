/**
 * tests/web-lang-url.test.ts
 *
 * web/src/lib/lang-url.ts のピュア関数のユニットテスト。
 * 言語別URL契約 (`/en/` path、旧 `?lang=`) の解決順序とURL構築を検証する。
 */
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";

import {
  basePathname,
  hrefWithLang,
  resolveLangFromUrl,
  urlWithLang,
} from "../web/src/lib/lang-url.ts";

const RESOLUTION_CASES: Array<{
  name: string;
  pathname: string;
  search: string;
  stored: string | null;
  lang: "ja" | "en";
  fromUrl: boolean;
}> = [
  { name: "/en/ path over a stored ja", pathname: "/en/status/", search: "", stored: "ja", lang: "en", fromUrl: true },
  { name: "bare /en", pathname: "/en", search: "", stored: null, lang: "en", fromUrl: true },
  { name: "/en/ path over ?lang=ja", pathname: "/en/", search: "?lang=ja", stored: null, lang: "en", fromUrl: true },
  { name: "a path that only starts with the letters en", pathname: "/entries/", search: "", stored: null, lang: "ja", fromUrl: false },
  { name: "legacy ?lang=en over a stored ja", pathname: "/", search: "?lang=en", stored: "ja", lang: "en", fromUrl: true },
  { name: "?lang=ja over a stored en", pathname: "/", search: "?lang=ja", stored: "en", lang: "ja", fromUrl: true },
  { name: "stored preference without a URL language", pathname: "/", search: "?q=copilot", stored: "en", lang: "en", fromUrl: false },
  { name: "ja default", pathname: "/", search: "", stored: null, lang: "ja", fromUrl: false },
  { name: "unrecognized ?lang falls back to storage", pathname: "/", search: "?lang=fr", stored: "en", lang: "en", fromUrl: false },
  { name: "unrecognized stored value", pathname: "/", search: "", stored: "xx", lang: "ja", fromUrl: false },
];

describe("resolveLangFromUrl", () => {
  it.each(RESOLUTION_CASES)("$name", ({ pathname, search, stored, lang, fromUrl }) => {
    expect(resolveLangFromUrl(pathname, search, stored)).toEqual({ lang, fromUrl });
  });
});

describe("Portal pre-paint script", () => {
  const portal = readFileSync(
    new URL("../web/src/layouts/Portal.astro", import.meta.url),
    "utf8",
  );
  const start = portal.indexOf("// Pre-paint: apply saved language");
  const script = portal.slice(start, portal.indexOf("</script>", start));

  function runPrePaint(pathname: string, search: string, stored: string | null) {
    const attributes: Record<string, string> = {};
    const element = (tagName: string) => {
      const own: Record<string, string> = {
        "data-meta-content-ja": "ja-value",
        "data-meta-content-en": "en-value",
      };
      return {
        tagName,
        textContent: "",
        own,
        getAttribute: (name: string) => own[name] ?? null,
        setAttribute: (name: string, value: string) => { own[name] = value; },
      };
    };
    const title = element("TITLE");
    const canonical = element("LINK");
    const meta = element("META");
    runInNewContext(script, {
      URLSearchParams,
      window: { location: { pathname, search } },
      localStorage: { getItem: () => stored, setItem: () => {} },
      document: {
        documentElement: {
          setAttribute: (name: string, value: string) => { attributes[name] = value; },
        },
        querySelectorAll: () => [title, canonical, meta],
        // Other head scripts may listen for early input; none is sent here.
        addEventListener: () => {},
        removeEventListener: () => {},
      },
    });
    return { attributes, title, canonical, meta };
  }

  it.each(RESOLUTION_CASES)("resolves like the shared helper: $name", (testCase) => {
    const result = runPrePaint(testCase.pathname, testCase.search, testCase.stored);
    expect(result.attributes).toEqual({ "data-lang": testCase.lang, lang: testCase.lang });
    expect(result.title.textContent).toBe(`${testCase.lang}-value`);
    expect(result.canonical.own.href).toBe(`${testCase.lang}-value`);
    expect(result.canonical.own.content).toBeUndefined();
    expect(result.meta.own.content).toBe(`${testCase.lang}-value`);
  });
});

describe("basePathname", () => {
  it.each([
    ["/en/status/", "/status/"],
    ["/en/", "/"],
    ["/en", "/"],
    ["/status/", "/status/"],
    ["/entries/", "/entries/"],
    ["/en/en/x/", "/en/x/"],
  ])("%s -> %s", (pathname, expected) => {
    expect(basePathname(pathname)).toBe(expected);
  });
});

describe("hrefWithLang", () => {
  it("moves the page under /en/ while preserving query params and hash", () => {
    expect(hrefWithLang("https://example.com/e/abc/?q=copilot#reactions", "en")).toBe(
      "/en/e/abc/?q=copilot#reactions",
    );
    expect(hrefWithLang("https://example.com/", "en")).toBe("/en/");
  });

  it("turns a legacy ?lang=en URL into the /en/ URL, keeping other params", () => {
    expect(hrefWithLang("https://example.com/search/?q=copilot&lang=en", "en")).toBe(
      "/en/search/?q=copilot",
    );
  });

  it("returns to the root path for ja from either English form", () => {
    expect(hrefWithLang("https://example.com/en/search?q=copilot", "ja")).toBe("/search?q=copilot");
    expect(hrefWithLang("https://example.com/search?lang=en&q=copilot", "ja")).toBe("/search?q=copilot");
    expect(hrefWithLang("https://example.com/en", "ja")).toBe("/");
  });

  it("is idempotent in both languages", () => {
    for (const lang of ["ja", "en"] as const) {
      const once = hrefWithLang("https://example.com/c/copilot/?tag=agent", lang);
      expect(hrefWithLang(`https://example.com${once}`, lang)).toBe(once);
    }
  });

  it("leaves an existing Japanese URL byte-for-byte unchanged", () => {
    expect(hrefWithLang("https://example.com/archive/2026-05/", "ja")).toBe("/archive/2026-05/");
    expect(hrefWithLang("https://example.com/search/?q=a%20b", "ja")).toBe("/search/?q=a%20b");
  });
});

describe("urlWithLang", () => {
  it("builds the absolute URL of each language version", () => {
    const canonical = "https://techdb.studio344.net/e/abc123/";
    expect(urlWithLang(canonical, "en")).toBe("https://techdb.studio344.net/en/e/abc123/");
    expect(urlWithLang(canonical, "ja")).toBe(canonical);
    expect(urlWithLang("https://techdb.studio344.net/t/%E3%82%A8/", "en")).toBe(
      "https://techdb.studio344.net/en/t/%E3%82%A8/",
    );
  });
});
