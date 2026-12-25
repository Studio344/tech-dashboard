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
  },
}));

it("counts cooling entries as waiting in the metrics of /status and /metrics.json", () => {
  expect(DASHBOARD_METRICS).toMatchObject({
    summaryQueueBacklog: 40,
    summaryQueueDrainEstimateHours: 2,
  });
});
