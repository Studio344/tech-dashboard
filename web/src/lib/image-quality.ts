/**
 * image-quality.ts — decides whether a stored thumbnail is a real content
 * image or a placeholder that should render as "no image".
 *
 * Why: the article hero is a 320px-tall frame. GitHub release feeds attach the
 * publisher's 60px avatar as media:thumbnail, arXiv abstract pages expose the
 * site logo as og:image, and the GitHub blog/changelog reuses a handful of
 * per-category banners. Stretched into the hero these read as blurry or
 * meaningless art, and the card fallback artwork is the better result.
 *
 * The rules are deliberately conservative: each matches a specific host plus a
 * path/asset shape that is never per-article content. Anything not listed is
 * kept. Shared by the collector (harness/pipeline/normalize.ts), the Publisher
 * og:image lane (worker/src/og-image.ts) and the web loaders (data.ts,
 * archive.ts), so stored data and the rendered site cannot disagree.
 *
 * Imports no data artifact and no Node API so both the harness (tsx) and the
 * self-contained web build (R-005) can use it.
 */

export type LowQualityImageReason = "avatar" | "site-logo" | "generic-banner";

/** Hosts that only ever serve account avatars / identicons. */
const AVATAR_HOST_RE = /^(?:avatars\d*\.githubusercontent\.com|(?:www\.|secure\.|[0-9]\.)?gravatar\.com)$/i;

const GITHUB_BLOG_HOST_RE = /^(?:github\.blog|blog\.github\.com)$/i;

function fileName(pathname: string): string {
  return pathname.split("/").at(-1) ?? "";
}

/**
 * Returns why `src` is a placeholder rather than content, or null when the
 * image should be kept. Unparseable URLs return null: this classifier only
 * removes known placeholders, it is not a URL validator.
 */
export function lowQualityImageReason(src: string): LowQualityImageReason | null {
  let url: URL;
  try {
    url = new URL(src);
  } catch {
    return null;
  }
  const host = url.hostname.toLowerCase();
  const path = url.pathname;

  // GitHub / Gravatar account avatars (GitHub release feeds ship `?s=60`).
  if (AVATAR_HOST_RE.test(host)) return "avatar";

  // arXiv abstract pages: og:image is the site logo
  // (https://arxiv.org/static/browse/0.3.4/images/arxiv-logo-fb.png).
  if ((host === "arxiv.org" || host.endsWith(".arxiv.org")) && /\/static\/browse\/.*\/arxiv-logo[^/]*$/i.test(path)) {
    return "site-logo";
  }

  if (GITHUB_BLOG_HOST_RE.test(host)) {
    // Changelog category cards: /changelog-social/{improvements,new-releases,deprecations,...}.jpg
    if (path.startsWith("/changelog-social/")) return "generic-banner";
    // Theme default social images: /wp-content/themes/<theme>/dist/img/social-v3-*.jpg
    if (path.startsWith("/wp-content/themes/")) return "generic-banner";
    // Reused brand art uploads, named generic-*.png by the blog itself.
    if (path.startsWith("/wp-content/uploads/") && /^generic-/i.test(fileName(path))) return "generic-banner";
  }

  // Site-wide default cards that a page falls back to when it has no art.
  if (/^(?:og|opengraph)[-_]default\.(?:png|jpe?g|webp)$/i.test(fileName(path))) return "generic-banner";

  return null;
}

export function isLowQualityImageSrc(src: string): boolean {
  return lowQualityImageReason(src) !== null;
}

/**
 * Returns the entry without its `image` when the stored image is a known
 * placeholder; otherwise returns the same object. Used at load time so the
 * existing corpus renders correctly before the Publisher rewrites it.
 */
export function withoutLowQualityImage<T extends { image?: { src: string } }>(entry: T): T {
  const src = entry.image?.src;
  if (typeof src !== "string" || !isLowQualityImageSrc(src)) return entry;
  const { image: _dropped, ...rest } = entry;
  return rest as T;
}
