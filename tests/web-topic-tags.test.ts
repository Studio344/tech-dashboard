import { describe, expect, it } from "vitest";
import {
  TOPIC_TAG_MAX_ENTRIES_PER_SOURCE,
  TOPIC_TAG_MIN_SOURCES,
  TOPIC_TAG_WINDOW_DAYS,
  canonicalTopicTag,
  rankTopicTags,
  type TopicTagEntry,
} from "../web/src/lib/topic-tags.ts";

const NOW = Date.parse("2026-12-23T00:00:00Z");
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

let serial = 0;
function entry(
  source: string,
  tags: readonly string[],
  ageMs = HOUR,
  overrides: Partial<TopicTagEntry> = {},
): TopicTagEntry {
  serial += 1;
  return {
    tags,
    source,
    sourceType: "blog",
    url: `https://example.com/${source}/${serial}`,
    publishedAt: new Date(NOW - ageMs).toISOString(),
    ...overrides,
  };
}

const rank = (entries: readonly TopicTagEntry[], limit = 10) =>
  rankTopicTags(entries, { nowMs: NOW, limit });

describe("rankTopicTags", () => {
  it("documents the shared thresholds", () => {
    expect(TOPIC_TAG_WINDOW_DAYS).toBe(7);
    expect(TOPIC_TAG_MIN_SOURCES).toBe(2);
    expect(TOPIC_TAG_MAX_ENTRIES_PER_SOURCE).toBe(3);
  });

  it("ranks by distinct sources before entry volume", () => {
    const result = rank([
      // "cursor": one prolific source pair, many entries
      ...Array.from({ length: 3 }, () => entry("a", ["cursor"])),
      ...Array.from({ length: 3 }, () => entry("b", ["cursor"])),
      // "rag": fewer entries, more sources
      entry("a", ["rag"]),
      entry("b", ["rag"]),
      entry("c", ["rag"]),
    ]);
    expect(result).toEqual([
      { tag: "rag", sourceCount: 3, entryCount: 3 },
      { tag: "cursor", sourceCount: 2, entryCount: 6 },
    ]);
  });

  it("drops topics covered by a single source, however many entries it posts", () => {
    const result = rank([
      ...Array.from({ length: 20 }, () => entry("only-one", ["ollama"])),
      entry("a", ["rag"]),
      entry("b", ["rag"]),
    ]);
    expect(result.map((row) => row.tag)).toEqual(["rag"]);
  });

  it("caps each source at three entries when breaking ties", () => {
    const result = rank([
      // 2 sources, 10 + 1 entries -> capped to 3 + 1 = 4
      ...Array.from({ length: 10 }, () => entry("a", ["cursor"])),
      entry("b", ["cursor"]),
      // 2 sources, 3 + 2 entries = 5 -> wins the tie on sources
      ...Array.from({ length: 3 }, () => entry("a", ["zed"])),
      ...Array.from({ length: 2 }, () => entry("b", ["zed"])),
    ]);
    expect(result).toEqual([
      { tag: "zed", sourceCount: 2, entryCount: 5 },
      { tag: "cursor", sourceCount: 2, entryCount: 4 },
    ]);
  });

  it("orders full ties by tag name so builds are deterministic", () => {
    const result = rank([
      entry("a", ["zed", "cline"]),
      entry("b", ["cline", "zed"]),
    ]);
    expect(result.map((row) => row.tag)).toEqual(["cline", "zed"]);
  });

  it("only counts the last seven days and ignores future or unparsable dates", () => {
    const result = rank([
      entry("a", ["rag"], 7 * DAY - HOUR),
      entry("b", ["rag"], 7 * DAY),
      entry("c", ["rag"], 7 * DAY + HOUR),
      entry("d", ["rag"], -HOUR),
      entry("e", ["rag"], HOUR, { publishedAt: "not-a-date" }),
    ]);
    expect(result).toEqual([{ tag: "rag", sourceCount: 2, entryCount: 2 }]);
  });

  it("excludes arXiv entries by source and by paper URL", () => {
    const result = rank([
      entry("arxiv-cs-ai", ["rag"]),
      entry("paper-feed", ["rag"], HOUR, {
        sourceType: "paper",
        url: "https://arxiv.org/abs/2612.00001",
      }),
      entry("a", ["rag"]),
    ]);
    expect(result).toEqual([]);
  });

  it("merges synonym tags into one topic and counts an entry once", () => {
    const result = rank([
      entry("a", ["mcp", "mcp-server", "model-context-protocol"]),
      entry("b", ["MCP-Server"]),
      entry("c", ["ai-agents"]),
      entry("d", ["agentic-ai", "agent"]),
    ]);
    expect(result).toEqual([
      { tag: "agent", sourceCount: 2, entryCount: 2 },
      { tag: "mcp", sourceCount: 2, entryCount: 2 },
    ]);
  });

  it("never surfaces platform, entry-type or generic tags", () => {
    const noise = [
      "release", "github", "changelog", "news", "qiita", "zenn", "tutorial",
      "pre-release", "patch-release", "bug-fix", "paper", "arxiv", "ai",
      "generative-ai", "artificial-intelligence", "techcrunch", "newsletter",
    ];
    const result = rank([
      entry("a", [...noise, "rag"]),
      entry("b", [...noise, "rag"]),
      entry("c", noise.map((tag) => tag.toUpperCase())),
    ], 50);
    expect(result.map((row) => row.tag)).toEqual(["rag"]);
  });

  it("honours the limit and returns nothing for an empty input or zero limit", () => {
    const entries = ["rag", "zed", "cline"].flatMap((tag) => [entry("a", [tag]), entry("b", [tag])]);
    expect(rank(entries, 2)).toHaveLength(2);
    expect(rank(entries, 0)).toEqual([]);
    expect(rank([], 5)).toEqual([]);
  });
});

describe("canonicalTopicTag", () => {
  it("maps variants to the displayed tag and rejects non-topics", () => {
    expect(canonicalTopicTag("GitHub-Copilot")).toBe("copilot");
    expect(canonicalTopicTag(" hugging-face ")).toBe("huggingface");
    expect(canonicalTopicTag("claude-code")).toBe("claude-code");
    expect(canonicalTopicTag("release")).toBeNull();
    expect(canonicalTopicTag("   ")).toBeNull();
  });
});
