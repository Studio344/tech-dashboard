import { isArxivEntry } from "./research-lane.ts";
import { normalizeTagKey } from "./tag-normalize.ts";

/**
 * Single source of truth for every "trending topics / tags" surface (the
 * timeline right rail, the article rail and the category side panel).
 *
 * A topic trends when several independent sources write about it in the last
 * week, so the ranking counts SOURCES, not entries: one feed that posts the
 * same tag twenty times is one voice. Entry counts only break ties, and each
 * source contributes at most TOPIC_TAG_MAX_ENTRIES_PER_SOURCE of them.
 */
export const TOPIC_TAG_WINDOW_DAYS = 7;
export const TOPIC_TAG_MIN_SOURCES = 2;
export const TOPIC_TAG_MAX_ENTRIES_PER_SOURCE = 3;

/** Variant spellings folded into the tag that is shown and linked. */
const TOPIC_TAG_SYNONYMS: Readonly<Record<string, string>> = {
  "mcp-server": "mcp",
  "mcp-servers": "mcp",
  "model-context-protocol": "mcp",
  "ai-agent": "agent",
  "ai-agents": "agent",
  agents: "agent",
  "agentic-ai": "agent",
  "llm-agents": "agent",
  "github-copilot": "copilot",
  "hugging-face": "huggingface",
  "amazon-bedrock": "bedrock",
  "machine-learning": "ml",
  llms: "llm",
  "open-models": "open-model",
  "open-weights": "open-model",
  cybersecurity: "security",
  "vs-code": "vscode",
};

/** Where an item was published: a venue, not a topic. */
const PLATFORM_TAGS = [
  "qiita",
  "zenn",
  "github",
  "hacker-news",
  "hackernews",
  "reddit",
  "youtube",
  "note",
  "medium",
  "dev-to",
  "devto",
  "x",
  "twitter",
  "rss",
  "blog",
  "newsletter",
  "ars-technica",
  "techcrunch",
  "verge",
] as const;

/** What kind of item it is (release, news, paper ...): a format, not a topic. */
const ENTRY_TYPE_TAGS = [
  "release",
  "releases",
  "release-notes",
  "release-candidate",
  "patch-release",
  "prerelease",
  "pre-release",
  "changelog",
  "changelogs",
  "news",
  "bug-fix",
  "bugfix",
  "bug-fixes",
  "update",
  "updates",
  "announcement",
  "announcements",
  "tutorial",
  "paper",
  "arxiv",
] as const;

/** True of nearly every entry on an AI dashboard, so it ranks nothing. */
const GENERIC_TAGS = ["ai", "artificial-intelligence", "generative-ai"] as const;

const TOPIC_TAG_EXCLUDED: ReadonlySet<string> = new Set<string>([
  ...PLATFORM_TAGS,
  ...ENTRY_TYPE_TAGS,
  ...GENERIC_TAGS,
]);

export interface TopicTagEntry {
  tags: readonly string[];
  source: string;
  sourceType: string;
  url: string;
  publishedAt: string;
}

export interface RankedTopicTag {
  /** Canonical tag: display it and link to it. */
  tag: string;
  /** Distinct sources that used the topic in the window (the ranking key). */
  sourceCount: number;
  /** Entries in the window, at most TOPIC_TAG_MAX_ENTRIES_PER_SOURCE per source. */
  entryCount: number;
}

export interface TopicTagOptions {
  nowMs: number;
  limit: number;
}

/** Canonical topic key for a raw tag, or null when the tag is not a topic. */
export function canonicalTopicTag(tag: string): string | null {
  const key = normalizeTagKey(tag);
  if (!key) return null;
  const canonical = TOPIC_TAG_SYNONYMS[key] ?? key;
  return TOPIC_TAG_EXCLUDED.has(key) || TOPIC_TAG_EXCLUDED.has(canonical) ? null : canonical;
}

export function rankTopicTags(
  entries: readonly TopicTagEntry[],
  { nowMs, limit }: TopicTagOptions,
): RankedTopicTag[] {
  const windowStartMs = nowMs - TOPIC_TAG_WINDOW_DAYS * 86_400_000;
  // topic -> source -> entries of that source carrying the topic
  const perTopic = new Map<string, Map<string, number>>();
  for (const entry of entries) {
    if (isArxivEntry(entry)) continue;
    const publishedMs = Date.parse(entry.publishedAt);
    if (Number.isNaN(publishedMs) || publishedMs < windowStartMs || publishedMs > nowMs) continue;
    // Synonyms on one entry ("mcp" + "mcp-server") count that entry once.
    const topics = new Set<string>();
    for (const tag of entry.tags) {
      const topic = canonicalTopicTag(tag);
      if (topic) topics.add(topic);
    }
    for (const topic of topics) {
      const perSource = perTopic.get(topic) ?? new Map<string, number>();
      perSource.set(entry.source, (perSource.get(entry.source) ?? 0) + 1);
      perTopic.set(topic, perSource);
    }
  }

  const ranked: RankedTopicTag[] = [];
  for (const [tag, perSource] of perTopic) {
    if (perSource.size < TOPIC_TAG_MIN_SOURCES) continue;
    let entryCount = 0;
    for (const count of perSource.values()) {
      entryCount += Math.min(count, TOPIC_TAG_MAX_ENTRIES_PER_SOURCE);
    }
    ranked.push({ tag, sourceCount: perSource.size, entryCount });
  }
  return ranked
    .sort((a, b) =>
      b.sourceCount - a.sourceCount
      || b.entryCount - a.entryCount
      || (a.tag < b.tag ? -1 : a.tag > b.tag ? 1 : 0))
    .slice(0, Math.max(0, limit));
}
