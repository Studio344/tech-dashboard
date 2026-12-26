import { describe, it, expect } from "vitest";

import {
  GH_RAW_RETRY_DELAYS_MS,
  fetchWithTimeout,
  ghFetch,
  ghGetFileRaw,
} from "../worker/src/index.ts";

// Build a fetch stand-in that replays a fixed sequence of actions. A number is
// an HTTP status (a fresh Response is returned each call so the body is never
// reused); "throw" simulates a network rejection (no response received). The
// last action is repeated for any extra calls so "always 5xx"/"always throw"
// cases need only one entry.
function mockFetch(actions: Array<number | "throw">): {
  impl: typeof fetch;
  count: () => number;
} {
  let i = 0;
  let count = 0;
  const impl = (async () => {
    count++;
    const action = actions[Math.min(i++, actions.length - 1)];
    if (action === "throw") throw new TypeError("network fail");
    return new Response(action >= 500 ? "err" : "ok", { status: action });
  }) as unknown as typeof fetch;
  return { impl, count: () => count };
}

const fast = { backoffMs: () => 0 } as const;

describe("ghFetch (timeout + retry)", () => {
  it("returns the response without retrying on success", async () => {
    const { impl, count } = mockFetch([200]);
    const res = await ghFetch("https://api.github.com/x", {}, "gh test", { fetchImpl: impl, ...fast });
    expect(res.status).toBe(200);
    expect(count()).toBe(1);
  });

  it("does not retry deterministic 4xx (auth/not-found)", async () => {
    const { impl, count } = mockFetch([404]);
    const res = await ghFetch("https://api.github.com/x", {}, "gh test", { fetchImpl: impl, ...fast });
    expect(res.status).toBe(404);
    expect(count()).toBe(1);
  });

  it("retries a transient 5xx then succeeds", async () => {
    const { impl, count } = mockFetch([503, 503, 200]);
    const res = await ghFetch("https://api.github.com/x", {}, "gh test", { fetchImpl: impl, retries: 2, ...fast });
    expect(res.status).toBe(200);
    expect(count()).toBe(3);
  });

  it("retries a 429 rate-limit then succeeds", async () => {
    const { impl, count } = mockFetch([429, 200]);
    const res = await ghFetch("https://api.github.com/x", {}, "gh test", { fetchImpl: impl, retries: 2, ...fast });
    expect(res.status).toBe(200);
    expect(count()).toBe(2);
  });

  it("returns the final 5xx to the caller after exhausting retries", async () => {
    const { impl, count } = mockFetch([503]); // repeats -> always 503
    const res = await ghFetch("https://api.github.com/x", {}, "gh test", { fetchImpl: impl, retries: 2, ...fast });
    expect(res.status).toBe(503);
    expect(count()).toBe(3); // attempts 0, 1, 2
  });

  it("retries a network rejection then succeeds", async () => {
    const { impl, count } = mockFetch(["throw", 200]);
    const res = await ghFetch("https://api.github.com/x", {}, "gh test", { fetchImpl: impl, retries: 2, ...fast });
    expect(res.status).toBe(200);
    expect(count()).toBe(2);
  });

  it("throws after exhausting retries on a persistent network failure", async () => {
    const { impl, count } = mockFetch(["throw"]); // repeats -> always throws
    await expect(
      ghFetch("https://api.github.com/x", {}, "gh test", { fetchImpl: impl, retries: 2, ...fast }),
    ).rejects.toThrow(/network fail/);
    expect(count()).toBe(3);
  });
});

describe("fetchWithTimeout", () => {
  it("returns the response on success", async () => {
    const ok = (async () => new Response("ok", { status: 200 })) as unknown as typeof fetch;
    const res = await fetchWithTimeout("https://api.github.com/x", {}, 1000, "gh fast", ok);
    expect(res.status).toBe(200);
  });

  it("throws a labeled timeout error when the request hangs until aborted", async () => {
    // Mimic a hung upstream: only settles when the AbortController fires.
    const hanging = ((_url: string, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        const signal = init?.signal as AbortSignal | undefined;
        signal?.addEventListener("abort", () => reject(new Error("aborted")));
      })) as unknown as typeof fetch;
    await expect(
      fetchWithTimeout("https://api.github.com/x", {}, 20, "gh slow", hanging),
    ).rejects.toThrow(/gh slow timeout after 20ms/);
  });
});

describe("ghGetFileRaw (transient raw 503)", () => {
  // 2026-12-25/26: Publisher runs 51727411793, 51947957011 and 51952110965
  // failed on a raw.githubusercontent.com `503 Backend.max_conn` for an
  // archive month / data/index.json and the next run succeeded. The old
  // default (3 attempts, ~2.25s of backoff) did not span the burst.
  const env = {
    GH_TOKEN: "test-token",
    GITHUB_OWNER: "owner",
    GITHUB_REPO: "repo",
    GITHUB_BRANCH: "main",
  };

  function stubRaw(actions: Array<{ status: number; body: string }>) {
    let count = 0;
    const urls: string[] = [];
    const fetchImpl = (async (url: string) => {
      urls.push(String(url));
      const action = actions[Math.min(count++, actions.length - 1)];
      return new Response(action.body, { status: action.status });
    }) as unknown as typeof fetch;
    const sleeps: number[] = [];
    const backoffMs = (attempt: number) => {
      const ms = GH_RAW_RETRY_DELAYS_MS[attempt - 1] ?? 0;
      sleeps.push(ms);
      return 0; // record the schedule, do not actually wait
    };
    return { urls, sleeps, count: () => count, options: { fetchImpl, backoffMs } };
  }

  const backendMaxConn = { status: 503, body: "Backend.max_conn" };

  it("recovers when Backend.max_conn 503s are followed by a 200", async () => {
    const stub = stubRaw([
      backendMaxConn,
      backendMaxConn,
      backendMaxConn,
      { status: 200, body: '{"count":1}\n' },
    ]);
    await expect(
      ghGetFileRaw(env, "data/index.json", "captured-sha", stub.options),
    ).resolves.toEqual({ content: '{"count":1}\n' });
    // The fourth attempt is beyond the old 3-attempt default.
    expect(stub.count()).toBe(4);
    expect(stub.sleeps).toEqual([...GH_RAW_RETRY_DELAYS_MS.slice(0, 3)]);
    expect(stub.urls).toEqual(
      Array(4).fill(
        "https://raw.githubusercontent.com/owner/repo/captured-sha/data/index.json",
      ),
    );
  });

  it("still throws when the 503 persists through every retry", async () => {
    const stub = stubRaw([backendMaxConn]);
    await expect(
      ghGetFileRaw(env, "data/archive/2024-06.json", "captured-sha", stub.options),
    ).rejects.toThrow("gh raw data/archive/2024-06.json 503: Backend.max_conn");
    expect(stub.count()).toBe(GH_RAW_RETRY_DELAYS_MS.length + 1);
    expect(stub.sleeps).toEqual([...GH_RAW_RETRY_DELAYS_MS]);
  });

  it("does not retry a 404 (absent baseline file)", async () => {
    const stub = stubRaw([{ status: 404, body: "404: Not Found" }]);
    await expect(
      ghGetFileRaw(env, "data/bodies.json", "captured-sha", stub.options),
    ).resolves.toBeNull();
    expect(stub.count()).toBe(1);
    expect(stub.sleeps).toEqual([]);
  });

  it("keeps the default retry budget well under a minute", () => {
    const totalDelay = GH_RAW_RETRY_DELAYS_MS.reduce((sum, ms) => sum + ms, 0);
    expect(GH_RAW_RETRY_DELAYS_MS.length).toBeGreaterThanOrEqual(3);
    expect(totalDelay).toBeLessThan(60_000);
  });
});
