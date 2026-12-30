import { ENTRY_ID_REDIRECTS, type EntryIdRedirects } from "./entry-id-redirects.ts";

/**
 * Where /e/<id>/ goes when the article has no page of its own but is still in
 * the monthly archive (docs/08-cold-article-links.md, option C).
 *
 * The build writes one static file per first hex digit of the id
 * (web/src/lib/cold-anchor-shards.ts), holding only cold articles without a
 * page. Each value is "<YYYY-MM>#<16 hex of the archive anchor>", or only
 * "<YYYY-MM>" for an article the monthly page does not list.
 */
export type ColdAnchorShard = Readonly<Record<string, string>>;

export interface AssetFetcher {
  fetch(request: Request): Promise<Response>;
}

const ENTRY_PATH = /^\/e\/([0-9a-f]{16})\/?$/;
const SHARD_VALUE = /^(\d{4}-\d{2})(?:#([0-9a-f]{16}))?$/;

export function coldAnchorShardPath(id: string): string {
  return `/cold-anchors/${id[0]}.json`;
}

/**
 * "/archive/YYYY-MM/#archive-entry-…" for a shard value, "/archive/YYYY-MM/"
 * when it names no card, or null when it is malformed.
 */
export function coldAnchorArchivePath(value: unknown): string | null {
  const match = typeof value === "string" ? value.match(SHARD_VALUE) : null;
  if (!match) return null;
  return match[2] ? `/archive/${match[1]}/#archive-entry-${match[2]}` : `/archive/${match[1]}/`;
}

/**
 * Absolute Location on the monthly archive for a /e/<id>/ request whose page
 * is gone, or null when the article is not listed there. An id that moved is
 * looked up under its current id first, so the reader arrives in one hop.
 * The query string (e.g. ?lang=en) carries over.
 *
 * A missing shard is the normal "nothing cold yet" case. A shard that cannot
 * be read or parsed is reported and treated as no destination: the caller
 * then answers as it did before this lookup existed (301 or 404).
 */
export async function coldArchiveRedirectLocation(
  requestUrl: string,
  assets: AssetFetcher,
  redirects: EntryIdRedirects = ENTRY_ID_REDIRECTS,
): Promise<string | null> {
  const url = new URL(requestUrl);
  const requested = url.pathname.match(ENTRY_PATH)?.[1];
  if (!requested) return null;
  const id = Object.hasOwn(redirects, requested) ? redirects[requested]!.to : requested;

  const shardPath = coldAnchorShardPath(id);
  let shard: unknown;
  try {
    const response = await assets.fetch(new Request(new URL(shardPath, url.origin)));
    if (response.status === 404) return null;
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    shard = await response.json();
  } catch (error) {
    console.error(`cold-anchor: ${shardPath} is unreadable: ${error instanceof Error ? error.message : String(error)}`);
    return null;
  }
  if (typeof shard !== "object" || shard === null || Array.isArray(shard)) {
    console.error(`cold-anchor: ${shardPath} is not an object`);
    return null;
  }
  if (!Object.hasOwn(shard, id)) return null;
  const path = coldAnchorArchivePath((shard as Record<string, unknown>)[id]);
  if (!path) {
    console.error(`cold-anchor: ${shardPath} has a malformed destination for ${id}`);
    return null;
  }
  const [pathname, hash] = path.split("#");
  url.pathname = pathname!;
  url.hash = hash ?? "";
  return url.toString();
}

/**
 * Not a 301: a cold article can return to the live index and get its page
 * back, and a remembered redirect would then hide it.
 */
export function coldArchiveRedirectResponse(location: string): Response {
  return new Response(null, {
    status: 302,
    headers: { Location: location, "Cache-Control": "no-store" },
  });
}
