/**
 * Regression guard for the hybrid home timeline: day groups there are
 * `[data-day-group]` sections that nest their cards, unlike the flat
 * `.day-header` lists. The filter must hide a fully muted day and rewrite the
 * count of a partially muted one. Uses a minimal fake DOM (the test
 * environment is node and no DOM library is installed).
 */
import { describe, expect, it } from "vitest";
import { initCategoryVisibility } from "../web/src/lib/category-visibility-client.ts";

interface FakeEl {
  dataset: Record<string, string>;
  hidden: boolean;
  textContent: string;
  querySelector: (selector: string) => FakeEl | null;
  querySelectorAll: (selector: string) => FakeEl[];
  addEventListener: (type: string, fn: unknown) => void;
}

function el(init: Partial<FakeEl> & { children?: Record<string, FakeEl[]> } = {}): FakeEl {
  const children = init.children ?? {};
  return {
    dataset: init.dataset ?? {},
    hidden: false,
    textContent: init.textContent ?? "",
    querySelector: (selector) => children[selector]?.[0] ?? null,
    querySelectorAll: (selector) => children[selector] ?? [],
    addEventListener: () => {},
  };
}

const card = (category: string) =>
  el({ dataset: { category, catvis: "visible" } });

function dayGroup(cards: FakeEl[]) {
  const count = el({ textContent: `${cards.length} entries` });
  const group = el({
    children: {
      "article.card[data-category]": cards,
      ".day-count": [count],
    },
  });
  return { group, count };
}

function run(groups: FakeEl[], cards: FakeEl[]) {
  const scope = el({
    children: {
      "article.card[data-category]": cards,
      "[data-day-group]": groups,
    },
  });
  const filterRoot = el();
  initCategoryVisibility(filterRoot as unknown as Element, scope as unknown as Element);
}

describe("category filter on nested day groups", () => {
  it("hides a day whose cards are all in default-muted lanes", () => {
    const cards = [card("cline"), card("cursor")];
    const { group, count } = dayGroup(cards);
    run([group], cards);
    expect(cards.map((c) => c.dataset.catvis)).toEqual(["muted", "muted"]);
    expect(group.hidden).toBe(true);
    expect(count.textContent).toBe("0 / 2 entries");
  });

  it("keeps a partially muted day and shows visible / total", () => {
    const cards = [card("claude"), card("cline"), card("copilot")];
    const { group, count } = dayGroup(cards);
    run([group], cards);
    expect(group.hidden).toBe(false);
    expect(count.textContent).toBe("2 / 3 entries");
  });

  it("leaves a fully visible day and an empty day untouched", () => {
    const full = [card("claude")];
    const a = dayGroup(full);
    const b = dayGroup([]);
    run([a.group, b.group], full);
    expect(a.group.hidden).toBe(false);
    expect(a.count.textContent).toBe("1 entries");
    expect(b.group.hidden).toBe(false);
    expect(b.count.textContent).toBe("0 entries");
  });
});
