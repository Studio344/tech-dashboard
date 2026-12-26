/**
 * tests/web-bodies.test.ts
 *
 * web/src/lib/bodies.ts のユニットテスト (LL-115)。実storageの
 * legacy/shard modeに依存しないfixtureで本文ルックアップを検証する。
 */
import { describe, it, expect } from "vitest";
import { isFillerBodyRecord, isRealBodyRecord } from "../web/src/lib/body-quality.ts";

const fixture = {
  generatedAt: "2026-01-01T00:00:00.000Z",
  count: 5,
  bodies: {
    "real-1": {
      bodyJa: "これは実際の日本語本文です。複数段落あります。",
      bodyEn: "This is a real English body with multiple paragraphs.",
      model: "claude-opus-4.8",
      generatedAt: "2026-01-01T00:00:00.000Z",
    },
    "empty-1": { bodyJa: "", bodyEn: "" },
    "filler-1": {
      bodyJa: "このエントリでは、元記事の要約と収集時のメタデータから補っています。",
      bodyEn: "This note is completed from the existing summary and collection metadata.",
      model: "legacy-import",
    },
    // The already-published fabrication case: a real-looking body whose
    // entry carries no source excerpt at all (53 such pages are live).
    "ungrounded-empty": {
      bodyJa: "Gemini 3.7 Flash は推論速度を大幅に改善したと説明されている。",
      bodyEn: "Gemini 3.7 Flash is described as a substantial latency improvement.",
      model: "claude-opus-4.8",
    },
    // Same, from an excerpt too short to support long-form prose.
    "ungrounded-short": {
      bodyJa: "短い断片から生成された本文です。",
      bodyEn: "A body generated from a fragment.",
      model: "claude-opus-4.8",
    },
  },
};

const {
  articleBodyState, bodyForEntry, bodyForEntryIn, hasRealBody, isWaitingForBody, BODIES, BODIES_COUNT,
} = await import("../web/src/lib/bodies.ts");
const bodyForFixture = (entry: Parameters<typeof bodyForEntryIn>[0]) =>
  bodyForEntryIn(entry, fixture.bodies);
const fixtureHasRealBody = (entry: Parameters<typeof bodyForEntryIn>[0]) =>
  bodyForFixture(entry) !== null;

const GROUNDED_SNIPPET =
  "The source walks through the release, the behavior it changes, and the platforms it supports.";

function src(id: string, over: { title?: string; contentSnippet?: string } = {}) {
  return {
    id,
    title: over.title ?? `Title ${id}`,
    contentSnippet: over.contentSnippet ?? GROUNDED_SNIPPET,
  };
}

describe("bodyForEntryIn (LL-115)", () => {
  it("実 body + 実 snippet の entry は BodyRecord を返す", () => {
    const b = bodyForFixture(src("real-1"));
    expect(b).not.toBeNull();
    expect(b?.bodyJa).toContain("日本語本文");
    expect(b?.bodyEn).toContain("real English body");
    expect(b?.model).toBe("claude-opus-4.8");
  });

  it("存在しない id は null", () => {
    expect(bodyForFixture(src("missing"))).toBeNull();
  });

  it("空 body の id は null", () => {
    expect(bodyForFixture(src("empty-1"))).toBeNull();
  });

  it("legacy filler body の id は null (本物ではない)", () => {
    expect(bodyForFixture(src("filler-1"))).toBeNull();
  });

  it("contentSnippet が空の entry は body があっても描画しない", () => {
    expect(
      bodyForFixture(src("ungrounded-empty", {
        title: "Introducing Gemini 3.7 Flash",
        contentSnippet: "",
      })),
    ).toBeNull();
  });

  it("断片しかない contentSnippet の entry は body があっても描画しない", () => {
    expect(
      bodyForFixture(src("ungrounded-short", { contentSnippet: "Read more" })),
    ).toBeNull();
  });

  it("contentSnippet がタイトルの echo なら描画しない", () => {
    expect(
      bodyForFixture(src("real-1", {
        title: "Ollama Releases v0.33.0-rc2 for testing",
        contentSnippet: "Ollama Releases v0.33.0-rc2 for testing",
      })),
    ).toBeNull();
  });
});

describe("body lookup classification (LL-115)", () => {
  it("実 body + 実 snippet なら true", () => {
    expect(fixtureHasRealBody(src("real-1"))).toBe(true);
  });
  it("無い / 空 / filler / 出典未裏付け は false", () => {
    expect(fixtureHasRealBody(src("missing"))).toBe(false);
    expect(fixtureHasRealBody(src("empty-1"))).toBe(false);
    expect(fixtureHasRealBody(src("filler-1"))).toBe(false);
    expect(fixtureHasRealBody(src("ungrounded-empty", { contentSnippet: "" }))).toBe(false);
  });
  it("production wrappers read the active storage without changing the shared guard", () => {
    const entry = src(Object.keys(BODIES)[0] ?? "missing");
    expect(bodyForEntry(entry)).toEqual(bodyForEntryIn(entry, BODIES));
    expect(hasRealBody(entry)).toBe(bodyForEntryIn(entry, BODIES) !== null);
  });
});

describe("articleBodyState", () => {
  it("本文があれば pending ID より ready を優先する", () => {
    const entry = src("real-1");
    expect(articleBodyState(entry, bodyForFixture(entry), ["real-1"])).toBe("ready");
  });

  it("本文なしで enqueue 成功 ID に含まれる場合だけ queued にする", () => {
    expect(articleBodyState(src("missing"), null, ["other", "missing"])).toBe("queued");
  });

  it("enqueue の証拠がない本文なし記事は summary-only にする", () => {
    expect(articleBodyState(src("missing"), null, ["other"])).toBe("summary-only");
    expect(articleBodyState(src("missing"), null, undefined)).toBe("summary-only");
  });

  it("出典が裏付けない entry は pending ID に残っていても queued と言わない", () => {
    expect(
      articleBodyState(src("missing", { contentSnippet: "" }), null, ["missing"]),
    ).toBe("summary-only");
  });
});

describe("articleBodyState: waiting (本文なしの理由を正直に言い分ける)", () => {
  const facts = {
    queueEnabled: true,
    inLiveIndex: true,
    hasBilingualSummary: true,
    importance: 2,
    publishedAt: "2026-12-20T00:00:00.000Z",
    now: "2026-12-26T00:00:00.000Z",
    retentionDays: 30,
    budgetEvictedIds: [] as string[],
  };
  const state = (over: Partial<typeof facts> & { evergreen?: boolean } = {}, snippet?: string) =>
    articleBodyState(src("missing", snippet === undefined ? {} : { contentSnippet: snippet }), null, [], { ...facts, ...over });

  it("生成対象で本文がまだ無い記事は waiting", () => {
    expect(state()).toBe("waiting");
    expect(isWaitingForBody(src("missing"), facts)).toBe(true);
  });

  it("本文があれば ready、投入済みなら queued が先に立つ", () => {
    const entry = src("real-1");
    expect(articleBodyState(entry, bodyForFixture(entry), [], facts)).toBe("ready");
    expect(articleBodyState(src("missing"), null, ["missing"], facts)).toBe("queued");
  });

  it("Publisher が生成に回さない記事は waiting と言わない", () => {
    expect(state({ queueEnabled: false }), "本文生成が止まっている").toBe("summary-only");
    expect(state({ inLiveIndex: false }), "月別アーカイブへ移った記事").toBe("summary-only");
    expect(state({ hasBilingualSummary: false }), "要約が両言語そろっていない").toBe("summary-only");
    expect(state({}, ""), "出典の抜粋が無い").toBe("summary-only");
    expect(state({ budgetEvictedIds: ["missing"] }), "容量の都合で外された").toBe("summary-only");
  });

  it("重要度 1 は保持期間内だけ、重要度 2 以上と evergreen は期間を問わず waiting", () => {
    expect(state({ importance: 1 })).toBe("waiting");
    expect(state({ importance: 1, publishedAt: "2026-11-26T00:00:00.000Z" }), "ちょうど 30 日").toBe("waiting");
    expect(state({ importance: 1, publishedAt: "2026-11-25T23:59:59.000Z" })).toBe("summary-only");
    expect(state({ importance: 2, publishedAt: "2026-01-01T00:00:00.000Z" })).toBe("waiting");
    expect(state({ importance: 1, evergreen: true, publishedAt: "2026-01-01T00:00:00.000Z" })).toBe("waiting");
  });

  it("日付や保持日数が読めなければ約束しない", () => {
    expect(state({ importance: 1, publishedAt: "" })).toBe("summary-only");
    expect(state({ importance: 1, now: "not a date" })).toBe("summary-only");
    expect(state({ importance: 1, retentionDays: 0 })).toBe("summary-only");
  });

  it("キューの情報を渡さない呼び出しは従来どおり summary-only", () => {
    expect(articleBodyState(src("missing"), null, [])).toBe("summary-only");
  });
});

describe("BODIES_COUNT", () => {
  it("payload の count を反映する", () => {
    expect(BODIES_COUNT).toBe(Object.keys(BODIES).length);
  });
});

describe("isRealBodyRecord (body-quality)", () => {
  // body-quality.ts imports no data artifact, so route policy
  // (detail-indexability.ts), these unit tests, and the Playwright publisher
  // spec all apply the identical predicate without loading the 9MB
  // the active legacy/shard artifact. That shared definition is the point of the module.
  it("rejects missing, empty, and whitespace-only records", () => {
    expect(isRealBodyRecord(undefined)).toBe(false);
    expect(isRealBodyRecord(null)).toBe(false);
    expect(isRealBodyRecord({ bodyJa: "", bodyEn: "" })).toBe(false);
    expect(isRealBodyRecord({ bodyJa: "  ", bodyEn: "\n" })).toBe(false);
  });

  it("rejects legacy deterministic filler in either language", () => {
    expect(
      isRealBodyRecord({
        bodyJa: "このエントリでは、元記事の要約と収集時のメタデータから補っています。",
        bodyEn: "",
      }),
    ).toBe(false);
    expect(
      isRealBodyRecord({
        bodyJa: "",
        bodyEn: "This note is completed from the existing summary and collection metadata.",
      }),
    ).toBe(false);
  });

  it("accepts a record with real prose in one language", () => {
    expect(isRealBodyRecord({ bodyJa: "実本文。", bodyEn: "" })).toBe(true);
    expect(isFillerBodyRecord({ bodyJa: "実本文。", bodyEn: "real." })).toBe(false);
  });

  it("rejects a record whose present language is truncated mid-sentence", () => {
    // 2026-08-29 audit: 16.9% of indexable-lane bodies ended mid-word from
    // max_tokens exhaustion. A truncated language disqualifies the record.
    expect(isRealBodyRecord({ bodyJa: "完成した本文である。", bodyEn: "cut mid-sent" })).toBe(false);
    expect(isRealBodyRecord({ bodyJa: "途中で切れた本文", bodyEn: "A finished body." })).toBe(false);
  });
});
