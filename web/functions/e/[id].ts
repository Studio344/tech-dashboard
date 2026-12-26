import {
  coldArchiveRedirectLocation,
  coldArchiveRedirectResponse,
  type AssetFetcher,
} from "../_shared/cold-anchor.ts";
import { entryIdRedirectLocation } from "../_shared/entry-id-redirects.ts";
import { handleLocalizedMetadataRequest } from "../_shared/localized-metadata.ts";

interface PagesContext {
  request: Request;
  next(): Promise<Response>;
  /** Absent in unit tests that call the handler without Pages bindings. */
  env?: { ASSETS?: AssetFetcher };
}

/**
 * A request whose own page is gone, in order (docs/08-cold-article-links.md):
 *
 * 1. A cold article still listed on a monthly archive page goes to its card
 *    there with a 302. An id that moved (backlog 17) is looked up under its
 *    current id, so this is one hop.
 * 2. Otherwise an id that moved goes to its current id with a 301.
 * 3. Otherwise the 404 stands.
 *
 * A built /e/<id>/ is never shadowed, so a stale mapping cannot loop. Browsers
 * must not remember either redirect: an id can get its page back after the id
 * it moved to has lost its own, and a remembered redirect would then loop or
 * hide the page.
 */
async function withoutOwnPage(context: PagesContext, response: Response): Promise<Response> {
  if (response.status !== 404) return response;
  const assets = context.env?.ASSETS;
  if (assets) {
    const archived = await coldArchiveRedirectLocation(context.request.url, assets);
    if (archived) return coldArchiveRedirectResponse(archived);
  }
  const location = entryIdRedirectLocation(context.request.url);
  return location
    ? new Response(null, { status: 301, headers: { Location: location, "Cache-Control": "no-store" } })
    : response;
}

export async function onRequestGet(context: PagesContext): Promise<Response> {
  return withoutOwnPage(context, await handleLocalizedMetadataRequest(context));
}

/**
 * onRequestGet does not run for HEAD, so link checkers used to get the static
 * 404 for an id that GET redirects. Same status and Location as GET, no body.
 */
export async function onRequestHead(context: PagesContext): Promise<Response> {
  const response = await withoutOwnPage(context, await context.next());
  return new Response(null, response);
}
