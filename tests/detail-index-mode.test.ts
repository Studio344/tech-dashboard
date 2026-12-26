import { describe, expect, it } from "vitest";
import { ALL_ENTRIES } from "../web/src/lib/data.ts";
import { ARCHIVE_WARM_ENTRIES } from "../web/src/lib/archive.ts";
import { bodyForEntry } from "../web/src/lib/bodies.ts";
import { collectAddressableDetailEntries } from "../web/src/lib/detail-addressability.ts";
import {
  DETAIL_INDEX_MODE,
  DETAIL_PAGES_INDEXABLE,
  EDITORIAL_INDEX_MIN_ANALYSIS_JA_CHARS,
  EDITORIAL_INDEX_MIN_BODY_JA_CHARS,
  editorialIndexShortfalls,
  hasEditorialImage,
  meetsEditorialIndexCriteria,
} from "../web/src/lib/detail-index-policy.ts";
import {
  DETAIL_ROBOTS_NOINDEX,
  detailRobotsContent,
  isIndexableDetailEntry,
  isIndexableDetailEntryInMode,
  meetsDetailIndexCriteria,
  meetsEditorialDetailIndexCriteria,
} from "../web/src/lib/detail-indexability.ts";

const sentenceJa = (chars: number): string => `${"あ".repeat(chars - 1)}。`;
const sentenceEn = (chars: number): string => `${"a".repeat(chars - 1)}.`;

/** A stored body record that clears every "editorial" floor. */
function editorialRecord() {
  return {
    bodyJa: sentenceJa(EDITORIAL_INDEX_MIN_BODY_JA_CHARS),
    bodyEn: sentenceEn(3000),
    summaryJa: sentenceJa(220),
    summaryEn: sentenceEn(600),
    analysisJa: sentenceJa(EDITORIAL_INDEX_MIN_ANALYSIS_JA_CHARS),
    analysisEn: sentenceEn(900),
    analysisRelatedIds: ["0123456789abcdef"],
  };
}

const articleImage = { image: { src: "https://example.com/post/hero.png", source: "og" } };

describe("detail index mode", () => {
  it("ships with every detail page noindex (owner decision to change)", () => {
    // Lifting the noindex is an owner decision
    // (docs/10-noindex-adsense-readiness.md). A change that flips the mode
    // must update this guard on purpose, in a change that does nothing else.
    expect(DETAIL_INDEX_MODE).toBe("none");
    expect(DETAIL_PAGES_INDEXABLE).toBe(false);
  });

  it("accepts a verified stage-2 record with an article image", () => {
    expect(editorialIndexShortfalls(articleImage, editorialRecord())).toEqual([]);
    expect(meetsEditorialIndexCriteria(articleImage, editorialRecord())).toBe(true);
  });

  it("names every shortfall of a current-format body", () => {
    // What all 1,700-odd stored bodies look like before stage 2: about 800
    // characters, no expanded summary, no analysis.
    const current = { bodyJa: sentenceJa(830), bodyEn: sentenceEn(2900) };
    expect(editorialIndexShortfalls(articleImage, current)).toEqual([
      "no-expanded-summary",
      "no-analysis",
      "short-body",
    ]);
    expect(editorialIndexShortfalls({}, null)).toEqual([
      "no-expanded-summary",
      "no-analysis",
      "short-body",
      "no-image",
    ]);
  });

  it("rejects a stage-2 record one character under either floor", () => {
    const shortBody = { ...editorialRecord(), bodyJa: sentenceJa(EDITORIAL_INDEX_MIN_BODY_JA_CHARS - 1) };
    expect(editorialIndexShortfalls(articleImage, shortBody)).toEqual(["short-body"]);

    const shortAnalysis = {
      ...editorialRecord(),
      analysisJa: sentenceJa(EDITORIAL_INDEX_MIN_ANALYSIS_JA_CHARS - 1),
    };
    expect(editorialIndexShortfalls(articleImage, shortAnalysis)).toEqual(["short-analysis"]);
  });

  it("rejects an analysis the page would not render", () => {
    // article-analysis.ts shows the analysis only when both languages are
    // complete; a record the page renders without it must not count.
    const oneLanguage = { ...editorialRecord(), analysisEn: "" };
    expect(editorialIndexShortfalls(articleImage, oneLanguage)).toEqual(["no-analysis"]);

    const truncated = { ...editorialRecord(), analysisJa: "あ".repeat(400) };
    expect(editorialIndexShortfalls(articleImage, truncated)).toEqual(["no-analysis"]);

    const noExpandedSummary = { ...editorialRecord(), summaryJa: undefined };
    expect(editorialIndexShortfalls(articleImage, noExpandedSummary)).toEqual(["no-expanded-summary"]);
  });

  it("counts only an image taken from the article", () => {
    expect(hasEditorialImage(articleImage)).toBe(true);
    expect(hasEditorialImage({})).toBe(false);
    expect(hasEditorialImage({ image: null })).toBe(false);
    expect(hasEditorialImage({ image: { src: "", source: "og" } })).toBe(false);
    expect(hasEditorialImage({ image: { src: "https://example.com/cover.png", source: "fallback" } })).toBe(false);
    // Known placeholders (image-quality.ts): a GitHub avatar, the arXiv logo.
    expect(
      hasEditorialImage({ image: { src: "https://avatars.githubusercontent.com/u/1?s=60", source: "media" } }),
    ).toBe(false);
    expect(
      hasEditorialImage({
        image: { src: "https://arxiv.org/static/browse/0.3.4/images/arxiv-logo-fb.png", source: "og" },
      }),
    ).toBe(false);
    expect(editorialIndexShortfalls({}, editorialRecord())).toEqual(["no-image"]);
  });

  it("nests the modes on the published corpus: none < editorial <= bodied", () => {
    const addressable = collectAddressableDetailEntries(ALL_ENTRIES, ARCHIVE_WARM_ENTRIES);
    let bodied = 0;
    for (const entry of addressable) {
      const inBodied = isIndexableDetailEntryInMode(entry, "bodied");
      const inEditorial = isIndexableDetailEntryInMode(entry, "editorial");
      if (inBodied) bodied++;

      expect(isIndexableDetailEntryInMode(entry, "none")).toBe(false);
      expect(inBodied).toBe(meetsDetailIndexCriteria(entry));
      expect(inEditorial).toBe(meetsEditorialDetailIndexCriteria(entry));
      if (inEditorial) {
        // "editorial" can only subtract from "bodied", and only for a record
        // the page really renders with every editorial element.
        expect(inBodied).toBe(true);
        expect(editorialIndexShortfalls(entry, bodyForEntry(entry))).toEqual([]);
      }
      if (!inBodied) expect(inEditorial).toBe(false);

      // The shipped mode decides what the build emits.
      expect(isIndexableDetailEntry(entry)).toBe(isIndexableDetailEntryInMode(entry, DETAIL_INDEX_MODE));
      if (DETAIL_INDEX_MODE === "none") {
        expect(detailRobotsContent(entry)).toBe(DETAIL_ROBOTS_NOINDEX);
      }
    }
    expect(bodied, "the corpus holds pages the mode is withholding").toBeGreaterThan(0);
  });

  it("keeps a summary-pending or held page out of every mode", () => {
    const addressable = collectAddressableDetailEntries(ALL_ENTRIES, ARCHIVE_WARM_ENTRIES);
    const probe = addressable.find((entry) => meetsDetailIndexCriteria(entry));
    expect(probe, "corpus holds an entry that meets the index criteria").toBeTruthy();

    const held = { ...probe!, publicationHold: true };
    const pending = { ...probe!, summaryJa: "", summaryEn: "" };
    const versionNote = { ...probe!, sourceType: "release" as const };
    for (const mode of ["editorial", "bodied"] as const) {
      expect(isIndexableDetailEntryInMode(held, mode)).toBe(false);
      expect(isIndexableDetailEntryInMode(pending, mode)).toBe(false);
      expect(isIndexableDetailEntryInMode(versionNote, mode)).toBe(false);
    }
  });
});
