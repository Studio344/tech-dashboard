import type { APIRoute } from "astro";
import { ARCHIVE_WARM_ENTRIES } from "../../../lib/archive.ts";
import { DETAIL_PAGE_ENTRIES } from "../../../lib/data.ts";
import { collectAddressableDetailEntries } from "../../../lib/detail-addressability.ts";
import { entryShareArt } from "../../../lib/entry-art.ts";

export const prerender = true;

/**
 * SVG sources of the pictures of shared links: one per drawing that an article
 * page uses. They are not published; the build replaces each with a PNG of the
 * same name (web/scripts/share-art.mjs).
 */
export function getStaticPaths() {
  const sources = new Map(
    collectAddressableDetailEntries(DETAIL_PAGE_ENTRIES, ARCHIVE_WARM_ENTRIES)
      .map((entry) => entryShareArt(entry))
      .map(({ key, svg }) => [key, svg] as const),
  );
  return [...sources].map(([key, svg]) => ({ params: { key }, props: { svg } }));
}

export const GET: APIRoute<{ svg: string }> = ({ props }) =>
  new Response(props.svg, { headers: { "content-type": "image/svg+xml" } });
