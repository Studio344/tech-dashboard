import { describe, expect, it } from "vitest";
import {
  countFeatureOutcomes,
  FEATURE_OUTCOME_RETENTION_MS,
  FEATURE_OUTCOME_TTL_SECONDS,
  featureOutcomeFrom,
  featureOutcomeReason,
  MAX_FEATURE_OUTCOMES,
  readFeatureOutcomes,
  withFeatureOutcome,
  type FeatureOutcome,
} from "../worker/src/feature-outcomes.ts";

// Why an importance-3 article got the standard format instead of a feature
// used to be in Workers Logs only. The record keeps one line per article and
// publishes counts per reason (body /health and health.featureOutcomes).

const NOW = Date.parse("2026-12-29T03:00:00.000Z");
const HOUR = 3_600_000;
const at = (agoMs: number) => new Date(NOW - agoMs).toISOString();
const url = (name: string) => `https://example.com/${name}`;

describe("feature outcome of one delivery", () => {
  it("records applied, fallback and skipped, and nothing for a job that did not ask", () => {
    expect(featureOutcomeFrom(url("a"), { status: "applied" }, at(0))).toEqual({
      url: url("a"), status: "applied", at: at(0),
    });
    expect(
      featureOutcomeFrom(url("b"), { status: "fallback", reason: "unusable-feature-ja:body-length" }, at(0)),
    ).toEqual({ url: url("b"), status: "fallback", reason: "unusable-feature-ja:body-length", at: at(0) });
    expect(featureOutcomeFrom(url("c"), { status: "skipped", reason: "disabled" }, at(0))).toEqual({
      url: url("c"), status: "skipped", reason: "disabled", at: at(0),
    });
    // Not an importance-3 job: no KV read, no KV write.
    expect(featureOutcomeFrom(url("d"), { status: "skipped", reason: "not-requested" }, at(0))).toBeNull();
    // A status this record does not know is not guessed at.
    expect(featureOutcomeFrom(url("e"), { status: "no-analysis" }, at(0))).toBeNull();
  });

  it("keeps the consumer's fixed codes as counter keys and folds anything else into one", () => {
    for (const code of [
      "full-text-unavailable",
      "full-text-short",
      "feature-monthly-cap",
      "feature-budget-unavailable",
      "unusable-feature-ja:body-length",
      "unusable-feature-ja:truncated",
      "unusable-stage2-body-en",
      "grounding-conflict",
      "verification-unreadable",
      "verification-rejected",
      "call-failed:http-529",
      "verification-failed:timeout",
      "redelivery",
      "job-fingerprint-mismatch",
    ]) {
      expect(featureOutcomeReason(code)).toBe(code);
    }
    expect(featureOutcomeReason(undefined)).toBe("unspecified");
    expect(featureOutcomeReason("  ")).toBe("unspecified");
    // Free text must never become a counter of its own.
    expect(featureOutcomeReason("Error: socket hang up at https://example.com/a")).toBe("other");
    expect(featureOutcomeReason("x".repeat(65))).toBe("other");
  });
});

describe("feature outcome record", () => {
  it("keeps one line per URL, newest first, and replaces an older line of the same URL", () => {
    let record: unknown = null;
    record = withFeatureOutcome(record, { url: url("a"), status: "fallback", reason: "full-text-short", at: at(2 * HOUR) }, NOW);
    record = withFeatureOutcome(record, { url: url("b"), status: "applied", at: at(HOUR) }, NOW);
    // The same article enqueued again later: its newer outcome is the one that counts.
    record = withFeatureOutcome(record, { url: url("a"), status: "applied", at: at(0) }, NOW);
    expect(readFeatureOutcomes(record, NOW)).toEqual([
      { url: url("a"), status: "applied", at: at(0) },
      { url: url("b"), status: "applied", at: at(HOUR) },
    ]);
  });

  it("does not let a skipped redelivery overwrite the reason the first delivery fell back", () => {
    const first: FeatureOutcome = { url: url("a"), status: "fallback", reason: "verification-rejected", at: at(HOUR) };
    const record = withFeatureOutcome(
      withFeatureOutcome(null, first, NOW),
      { url: url("a"), status: "skipped", reason: "redelivery", at: at(0) },
      NOW,
    );
    expect(readFeatureOutcomes(record, NOW)).toEqual([first]);
    // A skip of an article without a line is recorded.
    expect(
      readFeatureOutcomes(
        withFeatureOutcome(null, { url: url("b"), status: "skipped", reason: "disabled", at: at(0) }, NOW),
        NOW,
      ),
    ).toEqual([{ url: url("b"), status: "skipped", reason: "disabled", at: at(0) }]);
  });

  it("drops lines older than the window and bounds the record", () => {
    const old: FeatureOutcome = { url: url("old"), status: "applied", at: at(FEATURE_OUTCOME_RETENTION_MS + 1) };
    const edge: FeatureOutcome = { url: url("edge"), status: "applied", at: at(FEATURE_OUTCOME_RETENTION_MS) };
    const record = withFeatureOutcome({ recent: [edge, old] }, { url: url("new"), status: "applied", at: at(0) }, NOW);
    expect(record.recent.map((outcome) => outcome.url)).toEqual([url("new"), url("edge")]);

    const full = {
      recent: Array.from({ length: MAX_FEATURE_OUTCOMES }, (_, i) => ({
        url: url(`n${i}`), status: "applied", at: at(i * 1000),
      })),
    };
    const bounded = withFeatureOutcome(full, { url: url("newest"), status: "applied", at: at(0) }, NOW);
    expect(bounded.recent).toHaveLength(MAX_FEATURE_OUTCOMES);
    expect(bounded.recent[0]!.url).toBe(url("newest"));
    expect(bounded.recent.some((outcome) => outcome.url === url(`n${MAX_FEATURE_OUTCOMES - 1}`))).toBe(false);
    // The key outlives the window, so a quiet week reads as an empty record, not as a missing one.
    expect(FEATURE_OUTCOME_TTL_SECONDS * 1000).toBeGreaterThan(FEATURE_OUTCOME_RETENTION_MS);
  });

  it("never trusts the stored shape", () => {
    const record = {
      recent: [
        null,
        "text",
        { url: 1, status: "applied", at: at(0) },
        { url: url("bad-time"), status: "applied", at: "yesterday" },
        { url: url("bad-status"), status: "published", at: at(0) },
        { url: url("free-text"), status: "fallback", reason: "Error: boom at line 3", at: at(0) },
        { url: url("no-reason"), status: "fallback", at: at(0) },
        { url: url("ok"), status: "applied", reason: "ignored", at: at(0) },
      ],
    };
    expect(readFeatureOutcomes(record, NOW)).toEqual([
      { url: url("free-text"), status: "fallback", reason: "other", at: at(0) },
      { url: url("no-reason"), status: "fallback", reason: "unspecified", at: at(0) },
      { url: url("ok"), status: "applied", at: at(0) },
    ]);
    for (const broken of [null, undefined, "text", 3, {}, { recent: "x" }]) {
      expect(readFeatureOutcomes(broken, NOW)).toEqual([]);
    }
  });
});

describe("feature outcome counts", () => {
  it("counts per status and per reason, keys in alphabetical order", () => {
    const record = {
      recent: [
        { url: url("a"), status: "applied", at: at(HOUR) },
        { url: url("b"), status: "fallback", reason: "full-text-unavailable", at: at(2 * HOUR) },
        { url: url("c"), status: "fallback", reason: "full-text-unavailable", at: at(3 * HOUR) },
        { url: url("d"), status: "fallback", reason: "verification-rejected", at: at(4 * HOUR) },
        { url: url("e"), status: "fallback", reason: "unusable-feature-ja:body-length", at: at(5 * HOUR) },
        { url: url("f"), status: "fallback", reason: "feature-monthly-cap", at: at(6 * HOUR) },
        { url: url("g"), status: "skipped", reason: "redelivery", at: at(7 * HOUR) },
        { url: url("too-old"), status: "fallback", reason: "full-text-short", at: at(FEATURE_OUTCOME_RETENTION_MS + 1) },
      ],
    };
    const counts = countFeatureOutcomes(record, NOW);
    expect(counts).toEqual({
      windowHours: 168,
      requested: 7,
      applied: 1,
      fallback: 5,
      skipped: 1,
      reasons: {
        "fallback:feature-monthly-cap": 1,
        "fallback:full-text-unavailable": 2,
        "fallback:unusable-feature-ja:body-length": 1,
        "fallback:verification-rejected": 1,
        "skipped:redelivery": 1,
      },
    });
    expect(Object.keys(counts.reasons)).toEqual([...Object.keys(counts.reasons)].sort());
    // Every requested job is in exactly one status, and every non-applied one has a reason.
    expect(counts.applied + counts.fallback + counts.skipped).toBe(counts.requested);
    expect(Object.values(counts.reasons).reduce((sum, n) => sum + n, 0)).toBe(counts.fallback + counts.skipped);
  });

  it("publishes the codes of the details and never their text", () => {
    const flagged = (name: string, codes: string[]) => featureOutcomeFrom(url(name), {
      status: "fallback",
      reason: "verification-rejected",
      details: codes.map((code) => ({ code, text: "SENTENCE", note: "NOTE" })),
    }, at(HOUR))!;
    let record = withFeatureOutcome(null, flagged("a", ["view-ja:verifier", "view-ja:verifier", "text-en:token"]), NOW);
    record = withFeatureOutcome(record, flagged("b", ["view-ja:verifier"]), NOW);
    const counts = countFeatureOutcomes(record, NOW);
    // Articles, not sentences: two views of one article count once.
    expect(counts.details).toEqual({
      "verification-rejected:text-en:token": 1,
      "verification-rejected:view-ja:verifier": 2,
    });
    expect(counts.reasons).toEqual({ "fallback:verification-rejected": 2 });
    expect(JSON.stringify(counts)).not.toMatch(/SENTENCE|NOTE|example\.com/);
  });

  it("bounds the details of a line and does not trust their shape", () => {
    const long = "あ".repeat(500);
    const [stored] = readFeatureOutcomes({
      recent: [{
        url: url("a"), status: "fallback", reason: "verification-rejected", at: at(0),
        details: [null, { text: "no code" }, { code: "free text!" }, ...Array(9).fill({ code: "fact-ja:verifier", text: long, note: long })],
      }],
    }, NOW);
    expect(stored!.details).toHaveLength(5);
    expect(stored!.details![0]).toEqual({ code: "other" });
    expect(stored!.details![1]!.text).toHaveLength(200);
    expect(stored!.details![1]!.note).toHaveLength(200);
  });

  it("is all zeroes for an absent record", () => {
    expect(countFeatureOutcomes(null, NOW)).toEqual({
      windowHours: 168, requested: 0, applied: 0, fallback: 0, skipped: 0, reasons: {},
    });
  });
});
