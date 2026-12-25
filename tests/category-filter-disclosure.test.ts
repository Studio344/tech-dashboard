/**
 * Regression guard for the phone fold of the timeline category filter
 * (CategoryFilter.astro, <=720px): the toggle keeps `data-collapsed` and
 * `aria-expanded` in step, and the header's "N categories shown" count
 * follows the chips, since a closed panel shows no chip. Uses a minimal fake
 * DOM (the test environment is node and no DOM library is installed).
 */
import { describe, expect, it } from "vitest";
import {
  initCategoryFilterDisclosure,
  initCategoryVisibility,
} from "../web/src/lib/category-visibility-client.ts";

interface FakeEl {
  dataset: Record<string, string>;
  hidden: boolean;
  textContent: string;
  attributes: Record<string, string>;
  listeners: Record<string, Array<(event: { target: FakeEl }) => void>>;
  setAttribute: (name: string, value: string) => void;
  querySelector: (selector: string) => FakeEl | null;
  querySelectorAll: (selector: string) => FakeEl[];
  addEventListener: (type: string, fn: (event: { target: FakeEl }) => void) => void;
  closest: (selector: string) => FakeEl | null;
  click: () => void;
}

function el(
  init: { dataset?: Record<string, string>; children?: Record<string, FakeEl[]> } = {},
): FakeEl {
  const children = init.children ?? {};
  const node: FakeEl = {
    dataset: init.dataset ?? {},
    hidden: false,
    textContent: "",
    attributes: {},
    listeners: {},
    setAttribute: (name, value) => {
      node.attributes[name] = value;
    },
    querySelector: (selector) => children[selector]?.[0] ?? null,
    querySelectorAll: (selector) => children[selector] ?? [],
    addEventListener: (type, fn) => {
      (node.listeners[type] ??= []).push(fn);
    },
    closest: () => null,
    click: () => {
      for (const fn of node.listeners.click ?? []) fn({ target: node });
    },
  };
  return node;
}

describe("category filter fold toggle", () => {
  it("opens and closes, moving data-collapsed and aria-expanded together", () => {
    const toggle = el();
    const root = el({
      dataset: { collapsed: "true" },
      children: { "[data-category-filter-toggle]": [toggle] },
    });
    initCategoryFilterDisclosure(root as unknown as Element);

    toggle.click();
    expect(root.dataset.collapsed).toBe("false");
    expect(toggle.attributes["aria-expanded"]).toBe("true");

    toggle.click();
    expect(root.dataset.collapsed).toBe("true");
    expect(toggle.attributes["aria-expanded"]).toBe("false");
  });

  it("does nothing when the filter has no toggle", () => {
    const root = el({ dataset: { collapsed: "true" } });
    expect(() => initCategoryFilterDisclosure(root as unknown as Element)).not.toThrow();
    expect(root.dataset.collapsed).toBe("true");
  });
});

describe("category filter state line", () => {
  it("writes the shown-category count to every language span", () => {
    const chips = ["claude", "cline", "copilot", "cursor"].map((slug) =>
      el({ dataset: { categoryToggle: slug } }),
    );
    const counts = [el(), el()];
    const root = el({
      children: {
        "[data-category-toggle]": chips,
        "[data-category-filter-shown-count]": counts,
      },
    });
    const scope = el();
    initCategoryVisibility(root as unknown as Element, scope as unknown as Element);

    const shown = chips.filter((chip) => chip.attributes["aria-pressed"] === "true").length;
    // cline and cursor are default-muted lanes (category-visibility.ts).
    expect(shown).toBe(2);
    expect(counts.map((count) => count.textContent)).toEqual(["2", "2"]);
  });
});
