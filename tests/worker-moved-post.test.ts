import { describe, expect, it } from "vitest";
import { REGISTRY } from "../harness/registry.ts";
import { entryIdFor, normalize } from "../harness/pipeline/normalize.ts";
import type { NormalizedEntry, RawEntry } from "../harness/types.ts";
import { mergeFreshAndPriorEntries } from "../worker/src/index.ts";

/**
 * github.blog moved to blog.github.com on 2026-12-01. The posts still in the
 * feeds came back under new URLs and 13 of them were stored a second time. The
 * fixture is one of those articles, so its ids are the published ones.
 */
describe("mergeFreshAndPriorEntries when a site moves to a new domain", () => {
  const sourceDefs = new Map(Object.values(REGISTRY).map((source) => [source.id, source]));
  const PATH = "/ai-and-ml/github-copilot/how-to-choose-the-next-safe-step-in-application-modernization/";
  const OLD_URL = `https://github.blog${PATH}`;
  const NEW_URL = `https://blog.github.com${PATH}`;
  const PUBLISHED_ID = "b2937bbd676220f2";
  const BEFORE = "2026-12-01T13:00:47.574Z";
  const AFTER = "2026-12-01T19:13:24.000Z";
  const LATER = "2026-12-01T20:13:24.000Z";

  function collected(
    sourceId: string,
    url: string,
    collectedAt: string,
    raw: Partial<RawEntry> = {},
  ): NormalizedEntry {
    return normalize(
      {
        externalId: url,
        url,
        title: "How to choose the next safe step in application modernization",
        contentSnippet: "Learn how to assess a legacy application with a GitHub Copilot agent skill.",
        publishedAt: "2026-11-25T15:00:00.000Z",
        ...raw,
      },
      REGISTRY[sourceId]!,
      collectedAt,
    );
  }

  const merge = (fresh: NormalizedEntry[], prior: NormalizedEntry[], at = AFTER) =>
    mergeFreshAndPriorEntries(fresh, prior, sourceDefs, at).entries;

  it("keeps one row under the published id and URL, with the summary it already has", () => {
    const published = {
      ...collected("github-copilot", OLD_URL, BEFORE),
      summaryJa: "既存の要約",
      summaryEn: "Existing summary",
    };
    expect(published.id).toBe(PUBLISHED_ID);

    const rows = merge([collected("github-copilot", NEW_URL, AFTER)], [published]);

    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      id: PUBLISHED_ID,
      url: OLD_URL,
      collectedAt: AFTER,
      summaryJa: "既存の要約",
      summaryEn: "Existing summary",
    });
  });

  it("stays on that one row however often the new URL is collected again", () => {
    let rows = [collected("github-copilot", OLD_URL, BEFORE)];
    for (const at of [AFTER, LATER, "2026-12-01T21:13:24.000Z"]) {
      rows = merge([collected("github-copilot", NEW_URL, at)], rows, at);
      expect(rows.map(({ id, url }) => ({ id, url }))).toEqual([{ id: PUBLISHED_ID, url: OLD_URL }]);
    }
  });

  it.each(["github-copilot", "github-blog-ai"])(
    "treats a moved post from %s exactly as if the feed still served the published URL",
    (sourceId) => {
      const published = [collected("github-copilot", OLD_URL, BEFORE)];
      const rows = merge([collected(sourceId, NEW_URL, AFTER)], published);
      expect(rows).toEqual(merge([collected(sourceId, OLD_URL, AFTER)], published));
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ id: PUBLISHED_ID, source: "github-copilot", url: OLD_URL });
    },
  );

  it("gives a row that passes to the other source that source's id for the published URL", () => {
    const strict = new Map(sourceDefs).set("github-copilot", {
      ...REGISTRY["github-copilot"]!,
      excludeKeywords: ["partner promotion"],
    });
    const { entries } = mergeFreshAndPriorEntries(
      [collected("github-blog-ai", NEW_URL, AFTER, { contentSnippet: "A partner promotion for GitHub Copilot." })],
      [collected("github-copilot", OLD_URL, BEFORE)],
      strict,
      AFTER,
    );
    expect(entries.map(({ id, source, url }) => ({ id, source, url }))).toEqual([
      { id: entryIdFor("github-blog-ai", OLD_URL), source: "github-blog-ai", url: OLD_URL },
    ]);
  });

  it("keeps one row when two feeds bring the old and the new URL in the same run", () => {
    const rows = merge(
      [collected("github-copilot", OLD_URL, AFTER), collected("github-blog-ai", NEW_URL, AFTER)],
      [],
    );
    expect(rows.map(({ id, url }) => ({ id, url }))).toEqual([{ id: PUBLISHED_ID, url: OLD_URL }]);
  });

  it("never merges two rows that are already stored", () => {
    const stored = [collected("github-copilot", OLD_URL, BEFORE), collected("github-copilot", NEW_URL, AFTER)];
    const rows = merge([collected("github-copilot", NEW_URL, LATER)], stored, LATER);
    expect(rows.map(({ id, collectedAt }) => ({ id, collectedAt }))).toEqual([
      { id: PUBLISHED_ID, collectedAt: BEFORE },
      { id: "c1a202d98cf03f4c", collectedAt: LATER },
    ]);
  });

  it.each([
    ["title", NEW_URL, { title: "How to choose the next safe step in GitHub Copilot modernization" }],
    ["publication time", NEW_URL, { publishedAt: "2026-11-25T15:00:01.000Z" }],
    ["path", "https://blog.github.com/ai-and-ml/github-copilot/another-post/", {}],
    ["query", `${NEW_URL}?page=2`, {}],
  ])("stores a second row when the %s differs", (_what, url, raw) => {
    const published = collected("github-copilot", OLD_URL, BEFORE);
    const other = collected("github-copilot", url, AFTER, raw);
    expect(merge([other], [published]).map(({ id }) => id)).toEqual([published.id, other.id]);
  });

  it("does not match on a bare host, whose path says nothing about the page", () => {
    const published = collected("github-copilot", "https://github.blog/", BEFORE);
    const other = collected("github-copilot", "https://blog.github.com/", AFTER);
    expect(merge([other], [published]).map(({ id }) => id)).toEqual([published.id, other.id]);
  });
});
