/**
 * Regression guard for the 2026-12-25 Publisher outage: a freshly collected
 * entry carried U+FFFD, the data-schema gate rejected the whole batch, and no
 * data commit landed until the character was gone upstream.
 *
 * The stored form must never contain U+FFFD or a lone surrogate, whichever
 * path the text came in by (feed, article page, prior data, summary cache).
 */
import { describe, expect, it } from "vitest";
import { normalize } from "../harness/pipeline/normalize.ts";
import { stripUndecodableChars, stripUndecodableDeep } from "../harness/pipeline/stored-text.ts";
import { buildArchiveMonthFile } from "../harness/publishers/archive-core.ts";
import type { NormalizedEntry, RawEntry, SourceDefinition } from "../harness/types.ts";
import { ARTICLE_CHAT_TURNS, type ArticleChatTurn } from "../worker/src/article-chat.ts";
import { fetchArticleExcerpt } from "../worker/src/article-excerpt.ts";
import { mergeBodies, type BodiesPayload } from "../worker/src/bodies-file.ts";
import { DEPLOYED_ARTICLE_CHAT_REVISION } from "../worker/src/body-cache.ts";
import { toPublishedIndexEntry } from "../worker/src/index-payload.ts";
import { DEPLOYED_PUBLISHER_FINGERPRINT } from "../worker/src/publisher-contract.ts";

const FFFD = "\uFFFD";
const LONE_HIGH = "\uD83D";
const LONE_LOW = "\uDE00";

const source: SourceDefinition = {
  id: "example-blog",
  displayName: "Example Blog",
  category: "github",
  sourceType: "blog",
  defaultLang: "ja",
  autoTags: ["github"],
  feedUrl: "https://example.com/feed.xml",
  collect: async () => [],
  tier: 1,
};

function entry(overrides: Partial<NormalizedEntry> = {}): NormalizedEntry {
  return {
    id: "aaaaaaaaaaaaaaaa",
    source: "example-blog",
    sourceType: "blog",
    url: "https://example.com/post",
    title: `壊れた${FFFD}タイトル`,
    titleJa: `壊れた${FFFD}タイトル`,
    titleEn: `Broken${FFFD} title`,
    summaryJa: `要約の途中に${FFFD}${FFFD}が入る。`,
    summaryEn: `A summary with ${FFFD} inside.`,
    lang: "ja",
    publishedAt: "2026-12-25T00:00:00.000Z",
    collectedAt: "2026-12-25T02:00:00.000Z",
    tags: ["github", `tag${FFFD}`],
    category: "github",
    importance: 50,
    halfLife: 30,
    archiveTier: "warm",
    contentSnippet: `抜粋${FFFD}本文${LONE_HIGH}`,
    image: {
      src: "https://example.com/a.png",
      alt: `画像${FFFD}`,
      width: 0,
      height: 0,
      source: "media",
    },
    ...overrides,
  } as NormalizedEntry;
}

function hasUndecodable(value: unknown): boolean {
  // A lone surrogate is escaped by JSON.stringify, so check the parsed strings.
  const strings: string[] = [];
  JSON.stringify(value, (_key, v) => {
    if (typeof v === "string") strings.push(v);
    return v;
  });
  return strings.some((s) => s.includes(FFFD) || !s.isWellFormed());
}

describe("stripUndecodableChars", () => {
  it("removes U+FFFD and lone surrogates and keeps everything else", () => {
    expect(stripUndecodableChars(`a${FFFD}b${LONE_HIGH}c${LONE_LOW}d`)).toBe("abcd");
  });

  it("keeps a valid surrogate pair", () => {
    expect(stripUndecodableChars(`ok ${LONE_HIGH}${LONE_LOW} 日本語`)).toBe(`ok ${LONE_HIGH}${LONE_LOW} 日本語`);
  });

  it("collapses the gap a removed character leaves between spaces", () => {
    expect(stripUndecodableChars(`left ${FFFD} right`)).toBe("left right");
  });

  it("returns the empty string for text made only of replacement characters", () => {
    expect(stripUndecodableChars(`${FFFD}${FFFD}`)).toBe("");
  });

  it("returns clean text untouched", () => {
    const clean = "clean  text\nwith  its own spacing";
    expect(stripUndecodableChars(clean)).toBe(clean);
  });
});

describe("stripUndecodableDeep", () => {
  it("returns the same reference when nothing needs removing", () => {
    const clean = entry({
      title: "t",
      titleJa: "t",
      titleEn: "t",
      summaryJa: "s",
      summaryEn: "s",
      tags: ["github"],
      contentSnippet: "c",
      image: undefined,
    });
    expect(stripUndecodableDeep(clean)).toBe(clean);
  });

  it("cleans nested objects and arrays, keeps key order, and does not mutate the input", () => {
    const dirty = entry();
    const before = JSON.stringify(dirty);
    const cleaned = stripUndecodableDeep(dirty);
    expect(hasUndecodable(cleaned)).toBe(false);
    expect(Object.keys(cleaned)).toEqual(Object.keys(dirty));
    expect(cleaned.tags).toEqual(["github", "tag"]);
    expect(cleaned.image?.alt).toBe("画像");
    expect(JSON.stringify(dirty)).toBe(before);
  });
});

describe("stored forms carry no U+FFFD", () => {
  it("normalize() cleans the title and the excerpt of a collected item", () => {
    const raw: RawEntry = {
      externalId: "1",
      url: "https://example.com/post",
      title: `リリース${FFFD}ノート`,
      contentSnippet: `本文の${FFFD}途中 ${FFFD} で壊れた文字`,
      publishedAt: "2026-12-25T00:00:00.000Z",
    };
    const normalized = normalize(raw, source, "2026-12-25T02:00:00.000Z");
    expect(hasUndecodable(normalized)).toBe(false);
    expect(normalized.title).toBe("リリースノート");
    expect(normalized.titleJa).toBe("リリースノート");
    expect(normalized.contentSnippet).toBe("本文の途中 で壊れた文字");
  });

  it("normalize() does not leave half an emoji at the excerpt cap", () => {
    const raw: RawEntry = {
      externalId: "2",
      url: "https://example.com/emoji",
      title: "emoji",
      // 899 chars, then a surrogate pair straddling the 900-char cap.
      contentSnippet: `${"a".repeat(899)}${LONE_HIGH}${LONE_LOW}tail`,
    };
    const normalized = normalize(raw, source, "2026-12-25T02:00:00.000Z");
    expect(normalized.contentSnippet).toBe("a".repeat(899));
  });

  it("toPublishedIndexEntry() cleans every text field of data/index.json", () => {
    const published = toPublishedIndexEntry(entry());
    expect(hasUndecodable(published)).toBe(false);
    expect(JSON.stringify(published)).not.toContain(FFFD);
    expect(published.summaryJa).toBe("要約の途中にが入る。");
  });

  it("buildArchiveMonthFile() cleans rows already stored in a month file", () => {
    const month = buildArchiveMonthFile("2026-12", [entry()], "2026-12-25T03:00:00.000Z");
    expect(hasUndecodable(month)).toBe(false);
    expect(JSON.stringify(month)).not.toContain(FFFD);
    expect(month.count).toBe(1);
  });

  it("fetchArticleExcerpt() drops a stray replacement character from the page text", async () => {
    const prose = `これは記事の本文です。${"十分に長い説明の文章が続きます。".repeat(20)}`;
    const html = `<html><body><article><p>壊れ${FFFD}た文字。${prose}</p></article></body></html>`;
    const fetchImpl = (async () =>
      new Response(html, { headers: { "content-type": "text/html; charset=utf-8" } })) as typeof fetch;
    const excerpt = await fetchArticleExcerpt("https://example.com/post", { fetchImpl });
    expect(excerpt).not.toBeNull();
    expect(excerpt).not.toContain(FFFD);
    expect(excerpt?.startsWith("壊れた文字。")).toBe(true);
  });

  it("fetchArticleExcerpt() rejects a page that was decoded with the wrong charset", async () => {
    // A Shift_JIS/EUC-JP page read as UTF-8 is mostly replacement characters;
    // what is left after stripping them is not the article.
    const mojibake = `${FFFD}${FFFD}a${FFFD}`.repeat(200);
    const html = `<html><body><article><p>${mojibake}</p></article></body></html>`;
    const fetchImpl = (async () =>
      new Response(html, { headers: { "content-type": "text/html" } })) as typeof fetch;
    expect(await fetchArticleExcerpt("https://example.com/sjis", { fetchImpl })).toBeNull();
  });
});

/**
 * Body shards are the other stored text tests/data-schema.test.ts checks for
 * U+FFFD (bodyJa / bodyEn). mergeBodies is the one place a generated body or
 * chat enters them.
 */
describe("body shard records", () => {
  const generatedAt = "2026-12-25T09:00:00.000Z";
  const chatOrigin = {
    publisherContractFingerprint: DEPLOYED_PUBLISHER_FINGERPRINT,
    articleChatRevision: DEPLOYED_ARTICLE_CHAT_REVISION,
  };
  const empty: BodiesPayload = { generatedAt: "", count: 0, bodies: {} };
  const chat = (broken?: string): ArticleChatTurn[] =>
    Array.from({ length: ARTICLE_CHAT_TURNS }, (_, index) => ({
      s: index % 2 === 0 ? ("a" as const) : ("b" as const),
      ja: index === 0 && broken !== undefined ? broken : `発言${index + 1}です。`,
      en: `Turn ${index + 1} text.`,
    }));

  it("mergeBodies() stores a new body without U+FFFD or lone surrogates", () => {
    const merge = mergeBodies(
      empty,
      [{
        id: "x1",
        bodyJa: `壊れ${FFFD}た本文です。続きの ${FFFD} 文です。`,
        bodyEn: `A cut emoji ${LONE_HIGH} and a stray ${LONE_LOW}half. The end.`,
      }],
      new Set(["x1"]),
      generatedAt,
    );
    expect(merge.added).toBe(1);
    expect(hasUndecodable(merge.payload)).toBe(false);
    expect(merge.payload.bodies.x1?.bodyJa).toBe("壊れた本文です。続きの 文です。");
    expect(merge.payload.bodies.x1?.bodyEn).toBe("A cut emoji and a stray half. The end.");
  });

  it("mergeBodies() judges completeness on the cleaned text", () => {
    // Only the trailing U+FFFD made this look unfinished; without it the body
    // ends in a full stop and is a real body.
    const finished = mergeBodies(
      empty,
      [{ id: "x1", bodyJa: `本文です。${FFFD}`, bodyEn: `Body text.${FFFD}` }],
      new Set(["x1"]),
      generatedAt,
    );
    expect(finished.payload.bodies.x1).toMatchObject({ bodyJa: "本文です。", bodyEn: "Body text." });

    // Nothing but undecodable characters is not a body.
    const garbage = mergeBodies(
      empty,
      [{ id: "x1", bodyJa: FFFD.repeat(40), bodyEn: FFFD.repeat(40) }],
      new Set(["x1"]),
      generatedAt,
    );
    expect(garbage.added).toBe(0);
    expect(garbage.payload.bodies.x1).toBeUndefined();
  });

  it("mergeBodies() cleans a chat stored with a new body and one grafted onto an existing body", () => {
    const fresh = mergeBodies(
      empty,
      [{ id: "x1", bodyJa: "新しい本文。", bodyEn: "New body.", chat: chat(`発言${FFFD}です。`), ...chatOrigin }],
      new Set(["x1"]),
      generatedAt,
    );
    expect(fresh.payload.bodies.x1?.chat).toHaveLength(ARTICLE_CHAT_TURNS);
    expect(fresh.payload.bodies.x1?.chat?.[0]?.ja).toBe("発言です。");
    expect(hasUndecodable(fresh.payload)).toBe(false);

    const stored = { bodyJa: "既存の本文。", bodyEn: "Existing body.", model: "m", generatedAt };
    const grafted = mergeBodies(
      { generatedAt, count: 1, bodies: { x1: stored } },
      [{ id: "x1", bodyJa: "別の本文。", bodyEn: "Other body.", chat: chat(`発言${LONE_HIGH}です。`), ...chatOrigin }],
      new Set(["x1"]),
      generatedAt,
    );
    expect(grafted.payload.bodies.x1?.chat?.[0]?.ja).toBe("発言です。");
    expect(grafted.payload.bodies.x1?.bodyJa).toBe(stored.bodyJa);
    expect(hasUndecodable(grafted.payload)).toBe(false);
  });

  it("mergeBodies() drops a chat whose turn is empty once cleaned, and keeps the body", () => {
    const merge = mergeBodies(
      empty,
      [{ id: "x1", bodyJa: "新しい本文。", bodyEn: "New body.", chat: chat(FFFD.repeat(3)), ...chatOrigin }],
      new Set(["x1"]),
      generatedAt,
    );
    expect(merge.added).toBe(1);
    expect(merge.payload.bodies.x1?.bodyJa).toBe("新しい本文。");
    expect(merge.payload.bodies.x1?.chat).toBeUndefined();
  });

  it("mergeBodies() leaves clean input and records already stored exactly as they were", () => {
    const stored = { bodyJa: `既存${FFFD}の本文。`, bodyEn: "Existing body.", model: "m", generatedAt };
    const incoming = { id: "x2", bodyJa: "きれいな本文 😀。", bodyEn: "Clean body 😀.", model: "m2", cachedAt: generatedAt };
    const merge = mergeBodies(
      { generatedAt, count: 1, bodies: { x1: stored } },
      [incoming],
      new Set(["x1", "x2"]),
      generatedAt,
    );
    // Existing data is not rewritten by this guard.
    expect(merge.payload.bodies.x1).toBe(stored);
    expect(merge.payload.bodies.x2).toEqual({
      bodyJa: incoming.bodyJa,
      bodyEn: incoming.bodyEn,
      model: "m2",
      generatedAt,
    });
  });
});
