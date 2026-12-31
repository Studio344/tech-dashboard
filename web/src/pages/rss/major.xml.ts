import type { APIRoute } from "astro";
import { ARCHIVE_BY_MONTH } from "../../lib/archive.ts";
import { canonicalArchiveSearchKey } from "../../lib/cold-archive-search-core.ts";
import { hasRealBody } from "../../lib/bodies.ts";
import { ALL_ENTRIES, GENERATED_AT, isListableEntry } from "../../lib/data.ts";
import { MAJOR_RSS_FEED } from "../../lib/feed-catalog.ts";
import { MAJOR_UPDATE_STATE } from "../../lib/major-update-data.ts";
import {
  publicMajorUpdate,
  recentMajorUpdateEvents,
} from "../../lib/major-update-public.ts";
import { createRssResponse } from "../../lib/rss.ts";
import { SITE_URL } from "../../lib/site.ts";

/**
 * A feed is a listing: only articles that the live index lists, or that a
 * monthly archive lists and that have an explainer body (the monthly pages
 * alone also list articles without one, isArchiveListableEntry). Matched by
 * URL as well as id, because an article's id can change after its event was
 * recorded.
 */
const listed = [
  ...ALL_ENTRIES,
  ...Object.values(ARCHIVE_BY_MONTH).flatMap((month) =>
    month.entries.filter((entry) => isListableEntry(entry, { hasBody: hasRealBody(entry) }))),
];
const listedIds = new Set(listed.map((entry) => entry.id));
const listedUrls = new Set(listed.map((entry) => canonicalArchiveSearchKey(entry.url)));
listedUrls.delete(null);
const isListed = (event: { id: string; url: string }): boolean =>
  listedIds.has(event.id) || listedUrls.has(canonicalArchiveSearchKey(event.url));

export const GET: APIRoute = () =>
  createRssResponse(recentMajorUpdateEvents(MAJOR_UPDATE_STATE, 100, isListed), {
    title: MAJOR_RSS_FEED.title,
    link: SITE_URL,
    description: MAJOR_RSS_FEED.description,
    lastBuildDate: MAJOR_UPDATE_STATE.index.lastObservedAt ?? GENERATED_AT,
  }, {
    itemLink: (event) => event.siteUrl,
    itemGuid: (event) => publicMajorUpdate(event).id,
    itemDate: (event) => event.observedAt,
  });
