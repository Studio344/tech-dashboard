import { describe, expect, it } from "vitest";
import type { NormalizedEntry } from "../harness/types.ts";
import {
  ARTICLE_EXCERPT_MAX_CHARS,
  THIN_EXCERPT_CHARS,
  capExcerpt,
  enrichThinExcerpts,
  extractArticleText,
  fetchArticleExcerpt,
  isThinExcerptCandidate,
} from "../worker/src/article-excerpt.ts";

const PARA = "この段落は本文抽出テスト用の十分に長い日本語の文章で、メニューやラベルではなく記事本文として扱われるべきものです。";

const PROSE = `<p>${PARA}</p>`.repeat(4);

function page(bodyInner: string, head = ""): string {
  return `<!doctype html><html><head><title>t</title>${head}</head><body>${bodyInner}</body></html>`;
}

function entry(overrides: Partial<NormalizedEntry>): NormalizedEntry {
  return {
    id: "id-1",
    source: "qiita-claude",
    sourceType: "community",
    url: "https://example.com/a",
    title: "t",
    titleJa: "",
    titleEn: "t",
    summaryJa: "",
    summaryEn: "",
    lang: "ja",
    publishedAt: "2026-09-01T00:00:00.000Z",
    collectedAt: "2026-09-01T01:00:00.000Z",
    tags: [],
    category: "claude",
    importance: 1,
    ...overrides,
  };
}

function htmlResponse(body: string, init: { status?: number; type?: string } = {}): Response {
  return new Response(body, {
    status: init.status ?? 200,
    headers: { "content-type": init.type ?? "text/html; charset=utf-8" },
  });
}

describe("extractArticleText", () => {
  it("prefers <article> prose and drops nav/footer/script boilerplate", () => {
    const html = page(
      `<nav><a href="/">ホーム</a><a href="/about">このサイトについて</a></nav>
       <article><h1>見出し</h1>${PROSE}<script>var x = "${PARA}";</script></article>
       <footer><p>${PARA} フッターの長い定型文です。</p></footer>`,
    );
    const text = extractArticleText(html);
    expect(text).toContain(PARA);
    expect(text).not.toContain("ホーム");
    expect(text).not.toContain("フッター");
    expect(text).not.toContain("var x");
  });

  it("falls back to <main> then <body> when there is no <article>", () => {
    const html = page(`<main><div>${PROSE}</div></main>`);
    expect(extractArticleText(html)).toContain(PARA);
    const bodyOnly = page(`<div class="post">${PROSE}</div>`);
    expect(extractArticleText(bodyOnly)).toContain(PARA);
  });

  it("drops short menu-like lines and decodes entities", () => {
    const html = page(
      `<article><ul><li>Home</li><li>Blog</li></ul><p>Tom &amp; Jerry &#x27;quote&#x27; ${PARA}</p>${PROSE}</article>`,
    );
    const text = extractArticleText(html);
    expect(text).toContain("Tom & Jerry 'quote'");
    expect(text).not.toMatch(/\bHome\b/);
  });

  it("drops unpunctuated topic menus and sponsor chrome, decodes typographic entities", () => {
    const menu = "<li>Search &amp; information retrieval systems</li><li>Programming languages &amp; software engineering</li>";
    const html = page(
      `<main><ul>${menu}</ul><p>Sponsored by: Greptile &mdash; the AI code reviewer that runs your code today.</p>${PROSE}<p>Quotes &ldquo;work&rdquo; &hellip; and dashes &ndash; too, in this long enough sentence.</p></main>`,
    );
    const text = extractArticleText(html);
    expect(text).not.toContain("information retrieval");
    expect(text).not.toContain("Sponsored by");
    expect(text).toContain("“work” … and dashes – too");
    expect(text).toContain(PARA);
  });

  it("returns meta description when the page carries no prose, and empty for shells", () => {
    const description = "A".repeat(60);
    const shell = page(`<div id="app"></div>`, `<meta property="og:description" content="${description}">`);
    expect(extractArticleText(shell)).toBe(description);
    expect(extractArticleText(page(`<div id="app"></div>`))).toBe("");
    expect(extractArticleText("")).toBe("");
  });
});

/**
 * GitHub's own UI around the author's text, copied from real release pages
 * (2026-12-25): hidden session banners, load errors, signature and
 * immutable-release tooltips, and a page description that is the repository
 * tagline plus a sign-up invitation.
 */
function githubPage(authorHtml: string): string {
  return page(
    `<div hidden="hidden" data-view-component="true" class="js-stale-session-flash stale-session-flash flash flash-warn flash-full">
       <span class="js-stale-session-flash-signed-in" hidden>You signed in with another tab or window. <a class="Link--inTextBlock" href="">Reload</a> to refresh your session.</span>
       <span class="js-stale-session-flash-signed-out" hidden>You signed out in another tab or window. <a class="Link--inTextBlock" href="">Reload</a> to refresh your session.</span>
       <span class="js-stale-session-flash-switched" hidden>You switched accounts on another tab or window. <a class="Link--inTextBlock" href="">Reload</a> to refresh your session.</span>
     </div>
     <main id="js-repo-pjax-container">
       <div data-show-on-forbidden-error hidden><p>There was an error while loading. <a href="">Please reload this page</a>.</p></div>
       <span>Immutable <span class="sr-only">release. Only release title and notes can be modified.</span></span>
       <details class="dropdown-signed-commit"><div>This commit was created on GitHub.com and signed with GitHub’s <strong>verified signature</strong>.</div></details>
       ${authorHtml}
     </main>
     <div id="ajax-error-message" class="ajax-error-message flash flash-error" hidden>You can’t perform that action at this time.</div>`,
    `<meta name="description" content="The agent engineering platform. Contribute to langchain-ai/langchain development by creating an account on GitHub.">`,
  );
}

const RELEASE_URL = "https://github.com/example/project/releases/tag/v1.2.3";
const NOTES = [
  "openai: buffer streamed Responses API text and reasoning by item by @octocat in #20733",
  "parsers: preserve explicit tool calls to undeclared tools across retries by @octocat in #20728",
  "integration: skip missing device errors on Windows hosts without a supported GPU by @octocat in #20778",
];
const releaseNotes = (items: readonly string[]) =>
  `<div data-pjax="true" data-test-selector="body-content" class="markdown-body tmp-my-3"><h2>What's Changed</h2>
     <ul>${items.map((item) => `<li>${item}</li>`).join("\n")}</ul></div>`;

describe("extractArticleText on GitHub pages", () => {
  it("returns only the release notes, none of GitHub's own UI", () => {
    expect(extractArticleText(githubPage(releaseNotes(NOTES)), RELEASE_URL)).toBe(NOTES.join(" "));
  });

  it("reads to the end of the author's container when it nests elements of its own kind", () => {
    const [first, second, last] = NOTES;
    const readme = `<div class="markdown-body entry-content"><p>${first}</p>
      <div class="highlight"><div><p>${second}</p></div></div><p>${last}</p></div>`;
    expect(extractArticleText(githubPage(readme), "https://github.com/example/project")).toBe(NOTES.join(" "));
  });

  it.each([
    ["the release notes are too thin", releaseNotes(["Bug fixes and small improvements to the installer."])],
    ["the page has no author text", `<div class="Box"><p>${PARA}</p></div>`],
    ["the author's container never closes", `<div class="markdown-body"><p>${NOTES.join("</p><p>")}</p>`],
    ["only a look-alike class is present", `<div class="js-markdown-body-preview">${PROSE}</div>`],
  ])("returns nothing when %s, never the UI or the repository tagline", (_reason, authorHtml) => {
    expect(extractArticleText(githubPage(authorHtml), RELEASE_URL)).toBe("");
  });

  it("leaves other sites on the generic rule even when they use the same class name", () => {
    const html = page(`<main><p>${NOTES[0]}</p><div class="markdown-body">${PROSE}</div></main>`);
    expect(extractArticleText(html, "https://example.com/guide")).toContain(NOTES[0]);
  });
});

describe("capExcerpt", () => {
  it("keeps short text, and cuts long text on a sentence boundary near the cap", () => {
    expect(capExcerpt("  a  b ")).toBe("a b");
    const sentence = "これはテスト文です。";
    const long = sentence.repeat(200);
    const capped = capExcerpt(long);
    expect(capped.length).toBeLessThanOrEqual(ARTICLE_EXCERPT_MAX_CHARS);
    expect(capped.length).toBeGreaterThanOrEqual(THIN_EXCERPT_CHARS);
    expect(capped.endsWith("。")).toBe(true);
  });

  it("hard-cuts when no boundary sits past the thin threshold", () => {
    const capped = capExcerpt("x".repeat(2000));
    expect(capped).toHaveLength(ARTICLE_EXCERPT_MAX_CHARS);
  });
});

describe("fetchArticleExcerpt", () => {
  it("returns capped prose for an HTML page and null for non-HTML, errors, or non-http", async () => {
    const html = page(`<article>${PROSE}</article>`);
    const fetchImpl = (async () => htmlResponse(html)) as unknown as typeof fetch;
    const text = await fetchArticleExcerpt("https://example.com/a", { fetchImpl });
    expect(text).toContain(PARA);
    expect(text!.length).toBeLessThanOrEqual(ARTICLE_EXCERPT_MAX_CHARS);

    const pdf = (async () => htmlResponse("%PDF", { type: "application/pdf" })) as unknown as typeof fetch;
    expect(await fetchArticleExcerpt("https://example.com/a.pdf", { fetchImpl: pdf })).toBeNull();
    const notFound = (async () => htmlResponse("", { status: 404 })) as unknown as typeof fetch;
    expect(await fetchArticleExcerpt("https://example.com/missing", { fetchImpl: notFound })).toBeNull();
    const boom = (async () => {
      throw new Error("network");
    }) as unknown as typeof fetch;
    expect(await fetchArticleExcerpt("https://example.com/a", { fetchImpl: boom })).toBeNull();
    expect(await fetchArticleExcerpt("ftp://example.com/a", { fetchImpl })).toBeNull();
  });

  it("applies the GitHub rule to the page a redirect lands on", async () => {
    const landed = htmlResponse(githubPage(releaseNotes(NOTES)));
    Object.defineProperty(landed, "url", { value: RELEASE_URL });
    const fetchImpl = (async () => landed) as unknown as typeof fetch;
    expect(await fetchArticleExcerpt("https://short.example/r", { fetchImpl })).toBe(NOTES.join(" "));
  });

  it("aborts on timeout and reports null instead of hanging", async () => {
    const fetchImpl = ((_: string, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new Error("aborted")));
      })) as unknown as typeof fetch;
    const started = Date.now();
    expect(await fetchArticleExcerpt("https://example.com/slow", { fetchImpl, timeoutMs: 30 })).toBeNull();
    expect(Date.now() - started).toBeLessThan(2_000);
  });
});

describe("enrichThinExcerpts", () => {
  const article = page(`<article>${PROSE}</article>`);

  it("flags thin excerpts and skips entries already attempted", () => {
    expect(isThinExcerptCandidate(entry({ contentSnippet: "short" }))).toBe(true);
    expect(isThinExcerptCandidate(entry({}))).toBe(true);
    expect(isThinExcerptCandidate(entry({ contentSnippet: "x".repeat(THIN_EXCERPT_CHARS) }))).toBe(false);
    expect(isThinExcerptCandidate(entry({ contentSnippet: "short", excerptOrigin: "article" }))).toBe(false);
    expect(
      isThinExcerptCandidate(entry({ contentSnippet: "short", excerptOrigin: "article-unavailable" })),
    ).toBe(false);
  });

  it("enriches new entries before prior ones, marks failures once, and honors the cap", async () => {
    const calls: string[] = [];
    const fetchImpl = (async (url: string) => {
      calls.push(url);
      if (url.endsWith("/fail")) return htmlResponse("", { status: 500 });
      return htmlResponse(article);
    }) as unknown as typeof fetch;
    const priorOld = entry({ id: "prior-old", url: "https://example.com/prior-old", contentSnippet: "feed", publishedAt: "2026-08-01T00:00:00.000Z" });
    const priorNew = entry({ id: "prior-new", url: "https://example.com/prior-new", contentSnippet: "feed", publishedAt: "2026-08-20T00:00:00.000Z" });
    const fresh = entry({ id: "fresh", url: "https://example.com/fresh", contentSnippet: "feed", publishedAt: "2026-07-01T00:00:00.000Z" });
    const failing = entry({ id: "fail", url: "https://example.com/fail", contentSnippet: "feed", publishedAt: "2026-09-01T00:00:00.000Z" });
    const rich = entry({ id: "rich", url: "https://example.com/rich", contentSnippet: "y".repeat(600) });
    const entries = [priorOld, priorNew, fresh, failing, rich];
    const priorIds = new Set(["prior-old", "prior-new"]);

    const stats = await enrichThinExcerpts(entries, {
      fetchImpl,
      cap: 3,
      isPrior: (candidate) => priorIds.has(candidate.id),
    });

    // New entries first (failing is newest, fresh next), then the newest prior.
    expect(calls.sort()).toEqual([
      "https://example.com/fail",
      "https://example.com/fresh",
      "https://example.com/prior-new",
    ]);
    expect(stats).toEqual({ candidates: 4, attempted: 3, enriched: 2, unavailable: 1, deferred: 1, prioritized: 0, unlockable: 0 });
    expect(fresh.excerptOrigin).toBe("article");
    expect(fresh.contentSnippet).toContain(PARA);
    expect(priorNew.excerptOrigin).toBe("article");
    expect(failing.excerptOrigin).toBe("article-unavailable");
    expect(failing.contentSnippet).toBe("feed");
    expect(priorOld.excerptOrigin).toBeUndefined();
    expect(rich.excerptOrigin).toBeUndefined();
    expect(rich.contentSnippet).toBe("y".repeat(600));
  });

  it("keeps the feed text in feedSnippet when article prose replaces contentSnippet", async () => {
    const html = `<html><body><article>${"<p>Article paragraph with enough prose to clear the minimum article text threshold for the lane.</p>".repeat(4)}</article></body></html>`;
    const fetchImpl = (async () =>
      new Response(html, { status: 200, headers: { "content-type": "text/html" } })) as unknown as typeof fetch;
    const target = entry({ id: "thin", url: "https://example.com/thin", contentSnippet: "Short feed text." });
    const stats = await enrichThinExcerpts([target], { fetchImpl, cap: 5, isPrior: () => false });
    expect(stats.enriched).toBe(1);
    expect(target.excerptOrigin).toBe("article");
    expect(target.feedSnippet).toBe("Short feed text.");
    expect(target.contentSnippet).not.toBe("Short feed text.");

    // An unavailable fetch records the attempt but never touches feedSnippet.
    const failing = (async () => new Response("", { status: 500 })) as unknown as typeof fetch;
    const other = entry({ id: "thin-2", url: "https://example.com/thin-2", contentSnippet: "Another feed text." });
    await enrichThinExcerpts([other], { fetchImpl: failing, cap: 5, isPrior: () => false });
    expect(other.excerptOrigin).toBe("article-unavailable");
    expect(other.feedSnippet).toBeUndefined();
    expect(other.contentSnippet).toBe("Another feed text.");
  });

  it("keeps the feed text of a GitHub release whose page adds nothing but GitHub's own UI", async () => {
    const thinNotes = "Bug fixes and small improvements to the installer.";
    const fetchImpl = (async () => htmlResponse(githubPage(releaseNotes([thinNotes])))) as unknown as typeof fetch;
    const release = entry({ id: "release", source: "ollama-releases", url: RELEASE_URL, contentSnippet: thinNotes });
    const stats = await enrichThinExcerpts([release], { fetchImpl, cap: 5, isPrior: () => false });
    expect(stats).toMatchObject({ attempted: 1, enriched: 0, unavailable: 1 });
    expect(release.contentSnippet).toBe(thinNotes);
    expect(release.excerptOrigin).toBe("article-unavailable");
    expect(release.feedSnippet).toBeUndefined();
  });

  it("enriches body-bound entries first (rank asc, newest first), before this run's new entries", async () => {
    const calls: string[] = [];
    const fetchImpl = (async (url: string) => {
      calls.push(url);
      return htmlResponse(article);
    }) as unknown as typeof fetch;
    const fresh = entry({ id: "fresh", url: "https://example.com/fresh", contentSnippet: "feed", publishedAt: "2026-09-05T00:00:00.000Z" });
    const bodyNow = entry({ id: "body-now", url: "https://example.com/body-now", contentSnippet: "feed", publishedAt: "2026-08-01T00:00:00.000Z" });
    const bodyNowNewer = entry({ id: "body-now-newer", url: "https://example.com/body-now-newer", contentSnippet: "feed", publishedAt: "2026-08-15T00:00:00.000Z" });
    const unlock = entry({ id: "unlock", url: "https://example.com/unlock", contentSnippet: "feed", publishedAt: "2026-08-20T00:00:00.000Z" });
    const priorPlain = entry({ id: "prior", url: "https://example.com/prior", contentSnippet: "feed", publishedAt: "2026-08-30T00:00:00.000Z" });
    const rank: Record<string, number> = { "body-now": 0, "body-now-newer": 0, unlock: 1 };
    const priorIds = new Set(["body-now", "body-now-newer", "unlock", "prior"]);

    const stats = await enrichThinExcerpts([priorPlain, fresh, unlock, bodyNow, bodyNowNewer], {
      fetchImpl,
      cap: 4,
      isPrior: (candidate) => priorIds.has(candidate.id),
      priority: (candidate) => rank[candidate.id],
    });

    // rank 0 (newest first), then this run's new entry, then rank 1; the
    // plain prior entry is deferred by the cap.
    expect(calls).toEqual([
      "https://example.com/body-now-newer",
      "https://example.com/body-now",
      "https://example.com/fresh",
      "https://example.com/unlock",
    ]);
    expect(stats).toEqual({ candidates: 5, attempted: 4, enriched: 4, unavailable: 0, deferred: 1, prioritized: 2, unlockable: 1 });
    expect(priorPlain.excerptOrigin).toBeUndefined();
  });

  it("never lets the unbounded unlockable backlog starve this run's new entries", async () => {
    const calls: string[] = [];
    const fetchImpl = (async (url: string) => {
      calls.push(url);
      return htmlResponse(article);
    }) as unknown as typeof fetch;
    const backlog = Array.from({ length: 10 }, (_, i) =>
      entry({ id: `unlock-${i}`, url: `https://example.com/unlock-${i}`, contentSnippet: "feed", publishedAt: `2026-08-${String(10 + i).padStart(2, "0")}T00:00:00.000Z` }),
    );
    const bodyNow = entry({ id: "body-now", url: "https://example.com/body-now", contentSnippet: "feed", publishedAt: "2026-07-01T00:00:00.000Z" });
    const fresh = entry({ id: "fresh", url: "https://example.com/fresh", contentSnippet: "feed", publishedAt: "2026-09-05T00:00:00.000Z" });
    const priorIds = new Set(["body-now", ...backlog.map((e) => e.id)]);

    const stats = await enrichThinExcerpts([...backlog, fresh, bodyNow], {
      fetchImpl,
      cap: 3,
      isPrior: (candidate) => priorIds.has(candidate.id),
      priority: (candidate) => (candidate.id === "body-now" ? 0 : candidate.id.startsWith("unlock-") ? 1 : undefined),
    });

    expect(calls).toEqual(["https://example.com/body-now", "https://example.com/fresh", "https://example.com/unlock-9"]);
    expect(stats).toEqual({ candidates: 12, attempted: 3, enriched: 3, unavailable: 0, deferred: 9, prioritized: 1, unlockable: 1 });
  });

  it("ignores non-finite ranks and keeps the default order without a priority hook", async () => {
    const calls: string[] = [];
    const fetchImpl = (async (url: string) => {
      calls.push(url);
      return htmlResponse(article);
    }) as unknown as typeof fetch;
    const a = entry({ id: "a", url: "https://example.com/a", contentSnippet: "feed", publishedAt: "2026-08-01T00:00:00.000Z" });
    const b = entry({ id: "b", url: "https://example.com/b", contentSnippet: "feed", publishedAt: "2026-08-02T00:00:00.000Z" });
    const stats = await enrichThinExcerpts([a, b], {
      fetchImpl,
      cap: 2,
      isPrior: () => true,
      priority: (candidate) => (candidate.id === "a" ? Number.NaN : undefined),
    });
    expect(calls).toEqual(["https://example.com/b", "https://example.com/a"]);
    expect(stats.prioritized).toBe(0);
    expect(stats.unlockable).toBe(0);
  });

  it("does nothing when the cap is zero", async () => {
    const target = entry({ contentSnippet: "feed" });
    const fetchImpl = (async () => htmlResponse(article)) as unknown as typeof fetch;
    const stats = await enrichThinExcerpts([target], { fetchImpl, cap: 0, isPrior: () => false });
    expect(stats.attempted).toBe(0);
    expect(stats.deferred).toBe(1);
    expect(target.excerptOrigin).toBeUndefined();
  });
});
