import { describe, expect, it } from "vitest";
import { countFeatureOutcomes } from "../worker/src/feature-outcomes.ts";
import { featureOutcomeDisplay } from "../web/src/lib/feature-outcome-display.ts";

describe("featureOutcomeDisplay", () => {
  it("reads the counts the body consumer publishes in health.featureOutcomes", () => {
    // The production snapshot of 2026-12-30T08:24Z.
    expect(
      featureOutcomeDisplay({
        windowHours: 168,
        requested: 1,
        applied: 0,
        fallback: 1,
        skipped: 0,
        reasons: { "fallback:verification-rejected": 1 },
      }),
    ).toEqual({
      windowDays: 7,
      requested: 1,
      applied: 0,
      fallback: 1,
      skipped: 0,
      reasons: [{ status: "fallback", reason: "verification-rejected", count: 1 }],
    });
  });

  it("reads what countFeatureOutcomes writes, most frequent reason first", () => {
    const nowMs = Date.parse("2026-12-30T09:00:00Z");
    const at = "2026-12-30T08:00:00Z";
    const counts = countFeatureOutcomes(
      {
        recent: [
          { url: "https://example.com/a", status: "applied", at },
          { url: "https://example.com/b", status: "fallback", reason: "full-text-short", at },
          { url: "https://example.com/c", status: "fallback", reason: "verification-rejected", at },
          { url: "https://example.com/d", status: "fallback", reason: "verification-rejected", at },
          { url: "https://example.com/e", status: "skipped", reason: "redelivery", at },
        ],
      },
      nowMs,
    );
    expect(featureOutcomeDisplay(counts)).toEqual({
      windowDays: 7,
      requested: 5,
      applied: 1,
      fallback: 3,
      skipped: 1,
      reasons: [
        { status: "fallback", reason: "verification-rejected", count: 2 },
        { status: "fallback", reason: "full-text-short", count: 1 },
        { status: "skipped", reason: "redelivery", count: 1 },
      ],
    });
  });

  it("keeps a quiet week as zeros, so that it reads as recorded and not as missing", () => {
    expect(
      featureOutcomeDisplay({
        windowHours: 168,
        requested: 0,
        applied: 0,
        fallback: 0,
        skipped: 0,
        reasons: {},
      }),
    ).toEqual({ windowDays: 7, requested: 0, applied: 0, fallback: 0, skipped: 0, reasons: [] });
  });

  it("is null when the snapshot has no record, and when a count cannot be read", () => {
    expect(featureOutcomeDisplay(undefined)).toBeNull();
    expect(featureOutcomeDisplay(null)).toBeNull();
    expect(featureOutcomeDisplay("1")).toBeNull();
    expect(
      featureOutcomeDisplay({ windowHours: 168, requested: 1, applied: 0, fallback: "1", skipped: 0 }),
    ).toBeNull();
    expect(
      featureOutcomeDisplay({ windowHours: 168, requested: -1, applied: 0, fallback: 0, skipped: 0 }),
    ).toBeNull();
    expect(
      featureOutcomeDisplay({ windowHours: 0, requested: 1, applied: 1, fallback: 0, skipped: 0 }),
    ).toBeNull();
  });

  it("leaves out reasons that are not a status:code counter", () => {
    expect(
      featureOutcomeDisplay({
        windowHours: 168,
        requested: 2,
        applied: 0,
        fallback: 2,
        skipped: 0,
        reasons: {
          "fallback:call-failed:http-529": 1,
          "applied:whatever": 1,
          "fallback:<b>free text</b>": 1,
          "fallback:full-text-short": 0,
          "skipped:redelivery": "2",
        },
      })?.reasons,
    ).toEqual([{ status: "fallback", reason: "call-failed:http-529", count: 1 }]);
  });
});
