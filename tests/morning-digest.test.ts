import { describe, expect, it } from "vitest";
import type { NormalizedEntry } from "../web/src/lib/entry-types.ts";
import {
  buildMorningDigest,
  digestCountText,
  digestDayHref,
  digestDayKey,
  namedVersionKeys,
  type DigestLedgerEvent,
  type MorningDigest,
} from "../web/src/lib/morning-digest.ts";

// Fixed clock and fixtures only: this suite also runs inside the Publisher
// reconcile, against whatever data that run is about to publish. Limits are
// written as numbers, so changing one in the module has to be deliberate.
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const DIGEST_DAY = "2026-12-23";
const GENERATED_AT = "2026-12-24T10:01:14.142Z"; // 2026-12-24 19:01 JST

/** ISO timestamp for a Japan-time wall clock. */
const jst = (day: string, time = "12:00") => new Date(`${day}T${time}:00+09:00`).toISOString();

const WORDS = [
  "amber", "birch", "cedar", "delta", "ember", "fjord", "grove", "haven", "inlet", "jetty",
  "knoll", "larch", "mesa", "north", "ocean", "prairie", "quartz", "ridge", "summit", "tundra",
  "umber", "valley", "willow", "xenon", "yonder", "zephyr",
];
let serial = 0;

/** An importance-2 blog post on the digest day, from a source of its own, unless told otherwise. */
function entry(overrides: Partial<NormalizedEntry> = {}): NormalizedEntry {
  const index = serial;
  serial += 1;
  const word = `${WORDS[index % WORDS.length]}${WORDS[Math.floor(index / WORDS.length) % WORDS.length]}`;
  const id = overrides.id ?? `fixture-${index}`;
  const title = overrides.title ?? `Notes on ${word} for agents`;
  return {
    id,
    publicationHold: false,
    source: `source-${index}`,
    sourceType: "blog",
    url: `https://example.com/${id}`,
    title,
    titleJa: `${word} の話題`,
    titleEn: title,
    summaryJa: `${word} について、開発チームが確認すべき変更点を具体的に説明しています。`,
    summaryEn: `Explains the concrete ${word} changes that a development team should review.`,
    lang: "en",
    publishedAt: jst(DIGEST_DAY),
    collectedAt: jst("2026-12-24", "03:00"),
    tags: [],
    category: "claude",
    importance: 2,
    archiveTier: "hot",
    ...overrides,
  };
}

const official = (overrides: Partial<NormalizedEntry> = {}) =>
  entry({ source: "openai-news", category: "codex", ...overrides });
const press = (overrides: Partial<NormalizedEntry> = {}) =>
  entry({ source: "techcrunch", category: "tech-news", ...overrides });
const community = (overrides: Partial<NormalizedEntry> = {}) =>
  entry({ source: "qiita-vscode", category: "vscode", ...overrides });
/** A release of a tool that ships one almost every day. */
const routineBump = (overrides: Partial<NormalizedEntry> = {}) =>
  entry({
    source: "openhands-releases", sourceType: "release", category: "opencode",
    title: "OpenHands v1.50.0", ...overrides,
  });
const withoutSummary = { summaryJa: "", summaryEn: "" };

function event(
  target: NormalizedEntry,
  observedAt: string,
  overrides: Partial<DigestLedgerEvent> = {},
): DigestLedgerEvent {
  return {
    id: target.id,
    url: target.url,
    title: target.title,
    topicKey: null,
    observedAt,
    ...overrides,
  };
}

function build(
  entries: readonly NormalizedEntry[],
  events: readonly DigestLedgerEvent[] = [],
  generatedAt = GENERATED_AT,
): MorningDigest {
  return buildMorningDigest({ entries, events, generatedAt, isLowSignalRelease: () => false });
}

const ids = (items: ReadonlyArray<{ entry: NormalizedEntry }>) => items.map((item) => item.entry.id);
const relatedIds = (item: { related: readonly NormalizedEntry[] } | undefined) =>
  item?.related.map((related) => related.id);
const dayRows = (digest: MorningDigest) => [...digest.lead, ...digest.more];
const pageRows = (digest: MorningDigest) => [
  ...digest.lead, ...digest.late, ...digest.more, ...digest.catchUp,
];

describe("digest day", () => {
  it("is the last Japan-time day that had ended when the data was generated", () => {
    expect(digestDayKey(GENERATED_AT)).toBe(DIGEST_DAY);
    expect(digestDayKey("2026-12-23T15:00:00.000Z")).toBe("2026-12-23");
    expect(digestDayKey("2026-12-23T14:59:59.999Z")).toBe("2026-12-22");
    expect(digestDayKey("2026-12-31T15:30:00.000Z")).toBe("2026-12-31");
    expect(digestDayKey("2028-02-29T15:00:00.000Z")).toBe("2028-02-29");
  });

  it("fails on an unusable snapshot time instead of guessing a day", () => {
    expect(() => digestDayKey("not-a-date")).toThrow(/snapshot time/);
    expect(() => build([], [], "")).toThrow(/snapshot time/);
  });
});

describe("which articles qualify", () => {
  it("takes the whole Japan-time day and nothing outside it", () => {
    const first = entry({ publishedAt: "2026-12-22T15:00:00.000Z" });
    const last = entry({ publishedAt: "2026-12-23T14:59:59.999Z" });
    const before = entry({ publishedAt: "2026-12-22T14:59:59.999Z" });
    const after = entry({ publishedAt: "2026-12-23T15:00:00.000Z" });
    const digest = build([first, last, before, after]);

    expect(digest.dayKey).toBe(DIGEST_DAY);
    expect(ids(dayRows(digest)).sort()).toEqual([first.id, last.id].sort());
    expect(digest.publishedCount).toBe(2);
  });

  it("leaves out everything that is not a major update, but still counts it", () => {
    const kept = entry();
    const routine = entry({ importance: 1 });
    const patchRelease = entry({
      sourceType: "release", title: "Tool v3.2.1", titleEn: "Tool v3.2.1", importance: 3,
    });
    const pending = entry(withoutSummary);
    const offTopic = entry({ title: "The best gaming laptop deals", importance: 3 });
    const mutedLane = entry({ category: "local-llm" });
    const digest = build([kept, routine, patchRelease, pending, offTopic, mutedLane]);

    expect(ids(pageRows(digest))).toEqual([kept.id]);
    expect(digest.publishedCount).toBe(6);
    expect(digest.pendingCount).toBe(1);
  });

  it.each(["announcements", "features", "policy", "safeguards", "security"])(
    "does not take the Anthropic listing page /news/%s for an article",
    (page) => {
      const listing = entry({
        source: "anthropic-news", url: `https://www.anthropic.com/news/${page}`,
        title: page, importance: 3,
      });
      expect(pageRows(build([listing]))).toEqual([]);
    },
  );

  it("keeps a real Anthropic article whose address only looks like a listing page", () => {
    const article = entry({
      source: "anthropic-news", url: "https://www.anthropic.com/news/policy-updates-2027",
    });
    expect(ids(dayRows(build([article])))).toEqual([article.id]);
  });

  it("keeps a High story from a lane that is muted by default", () => {
    const urgent = entry({ category: "local-llm", importance: 3 });
    expect(ids(build([urgent]).lead)).toEqual([urgent.id]);
  });

  it("applies the caller's low-signal release check", () => {
    const hidden = entry();
    const shown = entry();
    const digest = buildMorningDigest({
      entries: [hidden, shown],
      events: [],
      generatedAt: GENERATED_AT,
      isLowSignalRelease: (candidate) => candidate.id === hidden.id,
    });
    expect(ids(pageRows(digest))).toEqual([shown.id]);
  });

  it("holds late and earlier stories to the same rules", () => {
    const earlier = (overrides: Partial<NormalizedEntry> = {}) =>
      official({ importance: 3, publishedAt: jst("2026-12-22"), ...overrides });
    const hiddenRelease = earlier();
    const unfit = [
      hiddenRelease,
      earlier(withoutSummary),
      earlier({ title: "The best gaming laptop deals" }),
      earlier({
        source: "anthropic-news", title: "Safeguards",
        url: "https://www.anthropic.com/news/safeguards",
      }),
    ];
    const digest = buildMorningDigest({
      entries: unfit,
      events: unfit.map((story) => event(story, jst("2026-12-23", "09:00"))),
      generatedAt: GENERATED_AT,
      isLowSignalRelease: (candidate) => candidate.id === hiddenRelease.id,
    });
    expect(digest.late).toEqual([]);
    expect(digest.catchUp).toEqual([]);
  });
});

describe("ranking", () => {
  it("puts importance before everything else", () => {
    const high = community({ importance: 3, publishedAt: jst(DIGEST_DAY, "01:00") });
    const launch = official({ title: "Introducing OpenAI Voyager", publishedAt: jst(DIGEST_DAY, "23:00") });
    expect(ids(dayRows(build([launch, high])))).toEqual([high.id, launch.id]);
  });

  it.each([
    ["GPT-Ada is now in private preview for GitHub Copilot", "changelog"],
    ["GitHub Copilot models deprecated on December 14, 2026", "changelog"],
    ["Claude Opus 5.6 and Claude Sonnet 5.6 in GitHub Copilot", "changelog"],
    ["GitHub and Studio partners announce shared runners", "changelog"],
    ["Introducing OpenAI Voyager", "blog"],
    ["Visual Studio Code 1.151 Release Notes", "release"],
  ] as const)("puts an official change before an official essay: %s", (title, sourceType) => {
    const change = entry({ source: "github-changelog", category: "copilot", sourceType, title });
    const essay = official({ title: "Lessons from a year of agents", publishedAt: jst(DIGEST_DAY, "23:00") });
    expect(ids(dayRows(build([essay, change])))).toEqual([change.id, essay.id]);
  });

  it("lists a version bump from outside the core sources after the essays", () => {
    const essay = official({ title: "Lessons from a year of agents" });
    const bump = routineBump({ publishedAt: jst(DIGEST_DAY, "23:00") });
    expect(ids(dayRows(build([bump, essay])))).toEqual([essay.id, bump.id]);
  });

  it("does not take a community post or a mere mention for an official change", () => {
    const essay = official({ title: "Lessons from a year of agents", publishedAt: jst(DIGEST_DAY, "23:00") });
    const post = community({ title: "VS Code 1.151 リリース、拡張機能を試す" });
    const talk = entry({ source: "github-changelog", category: "copilot", title: "Email notification fixes on github.com" });
    expect(ids(dayRows(build([talk, post, essay])))).toEqual([essay.id, talk.id, post.id]);
  });

  it("puts the source closest to the facts first: maker, paper, press, community", () => {
    const post = community();
    const report = press();
    const paper = entry({ sourceType: "paper", category: "research" });
    const maker = official();
    expect(ids(dayRows(build([post, report, paper, maker]))))
      .toEqual([maker.id, paper.id, report.id, post.id]);
  });

  it("puts an article before a changelog line from the same kind of source", () => {
    const line = entry({
      source: "github-changelog", sourceType: "changelog", category: "copilot",
      title: "Secret scanning finds more tokens", publishedAt: jst(DIGEST_DAY, "23:00"),
    });
    const article = official({ title: "How we keep agents safe" });
    expect(ids(dayRows(build([line, article])))).toEqual([article.id, line.id]);
  });

  it("lists otherwise equal stories newest first", () => {
    const older = official({ publishedAt: jst(DIGEST_DAY, "08:00") });
    const newer = entry({ source: "anthropic-news", publishedAt: jst(DIGEST_DAY, "20:00") });
    expect(ids(dayRows(build([older, newer])))).toEqual([newer.id, older.id]);
  });

  it("does not reward a story for being published late in the day", () => {
    const early = official({ publishedAt: jst(DIGEST_DAY, "00:05") });
    const late = community({ publishedAt: jst(DIGEST_DAY, "23:55") });
    expect(ids(dayRows(build([late, early])))).toEqual([early.id, late.id]);
  });

  it("gives the same page whatever order the data arrives in", () => {
    const entries = Array.from({ length: 14 }, (_, index) =>
      entry({ importance: index % 5 === 0 ? 3 : 2, publishedAt: jst(DIGEST_DAY, `0${index % 10}:00`) }));
    const forward = build(entries);
    const backward = build([...entries].reverse());
    expect(ids(pageRows(backward))).toEqual(ids(pageRows(forward)));
    expect(pageRows(forward).length).toBeGreaterThan(5);
  });
});

describe("one row per story", () => {
  it("merges the same announcement posted by two sources, even at High importance", () => {
    const title = "Bringing real-time security oversight to AI agents";
    const first = entry({ source: "google-keyword", title, importance: 3 });
    const second = entry({ source: "google-deepmind", title: `${title}.`, importance: 3 });
    const digest = build([first, second]);

    expect(dayRows(digest)).toHaveLength(1);
    const row = dayRows(digest)[0]!;
    expect([row.entry.id, ...row.related.map((item) => item.id)].sort())
      .toEqual([first.id, second.id].sort());
  });

  it("merges two High articles that announce one launch under different headlines", () => {
    const maker = official({ title: "Introducing GPT-7", importance: 3 });
    const report = press({ title: "OpenAI launches GPT-7", importance: 3 });
    const rows = dayRows(build([report, maker]));
    expect(ids(rows)).toEqual([maker.id]);
    expect(relatedIds(rows[0])).toEqual([report.id]);
  });

  it("merges a release and an article about the same version, official source first", () => {
    const notes = entry({
      source: "vscode-updates", sourceType: "release", category: "vscode",
      title: "Visual Studio Code 1.150",
    });
    const article = community({ title: "VS Code 1.150 マルチルート Agents" });
    const rows = dayRows(build([article, notes]));

    expect(ids(rows)).toEqual([notes.id]);
    expect(relatedIds(rows[0])).toEqual([article.id]);
  });

  it("never hides a High story behind a shared version number", () => {
    const release = official({ title: "Visual Studio Code 1.150", importance: 3 });
    const flaw = press({ title: "Critical flaw found in VS Code 1.150", importance: 3 });
    expect(ids(dayRows(build([flaw, release])))).toEqual([release.id, flaw.id]);
  });

  it("adds an article to the launch it announces, not to a sibling with the same version", () => {
    const live = official({ title: "Introducing Gemini 4 Live & Gemini 4 Live Translate", importance: 3 });
    const neon = press({ title: "Introducing Gemini 4 Neon", importance: 3 });
    const aboutNeon = community({ title: "Google introduces Gemini 4 Neon" });
    const rows = dayRows(build([aboutNeon, neon, live]));
    expect(ids(rows).sort()).toEqual([live.id, neon.id].sort());
    expect(relatedIds(rows.find((row) => row.entry.id === neon.id))).toEqual([aboutNeon.id]);
  });

  it("leaves an article on its own when two launches share the version it mentions", () => {
    const live = official({ title: "Introducing Gemini 4 Live & Gemini 4 Live Translate", importance: 3 });
    const neon = official({ title: "Introducing Gemini 4 Neon", importance: 3 });
    const inCopilot = entry({
      source: "github-changelog", sourceType: "changelog", category: "copilot",
      title: "Gemini 4 Neon is now available in GitHub Copilot",
    });
    const rows = dayRows(build([inCopilot, neon, live]));
    expect(ids(rows).sort()).toEqual([live.id, neon.id, inCopilot.id].sort());
    expect(rows.flatMap((row) => row.related)).toEqual([]);
  });

  it("does not file a lesser launch under a High one with the same version number", () => {
    const live = official({ title: "Introducing Gemini 4 Live", importance: 3 });
    const neon = entry({ source: "google-keyword", title: "Introducing Gemini 4 Neon" });
    const aboutNeon = community({ title: "Google introduces Gemini 4 Neon" });
    const rows = dayRows(build([aboutNeon, neon, live]));
    expect(ids(rows)).toEqual([live.id, neon.id]);
    expect(relatedIds(rows[1])).toEqual([aboutNeon.id]);
  });

  it("adds the articles about a launch to it, even when another High article shares the version", () => {
    const launch = official({ title: "Introducing GPT-7", importance: 3, publishedAt: jst(DIGEST_DAY, "08:00") });
    const card = official({ title: "GPT-7 System Card", importance: 3, publishedAt: jst(DIGEST_DAY, "09:00") });
    const inCopilot = entry({
      source: "github-changelog", sourceType: "changelog", category: "copilot",
      title: "GPT-7 is now available in GitHub Copilot",
    });
    const post = community({ title: "GPT-7 を触ってみた" });
    const rows = dayRows(build([post, inCopilot, card, launch]));
    expect(ids(rows)).toEqual([card.id, launch.id]);
    expect(rows.map(relatedIds)).toEqual([[], [inCopilot.id, post.id]]);
  });

  it("folds successive version bumps of one source, and reposts of them", () => {
    const newer = routineBump({ title: "OpenHands v1.57.0", publishedAt: jst(DIGEST_DAY, "18:00") });
    const older = routineBump({ title: "OpenHands v1.56.0", publishedAt: jst(DIGEST_DAY, "09:00") });
    const repost = community({ title: "OpenHands v1.56.0" });
    const rows = dayRows(build([repost, older, newer]));
    expect(ids(rows)).toEqual([newer.id]);
    expect(relatedIds(rows[0])).toEqual([older.id, repost.id]);
  });

  it("adds an article about the older of two folded releases", () => {
    const newer = routineBump({ title: "OpenHands v1.57.0", publishedAt: jst(DIGEST_DAY, "18:00") });
    const older = routineBump({ title: "OpenHands v1.56.0", publishedAt: jst(DIGEST_DAY, "09:00") });
    const post = community({ title: "OpenHands v1.56.0 を試す" });
    const rows = dayRows(build([post, older, newer]));
    expect(ids(rows)).toEqual([newer.id]);
    expect(relatedIds(rows[0])).toEqual([older.id, post.id]);
  });

  it("does not merge articles over a version that one of them only mentions", () => {
    const intro = community({ title: "Cursor Composer 2.5入門 — Opus 4.7と同等性能", importance: 3 });
    const study = community({ title: "Opus 4.7 と GPT-5.5 のレビュー特性" });
    expect(ids(dayRows(build([study, intro])))).toEqual([intro.id, study.id]);
  });

  it("does not let a round-up article chain two releases into one story", () => {
    const notes = entry({
      source: "vscode-updates", sourceType: "release", category: "vscode",
      title: "Visual Studio Code 1.150",
    });
    const roundUp = community({ title: "VS Code 1.150 と Zed 2.4 のまとめ", publishedAt: jst(DIGEST_DAY, "20:00") });
    const other = community({ title: "Zed 2.4 を試す", publishedAt: jst(DIGEST_DAY, "08:00") });
    const rows = dayRows(build([other, roundUp, notes]));
    expect(ids(rows)).toEqual([notes.id, other.id]);
    expect(relatedIds(rows[0])).toEqual([roundUp.id]);
  });

  it("keeps look-alike headlines apart", () => {
    const meta = entry({ source: "meta-newsroom", title: "Meta is signing the EU AI Act Code of Practice" });
    const google = entry({ source: "google-keyword", title: "Google is signing the EU AI Act Code of Practice" });
    expect(dayRows(build([meta, google]))).toHaveLength(2);
  });

  it.each([
    ["Visual Studio Code 1.150", ["code 1.150"]],
    ["VS Code 1.150 速報まとめ", ["code 1.150"]],
    ["Claude Opus 5.6・Sonnet 5.6リリース", ["opus 5.6", "sonnet 5.6"]],
    ["GPT\u20116.2 Cyber", ["gpt 6.2"]],
    ["Google announces Nano Banana 3", ["banana 3"]],
    ["Tool v2.4 is out", ["tool 2.4"]],
    ["ADK for Java 2.0", []],
    ["Top 10 agent patterns", []],
    ["The state of AI in 2026", []],
    ["GitHub Universe 2026 recap", []],
    ["Building agents 3 ways", []],
    ["Models deprecated on December 14, 2026", []],
    ["What shipped on Sep 3", []],
    ["Running agents on EC2", []],
    ["Our FY27 priorities", []],
    ["Copilot 3つの使い方", []],
    ["Cut costs by 40%", []],
    ["What 10 autonomous film crews taught us about agent teamwork", []],
    ["How 3 Java Champions are using GitHub Copilot", []],
    ["Try 4 new interactive experiences inside the Gemini app", []],
    ["Helping 1,000 small businesses build with AI", []],
    ["Inference 2.5x faster on a laptop", []],
    ["No version here", []],
  ])("reads product versions from %s", (title, expected) => {
    expect(namedVersionKeys(title)).toEqual(expected);
  });
});

describe("read-first picks", () => {
  it("takes three stories from different sources", () => {
    const at = (time: string, source: string) => entry({ source, publishedAt: jst(DIGEST_DAY, time) });
    const first = at("20:00", "github-copilot");
    const sameSource = at("19:00", "github-copilot");
    const second = at("18:00", "microsoft-foundry");
    const third = at("17:00", "openai-news");
    const digest = build([third, second, sameSource, first]);

    expect(ids(digest.lead)).toEqual([first.id, second.id, third.id]);
    expect(ids(digest.more)).toEqual([sameSource.id]);
  });

  it("never lets variety put a lesser story above a High one", () => {
    const highs = Array.from({ length: 3 }, () => official({ importance: 3 }));
    const lesser = [entry(), entry({ category: "copilot" })];
    const digest = build([...lesser, ...highs]);
    expect(ids(digest.lead).sort()).toEqual(highs.map((item) => item.id).sort());
    expect(ids(digest.more).sort()).toEqual(lesser.map((item) => item.id).sort());
  });

  const stories = (overrides: Partial<NormalizedEntry> = {}) => [
    community(overrides),
    community({ source: "zenn-copilot", category: "copilot", ...overrides }),
    community({ source: "qiita-mcp", category: "mcp", ...overrides }),
  ];

  it("does not lead with a plain version bump while real stories are available", () => {
    const bump = routineBump();
    const others = stories();
    const digest = build([bump, ...others]);
    expect(ids(digest.lead).sort()).toEqual(others.map((item) => item.id).sort());
    expect(ids(digest.more)).toEqual([bump.id]);
  });

  it("leads with a High version bump, unless other High stories fill the three places", () => {
    const bump = routineBump({ importance: 3 });
    expect(ids(build([...stories(), bump]).lead)[0]).toBe(bump.id);

    const others = stories({ importance: 3 });
    const digest = build([...others, bump]);
    expect(ids(digest.lead).sort()).toEqual(others.map((item) => item.id).sort());
    expect(ids(digest.more)).toEqual([bump.id]);
  });

  it("still leads with whatever a quiet day has", () => {
    const bump = routineBump();
    const digest = build([bump]);
    expect(ids(digest.lead)).toEqual([bump.id]);
    expect(digest.more).toEqual([]);
  });
});

describe("page length", () => {
  it("shows three and seven stories on a busy day, two of them from one source", () => {
    const flood = Array.from({ length: 6 }, () => entry({ source: "github-changelog", category: "copilot" }));
    const others = Array.from({ length: 14 }, () => entry());
    const digest = build([...flood, ...others]);

    expect(digest.lead).toHaveLength(3);
    expect(digest.more).toHaveLength(7);
    expect(dayRows(digest).filter((item) => item.entry.source === "github-changelog")).toHaveLength(2);
  });

  it("never drops a High story because of a cap", () => {
    const highs = Array.from({ length: 13 }, () => official({ importance: 3 }));
    const digest = build([...highs, entry(), entry()]);
    expect(dayRows(digest).filter((item) => item.entry.importance === 3)).toHaveLength(13);
  });
});

describe("important updates that arrived late", () => {
  const highOn = (day: string, overrides: Partial<NormalizedEntry> = {}) =>
    official({ importance: 3, publishedAt: jst(day), ...overrides });

  it("takes High stories first seen between 06:00 on the digest day and 06:00 the next day", () => {
    const seenAtStart = highOn("2026-12-22");
    const seenAtEnd = highOn("2026-12-21");
    const seenBefore = highOn("2026-12-22");
    const seenAfter = highOn("2026-12-22");
    const digest = build([seenAtEnd, seenAtStart, seenBefore, seenAfter], [
      event(seenAtEnd, "2026-12-23T20:59:59.999Z"),
      event(seenAtStart, jst("2026-12-23", "06:00")),
      event(seenBefore, "2026-12-22T20:59:59.999Z"),
      event(seenAfter, jst("2026-12-24", "06:00")),
    ]);
    // The order is that of the other lists, not the order of arrival.
    expect(ids(digest.late)).toEqual([seenAtStart.id, seenAtEnd.id]);
    expect(digest.late.map((item) => item.dayKey)).toEqual(["2026-12-22", "2026-12-21"]);
  });

  it("lists only stories from before the digest day", () => {
    const sameDay = highOn(DIGEST_DAY);
    const nextDay = highOn("2026-12-24");
    const digest = build([sameDay, nextDay], [
      event(sameDay, jst("2026-12-24", "05:00")),
      event(nextDay, jst("2026-12-24", "05:00")),
    ]);
    expect(ids(pageRows(digest))).toEqual([sameDay.id]);
    expect(ids(digest.lead)).toEqual([sameDay.id]);
    expect(relatedIds(digest.lead[0])).toEqual([]);
  });

  it("ignores stories published more than seven days before the digest day", () => {
    const within = highOn("2026-12-16");
    const tooOld = highOn("2026-12-15");
    const observedAt = jst("2026-12-23", "09:00");
    const digest = build([within, tooOld], [event(within, observedAt), event(tooOld, observedAt)]);
    expect(ids(digest.late)).toEqual([within.id]);
  });

  it("skips a story that another source already brought in", () => {
    const title = "Pushing the frontier of natural conversations";
    const original = highOn("2026-12-17", { source: "google-keyword", title });
    const twin = highOn("2026-12-17", { source: "google-deepmind", title });
    const digest = build([original, twin], [
      event(original, jst("2026-12-17", "20:00")),
      event(twin, jst("2026-12-23", "09:00")),
    ]);
    expect(digest.late).toEqual([]);
  });

  it("tells a late story once, with the day's lesser articles about it attached", () => {
    const launch = highOn("2026-12-22", {
      source: "google-deepmind", category: "gemini", title: "Nano Banana 3 gives creators precise control",
    });
    const recap = entry({
      source: "google-keyword", category: "gemini",
      title: "Introducing Nano Banana 3 and a fresh image experience",
    });
    const other = entry();
    const digest = build([launch, recap, other], [event(launch, jst("2026-12-23", "09:00"))]);

    expect(ids(digest.late)).toEqual([launch.id]);
    expect(relatedIds(digest.late[0])).toEqual([recap.id]);
    expect(ids(dayRows(digest))).toEqual([other.id]);
  });

  it("joins a late twin to the High story of the day instead of listing it", () => {
    const title = "Pushing the frontier of natural conversations";
    const today = official({ title, importance: 3 });
    const twin = highOn("2026-12-22", { source: "google-deepmind", title });
    const digest = build([today, twin], [event(twin, jst("2026-12-23", "09:00"))]);

    expect(digest.late).toEqual([]);
    expect(ids(digest.lead)).toEqual([today.id]);
    expect(relatedIds(digest.lead[0])).toEqual([twin.id]);
  });

  it("finds the live article by address when its id changed, and skips one that is gone", () => {
    const renamed = highOn("2026-12-22", { id: "new-id" });
    const gone = highOn("2026-12-22");
    const observedAt = jst("2026-12-23", "09:00");
    const digest = build([renamed], [
      event(renamed, observedAt, { id: "old-id" }),
      event(gone, observedAt),
    ]);
    expect(ids(digest.late)).toEqual(["new-id"]);
  });

  it("does not list an article that is no longer High", () => {
    const lowered = highOn("2026-12-22", { importance: 2 });
    expect(build([lowered], [event(lowered, jst("2026-12-23", "09:00"))]).late).toEqual([]);
  });

  /** Every edition a reader would open at `hour` over the following days. */
  function editionsShowing(story: NormalizedEntry, observedAt: string, hour: number): number {
    let shown = 0;
    for (let day = 0; day < 12; day += 1) {
      const openedAt = Date.parse(jst("2026-12-02", "00:00")) + day * DAY + hour * HOUR;
      if (Date.parse(observedAt) > openedAt) continue;
      const digest = build([story], [event(story, observedAt)], new Date(openedAt).toISOString());
      if (ids([...digest.lead, ...digest.more, ...digest.late]).includes(story.id)) shown += 1;
    }
    return shown;
  }

  it("shows every High story to a daily reader: exactly once at 06:00, at least once later", () => {
    const publishedFrom = Date.parse(jst("2026-12-01", "00:30"));
    let checked = 0;
    for (let publishHour = 0; publishHour < 24; publishHour += 5) {
      for (let delay = 0; delay <= 6 * 24; delay += 5) {
        const publishedAt = new Date(publishedFrom + publishHour * HOUR).toISOString();
        const observedAt = new Date(Date.parse(publishedAt) + delay * HOUR).toISOString();
        const story = official({ importance: 3, publishedAt });
        const label = `published ${publishedAt}, first seen ${observedAt}`;
        expect(editionsShowing(story, observedAt, 6), label).toBe(1);
        expect(editionsShowing(story, observedAt, 8), label).toBeGreaterThanOrEqual(1);
        checked += 1;
      }
    }
    expect(checked).toBeGreaterThan(100);
  });
});

describe("quiet days", () => {
  it("adds dated updates from the previous three days", () => {
    const today = entry();
    const yesterday = entry({ publishedAt: jst("2026-12-22") });
    const threeDaysBack = entry({ publishedAt: jst("2026-12-20"), importance: 3 });
    const tooOld = entry({ publishedAt: jst("2026-12-19"), importance: 3 });
    const digest = build([today, yesterday, threeDaysBack, tooOld]);

    expect(ids(digest.catchUp)).toEqual([threeDaysBack.id, yesterday.id]);
    expect(digest.catchUp.map((item) => item.dayKey)).toEqual(["2026-12-20", "2026-12-22"]);
  });

  it.each([[4, 1], [5, 0]])("with %i stories of its own, a day gets %i earlier ones", (own, extra) => {
    const today = Array.from({ length: own }, () => entry());
    const older = entry({ publishedAt: jst("2026-12-22"), importance: 3 });
    expect(build([...today, older]).catchUp).toHaveLength(extra);
  });

  it("limits the extra list and never repeats a story that is already on the page", () => {
    const title = "The same announcement twice";
    const today = entry({ title });
    const repeat = entry({ title, publishedAt: jst("2026-12-22"), importance: 3 });
    const older = Array.from({ length: 9 }, () =>
      entry({ publishedAt: jst("2026-12-21"), importance: 3 }));
    const digest = build([today, repeat, ...older]);

    // High stories had their place on the page of their own day.
    expect(digest.catchUp).toHaveLength(5);
    expect(ids(digest.catchUp)).not.toContain(repeat.id);
  });

  it("lets the High article stand for its story in the extra list", () => {
    const lesser = official({ title: "Introducing GPT-7", publishedAt: jst("2026-12-22") });
    const high = press({ title: "OpenAI launches GPT-7", publishedAt: jst("2026-12-22"), importance: 3 });
    const digest = build([lesser, high]);
    expect(ids(digest.catchUp)).toEqual([high.id]);
    expect(relatedIds(digest.catchUp[0])).toEqual([lesser.id]);
  });

  it("leaves an earlier version out of the extra list when the day has a newer one", () => {
    const newer = routineBump({ title: "OpenHands v1.57.0" });
    const older = routineBump({ title: "OpenHands v1.56.0", publishedAt: jst("2026-12-22") });
    const other = community({ publishedAt: jst("2026-12-21") });
    expect(ids(build([newer, older, other]).catchUp)).toEqual([other.id]);
  });

  it("keeps an earlier story that only shares a number with the page, or a mention in a merged article", () => {
    const live = official({ title: "Introducing Gemini 4 Live", importance: 3 });
    const notes = entry({
      source: "vscode-updates", sourceType: "release", category: "vscode",
      title: "Visual Studio Code 1.150",
    });
    const roundUp = community({ title: "VS Code 1.150 と Zed 2.4 のまとめ" });
    const neon = entry({
      source: "google-keyword", title: "Introducing Gemini 4 Neon", publishedAt: jst("2026-12-22"),
    });
    const zed = community({ title: "Zed 2.4 を試す", publishedAt: jst("2026-12-22") });
    const digest = build([live, notes, roundUp, neon, zed]);
    expect(ids(dayRows(digest))).toEqual([live.id, notes.id]);
    expect(ids(digest.catchUp)).toEqual([neon.id, zed.id]);
  });

  it("does not repeat a late story in the extra list", () => {
    const story = official({ importance: 3, publishedAt: jst("2026-12-22") });
    const digest = build([story], [event(story, jst("2026-12-23", "09:00"))]);
    expect(ids(digest.late)).toEqual([story.id]);
    expect(digest.catchUp).toEqual([]);
  });

  it("does not repeat an article that was merged into a row, however it got there", () => {
    const high = { importance: 3, clusterId: "voyager" } as const;
    const today = official({ title: "Introducing Voyager", ...high });
    const sameCluster = press({ title: "Meet Voyager", publishedAt: jst("2026-12-22"), ...high });
    const repost = community({ title: "Meet Voyager", publishedAt: jst("2026-12-21"), importance: 3 });
    const seen = jst("2026-12-23", "09:00");
    const digest = build([today, sameCluster, repost], [event(sameCluster, seen), event(repost, seen)]);

    expect(ids(pageRows(digest))).toEqual([today.id]);
    expect(relatedIds(digest.lead[0])).toEqual([sameCluster.id, repost.id]);
  });

  it("returns an empty page when there is nothing to say", () => {
    expect(build([])).toEqual({
      dayKey: DIGEST_DAY, publishedCount: 0, pendingCount: 0,
      lead: [], late: [], more: [], catchUp: [],
    });
  });
});

describe("the sentence under the page title", () => {
  it.each([
    {
      ready: 23, pending: 6, picked: 10,
      ja: "この日に公開された記事23件から10件を選びました。ほかに6件が要約を準備中です。",
      en: "10 picked from the 23 articles published that day. 6 more are still being summarized.",
    },
    {
      ready: 2, pending: 1, picked: 1,
      ja: "この日に公開された記事2件から1件を選びました。ほかに1件が要約を準備中です。",
      en: "1 picked from the 2 articles published that day. 1 more is still being summarized.",
    },
    {
      ready: 5, pending: 0, picked: 5,
      ja: "この日に公開された記事は5件です。",
      en: "5 articles were published that day.",
    },
    {
      ready: 1, pending: 0, picked: 0,
      ja: "この日に公開された記事は1件です。",
      en: "1 article was published that day.",
    },
    {
      ready: 0, pending: 4, picked: 0,
      ja: "この日に公開された記事4件は、要約を準備中です。",
      en: "The 4 articles published that day are still being summarized.",
    },
    {
      ready: 0, pending: 1, picked: 0,
      ja: "この日に公開された記事1件は、要約を準備中です。",
      en: "The one article published that day is still being summarized.",
    },
    {
      ready: 0, pending: 0, picked: 0,
      ja: "この日の記事は、まだ届いていません。",
      en: "No articles from that day have arrived so far.",
    },
  ])("$ready readable, $pending pending, $picked picked", ({ ready, pending, picked, ja, en }) => {
    const rows = Array.from({ length: picked }, () => ({
      entry: entry(), dayKey: DIGEST_DAY, related: [],
    }));
    expect(digestCountText({
      publishedCount: ready + pending,
      pendingCount: pending,
      lead: rows.slice(0, 3),
      more: rows.slice(3),
    })).toEqual({ ja, en });
  });
});

describe("link to the full day", () => {
  const timeline = [
    entry({ publishedAt: jst("2026-12-24") }),
    entry({ publishedAt: jst("2026-12-24") }),
    entry({ publishedAt: jst(DIGEST_DAY) }),
    entry({ publishedAt: jst("2026-12-22") }),
  ];

  it("points at the timeline page that holds the first article of that day", () => {
    expect(digestDayHref(timeline, DIGEST_DAY, 30)).toBe("/#hd-day-2026-12-23");
    expect(digestDayHref(timeline, DIGEST_DAY, 2)).toBe("/page/2/#hd-day-2026-12-23");
  });

  it("has no link for a day without articles", () => {
    expect(digestDayHref(timeline, "2026-12-21", 30)).toBeNull();
  });

  it("looks past articles that the timeline hides by default", () => {
    const hidden = entry({ publishedAt: jst(DIGEST_DAY, "23:00"), category: "local-llm" });
    const withHidden = [timeline[0]!, hidden, ...timeline.slice(2)];
    expect(digestDayHref(withHidden, DIGEST_DAY, 2)).toBe("/page/2/#hd-day-2026-12-23");
    expect(digestDayHref([timeline[0]!, hidden], DIGEST_DAY, 30)).toBeNull();
  });
});
