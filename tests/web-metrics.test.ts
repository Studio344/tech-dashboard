import { expect, it, vi } from "vitest";
import { DASHBOARD_METRICS } from "../web/src/lib/metrics.ts";

// The real metrics module over the committed data, with the queue telemetry of
// a run that has entries in the retry cooldown.
vi.mock("../web/src/lib/data.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../web/src/lib/data.ts")>()),
  WORKER_HEALTH: {
    summaryQueueBacklog: 30,
    summaryQueueCooldownCount: 10,
    summaryQueueDrainEstimateHours: 1,
    queueCap: 35,
    // 2026-12-26: 294 articles wait, a run sends 5, about 3.2 an hour arrive.
    bodyBacklog: 294,
    bodyEnqueueCap: 5,
    bodyQueueDrainEstimateHours: 59,
    bodyBacklogTrend: [
      { at: "2026-12-26T00:00:00.000Z", backlog: 312, merged: 0 },
      { at: "2026-12-26T10:00:00.000Z", backlog: 294, merged: 50 },
    ],
  },
}));

it("shows the body estimate net of new arrivals, not the Publisher's backlog over allowance", () => {
  expect(DASHBOARD_METRICS).toMatchObject({
    bodyQueueBacklog: 294,
    bodyQueueDrainEstimateHours: 164,
    bodyQueueNotShrinking: false,
  });
});

it("counts cooling entries as waiting in the metrics of /status and /metrics.json", () => {
  expect(DASHBOARD_METRICS).toMatchObject({
    summaryQueueBacklog: 40,
    summaryQueueDrainEstimateHours: 2,
  });
});
