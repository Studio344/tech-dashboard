import { afterEach, describe, expect, it, vi } from "vitest";
import { collectHnAlgolia } from "../harness/collectors/hn-algolia.ts";
import { collectRss } from "../harness/collectors/rss.ts";
import { collectVscodeUpdates } from "../harness/collectors/vscode-updates.ts";
import type { SourceDefinition } from "../harness/types.ts";

const source: SourceDefinition = {
  id: "slow-feed",
  displayName: "Slow feed",
  category: "tech-news",
  sourceType: "blog",
  defaultLang: "en",
  autoTags: [],
  feedUrl: "https://example.com/feed.xml",
  collect: async () => [],
  tier: 2,
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe("feed requests give up on a silent site", () => {
  it.each([
    ["rss", collectRss],
    ["vscode-updates", collectVscodeUpdates],
    ["hn-algolia", collectHnAlgolia],
  ])("%s stops waiting when its time is up", async (_name, collect) => {
    const timeUp = new AbortController();
    const timeout = vi.spyOn(AbortSignal, "timeout").mockReturnValue(timeUp.signal);
    vi.spyOn(globalThis, "fetch").mockImplementation(
      (_url, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(new Error("timed out")));
        }),
    );

    const pending = collect(source);
    timeUp.abort();

    await expect(pending).rejects.toThrow("timed out");
    expect(timeout).toHaveBeenCalledWith(30_000);
  });
});
