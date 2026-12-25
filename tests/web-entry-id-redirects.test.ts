import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";

import {
  ENTRY_ID_REDIRECTS,
  entryIdRedirectLocation,
} from "../web/functions/_shared/entry-id-redirects.ts";
import { onRequestGet } from "../web/functions/e/[id].ts";
import { ENTRY_ID_REDIRECTS_DATA } from "../web/redirects/entry-id-redirects.data.ts";

const OLD_ID = "0123456789abcdef";
const NEW_ID = "fedcba9876543210";
const redirects = { [OLD_ID]: { to: NEW_ID, url: "openai.com/index/example" } };

function context(url: string, response: Response) {
  return { request: new Request(url), next: vi.fn(async () => response) };
}

describe("entryIdRedirectLocation", () => {
  it("maps a moved article id to its current id and keeps the query", () => {
    expect(entryIdRedirectLocation(`https://techdb.example/e/${OLD_ID}/?lang=en`, redirects))
      .toBe(`https://techdb.example/e/${NEW_ID}/?lang=en`);
    expect(entryIdRedirectLocation(`https://techdb.example/e/${OLD_ID}`, redirects))
      .toBe(`https://techdb.example/e/${NEW_ID}/`);
  });

  it("ignores unknown ids, non-article paths and self mappings", () => {
    expect(entryIdRedirectLocation(`https://techdb.example/e/${NEW_ID}/`, redirects)).toBeNull();
    expect(entryIdRedirectLocation(`https://techdb.example/e/${OLD_ID}/extra/`, redirects)).toBeNull();
    expect(entryIdRedirectLocation("https://techdb.example/e/constructor/", redirects)).toBeNull();
    expect(entryIdRedirectLocation(`https://techdb.example/e/${OLD_ID}/`, {
      [OLD_ID]: { to: OLD_ID, url: "x" },
    })).toBeNull();
  });
});

describe("generated entry id redirects", () => {
  const file = { redirects: ENTRY_ID_REDIRECTS_DATA };

  it("load without a JSON import (Pages Functions bundlers reject import attributes)", () => {
    for (const path of [
      "../web/functions/_shared/entry-id-redirects.ts",
      "../web/functions/_shared/entry-id-redirects.data.ts",
      "../web/redirects/entry-id-redirects.data.ts",
    ]) {
      expect(readFileSync(new URL(path, import.meta.url), "utf8")).not.toMatch(/\bwith\s*\{\s*type:/);
    }
    expect(existsSync(new URL("../web/redirects/entry-id-redirects.json", import.meta.url))).toBe(false);
  });

  it("are well-formed 16-hex ids that never chain or loop", () => {
    const entries = Object.entries(file.redirects);
    expect(entries.length).toBeGreaterThan(0);
    for (const [from, { to, url }] of entries) {
      expect(from).toMatch(/^[0-9a-f]{16}$/);
      expect(to).toMatch(/^[0-9a-f]{16}$/);
      expect(to).not.toBe(from);
      expect(url.length).toBeGreaterThan(0);
      // A target that is itself a redirect source would chain (or loop).
      expect(Object.hasOwn(file.redirects, to)).toBe(false);
    }
  });

  it("are what the Function serves", () => {
    // Identity, not equality: a stale copy at another path would still be equal.
    expect(ENTRY_ID_REDIRECTS).toBe(file.redirects);
  });
});

describe("/e/[id] Pages Function", () => {
  const [movedId, movedTarget] = Object.entries(ENTRY_ID_REDIRECTS)[0]!;

  it("301-redirects a moved id whose page is gone, without letting the browser remember it", async () => {
    const response = await onRequestGet(
      context(`https://techdb.example/e/${movedId}/?lang=en`, new Response("not found", { status: 404 })),
    );
    expect(response.status).toBe(301);
    expect(response.headers.get("location"))
      .toBe(`https://techdb.example/e/${movedTarget.to}/?lang=en`);
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  it("serves a built page even when its id has a recorded move", async () => {
    const page = new Response("<html></html>", { status: 200, headers: { "content-type": "text/html" } });
    const response = await onRequestGet(context(`https://techdb.example/e/${movedId}/`, page));
    expect(response).toBe(page);
  });

  it("keeps the 404 for ids without a recorded move", async () => {
    const notFound = new Response("not found", { status: 404 });
    const response = await onRequestGet(context("https://techdb.example/e/aaaaaaaaaaaaaaaa/", notFound));
    expect(response).toBe(notFound);
  });
});
