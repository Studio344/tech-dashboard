import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";

import { canonicalUrlKey } from "../harness/pipeline/url.ts";
import { hasRealBody } from "../web/src/lib/bodies.ts";
import {
  ARCHIVE_BY_MONTH,
  getMonth,
} from "../web/src/lib/archive.ts";
import {
  COLD_ARCHIVE_SEARCH_PAYLOAD,
  COLD_ARCHIVE_SEARCH_RECORDS,
  COLD_ARCHIVE_SEARCH_SERIALIZED,
} from "../web/src/lib/cold-archive-search.ts";
import {
  canonicalArchiveSearchKey,
  COLD_ARCHIVE_SEARCH_MAX_BYTES,
  COLD_ARCHIVE_SEARCH_WARN_BYTES,
  coldArchiveAnchorId,
  coldArchiveRecordMatchesQuery,
  coldArchiveRecordToSearchItem,
  createColdArchiveSearchRecord,
  encodeColdArchiveSearchPayload,
  parseColdArchiveSearchPayload,
  type ColdArchiveSearchRecord,
  type ColdArchiveSearchWirePayload,
} from "../web/src/lib/cold-archive-search-core.ts";
import { GET } from "../web/src/pages/cold-archive-search.json.ts";

describe("cold archive search core", () => {
  const base = {
    id: "legacy-source-id",
    url: "https://www.example.com/releases/agent?utm_source=feed",
    month: "2026-04",
    archiveTier: "cold" as const,
    titleJa: "エージェント評価の更新",
    titleEn: "Agent evaluation update",
    tags: ["agent", "benchmark"],
    source: "example-releases",
    category: "agent-fw",
    authority: "official" as const,
    importance: 2 as const,
    publishedAt: "2026-04-20T00:00:00.000Z",
  };

  it("derives a stable anchor from canonical URL identity rather than entry id", () => {
    const replacement = {
      ...base,
      id: "replacement-source-id",
      url: "https://example.com/releases/agent",
    };

    expect(canonicalArchiveSearchKey(base.url)).toBe(canonicalUrlKey(base.url));
    expect(canonicalArchiveSearchKey(replacement.url)).toBe(canonicalUrlKey(replacement.url));
    expect(coldArchiveAnchorId(base.url)).toBe(coldArchiveAnchorId(replacement.url));
    expect(coldArchiveAnchorId(base.url)).toMatch(/^archive-entry-[a-f0-9]{16}$/);
  });

  it.each([
    [
      "mobile YouTube alias",
      "https://m.youtube.com/watch?v=x",
      "youtube.com/watch?v=x",
    ],
    [
      "Medium Netflix publication alias",
      "https://medium.com/netflix-techblog/foo?source=rss----2615bd06b42e---4",
      "netflixtechblog.com/foo",
    ],
    [
      "Netflix custom domain",
      "https://netflixtechblog.com/foo/",
      "netflixtechblog.com/foo",
    ],
    [
      "tracking parameters",
      "https://www.example.com/a/?utm_source=x&ref=feed&b=2&a=1",
      "example.com/a?a=1&b=2",
    ],
  ])(
    "keeps fixed canonical parity for %s",
    (_label, input, expected) => {
      expect(canonicalArchiveSearchKey(input)).toBe(expected);
      expect(canonicalUrlKey(input)).toBe(expected);
    },
  );

  it("keeps alias-equivalent URLs on the same stable anchor", () => {
    expect(coldArchiveAnchorId("https://m.youtube.com/watch?v=x")).toBe(
      coldArchiveAnchorId("https://youtube.com/watch?v=x"),
    );
    expect(
      coldArchiveAnchorId(
        "https://medium.com/netflix-techblog/foo?source=rss----2615bd06b42e---4",
      ),
    ).toBe(coldArchiveAnchorId("https://netflixtechblog.com/foo/"));
  });

  it("projects cold entries to their final month anchor and matches title or exact tag", () => {
    const record = createColdArchiveSearchRecord(base);

    expect(record).not.toBeNull();
    expect(record).toMatchObject({
      entryId: base.id,
      archiveMonth: "2026-04",
      href: `/archive/2026-04/#${coldArchiveAnchorId(base.url)}`,
      resultKind: "cold-archive",
    });
    expect(coldArchiveRecordMatchesQuery(record!, "評価")).toBe(true);
    expect(coldArchiveRecordMatchesQuery(record!, "agent evaluation")).toBe(true);
    expect(coldArchiveRecordMatchesQuery(record!, "BENCHMARK")).toBe(true);
    expect(coldArchiveRecordMatchesQuery(record!, "bench")).toBe(false);
    expect(coldArchiveRecordMatchesQuery(record!, "unrelated")).toBe(false);
  });

  it("never creates search records for addressable or dropped entries", () => {
    for (const archiveTier of ["hot", "warm", "dropped"] as const) {
      expect(createColdArchiveSearchRecord({ ...base, archiveTier })).toBeNull();
    }
  });

  it("preserves an empty native-language title for truthful client fallback", () => {
    const record = createColdArchiveSearchRecord({
      ...base,
      titleJa: "",
      titleEn: "English-only archive title",
    });

    expect(record?.titleJa).toBe("");
    expect(record?.titleEn).toBe("English-only archive title");
  });

  // issue #253: 元記事や RSS から貼り付けたタイトルで検索できること。live 側は
  // Pagefind の titleRaw meta で対応済みで、cold-archive も同じ条件に揃える。
  it("訳と食い違う生タイトルを載せ、貼り付け検索で一致する", () => {
    const rawTitle = "Agent evaluation update, rewritten upstream";
    const record = createColdArchiveSearchRecord({ ...base, title: rawTitle });

    expect(record?.titleRaw).toBe(rawTitle);
    expect(coldArchiveRecordMatchesQuery(record!, rawTitle)).toBe(true);
    // 既存の訳ベースの一致は維持する
    expect(coldArchiveRecordMatchesQuery(record!, "エージェント評価の更新")).toBe(true);
  });

  it("生タイトルが訳と一致する場合は payload を膨らませない", () => {
    // cold-archive payload は COLD_ARCHIVE_SEARCH_MAX_BYTES の予算があるため、
    // 冗長な重複は載せない (実測: 1064 record 中 titleRaw を持つのは 1 件)。
    expect(createColdArchiveSearchRecord({ ...base, title: base.titleJa })?.titleRaw)
      .toBeUndefined();
    expect(createColdArchiveSearchRecord({ ...base, title: base.titleEn })?.titleRaw)
      .toBeUndefined();
    expect(createColdArchiveSearchRecord({ ...base, title: "  " })?.titleRaw)
      .toBeUndefined();
    expect(createColdArchiveSearchRecord(base)?.titleRaw).toBeUndefined();
  });
});

describe("cold archive search wire format", () => {
  const generatedAt = "2026-12-25T00:00:00.000Z";
  // Entries and rows are separate literals: an encoder and a parser that swap
  // the same two columns would still round-trip.
  const entries: ColdArchiveSearchRecord[] = [
    {
      anchorId: "archive-entry-0123456789abcdef",
      archiveMonth: "2026-05",
      href: "/archive/2026-05/#archive-entry-0123456789abcdef",
      resultKind: "cold-archive",
      titleJa: "エージェント評価の更新",
      titleEn: "Agent evaluation update",
      titleRaw: "Agent evaluation update, rewritten upstream",
      tags: ["agent", "benchmark"],
      source: "example-releases",
      category: "agent-fw",
      authority: "official",
      importance: 3,
      publishedDay: "2026-05-02",
    },
    {
      anchorId: "archive-entry-00000000000000ff",
      archiveMonth: "2026-04",
      href: "/archive/2026-04/#archive-entry-00000000000000ff",
      resultKind: "cold-archive",
      titleJa: "",
      titleEn: "English-only archive title",
      tags: [],
      source: "example-blog",
      category: "agent-fw",
      authority: "community",
      importance: 1,
      publishedDay: "2026-04-20",
    },
    {
      anchorId: "archive-entry-fedcba9876543210",
      archiveMonth: "2026-04",
      href: "/archive/2026-04/#archive-entry-fedcba9876543210",
      resultKind: "cold-archive",
      titleJa: "検索評価の論文",
      titleEn: "A paper on retrieval evaluation",
      tags: ["benchmark", "rag"],
      source: "example-releases",
      category: "research",
      authority: "paper",
      importance: 2,
      publishedDay: "2026-04-20",
    },
  ];
  const wirePayload = (): ColdArchiveSearchWirePayload => ({
    schemaVersion: 3,
    generatedAt,
    count: 3,
    months: ["2026-05", "2026-04"],
    sources: ["example-releases", "example-blog"],
    categories: ["agent-fw", "research"],
    authorities: ["official", "community", "paper"],
    tags: ["agent", "benchmark", "rag"],
    rows: [
      [
        "0123456789abcdef", 0, "2026-05-02",
        "エージェント評価の更新", "Agent evaluation update", [0, 1],
        0, 0, 0, 3, "Agent evaluation update, rewritten upstream",
      ],
      [
        "00000000000000ff", 1, "2026-04-20",
        "", "English-only archive title", [],
        1, 0, 1, 1,
      ],
      [
        "fedcba9876543210", 1, "2026-04-20",
        "検索評価の論文", "A paper on retrieval evaluation", [1, 2],
        0, 1, 2, 2,
      ],
    ],
  });

  it("encodes build records into exact rows and dictionaries without entry ids", () => {
    const buildRecords = entries.map((entry, index) => ({
      ...entry,
      entryId: `build-only-${index}`,
    }));

    expect(encodeColdArchiveSearchPayload(buildRecords, generatedAt))
      .toStrictEqual(wirePayload());
  });

  it("parses rows back into the records the client searches", () => {
    expect(parseColdArchiveSearchPayload(wirePayload())).toStrictEqual({
      schemaVersion: 3,
      generatedAt,
      count: 3,
      entries,
    });
  });

  type Mutation = (payload: any) => unknown;
  const setCell = (cell: number, value: unknown): Mutation =>
    (payload) => (payload.rows[0][cell] = value);
  const indexCells = {
    months: 1,
    tags: 5,
    sources: 6,
    categories: 7,
    authorities: 8,
  };
  // The dictionary length is the first index that is out of range.
  const badIndexes = Object.entries(indexCells).flatMap(([dictionary, cell]) =>
    [-1, "length", 0.5, "0", null].map((bad): [string, Mutation] => [
      `${JSON.stringify(bad)} as an index into ${dictionary}`,
      (payload) => {
        const index = bad === "length" ? payload[dictionary].length : bad;
        payload.rows[0][cell] = dictionary === "tags" ? [index] : index;
      },
    ]),
  );

  const rejections: Array<[string, Mutation]> = [
    ["the previous schema version", (payload) => (payload.schemaVersion = 2)],
    ["a count that differs from the rows", (payload) => (payload.count = 2)],
    ["a row of 9 cells", (payload) => payload.rows[1].pop()],
    ["a row of 12 cells", (payload) => payload.rows[0].push("extra")],
    ["a hash that is too short", setCell(0, "0123456789abcde")],
    ["a hash that is not lowercase hex", setCell(0, "0123456789ABCDEF")],
    ["a hash that kept its anchor prefix", setCell(0, "archive-entry-0123456789abcdef")],
    ["a hash that is not a string", setCell(0, 1234567890123456)],
    ["an unpadded day", setCell(2, "2026-5-2")],
    ["a day with a time", setCell(2, "2026-05-02T00:00:00.000Z")],
    // A one-item list turns into a matching string, so only a type check stops it.
    ["a day that is not a string", setCell(2, ["2026-05-02"])],
    ["an unpadded month", (payload) => (payload.months[0] = "2026-5")],
    ...badIndexes,
    ["an unknown authority", (payload) => (payload.authorities[0] = "boss")],
    ["importance 0", setCell(9, 0)],
    ["importance 4", setCell(9, 4)],
    ["a fractional importance", setCell(9, 1.5)],
    ["an importance that is not a number", setCell(9, "3")],
    ["an empty titleRaw", setCell(10, "")],
    ["a titleRaw that is not a string", setCell(10, 5)],
    ["a null titleRaw", setCell(10, null)],
    ["a timestamp that is not a string", (payload) => (payload.generatedAt = 0)],
    ["a titleJa that is not a string", setCell(3, null)],
    ["a titleEn that is not a string", setCell(4, null)],
    ["tag indexes that are not a list", setCell(5, 0)],
    ["a row that is not a list", (payload) => (payload.rows[0] = { ...payload.rows[0], length: 11 })],
    ["rows that are not a list", (payload) => (payload.rows = { ...payload.rows, length: 3 })],
    ...Object.keys(indexCells).flatMap((dictionary): Array<[string, Mutation]> => [
      [`${dictionary} that is not a list`, (payload) => (payload[dictionary] = "2026-05")],
      [`a value in ${dictionary} that is not a string`, (payload) => payload[dictionary].push(["2026-05"])],
    ]),
  ];

  it.each(rejections)("rejects %s", (_label, mutate) => {
    const payload = wirePayload();
    expect(() => parseColdArchiveSearchPayload(payload)).not.toThrow();

    mutate(payload);
    expect(() => parseColdArchiveSearchPayload(payload)).toThrow(
      "Cold archive search payload is invalid.",
    );
  });

  it.each([null, "text", 3])("rejects a payload that is not an object: %j", (value) => {
    expect(() => parseColdArchiveSearchPayload(value)).toThrow(
      "Cold archive search payload must be an object.",
    );
  });
});

describe("actual cold archive search artifact", () => {
  const actualColdEntries = Object.entries(ARCHIVE_BY_MONTH).flatMap(
    ([month, file]) =>
      file.entries
        .filter((entry) => entry.archiveTier === "cold")
        .map((entry) => ({ month, entry })),
  );

  // Site search keeps the body condition the monthly pages drop
  // (isArchiveListableEntry, docs/09-editorial-quality-plan.md 4.4).
  const searchableColdEntries = actualColdEntries.filter(({ entry }) => hasRealBody(entry));

  it("indexes every actual cold winner with a body once without reviving its detail route", () => {
    expect(searchableColdEntries.length).toBeGreaterThan(0);
    expect(COLD_ARCHIVE_SEARCH_RECORDS).toHaveLength(searchableColdEntries.length);
    expect(COLD_ARCHIVE_SEARCH_RECORDS.map((record) => record.entryId).sort())
      .toEqual(searchableColdEntries.map(({ entry }) => entry.id).sort());

    const anchors = new Set<string>();
    for (const record of COLD_ARCHIVE_SEARCH_RECORDS) {
      expect(record.href).toBe(
        `/archive/${record.archiveMonth}/#${record.anchorId}`,
      );
      expect(record.href).not.toContain("/e/");
      expect(getMonth(record.archiveMonth)?.entries.some(
        (entry) =>
          entry.archiveTier === "cold"
          && coldArchiveAnchorId(entry.url) === record.anchorId,
      )).toBe(true);
      expect(anchors.has(record.anchorId)).toBe(false);
      anchors.add(record.anchorId);
    }
  });

  it("keeps Web anchor identity aligned with the archive publisher canonical key", () => {
    for (const { entry } of actualColdEntries) {
      expect(canonicalArchiveSearchKey(entry.url)).toBe(
        canonicalUrlKey(entry.url),
      );
    }
  });

  const parsePublishedEntries = () =>
    parseColdArchiveSearchPayload(JSON.parse(COLD_ARCHIVE_SEARCH_SERIALIZED))
      .entries;

  it("round-trips every build record except its entry id, in the same order", () => {
    expect(parsePublishedEntries()).toStrictEqual(
      COLD_ARCHIVE_SEARCH_RECORDS.map(({ entryId: _entryId, ...record }) => record),
    );
  });

  it("orders records newest first, then by anchor", () => {
    const order = parsePublishedEntries().map(
      ({ publishedDay, anchorId }) => ({ publishedDay, anchorId }),
    );

    expect(order).toEqual([...order].sort((left, right) =>
      right.publishedDay.localeCompare(left.publishedDay)
      || left.anchorId.localeCompare(right.anchorId),
    ));
  });

  it("finds and projects the same results as the build records", () => {
    const published = parsePublishedEntries();
    const search = (
      records: readonly ColdArchiveSearchRecord[],
      query: string,
    ) =>
      records
        .filter((record) => coldArchiveRecordMatchesQuery(record, query))
        .map(coldArchiveRecordToSearchItem);
    // The corpus supplies the queries, so no data change can leave them empty.
    const sample = COLD_ARCHIVE_SEARCH_RECORDS.filter(
      (record) =>
        /[\u3040-\u30ff]/.test(record.titleJa)
        && /^\w+ \w+/.test(record.titleEn)
        && record.tags.length > 0,
    );
    const queries = [sample[0], sample[sample.length >> 1], sample.at(-1)]
      .flatMap((record) => [
        record!.titleJa,
        record!.titleJa.match(/[\u3040-\u30ff]+/)![0],
        record!.titleEn.split(" ", 2).join(" "),
        record!.tags[0]!,
      ]);

    for (const query of queries) {
      const expected = search(COLD_ARCHIVE_SEARCH_RECORDS, query);
      expect(expected.length, query).toBeGreaterThan(0);
      expect(search(published, query), query).toStrictEqual(expected);
    }
  });

  it("keeps the published index compact, projected and bounded", () => {
    const payload = JSON.parse(COLD_ARCHIVE_SEARCH_SERIALIZED);

    expect(payload.count).toBe(COLD_ARCHIVE_SEARCH_RECORDS.length);
    expect(new TextEncoder().encode(COLD_ARCHIVE_SEARCH_SERIALIZED).byteLength)
      .toBeLessThanOrEqual(1_000_000);
    // Rows are positional, so keys can only appear at the top level.
    expect(Object.keys(payload)).toEqual([
      "schemaVersion",
      "generatedAt",
      "count",
      "months",
      "sources",
      "categories",
      "authorities",
      "tags",
      "rows",
    ]);
    expect(COLD_ARCHIVE_SEARCH_SERIALIZED).not.toMatch(
      /"(?:entryId|summaryJa|summaryEn|bodyJa|bodyEn|contentSnippet)":/,
    );
  });

  it("publishes the exact no-store payload used by the client", async () => {
    const response = GET();

    expect(response.headers.get("content-type")).toContain("application/json");
    expect(response.headers.get("cache-control")).toBe("no-store");
    const body = await response.text();
    expect(body).toBe(COLD_ARCHIVE_SEARCH_SERIALIZED);
    expect(JSON.parse(body)).toEqual(COLD_ARCHIVE_SEARCH_PAYLOAD);
    const headers = readFileSync(
      new URL("../web/public/_headers", import.meta.url),
      "utf8",
    );
    expect(headers).toMatch(
      /\/cold-archive-search\.json\s+Cache-Control: no-store/,
    );
  });
});

describe("cold archive search size budget", () => {
  const publishedBytes = new TextEncoder()
    .encode(COLD_ARCHIVE_SEARCH_SERIALIZED).byteLength;
  const buildWithLimits = (warnBytes: number, maxBytes: number) => {
    vi.resetModules();
    vi.doMock(
      "../web/src/lib/cold-archive-search-core.ts",
      async (importOriginal) => ({
        ...(await importOriginal<object>()),
        COLD_ARCHIVE_SEARCH_WARN_BYTES: warnBytes,
        COLD_ARCHIVE_SEARCH_MAX_BYTES: maxBytes,
      }),
    );
    return import("../web/src/lib/cold-archive-search.ts");
  };

  afterEach(() => {
    vi.doUnmock("../web/src/lib/cold-archive-search-core.ts");
    vi.resetModules();
    vi.restoreAllMocks();
  });

  it("warns 200,000 bytes before the build stops", () => {
    expect(COLD_ARCHIVE_SEARCH_WARN_BYTES).toBe(800_000);
    expect(COLD_ARCHIVE_SEARCH_MAX_BYTES).toBe(1_000_000);
  });

  it("annotates growth past the warning size without failing the build", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    await buildWithLimits(publishedBytes, publishedBytes);
    expect(warn).not.toHaveBeenCalled();

    await buildWithLimits(publishedBytes - 1, publishedBytes + 5);
    expect(warn).toHaveBeenCalledTimes(1);
    // GitHub only reads a command from the start of a single line.
    expect(warn.mock.calls[0]![0]).toMatch(/^::warning::[^\n]*\b5 bytes left\b[^\n]*$/);
  });

  it("still stops the build above the hard limit", async () => {
    await expect(buildWithLimits(0, publishedBytes - 1)).rejects.toThrow(
      `exceeds ${publishedBytes - 1} bytes: ${publishedBytes}`,
    );
  });
});
