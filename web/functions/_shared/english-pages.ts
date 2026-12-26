import { urlWithLang } from "../../src/lib/lang-url.ts";
import { coldArchiveRedirectLocation, coldArchiveRedirectResponse } from "./cold-anchor.ts";
import { entryIdRedirectLocation } from "./entry-id-redirects.ts";
import { readHead } from "./head-tags.ts";
import {
  REQUIRED_LOCALIZED_META_KEYS,
  englishHtmlResponse,
  isHtmlResponse,
  localizeGeneratedMetadataHtml,
  localizedMetadataUnavailable,
} from "./localized-metadata.ts";

export interface EnglishPageContext {
  request: Request;
  env: { ASSETS: { fetch(request: Request): Promise<Response> } };
}

/** Where to look for the end of <head>, which is 33 KB at most today. */
const HEAD_SEARCH_BYTES = 128 * 1024;
/** One character per byte, so that an index in the text is a byte offset. */
const byteText = new TextDecoder("latin1");

/**
 * Serves `/en/<path>` from the static page at `/<path>`: same body (it already
 * carries both languages), with <html lang>, title, description, social tags
 * and canonical switched to English. The robots directive is whatever the
 * static page declares, so a noindex page is noindex in both languages.
 *
 * No English files are generated: they would double a build that has to stay
 * under Cloudflare's static file limit (web/scripts/build-output-policy.mjs).
 */
export async function handleEnglishPageRequest(
  { request, env }: EnglishPageContext,
): Promise<Response> {
  if (request.method !== "GET" && request.method !== "HEAD") {
    return new Response(null, { status: 405, headers: { Allow: "GET, HEAD" } });
  }
  const response = await englishPage(request, env);
  return request.method === "HEAD" ? new Response(null, response) : response;
}

async function englishPage(
  request: Request,
  env: EnglishPageContext["env"],
): Promise<Response> {
  const baseUrl = urlWithLang(request.url, "ja");
  // The validators and ranges a client holds are for other bytes than the
  // static file's, so always read the whole file.
  const headers = new Headers(request.headers);
  for (const name of ["if-none-match", "if-modified-since", "range"]) headers.delete(name);
  // "manual": the asset server's trailing-slash redirect has to reach the
  // client as an /en/ redirect instead of being followed here.
  const response = await env.ASSETS.fetch(
    new Request(baseUrl, { headers, redirect: "manual" }),
  );

  const location = response.headers.get("location");
  if (location) {
    const target = new URL(location, baseUrl);
    return target.origin === new URL(baseUrl).origin
      ? Response.redirect(urlWithLang(target.href, "en"), response.status)
      : new Response("Not found", { status: 404 });
  }

  if (response.status === 404) {
    // Same order as /e/<id>/ (functions/e/[id].ts): the monthly archive card
    // first, then the id the article moved to.
    const archived = await coldArchiveRedirectLocation(baseUrl, env.ASSETS);
    if (archived) return coldArchiveRedirectResponse(urlWithLang(archived, "en"));
    const moved = entryIdRedirectLocation(baseUrl);
    // An id can get its page back, and a remembered 301 would then hide it.
    if (moved) {
      return new Response(null, {
        status: 301,
        headers: { Location: urlWithLang(moved, "en"), "Cache-Control": "no-store" },
      });
    }
  }

  // Feeds, images and JSON have no English variant.
  if (!isHtmlResponse(response)) {
    return response.ok ? Response.redirect(baseUrl, 302) : response;
  }

  // Only <head> changes, and decoding an 8 MB archive month would take several
  // times the 10 ms CPU limit of a free Pages Function.
  const bytes = new Uint8Array(await response.arrayBuffer());
  const { bodyStart } = readHead(byteText.decode(bytes.subarray(0, HEAD_SEARCH_BYTES)));
  const headEnd = bodyStart < 0 ? bytes.length : bodyStart;
  const localized = localizeGeneratedMetadataHtml(
    new TextDecoder().decode(bytes.subarray(0, headEnd)),
    "en",
  );
  const localizedKeys = new Set(localized.localizedKeys);
  // A page without a localized title is a bare redirect stub (low-count tags,
  // /sources/), which only exists at its own URL.
  if (!localizedKeys.has("title")) return Response.redirect(baseUrl, 302);
  const requiredKeys = localized.localizedKeys.some((key) => key.startsWith("og:"))
    ? [...REQUIRED_LOCALIZED_META_KEYS, "canonical"]
    : ["description"];
  if (requiredKeys.some((key) => !localizedKeys.has(key))) {
    return localizedMetadataUnavailable();
  }
  return englishHtmlResponse(new Blob([localized.html, bytes.subarray(headEnd)]), response);
}
