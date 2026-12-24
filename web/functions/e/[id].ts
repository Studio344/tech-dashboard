import { entryIdRedirectLocation } from "../_shared/entry-id-redirects.ts";
import { handleLocalizedMetadataRequest } from "../_shared/localized-metadata.ts";

interface PagesContext {
  request: Request;
  next(): Promise<Response>;
}

/**
 * An id that moved (backlog 17) redirects only when its own page is gone, so
 * a built /e/<id>/ is never shadowed and a stale mapping cannot loop.
 */
export async function onRequestGet(context: PagesContext): Promise<Response> {
  const response = await handleLocalizedMetadataRequest(context);
  if (response.status !== 404) return response;
  const location = entryIdRedirectLocation(context.request.url);
  return location ? Response.redirect(location, 301) : response;
}
