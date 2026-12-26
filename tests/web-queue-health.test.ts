import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  bodyNetDrain,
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

// 2026-12-26: /status said 98 hours, the backlog over what one run sends. New
// articles came to wait meanwhile, and the real figure was about 160 hours.
describe("bodyNetDrain", () => {
  const HOUR = 3_600_000;
  const T0 = Date.parse("2026-12-26T00:00:00.000Z");
  const sample = (hours: number, backlog: number, merged: number) => ({
    at: new Date(T0 + hours * HOUR).toISOString(),
    backlog,
    merged,
  });
  // Ten hours: the backlog fell by 18 while 50 bodies were merged, so 32
  // articles came to wait, 3.2 an hour.
  const trend = [sample(0, 312, 0), sample(3, 306, 15), sample(6, 301, 15), sample(10, 294, 20)];

  it("takes the articles that newly come to wait off what a run sends", () => {
    // 5 a run - 3.2 an hour = 1.8 an hour; 294 / 1.8 = 163.3.
    expect(bodyNetDrain({ bodyBacklog: 294, bodyEnqueueCap: 5, bodyBacklogTrend: trend })).toEqual({
      hours: 164,
      notShrinking: false,
    });
    // The same backlog over the allowance alone would be 59 hours.
    expect(Math.ceil(294 / 5)).toBe(59);
  });

  it("follows a larger allowance at once, because the arrivals are measured apart from it", () => {
    // 10 a run - 3.2 an hour = 6.8 an hour; 294 / 6.8 = 43.2.
    expect(bodyNetDrain({ bodyBacklog: 294, bodyEnqueueCap: 10, bodyBacklogTrend: trend })).toEqual({
      hours: 44,
      notShrinking: false,
    });
  });

  it("says that the backlog does not shrink when a run sends no more than arrives", () => {
    for (const bodyEnqueueCap of [0, 3]) {
      expect(bodyNetDrain({ bodyBacklog: 294, bodyEnqueueCap, bodyBacklogTrend: trend })).toEqual({
        hours: null,
        notShrinking: true,
      });
    }
    // Exactly as many as arrive: 4 a run against 40 arrivals in 10 hours.
    expect(
      bodyNetDrain({ bodyBacklog: 300, bodyEnqueueCap: 4, bodyBacklogTrend: [sample(0, 300, 0), sample(10, 300, 40)] }),
    ).toEqual({ hours: null, notShrinking: true });
  });

  it("gives no figure until the samples cover six hours", () => {
    const unknown = { hours: null, notShrinking: false };
    const health = { bodyBacklog: 294, bodyEnqueueCap: 5 };
    expect(bodyNetDrain(health)).toEqual(unknown);
    expect(bodyNetDrain({ ...health, bodyBacklogTrend: [] })).toEqual(unknown);
    expect(bodyNetDrain({ ...health, bodyBacklogTrend: [sample(0, 300, 0)] })).toEqual(unknown);
    expect(
      bodyNetDrain({ ...health, bodyBacklogTrend: [sample(0, 300, 0), sample(5.9, 294, 20)] }),
    ).toEqual(unknown);
    expect(
      bodyNetDrain({ ...health, bodyBacklogTrend: [sample(0, 300, 0), sample(6, 294, 18)] }),
    ).toEqual({ hours: 98, notShrinking: false });
  });

  it("gives no figure without a backlog or an allowance, and zero hours for an empty backlog", () => {
    const unknown = { hours: null, notShrinking: false };
    expect(bodyNetDrain(undefined)).toEqual(unknown);
    expect(bodyNetDrain(null)).toEqual(unknown);
    expect(bodyNetDrain({ bodyEnqueueCap: 5, bodyBacklogTrend: trend })).toEqual(unknown);
    expect(bodyNetDrain({ bodyBacklog: 294, bodyBacklogTrend: trend })).toEqual(unknown);
    expect(bodyNetDrain({ bodyBacklog: 0, bodyEnqueueCap: 0 })).toEqual({ hours: 0, notShrinking: false });
  });

  it("leaves out what is not a sample, and reads the samples in order of time", () => {
    const messy = [
      trend[3],
      null,
      "sample",
      { at: "not a date", backlog: 1, merged: 1 },
      { at: sample(20, 0, 0).at, backlog: -1, merged: 0 },
      { at: sample(20, 0, 0).at, backlog: 10 },
      trend[0],
      trend[2],
      trend[1],
    ];
    expect(bodyNetDrain({ bodyBacklog: 294, bodyEnqueueCap: 5, bodyBacklogTrend: messy })).toEqual({
      hours: 164,
      notShrinking: false,
    });
    expect(bodyNetDrain({ bodyBacklog: 294, bodyEnqueueCap: 5, bodyBacklogTrend: "trend" })).toEqual({
      hours: null,
      notShrinking: false,
    });
  });

  it("does not count articles that left without a body as help", () => {
    // The backlog fell by 30 with 10 merged: 20 passed the retention age.
    expect(
      bodyNetDrain({ bodyBacklog: 270, bodyEnqueueCap: 5, bodyBacklogTrend: [sample(0, 300, 0), sample(10, 270, 10)] }),
    ).toEqual({ hours: 54, notShrinking: false });
  });
});

describe("deriveQueueDisplay", () => {
  it("says that the body backlog does not shrink instead of an estimate", () => {
    const shown = deriveQueueDisplay({
      mode: "enabled",
      backlog: 294,
      drainEstimateHours: null,
      notShrinking: true,
      runTone: "ok",
    });
    expect(shown).toMatchObject({
      state: "active",
      tone: "warn",
      labelJa: "新着が上回り、減っていません",
      labelEn: "not shrinking: new articles keep pace",
    });
    // Without it, a missing figure reads as one that is still being worked out.
    expect(
      deriveQueueDisplay({ mode: "enabled", backlog: 294, drainEstimateHours: null, runTone: "ok" }),
    ).toMatchObject({ labelJa: "目安を計算中", labelEn: "estimate pending" });
    // The storage limit still comes first.
    expect(
      deriveQueueDisplay({
        mode: "enabled",
        backlog: 294,
        drainEstimateHours: null,
        notShrinking: true,
        budgetExcludedCount: 3,
        runTone: "ok",
      }).labelJa,
    ).toContain("全件の完了見込みなし");
  });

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

    // The body estimate is the net one, on the server and after a client refresh.
    expect(metrics).toContain("bodyNetDrain(WORKER_HEALTH)");
    expect(metrics).not.toContain("WORKER_HEALTH?.bodyQueueDrainEstimateHours");
    expect(status).toContain("notShrinking: DASHBOARD_METRICS.bodyQueueNotShrinking");
    expect(status).toContain('notShrinking: card.dataset.bodyQueueNotShrinking === "true"');
    expect(metrics).toContain("summaryQueueSnapshotStage");
    expect(status).toContain("data-summary-queue-snapshot-stage");
    expect(status).toContain("DASHBOARD_METRICS.summaryQueueSnapshotStage");
  });
});
