import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  DISPATCH_LOOKUP_RUNS,
  RECONCILE_RUN_TITLE,
  RECONCILE_WINDOW_MS,
  decidePublisherDispatch,
  dispatchInputs,
  isDailyReconcileDue,
  reconcileBoundaryMs,
  runScheduledPublisherDispatch,
  type PublisherDispatchEnv,
} from "../worker/src/publisher-dispatch.ts";

// Big-bets 08 (2026-12-24): the dispatch body carried no inputs, so every
// hourly run inherited the workflow default `full_reconcile=true` and spent
// about seven minutes on the full build + E2E that R-026 reserves for 02:17
// UTC. These tests pin the mode of every dispatch, the daily reconcile, and
// that the mode cannot change what gets collected or published.

const ENV: PublisherDispatchEnv = {
  PUBLISHER_REPOSITORY: "Studio344/tech-dashboard",
  PUBLISHER_WORKFLOW_REF: "Studio344/tech-dashboard/.github/workflows/publisher.yml@refs/heads/main",
  GITHUB_DISPATCH_TOKEN: "github_pat_test",
};
const PUBLISH_TITLE = "Publisher / publish";
const log = () => {};
const at = (iso: string) => Date.parse(iso);
const run = (iso: string, title = PUBLISH_TITLE, status = "completed") => ({
  createdAt: iso,
  status,
  title,
});

/**
 * A GitHub that records what was dispatched, driven one 30-minute tick at a
 * time. Faults hit the listed ticks only.
 */
function simulate(options: {
  from: string;
  ticks: number;
  lookupFailsAt?: string[];
  dispatchFailsAt?: string[];
  runMinutes?: (fullReconcile: boolean) => number;
}) {
  const runs: Array<{ created_at: string; display_title: string; finishesAt: number }> = [];
  const dispatched: Array<{ at: string; fullReconcile: boolean }> = [];
  const runMinutes = options.runMinutes ?? ((fullReconcile: boolean) => (fullReconcile ? 7 : 1));
  let nowMs = at(options.from);
  const fetchImpl = (async (url: string, init?: RequestInit) => {
    const stamp = new Date(nowMs).toISOString();
    if (url.endsWith("/dispatches")) {
      if (options.dispatchFailsAt?.includes(stamp)) return new Response(null, { status: 502 });
      const body = JSON.parse(String(init?.body)) as {
        ref: string;
        inputs: { dry_run: string; full_reconcile: string };
      };
      expect(body.ref).toBe("main");
      expect(body.inputs.dry_run).toBe("false");
      expect(["true", "false"]).toContain(body.inputs.full_reconcile);
      const fullReconcile = body.inputs.full_reconcile === "true";
      runs.unshift({
        created_at: stamp,
        display_title: fullReconcile ? RECONCILE_RUN_TITLE : PUBLISH_TITLE,
        finishesAt: nowMs + runMinutes(fullReconcile) * 60_000,
      });
      dispatched.push({ at: stamp, fullReconcile });
      return new Response(null, { status: 204 });
    }
    if (options.lookupFailsAt?.includes(stamp)) return new Response("{}", { status: 500 });
    expect(url).toContain(`/runs?per_page=${DISPATCH_LOOKUP_RUNS}`);
    return new Response(
      JSON.stringify({
        workflow_runs: runs.slice(0, DISPATCH_LOOKUP_RUNS).map((entry) => ({
          created_at: entry.created_at,
          display_title: entry.display_title,
          status: entry.finishesAt > nowMs ? "in_progress" : "completed",
        })),
      }),
      { status: 200 },
    );
  }) as unknown as typeof fetch;
  return {
    dispatched,
    fullAt: () => dispatched.filter((entry) => entry.fullReconcile).map((entry) => entry.at),
    async run() {
      for (let tick = 0; tick < options.ticks; tick += 1) {
        await runScheduledPublisherDispatch(ENV, { fetchImpl, nowMs, log });
        nowMs += 30 * 60_000;
      }
    },
  };
}

describe("daily full reconcile rule", () => {
  it("always sends both mode inputs as explicit strings", () => {
    expect(dispatchInputs(false)).toEqual({ dry_run: "false", full_reconcile: "false" });
    expect(dispatchInputs(true)).toEqual({ dry_run: "false", full_reconcile: "true" });
  });

  it("places the boundary at the most recent 02:17 UTC", () => {
    const boundary = (iso: string) => new Date(reconcileBoundaryMs(at(iso))).toISOString();
    expect(boundary("2026-12-24T02:16:59.999Z")).toBe("2026-12-23T02:17:00.000Z");
    expect(boundary("2026-12-24T02:17:00.000Z")).toBe("2026-12-24T02:17:00.000Z");
    expect(boundary("2026-12-25T00:00:00.000Z")).toBe("2026-12-24T02:17:00.000Z");
  });

  it("is owed from 02:17 UTC until a reconcile run exists or the window closes", () => {
    const publishOnly = [run("2026-12-24T02:00:10Z"), run("2026-12-24T01:00:10Z")];
    expect(isDailyReconcileDue(publishOnly, at("2026-12-24T02:00:00Z"))).toBe(false);
    expect(isDailyReconcileDue(publishOnly, at("2026-12-24T02:30:00Z"))).toBe(true);
    expect(isDailyReconcileDue([], at("2026-12-24T03:00:00Z"))).toBe(true);
    expect(RECONCILE_WINDOW_MS).toBe(6 * 60 * 60_000);
    expect(isDailyReconcileDue(publishOnly, at("2026-12-24T08:16:59Z"))).toBe(true);
    expect(isDailyReconcileDue(publishOnly, at("2026-12-24T08:17:00Z"))).toBe(false);
  });

  it("counts any reconcile run since the boundary and none from before it", () => {
    const now = at("2026-12-24T03:30:00Z");
    // GitHub's own 17 2 * * * schedule, a manual run, a failed or running one.
    expect(isDailyReconcileDue([run("2026-12-24T02:19:40Z", RECONCILE_RUN_TITLE)], now)).toBe(false);
    expect(isDailyReconcileDue([run("2026-12-24T02:17:00Z", RECONCILE_RUN_TITLE, "in_progress")], now)).toBe(false);
    expect(isDailyReconcileDue([run("2026-12-23T03:00:05Z", RECONCILE_RUN_TITLE)], now)).toBe(true);
    expect(isDailyReconcileDue([run("2026-12-24T02:16:59Z", RECONCILE_RUN_TITLE)], now)).toBe(true);
    expect(isDailyReconcileDue([run("2026-12-24T03:00:05Z", "Publisher / dry-run")], now)).toBe(true);
    expect(isDailyReconcileDue([run("garbage", RECONCILE_RUN_TITLE)], now)).toBe(true);
  });

  it("replaces the hourly run instead of adding one, and never overrides a skip", () => {
    // The 02:00 run is 30 minutes old: the reconcile waits for the next slot.
    expect(decidePublisherDispatch([run("2026-12-24T02:00:10Z")], at("2026-12-24T02:30:00Z"))).toMatchObject({
      action: "skip",
      reason: "recent-run",
    });
    expect(
      decidePublisherDispatch([run("2026-12-24T01:00:10Z", PUBLISH_TITLE, "in_progress")], at("2026-12-24T02:30:00Z")),
    ).toMatchObject({ action: "skip", reason: "active-run" });
    expect(decidePublisherDispatch([run("2026-12-24T02:00:10Z")], at("2026-12-24T03:00:00Z"))).toMatchObject({
      action: "dispatch",
      fullReconcile: true,
    });
    expect(
      decidePublisherDispatch([run("2026-12-24T03:00:10Z", RECONCILE_RUN_TITLE)], at("2026-12-24T04:00:00Z")),
    ).toMatchObject({ action: "dispatch", fullReconcile: false });
    // Outside the window an hourly dispatch is incremental.
    expect(decidePublisherDispatch([run("2026-12-24T11:00:10Z")], at("2026-12-24T12:00:00Z"))).toMatchObject({
      action: "dispatch",
      fullReconcile: false,
    });
  });
});

describe("daily full reconcile over simulated days", () => {
  it("runs one full reconcile a day and keeps every other hourly run incremental", async () => {
    const simulation = simulate({ from: "2026-12-24T00:00:00.000Z", ticks: 3 * 48 });
    await simulation.run();
    expect(simulation.fullAt()).toEqual([
      "2026-12-24T03:00:00.000Z",
      "2026-12-25T03:00:00.000Z",
      "2026-12-26T03:00:00.000Z",
    ]);
    // Freshness: still one run every hour, none dropped or added by the reconcile.
    expect(simulation.dispatched).toHaveLength(3 * 24);
    const gaps = simulation.dispatched
      .slice(1)
      .map((entry, index) => (Date.parse(entry.at) - Date.parse(simulation.dispatched[index]!.at)) / 60_000);
    expect(new Set(gaps)).toEqual(new Set([60]));
  });

  it("logs the mode of the reconcile dispatch", async () => {
    const lines: string[] = [];
    const fetchImpl = (async (url: string) =>
      url.endsWith("/dispatches")
        ? new Response(null, { status: 204 })
        : new Response(
            JSON.stringify({
              workflow_runs: [
                { created_at: "2026-12-24T02:00:10Z", status: "completed", display_title: PUBLISH_TITLE },
              ],
            }),
            { status: 200 },
          )) as unknown as typeof fetch;
    await runScheduledPublisherDispatch(ENV, {
      fetchImpl,
      nowMs: at("2026-12-24T03:00:00Z"),
      log: (line) => lines.push(line),
    });
    expect(lines).toEqual([
      "[dispatch] requested Publisher reconcile run: newest run started 59 min ago; daily full reconcile is due",
    ]);
  });

  it("still delivers the reconcile after failed lookups and rejected dispatches", async () => {
    const simulation = simulate({
      from: "2026-12-24T00:00:00.000Z",
      ticks: 48,
      lookupFailsAt: ["2026-12-24T03:00:00.000Z"],
      dispatchFailsAt: ["2026-12-24T03:30:00.000Z", "2026-12-24T04:00:00.000Z"],
    });
    await simulation.run();
    expect(simulation.fullAt()).toEqual(["2026-12-24T04:30:00.000Z"]);
  });

  it("still delivers the reconcile when a run is in progress across the 02:17 boundary", async () => {
    // The 02:00 run takes 190 minutes, so the 02:30-05:00 ticks all see it active.
    const simulation = simulate({
      from: "2026-12-24T02:00:00.000Z",
      ticks: 20,
      runMinutes: (fullReconcile) => (fullReconcile ? 7 : 190),
    });
    await simulation.run();
    expect(simulation.fullAt()).toEqual(["2026-12-24T05:30:00.000Z"]);
  });

  it("does not repeat the reconcile after GitHub's own 02:17 schedule ran it", async () => {
    const calls: string[] = [];
    const fetchImpl = (async (url: string, init?: RequestInit) => {
      if (url.endsWith("/dispatches")) {
        calls.push(String(init?.body));
        return new Response(null, { status: 204 });
      }
      return new Response(
        JSON.stringify({
          workflow_runs: [
            { created_at: "2026-12-24T03:00:10Z", status: "completed", display_title: PUBLISH_TITLE },
            { created_at: "2026-12-24T02:21:00Z", status: "completed", display_title: RECONCILE_RUN_TITLE },
          ],
        }),
        { status: 200 },
      );
    }) as unknown as typeof fetch;
    await runScheduledPublisherDispatch(ENV, { fetchImpl, nowMs: at("2026-12-24T04:00:00Z"), log });
    expect(calls.map((body) => JSON.parse(body).inputs)).toEqual([
      { dry_run: "false", full_reconcile: "false" },
    ]);
  });

  it("goes back to incremental runs when the reconcile could not start inside its window", async () => {
    const lookupFailsAt: string[] = [];
    for (let ms = at("2026-12-24T02:30:00Z"); ms < at("2026-12-24T08:17:00Z"); ms += 30 * 60_000) {
      lookupFailsAt.push(new Date(ms).toISOString());
    }
    const simulation = simulate({ from: "2026-12-24T00:00:00.000Z", ticks: 2 * 48, lookupFailsAt });
    await simulation.run();
    // The outage moved the hourly phase to :30, so the next day's first
    // dispatch after 02:17 UTC is the 02:30 one.
    expect(simulation.fullAt()).toEqual(["2026-12-25T02:30:00.000Z"]);
    expect(simulation.dispatched.find((entry) => entry.at === "2026-12-24T08:30:00.000Z")).toEqual({
      at: "2026-12-24T08:30:00.000Z",
      fullReconcile: false,
    });
  });
});

// The dispatcher only chooses the verification depth. What gets collected,
// detected as changed and committed must be identical in both modes, or an
// incremental hour could drop a change the full run would have published.
describe("hourly incremental contract in the workflow", () => {
  const workflow = readFileSync(".github/workflows/publisher.yml", "utf8");
  const step = (name: string) => {
    const start = workflow.indexOf(`      - name: ${name}\n`);
    expect(start, `step "${name}" exists`).toBeGreaterThan(-1);
    const next = workflow.indexOf("\n      - name: ", start + 1);
    return workflow.slice(start, next === -1 ? undefined : next);
  };

  it("is incremental unless a full reconcile is asked for explicitly", () => {
    const inputs = workflow.slice(workflow.indexOf("workflow_dispatch:"), workflow.indexOf("concurrency:"));
    expect(inputs).toMatch(/full_reconcile:\n\s+description: [^\n]+\n\s+type: boolean\n\s+default: false\n/);
    expect(inputs).toMatch(/dry_run:\n\s+description: [^\n]+\n\s+type: boolean\n\s+default: false\n/);
    expect(workflow).toContain(
      "PUBLISHER_FULL_RECONCILE: ${{ (github.event_name == 'schedule' && github.event.schedule == '17 2 * * *') || (github.event_name == 'workflow_dispatch' && inputs.full_reconcile && !inputs.dry_run) }}",
    );
  });

  it("keeps the daily 02:17 UTC schedule and the run title the dispatcher looks for", () => {
    expect(workflow).toContain('- cron: "17 2 * * *"');
    expect(workflow.split("\n")[1]).toBe(
      "run-name: Publisher / ${{ github.event_name == 'schedule' && github.event.schedule == '17 2 * * *' && 'reconcile' || github.event_name == 'workflow_dispatch' && inputs.dry_run && 'dry-run' || github.event_name == 'workflow_dispatch' && inputs.full_reconcile && 'reconcile' || 'publish' }}",
    );
    expect(RECONCILE_RUN_TITLE).toBe("Publisher / reconcile");
    expect(readFileSync("scripts/check-production-health.mjs", "utf8")).toContain(`"${RECONCILE_RUN_TITLE}"`);
  });

  it("collects, detects changes and publishes the same way in both modes", () => {
    for (const name of [
      "Prepare publisher output",
      "Commit and push verified data",
      "Flush verified Queue and KV effects",
    ]) {
      expect(step(name), `${name} must not depend on the mode`).not.toContain("PUBLISHER_FULL_RECONCILE");
    }
    const commit = step("Commit and push verified data");
    expect(commit).toContain("if: steps.publisher.outputs.changed == 'true' && env.PUBLISHER_DRY_RUN != 'true'");
    // Every generated data file is staged; one left behind fails the run
    // instead of being silently dropped from the commit.
    expect(commit).toContain("xargs -0 git add --");
    expect(commit).toContain('test -z "$(git diff --name-only -- data)"');
    expect(commit).toContain("npm run publisher:run -- --preflight");

    // The data pipeline cannot even see the mode.
    const sources = ["scripts/run-publisher.ts", "scripts/publisher-impact.ts"];
    const walk = (dir: string) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const path = join(dir, entry.name);
        if (entry.isDirectory()) walk(path);
        else if (/\.(?:ts|mts|mjs|js)$/.test(entry.name)) sources.push(path);
      }
    };
    walk("harness");
    expect(sources.length).toBeGreaterThan(5);
    for (const path of sources) {
      expect(readFileSync(path, "utf8"), path).not.toMatch(/PUBLISHER_FULL_RECONCILE|full_reconcile/);
    }
  });

  it("verifies a changed incremental run before the commit and leaves the full build to the reconcile", () => {
    const verify = step("Verify incremental data and invalidation plan");
    expect(verify).toContain("steps.publisher.outputs.changed == 'true'");
    expect(verify).toContain("env.PUBLISHER_FULL_RECONCILE != 'true'");
    expect(verify).toContain("npm run secrets:scan");
    expect(verify).toContain("tests/data-schema.test.ts");
    expect(workflow.indexOf("Verify incremental data and invalidation plan")).toBeLessThan(
      workflow.indexOf("Commit and push verified data"),
    );
    for (const name of ["Install full reconciliation dependencies", "Run full static reconciliation"]) {
      expect(step(name)).toContain("if: env.PUBLISHER_FULL_RECONCILE == 'true'");
    }
  });
});
