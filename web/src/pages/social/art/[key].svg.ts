import type { APIRoute } from "astro";
import { ARCHIVE_WARM_ENTRIES } from "../../../lib/archive.ts";
import { DETAIL_PAGE_ENTRIES } from "../../../lib/data.ts";
import { collectAddressableDetailEntries } from "../../../lib/detail-addressability.ts";
import { shareArtOf } from "../../../lib/entry-art.ts";

export const prerender = true;

/**
 * SVG sources of the pictures of shared links: one per drawing that an article
 * page can name. They are not published; the build replaces each with a PNG of
 * the same name (web/scripts/share-art.mjs).
 */
export function getStaticPaths() {
  return shareArtOf(collectAddressableDetailEntries(DETAIL_PAGE_ENTRIES, ARCHIVE_WARM_ENTRIES))
    .map(({ key, svg }) => ({ params: { key }, props: { svg } }));
}

export const GET: APIRoute<{ svg: string }> = ({ props }) =>
  new Response(props.svg, { headers: { "content-type": "image/svg+xml" } });
