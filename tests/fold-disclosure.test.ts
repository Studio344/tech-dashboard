/**
 * Regression guard for the shared phone fold (fold-disclosure-client.ts):
 * the trending-topics chip row (TimelineRightRail.astro) and the timeline
 * category filter fold behind a header toggle at <=720px, and the toggle must
 * keep `data-collapsed` and `aria-expanded` in step. The component markup is
 * read as text so the toggle selector, the server-rendered closed state and
 * the ARIA wiring cannot drift from the script. Uses a minimal fake DOM (the
 * test environment is node and no DOM library is installed).
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { initFoldDisclosure } from "../web/src/lib/fold-disclosure-client.ts";

interface FakeEl {
  dataset: Record<string, string>;
  attributes: Record<string, string>;
  listeners: Array<() => void>;
  setAttribute: (name: string, value: string) => void;
  querySelector: (selector: string) => FakeEl | null;
  addEventListener: (type: string, fn: () => void) => void;
  click: () => void;
}

function el(dataset: Record<string, string> = {}, children: Record<string, FakeEl> = {}): FakeEl {
  const node: FakeEl = {
    dataset,
    attributes: {},
    listeners: [],
    setAttribute: (name, value) => {
      node.attributes[name] = value;
    },
    querySelector: (selector) => children[selector] ?? null,
    addEventListener: (type, fn) => {
      if (type === "click") node.listeners.push(fn);
    },
    click: () => {
      for (const fn of node.listeners) fn();
    },
  };
  return node;
}

const TOPICS_TOGGLE = "[data-narrow-topics-toggle]";

describe("shared phone fold toggle", () => {
  it("opens and closes, moving data-collapsed and aria-expanded together", () => {
    const toggle = el();
    const root = el({ collapsed: "true" }, { [TOPICS_TOGGLE]: toggle });
    initFoldDisclosure(root as unknown as Element, TOPICS_TOGGLE);

    toggle.click();
    expect(root.dataset.collapsed).toBe("false");
    expect(toggle.attributes["aria-expanded"]).toBe("true");

    toggle.click();
    expect(root.dataset.collapsed).toBe("true");
    expect(toggle.attributes["aria-expanded"]).toBe("false");
  });

  it("only wires the toggle it was asked for", () => {
    const other = el();
    const root = el({ collapsed: "true" }, { "[data-category-filter-toggle]": other });
    initFoldDisclosure(root as unknown as Element, TOPICS_TOGGLE);

    expect(other.listeners).toHaveLength(0);
    other.click();
    expect(root.dataset.collapsed).toBe("true");
  });
});

describe("trending-topics chip row markup", () => {
  const source = readFileSync(
    new URL("../web/src/components/TimelineRightRail.astro", import.meta.url),
    "utf8",
  );
  const nav = source.slice(source.indexOf("<nav"), source.indexOf("</nav>"));

  it("starts closed on the server and wires the toggle to the chip list", () => {
    expect(nav).toMatch(/<nav[^>]*\bdata-narrow-topics\b[^>]*\bdata-collapsed="true"/s);
    const button = nav.slice(nav.indexOf("<button"), nav.indexOf("</button>"));
    expect(button).toContain('type="button"');
    expect(button).toContain("data-narrow-topics-toggle");
    expect(button).toContain('aria-expanded="false"');
    expect(button).toContain('aria-controls="narrow-topics-panel"');
    expect(button).toContain('aria-describedby="narrow-topics-state"');
    expect(nav).toMatch(/<ul[^>]*\bid="narrow-topics-panel"/s);
    expect(nav).toMatch(/<span[^>]*\bid="narrow-topics-state"/s);
    expect(source).toContain(`initFoldDisclosure(topicsRoot, "${TOPICS_TOGGLE}")`);
  });

  it("names the toggle and the closed summary in both languages", () => {
    expect(nav).toContain('<span class="i18n-ja">話題のトピックを開閉</span>');
    expect(nav).toContain('<span class="i18n-en" lang="en">Toggle trending topics</span>');
    expect(nav).toContain('<span class="i18n-ja">ほか{moreCount}件</span>');
    expect(nav).toContain('<span class="i18n-en" lang="en">+{moreCount} more</span>');
  });
});
