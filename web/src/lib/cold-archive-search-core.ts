import { archiveMonthPath } from "./route-inventory.ts";
import { normalizeSearchText } from "./search-normalize.ts";
import { normalizeTagKey } from "./tag-normalize.ts";

const TRACKING_PARAM_NAMES = new Set([
  "fbclid",
  "gclid",
  "igshid",
  "mc_cid",
  "mc_eid",
  "ref",
  "ref_src",
]);

const FNV_OFFSET_BASIS_64 = 0xcbf29ce484222325n;
const FNV_PRIME_64 = 0x100000001b3n;
const ANCHOR_PREFIX = "archive-entry-";

// v2: titleRaw (LLM 訳と食い違う生 feed タイトル) を追加。旧 payload は
// titleRaw を持たないため、schema version を上げて読み捨てる (issue #253)。
// v3: 重複する値を辞書の index に置き換え、導出できる値を wire から除いた。
// parser が record へ復元するため、検索側の扱いは v2 と変わらない。
export const COLD_ARCHIVE_SEARCH_SCHEMA_VERSION = 3 as const;
/** これを超えると build を止める。 */
export const COLD_ARCHIVE_SEARCH_MAX_BYTES = 1_000_000;
/** これを超えると build は成功のまま、残り bytes を CI に警告する。 */
export const COLD_ARCHIVE_SEARCH_WARN_BYTES = 800_000;

export type ColdArchiveAuthority =
  | "official"
  | "paper"
  | "community"
  | "news"
  | "aggregator"
  | "source";

export interface ColdArchiveSearchInput {
  id: string;
  url: string;
  month: string;
  archiveTier?: "hot" | "warm" | "cold" | "dropped";
  titleJa: string;
  titleEn: string;
  /** 生 feed タイトル。LLM 訳と食い違う場合だけ record へ載せる。 */
  title?: string;
  tags: readonly string[];
  source: string;
  category: string;
  authority: ColdArchiveAuthority;
  importance: 1 | 2 | 3;
  publishedAt: string;
}

export interface ColdArchiveSearchRecord {
  anchorId: string;
  archiveMonth: string;
  href: string;
  resultKind: "cold-archive";
  titleJa: string;
  titleEn: string;
  /**
   * 生 feed タイトル。titleJa/titleEn のどちらとも異なるときだけ入る
   * (issue #253: 元記事や RSS から貼り付けた検索を live 側と同じ条件で拾う)。
   * 一致する場合は payload を膨らませないため省略する。
   */
  titleRaw?: string;
  tags: string[];
  source: string;
  category: string;
  authority: ColdArchiveAuthority;
  importance: 1 | 2 | 3;
  publishedDay: string;
}

/** Build-side record: `entryId` is never published, the client has no use for it. */
export interface ColdArchiveSearchBuildRecord extends ColdArchiveSearchRecord {
  entryId: string;
}

export interface ColdArchiveSearchPayload {
  schemaVersion: typeof COLD_ARCHIVE_SEARCH_SCHEMA_VERSION;
  generatedAt: string;
  count: number;
  entries: ColdArchiveSearchRecord[];
}

/** One published article; each index points into the dictionary of its name. */
export type ColdArchiveSearchRow = [
  anchorHash: string,
  monthIndex: number,
  publishedDay: string,
  titleJa: string,
  titleEn: string,
  tagIndexes: number[],
  sourceIndex: number,
  categoryIndex: number,
  authorityIndex: number,
  importance: 1 | 2 | 3,
  titleRaw?: string,
];

export interface ColdArchiveSearchWirePayload {
  schemaVersion: typeof COLD_ARCHIVE_SEARCH_SCHEMA_VERSION;
  generatedAt: string;
  count: number;
  months: string[];
  sources: string[];
  categories: string[];
  authorities: ColdArchiveAuthority[];
  tags: string[];
  rows: ColdArchiveSearchRow[];
}

export interface ColdArchiveSearchItem {
  url: string;
  resultKind: "cold-archive";
  meta: {
    titleJa: string;
    titleEn: string;
    /** 生 feed タイトル (訳と食い違う場合のみ)。Portal の exact 判定が読む。 */
    titleRaw?: string;
    tags: string;
    archiveMonth: string;
  };
  filters: {
    source: string[];
    category: string[];
    authority: ColdArchiveAuthority[];
    importance: string[];
    publishedDay: string[];
    tag: string[];
  };
}

function isTrackingParam(name: string): boolean {
  const lower = name.toLowerCase();
  return lower.startsWith("utm_") || TRACKING_PARAM_NAMES.has(lower);
}

function normalizeHost(hostname: string): string {
  const lower = hostname.toLowerCase();
  const withoutWww = lower.startsWith("www.") ? lower.slice(4) : lower;
  return withoutWww === "m.youtube.com" ? "youtube.com" : withoutWww;
}

function normalizePath(pathname: string): string {
  const trimmed = pathname.replace(/\/+$/, "");
  return trimmed || "/";
}

/**
 * Web-local copy of the archive publisher's canonical URL identity. Web code
 * cannot import repository-root runtime modules (R-005), so parity is fixed by
 * tests against harness/pipeline/url.ts.
 */
export function canonicalArchiveSearchKey(rawUrl: string): string | null {
  try {
    const url = new URL(rawUrl);
    let host = normalizeHost(url.hostname);
    let path = normalizePath(url.pathname);
    let netflixPublication = host === "netflixtechblog.com";

    const mediumNetflixPrefix = "/netflix-techblog/";
    if (
      host === "medium.com"
      && path.toLowerCase().startsWith(mediumNetflixPrefix)
      && path.length > mediumNetflixPrefix.length
    ) {
      host = "netflixtechblog.com";
      path = normalizePath(path.slice("/netflix-techblog".length));
      netflixPublication = true;
    }

    if (host === "youtube.com" && path === "/watch") {
      const videoId = url.searchParams.get("v");
      const authority = url.port ? `${host}:${url.port}` : host;
      return videoId ? `${authority}${path}?v=${videoId}` : `${authority}${path}`;
    }

    const params = [...url.searchParams.entries()]
      .filter(
        ([name]) =>
          !isTrackingParam(name)
          && !(netflixPublication && name.toLowerCase() === "source"),
      )
      .sort(([aName, aValue], [bName, bValue]) =>
        aName === bName
          ? aValue.localeCompare(bValue)
          : aName.localeCompare(bName),
      );
    const query = params.length === 0
      ? ""
      : `?${new URLSearchParams(params).toString()}`;
    const authority = url.port ? `${host}:${url.port}` : host;
    return `${authority}${path}${query}`;
  } catch {
    return null;
  }
}

function stableHash64(value: string): string {
  let hash = FNV_OFFSET_BASIS_64;
  for (const byte of new TextEncoder().encode(value)) {
    hash ^= BigInt(byte);
    hash = BigInt.asUintN(64, hash * FNV_PRIME_64);
  }
  return hash.toString(16).padStart(16, "0");
}

export function coldArchiveAnchorId(rawUrl: string): string {
  const canonicalKey = canonicalArchiveSearchKey(rawUrl) ?? rawUrl.trim();
  return `${ANCHOR_PREFIX}${stableHash64(canonicalKey)}`;
}

export function createColdArchiveSearchRecord(
  input: ColdArchiveSearchInput,
): ColdArchiveSearchBuildRecord | null {
  if (
    input.archiveTier !== "cold"
    || !canonicalArchiveSearchKey(input.url)
    || !/^\d{4}-\d{2}$/.test(input.month)
  ) {
    return null;
  }

  const titleJa = input.titleJa.trim();
  const titleEn = input.titleEn.trim();
  if (!titleJa && !titleEn) return null;
  const rawTitle = (input.title ?? "").trim();
  const titleRaw = rawTitle && rawTitle !== titleJa && rawTitle !== titleEn
    ? rawTitle
    : undefined;

  const anchorId = coldArchiveAnchorId(input.url);
  return {
    entryId: input.id,
    anchorId,
    archiveMonth: input.month,
    href: `${archiveMonthPath(input.month)}#${anchorId}`,
    resultKind: "cold-archive",
    titleJa,
    titleEn,
    ...(titleRaw ? { titleRaw } : {}),
    tags: [...new Set(input.tags.map((tag) => tag.trim()).filter(Boolean))],
    source: input.source,
    category: input.category,
    authority: input.authority,
    importance: input.importance,
    publishedDay: input.publishedAt.slice(0, 10),
  };
}

export function coldArchiveRecordMatchesQuery(
  record: ColdArchiveSearchRecord,
  query: string,
): boolean {
  const normalizedQuery = normalizeSearchText(query.trim());
  if (!normalizedQuery) return false;
  if (record.tags.some((tag) => normalizeTagKey(tag) === normalizedQuery)) {
    return true;
  }

  const title = normalizeSearchText(
    `${record.titleJa} ${record.titleEn} ${record.titleRaw ?? ""}`,
  );
  const terms = normalizedQuery.split(/\s+/).filter(Boolean);
  return title.includes(normalizedQuery)
    || (terms.length > 1 && terms.every((term) => title.includes(term)));
}

export function coldArchiveRecordToSearchItem(
  record: ColdArchiveSearchRecord,
): ColdArchiveSearchItem {
  return {
    url: record.href,
    resultKind: record.resultKind,
    meta: {
      titleJa: record.titleJa,
      titleEn: record.titleEn,
      ...(record.titleRaw ? { titleRaw: record.titleRaw } : {}),
      tags: record.tags.join(" "),
      archiveMonth: record.archiveMonth,
    },
    filters: {
      source: [record.source],
      category: [record.category],
      authority: [record.authority],
      importance: [String(record.importance)],
      publishedDay: [record.publishedDay],
      tag: record.tags,
    },
  };
}

/** Numbers each distinct value in order of first appearance. */
function createDictionary<T>() {
  const indexes = new Map<T, number>();
  return {
    indexOf(value: T): number {
      const index = indexes.get(value) ?? indexes.size;
      indexes.set(value, index);
      return index;
    },
    values: (): T[] => [...indexes.keys()],
  };
}

export function encodeColdArchiveSearchPayload(
  records: readonly ColdArchiveSearchRecord[],
  generatedAt: string,
): ColdArchiveSearchWirePayload {
  const months = createDictionary<string>();
  const sources = createDictionary<string>();
  const categories = createDictionary<string>();
  const authorities = createDictionary<ColdArchiveAuthority>();
  const tags = createDictionary<string>();
  const rows = records.map((record) => {
    const row: ColdArchiveSearchRow = [
      record.anchorId.slice(ANCHOR_PREFIX.length),
      months.indexOf(record.archiveMonth),
      record.publishedDay,
      record.titleJa,
      record.titleEn,
      record.tags.map((tag) => tags.indexOf(tag)),
      sources.indexOf(record.source),
      categories.indexOf(record.category),
      authorities.indexOf(record.authority),
      record.importance,
    ];
    if (record.titleRaw) row[10] = record.titleRaw;
    return row;
  });

  return {
    schemaVersion: COLD_ARCHIVE_SEARCH_SCHEMA_VERSION,
    generatedAt,
    count: rows.length,
    months: months.values(),
    sources: sources.values(),
    categories: categories.values(),
    authorities: authorities.values(),
    tags: tags.values(),
    rows,
  };
}

function invalidPayload(): never {
  throw new Error("Cold archive search payload is invalid.");
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value)
    && value.every((item) => typeof item === "string");
}

function isAuthorityArray(value: unknown): value is ColdArchiveAuthority[] {
  return isStringArray(value)
    && value.every((item) =>
      [
        "official",
        "paper",
        "community",
        "news",
        "aggregator",
        "source",
      ].includes(item),
    );
}

/** Fractions, negatives and overruns all miss, so none becomes a blank field. */
function valueAt<T>(dictionary: readonly T[], index: unknown): T {
  const value = typeof index === "number" ? dictionary[index] : undefined;
  return value === undefined ? invalidPayload() : value;
}

function parseRow(
  row: unknown,
  dictionaries: Pick<
    ColdArchiveSearchWirePayload,
    "months" | "sources" | "categories" | "authorities" | "tags"
  >,
): ColdArchiveSearchRecord {
  if (!Array.isArray(row) || (row.length !== 10 && row.length !== 11)) {
    return invalidPayload();
  }
  const [
    anchorHash,
    monthIndex,
    publishedDay,
    titleJa,
    titleEn,
    tagIndexes,
    sourceIndex,
    categoryIndex,
    authorityIndex,
    importance,
    titleRaw,
  ]: unknown[] = row;
  if (
    typeof anchorHash !== "string"
    || !/^[a-f0-9]{16}$/.test(anchorHash)
    || typeof publishedDay !== "string"
    || !/^\d{4}-\d{2}-\d{2}$/.test(publishedDay)
    || typeof titleJa !== "string"
    || typeof titleEn !== "string"
    || !Array.isArray(tagIndexes)
    || (importance !== 1 && importance !== 2 && importance !== 3)
    || (row.length === 11 && (typeof titleRaw !== "string" || !titleRaw))
  ) {
    return invalidPayload();
  }

  const anchorId = `${ANCHOR_PREFIX}${anchorHash}`;
  const archiveMonth = valueAt(dictionaries.months, monthIndex);
  return {
    anchorId,
    archiveMonth,
    href: `${archiveMonthPath(archiveMonth)}#${anchorId}`,
    resultKind: "cold-archive",
    titleJa,
    titleEn,
    ...(typeof titleRaw === "string" ? { titleRaw } : {}),
    tags: tagIndexes.map((index) => valueAt(dictionaries.tags, index)),
    source: valueAt(dictionaries.sources, sourceIndex),
    category: valueAt(dictionaries.categories, categoryIndex),
    authority: valueAt(dictionaries.authorities, authorityIndex),
    importance,
    publishedDay,
  };
}

/** Rebuilds the client records, or throws: a damaged index is never repaired. */
export function parseColdArchiveSearchPayload(
  value: unknown,
): ColdArchiveSearchPayload {
  if (!value || typeof value !== "object") {
    throw new Error("Cold archive search payload must be an object.");
  }
  const {
    schemaVersion,
    generatedAt,
    count,
    months,
    sources,
    categories,
    authorities,
    tags,
    rows,
  } = value as Record<string, unknown>;
  if (
    schemaVersion !== COLD_ARCHIVE_SEARCH_SCHEMA_VERSION
    || typeof generatedAt !== "string"
    || !isStringArray(months)
    || !months.every((month) => /^\d{4}-\d{2}$/.test(month))
    || !isStringArray(sources)
    || !isStringArray(categories)
    || !isAuthorityArray(authorities)
    || !isStringArray(tags)
    || !Array.isArray(rows)
    || count !== rows.length
  ) {
    return invalidPayload();
  }

  const dictionaries = { months, sources, categories, authorities, tags };
  return {
    schemaVersion,
    generatedAt,
    count: rows.length,
    entries: rows.map((row) => parseRow(row, dictionaries)),
  };
}
