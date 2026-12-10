import { describe, expect, it } from "vitest";
import { normalize } from "../harness/pipeline/normalize.ts";
import type { RawEntry, SourceDefinition } from "../harness/types.ts";
import {
  isLowQualityImageSrc,
  lowQualityImageReason,
  withoutLowQualityImage,
} from "../web/src/lib/image-quality.ts";

describe("lowQualityImageReason", () => {
  it.each([
    // GitHub release feeds (media:thumbnail) — 286 entries measured 2026-12-10.
    ["https://avatars.githubusercontent.com/in/15368?s=60&v=4", "avatar"],
    ["https://avatars.githubusercontent.com/u/225919603?s=60&v=4", "avatar"],
    ["https://avatars0.githubusercontent.com/u/1?v=4", "avatar"],
    ["https://secure.gravatar.com/avatar/abc?s=60", "avatar"],
    // arXiv abstract og:image.
    ["https://arxiv.org/static/browse/0.3.4/images/arxiv-logo-fb.png", "site-logo"],
    // GitHub changelog / blog reused banners.
    ["https://blog.github.com/changelog-social/improvements.jpg", "generic-banner"],
    ["https://blog.github.com/changelog-social/deprecations.jpg", "generic-banner"],
    ["https://github.blog/wp-content/themes/github-2021-child/dist/img/social-v3-new-releases.jpg", "generic-banner"],
    ["https://github.blog/wp-content/uploads/2026/01/generic-github-copilot-logo-stripe.png", "generic-banner"],
    ["https://github.blog/wp-content/uploads/2026/01/generic-copilot-flying-invertocat-logo-github.png?fit=1920%2C1080", "generic-banner"],
    // Site default cards.
    ["https://ptht05hbb1ssoooe.public.blob.vercel-storage.com/assets/og/opengraph-default.png", "generic-banner"],
  ])("treats %s as %s", (src, reason) => {
    expect(lowQualityImageReason(src)).toBe(reason);
    expect(isLowQualityImageSrc(src)).toBe(true);
  });

  it.each([
    // Per-article content images on the same hosts must survive.
    "https://github.blog/wp-content/uploads/2026/06/MSFTBuild_Blog_Header_01.jpg",
    "https://github.blog/wp-content/uploads/2026/11/social-image.jpeg",
    "https://blog.github.com/media/changelog/github-copilot-in-visual-studio-code-november-2026-releases/social.jpg",
    "https://blog.github.com/wp-content/uploads/2025/08/wallpaper-generic-.png",
    // Repository social cards are the B2 replacement and must be kept.
    "https://opengraph.githubassets.com/1/ollama/ollama",
    "https://repository-images.githubusercontent.com/123/abc",
    // arXiv HTML figures are content.
    "https://arxiv.org/html/2501.00001v1/x1.png",
    // Other hosts, including ones with an `s=` query that is not an avatar size.
    "https://i.ytimg.com/vi/sof3vW4mHTs/hqdefault.jpg",
    "https://qiita-user-contents.imgix.net/x.png?ixlib=rb-4.1.1&s=0d8c58ce50cd31fd6e60ee7b8069159e",
    "https://www.anthropic.com/api/opengraph-illustration?name=Hand%20Quill&backgroundColor=heather",
    "https://cdn.arstechnica.net/wp-content/uploads/2025/09/microsoft-logo-1024x648.jpg",
    // Not a URL: this is not a validator, so it does not claim a reason.
    "not a url",
    "",
  ])("keeps %s", (src) => {
    expect(lowQualityImageReason(src)).toBeNull();
  });
});

describe("withoutLowQualityImage (display guard for stored entries)", () => {
  const image = (src: string) => ({ src, origSrc: src, alt: "", width: 0, height: 0, source: "media" as const });

  it("drops a placeholder image and keeps every other field", () => {
    const entry = { id: "a", title: "t", image: image("https://avatars.githubusercontent.com/in/15368?s=60&v=4") };
    const out = withoutLowQualityImage(entry);
    expect(out).toEqual({ id: "a", title: "t" });
    expect("image" in out).toBe(false);
    // The input is not mutated (data.ts maps the imported JSON).
    expect(entry.image).toBeDefined();
  });

  it("returns the same object for content images and imageless entries", () => {
    const withContent = { id: "b", image: image("https://github.blog/wp-content/uploads/2026/06/MSFTBuild_Blog_Header_01.jpg") };
    const withoutImage = { id: "c" };
    expect(withoutLowQualityImage(withContent)).toBe(withContent);
    expect(withoutLowQualityImage(withoutImage)).toBe(withoutImage);
  });
});

describe("normalize drops placeholder feed thumbnails at ingestion", () => {
  const source: SourceDefinition = {
    id: "ollama-releases",
    displayName: "Ollama Releases",
    category: "local-llm",
    sourceType: "release",
    defaultLang: "en",
    autoTags: ["ollama"],
    feedUrl: "https://github.com/ollama/ollama/releases.atom",
    collect: async () => [],
    tier: 1,
  };
  const raw = (mediaThumbnail: string): RawEntry => ({
    externalId: "v1",
    url: "https://github.com/ollama/ollama/releases/tag/v0.30.1",
    title: "v0.30.1",
    contentSnippet: "Release note",
    publishedAt: "2026-12-01T00:00:00.000Z",
    mediaThumbnail,
  });

  it("stores no image for a GitHub avatar thumbnail", () => {
    const entry = normalize(raw("https://avatars.githubusercontent.com/u/151674099?s=60&v=4"), source, "2026-12-01T01:00:00.000Z");
    expect(entry.image).toBeUndefined();
  });

  it("keeps a content thumbnail", () => {
    const src = "https://code.visualstudio.com/assets/updates/1_107/release-highlights.webp";
    const entry = normalize(raw(src), source, "2026-12-01T01:00:00.000Z");
    expect(entry.image?.src).toBe(src);
    expect(entry.image?.source).toBe("media");
  });
});
