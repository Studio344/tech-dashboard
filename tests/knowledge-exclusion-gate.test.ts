/**
 * Knowledge exclusions (issue #237) on both sides of the listing gate, with
 * fixed fixtures. tests/knowledge-eligibility-artifacts.test.ts runs the same
 * check on stored data, where the mix changes with every publish: on
 * 2026-12-31 an exclusion collected minutes earlier (no summary, no body yet)
 * failed main CI because that test expected it on every listing.
 */
import { describe, expect, it, vi } from "vitest";

const LISTINGS = [
  "listing / search corpus",
  "Timeline",
  "category page agent-fw",
  "tag listing aws",
  "tag listing bedrock",
];

function exclusion(id: string, overrides: Record<string, unknown> = {}) {
  const title = `Amazon SageMaker feature ${id} is now available`;
  return {
    id,
    source: "aws-ml-blog",
    sourceType: "blog",
    url: `https://aws.amazon.com/blogs/machine-learning/${id}/`,
    title,
    titleJa: `SageMaker の新機能 ${id} が利用可能に`,
    titleEn: title,
    summaryJa: "推論構成の推奨機能が HyperPod クラスターで使えるようになり、候補の構成を実測して順位付けする。",
    summaryEn: "Inference recommendations now run on HyperPod clusters and rank candidate configurations by benchmark.",
    contentSnippet:
      "Inference recommendations now run on your clusters. A job benchmarks candidate serving configurations and returns a ranked manifest for each one.",
    lang: "en",
    publishedAt: "2026-12-30T23:30:18.000Z",
    collectedAt: "2026-12-31T04:30:44.000Z",
    tags: ["aws", "bedrock"],
    category: "agent-fw",
    importance: 1,
    archiveTier: "hot",
    evergreen: true,
    knowledgeEligible: false,
    ...overrides,
  };
}

/** The state 0fea5701e0ee1939 was in: placeholder JA summary, EN title echo, no body. */
const pendingSummary = (id: string) => ({
  titleJa: "",
  summaryJa:
    `このエントリは aws-ml-blog から収集した agent-fw 領域の最新アップデートです。原題:「Amazon SageMaker feature ${id} is now available」。AI による日本語要約は次回以降の Worker run で生成されます。`,
  summaryEn: `Amazon SageMaker feature ${id} is now available`,
});

const READY = exclusion("ready");
const PENDING = exclusion("just-collected", pendingSummary("just-collected"));
const BODYLESS = exclusion("summary-only");
const SUMMARYLESS = exclusion("body-only", pendingSummary("body-only"));
const HELD = [PENDING, BODYLESS, SUMMARYLESS];
const FIXTURES = [READY, ...HELD];

vi.mock("../data/index.json", () => ({
  default: { generatedAt: "2026-12-31T04:31:04.000Z", count: FIXTURES.length, entries: FIXTURES },
}));
vi.mock("../web/src/lib/bodies.ts", () => ({
  hasRealBody: (entry: { id: string }) => !["just-collected", "summary-only"].includes(entry.id),
}));

const { isPastListingGate, liveSurfaceViolations } = await import("./knowledge-exclusion-surfaces.ts");
const { RAW_ENTRIES } = await import("../web/src/lib/data.ts");

const ARCHIVED = new Set(FIXTURES.map((entry) => entry.id));
const stored = (id: string) => RAW_ENTRIES.find((entry) => entry.id === id)!;

describe("an exclusion past the listing gate", () => {
  it("is on every non-Knowledge surface", () => {
    expect(isPastListingGate(stored(READY.id))).toBe(true);
    expect(liveSurfaceViolations(stored(READY.id), ARCHIVED)).toEqual([]);
  });

  it("is reported for every surface it loses", () => {
    // Same content, but no collection holds this id: nothing may be excused.
    const lost = { ...stored(READY.id), id: "lost" };
    expect(isPastListingGate(lost)).toBe(true);
    expect(liveSurfaceViolations(lost, ARCHIVED)).toEqual([
      ...LISTINGS,
      "detail route",
      "monthly archive record",
    ]);
  });

  it("is reported when a single listing misses it", () => {
    const entry = { ...stored(READY.id), tags: ["aws", "unlisted-tag"] };
    expect(liveSurfaceViolations(entry, ARCHIVED)).toEqual(["tag listing unlisted-tag"]);
  });
});

describe("an exclusion held by the listing gate", () => {
  it.each(HELD.map((entry) => entry.id))("%s is not required on any listing", (id) => {
    expect(isPastListingGate(stored(id))).toBe(false);
    expect(liveSurfaceViolations(stored(id), ARCHIVED)).toEqual([]);
  });

  it("still has to keep its page and archive record", () => {
    const lost = { ...stored(PENDING.id), id: "lost" };
    expect(liveSurfaceViolations(lost, ARCHIVED)).toEqual(["detail route", "monthly archive record"]);
  });

  it("is reported when a listing shows it anyway", () => {
    // Held content under the id every listing carries.
    const leaked = { ...stored(PENDING.id), id: READY.id, summaryJa: "", summaryEn: "" };
    expect(isPastListingGate(leaked)).toBe(false);
    expect(liveSurfaceViolations(leaked, ARCHIVED)).toEqual(
      LISTINGS.map((surface) => `(held by the listing gate but on ${surface})`),
    );
  });
});
