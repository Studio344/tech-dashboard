import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  COVER_PATTERN_COUNT,
  cardSpan,
  coverPattern,
  dayNumeral,
  hasHeroPhoto,
  hasUsablePhoto,
  isLeadPhoto,
} from "../web/src/lib/hybrid-design.ts";

describe("coverPattern", () => {
  it("is deterministic for the same entry id", () => {
    expect(coverPattern("entry-abc")).toBe(coverPattern("entry-abc"));
  });

  it("stays in range and uses every pattern over a realistic id set", () => {
    const seen = new Set<number>();
    for (let i = 0; i < 200; i += 1) {
      const p = coverPattern(`source-${i}-2026-12-09`);
      expect(p).toBeGreaterThanOrEqual(0);
      expect(p).toBeLessThan(COVER_PATTERN_COUNT);
      seen.add(p);
    }
    expect(seen.size).toBe(COVER_PATTERN_COUNT);
  });

  it("handles the empty id and non-ASCII ids", () => {
    expect(coverPattern("")).toBeLessThan(COVER_PATTERN_COUNT);
    expect(coverPattern("記事-🚀")).toBeLessThan(COVER_PATTERN_COUNT);
  });
});

describe("hasUsablePhoto (B1 only)", () => {
  it("is false without an image or with an empty src", () => {
    expect(hasUsablePhoto({})).toBe(false);
    expect(hasUsablePhoto({ image: {} })).toBe(false);
    expect(hasUsablePhoto({ image: { src: "  " } })).toBe(false);
  });

  it("is false for B1 placeholders", () => {
    expect(hasUsablePhoto({ image: { src: "https://avatars.githubusercontent.com/u/1?s=60" } })).toBe(false);
    expect(
      hasUsablePhoto({ image: { src: "https://arxiv.org/static/browse/0.3.4/images/arxiv-logo-fb.png" } }),
    ).toBe(false);
  });

  it("is true for content images, including title-baked Qiita cards", () => {
    expect(hasUsablePhoto({ image: { src: "https://example.com/hero.jpg" } })).toBe(true);
    expect(
      hasUsablePhoto({ image: { src: "https://qiita-user-contents.imgix.net/https%3A%2F%2Fcdn.qiita.com%2Fog.png?s=abc" } }),
    ).toBe(true);
  });
});

describe("hasHeroPhoto (shown large, with the title over it)", () => {
  it("rejects cards with the article's title in the picture", () => {
    for (const src of [
      "https://qiita-user-contents.imgix.net/https%3A%2F%2Fcdn.qiita.com%2Fog.png?s=abc",
      "https://opengraph.githubassets.com/abc/owner/repo/releases/tag/v1",
      "https://res.cloudinary.com/zenn/image/upload/s--a--/c_fit/og.png",
      "https://static.zenn.studio/images/logo.png",
    ]) expect(hasHeroPhoto({ image: { src } }), src).toBe(false);
  });

  it("rejects animations, diagrams and the 480px video still", () => {
    for (const src of [
      "https://github.blog/wp-content/uploads/demo.gif?w=600",
      "https://blog.example.com/posts/stack.svg",
      "https://i.ytimg.com/vi/abc/hqdefault.jpg",
    ]) expect(hasHeroPhoto({ image: { src } }), src).toBe(false);
  });

  it("accepts other pictures, also from a host shared with such cards", () => {
    expect(hasHeroPhoto({ image: { src: "https://example.com/hero.jpg" } })).toBe(true);
    expect(hasHeroPhoto({ image: { src: "https://res.cloudinary.com/other/image/upload/a.jpg" } })).toBe(true);
  });

  it("rejects placeholders, missing images and broken addresses", () => {
    expect(hasHeroPhoto({})).toBe(false);
    expect(hasHeroPhoto({ image: { src: "not a url" } })).toBe(false);
    expect(hasHeroPhoto({ image: { src: "https://avatars.githubusercontent.com/u/1?s=60" } })).toBe(false);
  });
});

describe("isLeadPhoto", () => {
  it("rejects title-baked Qiita cards that B1 keeps", () => {
    expect(
      isLeadPhoto({ image: { src: "https://qiita-user-contents.imgix.net/https%3A%2F%2Fcdn.qiita.com%2Fog.png?s=abc" } }),
    ).toBe(false);
  });

  it("accepts other B1-passing photos and rejects what B1 rejects", () => {
    expect(isLeadPhoto({ image: { src: "https://example.com/hero.jpg" } })).toBe(true);
    expect(isLeadPhoto({ image: { src: "https://avatars.githubusercontent.com/u/1?s=60" } })).toBe(false);
    expect(isLeadPhoto({})).toBe(false);
  });

  it("rejects an unparseable src instead of throwing", () => {
    expect(isLeadPhoto({ image: { src: "not a url" } })).toBe(false);
  });
});

describe("cardSpan", () => {
  it("widens only importance-3 cards", () => {
    expect(cardSpan(1)).toBe(1);
    expect(cardSpan(2)).toBe(1);
    expect(cardSpan(3)).toBe(2);
  });
});

// Home LCP (measured 2026-12-26): on phones the lead photo is a small thumb and
// the lead text is the LCP element, so the photo must not be fetched at high
// priority next to the render-blocking stylesheets; above 720px it is the LCP
// element and is preloaded from the head.
describe("home lead photo priority", () => {
  const page = readFileSync(new URL("../web/src/pages/index.astro", import.meta.url), "utf8");

  it("preloads the lead photo at high priority only where it is the large half of the lead", () => {
    expect(page).toContain(
      '<link rel="preload" as="image" href={feat.image!.src} fetchpriority="high" media="(min-width: 721px)" />',
    );
    expect(page).toMatch(/\{feat && isLeadPhoto\(feat\) && \(\s*<link rel="preload"/);
  });

  it("keeps the lead <img> eager and without its own fetch priority", () => {
    const img = page.match(/<img\s+src=\{featImg\}[^>]*\/>/)?.[0] ?? "";
    expect(img).toContain('loading="eager"');
    expect(img).not.toContain("fetchpriority");
  });

  // 2026-12-29: putting fetchpriority="high" on the lead <img> was weighed and
  // not done. Above 720px the head preload already requests the photo at high
  // priority and the <img> takes that response, so the attribute adds nothing
  // there; an attribute cannot be limited by a media query, so at 720px and
  // below it would only raise the 100px thumb above the stylesheets.
  it("requests exactly one image at high priority on the home page: the conditional preload", () => {
    const markup = page.replace(/\{\/\*[\s\S]*?\*\/\}/g, "");
    expect(markup.match(/fetchpriority/g)).toHaveLength(1);
    expect(markup.match(/rel="preload"/g)).toHaveLength(1);
    const preload = markup.match(/<link rel="preload"[^>]*\/>/)?.[0] ?? "";
    expect(preload).toContain('fetchpriority="high"');
    expect(preload).toContain('media="(min-width: 721px)"');
  });

  it("preloads the URL the lead <img> uses, so the preloaded response is the one displayed", () => {
    // Different URLs would download the photo twice above 720px.
    expect(page).toContain('href={feat.image!.src} fetchpriority="high"');
    expect(page).toContain('const featImg = featPhoto ? feat.image!.src : "";');
    expect(page).toMatch(/<img\s+src=\{featImg\}/);
    expect(page).toContain("const featPhoto = isLeadPhoto(feat);");
  });
});

describe("dayNumeral", () => {
  it("returns the zero-padded day of a JST day key", () => {
    expect(dayNumeral("2026-12-09")).toBe("09");
    expect(dayNumeral("2026-12-31")).toBe("31");
  });

  it("throws on a key in another format", () => {
    expect(() => dayNumeral("Dec 9")).toThrow(/YYYY-MM-DD/);
    expect(() => dayNumeral("")).toThrow();
  });
});
