/**
 * Candidate selection for theme articles (B). Pure: no I/O, no data import.
 *
 * A theme article digs into ONE event from several independent reports, so a
 * candidate is not "a popular topic" but "one event that at least three
 * independent publishers wrote about, one of them a third party". The earlier
 * replay experiment accepted far too many groups (candidate precision 21%), so
 * every rule here errs toward rejecting:
 *
 *  - Version notes and papers are never part of an event (a release title
 *    resembles the next release title by construction).
 *  - Independence is counted per PUBLISHER, not per feed: two feeds of one
 *    organisation (OpenAI news + OpenAI blog; Microsoft, GitHub and VS Code)
 *    are one voice. Posts on a community platform (Zenn, Qiita) are listed as
 *    material but are not counted, and a cross-posted article is one article.
 *  - Publishers tied by a commercial partnership are one voice as well: a
 *    partner announcing that it now offers the vendor's product repeats the
 *    vendor's announcement. Microsoft is not an independent source for an
 *    OpenAI event (AFFILIATED_PUBLISHERS).
 *  - A third party is a publisher that does not announce its own products:
 *    the press and independent commentators. Vendors and community platforms
 *    never satisfy the third-party condition.
 *  - Articles are tied together by a distinctive name in the TITLE (a term few
 *    other titles carry), published close together. A term that appears all
 *    over the corpus ("Claude", "Copilot") cannot define an event.
 */

export interface ThemeSourceEntry {
  id: string;
  source: string;
  sourceType: string;
  url: string;
  title: string;
  titleJa?: string;
  titleEn?: string;
  summaryJa?: string;
  summaryEn?: string;
  publishedAt: string | null;
  importance: 1 | 2 | 3;
}

export const THEME_CANDIDATE_RULES = {
  /** An event needs this many independent publishers. */
  minPublishers: 3,
  /** ...and at least this many third-party publishers among them. */
  minThirdPartyPublishers: 1,
  /** Two reports of one event are at most this far apart. */
  maxGapHours: 72,
  /** A term carried by more titles than this cannot define an event. */
  maxTermTitles: 12,
  /** An event holds at most this many articles; a larger group is a topic. */
  maxEntries: 12,
} as const;

const EXCLUDED_SOURCE_TYPES: ReadonlySet<string> = new Set(["release", "changelog", "paper"]);

/** Feeds that belong to one organisation speak with one voice. */
const PUBLISHER_BY_PREFIX: ReadonlyArray<readonly [prefix: string, publisher: string]> = [
  ["anthropic-", "anthropic"],
  ["openai-", "openai"],
  ["google-", "google"],
  // GitHub is a Microsoft company: its blog is not independent of Microsoft's.
  ["github-", "microsoft"],
  ["microsoft-", "microsoft"],
  ["vscode-", "microsoft"],
  ["aws-", "amazon"],
  ["meta-", "meta"],
  ["zenn-", "zenn"],
  ["qiita-", "qiita"],
  ["mcp-", "mcp"],
];

/**
 * Publishers that are not independent of each other although they are
 * separate organisations: one distributes or co-announces the other's
 * products. When both report one event they count as ONE independent voice;
 * each still counts on its own when the other is absent. Affiliation chains:
 * if A-B and B-C are listed, A, B and C together are one voice.
 *
 * Decided 2026-12-26: Microsoft (with GitHub and VS Code, which already map to
 * "microsoft") is not counted as a source independent of OpenAI. Add a pair
 * here only on a human decision; names are publishers as returned by
 * publisherOf().
 */
export const AFFILIATED_PUBLISHERS: ReadonlyArray<readonly [string, string]> = [
  ["microsoft", "openai"],
];

/**
 * The independent voices among `publishers`: affiliated publishers are folded
 * into one voice named "a+b" (sorted), every other publisher is its own voice.
 */
export function independentVoicesOf(publishers: readonly string[]): string[] {
  const voiceOf = new Map<string, Set<string>>();
  for (const publisher of publishers) voiceOf.set(publisher, new Set([publisher]));
  for (const [a, b] of AFFILIATED_PUBLISHERS) {
    const left = voiceOf.get(a);
    const right = voiceOf.get(b);
    if (!left || !right || left === right) continue;
    for (const member of right) {
      left.add(member);
      voiceOf.set(member, left);
    }
  }
  return [...new Set(voiceOf.values())].map((voice) => [...voice].sort().join("+")).sort();
}

/** Publishers that report on others rather than announce their own products. */
export const THIRD_PARTY_PUBLISHERS: ReadonlySet<string> = new Set([
  "techcrunch",
  "the-verge",
  "ars-technica",
  "simonw-blog",
]);

/**
 * Community platforms. Their posts are how-tos and impressions by individual
 * authors: useful material for an article, but a post that merely names a
 * product is not a report of the event (the first run grouped five unrelated
 * "Muse" how-tos with one press article), so they never count toward the
 * independent publishers.
 */
export const COMMUNITY_PUBLISHERS: ReadonlySet<string> = new Set(["zenn", "qiita"]);

/** Aggregators and personal feed imports: not eligible at all. */
const NON_REPORTING_PUBLISHERS: ReadonlySet<string> = new Set(["hn-ai", "user-opml"]);

export function publisherOf(source: string): string {
  for (const [prefix, publisher] of PUBLISHER_BY_PREFIX) {
    if (source.startsWith(prefix)) return publisher;
  }
  return source;
}

export function isThemeEligibleEntry(entry: ThemeSourceEntry): boolean {
  return !EXCLUDED_SOURCE_TYPES.has(entry.sourceType)
    && !NON_REPORTING_PUBLISHERS.has(publisherOf(entry.source))
    && typeof entry.publishedAt === "string"
    && Number.isFinite(Date.parse(entry.publishedAt));
}

const TERM_STOPWORDS: ReadonlySet<string> = new Set([
  "the", "and", "for", "with", "from", "into", "how", "why", "what", "when", "new", "now", "our", "your",
  "this", "that", "are", "was", "has", "have", "will", "can", "you", "its", "not", "all", "more", "than",
  "introducing", "announcing", "available", "generally", "preview", "update", "updates", "release", "released",
  "launch", "launches", "launched", "using", "use", "build", "building", "guide", "part", "week", "today",
  "ai", "llm", "llms", "api", "apis", "app", "apps", "model", "models", "agent", "agents", "agentic", "code",
  "data", "open", "source", "cloud", "tech", "news", "blog", "january", "february", "march", "april", "may",
  "june", "july", "august", "september", "october", "november", "december",
]);

/**
 * Distinctive names in a title: words that start with a capital letter or
 * carry a digit ("Voyager", "GPT-5.5"), lower-cased. Sentence-case filler is
 * dropped by the stop list; how common a term is across the corpus is judged
 * by the caller (maxTermTitles).
 */
export function titleTerms(title: string): string[] {
  const terms = new Set<string>();
  const words = title.normalize("NFKC").match(/[A-Za-z0-9][A-Za-z0-9.+_-]*/g) ?? [];
  for (const raw of words) {
    const word = raw.replace(/[.+_-]+$/g, "");
    if (word.length < 3) continue;
    if (!/^[A-Z]/.test(word) && !/\d/.test(word)) continue;
    // A bare number or year is not a name.
    if (/^[\d.]+$/.test(word)) continue;
    const term = word.toLowerCase();
    if (TERM_STOPWORDS.has(term)) continue;
    terms.add(term);
  }
  return [...terms];
}

function entryTerms(entry: ThemeSourceEntry): string[] {
  return [...new Set([...titleTerms(entry.titleEn ?? ""), ...titleTerms(entry.title)])];
}

export interface ThemeCandidate {
  /** The distinctive title terms that tie the articles together. */
  terms: string[];
  entries: ThemeSourceEntry[];
  /** Every organisation that reported the event (community platforms excluded). */
  publishers: string[];
  /** `publishers` with affiliated ones folded into one voice; the entry condition counts these. */
  independentVoices: string[];
  thirdPartyPublishers: string[];
  /** Hours between the first and the last report. */
  spanHours: number;
  maxImportance: 1 | 2 | 3;
}

function describeGroup(terms: string[], entries: ThemeSourceEntry[]): ThemeCandidate {
  const sorted = [...entries].sort((a, b) => Date.parse(a.publishedAt!) - Date.parse(b.publishedAt!));
  // One author posting the same article on two platforms is one report: only
  // the earliest copy of a title lends its publisher to the count.
  const seenTitles = new Set<string>();
  const publisherSet = new Set<string>();
  for (const entry of sorted) {
    const key = entry.title.normalize("NFKC").replace(/\s+/g, " ").trim().toLowerCase();
    if (seenTitles.has(key)) continue;
    seenTitles.add(key);
    const publisher = publisherOf(entry.source);
    // A community post that names the product is material, not a report of
    // the event: it stays in `entries` but lends no independent voice.
    if (COMMUNITY_PUBLISHERS.has(publisher)) continue;
    publisherSet.add(publisher);
  }
  const publishers = [...publisherSet].sort();
  const first = Date.parse(sorted[0]!.publishedAt!);
  const last = Date.parse(sorted[sorted.length - 1]!.publishedAt!);
  return {
    terms,
    entries: sorted,
    publishers,
    independentVoices: independentVoicesOf(publishers),
    thirdPartyPublishers: publishers.filter((publisher) => THIRD_PARTY_PUBLISHERS.has(publisher)),
    spanHours: Math.round((last - first) / 3_600_000),
    maxImportance: sorted.reduce<1 | 2 | 3>((max, entry) => (entry.importance > max ? entry.importance : max), 1),
  };
}

export function meetsThemeEntryConditions(
  candidate: Pick<ThemeCandidate, "independentVoices" | "thirdPartyPublishers">,
): boolean {
  return candidate.independentVoices.length >= THEME_CANDIDATE_RULES.minPublishers
    && candidate.thirdPartyPublishers.length >= THEME_CANDIDATE_RULES.minThirdPartyPublishers;
}

export interface FindThemeCandidatesOptions {
  /** Epoch ms the window ends at (data/index.json generatedAt). */
  now: number;
  /** Only events whose latest report falls within this many days of `now`. */
  windowDays: number;
}

/**
 * Events in `entries` that satisfy the entry conditions, strongest first.
 * `entries` should be the whole summarized corpus, not only the window: how
 * common a term is has to be judged against everything.
 */
export function findThemeCandidates(
  entries: readonly ThemeSourceEntry[],
  options: FindThemeCandidatesOptions,
): ThemeCandidate[] {
  const eligible = entries.filter(isThemeEligibleEntry);
  const byTerm = new Map<string, ThemeSourceEntry[]>();
  for (const entry of eligible) {
    for (const term of entryTerms(entry)) {
      const list = byTerm.get(term);
      if (list) list.push(entry);
      else byTerm.set(term, [entry]);
    }
  }

  const windowStart = options.now - options.windowDays * 86_400_000;
  const gapMs = THEME_CANDIDATE_RULES.maxGapHours * 3_600_000;
  const groups: Array<{ terms: Set<string>; ids: Set<string>; entries: ThemeSourceEntry[] }> = [];

  for (const [term, list] of byTerm) {
    if (list.length < THEME_CANDIDATE_RULES.minPublishers) continue;
    if (list.length > THEME_CANDIDATE_RULES.maxTermTitles) continue;
    const sorted = [...list].sort((a, b) => Date.parse(a.publishedAt!) - Date.parse(b.publishedAt!));
    // Split wherever two consecutive reports are further apart than one event allows.
    let run: ThemeSourceEntry[] = [];
    const runs: ThemeSourceEntry[][] = [];
    for (const entry of sorted) {
      const previous = run[run.length - 1];
      if (previous && Date.parse(entry.publishedAt!) - Date.parse(previous.publishedAt!) > gapMs) {
        runs.push(run);
        run = [];
      }
      run.push(entry);
    }
    if (run.length) runs.push(run);

    for (const members of runs) {
      if (members.length > THEME_CANDIDATE_RULES.maxEntries) continue;
      const latest = Date.parse(members[members.length - 1]!.publishedAt!);
      if (latest < windowStart || latest > options.now) continue;
      if (!meetsThemeEntryConditions(describeGroup([term], members))) continue;
      groups.push({ terms: new Set([term]), ids: new Set(members.map((entry) => entry.id)), entries: members });
    }
  }

  // One event surfaces once per shared term ("gpt-ada" and "ada"); fold groups
  // that are mostly the same articles into one candidate.
  const merged: typeof groups = [];
  for (const group of groups.sort((a, b) => b.ids.size - a.ids.size)) {
    const host = merged.find((candidate) => {
      const shared = [...group.ids].filter((id) => candidate.ids.has(id)).length;
      return shared * 2 > Math.min(group.ids.size, candidate.ids.size);
    });
    if (!host) {
      merged.push({ terms: new Set(group.terms), ids: new Set(group.ids), entries: [...group.entries] });
      continue;
    }
    for (const term of group.terms) host.terms.add(term);
    for (const entry of group.entries) {
      if (host.ids.has(entry.id)) continue;
      host.ids.add(entry.id);
      host.entries.push(entry);
    }
  }

  return merged
    .filter((group) => group.entries.length <= THEME_CANDIDATE_RULES.maxEntries)
    .map((group) => describeGroup([...group.terms].sort(), group.entries))
    .filter(meetsThemeEntryConditions)
    .sort((a, b) =>
      b.thirdPartyPublishers.length - a.thirdPartyPublishers.length
      || b.publishers.length - a.publishers.length
      || b.maxImportance - a.maxImportance
      || a.terms[0]!.localeCompare(b.terms[0]!));
}

export interface ThemeTopicMaterial {
  entries: ThemeSourceEntry[];
  publishers: string[];
  independentVoices: string[];
  thirdPartyPublishers: string[];
  meetsEntryConditions: boolean;
  /** Which entry condition is not met, in words; empty when both are. */
  unmet: string[];
}

/**
 * Every eligible article that names `topic` in a title or summary, oldest
 * first, with the entry conditions evaluated on them. This is the material
 * list for a candidate a human already has in mind; it does not judge whether
 * the articles are one event.
 */
export function materialForTopic(
  entries: readonly ThemeSourceEntry[],
  topic: string,
): ThemeTopicMaterial {
  const needle = topic.normalize("NFKC").trim().toLowerCase();
  if (!needle) throw new Error("THEME_TOPIC_EMPTY: a topic needs at least one character");
  const matched = entries.filter(isThemeEligibleEntry).filter((entry) =>
    [entry.title, entry.titleJa, entry.titleEn, entry.summaryJa, entry.summaryEn]
      .some((text) => (text ?? "").normalize("NFKC").toLowerCase().includes(needle)));
  if (matched.length === 0) {
    return {
      entries: [],
      publishers: [],
      independentVoices: [],
      thirdPartyPublishers: [],
      meetsEntryConditions: false,
      unmet: ["no article names this topic"],
    };
  }
  const described = describeGroup([needle], matched);
  const unmet: string[] = [];
  if (described.independentVoices.length < THEME_CANDIDATE_RULES.minPublishers) {
    unmet.push(`${described.independentVoices.length} independent publishers, needs ${THEME_CANDIDATE_RULES.minPublishers}`);
  }
  if (described.thirdPartyPublishers.length < THEME_CANDIDATE_RULES.minThirdPartyPublishers) {
    unmet.push("no third-party report");
  }
  return {
    entries: described.entries,
    publishers: described.publishers,
    independentVoices: described.independentVoices,
    thirdPartyPublishers: described.thirdPartyPublishers,
    meetsEntryConditions: unmet.length === 0,
    unmet,
  };
}
