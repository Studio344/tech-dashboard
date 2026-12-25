import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  countBudgetExcludedIds,
  deriveQueueDisplay,
  displayableBodyDrainHours,
  summaryQueueCardCopy,
  summaryQueueWaiting,
} from "../web/src/lib/queue-health.ts";

describe("summaryQueueWaiting", () => {
  it("covers entries in the retry cooldown with the count and with the time", () => {
    expect(
      summaryQueueWaiting({
        summaryQueueBacklog: 35,
        summaryQueueCooldownCount: 35,
        summaryQueueDrainEstimateHours: 1,
        queueCap: 35,
      }),
    ).toEqual({ backlog: 70, drainEstimateHours: 2 });
    // Every waiting entry is cooling, so the Publisher itself reports 0 and 0.
    expect(
      summaryQueueWaiting({
        summaryQueueBacklog: 0,
        summaryQueueCooldownCount: 3,
        summaryQueueDrainEstimateHours: 0,
        queueCap: 35,
      }),
    ).toEqual({ backlog: 3, drainEstimateHours: 1 });
  });

  it("keeps the published numbers when nothing is cooling or the cap is not recorded", () => {
    const published = { summaryQueueBacklog: 93, summaryQueueDrainEstimateHours: 3 };
    for (const summaryQueueCooldownCount of [0, undefined]) {
      expect(summaryQueueWaiting({ ...published, queueCap: 35, summaryQueueCooldownCount })).toEqual({
        backlog: 93,
        drainEstimateHours: 3,
      });
    }
    expect(summaryQueueWaiting({ ...published, summaryQueueCooldownCount: 2 })).toEqual({
      backlog: 95,
      drainEstimateHours: 3,
    });
  });

  it("reports nothing for a snapshot without a backlog", () => {
    expect(summaryQueueWaiting(undefined)).toBeNull();
    expect(summaryQueueWaiting({ summaryQueueCooldownCount: 2, queueCap: 35 })).toBeNull();
  });
});

describe("deriveQueueDisplay", () => {
  it("budget exclusions are a validated persistent set, not this-run prune count", () => {
    expect(countBudgetExcludedIds(undefined)).toBeNull();
    expect(countBudgetExcludedIds([])).toBe(0);
    expect(countBudgetExcludedIds(["a", "b", "a"])).toBe(2);
    expect(countBudgetExcludedIds(["a", null])).toBeNull();
    expect(countBudgetExcludedIds(["a", "  "])).toBeNull();
    expect(countBudgetExcludedIds(3)).toBeNull();
  });

  it("suppresses the public body ETA for nonempty or malformed exclusion telemetry", () => {
    expect(displayableBodyDrainHours(20, undefined)).toBe(20);
    expect(displayableBodyDrainHours(20, [])).toBe(20);
    expect(displayableBodyDrainHours(20, ["a", "a", "b"])).toBeNull();
    expect(displayableBodyDrainHours(20, [null])).toBeNull();
    expect(displayableBodyDrainHours(null, [])).toBeNull();
  });

  it("shows total backlog and budget exclusions without promising full drain", () => {
    expect(
      deriveQueueDisplay({
        mode: "enabled",
        backlog: 588,
        drainEstimateHours: 20,
        budgetExcludedCount: 322,
        runTone: "ok",
      }),
    ).toMatchObject({
      state: "active",
      tone: "warn",
      backlog: 588,
      showBacklog: true,
      labelJa: "全件の完了見込みなし · 本文待ち 588 件 · 保存容量の上限で 322 件は本文生成対象外",
      labelEn: "no full-backlog ETA · 588 awaiting explainers · storage limit excludes 322 from explainer generation",
    });
  });

  it("retains the active estimate for zero or unrecorded budget exclusions", () => {
    for (const budgetExcludedCount of [0, null, undefined]) {
      expect(
        deriveQueueDisplay({
          mode: "enabled",
          backlog: 588,
          drainEstimateHours: 20,
          budgetExcludedCount,
          runTone: "ok",
        }),
      ).toMatchObject({
        state: "active",
        labelJa: "現在値で約 20h",
        labelEn: "about 20h at current throughput",
      });
    }
  });

  it.each([
    ["disabled", "paused", "queue paused"],
    ["missing-binding", "unavailable", "binding unavailable"],
    ["error", "error", "queue error"],
    [null, "unknown", "snapshot unavailable"],
  ] as const)("mode=%s keeps its operational state while showing exclusions", (mode, state, labelEn) => {
    const display = deriveQueueDisplay({
      mode,
      backlog: 588,
      drainEstimateHours: 20,
      budgetExcludedCount: 322,
      runTone: "ok",
    });
    expect(display).toMatchObject({ state, labelEn: expect.stringContaining(labelEn) });
    expect(display.labelJa).toContain("322 件は本文生成対象外");
    expect(display.labelEn).not.toContain("20h");
  });

  it("waiting-for-run preserves its state and shows exclusions without an ETA", () => {
    expect(
      deriveQueueDisplay({
        mode: "enabled",
        backlog: 588,
        drainEstimateHours: 20,
        budgetExcludedCount: 322,
        runTone: "err",
        runState: "late",
      }),
    ).toMatchObject({
      state: "waiting-for-run",
      tone: "neutral",
      labelJa: expect.stringContaining("収集再開待ち · 本文待ち 588 件 · 保存容量の上限で 322 件"),
      labelEn: expect.stringContaining("waiting for a successful run · 588 awaiting explainers"),
    });
  });

  it("does not mark an inconsistent zero backlog clear when exclusions remain", () => {
    expect(
      deriveQueueDisplay({
        mode: "enabled",
        backlog: 0,
        drainEstimateHours: 0,
        budgetExcludedCount: 1,
        runTone: "ok",
      }),
    ).toMatchObject({
      state: "active",
      labelJa: expect.stringContaining("保存容量の上限で 1 件は本文生成対象外"),
    });
  });

  it("does not present a disabled queue's placeholder zero backlog as measured coverage", () => {
    const display = deriveQueueDisplay({
      mode: "disabled",
      backlog: 0,
      drainEstimateHours: 0,
      budgetExcludedCount: 17,
      runTone: "ok",
    });
    expect(display).toMatchObject({
      state: "paused",
      showBacklog: false,
      labelJa: "停止中 · 保存容量の上限で 17 件は本文生成対象外",
    });
  });

  it("enabled queueだけ backlog 0をclearとして扱う", () => {
    expect(
      deriveQueueDisplay({
        mode: "enabled",
        backlog: 0,
        drainEstimateHours: 0,
        runTone: "ok",
      }),
    ).toMatchObject({
      state: "clear",
      tone: "ok",
      showBacklog: true,
      labelEn: "queue clear",
    });
  });

  it.each([
    ["disabled", "paused", "queue paused"],
    ["missing-binding", "unavailable", "binding unavailable"],
    ["error", "error", "queue error"],
    [null, "unknown", "snapshot unavailable"],
  ] as const)(
    "mode=%sでは backlog 0をclearとして表示しない",
    (mode, state, labelEn) => {
      expect(
        deriveQueueDisplay({
          mode,
          backlog: 0,
          drainEstimateHours: 0,
          runTone: "ok",
        }),
      ).toMatchObject({
        state,
        showBacklog: false,
        labelEn,
      });
    },
  );

  it("run停止中は保持済みETAを確定値として表示しない", () => {
    expect(
      deriveQueueDisplay({
        mode: "enabled",
        backlog: 433,
        drainEstimateHours: 13,
        runTone: "err",
        runState: "failed",
      }),
    ).toMatchObject({
      state: "waiting-for-run",
      tone: "neutral",
      backlog: 433,
      showBacklog: true,
      labelJa: "収集再開待ち",
      labelEn: "waiting for a successful run",
    });
  });

  it("late runではneutral toneで待機し、保持済みETAを隠す", () => {
    expect(
      deriveQueueDisplay({
        mode: "enabled",
        backlog: 12,
        drainEstimateHours: 4,
        runTone: "warn",
        runState: "late",
      }),
    ).toMatchObject({
      state: "waiting-for-run",
      tone: "neutral",
      backlog: 12,
      showBacklog: true,
      labelEn: "waiting for a successful run",
    });
  });

  it("active queueのETAを日単位へ丸める", () => {
    expect(
      deriveQueueDisplay({
        mode: "enabled",
        backlog: 433,
        drainEstimateHours: 44,
        runTone: "warn",
      }),
    ).toMatchObject({
      state: "active",
      labelJa: "現在値で約 2d",
      labelEn: "about 2d at current throughput",
    });
  });

  it("EntryCardは個別記事の待機と全体Queueの稼働を区別する", () => {
    const source = readFileSync(
      join(process.cwd(), "web/src/components/EntryCard.astro"),
      "utf8",
    );

    expect(summaryQueueCardCopy("active")).toEqual({
      badgeJa: "要約を準備中",
      badgeEn: "Summary in preparation",
      detailJa: "AI 要約はまもなく追加されます",
      detailEn: "The AI summary will be added shortly",
    });
    expect(summaryQueueCardCopy("waiting-for-run")).toMatchObject({
      badgeJa: "要約を準備中",
      detailJa: "更新の再開後に AI 要約が追加されます",
    });
    expect(source).toContain("summaryQueueCardCopy(summaryQueue.state)");
    // The card renders only the badge; queue detail copy stays available for
    // /status but is no longer shown per entry (site audit).
    expect(source).toContain("data-summary-queue-badge-ja");
    expect(source).not.toContain("data-summary-queue-detail-ja");
    expect(source).not.toContain("AI summary queued");
    expect(source).not.toContain("summaryQueue.showEstimate");
    expect(source).not.toContain("summaryQueue.estimateHours");
  });

  it("Status exposes the persisted summary Queue snapshot stage", () => {
    const metrics = readFileSync(
      join(process.cwd(), "web/src/lib/metrics.ts"),
      "utf8",
    );
    const status = readFileSync(
      join(process.cwd(), "web/src/pages/status.astro"),
      "utf8",
    );

    expect(metrics).toContain("summaryQueueSnapshotStage");
    expect(status).toContain("data-summary-queue-snapshot-stage");
    expect(status).toContain("DASHBOARD_METRICS.summaryQueueSnapshotStage");
  });
});
