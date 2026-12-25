import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { collectAnthropic, parseAnthropicArticleHtml } from "../harness/collectors/anthropic.ts";

describe("parseAnthropicArticleHtml", () => {
  it("記事ページから title / publishedAt / hero summary を抽出する", () => {
    const html = `
      <html><head><meta property="og:title" content="Fallback | Anthropic"></head>
      <body>
        <h1 class="headline-1">An update on recent Claude Code quality reports</h1>
        <div>Published <!-- -->Apr 23, 2026</div>
        <p class="ArticleHero__summary">We traced recent reports of Claude Code quality issues to three separate changes. Here&#x27;s what happened.</p>
        <p class="post-text">Over the past month, we have been looking into reports from users.</p>
      </body></html>
    `;

    const parsed = parseAnthropicArticleHtml(html);

    expect(parsed.title).toBe("An update on recent Claude Code quality reports");
    expect(parsed.publishedAt).toBe("2026-04-23T00:00:00.000Z");
    expect(parsed.contentSnippet).toContain("Here's what happened.");
    expect(parsed.contentSnippet).not.toContain("Over the past month");
  });
});

describe("collectAnthropic のセクション一覧ページ除外", () => {
  type Section = "news" | "engineering";
  type Page = { title: string; preview: string };

  const post: Page = {
    title: "Piloting a speed limit on AI self-improvement",
    preview: "On November 30, we announced a small step toward a speed limit. As a pilot, we would adopt a delay.",
  };

  /** 一覧ページに pages のキー順でリンクを並べる。値が null のページは取得に失敗する。 */
  function stubSite(section: Section, pages: Record<string, Page | null>): string[] {
    const requested: string[] = [];
    vi.stubGlobal("fetch", async (url: string) => {
      requested.push(url);
      if (url === `https://www.anthropic.com/${section}`) {
        const links = Object.keys(pages).map((slug) => `<a href="/${section}/${slug}">link</a>`);
        return new Response(links.join("\n"));
      }
      const page = pages[url.slice(url.lastIndexOf("/") + 1)];
      return page
        ? new Response(`<h1>${page.title}</h1><div>Dec 21, 2026</div><p class="body">${page.preview}</p>`)
        : new Response("unavailable", { status: 503 });
    });
    return requested;
  }

  async function collectedUrls(section: Section = "news"): Promise<string[]> {
    return (await collectAnthropic({ section })).map((entry) => entry.url);
  }

  beforeEach(() => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  // 2026-11〜12 に実際に保存された 5 ページ。抜粋は先頭カードの見出しになっていた。
  it.each(["news", "engineering"] as const)("%s: 一覧ページを記事として返さず、実記事だけを残す", async (section) => {
    stubSite(section, {
      announcements: { title: "Announcements", preview: "Anthropic announces closing of initial public offering" },
      policy: { title: "Policy", preview: "Updating Claude’s constitution" },
      "piloting-a-speed-limit": post,
      safeguards: { title: "Safeguards", preview: "Expanding our safeguards on AI research" },
      security: { title: "Security", preview: "Joint statement on transition to post-quantum cryptography" },
      features: { title: "Features", preview: "The Situation Report" },
    });

    expect(await collectedUrls(section)).toEqual([
      `https://www.anthropic.com/${section}/piloting-a-speed-limit`,
    ]);
  });

  it("先頭カードの見出しが文の形でも、1 語 slug の一覧ページを除外する", async () => {
    stubSite("news", { policy: { title: "Policy", preview: "Who decides the rules for AI?" } });

    expect(await collectedUrls()).toEqual([]);
  });

  it("取得に失敗した 1 語 slug のページを、slug だけの記事として返さない", async () => {
    stubSite("news", { policy: null });

    expect(await collectedUrls()).toEqual([]);
  });

  it("複数語 slug でも、抜粋が見出しだけの一覧ページを除外する", async () => {
    stubSite("news", {
      "economic-research": { title: "Economic Research", preview: "Introducing Claude Fable 5.1" },
    });

    expect(await collectedUrls()).toEqual([]);
  });

  it("タイトルが複数語 slug と同じ実記事は残す", async () => {
    stubSite("news", {
      "introducing-claude-tag": {
        title: "Introducing Claude Tag",
        preview: "Claude Tag is a new way for teams to work with Claude.",
      },
    });

    expect(await collectedUrls()).toEqual(["https://www.anthropic.com/news/introducing-claude-tag"]);
  });

  it("1 語 slug でも、固有のタイトルを持つ実記事は残す", async () => {
    stubSite("news", {
      artifacts: { title: "Artifacts are now generally available", preview: "Artifacts for every plan" },
    });

    expect(await collectedUrls()).toEqual(["https://www.anthropic.com/news/artifacts"]);
  });

  it("取得に失敗した複数語 slug の記事は、従来どおり slug 由来の内容で残す", async () => {
    stubSite("news", { "introducing-claude-tag": null });

    expect(await collectAnthropic({ section: "news" })).toEqual([
      expect.objectContaining({
        url: "https://www.anthropic.com/news/introducing-claude-tag",
        title: "Introducing Claude Tag",
        contentSnippet: "Introducing Claude Tag",
      }),
    ]);
  });

  it("除外で空いた枠を後続の記事で埋めない (生成対象を増やさない)", async () => {
    const requested = stubSite("news", {
      policy: { title: "Policy", preview: "Updating Claude’s constitution" },
      "post-one": post,
      "post-two": post,
      "post-three": post,
      "post-four": post,
      "post-five": post,
      "post-six": post,
    });

    expect(await collectedUrls()).toHaveLength(5);
    expect(requested).not.toContain("https://www.anthropic.com/news/post-six");
  });

  it("除外したページの URL を実行ログに残す", async () => {
    stubSite("news", { policy: { title: "Policy", preview: "Updating Claude’s constitution" } });

    await collectedUrls();

    expect(console.warn).toHaveBeenCalledWith(
      expect.stringContaining("https://www.anthropic.com/news/policy"),
    );
  });
});
