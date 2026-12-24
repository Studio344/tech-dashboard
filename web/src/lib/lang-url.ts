/**
 * web/src/lib/lang-url.ts
 *
 * URL contract for the JA/EN interface.
 *
 * Every page has one URL per language: Japanese at its root path (`/e/abc/`),
 * English at the same path under `/en/` (`/en/e/abc/`). English pages are not
 * generated as files; the Pages Function in web/functions/en/ serves the same
 * static page with an English head (README, 共有・discovery metadata).
 *
 * `?lang=en` is the older form of the English URL. It is still read, so links
 * shared before `/en/` existed keep working, but it is never written: the
 * address bar, share links and metadata all use the `/en/` form. Every other
 * query parameter (search query, tag filter, etc.) and the hash are preserved.
 *
 * Pages Functions import this module too, so it must stay free of data and
 * Astro imports. Portal.astro's pre-paint script cannot import it and repeats
 * resolveLangFromUrl() inline; tests/web-lang-url.test.ts runs both against
 * the same cases.
 */

export type SiteLang = "ja" | "en";

const DEFAULT_LANG: SiteLang = "ja";
const LANG_PARAM = "lang";
const ENGLISH_PREFIX = "/en";
const ENGLISH_PREFIX_RE = /^\/en(?=\/|$)/;

function isSiteLang(value: string | null | undefined): value is SiteLang {
  return value === "ja" || value === "en";
}

/** The language-neutral (Japanese) path of a page: `/en/status/` → `/status/`. */
export function basePathname(pathname: string): string {
  return pathname.replace(ENGLISH_PREFIX_RE, "") || "/";
}

export interface ResolvedLang {
  /** The language that should render for this request. */
  lang: SiteLang;
  /** True when the URL itself (path or query) determined `lang`. */
  fromUrl: boolean;
}

/**
 * Resolve which language should render.
 *
 * Priority: `/en/` path > explicit `?lang=` query value > stored preference
 * (local persistence across pages) > "ja" default. An unrecognized `lang`
 * value is ignored, not treated as an error, so malformed or unrelated query
 * strings degrade safely.
 */
export function resolveLangFromUrl(
  pathname: string,
  search: string,
  storedLang: string | null | undefined,
): ResolvedLang {
  if (ENGLISH_PREFIX_RE.test(pathname)) return { lang: "en", fromUrl: true };
  const urlLang = new URLSearchParams(search).get(LANG_PARAM);
  if (isSiteLang(urlLang)) return { lang: urlLang, fromUrl: true };
  if (isSiteLang(storedLang)) return { lang: storedLang, fromUrl: false };
  return { lang: DEFAULT_LANG, fromUrl: false };
}

/**
 * The absolute URL of the same page in `lang`: moves the path in or out of
 * `/en/` and drops any legacy `lang` parameter.
 */
export function urlWithLang(href: string, lang: SiteLang): string {
  const url = new URL(href);
  const base = basePathname(url.pathname);
  url.pathname = lang === "en" ? `${ENGLISH_PREFIX}${base}` : base;
  if (url.searchParams.has(LANG_PARAM)) url.searchParams.delete(LANG_PARAM);
  return url.toString();
}

/** Root-relative form of urlWithLang(), for history.replaceState(). */
export function hrefWithLang(href: string, lang: SiteLang): string {
  const url = new URL(urlWithLang(href, lang));
  return `${url.pathname}${url.search}${url.hash}`;
}
