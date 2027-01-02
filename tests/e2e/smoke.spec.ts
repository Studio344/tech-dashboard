import { readdirSync, readFileSync } from "node:fs";
import { readBodyStorageFromDisk } from "../../scripts/body-storage-node.mjs";
import type { Locator, Page, Route } from "@playwright/test";
import { expect, serveExternalImagesLocally, test } from "./hermetic-test.ts";
import {
  effectiveTitleLanguage,
  summaryForLangWithFallback,
  type SummaryDisplayEntry,
} from "../../web/src/lib/summary-display.ts";
import {
  PRIVACY_CONSENT_STORAGE_KEY,
  parsePrivacyConsent,
  privacyConsentState,
  ADVERTISING_REQUIRES_CONSENT,
} from "../../web/src/lib/privacy-consent.ts";
import { normalizeTagKey } from "../../web/src/lib/tag-normalize.ts";
import { coldArchiveAnchorId, parseColdArchiveSearchPayload } from "../../web/src/lib/cold-archive-search-core.ts";
import { isArchiveListableEntry } from "../../web/src/lib/entry-publication.ts";
import { RELAXED_QUERY_LIMIT, relaxedCjkSearchQueries } from "../../web/src/lib/search-relaxation.ts";
import { sectionizeBody } from "../../web/src/lib/body-sections.ts";
import {
  isAddressableDetailEntry,
  type DetailAddressableEntry,
} from "../../web/src/lib/detail-addressability.ts";
import { isBuiltDetailEntry, isListedEntry } from "./detail-route-fixture.ts";
import { hasUsablePhoto } from "../../web/src/lib/hybrid-design.ts";
import { CATEGORY_META } from "../../web/src/lib/category-meta.ts";
import { hasMeaningfulSourceSnippet } from "../../web/src/lib/source-snippet.ts";
import { DEFAULT_MUTED_CATEGORIES } from "../../web/src/lib/category-visibility.ts";
import { presentArticleChatTurn, validateArticleChat } from "../../web/src/lib/article-chat.ts";

/** Category count follows the taxonomy source of truth, not a hard-coded number. */
const CATEGORY_COUNT = CATEGORY_META.length;

const TIMELINE_ENTRY_LINK_SELECTOR =
  'main article.card:not([data-catvis="muted"]) h3.title > a[href^="/e/"]';
const REACTION_MUTATION_URL_RE = /\/api\/reactions\/[a-f0-9]{16}$/;
type SummaryFixtureEntry = SummaryDisplayEntry & {
  id: string;
  lang?: "ja" | "en";
};
const REACTION_VOTER_COOKIE_NAME = "__Host-techdb_reaction_voter";
const MOBILE_FIRST_DECISION_MAX_Y = 340;
const LAYOUT_SUBPIXEL_EPSILON_PX = 0.01;
const PRODUCTION_ORIGIN = "https://techdb.studio344.net";
// Tests that emulate PRODUCTION_ORIGIN would otherwise load the real gtag.js and
// send hits to the live GA4 property from CI; abort those requests instead.
const GOOGLE_ANALYTICS_REQUEST =
  /^https:\/\/(?:www\.googletagmanager\.com|(?:[a-z0-9-]+\.)*google-analytics\.com)\//;

function requirePresent<T>(
  value: T | null | undefined,
  message: string,
): T {
  if (value === null || value === undefined) {
    throw new Error(message);
  }
  return value;
}

interface PrivacyPromptProbeOptions {
  storedValue: string | null;
  failStorageRead?: boolean;
  measureLayoutShift?: boolean;
}

async function routeProductionHostToPreview(
  page: Page,
  baseURL: string,
): Promise<void> {
  await page.route(GOOGLE_ANALYTICS_REQUEST, (route) => route.abort("blockedbyclient"));
  await page.route(`${PRODUCTION_ORIGIN}/**`, async (route) => {
    const source = new URL(route.request().url());
    const target = new URL(`${source.pathname}${source.search}`, baseURL);
    const response = await route.fetch({ url: target.href });
    await route.fulfill({ response });
  });
}

async function installPrivacyPromptProbe(
  page: Page,
  options: PrivacyPromptProbeOptions,
): Promise<void> {
  await page.addInitScript(
    ({ storedValue, failStorageRead, measureLayoutShift, storageKey }) => {
      window.localStorage.clear();
      if (storedValue !== null) {
        window.localStorage.setItem(storageKey, storedValue);
      }
      if (failStorageRead) {
        const getItem = Storage.prototype.getItem;
        Object.defineProperty(Storage.prototype, "getItem", {
          configurable: true,
          value(this: Storage, key: string) {
            if (key === storageKey) throw new Error("storage unavailable");
            return getItem.call(this, key);
          },
        });
      }

      const state = window as typeof window & {
        __privacyPromptFirstLayout?: {
          display: string;
          height: number;
          hidden: boolean;
          inert: boolean;
          rootState: string;
        };
        __privacyConsentCls?: number;
        __privacyConsentClsObserver?: PerformanceObserver;
      };
      let promptCaptureScheduled = false;
      const capturePrompt = () => {
        if (state.__privacyPromptFirstLayout || promptCaptureScheduled) return;
        const prompt = document.querySelector<HTMLElement>(".privacy-consent-prompt");
        if (!prompt?.querySelector("[data-consent-choice]")) return;
        const rootState = document.documentElement.dataset.privacyConsentPrompt;
        if (rootState !== "visible" && rootState !== "hidden") return;
        promptCaptureScheduled = true;
        requestAnimationFrame(() => {
          const currentPrompt =
            document.querySelector<HTMLElement>(".privacy-consent-prompt");
          if (!currentPrompt) return;
          const rect = currentPrompt.getBoundingClientRect();
          state.__privacyPromptFirstLayout = {
            display: getComputedStyle(currentPrompt).display,
            height: rect.height,
            hidden: currentPrompt.hidden,
            inert: currentPrompt.hasAttribute("inert"),
            rootState:
              document.documentElement.dataset.privacyConsentPrompt ?? "",
          };
          promptObserver.disconnect();
        });
      };
      const promptObserver = new MutationObserver(capturePrompt);
      promptObserver.observe(document, {
        attributes: true,
        attributeFilter: ["data-privacy-consent-prompt"],
        childList: true,
        subtree: true,
      });
      capturePrompt();

      if (measureLayoutShift && "PerformanceObserver" in window) {
        state.__privacyConsentCls = 0;
        const layoutShiftObserver = new PerformanceObserver((list) => {
          for (const entry of list.getEntries()) {
            const shift = entry as PerformanceEntry & {
              hadRecentInput?: boolean;
              value?: number;
            };
            if (!shift.hadRecentInput && typeof shift.value === "number") {
              state.__privacyConsentCls =
                (state.__privacyConsentCls ?? 0) + shift.value;
            }
          }
        });
        layoutShiftObserver.observe({
          type: "layout-shift",
          buffered: true,
        } as PerformanceObserverInit);
        state.__privacyConsentClsObserver = layoutShiftObserver;
      }
    },
    {
      ...options,
      storageKey: PRIVACY_CONSENT_STORAGE_KEY,
    },
  );
}

async function collectStablePrivacyLayout(page: Page) {
  return page.evaluate(async () => {
    await document.fonts.ready;
    let previous = "";
    let stableFrames = 0;
    for (let frame = 0; frame < 20 && stableFrames < 3; frame += 1) {
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      const rect = (selector: string) => {
        const box = document.querySelector<HTMLElement>(selector)?.getBoundingClientRect();
        return box
          ? [box.x, box.y, box.width, box.height].map((value) => value.toFixed(2))
          : [];
      };
      const current = JSON.stringify({
        prompt: rect(".privacy-consent-prompt"),
        banner: rect(".banner"),
        ticker: rect(".ticker-bar"),
        layout: rect(".layout"),
      });
      stableFrames = current === previous ? stableFrames + 1 : 0;
      previous = current;
    }

    const state = window as typeof window & {
      __privacyPromptFirstLayout?: {
        display: string;
        height: number;
        hidden: boolean;
        inert: boolean;
        rootState: string;
      };
      __privacyConsentCls?: number;
      __privacyConsentClsObserver?: PerformanceObserver;
    };
    const observer = state.__privacyConsentClsObserver;
    if (observer) {
      for (const entry of observer.takeRecords()) {
        const shift = entry as PerformanceEntry & {
          hadRecentInput?: boolean;
          value?: number;
        };
        if (!shift.hadRecentInput && typeof shift.value === "number") {
          state.__privacyConsentCls = (state.__privacyConsentCls ?? 0) + shift.value;
        }
      }
      observer.disconnect();
    }
    const prompt = document.querySelector<HTMLElement>(".privacy-consent-prompt");
    const promptBox = prompt?.getBoundingClientRect();
    return {
      stable: stableFrames >= 3,
      cls:
        typeof state.__privacyConsentCls === "number"
          ? Number(state.__privacyConsentCls.toFixed(6))
          : null,
      firstLayout: state.__privacyPromptFirstLayout ?? null,
      promptVisible: Boolean(
        promptBox &&
          promptBox.width > 0 &&
          promptBox.height > 0 &&
          getComputedStyle(prompt).visibility !== "hidden",
      ),
      promptHidden: prompt?.hidden ?? true,
      promptInert: prompt?.hasAttribute("inert") ?? true,
      rootState:
        document.documentElement.dataset.privacyConsentPrompt ?? "",
      advertisingState:
        document.documentElement.dataset.advertisingConsent ?? "",
      overflow:
        document.documentElement.scrollWidth - window.innerWidth,
    };
  });
}

async function expectMobileFirstDecisionNearViewport(page: Page): Promise<void> {
  const featured = page.locator("article.featured").first();
  await expect(featured).toHaveClass(/is-visible/, { timeout: 5000 });
  await expect
    .poll(async () => Math.round((await featured.boundingBox())?.y ?? Number.POSITIVE_INFINITY), {
      message: "mobile first decision item remains near the first viewport",
    })
    .toBeLessThanOrEqual(MOBILE_FIRST_DECISION_MAX_Y);
}

/**
 * At <=720px the category chips are folded behind the header toggle
 * (CategoryFilter.astro). Opens the panel when that toggle is shown and
 * closed; a no-op on wider viewports, where the toggle is not rendered.
 */
async function openCategoryFilterIfFolded(page: Page): Promise<void> {
  const toggle = page.locator("[data-category-filter] [data-category-filter-toggle]");
  if (!(await toggle.isVisible())) return;
  if ((await toggle.getAttribute("aria-expanded")) === "true") return;
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
}

/**
 * Opts the reader into every default-muted timeline category via the filter
 * UI, so tests that exercise contracts on those lanes' cards (e.g. the
 * pending-summary copy on cline releases) see them despite the default mute
 * (category-visibility.ts).
 */
async function enableMutedTimelineCategories(page: Page): Promise<void> {
  const filter = page.locator("[data-category-filter]");
  if ((await filter.count()) === 0) return;
  await openCategoryFilterIfFolded(page);
  const mutedChips = filter.locator('[data-category-toggle][data-state="muted"]');
  while ((await mutedChips.count()) > 0) {
    await mutedChips.first().click();
  }
}

async function expectPagefindReady(page: Page): Promise<void> {
  await expect
    .poll(
      () => page.evaluate(() => typeof (window as any).__pagefind?.search === "function"),
      { timeout: 10_000 },
    )
    .toBe(true);
}

async function settleResponsiveLayout(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      ),
  );
}

async function expectTouchTargets(
  page: Page,
  selector: string,
  label: string,
): Promise<void> {
  const targets = page.locator(selector);
  const count = await targets.count();
  expect(count, `${label} exposes touch targets`).toBeGreaterThan(0);

  const geometry = await targets.evaluateAll((nodes) => {
    const boxes = nodes.map((node, index) => {
      const rect = node.getBoundingClientRect();
      return {
        index,
        width: rect.width,
        height: rect.height,
        left: rect.left,
        right: rect.right,
        top: rect.top,
        bottom: rect.bottom,
      };
    });
    const overlaps: Array<[number, number]> = [];
    boxes.forEach((box, index) => {
      boxes.slice(index + 1).forEach((other) => {
        if (
          box.left < other.right &&
          box.right > other.left &&
          box.top < other.bottom &&
          box.bottom > other.top
        ) {
          overlaps.push([box.index, other.index]);
        }
      });
    });
    return {
      boxes,
      overlaps,
      overflow: document.documentElement.scrollWidth - window.innerWidth,
      viewportWidth: window.innerWidth,
    };
  });

  expect(geometry.overlaps, `${label} targets do not overlap`).toEqual([]);
  expect(geometry.overflow, `${label} page has no horizontal overflow`).toBeLessThanOrEqual(0);
  for (const box of geometry.boxes) {
    expect(box.width, `${label} target ${box.index} keeps a 44px width`).toBeGreaterThanOrEqual(44);
    expect(box.height, `${label} target ${box.index} keeps a 44px height`).toBeGreaterThanOrEqual(44);
    expect(box.left, `${label} target ${box.index} stays inside the left edge`).toBeGreaterThanOrEqual(0);
    expect(box.right, `${label} target ${box.index} stays inside the right edge`).toBeLessThanOrEqual(
      geometry.viewportWidth,
    );
  }
}

async function expectTargetOwnsCenter(target: Locator, label: string): Promise<void> {
  await target.scrollIntoViewIfNeeded();
  await expect(target).toBeVisible();
  expect(
    await target.evaluate((node) => {
      const rect = node.getBoundingClientRect();
      const hit = document.elementFromPoint(
        rect.left + rect.width / 2,
        rect.top + rect.height / 2,
      );
      return hit === node || (hit instanceof Node && node.contains(hit));
    }),
    `${label} owns its center hit target`,
  ).toBe(true);
}

async function expectResponsivePageHero(
  page: Page,
  path: string,
  topLevel = false,
): Promise<void> {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(path);
  const hero = page.locator(".page-hero").first();
  await expect(hero).toBeVisible();
  // Every route except the home page carries a trail back to it, so the
  // crumb bar is present at the same place on every page a reader can land on.
  await expect(
    page.locator(".crumb-bar"),
    `${path} renders breadcrumbs`,
  ).toHaveCount(1);
  const desktopBox = await hero.boundingBox();
  expect(desktopBox, `${path} desktop hero box`).not.toBeNull();
  expect(
    desktopBox!.height,
    `${path} desktop hero has page-banner presence`,
  ).toBeGreaterThan(120);
  const innerBox = await hero.locator(".page-hero-inner").boundingBox();
  expect(innerBox, `${path} desktop hero inner box`).not.toBeNull();
  expect(Math.round(innerBox!.width), `${path} desktop hero inner width`).toBe(1280);
  if (topLevel) {
    await expect(hero, `${path} top-level hero class`).toHaveClass(
      /page-hero-top-level/,
    );
    const metricBoxes = await hero.locator(".page-hero-metric").evaluateAll((items) =>
      items.map((item) => item.getBoundingClientRect().width)
    );
    expect(metricBoxes, `${path} top-level hero metric count`).toHaveLength(6);
    expect(
      Math.max(...metricBoxes) - Math.min(...metricBoxes),
      `${path} top-level metric widths match`,
    ).toBeLessThanOrEqual(1);
    const metricScopes = await hero.locator(".page-hero-metric").evaluateAll((items) =>
      items.map((item) => ({
        scope: item.getAttribute("data-metric-scope") ?? "",
        describedBy: item.getAttribute("aria-describedby") ?? "",
        detail:
          item.querySelector(".page-hero-metric-detail")?.textContent?.trim() ??
          "",
      }))
    );
    expect(
      metricScopes.every(
        (metric) =>
          metric.scope.length > 0 &&
          metric.describedBy.length > 0 &&
          metric.detail.length > 0,
      ),
      `${path} metrics expose a population or time-window definition`,
    ).toBe(true);
  }
  await expect
    .poll(() =>
      page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)
    )
    .toBe(true);

  await page.setViewportSize({ width: 390, height: 844 });
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      ),
  );
  await expect(hero).toBeVisible();
  const mobileBox = await hero.boundingBox();
  expect(mobileBox, `${path} mobile hero box`).not.toBeNull();
  expect(mobileBox!.height, `${path} mobile hero stays compact`).toBeLessThan(310);
  await expect
    .poll(() =>
      page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)
    )
    .toBe(true);
}

function hasReactionIdentityCookie(headers: Record<string, string>): boolean {
  return (headers.cookie ?? "")
    .split(";")
    .some((cookie) => cookie.trim().startsWith(`${REACTION_VOTER_COOKIE_NAME}=`));
}

async function rejectMutationWithoutIdentity(route: Route): Promise<boolean> {
  expect(route.request().method(), "reaction mutation uses desired-state PUT").toBe("PUT");
  if (hasReactionIdentityCookie(route.request().headers())) return false;
  await route.fulfill({
    status: 409,
    contentType: "application/json",
    body: JSON.stringify({
      error: {
        code: "identity_required",
        message: "Anonymous voter identity is required",
      },
    }),
  });
  return true;
}

async function mockReactionIdentity(
  page: Page,
  onRequest: () => void = () => {},
): Promise<void> {
  await page.route("**/api/reactions/identity", async (route) => {
    expect(route.request().method(), "reaction identity bootstrap uses POST").toBe("POST");
    onRequest();
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      headers: {
        "Set-Cookie":
          `${REACTION_VOTER_COOKIE_NAME}=11111111-1111-4111-8111-111111111111; Path=/; HttpOnly; Secure; SameSite=Lax`,
      },
      body: JSON.stringify({ identity: { ready: true } }),
    });
  });
}

async function routeReactionConfig(page: Page, body: unknown, status = 200): Promise<void> {
  await page.route("**/api/reactions/config", async (route) => {
    expect(route.request().method(), "reaction config health check uses GET").toBe("GET");
    await route.fulfill({
      status,
      contentType: "application/json",
      body: JSON.stringify(body),
    });
  });
}

function reactionConfigCard(page: Page) {
  return page.locator('[data-health-scope="reaction-config"]');
}

test.describe("TECH Dashboard smoke", () => {
  test.beforeEach(async ({ context }) => {
    await context.route(GOOGLE_ANALYTICS_REQUEST, (route) => route.abort("blockedbyclient"));
  });

  test("unknown routes return a branded 404 with recovery paths", async ({ page }) => {
    const unknownRoutes = [
      "/e/0000000000000000/",
      "/c/does-not-exist/",
      "/t/nonexistenttagzz/",
    ];

    for (const route of unknownRoutes) {
      const response = await page.goto(route);
      expect(response?.status(), `${route} returns HTTP 404`).toBe(404);
      await expect(page.locator("#not-found-heading")).toContainText("ページが見つかりません");
      await expect(page.locator("section.banner h1")).toHaveCount(0);
      await expect(page.locator("main.not-found-page")).toBeVisible();
      expect(await page.locator("main.not-found-page").getAttribute("aria-labelledby")).toBeNull();
      await expect(page.locator(".not-found-actions")).toHaveAttribute(
        "aria-labelledby",
        "not-found-recovery-heading",
      );
      await expect(page.locator("[data-recovery-action]")).toHaveCount(3);
      await expect(page.locator("[data-recovery-action='search']")).toHaveAttribute("href", "/search");
      await expect(page.locator("[data-recovery-action='archive']")).toHaveAttribute("href", "/archive");
      await expect(page.locator("[data-recovery-action='home']")).toHaveAttribute("href", "/");
      await expect
        .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth))
        .toBe(true);
    }

    await page.locator(".lang-btn[data-lang='en']").click();
    await expect(page.locator("#not-found-heading .i18n-en")).toBeVisible();
    await expect(page.locator("#not-found-heading .i18n-en")).toHaveText("Page not found");
    await expect(page.locator("#not-found-recovery-heading .i18n-en")).toHaveText("Choose where to continue");

    await page.setViewportSize({ width: 390, height: 844 });
    await page.reload();
    await expect(page.locator("header .menu-trigger")).toBeHidden();
    await expect(page.locator(".mobile-tabbar")).toBeVisible();
    const mobileMetrics = await page.evaluate(() => {
      const actions = [...document.querySelectorAll<HTMLElement>("[data-recovery-action]")];
      const panel = document.querySelector<HTMLElement>(".not-found-panel");
      if (!panel) return null;
      return {
        actionHeights: actions.map((action) => action.getBoundingClientRect().height),
        panelWidth: panel.getBoundingClientRect().width,
        viewportWidth: window.innerWidth,
        overflow: document.documentElement.scrollWidth - window.innerWidth,
      };
    });
    const requiredMobileMetrics = requirePresent(
      mobileMetrics,
      "mobile 404 panel geometry is unavailable",
    );
    expect(requiredMobileMetrics.actionHeights).toHaveLength(3);
    expect(requiredMobileMetrics.actionHeights.every((height) => height >= 44)).toBe(true);
    expect(requiredMobileMetrics.panelWidth).toBeLessThanOrEqual(
      requiredMobileMetrics.viewportWidth - 32,
    );
    expect(requiredMobileMetrics.overflow).toBeLessThanOrEqual(0);
  });

  test("home renders primary sections", async ({ page }) => {
    await page.goto("/");
    await page.setViewportSize({ width: 1440, height: 900 });

    await expect(page.getByRole("link", { name: /TECH Dashboard/i })).toBeVisible();
    await expect(page.locator("section.banner h1")).toHaveCount(1);
    await expect(page.locator("section.banner h1 > .i18n-ja")).toBeVisible();
    // Since 2026-12-15 the Routing diagram tile is replaced by banner-wide
    // decorative motion (.banner-flow), hidden from assistive technology.
    // The source coverage it repeated stays in the "Sources" fact tile.
    await expect(page.locator(".dynamic-orbit")).toHaveCount(0);
    await expect(page.locator("section.banner > .banner-flow[aria-hidden='true'] .flow-lane")).toHaveCount(7);
    await expect(page.locator(".tb-slide.is-active").first()).toHaveAttribute("aria-hidden", "false");
    await expect(page.locator(".fallback-src-mark")).toHaveCount(0);
    const featuredHref = await page.locator("article.featured .featured-title a").getAttribute("href");
    const tickerHrefs = await page.locator(".ticker-bar .tb-slide").evaluateAll((slides) =>
      slides.map((slide) => slide.getAttribute("href")),
    );
    expect(featuredHref, "Featured exposes an article destination").toBeTruthy();
    expect(tickerHrefs, "Ticker does not repeat the Featured article").not.toContain(featuredHref);
    const topThreeHrefs = await page.locator(".top-rank-item .rank-content-link").evaluateAll((links) =>
      links.map((link) => link.getAttribute("href")),
    );
    expect(
      tickerHrefs.filter((href) => topThreeHrefs.includes(href)),
      "Ticker does not repeat the Top 3 articles",
    ).toEqual([]);
    const tickerSourceCounts = await page.locator(".ticker-bar .tb-slide").evaluateAll((slides) => {
      const countBy = (attribute: string) => slides.reduce<Record<string, number>>((counts, slide) => {
        const key = slide.getAttribute(attribute) ?? "";
        counts[key] = (counts[key] ?? 0) + 1;
        return counts;
      }, {});
      return {
        sources: countBy("data-source-id"),
        platforms: countBy("data-source-platform"),
      };
    });
    expect(Math.max(0, ...Object.values(tickerSourceCounts.sources))).toBeLessThanOrEqual(2);
    expect(Math.max(0, ...Object.values(tickerSourceCounts.platforms))).toBeLessThanOrEqual(2);
    await expect(page.locator('meta[name="description"]')).toHaveAttribute(
      "content",
      /公式発表.*コミュニティ記事.*毎時 1 バッチ.*約 6 時間周期/,
    );
    await expect(page.locator(".banner .tagline.tagline-full.i18n-ja")).toContainText(/毎時 1 バッチ.*約 6 時間周期/);
    // Inactive ticker slides must be hidden from AT and unfocusable (LL-078).
    // When the current JST day has only one published entry there are no
    // inactive slides yet (data-freshness dependent, LL-082) — a valid state,
    // so only assert the hidden semantics when inactive slides actually exist.
    const inactiveSlides = page.locator(".tb-slide:not(.is-active)");
    if ((await inactiveSlides.count()) > 0) {
      await expect(inactiveSlides.first()).toHaveAttribute("aria-hidden", "true");
      await expect(inactiveSlides.first()).toHaveAttribute("tabindex", "-1");
    }
    await expect(page.locator(".tb-slide[data-summary-state='pending']")).toHaveCount(0);
    const tickerMetaWithTags = page.locator(".tb-meta").filter({ has: page.locator(".tb-tag") });
    if ((await tickerMetaWithTags.count()) > 0) {
      expect(
        await tickerMetaWithTags.first().locator(".tb-sep").count(),
        "ticker metadata separates category and compact type badges",
      ).toBeGreaterThan(0);
    }
    await expect(page.locator(".banner-fact")).toHaveCount(3);
    // The rail is three figure tiles plus one run-health line. Each tile leads
    // with a number and names the population it counts; cadence lives in the
    // status line, not in a fourth card.
    for (const scope of ["timeline-live", "daily-published", "registry-live-sources"]) {
      const tile = page.locator(`.banner-fact[data-metric-scope="${scope}"]`);
      await expect(tile, `${scope} tile is present`).toHaveCount(1);
      await expect(tile.locator(".fact-cap"), `${scope} tile is captioned`).not.toBeEmpty();
      await expect(tile.locator(".fact-scope"), `${scope} tile names its population`).not.toBeEmpty();
    }
    await expect(
      page.locator('.banner-fact[data-metric-scope="registry-live-sources"] .fact-scope'),
    ).toContainText(/registry sources with live entries/i);
    await expect(page.locator(".banner-facts-status")).toContainText(/(更新|updated)/);
    // Top-3 source names are plain text since 2026-12-15 (the card itself is
    // the link; the source disclosure button inside it was removed).
    await page.locator(".top-rank-item .rank-source").first().evaluate((source) => {
      source.textContent = "Microsoft Foundry Engineering and AI Platform Updates";
    });
    await page.evaluate(async () => {
      await document.fonts.ready;
      await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    });
    // The geometry below is that of the page at rest. Sections enter with
    // `html.motion-ready [data-reveal]` (portal.css): 6px lower, moving up for
    // 0.4s once they are in view. Measured on 2026-12-30 (1440x900): the Top-3
    // heading ends at 857.25px while that runs and at 851.25px afterwards,
    // against a limit of 856.61px, so the test failed or passed by the moment
    // it measured (3 of 5 runs failed). The limits are unchanged.
    await page.waitForFunction(() => {
      for (
        let node: Element | null = document.querySelector(".top-rank .top-rank-head");
        node;
        node = node.parentElement
      ) {
        const transform = getComputedStyle(node).transform;
        if (transform !== "none" && transform !== "matrix(1, 0, 0, 1, 0, 0)") return false;
      }
      return true;
    });
    const desktopDensity = await page.evaluate(() => {
      const box = (selector: string) => {
        const element = document.querySelector(selector);
        if (!element) return null;
        const rect = element.getBoundingClientRect();
        return { y: rect.y, height: rect.height };
      };
      return {
        banner: box(".banner-inner"),
        main: box(".layout main"),
        topRank: box(".top-rank"),
        topRankHead: box(".top-rank .top-rank-head"),
        rankMeta: box(".top-rank-item .rank-meta"),
        rankSourceClipped: (() => {
          const label = document.querySelector<HTMLElement>(".top-rank-item .rank-source");
          return !!label
            && label.scrollWidth > label.clientWidth
            && getComputedStyle(label).textOverflow === "ellipsis";
        })(),
        visibleBottom: Math.min(
          window.innerHeight,
          document.querySelector(".footer-bar")?.getBoundingClientRect().top ?? window.innerHeight,
        ),
      };
    });
    expect(desktopDensity.banner?.height, "desktop hero stays decision-dense").toBeLessThanOrEqual(370);
    expect(desktopDensity.main?.y, "desktop decision area starts near the first viewport").toBeLessThanOrEqual(520);
    expect(desktopDensity.topRank?.y, "desktop ranked Top-3 begins within the first viewport").toBeLessThanOrEqual(900);
    expect(desktopDensity.rankMeta?.height, "desktop Top-3 metadata stays on one line").toBeLessThanOrEqual(28);
    expect(desktopDensity.rankSourceClipped, "long Top-3 source uses ellipsis").toBe(true);
    // Contract for PRODUCT.md principle 1 ("put the decision first"), as
    // revised for the hybrid design on 2026-12-11: the lead keeps its 400px
    // minimum, so the whole Top-3 no longer has to fit above the fixed footer. The Top-3 heading must still start in the first viewport, fully
    // readable above the footer, so the next decision is visible without scrolling.
    await expect(page.locator(".top-rank .top-rank-head")).toBeVisible();
    const desktopTopRankHead = requirePresent(
      desktopDensity.topRankHead,
      "desktop Top-3 heading geometry is unavailable",
    );
    expect(desktopTopRankHead.y, "desktop Top-3 heading is not above the viewport").toBeGreaterThanOrEqual(0);
    expect(
      desktopTopRankHead.y + desktopTopRankHead.height,
      "desktop Top-3 heading starts in the first viewport above the fixed footer",
    ).toBeLessThanOrEqual(desktopDensity.visibleBottom - 8);
    await expect(page.getByRole("link", { name: /重要記事を見る/ })).toBeVisible();
    await expect(
      page.locator("button[data-search-trigger]:visible").and(
        page.getByRole("button", { name: /検索/ }),
      ),
    ).toBeVisible();
    await expect(page.locator(".banner-quick-links").getByRole("link", { name: /カテゴリ/ })).toBeVisible();
    await expect(page.locator(".banner-quick-links").getByRole("link", { name: /arXiv/ })).toBeVisible();
    await expect(page.locator("section.stats")).toHaveCount(0);
    // Timeline right rail uses ranked lists so dense data remains scannable.
    const homeRail = page.locator(".layout aside.right.home-right");
    await expect(homeRail).toBeVisible();
    await expect(homeRail.locator(".home-side-metrics")).toBeVisible();
    // 2026-12-23: "Most active sources" left the home rail (the /status link
    // stays), and the rail no longer repeats the Daily Summary's 7-day count.
    await expect(homeRail.locator('[data-rail-ranking="sources"]')).toHaveCount(0);
    await expect(homeRail.locator("[data-activity-scope]")).toHaveCount(0);
    await expect(homeRail.locator(".home-side-metric")).toHaveCount(1);
    await expect(homeRail.locator('a.rail-action[href="/status"]')).toBeVisible();
    await expect(homeRail.locator('[data-rail-ranking="topics"]')).toBeVisible();
    await expect(homeRail.locator(".home-ranked-list")).toHaveCount(1);
    await expect(homeRail.locator(".home-ranked-row").first()).toBeVisible();
    await expect(homeRail.locator(".home-ranked-meter").first()).toBeVisible();
    // Trending topics rank by how many sources covered a topic in the last
    // 7 days (web/src/lib/topic-tags.ts): every row shows "N sources" with
    // N >= 2, in non-increasing order, and no format/venue tag is listed.
    const rankingScope = homeRail.locator("[data-ranking-scope='topic-sources-7d']");
    await expect(rankingScope).toBeVisible();
    await expect(rankingScope.locator(".i18n-ja")).toHaveText("直近7日に取り上げたソース数（arXiv を除く）");
    await expect(rankingScope.locator(".i18n-en")).toHaveText(
      "Sources covering it in the last 7 days (arXiv excluded)",
    );
    const topicRows = await homeRail.locator('[data-rail-ranking="topics"] .home-ranked-row').evaluateAll(
      (rows) =>
        rows.map((row) => ({
          tag: row.querySelector(".home-ranked-label")?.textContent?.trim() ?? "",
          sources: Number(row.querySelector<HTMLElement>(".home-ranked-count")?.dataset.topicSources),
          countText: row.querySelector<HTMLElement>(".home-ranked-count")?.innerText.trim() ?? "",
        })),
    );
    expect(topicRows.length).toBeGreaterThan(0);
    for (const [index, row] of topicRows.entries()) {
      expect(row.sources, `${row.tag} needs at least two sources`).toBeGreaterThanOrEqual(2);
      expect(row.countText, `${row.tag} shows its source count`).toBe(`${row.sources}ソース`);
      if (index > 0) {
        expect(row.sources, `${row.tag} keeps the source-count order`).toBeLessThanOrEqual(
          topicRows[index - 1]!.sources,
        );
      }
      expect(row.tag, "format and venue tags are not topics").not.toMatch(
        /^#(release|releases|changelog|news|github|qiita|zenn|tutorial|bug-fix|pre-release|arxiv|paper|ai)$/,
      );
    }
    expect(new Set(topicRows.map((row) => row.tag)).size, "merged synonyms never repeat a topic").toBe(
      topicRows.length,
    );
    // The old 2-column home-layout class must be gone (single canvas width source).
    await expect(page.locator(".home-layout")).toHaveCount(0);
    await expect(page.locator('script[src*="googlesyndication"]')).toHaveCount(0);
    // GA4 is gated to the production host; local preview must not load gtag.js or send hits.
    await expect(page.locator('script[src*="googletagmanager.com/gtag/js"]')).toHaveCount(0);
    expect(await page.evaluate(() => "gtag" in window)).toBe(false);
    await expect(page.locator("article.featured")).not.toContainText(/AI \u8981\u7d04\u672a\u751f\u6210|Summary pending|\u5f8c\u7d9a\u306e Worker run/);
    await expect(page.locator(".top-rank")).not.toContainText(/AI \u8981\u7d04\u672a\u751f\u6210|Summary pending|\u5f8c\u7d9a\u306e Worker run/);
    await expect(page.locator("article.featured [data-featured-importance]")).toBeVisible();
    await expect(page.locator("article.featured [data-featured-importance]")).toContainText(/重要度 (High|Medium|Info)/);
    const decisionFreshness = page.locator(
      ".top-rank-item .rank-freshness, article.featured .featured-freshness",
    );
    await expect(page.locator(
      ".top-rank-item .rank-freshness:not(.stale), article.featured .featured-freshness:not(.stale)",
    )).toHaveCount(0);
    await expect(page.locator("article.featured")).not.toContainText(
      /収集元 更新OK|Source feed current/,
    );
    await expect(page.locator(".top-rank")).not.toContainText(
      /収集元 更新OK|Source feed current/,
    );
    for (let index = 0; index < await decisionFreshness.count(); index++) {
      const warning = decisionFreshness.nth(index);
      await expect(warning).toHaveClass(/stale/);
      await expect(warning).toContainText(/収集元 更新遅延|Source feed stale/);
    }
    await expect(page.locator("#priority-heading")).toBeVisible();
    await expect(page.locator("#timeline-heading")).toBeVisible();
    const timelineArxivJa = page.locator('#timeline-heading .count .i18n-ja a[href="/arxiv"]');
    const timelineArxivEn = page.locator('#timeline-heading .count .i18n-en a[href="/arxiv"]');
    await expect(timelineArxivJa).toHaveText(/\d+ arXiv 論文は専用ページ/);
    await expect(timelineArxivEn).toHaveText(/\d+ arXiv papers on a separate page/);
    await expect(page.locator("#timeline-heading")).not.toContainText(/arXiv moved/);
    const order = await page.evaluate(() => {
      const featured = document.querySelector("article.featured") as HTMLElement | null;
      const topRank = document.querySelector(".top-rank") as HTMLElement | null;
      const digest = document.querySelector(".digest") as HTMLElement | null;
      if (!featured || !topRank || !digest) return null;
      return {
        featuredTop: featured.getBoundingClientRect().top,
        topRankTop: topRank.getBoundingClientRect().top,
        topRankRight: topRank.getBoundingClientRect().right,
        digestLeft: digest.getBoundingClientRect().left,
        digestInSideColumn: !!digest.closest("main.home-main > aside.home-right"),
        filterInSideColumn: !!document.querySelector("main.home-main > aside.home-right > [data-category-filter]"),
        filterUnderDigest: (() => {
          const filter = document.querySelector<HTMLElement>("[data-category-filter]");
          if (!filter) return false;
          const filterBox = filter.getBoundingClientRect();
          const digestBox = digest.getBoundingClientRect();
          return filterBox.top >= digestBox.bottom - 1
            && Math.abs(filterBox.left - digestBox.left) <= 1
            && Math.abs(filterBox.right - digestBox.right) <= 1;
        })(),
      };
    });
    expect(order, "featured / top-3 / daily summary sections are present").not.toBeNull();
    expect(order!.featuredTop, "featured appears before top-3").toBeLessThan(order!.topRankTop);
    // Since 2026-12-15 the Daily Summary lives in the side column: at 1440px
    // it sits beside the decision list instead of below the Top-3.
    expect(order!.digestInSideColumn, "daily summary is rendered in the home side column").toBe(true);
    expect(order!.digestLeft, "daily summary sits to the right of the decision list").toBeGreaterThan(
      order!.topRankRight,
    );
    // The category filter follows it into the side column (same width, below).
    expect(order!.filterInSideColumn, "category filter is rendered in the home side column").toBe(true);
    expect(order!.filterUnderDigest, "category filter sits under the daily summary in the side column").toBe(true);

    const decisionLinks = await page.evaluate(() => {
      const featuredHref = (document.querySelector("article.featured .featured-title a") as HTMLAnchorElement | null)?.getAttribute("href");
      const topHrefs = Array.from(document.querySelectorAll<HTMLAnchorElement>(".top-rank-list .top-rank-item .rank-content-link"))
        .map((a) => a.getAttribute("href"))
        .filter((href): href is string => !!href);
      const featuredSource = (document.querySelector<HTMLElement>("article.featured")?.dataset.source ?? "").trim();
      const featuredTopic = (document.querySelector<HTMLElement>("article.featured")?.dataset.decisionTopic ?? "").trim();
      const topSources = Array.from(document.querySelectorAll<HTMLElement>(".top-rank-list .top-rank-item"))
        .map((item) => (item.dataset.source ?? "").trim())
        .filter(Boolean);
      const topTopics = Array.from(document.querySelectorAll<HTMLElement>(".top-rank-list .top-rank-item"))
        .map((item) => (item.dataset.decisionTopic ?? "").trim())
        .filter(Boolean);
      const authorityBadge = document.querySelector("article.featured .featured-meta .badge[data-source-authority]") as HTMLElement | null;
      const importanceBadge = document.querySelector("article.featured .featured-meta [data-featured-importance]") as HTMLElement | null;
      return {
        featuredHref,
        topHrefs,
        featuredSource,
        featuredTopic,
        topSources,
        topTopics,
        sourceType: authorityBadge?.dataset.sourceType ?? "",
        sourceAuthority: authorityBadge?.dataset.sourceAuthority ?? "",
        authorityClass: authorityBadge?.className ?? "",
        authorityText: authorityBadge?.innerText.trim() ?? "",
        importanceTone: importanceBadge?.dataset.importanceTone ?? "",
        importanceLevel: importanceBadge?.dataset.importanceLevel ?? "",
        importanceClass: importanceBadge?.className ?? "",
      };
    });
    expect(decisionLinks.featuredHref, "featured item has an entry link").toBeTruthy();
    expect(decisionLinks.topHrefs.length, "top-3 keeps three entries with current data").toBe(3);
    expect(new Set(decisionLinks.topHrefs).size, "top-3 entries are distinct").toBe(3);
    expect(decisionLinks.featuredSource, "featured item exposes its raw source id").toBeTruthy();
    expect(decisionLinks.featuredTopic, "featured item exposes its decision topic").toBeTruthy();
    expect(decisionLinks.topSources.length, "top-3 items expose raw source ids").toBe(3);
    expect(decisionLinks.topTopics.length, "top-3 items expose decision topics").toBe(3);
    expect(
      decisionLinks.topHrefs.every((href) => href !== decisionLinks.featuredHref),
      "featured and top-3 should not overlap",
    ).toBe(true);
    expect(
      decisionLinks.topSources.every((source) => source !== decisionLinks.featuredSource),
      "top-3 should exclude the featured source stream, not only the featured entry id",
    ).toBe(true);
    expect(
      new Set([decisionLinks.featuredTopic, ...decisionLinks.topTopics]).size,
      "Spotlight and Top-3 should represent four distinct decision topics",
    ).toBe(4);
    expect(["official", "paper", "community", "news", "aggregator", "source"]).toContain(
      decisionLinks.sourceAuthority,
    );
    expect(decisionLinks.authorityClass).toContain("authority");
    expect(decisionLinks.authorityClass).toContain(decisionLinks.sourceAuthority);
    expect(decisionLinks.authorityText).toMatch(/公式|論文|コミュニティ|報道|集約|出典/);
    expect(["high", "medium", "normal"]).toContain(decisionLinks.importanceTone);
    const expectedTone = ({
      "3": "high",
      "2": "medium",
      "1": "normal",
    } as const)[decisionLinks.importanceLevel as "1" | "2" | "3"];
    expect(expectedTone, "featured importance level should map to an explicit tone").toBe(decisionLinks.importanceTone);
    expect(decisionLinks.importanceClass).toContain("importance-badge");
    expect(decisionLinks.importanceClass).toContain(expectedTone);
    // Hybrid lead kicker since 2026-12-10 (2ab6b861): "Spotlight · <category>
    // · <importance>" replaced the "summary-ready priority pick" phrase. The
    // same contract is asserted in "Spotlight copy describes priority without
    // claiming newest".
    await expect(page.locator(".featured-label .i18n-ja")).toContainText(
      /^Spotlight · .+ · 重要度 (High|Medium|Info)$/,
    );
    await expect(page.locator(".featured-label .i18n-en")).toContainText(
      /^Spotlight · .+ · (High priority|Medium priority|Informational)$/,
    );
    await expect(page.locator(".featured-label")).not.toContainText(/編集部選定|editor pick/i);
    await expect(page.locator(".top-rank-title .i18n-ja")).toContainText("次に見る Top 3");
    await expect(page.locator(".top-rank-title .i18n-en")).toContainText(
      "Next 3 to review",
    );
    await expect(page.locator(".featured-freshness:not(.stale)")).toHaveCount(0);
    // The kicker names the importance level ("重要度 High" / "High priority")
    // but still carries no ranking claim, selection rationale or authority.
    await expect(page.locator(".featured-label")).not.toContainText(
      /優先度トップ|top priority update|選定根拠|Selection basis|公式|Official|importance/i,
    );
    await expect(page.locator(".top-rank-sub .i18n-ja")).toContainText(
      "話題と source の重複を抑制",
    );
    await expect(page.locator(".top-rank-sub .i18n-en")).toContainText(
      "repeated topics and sources limited",
    );
    await expect(page.locator("#today-priority")).toHaveAttribute(
      "data-decision-eligibility",
      "summary-ready",
    );
    await expect(page.locator("#today-priority")).toHaveAttribute(
      "data-ranking-diversity",
      "topic-source-limited",
    );
    await expect(page.locator(".top-rank-item .rank-reason")).toHaveCount(0);
    // 2026-12-23: the section is no longer framed as "today" (its stories can
    // be days old); the note gives the selection basis and the period covered.
    await expect(page.locator("#priority-heading .i18n-ja")).toHaveText("いま読むべき重要記事");
    await expect(page.locator("#priority-heading .i18n-en")).toHaveText("Key articles to read now");
    const windowDays = Number(
      await page.locator("#priority-note-ja").getAttribute("data-decision-window-days"),
    );
    expect(windowDays, "the period note states a whole number of days").toBeGreaterThanOrEqual(1);
    await expect(page.locator("#priority-note-ja")).toContainText(
      `重要度・情報源・新しさで選定。AI 要約済み、直近${windowDays}日の公開分が対象です。`,
    );
    await expect(page.locator("#priority-note-en")).toContainText(
      new RegExp(`^\\s*Ranked by importance, source and recency: summary-ready, from the last ${windowDays} days?\\.\\s*$`),
    );
    // The note shares the heading's row from 981px: wrapping under it would
    // push the Top-3 heading out of the first viewport.
    await page.setViewportSize({ width: 981, height: 844 });
    const headingRow = await page.evaluate(() => {
      const heading = document.querySelector("#priority-heading")!.getBoundingClientRect();
      const note = document.querySelector("#priority-note-ja")!.getBoundingClientRect();
      return { headingBottom: heading.bottom, noteTop: note.top, noteLeft: note.left, headingRight: heading.right };
    });
    expect(headingRow.noteTop, "the note starts on the heading's row").toBeLessThan(headingRow.headingBottom);
    expect(headingRow.noteLeft, "the note follows the heading").toBeGreaterThanOrEqual(headingRow.headingRight);
    await page.setViewportSize({ width: 1440, height: 900 });
    // Rank numerals are 01/02/03 in the right-rail number face, identical in
    // size and in their offset inside each card; medals are gone. The
    // "重要度 高" chip marks importance-3 cards only.
    await expect(page.locator(".top-rank-item .medal")).toHaveCount(0);
    await expect(page.locator(".top-rank-item .rank-num")).toHaveText(["01", "02", "03"]);
    const rankParts = await page.evaluate(() => {
      const face = (element: Element) => {
        const style = getComputedStyle(element);
        return [style.fontFamily, style.fontSize, style.fontWeight, style.letterSpacing].join("|");
      };
      const railNumber = document.querySelector(".home-right .home-rank-number");
      return {
        railFace: railNumber ? face(railNumber) : null,
        cards: Array.from(document.querySelectorAll<HTMLElement>(".top-rank-item")).map((card) => {
          const cardBox = card.getBoundingClientRect();
          const num = card.querySelector<HTMLElement>(".rank-num")!;
          const numBox = num.getBoundingClientRect();
          const chip = card.querySelector<HTMLElement>(".rank-chip");
          const chipBox = chip?.getBoundingClientRect();
          return {
            face: face(num),
            numWidth: numBox.width,
            numHeight: numBox.height,
            numLeft: numBox.left - cardBox.left,
            numTop: numBox.top - cardBox.top,
            chip: chip && chipBox
              ? {
                  text: chip.innerText.trim(),
                  level: chip.dataset.rankImportance,
                  left: chipBox.left - cardBox.left,
                  centerOffset: (chipBox.top + chipBox.height / 2) - (numBox.top + numBox.height / 2),
                  width: chipBox.width,
                  height: chipBox.height,
                }
              : null,
          };
        }),
      };
    });
    expect(rankParts.cards).toHaveLength(3);
    const [firstRankCard, ...otherRankCards] = rankParts.cards;
    expect(rankParts.railFace, "the right rail shows ranking numbers at this width").not.toBeNull();
    expect(firstRankCard!.face, "Top 3 numerals use the right-rail number face").toBe(rankParts.railFace);
    for (const card of otherRankCards) {
      expect(card.face).toBe(firstRankCard!.face);
      expect(Math.abs(card.numWidth - firstRankCard!.numWidth), "numerals share one width").toBeLessThanOrEqual(0.5);
      expect(Math.abs(card.numHeight - firstRankCard!.numHeight), "numerals share one height").toBeLessThanOrEqual(0.5);
      expect(Math.abs(card.numLeft - firstRankCard!.numLeft), "numerals share one left offset").toBeLessThanOrEqual(0.5);
      expect(Math.abs(card.numTop - firstRankCard!.numTop), "numerals share one top offset").toBeLessThanOrEqual(0.5);
    }
    const rankChips = rankParts.cards.flatMap((card) => (card.chip ? [card.chip] : []));
    for (const chip of rankChips) {
      expect(chip.text).toBe("重要度 高");
      expect(chip.level).toBe("3");
      expect(Math.abs(chip.centerOffset), "chip is centred on the numeral's line").toBeLessThanOrEqual(1);
      expect(Math.abs(chip.left - rankChips[0]!.left), "chips share one left offset").toBeLessThanOrEqual(0.5);
      expect(Math.abs(chip.width - rankChips[0]!.width), "chips share one width").toBeLessThanOrEqual(0.5);
      expect(Math.abs(chip.height - rankChips[0]!.height), "chips share one height").toBeLessThanOrEqual(0.5);
    }
    // The Daily Summary board does not repeat the Spotlight / Top 3 stories.
    const shownAboveHrefs = await page
      .locator("article.featured .featured-title a, .top-rank-item .rank-content-link")
      .evaluateAll((links) => links.map((link) => link.getAttribute("href")));
    expect(shownAboveHrefs).toHaveLength(4);
    const boardHrefs = await page
      .locator("[data-daily-summary] .board a.b-row")
      .evaluateAll((links) => links.map((link) => link.getAttribute("href")));
    for (const href of shownAboveHrefs) {
      expect(boardHrefs, `${href} is shown above, so the board skips it`).not.toContain(href);
    }
    const boardEmpty = page.locator("[data-daily-summary] .updates > .empty[data-empty-reason]");
    if (boardHrefs.length === 0) {
      await expect(boardEmpty).toHaveAttribute(
        "data-empty-reason",
        /^(shown-above|summary-pending|no-entries)$/,
      );
    }
    const rankedSummaries = await page.locator(".top-rank-item .rank-summary").evaluateAll((nodes) =>
      nodes.map((node) => {
        const ja = node.querySelector<HTMLElement>(".i18n-ja");
        const en = node.querySelector<HTMLElement>(".i18n-en");
        return {
          ja: ja?.textContent?.trim() ?? "",
          en: en?.textContent?.trim() ?? "",
          jaLang: ja?.lang ?? "",
          enLang: en?.lang ?? "",
        };
      }),
    );
    expect(rankedSummaries, "Top 3 gives every article one bilingual decision summary").toHaveLength(3);
    for (const summary of rankedSummaries) {
      expect(summary.ja.length, "Top 3 Japanese summary is useful decision content").toBeGreaterThan(10);
      expect(summary.en.length, "Top 3 English summary is useful decision content").toBeGreaterThan(10);
      expect(["ja", "en"]).toContain(summary.jaLang);
      expect(["ja", "en"]).toContain(summary.enLang);
    }
    const featuredTrustOrder = await page.evaluate(() => {
      const title = document.querySelector<HTMLElement>("article.featured .featured-title");
      const meta = document.querySelector<HTMLElement>("article.featured .featured-meta");
      const summary = document.querySelector<HTMLElement>("article.featured .featured-summary:not([hidden])");
      if (!title || !meta || !summary) return null;
      const titleRect = title.getBoundingClientRect();
      const metaRect = meta.getBoundingClientRect();
      const summaryRect = summary.getBoundingClientRect();
      return {
        titleTop: titleRect.top,
        metaTop: metaRect.top,
        metaBottom: metaRect.bottom,
        summaryTop: summaryRect.top,
        viewportHeight: window.innerHeight,
      };
    });
    expect(featuredTrustOrder, "Spotlight title, trust metadata, and summary are rendered").not.toBeNull();
    // Hybrid lead (2ab6b861, hybrid.css `.hd-lead` order 1/2/3 from 721px):
    // title, then the ruled summary, then the trust metadata as the panel's
    // footer row. Before the hybrid lead the metadata sat above the summary.
    expect(featuredTrustOrder!.titleTop).toBeLessThan(featuredTrustOrder!.summaryTop);
    expect(featuredTrustOrder!.summaryTop).toBeLessThan(featuredTrustOrder!.metaTop);
    expect(featuredTrustOrder!.metaBottom, "Spotlight trust metadata stays inside the 900px fold").toBeLessThanOrEqual(featuredTrustOrder!.viewportHeight);
  });

  test("relative timestamps refresh from machine-readable datetimes at view time", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const sixHoursAgo = new Date(Date.now() - 365 * 60_000).toISOString();
    const refreshNode = async (selector: string) => {
      const node = page.locator(selector).first();
      await expect(node).toHaveAttribute("data-relative-time");
      await node.evaluate((element, datetime) => {
        (element as HTMLElement).dataset.datetime = datetime;
        document.dispatchEvent(new Event("techdb:refresh-relative-time"));
      }, sixHoursAgo);
      return node;
    };

    await page.goto("/status/");
    await page.locator("section.status-hero[data-live-run-health]").evaluate((hero, datetime) => {
      (hero as HTMLElement).dataset.runLastAt = datetime;
      const footer = document.querySelector<HTMLElement>("a.footer-run-link[data-live-run-health]");
      if (footer) footer.dataset.runLastAt = datetime;
      document.dispatchEvent(new Event("techdb:refresh-relative-time"));
    }, sixHoursAgo);
    await expect(
      await refreshNode("[data-health-scope='collection-run'] strong[data-relative-time]"),
    ).toHaveText("6時間前");
    const statusHero = page.locator("section.status-hero[data-live-run-health]");
    await expect(statusHero).toHaveAttribute("data-run-state", "late");
    await expect(page.locator("[data-metric-scope='run-status'] strong")).toHaveText("DELAYED");
    await expect(page.locator("[data-health-scope='summary-queue']")).toHaveAttribute(
      "data-summary-queue-state",
      "waiting-for-run",
    );
    await expect(page.locator("[data-summary-mode-label-ja]")).toHaveText("収集再開待ち");
    await expect(await refreshNode("time.footer-run-time[data-relative-time]")).toHaveText("更新 6時間前");
    await expect(page.locator("[data-footer-run-label]")).toContainText("更新が遅れています");

    await page.goto("/");
    await page.locator("a.footer-run-link[data-live-run-health]").evaluate((footer, datetime) => {
      (footer as HTMLElement).dataset.runLastAt = datetime;
      document.dispatchEvent(new Event("techdb:refresh-relative-time"));
    }, sixHoursAgo);
    await expect(
      await refreshNode("article.featured .featured-meta time[data-relative-time]"),
    ).toHaveText("6時間前");
    await expect(page.locator("[data-cadence-state]")).toHaveAttribute("data-cadence-state", "late");
    await expect(page.locator("[data-banner-run-state]")).toBeVisible();
    await expect(page.locator("[data-banner-run-label-ja]")).toHaveText("DELAYED");
    const pendingCards = page.locator(".summary-state[data-summary-queue-state]");
    if ((await pendingCards.count()) > 0) {
      await expect(pendingCards.first()).toHaveAttribute("data-summary-queue-state", "waiting-for-run");
      await expect(pendingCards.first().locator("[data-summary-queue-badge-ja]")).toHaveText("要約を準備中");
    }

    await page.goto("/arxiv/");
    await expect(
      await refreshNode("[data-metric-scope='arxiv-snapshot'] [data-relative-time]"),
    ).toHaveText("6時間前");
    const compactRowLabels = await page.locator("a.row[aria-label]").evaluateAll((rows) =>
      rows.map((row) => row.getAttribute("aria-label") ?? ""),
    );
    expect(compactRowLabels.every((label) => !/\d+(?:(?:m|h|d|w|mo|y) ago|(?:分|時間|日|週間|か月|年)前)/.test(label))).toBe(true);

    await page.goto("/about/");
    await page.locator("a.footer-run-link[data-live-run-health]").evaluate((footer, datetime) => {
      (footer as HTMLElement).dataset.runLastAt = datetime;
      document.dispatchEvent(new Event("techdb:refresh-relative-time"));
    }, sixHoursAgo);
    await expect(page.locator("[data-about-run-state]")).toHaveAttribute("data-run-tone", "err");
    await expect(page.locator("[data-about-run-label-ja]")).toHaveText("更新が遅れています");
    await expect(page.locator("[data-about-run-state]")).toHaveAttribute("aria-label", "収集状況: 更新が遅れています");

    // Labels follow the language switch at once, in both directions.
    await page.locator('.lang-btn[data-lang="en"]').click();
    await expect(page.locator("time.footer-run-time")).toHaveText(/^Updated (?:just now|\d+(?:m|h|d|w|mo|y) ago)$/);
    await expect(page.locator("dd time[data-relative-time]").first()).toHaveText(/^(?:just now|\d+(?:m|h|d|w|mo|y) ago)$/);
    await page.locator('.lang-btn[data-lang="ja"]').click();
    await expect(page.locator("time.footer-run-time")).toHaveText(/^更新 (?:たった今|\d+(?:分|時間|日|週間|か月|年)前)$/);
  });

  test("home renders reader-facing category labels instead of internal slugs", async ({ page }) => {
    await page.goto("/");
    const labels = (await page.locator(".tb-cat, .b-cat").allTextContents())
      .map((label) => label.trim().toLowerCase())
      .filter(Boolean);

    expect(labels.length).toBeGreaterThan(0);
    expect(labels).not.toContain("local-llm");
    expect(labels).not.toContain("agent-fw");
    expect(labels).not.toContain("tech-news");

    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
      await page.reload();
      const board = page.locator(".ticker-panel");
      const boardRows = board.locator(".board .b-row");
      if (await boardRows.count() === 0) {
        await expect(board.locator(".empty[data-empty-reason]")).toBeVisible();
        continue;
      }
      const rows = await boardRows.evaluateAll((elements) =>
        elements.map((element) => {
          const category = element.querySelector<HTMLElement>(".b-cat");
          const tags = element.querySelector<HTMLElement>(".b-tags");
          if (!category || !tags) return null;
          const categoryRect = category.getBoundingClientRect();
          const tagsRect = tags.getBoundingClientRect();
          return {
            categoryRight: categoryRect.right,
            tagsLeft: tagsRect.left,
            categoryTitle: category.getAttribute("title") ?? "",
          };
        }),
      );
      for (const row of rows) {
        const requiredRow = requirePresent(row, "Ticker row category or tag geometry is unavailable");
        expect(requiredRow.categoryTitle).not.toBe("");
        expect(requiredRow.categoryRight).toBeLessThanOrEqual(requiredRow.tagsLeft + 0.5);
      }
    }
  });

  test("footer reports the actual summary and body queue backlogs", async ({ page }) => {
    await page.goto("/");
    const footerRun = page.locator(".footer-run-link");
    const runDetail = await footerRun.getAttribute("data-run-detail");
    const backlog = await footerRun.getAttribute("data-summary-queue-backlog");
    const bodyMode = await footerRun.getAttribute("data-body-queue-mode");
    const bodyState = await footerRun.getAttribute("data-body-queue-state");
    const bodyBacklog = await footerRun.getAttribute("data-body-queue-backlog");
    expect(runDetail).toBeTruthy();
    expect(backlog).toMatch(/^\d+$/);
    expect(bodyMode).toMatch(/^(enabled|disabled|missing-binding|error|unknown)$/);
    expect(bodyState).toMatch(
      /^(active|clear|waiting-for-run|paused|unavailable|error|unknown)$/,
    );
    expect(bodyBacklog).toMatch(/^(unknown|\d+)$/);
    // The footer is reader-facing since the site audit: pipeline telemetry
    // (batch/source counts, queue backlogs, harness version, model names)
    // lives on /status. The footer keeps the machine-readable attributes and
    // shows only the plain-language state copy plus the last update time.
    const runState = await footerRun.getAttribute("data-run-state");
    const stateCopy = {
      healthy: "正常に更新中",
      missing: "更新記録なし",
      late: "更新が遅れています",
      failed: "直近の更新が失敗",
      degraded: "一部の更新に遅れ",
    } as const;
    await expect(footerRun.locator("[data-footer-run-label] .i18n-ja")).toHaveText(
      stateCopy[runState as keyof typeof stateCopy],
    );
    await expect(footerRun.locator(".mono")).toHaveCount(0);
    await expect(footerRun.locator(".footer-body-queue")).toHaveCount(0);
    await expect(footerRun).toHaveAttribute("title", /^Collection health: run (ok|no data|delayed|failed|degraded)\./);
    await expect(footerRun).not.toHaveAttribute("aria-label");
    await expect(footerRun).toHaveAccessibleName(
      new RegExp(stateCopy[runState as keyof typeof stateCopy]),
    );
  });

  test("body budget exclusions suppress the full-backlog ETA across Status, footer, and metrics", async ({ page, request }) => {
    const response = await request.get("/metrics.json");
    expect(response.ok()).toBe(true);
    const metrics = await response.json();
    expect(metrics).toHaveProperty("bodyQueueBudgetExcludedCount");
    if (metrics.bodyQueueBudgetExcludedCount !== null) {
      expect(Number.isSafeInteger(metrics.bodyQueueBudgetExcludedCount)).toBe(true);
      expect(metrics.bodyQueueBudgetExcludedCount).toBeGreaterThanOrEqual(0);
      if (metrics.bodyQueueBudgetExcludedCount > 0) {
        expect(metrics.bodyQueueDrainEstimateHours).toBeNull();
      }
    }

    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/status/");
    const card = page.locator('[data-health-scope="body-queue"]');
    const footer = page.locator("footer .footer-run-link");
    const recordedCount = metrics.bodyQueueBudgetExcludedCount ?? "unknown";
    await expect(card).toHaveAttribute("data-body-queue-budget-excluded-count", String(recordedCount));
    await expect(footer).toHaveAttribute("data-body-queue-budget-excluded-count", String(recordedCount));
    if (typeof recordedCount === "number" && recordedCount > 0) {
      await expect(card).toHaveAttribute("data-body-queue-drain-hours", "unknown");
      await expect(card.locator("[data-queue-label-ja]")).toContainText(
        `保存容量の上限で ${recordedCount} 件は本文生成対象外`,
      );
      await expect(page.locator('[data-metric-scope="body-backlog"] .page-hero-metric-detail')).toContainText(
        `保存容量の上限で ${recordedCount} 件は本文生成対象外`,
      );
    }

    const runAt = new Date().toISOString();
    const applySnapshot = async (excludedCount: string, nowMs = Date.parse(runAt), notShrinking = false) => {
      await page.evaluate(({ excludedCount, runAt, nowMs, notShrinking }) => {
        const hero = document.querySelector<HTMLElement>("section.status-hero[data-live-run-health]");
        const footer = document.querySelector<HTMLElement>("footer .footer-run-link");
        const card = document.querySelector<HTMLElement>('[data-health-scope="body-queue"]');
        const backlog = card?.querySelector("strong");
        if (!hero || !footer || !card || !backlog) throw new Error("Queue surfaces missing");
        for (const node of [hero, footer]) {
          node.dataset.runLastAt = runAt;
          node.dataset.runCopilotOk = "true";
          node.dataset.runSourcesFailed = "0";
          node.dataset.runSourcesAttempted = "2";
          node.dataset.runSourcesOk = "2";
          node.dataset.runFallbackPercent = "0";
          node.dataset.runPendingSummaries = "0";
        }
        backlog.textContent = "42";
        for (const node of [card, footer]) {
          node.dataset.bodyQueueMode = "enabled";
          node.dataset.bodyQueueBacklog = "42";
          node.dataset.bodyQueueDrainHours = "20";
          if (excludedCount === "missing") {
            node.removeAttribute("data-body-queue-budget-excluded-count");
          } else {
            node.dataset.bodyQueueBudgetExcludedCount = excludedCount;
          }
        }
        card.dataset.bodyQueueEnqueueCap = "30";
        // The build sets this from the day's arrivals ("true" on 2026-12-30,
        // when new articles outpaced generation), and it outranks the ETA.
        card.dataset.bodyQueueNotShrinking = notShrinking ? "true" : "false";
        document.dispatchEvent(new CustomEvent("techdb:clocktick", { detail: { nowMs } }));
      }, { excludedCount, runAt, nowMs, notShrinking });
    };

    await applySnapshot("17");
    await expect(card).toHaveAttribute("data-body-queue-state", "active");
    await expect(card).toHaveAttribute("data-body-queue-backlog", "42");
    await expect(card.locator("strong")).toHaveText("42");
    await expect(card).toHaveAttribute("data-body-queue-drain-hours", "unknown");
    await expect(footer).toHaveAttribute("data-body-queue-drain-hours", "unknown");
    await expect(footer).toHaveAttribute("data-body-queue-budget-excluded-count", "17");
    await expect(card.locator("[data-body-queue-cap-ja]")).toHaveText("");
    await expect(card.locator("[data-body-queue-cap-en]")).toHaveText("");
    await expect(card.locator("[data-queue-label-ja]")).toContainText(
      "全件の完了見込みなし · 本文待ち 42 件 · 保存容量の上限で 17 件は本文生成対象外",
    );
    await expect(card).toHaveAccessibleDescription(/本文待ち 42 件.*保存容量の上限で 17 件/);

    await applySnapshot("17", Date.parse(runAt) + 7 * 3_600_000);
    await expect(card).toHaveAttribute("data-body-queue-state", "waiting-for-run");
    await expect(footer).toHaveAttribute("data-body-queue-state", "waiting-for-run");
    await expect(card.locator("[data-queue-label-ja]")).toContainText(
      "収集再開待ち · 本文待ち 42 件 · 保存容量の上限で 17 件",
    );
    await expect(card).toHaveAttribute("data-body-queue-drain-hours", "unknown");

    await applySnapshot("17");
    await page.locator('.lang-btn[data-lang="en"]').click();
    await expect(card).toHaveAccessibleName("AI explainer queue");
    await expect(card).toHaveAccessibleDescription(/42 awaiting explainers.*storage limit excludes 17/);
    await expect(card.locator("small > .i18n-ja")).toBeHidden();
    await expect(card.locator("small > .i18n-en")).toBeVisible();
    await expect(card.locator("[data-queue-label-en]")).toHaveText(
      "no full-backlog ETA · 42 awaiting explainers · storage limit excludes 17 from explainer generation",
    );
    for (const width of [390, 768]) {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
      const geometry = await card.evaluate((element) => {
        const rect = element.getBoundingClientRect();
        return {
          left: rect.left,
          right: rect.right,
          scrollWidth: document.documentElement.scrollWidth,
          viewportWidth: window.innerWidth,
        };
      });
      expect(geometry.scrollWidth).toBeLessThanOrEqual(geometry.viewportWidth);
      expect(geometry.left).toBeGreaterThanOrEqual(0);
      expect(geometry.right).toBeLessThanOrEqual(geometry.viewportWidth);
    }

    await applySnapshot("0");
    await expect(card.locator("[data-queue-label-en]")).toHaveText("about 20h at current throughput");
    await expect(card.locator("[data-body-queue-cap-en]")).toContainText("30/run cap");
    await expect(card).toHaveAttribute("data-body-queue-drain-hours", "20");
    await expect(footer).toHaveAttribute("data-body-queue-drain-hours", "20");
    await applySnapshot("0", Date.parse(runAt), true);
    await expect(card.locator("[data-queue-label-en]")).toHaveText("not shrinking: new articles keep pace");
    await applySnapshot("17", Date.parse(runAt), true);
    await expect(card.locator("[data-queue-label-en]")).toContainText("no full-backlog ETA");
    await applySnapshot("missing");
    await expect(card.locator("[data-queue-label-en]")).toHaveText("about 20h at current throughput");
    await expect(card).not.toHaveAttribute("data-body-queue-budget-excluded-count");
    await expect(footer).not.toHaveAttribute("data-body-queue-budget-excluded-count");
  });

  test("pending cards share the summary queue state and suppress stale ETAs", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/");
    // Pending cards live mostly in default-muted lanes (cline); opt in so the
    // pending-copy contract stays exercised under the category filter.
    await enableMutedTimelineCategories(page);
    const footerRun = page.locator(".footer-run-link");
    const queueMode = await footerRun.getAttribute("data-summary-queue-mode");
    const queueState = await footerRun.getAttribute("data-summary-queue-state");
    expect(queueMode).toMatch(/^(enabled|disabled|missing-binding|error|unknown)$/);
    expect(queueState).toMatch(
      /^(active|clear|waiting-for-run|paused|unavailable|error|unknown)$/,
    );

    const pendingCards = page.locator('article.card[data-summary-state="pending"]');
    if ((await pendingCards.count()) === 0) return;

    const pendingState = pendingCards.first().locator(".summary-state");
    await expect(pendingState).toHaveAttribute("data-summary-queue-mode", queueMode!);
    await expect(pendingState).toHaveAttribute("data-summary-queue-state", queueState!);
    const expectedBadge = {
      active: "要約を準備中",
      clear: "要約を準備中",
      "waiting-for-run": "要約を準備中",
      paused: "要約は一時停止中",
      unavailable: "要約は準備できません",
      error: "要約を確認中",
      unknown: "要約を準備中",
    } as const;
    await expect(pendingState.locator(".summary-pending-badge .i18n-ja")).toHaveText(
      expectedBadge[queueState as keyof typeof expectedBadge],
    );
    // Queue detail lines and the /status link were removed from cards (site
    // audit): a reader sees one short state badge, never pipeline wording.
    await expect(pendingState.locator(".summary-pending-meta")).toHaveCount(0);
    await expect(pendingState).not.toContainText(/現在値で約|AI summary queued|解消目安|drain estimate|キュー|Queue/i);
  });

  // Timeline rails release progressively: no rails through tablet, the category
  // rail alone on small desktop, then both rails once the main column stays useful.
  test("timeline right rail constrains layout and stays responsive", async ({ page }) => {
    // Wide desktop: use the expanded canvas while keeping both rails useful.
    await page.setViewportSize({ width: 1920, height: 900 });
    await page.goto("/");
    const settleLayout = () =>
      page.evaluate(
        () => new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
        ),
      );
    const rail = page.locator(".layout aside.right.home-right");
    await expect(rail).toBeVisible();
    // Trending topics + Freshness (Most active sources left on 2026-12-23).
    await expect(rail.locator(":scope > .side-card > h3.right-title")).toHaveCount(2);
    await expect(rail.locator(":scope > .side-card > div.right-title")).toHaveCount(0);
    // The unit ("ソース" / "sources") is part of each row instead of the
    // heading, so the accessible name states it in the display language.
    await expect(rail.locator("h3.right-title small")).toHaveCount(0);
    const rankedLinks = rail.locator("a.home-ranked-row");
    for (let index = 0; index < await rankedLinks.count(); index += 1) {
      await expect(rankedLinks.nth(index)).not.toHaveAttribute("aria-label");
      await expect(rankedLinks.nth(index)).toHaveAccessibleName(/^#\S+ \d+ソース$/);
    }
    const desktop = await page.evaluate(() => {
      const layout = document.querySelector(".layout");
      const right = document.querySelector(".layout aside.right");
      const main = document.querySelector(".layout main");
      const alignedSurfaces = [
        ".header-inner",
        ".banner-inner",
        ".layout",
        ".footer-inner",
      ].map((selector) => {
        const element = document.querySelector<HTMLElement>(selector);
        const rect = element?.getBoundingClientRect();
        return rect ? { selector, left: rect.left, right: rect.right, width: rect.width } : null;
      });
      const cols = layout ? getComputedStyle(layout).gridTemplateColumns.split(" ").filter(Boolean).length : 0;
      return {
        cols,
        layoutW: layout ? Math.round(layout.getBoundingClientRect().width) : 0,
        railW: right ? Math.round(right.getBoundingClientRect().width) : 0,
        mainW: main ? Math.round(main.getBoundingClientRect().width) : 0,
        noScroll: document.documentElement.scrollWidth <= window.innerWidth,
        alignedSurfaces,
      };
    });
    expect(desktop.cols).toBe(3);
    expect(desktop.layoutW, "wide canvas should stop at the 1680px limit").toBeGreaterThanOrEqual(1670);
    expect(desktop.layoutW, "wide canvas should not stretch past the 1680px limit").toBeLessThanOrEqual(1680);
    expect(desktop.railW).toBeGreaterThanOrEqual(200);
    expect(desktop.mainW, "capped canvas should keep the article column useful").toBeGreaterThan(740);
    expect(desktop.noScroll).toBe(true);
    expect(desktop.alignedSurfaces.every(Boolean), "all wide-canvas surfaces should exist").toBe(true);
    const [headerSurface, ...alignedSurfaces] = desktop.alignedSurfaces;
    const requiredHeaderSurface = requirePresent(
      headerSurface,
      "wide header geometry is unavailable",
    );
    expect(requiredHeaderSurface.width, "wide header should use the shared content width").toBeGreaterThanOrEqual(1470);
    for (const surface of alignedSurfaces) {
      const requiredSurface = requirePresent(surface, "wide canvas surface geometry is unavailable");
      expect(
        Math.abs(requiredSurface.left - requiredHeaderSurface.left),
        `${requiredSurface.selector} aligns with the header`,
      ).toBeLessThanOrEqual(1);
      expect(
        Math.abs(requiredSurface.right - requiredHeaderSurface.right),
        `${requiredSurface.selector} aligns with the header`,
      ).toBeLessThanOrEqual(1);
    }
    // The source ranking left the home rail on 2026-12-23 (its wrapping
    // source-name rows went with it).
    await expect(rail.locator(".home-source-row")).toHaveCount(0);

    const rankedGeometry = await page.locator(".home-ranked-row").evaluateAll((rows) =>
      rows.map((row) => {
        const rect = (selector: string) => {
          const box = row.querySelector(selector)?.getBoundingClientRect();
          return box ? { left: box.left, right: box.right } : null;
        };
        const rowBox = row.getBoundingClientRect();
        return {
          rowLeft: rowBox.left,
          rowRight: rowBox.right,
          rank: rect(".home-rank-number"),
          copy: rect(".home-ranked-copy"),
          count: rect(".home-ranked-count"),
          meter: rect(".home-ranked-meter"),
        };
      }),
    );
    expect(rankedGeometry.length).toBeGreaterThan(0);
    for (const row of rankedGeometry) {
      const rank = requirePresent(row.rank, "rank number geometry is unavailable");
      const copy = requirePresent(row.copy, "rank label geometry is unavailable");
      const count = requirePresent(row.count, "rank count geometry is unavailable");
      const meter = requirePresent(row.meter, "rank meter geometry is unavailable");
      expect(rank.left).toBeGreaterThanOrEqual(row.rowLeft - 1);
      expect(copy.left).toBeGreaterThanOrEqual(rank.right - 1);
      expect(count.left).toBeGreaterThanOrEqual(copy.right - 1);
      expect(count.right).toBeLessThanOrEqual(row.rowRight + 1);
      expect(meter.left).toBeGreaterThanOrEqual(copy.left - 1);
      expect(meter.right).toBeLessThanOrEqual(count.right + 1);
    }

    // The compact right rail returns once all three columns retain useful width.
    for (const width of [1181, 1280, 1359]) {
      await page.setViewportSize({ width, height: 900 });
      await settleLayout();
      await expect(rail, `${width}px shows the compact right rail`).toBeVisible();
      const compact = await page.locator(".layout").evaluate((layout) => ({
        cols: getComputedStyle(layout).gridTemplateColumns.split(" ").filter(Boolean).length,
        noScroll: document.documentElement.scrollWidth <= window.innerWidth,
      }));
      expect(compact.cols, `${width}px keeps the three-column hierarchy`).toBe(3);
      expect(compact.noScroll, `${width}px keeps the page within the viewport`).toBe(true);
    }

    // Since 2026-12-15 the home side column also carries the Daily Summary,
    // so below 1181px it folds into the main column (between the decision
    // list and the article list) instead of disappearing; only its insight
    // cards stay hidden, as the whole rail used to be.
    // Since 2026-12-16 (reader request) the folded column is split visually:
    // the category filter stays right above the article list it filters and
    // the Daily Summary moves after the list. The DOM still keeps both in the
    // side column, so the aside has no box of its own here (display:
    // contents); measure the filter and the digest instead.
    const expectFoldedRail = async (width: number) => {
      await expect(rail.locator(":scope > .side-card").first(), `${width}px hides the insight cards`).toBeHidden();
      await expect(rail.locator("[data-daily-summary]"), `${width}px keeps the Daily Summary`).toBeVisible();
      await expect(rail.locator("[data-category-filter]"), `${width}px keeps the category filter`).toBeVisible();
      const folded = await page.evaluate(() => {
        const filterBox = document.querySelector("[data-category-filter]")!.getBoundingClientRect();
        const digestBox = document.querySelector("[data-daily-summary]")!.getBoundingClientRect();
        const timelineBox = document.querySelector("#timeline")!.getBoundingClientRect();
        const sameColumn = (box: DOMRect) =>
          Math.abs(box.left - timelineBox.left) <= 1 && Math.abs(box.right - timelineBox.right) <= 1;
        return {
          sameColumn: sameColumn(filterBox) && sameColumn(digestBox),
          filterAboveArticles: filterBox.bottom <= timelineBox.top + 1,
          digestAfterArticles: digestBox.top >= timelineBox.bottom - 1,
        };
      });
      expect(folded.sameColumn, `${width}px folds the side column into the main column`).toBe(true);
      expect(folded.filterAboveArticles, `${width}px keeps the category filter above the article list`).toBe(true);
      expect(folded.digestAfterArticles, `${width}px shows the Daily Summary after the article list`).toBe(true);
    };
    await page.setViewportSize({ width: 1180, height: 900 });
    await settleLayout();
    await expectFoldedRail(1180);
    const collapsedCols = await page.locator(".layout").evaluate((layout) =>
      getComputedStyle(layout).gridTemplateColumns.split(" ").filter(Boolean).length,
    );
    expect(collapsedCols).toBe(2);

    // Mobile: rail folded, no horizontal scroll.
    await page.setViewportSize({ width: 390, height: 844 });
    await settleLayout();
    await expectFoldedRail(390);
    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth))
      .toBe(true);

    // Lane page (R-023): no Timeline right rail, left lane-rail present instead.
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto("/arxiv");
    await expect(page.locator(".layout aside.right")).toHaveCount(0);
    await expect(page.locator(".layout aside.lane-rail")).toBeVisible();
  });

  // One shared canvas: the timeline, list pages and article pages (/e/<id>/)
  // and lane pages (arXiv, Knowledge) all stop at 1680px, and the header
  // follows that canvas on every page.
  test("timeline, article and lane pages share the 1680px canvas", async ({ page }) => {
    const index = JSON.parse(readFileSync("data/index.json", "utf8")) as {
      entries: { id: string }[];
    };
    const articleEntry = index.entries.find((entry) => isBuiltDetailEntry(entry as never));
    expect(articleEntry, "an article with a built detail route").toBeTruthy();

    const measureCanvas = (selector: string) =>
      page.evaluate((layoutSelector) => {
        const box = (sel: string) => {
          const rect = document.querySelector<HTMLElement>(sel)?.getBoundingClientRect();
          return rect ? { left: rect.left, width: rect.width } : null;
        };
        return {
          layout: box(layoutSelector),
          header: box("body > header .header-inner"),
          contentMax: getComputedStyle(document.documentElement).getPropertyValue("--content-max").trim(),
          noScroll: document.documentElement.scrollWidth <= window.innerWidth,
        };
      }, selector);

    await page.setViewportSize({ width: 2000, height: 900 });
    await page.goto(`/e/${articleEntry!.id}/`);
    await expect(page.locator(".layout.entry-layout")).toBeVisible();
    const article = await measureCanvas(".layout.entry-layout");
    expect(article.contentMax, "article pages use the shared canvas").toBe("1680px");
    const articleLayout = requirePresent(article.layout, "article canvas geometry is unavailable");
    const articleHeader = requirePresent(article.header, "article header geometry is unavailable");
    expect(articleLayout.width, "article canvas uses the 1680px limit").toBeGreaterThanOrEqual(1670);
    expect(articleLayout.width, "article canvas does not stretch past 1680px").toBeLessThanOrEqual(1680);
    expect(Math.abs(articleHeader.left - articleLayout.left), "article header follows the article canvas")
      .toBeLessThanOrEqual(1);
    expect(article.noScroll).toBe(true);

    await page.goto("/");
    const home = await measureCanvas(".layout");
    expect(home.contentMax, "the timeline uses the shared 1680px canvas").toBe("1680px");
    const homeLayout = requirePresent(home.layout, "timeline canvas geometry is unavailable");
    const homeHeader = requirePresent(home.header, "timeline header geometry is unavailable");
    expect(homeLayout.width, "timeline canvas stops at 1680px").toBeLessThanOrEqual(1680);
    expect(homeLayout.width, "timeline canvas uses the 1680px limit").toBeGreaterThanOrEqual(1670);
    expect(Math.abs(homeHeader.left - homeLayout.left), "timeline header follows the shared canvas")
      .toBeLessThanOrEqual(1);
    expect(home.noScroll).toBe(true);

    // Lane pages no longer keep a narrower 1240px grid: their rail starts on
    // the same left edge as the header, crumb and page hero.
    for (const path of ["/arxiv/", "/knowledge/"]) {
      await page.goto(path);
      const lane = await measureCanvas(".layout.lane-layout");
      const laneLayout = requirePresent(lane.layout, `${path} canvas geometry is unavailable`);
      const laneHeader = requirePresent(lane.header, `${path} header geometry is unavailable`);
      expect(laneLayout.width, `${path} canvas uses the 1680px limit`).toBeGreaterThanOrEqual(1670);
      expect(laneLayout.width, `${path} canvas does not stretch past 1680px`).toBeLessThanOrEqual(1680);
      expect(Math.abs(laneHeader.left - laneLayout.left), `${path} header follows the shared canvas`)
        .toBeLessThanOrEqual(1);
      expect(lane.noScroll).toBe(true);
    }
  });

  test("low desktop height keeps timeline and status rails in normal flow", async ({ page }) => {
    await page.setViewportSize({ width: 1366, height: 768 });

    for (const path of ["/", "/status/"]) {
      await page.goto(path);
      const left = page.locator(".layout > aside.left");
      // The home side column is rendered inside main.home-main since
      // 2026-12-15, so it is no longer a direct child of .layout.
      const rightSelector = path === "/" ? ".layout aside.right.home-right" : ".layout > aside.right.status-insights";
      const right = page.locator(rightSelector);
      await expect(left, `${path} left rail is visible`).toBeVisible();
      await expect(right, `${path} right rail is visible`).toBeVisible();
      await expect
        .poll(() => left.evaluate((element) => getComputedStyle(element).position))
        .toBe("static");
      await expect
        .poll(() => right.evaluate((element) => getComputedStyle(element).position))
        .toBe("static");

      const before = await page.evaluate((selector) => {
        const left = document.querySelector(".layout > aside.left");
        const right = document.querySelector(selector);
        if (!left || !right) return null;
        return {
          leftTop: left.getBoundingClientRect().top,
          rightTop: right.getBoundingClientRect().top,
        };
      }, rightSelector);
      await page.evaluate(() => window.scrollTo(0, 320));
      await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(200);
      const after = await page.evaluate((selector) => {
        const left = document.querySelector(".layout > aside.left");
        const right = document.querySelector(selector);
        if (!left || !right) return null;
        return {
          leftTop: left.getBoundingClientRect().top,
          rightTop: right.getBoundingClientRect().top,
          noOverflow: document.documentElement.scrollWidth <= window.innerWidth,
        };
      }, rightSelector);
      const requiredBefore = requirePresent(before, `${path} initial rail geometry is unavailable`);
      const requiredAfter = requirePresent(after, `${path} scrolled rail geometry is unavailable`);
      expect(requiredAfter.leftTop, `${path} left rail scrolls with content`).toBeLessThan(
        requiredBefore.leftTop - 150,
      );
      expect(requiredAfter.rightTop, `${path} right rail scrolls with content`).toBeLessThan(
        requiredBefore.rightTop - 150,
      );
      expect(requiredAfter.noOverflow, `${path} has no horizontal overflow`).toBe(true);
    }
  });

  test("mid-width banner copy uses the available horizontal space", async ({ page }) => {
    for (const width of [901, 1000, 1100]) {
      await page.setViewportSize({ width, height: 1000 });
      await page.goto("/");
      await expect(page.locator(".banner-copy")).toBeVisible();

      const metrics = await page.evaluate(() => {
        const inner = document.querySelector<HTMLElement>(".banner-inner");
        const copy = document.querySelector<HTMLElement>(".banner-copy");
        const right = document.querySelector<HTMLElement>(".banner-right");
        const actions = document.querySelector<HTMLElement>(".banner-actions");
        const quickLinks = document.querySelector<HTMLElement>(".banner-quick-links");
        if (!inner || !copy || !right || !actions || !quickLinks) return null;
        const innerStyle = getComputedStyle(inner);
        const copyStyle = getComputedStyle(copy);
        const innerContentWidth =
          inner.clientWidth - parseFloat(innerStyle.paddingLeft) - parseFloat(innerStyle.paddingRight);
        const copyRect = copy.getBoundingClientRect();
        return {
          noOverflow: document.documentElement.scrollWidth <= window.innerWidth,
          innerContentWidth,
          copyWidth: copyRect.width,
          copyMaxWidth: copyStyle.maxWidth,
          copyGridColumns: copyStyle.gridTemplateColumns.split(" ").filter(Boolean).length,
          rightVisible: getComputedStyle(right).display !== "none",
          actionsRight: actions.getBoundingClientRect().right,
          quickLinksRight: quickLinks.getBoundingClientRect().right,
          copyRight: copyRect.right,
        };
      });

      expect(metrics, `width ${width}: banner metrics should be available`).not.toBeNull();
      expect(metrics?.noOverflow, `width ${width}: banner should not cause horizontal overflow`).toBe(true);
      expect(metrics?.rightVisible, `width ${width}: decorative banner rail should stay hidden`).toBe(false);
      expect(metrics?.copyMaxWidth, `width ${width}: banner copy should release the desktop width cap`).toBe("none");
      expect(metrics?.copyGridColumns, `width ${width}: banner copy should use its compact two-column layout`).toBe(2);
      const requiredMetrics = requirePresent(metrics, `width ${width}: banner metrics are unavailable`);
      expect(requiredMetrics.copyWidth, `width ${width}: banner copy should fill its content track`).toBeGreaterThanOrEqual(
        requiredMetrics.innerContentWidth - 1,
      );
      expect(requiredMetrics.actionsRight, `width ${width}: banner actions should remain inside the copy area`).toBeLessThanOrEqual(
        requiredMetrics.copyRight + 1,
      );
      expect(
        requiredMetrics.quickLinksRight,
        `width ${width}: banner quick links should remain inside the copy area`,
      ).toBeLessThanOrEqual(requiredMetrics.copyRight + 1);
    }
  });

  test("home hero keeps mobile breathing room and desktop density", async ({ page }) => {
    for (const width of [320, 375, 390]) {
      await page.setViewportSize({ width, height: 844 });
      await page.goto("/");
      await expect(page.locator(".banner .tagline-compact.i18n-ja")).toBeVisible();
      await expect(page.locator(".banner .tagline-full.i18n-ja")).toBeHidden();
      await expectMobileFirstDecisionNearViewport(page);

      const mobile = await page.evaluate(() => {
        const inner = document.querySelector<HTMLElement>(".banner-inner");
        const compact = document.querySelector<HTMLElement>(".banner .tagline-compact.i18n-ja");
        const featured = document.querySelector<HTMLElement>("article.featured");
        if (!inner || !compact || !featured) return null;
        const innerStyle = getComputedStyle(inner);
        const compactRect = compact.getBoundingClientRect();
        return {
          paddingTop: parseFloat(innerStyle.paddingTop),
          paddingBottom: parseFloat(innerStyle.paddingBottom),
          taglineHeight: compactRect.height,
          taglineClipped: compact.scrollHeight > compact.clientHeight + 1,
          featuredY: featured.getBoundingClientRect().y,
          noOverflow: document.documentElement.scrollWidth <= window.innerWidth,
        };
      });

      expect(mobile, `width ${width}: mobile hero metrics should be available`).not.toBeNull();
      expect(mobile?.paddingTop, `width ${width}: mobile hero keeps breathing room above`).toBeGreaterThanOrEqual(10);
      expect(mobile?.paddingBottom, `width ${width}: mobile hero keeps breathing room below`).toBeGreaterThanOrEqual(9);
      expect(mobile?.taglineHeight, `width ${width}: compact mobile tagline stays on one line`).toBeLessThanOrEqual(18);
      expect(mobile?.taglineClipped, `width ${width}: compact mobile tagline remains complete`).toBe(false);
      expect(mobile?.featuredY, `width ${width}: first decision stays near the first viewport`).toBeLessThanOrEqual(
        MOBILE_FIRST_DECISION_MAX_Y,
      );
      expect(mobile?.noOverflow, `width ${width}: mobile hero does not create horizontal overflow`).toBe(true);
    }

    for (const width of [1101, 1239, 1240, 1280, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto("/");
      await expect(page.locator(".banner-right")).toBeVisible();

      const desktop = await page.evaluate(() => {
        const rect = (element: Element | null) => {
          if (!element) return null;
          const box = element.getBoundingClientRect();
          return {
            x: box.x,
            width: box.width,
            height: box.height,
            right: box.right,
          };
        };
        const banner = rect(document.querySelector(".banner"));
        const copy = rect(document.querySelector(".banner-copy"));
        const right = rect(document.querySelector(".banner-right"));
        const orbit = rect(document.querySelector(".dynamic-orbit"));
        const facts = rect(document.querySelector(".banner-facts"));
        const flowElement = document.querySelector<HTMLElement>("section.banner > .banner-flow");
        const factCards = Array.from(document.querySelectorAll(".banner-fact")).map((fact) => rect(fact));
        return {
          banner,
          copy,
          right,
          orbit,
          flow: flowElement
            ? { ...rect(flowElement)!, position: getComputedStyle(flowElement).position }
            : null,
          facts,
          factCards,
          noOverflow: document.documentElement.scrollWidth <= window.innerWidth,
        };
      });

      const banner = requirePresent(desktop.banner, `width ${width}: banner geometry is unavailable`);
      const copy = requirePresent(desktop.copy, `width ${width}: banner copy geometry is unavailable`);
      const right = requirePresent(desktop.right, `width ${width}: banner rail geometry is unavailable`);
      const facts = requirePresent(desktop.facts, `width ${width}: banner facts geometry is unavailable`);
      expect(banner.height, `width ${width}: desktop hero avoids excessive vertical whitespace`).toBeLessThanOrEqual(
        260,
      );
      expect(right.width, `width ${width}: desktop information rail stays bounded`).toBeLessThanOrEqual(621);
      expect(right.width, `width ${width}: desktop information rail does not dominate the hero copy`).toBeLessThanOrEqual(
        copy.width + 1,
      );
      expect(copy.right, `width ${width}: hero copy does not overlap the information rail`).toBeLessThanOrEqual(
        right.x - 8,
      );
      // Since 2026-12-15 the Routing diagram tile is gone at every width (its
      // role moved to the banner-wide .banner-flow motion), so the facts use
      // the full information rail from 1101px up.
      expect(desktop.orbit, `width ${width}: no Routing diagram tile remains`).toBeNull();
      expect(facts.width, `width ${width}: facts use the full information rail`).toBeGreaterThanOrEqual(
        right.width - 1,
      );
      const flow = requirePresent(desktop.flow, `width ${width}: banner flow geometry is unavailable`);
      expect(flow.position, `width ${width}: banner motion is an overlay, not a layout box`).toBe("absolute");
      expect(Math.abs(flow.width - banner.width), `width ${width}: banner motion spans the whole banner`).toBeLessThanOrEqual(1);
      expect(Math.abs(flow.height - banner.height), `width ${width}: banner motion spans the whole banner`).toBeLessThanOrEqual(1);
      for (const card of desktop.factCards) {
        const requiredCard = requirePresent(
          card,
          `width ${width}: fact card geometry is unavailable`,
        );
        expect(requiredCard.x, `width ${width}: fact card stays inside the information rail`).toBeGreaterThanOrEqual(
          facts.x,
        );
        expect(requiredCard.right, `width ${width}: fact card stays inside the information rail`).toBeLessThanOrEqual(
          facts.right,
        );
      }
      expect(desktop.noOverflow, `width ${width}: desktop hero does not create horizontal overflow`).toBe(true);
    }
  });

  test("mid-width header keeps every control readable without clipping", async ({ page }) => {
    const widths = [721, 768, 901, 981, 1000, 1100];
    await page.setViewportSize({ width: widths[0]!, height: 900 });
    await page.goto("/");
    for (const width of widths) {
      await page.setViewportSize({ width, height: 900 });
      await page.evaluate(
        () => new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
        ),
      );

      const metrics = await page.evaluate(() => {
        const rect = (element: Element | null) => {
          if (!element || element.getClientRects().length === 0) return null;
          const box = element.getBoundingClientRect();
          return { left: box.left, right: box.right, width: box.width, height: box.height };
        };
        const switcher = document.querySelector<HTMLElement>("header .header-switcher");
        const menuTrigger = document.querySelector<HTMLElement>("header .menu-trigger");
        const search = document.querySelector<HTMLElement>("header .search");
        const shortcuts = Array.from(document.querySelectorAll<HTMLElement>("header .nav-shortcut"));
        const shortcutLabels = Array.from(
          document.querySelectorAll<HTMLElement>("header .nav-shortcut span:not(.nav-icon)"),
        );
        const languageButtons = Array.from(document.querySelectorAll<HTMLElement>("header .lang-btn"));
        return {
          noOverflow: document.documentElement.scrollWidth <= window.innerWidth,
          switcher: rect(switcher),
          menuTrigger: rect(menuTrigger),
          search: rect(search),
          shortcutBoxes: shortcuts.map((shortcut) => rect(shortcut)),
          shortcutLabels: shortcutLabels.map((label) => ({
            text: label.textContent?.trim() ?? "",
            visible: getComputedStyle(label).display !== "none",
            fullyVisible: label.scrollWidth <= label.clientWidth,
          })),
          languageButtons: languageButtons.map((button) => ({
            box: rect(button),
            text: button.textContent?.trim() ?? "",
            fullyVisible: button.scrollWidth <= button.clientWidth,
          })),
          headerControls: Array.from(
            document.querySelectorAll<HTMLElement>(
              "header .logo, header .header-switcher, header .search, header .lang-toggle, header .menu-trigger",
            ),
          )
            .map((control) => rect(control))
            .filter((box): box is NonNullable<typeof box> => box !== null),
        };
      });

      expect(metrics.noOverflow, `${width}px header does not overflow the viewport`).toBe(true);
      expect(metrics.switcher, `${width}px header switcher remains visible`).not.toBeNull();
      expect(metrics.shortcutLabels.map((label) => label.text)).toEqual(["Categories", "arXiv", "Knowledge"]);
      if (width <= 980) {
        expect(
          metrics.shortcutLabels.every((label) => label.visible && label.fullyVisible),
          `${width}px shortcuts keep readable destination names`,
        ).toBe(true);
        expect(metrics.search, `${width}px search yields to labeled navigation`).toBeNull();
      } else {
        expect(
          metrics.shortcutLabels.every((label) => label.visible && label.fullyVisible),
          `${width}px shortcuts restore readable labels without clipping`,
        ).toBe(true);
        expect(metrics.search, `${width}px header search remains visible`).not.toBeNull();
      }
      for (const box of metrics.shortcutBoxes) {
        expect(box, `${width}px shortcut has a rendered box`).not.toBeNull();
        expect(box!.width, `${width}px shortcut keeps a 44px target width`).toBeGreaterThanOrEqual(44);
        expect(box!.height, `${width}px shortcut keeps a 44px target height`).toBeGreaterThanOrEqual(44);
      }
      expect(metrics.languageButtons, `${width}px language toggle keeps both buttons`).toHaveLength(2);
      expect(metrics.menuTrigger, `${width}px menu trigger remains visible`).not.toBeNull();
      expect(metrics.menuTrigger!.width, `${width}px menu trigger keeps a 44px touch width`).toBeGreaterThanOrEqual(44);
      expect(metrics.menuTrigger!.height, `${width}px menu trigger keeps a 44px touch height`).toBeGreaterThanOrEqual(44);
      expect(
        metrics.languageButtons.map((button) => button.text),
        `${width}px language labels remain intact`,
      ).toEqual(["JA", "EN"]);
      for (const button of metrics.languageButtons) {
        expect(button.box, `${width}px ${button.text} button has a rendered box`).not.toBeNull();
        expect(button.box!.width, `${width}px ${button.text} button is not flex-shrunk`).toBeGreaterThanOrEqual(34);
        if (width <= 980) {
          expect(button.box!.width, `${width}px ${button.text} keeps a 44px touch width`).toBeGreaterThanOrEqual(44);
          expect(button.box!.height, `${width}px ${button.text} keeps a 44px touch height`).toBeGreaterThanOrEqual(44);
        }
        expect(button.fullyVisible, `${width}px ${button.text} label is not clipped`).toBe(true);
      }
      for (let index = 1; index < metrics.headerControls.length; index += 1) {
        expect(
          metrics.headerControls[index]!.left,
          `${width}px header controls do not overlap`,
        ).toBeGreaterThanOrEqual(metrics.headerControls[index - 1]!.right - 1);
      }
      expect(
        metrics.headerControls.at(-1)!.right,
        `${width}px final header control stays inside the viewport`,
      ).toBeLessThanOrEqual(width);

      if (width === 768) {
        await page.locator("header .menu-trigger").click();
        await page.locator("#site-menu [data-search-trigger]").click();
        const tabletSearch = page.locator("header .search.is-open");
        await expect(tabletSearch).toBeVisible();
        await expect(page.locator("#pagefind-search-input")).toBeFocused();
        const searchBox = await tabletSearch.boundingBox();
        expect(searchBox, "tablet search opens as a viewport overlay").not.toBeNull();
        expect(searchBox!.x).toBeGreaterThanOrEqual(12);
        expect(searchBox!.x + searchBox!.width).toBeLessThanOrEqual(width - 12);
        const searchInput = page.locator("#pagefind-search-input");
        const inputBox = await searchInput.boundingBox();
        expect(inputBox, "tablet search input has a rendered box").not.toBeNull();
        expect(inputBox!.height, "tablet search input keeps a 44px touch height").toBeGreaterThanOrEqual(44);
        await searchInput.fill("Copilot");
        const searchClose = tabletSearch.locator(".search-close");
        await expect(searchClose).toBeVisible();
        const closeBox = await searchClose.boundingBox();
        expect(closeBox, "tablet search close has a rendered box").not.toBeNull();
        expect(closeBox!.width, "tablet search close keeps a 44px touch width").toBeGreaterThanOrEqual(44);
        expect(closeBox!.height, "tablet search close keeps a 44px touch height").toBeGreaterThanOrEqual(44);
        await page.keyboard.press("Escape");
        await expect(tabletSearch).toBeHidden();
      }
    }
  });

  test("mid-width ticker gives tags and headline separate rows", async ({ page }) => {
    for (const width of [961, 981, 1000, 1100]) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto("/");
      await expect(page.locator(".ticker-bar .tb-slide.is-active")).toBeVisible();

      const metrics = await page.evaluate(() => {
        const slide = document.querySelector<HTMLElement>(".ticker-bar .tb-slide.is-active");
        const meta = slide?.querySelector<HTMLElement>(".tb-meta");
        const title = Array.from(slide?.querySelectorAll<HTMLElement>(".tb-title") ?? []).find(
          (candidate) => getComputedStyle(candidate).display !== "none",
        );
        const stage = document.querySelector<HTMLElement>(".ticker-bar .tb-stage");
        if (!slide || !meta || !title || !stage) return null;
        const slideBox = slide.getBoundingClientRect();
        const metaBox = meta.getBoundingClientRect();
        const titleBox = title.getBoundingClientRect();
        const stageBox = stage.getBoundingClientRect();
        return {
          noOverflow: document.documentElement.scrollWidth <= window.innerWidth,
          slideHeight: slideBox.height,
          metaBottom: metaBox.bottom,
          titleTop: titleBox.top,
          titleWidth: titleBox.width,
          stageWidth: stageBox.width,
        };
      });

      expect(metrics, `${width}px ticker geometry should be available`).not.toBeNull();
      const requiredMetrics = requirePresent(metrics, `${width}px ticker geometry is unavailable`);
      expect(requiredMetrics.noOverflow, `${width}px ticker should not cause horizontal overflow`).toBe(true);
      expect(requiredMetrics.slideHeight, `${width}px ticker keeps a compact two-row stage`).toBeLessThanOrEqual(44);
      expect(requiredMetrics.metaBottom, `${width}px ticker metadata stays above the headline`).toBeLessThanOrEqual(
        requiredMetrics.titleTop,
      );
      expect(requiredMetrics.titleWidth, `${width}px headline uses the full ticker stage width`).toBeGreaterThanOrEqual(
        requiredMetrics.stageWidth - 1,
      );
    }
  });

  test("top-rank panel remains stable across rail breakpoint widths", async ({ page }) => {
    const widths = [
      1440,
      1366,
      1360,
      1359,
      1280,
      1279,
      1241,
      1240,
      1239,
      1181,
      1180,
      1101,
      1100,
      1029,
      1028,
      1000,
      981,
      980,
      901,
      900,
      837,
      836,
      768,
      761,
      760,
      721,
      720,
      390,
    ];
    let originalRankSummary = "";
    for (const [index, width] of widths.entries()) {
      await page.setViewportSize({ width, height: 844 });
      const crossedIntoMobile = width <= 720 && (widths[index - 1] ?? width) > 720;
      if (index === 0 || crossedIntoMobile) {
        await page.goto("/");
        if (width >= 721) {
          originalRankSummary = await page.locator(".top-rank-item .rank-summary .i18n-ja").first().textContent() ?? "";
        }
      }
      await expect(page.locator(".top-rank")).toBeVisible();
      if (width >= 721) {
        await page.locator(".featured-src, .top-rank-item .rank-source").evaluateAll((sources) => {
          const fullLabel = "Microsoft Foundry Engineering and AI Platform Updates";
          for (const source of sources) {
            // Top-3 source names are plain text (no disclosure) since 2026-12-15.
            if (source.matches(".rank-source")) {
              source.textContent = fullLabel;
              continue;
            }
            const label = source.querySelector("[data-source-disclosure-label]");
            if (label) label.textContent = fullLabel;
            const full = source.querySelector("[data-source-disclosure-full]");
            if (full) full.textContent = fullLabel;
          }
        });
        await page.locator(".top-rank-item .rank-summary .i18n-ja").first().evaluate(
          (summary, text) => {
            summary.textContent = text;
          },
          width >= 1280
            ? "AI開発の判断材料を短時間で比較できるよう、記事固有の要点と影響範囲を簡潔に整理した要約です。"
            : originalRankSummary,
        );
      }
      await page.evaluate(
        () => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))),
      );

      const measuredMetrics = await page.evaluate(() => {
        const layout = document.querySelector(".layout");
        const rightRail = document.querySelector<HTMLElement>(".layout aside.right.home-right");
        const railRect = rightRail?.getBoundingClientRect();
        const rightRailVisible = !!rightRail
          && getComputedStyle(rightRail).display !== "none"
          && !!railRect
          && railRect.width > 0
          && railRect.height > 0;
        const rightRailCards = rightRail?.querySelectorAll(".side-card").length ?? 0;
        const visibleRightRailCards = Array.from(rightRail?.querySelectorAll<HTMLElement>(":scope > .side-card") ?? [])
          .filter((card) => getComputedStyle(card).display !== "none").length;

        const items = Array.from(document.querySelectorAll<HTMLElement>(".top-rank-item"));
        const rankList = document.querySelector<HTMLElement>(".top-rank-list");
        const topRank = document.querySelector<HTMLElement>(".top-rank");
        const bannerInner = document.querySelector<HTMLElement>(".banner-inner");
        const footer = document.querySelector<HTMLElement>(".footer-bar");
        const featuredThumb = document.querySelector<HTMLElement>("article.featured .featured-thumb");
        const featuredBody = document.querySelector<HTMLElement>("article.featured .featured-body");
        const main = document.querySelector<HTMLElement>(".layout main");
        const featuredFreshness = document.querySelector<HTMLElement>("article.featured .featured-freshness");
        const featuredMeta = document.querySelector<HTMLElement>("article.featured .featured-meta");
        const featuredSource = document.querySelector<HTMLElement>(
          "article.featured .featured-src .source-disclosure-label",
        );
        if (
          !layout
          || !rankList
          || !topRank
          || !bannerInner
          || !footer
          || !featuredThumb
          || !featuredBody
          || !main
          || !featuredMeta
          || !featuredSource
        ) {
          return null;
        }
        const itemHeights = items.map((item) => item.getBoundingClientRect().height);
        const maxRankHeight = itemHeights.length > 0 ? Math.max(...itemHeights) : 0;
        const metaInMedalTrack = items.some((item) => {
          const medal = item.querySelector<HTMLElement>(".rank-num");
          const meta = item.querySelector<HTMLElement>(".rank-meta");
          if (!medal || !meta) return true;
          const medalRect = medal.getBoundingClientRect();
          const metaRect = meta.getBoundingClientRect();
          // Picture cards (2026-12-15): from 721px the numeral sits on the
          // picture's top-left corner above a full-width text block, so the
          // meta row may start at the card's left edge; it must still never
          // collide with the numeral or be squeezed to the numeral's width.
          const collides = metaRect.left < medalRect.right - 1
            && metaRect.right > medalRect.left + 1
            && metaRect.top < medalRect.bottom - 1
            && metaRect.bottom > medalRect.top + 1;
          return collides || metaRect.width <= medalRect.width + 8;
        });

        const freshness = Array.from(
          document.querySelectorAll<HTMLElement>(".top-rank-item .rank-freshness, article.featured .featured-freshness"),
        )
          .map((el) => {
            const rect = el.getBoundingClientRect();
            const styles = getComputedStyle(el);
            return {
              kind: el.matches("article.featured .featured-freshness") ? "featured" : "rank",
              stale: el.classList.contains("stale"),
              width: rect.width,
              height: rect.height,
              whiteSpace: styles.whiteSpace,
              visible: rect.width > 0 && rect.height > 0 && styles.display !== "none",
            };
          })
          .filter((entry) => entry.visible);

        const featuredThumbRect = featuredThumb.getBoundingClientRect();
        const featuredBodyRect = featuredBody.getBoundingClientRect();
        const featuredFreshnessRect = featuredFreshness?.getBoundingClientRect();
        const featuredMetaRect = featuredMeta.getBoundingClientRect();
        const topRankStyle = getComputedStyle(topRank);
        const topRankHead = topRank.querySelector<HTMLElement>(".top-rank-head");
        if (!topRankHead) {
          throw new Error("Top-3 heading is unavailable");
        }
        const topRankHeadRect = topRankHead.getBoundingClientRect();
        const bannerInnerRect = bannerInner.getBoundingClientRect();
        const footerRect = footer.getBoundingClientRect();
        const footerStack = footer.querySelector<HTMLElement>(".footer-stack");
        const footerBodyQueue = footer.querySelector<HTMLElement>(".footer-body-queue");
        const requiredChildRect = (item: HTMLElement, selector: string) => {
          const element = item.querySelector<HTMLElement>(selector);
          if (!element) {
            throw new Error(`Top-3 item is missing ${selector}`);
          }
          return element.getBoundingClientRect();
        };
        const rankMetaHeights = items
          .map((item) => requiredChildRect(item, ".rank-meta").height);
        const rankSummaryWidths = items
          .map((item) => requiredChildRect(item, ".rank-summary").width);
        const rankSummaryHeights = items
          .map((item) => requiredChildRect(item, ".rank-summary").height);
        const rankContentHeights = items
          .map((item) => requiredChildRect(item, ".rank-content-link").height);
        const firstRankSource = items[0]?.querySelector<HTMLElement>(".rank-source");
        const rankMetaGeometry = items.map((item) => {
          const visibleRect = (element: HTMLElement | null) => {
            if (!element) return null;
            const rect = element.getBoundingClientRect();
            const styles = getComputedStyle(element);
            if (
              styles.display === "none"
              || styles.visibility === "hidden"
              || rect.width <= 0
              || rect.height <= 0
            ) {
              return null;
            }
            return {
              left: rect.left,
              right: rect.right,
              top: rect.top,
              bottom: rect.bottom,
              width: rect.width,
              height: rect.height,
            };
          };
          const source = visibleRect(item.querySelector<HTMLElement>(".rank-source"));
          const time = visibleRect(item.querySelector<HTMLElement>(".rank-time"));
          const freshness = visibleRect(item.querySelector<HTMLElement>(".rank-freshness"));
          if (!source) {
            throw new Error("Top-3 source label geometry is unavailable");
          }
          const visible = [source, time, freshness].filter((rect) => rect !== null);
          const overlaps = visible.some((rect, index) =>
            visible.slice(index + 1).some((other) =>
              rect.left < other.right - 0.5
              && rect.right > other.left + 0.5
              && rect.top < other.bottom - 0.5
              && rect.bottom > other.top + 0.5
            )
          );
          return {
            overlaps,
            sourceWidth: source.width,
            sourceHeight: source.height,
            timeVisible: time !== null,
          };
        });

        return {
          noOverflow: document.documentElement.scrollWidth <= window.innerWidth,
          gridCols: getComputedStyle(layout).gridTemplateColumns.split(" ").filter(Boolean).length,
          rankGridCols: getComputedStyle(rankList).gridTemplateColumns.split(" ").filter(Boolean).length,
          rightRailVisible,
          rightRailCards,
          visibleRightRailCards,
          rankCount: items.length,
          maxRankHeight,
          metaInMedalTrack,
          freshness,
          featuredThumbWidth: featuredThumbRect.width,
          featuredThumbHeight: featuredThumbRect.height,
          featuredBodyWidth: featuredBodyRect.width,
          mainWidth: main.getBoundingClientRect().width,
          featuredFreshnessWidth: featuredFreshnessRect?.width ?? null,
          featuredFreshnessHeight: featuredFreshnessRect?.height ?? null,
          featuredMetaHeight: featuredMetaRect.height,
          maxRankMetaHeight: rankMetaHeights.length > 0 ? Math.max(...rankMetaHeights) : 0,
          minRankSummaryWidth: rankSummaryWidths.length > 0 ? Math.min(...rankSummaryWidths) : 0,
          maxRankSummaryHeight: rankSummaryHeights.length > 0 ? Math.max(...rankSummaryHeights) : 0,
          minRankContentHeight: rankContentHeights.length > 0 ? Math.min(...rankContentHeights) : 0,
          bannerHeight: bannerInnerRect.height,
          topRankContentWidth:
            topRank.clientWidth - parseFloat(topRankStyle.paddingLeft) - parseFloat(topRankStyle.paddingRight),
          rankMetaOverlaps: rankMetaGeometry.some((entry) => entry.overlaps),
          minRankSourceTriggerWidth: rankMetaGeometry.length > 0
            ? Math.min(...rankMetaGeometry.map((entry) => entry.sourceWidth))
            : 0,
          minRankSourceTriggerHeight: rankMetaGeometry.length > 0
            ? Math.min(...rankMetaGeometry.map((entry) => entry.sourceHeight))
            : 0,
          rankTimeVisibleCount: rankMetaGeometry.filter((entry) => entry.timeVisible).length,
          rankReasonCount: document.querySelectorAll(".top-rank-item .rank-reason").length,
          topRankHeadTop: topRankHeadRect.top,
          topRankHeadBottom: topRankHeadRect.bottom,
          topRankHeadVisible: topRankHeadRect.width > 0
            && topRankHeadRect.height > 0
            && getComputedStyle(topRankHead).visibility !== "hidden",
          visibleBottom: Math.min(window.innerHeight, footerRect.top),
          footerHeight: footerRect.height,
          footerStackVisible: !!footerStack && getComputedStyle(footerStack).display !== "none",
          footerBodyQueueVisible:
            !!footerBodyQueue && getComputedStyle(footerBodyQueue).display !== "none",
          featuredSourceSafe:
            featuredSource.scrollWidth <= featuredSource.clientWidth + 1
            || getComputedStyle(featuredSource).textOverflow === "ellipsis",
          rankSourceClipped: !!firstRankSource
            && firstRankSource.scrollWidth > firstRankSource.clientWidth
            && getComputedStyle(firstRankSource).textOverflow === "ellipsis",
        };
      });
      const metrics = requirePresent(
        measuredMetrics,
        `width ${width}: required Top-3 geometry is unavailable`,
      );

      expect(metrics.noOverflow, `width ${width}: page should not overflow horizontally`).toBe(true);
      expect(metrics.rankCount, `width ${width}: top-3 should keep three cards`).toBe(3);
      expect(metrics.rankReasonCount, `width ${width}: Top-3 should not repeat generic rationale rows`).toBe(0);
      expect(metrics.metaInMedalTrack, `width ${width}: rank meta must not collapse into medal track`).toBe(false);
      expect(
        metrics.minRankContentHeight,
        `width ${width}: title and summary should form one 44px decision target`,
      ).toBeGreaterThanOrEqual(43.5);
      for (const badge of metrics.freshness) {
        expect(badge.stale, `width ${width}: only warning freshness badges should render`).toBe(true);
        expect(badge.whiteSpace, `width ${width}: freshness should stay atomic`).toBe("nowrap");
        expect(badge.width, `width ${width}: freshness badge should keep readable width`).toBeGreaterThanOrEqual(
          badge.kind === "featured" || width <= 720 ? 70 : 28,
        );
        expect(badge.height, `width ${width}: freshness badge should stay one-line height`).toBeLessThanOrEqual(48);
      }

      expect(metrics.bannerHeight, `width ${width}: banner should not stack into an oversized panel`).toBeLessThanOrEqual(
        320,
      );

      if (width >= 1181) {
        expect(metrics.rightRailVisible, `width ${width}: right rail should be visible and populated`).toBe(true);
        expect(metrics.rightRailCards, `width ${width}: right rail should have cards`).toBeGreaterThan(0);
      } else {
        // Since 2026-12-15 the side column folds into the main column here
        // (it carries the Daily Summary); its insight cards stay hidden.
        expect(metrics.visibleRightRailCards, `width ${width}: right-rail insight cards should be hidden`).toBe(0);
      }

      if (width <= 1359 && width >= 1181) {
        expect(metrics.gridCols, `width ${width}: compact desktop should keep both supporting rails`).toBe(3);
        // Since 2027-01-02 an 84px drawing stands above the text (up to 4 title
        // lines), so the bound moved from 220px to 252px.
        expect(metrics.maxRankHeight, `width ${width}: top-rank item height should stay compact`).toBeLessThanOrEqual(252);
        expect(metrics.featuredBodyWidth, `width ${width}: featured body should remain readable`).toBeGreaterThan(300);
      }

      if (width <= 1180 && width >= 901) {
        expect(metrics.gridCols, `width ${width}: small desktop should keep only the category rail`).toBe(2);
        expect(metrics.maxRankHeight, `width ${width}: top-rank item height should stay compact`).toBeLessThanOrEqual(252);
        expect(metrics.featuredThumbWidth, `width ${width}: featured thumb should keep width`).toBeGreaterThan(120);
        expect(metrics.featuredThumbHeight, `width ${width}: featured thumb should keep height`).toBeGreaterThan(95);
        expect(metrics.featuredBodyWidth, `width ${width}: featured body should keep readable width`).toBeGreaterThan(350);
        expect(
          metrics.minRankSummaryWidth,
          `width ${width}: Top-3 summaries should remain useful before the right rail returns`,
        ).toBeGreaterThanOrEqual(180);
        if (metrics.featuredFreshnessWidth !== null) {
          expect(metrics.featuredFreshnessWidth, `width ${width}: featured freshness should keep readable width`).toBeGreaterThanOrEqual(70);
          expect(
            requirePresent(
              metrics.featuredFreshnessHeight,
              `width ${width}: featured freshness height is unavailable`,
            ),
            `width ${width}: featured freshness should stay one-line height`,
          ).toBeLessThanOrEqual(48);
        }
      }

      if (width === 900 || width === 768) {
        expect(metrics.maxRankHeight, `width ${width}: top-rank should not grow excessively`).toBeLessThanOrEqual(300);
      }
      if (width >= 721 && width <= 900) {
        expect(metrics.gridCols, `width ${width}: tablet layout should release the category rail`).toBe(1);
        expect(metrics.mainWidth, `width ${width}: tablet main content should use the available width`).toBeGreaterThanOrEqual(
          width - 72,
        );
        expect(
          metrics.minRankSummaryWidth,
          `width ${width}: Top-3 summaries should remain useful at tablet widths`,
        ).toBeGreaterThanOrEqual(150);
      }
      // The Top-3 source is plain text since 2026-12-15 (its disclosure
      // button and the 44px target that came with it were removed); it only
      // has to stay visible next to the time.
      expect(
        metrics.minRankSourceTriggerWidth,
        `width ${width}: Top-3 source name stays visible`,
      ).toBeGreaterThan(20);
      expect(
        metrics.minRankSourceTriggerHeight,
        `width ${width}: Top-3 source name stays visible`,
      ).toBeGreaterThan(8);
      if (width >= 721) {
        expect(metrics.rankGridCols, `width ${width}: Top-3 should use three compact columns`).toBe(3);
        expect(metrics.featuredMetaHeight, `width ${width}: Featured metadata should stay within two rows`).toBeLessThanOrEqual(50);
        expect(
          metrics.featuredSourceSafe,
          `width ${width}: long Featured source should fit or use recoverable ellipsis`,
        ).toBe(true);
        expect(metrics.maxRankMetaHeight, `width ${width}: Top-3 metadata should stay on one line`).toBeLessThanOrEqual(28);
        expect(metrics.rankSourceClipped, `width ${width}: long Top-3 source should use ellipsis`).toBe(true);
        expect(metrics.rankMetaOverlaps, `width ${width}: Top-3 metadata controls must not overlap`).toBe(false);
        expect(
          metrics.rankTimeVisibleCount,
          `width ${width}: compact cards should omit only the redundant time label`,
        ).toBe(
          width >= 761 && width <= 836
            ? 0
            : metrics.rankCount,
        );
        // Hybrid-design contract (2026-12-11): the 400px lead stays, so
        // the Top-3 heading -- not the whole list -- must start in the first
        // viewport, fully readable above the fixed footer.
        expect(metrics.topRankHeadVisible, `width ${width}: Top-3 heading should render`).toBe(true);
        expect(metrics.topRankHeadTop, `width ${width}: Top-3 heading should not sit above the viewport`)
          .toBeGreaterThanOrEqual(0);
        expect(
          metrics.topRankHeadBottom,
          `width ${width}: Top-3 heading should start in the first viewport above the fixed footer`,
        ).toBeLessThanOrEqual(metrics.visibleBottom - 8);
        expect(metrics.footerHeight, `width ${width}: footer should stay on one line`).toBeLessThanOrEqual(36);
        if (width <= 1239) {
        } else {
        }
        if (width <= 980) {
        }
      } else {
        expect(metrics.rankGridCols, `width ${width}: mobile Top-3 should remain a single column`).toBe(1);
        expect(metrics.maxRankMetaHeight, `width ${width}: mobile Top-3 metadata stays on one row`).toBeLessThanOrEqual(28);
        expect(metrics.rankMetaOverlaps, `width ${width}: mobile Top-3 metadata controls must not overlap`).toBe(false);
      }
      if (width === 980) {
        expect(metrics.gridCols, "width 980: layout should keep the readable category rail").toBe(2);
        expect(metrics.mainWidth, "width 980: main should retain useful reading width").toBeGreaterThan(650);
      }
      if (width >= 1181) {
        expect(metrics.gridCols, `width ${width}: wide desktop should restore both rails`).toBe(3);
      }
      if (width >= 1280) {
        expect(
          metrics.minRankSummaryWidth,
          `width ${width}: Top-3 summaries should remain useful on wide layouts`,
        ).toBeGreaterThanOrEqual(180);
      }
      // Top-3 info cleanup (2026-12-15): the picture and the large title carry
      // the decision, so the summary is one line at every width.
      expect(
        metrics.maxRankSummaryHeight,
        `width ${width}: Top-3 summaries stay on one line`,
      ).toBeLessThanOrEqual(20);
    }
  });

  // Regression guard for the pending-summary display fix (LL-074/LL-087):
  // newly collected articles are listed even before their AI summary is ready,
  // BUT cards must never show deterministic boilerplate, and must never render
  // an empty summary region (the cross-language fallback must surface the real
  // other-language summary or an explicit "generating" state).
  test("timeline cards show a summary or a pending state, never boilerplate", async ({ page }) => {
    await page.goto("/");
    // No deterministic placeholder text leaks into any visible card.
    await expect(page.locator("#timeline")).not.toContainText(/このエントリは|AI 要約未生成|後続の Worker run/);
    const cards = page.locator("#timeline article.card");
    const count = await cards.count();
    expect(count, "timeline has cards").toBeGreaterThan(0);
    // Every card carries real summary text OR an explicit pending state — no
    // empty summary area (which the JA view showed before the fallback fix).
    // Hybrid design (title-unify, 2026-12-15): photo and cover cards both
    // carry the title inside the media and the summary row below it, so the
    // summary contract applies to every card kind.
    for (let i = 0; i < Math.min(count, 30); i++) {
      const card = cards.nth(i);
      await expect(card).toHaveAttribute("data-summary-state", /^(ready|pending)$/);
      const hasSummary = (await card.locator(".hd-sum:not(.hd-sum-pending)").count()) > 0;
      const hasPending = (await card.locator(".hd-sum-pending").count()) > 0;
      expect(hasSummary || hasPending, `card ${i} has summary or pending state`).toBe(true);
      if (hasPending) {
        await expect(card).toHaveAttribute("data-summary-state", "pending");
      }
    }
  });

  test("home uses system fonts without render-blocking external font requests", async ({ page }) => {
    const viewports = [
      { width: 390, height: 844 },
      { width: 768, height: 900 },
      { width: 1280, height: 900 },
    ];

    await page.setViewportSize(viewports[0]);
    await page.goto("/");
    await expect(page.locator('link[href*="fonts.googleapis.com"], link[href*="fonts.gstatic.com"]')).toHaveCount(0);

    for (const viewport of viewports) {
      await page.setViewportSize(viewport);
      await page.evaluate(() => {
        window.scrollTo(0, 0);
        return new Promise<void>((resolve) => {
          requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
        });
      });

      const metrics = await page.evaluate(() => {
        return {
          bodyFontFamily: getComputedStyle(document.body).fontFamily,
          horizontalOverflow: document.documentElement.scrollWidth - window.innerWidth,
        };
      });

      expect(metrics.bodyFontFamily, `${viewport.width}px uses the local system stack`).not.toMatch(/Inter|Noto Sans JP/);
      expect(metrics.bodyFontFamily, `${viewport.width}px keeps a cross-platform sans-serif fallback`).toMatch(
        /Arial|system-ui|Hiragino Sans|Yu Gothic UI|Meiryo|sans-serif/,
      );
      expect(metrics.horizontalOverflow, `${viewport.width}px keeps the page inside the viewport`).toBeLessThanOrEqual(0);
    }

    const fontResources = await page.evaluate(() =>
      performance
        .getEntriesByType("resource")
        .map((entry) => entry.name)
        .filter((url) => /fonts\.googleapis\.com|fonts\.gstatic\.com/.test(url)),
    );
    expect(fontResources, "Home does not fetch Google Fonts at runtime").toEqual([]);
  });

  // (archive-backed daily activity), not the publishable-live fallback. When
  // index.astro forgot to pass the `stats` prop the chart silently collapsed to
  // single-digit bars and looked like collection had stopped (see LL).
  test("home Last 7 days chart reflects stats.byDay activity", async ({ page }) => {
    await page.goto("/");
    const digest = page.locator(".digest");
    const bars = page.locator(".digest .spark .bars .bar .n");
    await expect(bars).toHaveCount(7);
    await expect(digest.locator(".kpi").first().locator(".k.i18n-ja")).toHaveText("本日ここまで");
    await expect(digest.locator(".kpi").first().locator(".k.i18n-en")).toHaveText("Today so far");
    await expect(digest.locator(".kpi .delta")).toHaveCount(0);
    // No day-over-day delta anywhere in the figures: the KPI head and the two
    // count panels. The third panel is the article board, whose titles and
    // summaries are publisher text and may say "40-60%" themselves (CI run
    // 52271709942), so the figure parts are named; with the board they are
    // all of the digest.
    const figures = digest.locator(".digest-head, .digest-body > .panel:not(.updates)");
    await expect(figures).toHaveCount(3);
    await expect(digest.locator(".digest-body > .panel.updates")).toHaveCount(1);
    for (const part of await figures.all()) {
      await expect(part).not.toContainText(/[+-]\d+%/);
    }
    const counts = (await bars.allInnerTexts()).map((t) => Number(t.trim()));
    const todayValue = Number(
      (await digest.locator(".kpi").first().locator(".v").innerText()).trim(),
    );
    expect(todayValue, "current JST KPI and final chart bar use one live count").toBe(
      counts[counts.length - 1],
    );
    const metricsResponse = await page.request.get("/metrics.json");
    expect(metricsResponse.ok(), "metrics endpoint remains available").toBeTruthy();
    const metrics = await metricsResponse.json() as { todayEntries: number };
    expect(metrics.todayEntries, "metrics and Daily Summary share the current JST count").toBe(
      todayValue,
    );
    // The chart must read stats.byDay, not the broken fallback that produced
    // its own numbers. Comparing every past bar with the count recorded for
    // its own date proves that directly, and unlike a volume threshold it does
    // not fail when intake is simply quieter. The final bar is today's live
    // count, already pinned to the KPI and metrics.json above.
    const stats = JSON.parse(readFileSync("data/stats.json", "utf8")) as {
      byDay: Array<{ date: string; count: number }>;
    };
    const recordedByDate = new Map(stats.byDay.map((day) => [day.date, day.count]));
    const barLabels = await page
      .locator(".digest .spark .bars .bar")
      .evaluateAll((nodes) => nodes.map((node) => node.getAttribute("title") ?? ""));
    expect(barLabels).toHaveLength(7);
    barLabels.slice(0, -1).forEach((label, index) => {
      const [date, value] = label.split(": ");
      expect(date, `bar ${index} labels its date`).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(Number(value), `bar ${index} (${date}) matches stats.byDay`).toBe(
        recordedByDate.get(date!) ?? 0,
      );
      expect(counts[index], `bar ${index} renders the number it labels`).toBe(Number(value));
    });
    const recordedInWindow = barLabels.slice(0, -1).some((label) => {
      const date = label.split(": ")[0]!;
      return (recordedByDate.get(date) ?? 0) > 0;
    });
    if (recordedInWindow) {
      expect(
        counts.slice(0, -1).some((value) => value > 0),
        "published activity in the chart window remains visible",
      ).toBe(true);
    }
    const dayScope = await digest.getAttribute("data-day-scope");
    expect(dayScope).toMatch(/^(today|latest)$/);
    await expect(digest.locator(".title h2.i18n-ja")).toHaveText(
      dayScope === "today" ? "今日の更新" : "直近の更新",
    );
    const digestDate = digest.locator(".digest-date");
    const currentDate = digest.locator(".kpi-date");
    // The top-stories heading follows its own rows, not the digest's base day:
    // older days backfill the board (9cb20e93), so it reads "today" only when
    // every row is from the current JST day. With no rows it falls back to the
    // base day's scope.
    const boardPanel = digest.locator(".ticker-panel");
    const boardScope = await boardPanel.getAttribute("data-board-scope");
    expect(boardScope).toMatch(/^(today|latest)$/);
    const currentDayKey = await currentDate.getAttribute("datetime");
    const boardRowDays = await boardPanel.locator("[data-board-row]").evaluateAll((rows) =>
      rows.map((row) => row.getAttribute("data-board-day") ?? ""));
    const expectedBoardScope = boardRowDays.length === 0
      ? dayScope
      : boardRowDays.every((day) => day === currentDayKey) ? "today" : "latest";
    expect(boardScope, `board scope follows its row days (${boardRowDays.join(",")})`)
      .toBe(expectedBoardScope);
    await expect(boardPanel.locator(".panel-title > .i18n-en")).toHaveText(
      boardScope === "today" ? "Today's top stories" : "Latest top stories",
    );
    await expect(digestDate).toHaveAttribute("data-date-scope", "article");
    await expect(digestDate).toHaveAttribute("datetime", /^\d{4}-\d{2}-\d{2}$/);
    await expect(digestDate.locator(":scope > .i18n-ja")).toContainText(/\d{4}年\d+月\d+日/);
    await expect(digestDate.locator(":scope > .i18n-en")).toContainText(/[A-Z][a-z]+ \d{1,2}, \d{4}/);
    await expect(currentDate).toHaveAttribute("data-date-scope", "current");
    await expect(currentDate).toHaveAttribute("datetime", /^\d{4}-\d{2}-\d{2}$/);
    await expect(currentDate.locator(":scope > .i18n-ja")).toContainText(
      /\d+(?:月|\/)\d+(?:日)?/,
    );
    await expect(currentDate.locator(":scope > .i18n-en")).toContainText(/[A-Z][a-z]+ \d{1,2}/);
    const researchLane = digest.locator(".cat-list .cat-link").filter({
      has: page.locator(".name", { hasText: "Research + arXiv" }),
    });
    const researchLaneCount = await researchLane.count();
    expect(researchLaneCount, "Research can appear at most once in the top category slice").toBeLessThanOrEqual(1);
    if (researchLaneCount === 1) {
      await expect(researchLane).toHaveAttribute("href", "/categories/");
    }
    await expect(digest.locator(".retention-note .i18n-en")).toContainText(
      "Research includes arXiv",
    );
    await expect(digest.locator(".retention-note .i18n-en")).toContainText(
      "Retention may shrink past counts",
    );
    const boardItems = digest.locator(".ticker-panel [data-summary-state]");
    const emptyState = digest.locator(".ticker-panel [data-empty-reason]");
    if (await boardItems.count()) {
      await expect(emptyState).toHaveCount(0);
      for (const item of await boardItems.all()) {
        await expect(item).toHaveAttribute("data-summary-state", "ready");
      }
      const index = JSON.parse(readFileSync("data/index.json", "utf8")) as {
        entries: Array<{
          id: string;
          source: string;
          sourceType: string;
          url: string;
        }>;
      };
      const arxivIds = new Set(
        index.entries
          .filter((entry) => (
            entry.source.startsWith("arxiv-")
            || entry.sourceType === "paper"
              && /(?:^|\.)arxiv\.org$/i.test(new URL(entry.url).hostname)
          ))
          .map((entry) => entry.id),
      );
      const boardHrefs = await boardItems.locator('a[href^="/e/"]').evaluateAll((links) => (
        links.map((link) => link.getAttribute("href") ?? "")
      ));
      expect(
        boardHrefs.every((href) => {
          const id = href.split("/").filter(Boolean).at(-1);
          return !id || !arxivIds.has(id);
        }),
        `decision board must stay in the main Timeline lane: ${boardHrefs.join(",")}`,
      ).toBeTruthy();
    } else {
      await expect(emptyState).toBeVisible();
      await expect(emptyState).toHaveAttribute("data-empty-reason", /^(summary-pending|no-entries)$/);
    }
    const ticker = page.locator(".ticker-bar");
    if (await ticker.count()) {
      const tickerDayScope = await ticker.getAttribute("data-day-scope");
      expect(tickerDayScope).toMatch(/^(today|latest)$/);
      await expect(ticker.locator(".tb-label")).toContainText(
        tickerDayScope === "today" ? "TODAY" : "LATEST",
      );
      await expect(ticker.locator(".tb-live-dot")).toHaveCount(0);
    }
  });

  test("Daily Summary keeps a compact two-column overview across viewports", async ({ page }) => {
    const viewports = [
      { width: 1440, height: 900 },
      { width: 768, height: 900 },
      { width: 390, height: 844 },
    ];

    for (const viewport of viewports) {
      await page.setViewportSize(viewport);
      await page.goto("/");
      const digest = page.locator("[data-daily-summary]");
      await expect(digest).toBeVisible();
      // The digest summarises the day, so it must not sit below a run of
      // Timeline cards -- those are ordered newest-day-first and pushed
      // yesterday's articles above it. It now renders once, directly after the
      // "today's decision list" section and before the article list, in
      // source order. These source-order checks hold at every width; the
      // visual order differs once the side column folds (checked below).
      const placement = await digest.evaluate((element) => ({
        timelineCardsBefore: Array.from(document.querySelectorAll("main article.card"))
          .filter((card) => Boolean(card.compareDocumentPosition(element) & Node.DOCUMENT_POSITION_FOLLOWING))
          .length,
        afterPriority: Boolean(
          document.querySelector("#today-priority")!.compareDocumentPosition(element)
            & Node.DOCUMENT_POSITION_FOLLOWING,
        ),
        beforeTimeline: Boolean(
          document.querySelector("#timeline")!.compareDocumentPosition(element)
            & Node.DOCUMENT_POSITION_PRECEDING,
        ),
        beforeFilter: Boolean(
          document.querySelector("[data-category-filter]")!.compareDocumentPosition(element)
            & Node.DOCUMENT_POSITION_PRECEDING,
        ),
      }));
      expect(
        placement.timelineCardsBefore,
        `${viewport.width}px shows no Timeline card above the digest`,
      ).toBe(0);
      expect(
        placement.afterPriority,
        `${viewport.width}px keeps the digest after today's decision list`,
      ).toBe(true);
      expect(
        placement.beforeFilter,
        `${viewport.width}px keeps the digest before the category filter in source order`,
      ).toBe(true);
      expect(
        placement.beforeTimeline,
        `${viewport.width}px keeps the digest before the article list in source order`,
      ).toBe(true);
      if (viewport.width <= 1180) {
        // Folded side column (reader request, 2026-12-16): the Daily Summary
        // is shown after the article list, and the category filter stays
        // right above the list it filters.
        const visual = await page.evaluate(() => {
          const box = (selector: string) => document.querySelector(selector)!.getBoundingClientRect();
          const digestBox = box("[data-daily-summary]");
          const filterBox = box("[data-category-filter]");
          const timelineBox = box("#timeline");
          const topRankBox = box(".top-rank");
          return {
            digestAfterArticles: digestBox.top >= timelineBox.bottom - 1,
            filterAboveArticles: filterBox.bottom <= timelineBox.top + 1,
            filterAfterTopRank: filterBox.top >= topRankBox.bottom - 1,
          };
        });
        expect(visual.digestAfterArticles, `${viewport.width}px shows the digest after the article list`).toBe(true);
        expect(visual.filterAboveArticles, `${viewport.width}px keeps the category filter above the article list`).toBe(true);
        expect(visual.filterAfterTopRank, `${viewport.width}px keeps the category filter after the Top 3`).toBe(true);
      }

      const metrics = await digest.evaluate((element) => {
        const spark = element.querySelector<HTMLElement>(".spark");
        const categories = element.querySelector<HTMLElement>(".cats");
        const bars = element.querySelector<HTMLElement>(".spark .bars");
        const categoryList = element.querySelector<HTMLElement>(".cat-list");
        if (!spark || !categories || !bars || !categoryList) {
          throw new Error("Daily Summary overview panels are incomplete");
        }
        const sparkRect = spark.getBoundingClientRect();
        const categoryRect = categories.getBoundingClientRect();
        const unclipped = (panel: HTMLElement) => {
          const style = getComputedStyle(panel);
          return style.maxHeight === "none" && panel.scrollHeight <= panel.clientHeight + 1;
        };
        return {
          digestHeight: element.getBoundingClientRect().height,
          digestWidth: element.getBoundingClientRect().width,
          sparkTop: sparkRect.top,
          sparkHeight: sparkRect.height,
          categoryTop: categoryRect.top,
          categoryHeight: categoryRect.height,
          sparkUnclipped: unclipped(spark),
          categoryUnclipped: unclipped(categories),
          barsHeight: bars.getBoundingClientRect().height,
          categoryColumns: getComputedStyle(categoryList).gridTemplateColumns
            .split(" ")
            .filter(Boolean).length,
          clippedCategoryLabels: Array.from(
            categoryList.querySelectorAll<HTMLElement>(".cat-link .name"),
          )
            .filter((label) => label.scrollWidth > label.clientWidth + 1)
            .map((label) => label.textContent?.trim() ?? ""),
          pageOverflow: document.documentElement.scrollWidth - window.innerWidth,
        };
      });

      // Decided policy: the chart and category panels may grow past ~180px
      // when labels wrap (which lanes reach the top 8 and their name lengths
      // are data-dependent), and the product does not clamp them. So there is
      // no hard panel-height cap; instead the panels must never clip what
      // wraps, and above 720px they share one row so neither grows alone.
      // Compactness stays guarded by the bounded bar area below and the
      // mobile total-height budget.
      expect(metrics.sparkUnclipped, `${viewport.width}px chart panel grows instead of clipping`).toBe(true);
      expect(metrics.categoryUnclipped, `${viewport.width}px category panel grows instead of clipping`).toBe(true);
      // Since 2026-12-15 the digest sits in the home side column from 1181px
      // and lays itself out by its own width: in that narrow column the chart
      // and category panels stack and the category index is one lane per
      // row. Folded into the main column (721-1180px) the side-by-side
      // overview and two-column index still hold.
      const inSideColumn = viewport.width >= 1181;
      if (inSideColumn) {
        expect(metrics.digestWidth, `${viewport.width}px digest sits in the narrow side column`).toBeLessThanOrEqual(320);
        expect(
          metrics.categoryTop,
          `${viewport.width}px category panel stacks under the chart in the side column`,
        ).toBeGreaterThanOrEqual(metrics.sparkTop + metrics.sparkHeight - 1);
      } else if (viewport.width >= 721) {
        expect(
          Math.abs(metrics.sparkTop - metrics.categoryTop),
          `${viewport.width}px chart and category panels sit side by side`,
        ).toBeLessThanOrEqual(1);
        expect(
          Math.abs(metrics.sparkHeight - metrics.categoryHeight),
          `${viewport.width}px chart and category panels share one row height`,
        ).toBeLessThanOrEqual(1);
      }
      expect(metrics.barsHeight, `${viewport.width}px bar area has a bounded height`).toBeLessThanOrEqual(66);
      expect(metrics.categoryColumns, `${viewport.width}px category overview column count`).toBe(inSideColumn ? 1 : 2);
      expect(
        metrics.clippedCategoryLabels,
        `${viewport.width}px category labels remain readable`,
      ).toEqual([]);
      expect(metrics.pageOverflow, `${viewport.width}px has no horizontal overflow`).toBeLessThanOrEqual(0);
      if (viewport.width <= 390) {
        expect(metrics.digestHeight, "mobile Daily Summary is materially shorter than the old 1309px layout")
          .toBeLessThanOrEqual(1150);
      }
    }
  });

  test("home supporting text is 12px and the badge legend wraps inside its panel", async ({ page }) => {
    await page.setViewportSize({ width: 1920, height: 900 });
    await page.goto("/");
    for (const selector of [
      ".home-right .rail-ranking-scope",
      "[data-daily-summary] .kpi-date",
      "[data-daily-summary] .retention-note",
    ]) {
      await expect(page.locator(selector).first(), selector).toHaveCSS("font-size", "12px");
    }

    // Labels follow the display language (2026-12-23): the rail headings and
    // the Daily Summary KPI / panel labels switch; the eyebrow stays English.
    const digestLabels = page.locator("[data-daily-summary]");
    const switching: Array<{ locator: Locator; ja: string; en: string }> = [
      { locator: page.locator(".home-right .home-side-metric > span"), ja: "最新記事", en: "Newest article" },
      { locator: page.locator(".home-right .side-card > .right-title").first(), ja: "話題のトピック", en: "Trending topics" },
      { locator: page.locator(".home-right .side-card > .right-title").last(), ja: "鮮度", en: "Freshness" },
      { locator: digestLabels.locator(".kpi").nth(1), ja: "昨日", en: "Yesterday" },
      { locator: digestLabels.locator(".kpi").nth(2), ja: "過去7日", en: "7-day" },
      { locator: digestLabels.locator(".spark .panel-title"), ja: "過去7日", en: "Last 7 days" },
      { locator: digestLabels.locator(".cats .panel-title"), ja: "カテゴリ・レーン別", en: "Top categories + lanes" },
    ];
    for (const { locator, ja } of switching) {
      await expect(locator.locator(".i18n-ja").first()).toBeVisible();
      await expect(locator.locator(".i18n-ja").first()).toHaveText(ja);
      await expect(locator.locator(".i18n-en").first()).toBeHidden();
    }
    await expect(digestLabels.locator(".bars")).toHaveAccessibleName(/^過去7日の記事数、合計 \d+ 件$/);
    await expect(digestLabels.locator(".eyebrow")).toHaveText("Daily Summary");
    await page.locator('.lang-btn[data-lang="en"]').click();
    for (const { locator, en } of switching) {
      await expect(locator.locator(".i18n-ja").first()).toBeHidden();
      await expect(locator.locator(".i18n-en").first()).toBeVisible();
      await expect(locator.locator(".i18n-en").first()).toHaveText(en);
    }
    await expect(digestLabels.locator(".bars")).toHaveAccessibleName(/^Last 7 days article counts, total \d+$/);
    await expect(digestLabels.locator(".eyebrow")).toHaveText("Daily Summary");

    const legend = page.locator("[data-daily-summary] .badge-legend");
    // The legend is only rendered when the board has visible rows.
    if ((await legend.count()) === 0) return;
    await expect(legend).toHaveCSS("font-size", "12px");
    await expect(legend.locator(".t-tag").first()).toHaveCSS("font-size", "12px");
    for (const width of [1440, 768, 390, 375]) {
      await page.setViewportSize({ width, height: 844 });
      for (const lang of ["ja", "en"]) {
        await page.locator(`.lang-btn[data-lang="${lang}"]`).click();
        const layout = await legend.evaluate((element) => {
          const title = element.closest<HTMLElement>(".panel-title")!.getBoundingClientRect();
          const items = Array.from(element.children)
            .map((child) => child.getBoundingClientRect())
            .filter((rect) => rect.width > 0);
          return {
            itemCount: items.length,
            inside: items.every((rect) => rect.left >= title.left - 1 && rect.right <= title.right + 1),
            pageOverflow: document.documentElement.scrollWidth - window.innerWidth,
          };
        });
        expect(layout.itemCount, `${width}px ${lang} shows both badges and labels`).toBe(4);
        expect(layout.inside, `${width}px ${lang} legend stays inside its heading`).toBe(true);
        expect(layout.pageOverflow, `${width}px ${lang} has no horizontal overflow`).toBeLessThanOrEqual(0);
      }
    }
  });

  test("Daily Summary bars reveal once and reduced motion shows them immediately", async ({ page }) => {
    // Since 2026-12-15 the digest sits in the desktop side column, inside the
    // first viewport, so it reveals on load there. The phone layout folds it
    // below the Top 3, which keeps the "idle until scrolled into view" path
    // observable.
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/");
    const digest = page.locator("[data-daily-summary]");
    const firstFill = digest.locator(".spark .fill").first();

    await expect(digest).toHaveAttribute("data-chart-state", "idle");
    await expect.poll(async () => firstFill.evaluate((element) => (
      Number(getComputedStyle(element).opacity)
    ))).toBeLessThan(0.5);

    await digest.evaluate((element) => element.scrollIntoView({ block: "center" }));
    await expect(digest).toHaveAttribute("data-chart-state", "visible");
    await expect.poll(async () => firstFill.evaluate((element) => (
      Number(getComputedStyle(element).opacity)
    ))).toBeGreaterThan(0.95);
    await expect(firstFill).toHaveCSS("animation-name", "digest-bar-rise");
    const boardPulseIterations = await digest.locator(".ticker-panel .panel-title .panel-sub")
      .evaluate((element) => getComputedStyle(element, "::before").animationIterationCount);
    expect(boardPulseIterations, "the static top-stories snapshot does not blink forever").toBe("1");

    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.reload();
    const reducedDigest = page.locator("[data-daily-summary]");
    const reducedFill = reducedDigest.locator(".spark .fill").first();
    await expect(reducedDigest).toHaveAttribute("data-chart-state", "visible");
    await expect.poll(async () => reducedFill.evaluate((element) => {
      const styles = getComputedStyle(element);
      return {
        animationName: styles.animationName,
        transform: styles.transform,
        opacity: Number(styles.opacity),
      };
    })).toEqual({
      animationName: "none",
      transform: "none",
      opacity: 1,
    });
  });

  // Top-3 picture cards (2026-12-15): each card's photo or category cover
  // fills the whole panel behind a scrim, the three cards share one size, the
  // source is plain text, and a click anywhere on the card opens the entry.
  test("top-3 cards are equal picture panels that open the entry anywhere", async ({ page }) => {
    for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
      await page.setViewportSize(viewport);
      await page.goto("/");
      await expect(page.locator(".top-rank .source-disclosure")).toHaveCount(0);
      await expect(page.locator(".top-rank-item a")).toHaveCount(3);
      const items = page.locator(".top-rank-item");
      await expect(items).toHaveCount(3);
      const geometry = [];
      for (let index = 0; index < 3; index += 1) {
        const item = items.nth(index);
        geometry.push(await item.evaluate((card) => {
          card.scrollIntoView({ block: "center", behavior: "instant" });
          const cardRect = card.getBoundingClientRect();
          const bg = card.querySelector<HTMLElement>(".rank-bg");
          const bgRect = bg?.getBoundingClientRect();
          const meta = card.querySelector<HTMLElement>(".rank-meta")!.getBoundingClientRect();
          const hit = (x: number, y: number) =>
            !!document.elementFromPoint(x, y)?.closest(".top-rank-item .rank-content-link");
          return {
            width: cardRect.width,
            height: cardRect.height,
            bgCovers: !!bgRect
              && Math.abs(bgRect.left - cardRect.left) <= 1.5
              && Math.abs(bgRect.top - cardRect.top) <= 1.5
              && Math.abs(bgRect.right - cardRect.right) <= 1.5
              && Math.abs(bgRect.bottom - cardRect.bottom) <= 1.5,
            bgPosition: bg ? getComputedStyle(bg).position : "",
            metaOpensEntry: hit(meta.left + meta.width / 2, meta.top + meta.height / 2),
            cornerOpensEntry: hit(cardRect.right - 12, cardRect.top + 12),
            titleSize: parseFloat(getComputedStyle(card.querySelector(".rank-title")!).fontSize),
          };
        }));
      }
      for (const [index, card] of geometry.entries()) {
        const label = `${viewport.width}px card ${index + 1}`;
        expect(card.bgPosition, `${label}: media is a background layer`).toBe("absolute");
        expect(card.bgCovers, `${label}: media fills the whole card`).toBe(true);
        expect(card.metaOpensEntry, `${label}: source/time row opens the entry`).toBe(true);
        expect(card.cornerOpensEntry, `${label}: picture area opens the entry`).toBe(true);
        expect(card.titleSize, `${label}: title is set large`).toBeGreaterThanOrEqual(16);
        expect(Math.abs(card.width - geometry[0]!.width), `${label}: same width as card 1`).toBeLessThanOrEqual(1);
        if (viewport.width >= 721) {
          expect(Math.abs(card.height - geometry[0]!.height), `${label}: same height as card 1`).toBeLessThanOrEqual(1);
        }
      }
    }
  });

  // Phone grouping (2026-12-16, user report on a 390px device):
  //  - the lead panel is one plain surface: the cover pattern (lines every
  //    third of the height / every 14px) is off, so no rule crosses the text;
  //  - Top 3 cards are as tall as their text (3-line clamp kept; roomier
  //    insets since 2026-12-26);
  //  - each timeline article (media + summary + source/share row) is one
  //    surface, separated from the next one by page background.
  test("phone lead, Top 3 and timeline cards read as compact single surfaces", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/");
    const leadPattern = await page.locator("article.featured.hd-lead .featured-body").evaluate(
      (body) => getComputedStyle(body, "::before").display,
    );
    expect(leadPattern, "lead panel draws no cover-pattern lines on a phone").toBe("none");

    const rank = await page.locator(".top-rank-item").evaluateAll((items) => items.map((item) => {
      const card = item.getBoundingClientRect();
      const title = item.querySelector<HTMLElement>(".rank-title")!;
      const lineHeight = parseFloat(getComputedStyle(title).lineHeight);
      return {
        height: card.height,
        titleLines: Math.round(title.getBoundingClientRect().height / lineHeight),
      };
    }));
    expect(rank).toHaveLength(3);
    for (const [index, card] of rank.entries()) {
      // 2026-12-26 (site-owner report: "the text is too strong, the card has
      // no room"): the card is as tall as its text plus fixed insets, no
      // taller. borders 2 + padding 26 + title lines x 24 + gaps/summary/meta
      // ~53: 2 lines ~129px, 3 lines ~153px; a 1-line title sits on the 129px
      // floor. The lower bound and the shared rhythm are asserted in
      // mobile-card-balance.spec.ts.
      const budget = Math.max(130, 82 + card.titleLines * 24);
      expect(card.height, `Top 3 card ${index + 1} is no taller than its ${card.titleLines} title lines need`)
        .toBeLessThanOrEqual(budget);
    }

    const cards = page.locator('article.card.hd-card:not([data-catvis="muted"])');
    await expect(cards.first()).toBeVisible();
    const surfaces = await cards.evaluateAll((nodes) => nodes.slice(0, 2).map((node) => {
      const rect = node.getBoundingClientRect();
      const foot = node.querySelector<HTMLElement>(".hd-foot")!.getBoundingClientRect();
      return {
        top: rect.top,
        bottom: rect.bottom,
        footBottom: foot.bottom,
        background: getComputedStyle(node).backgroundColor,
        rule: parseFloat(getComputedStyle(node).borderBottomWidth),
        ruleColor: getComputedStyle(node).borderBottomColor,
        pageBackground: getComputedStyle(document.body).backgroundColor,
      };
    }));
    expect(surfaces).toHaveLength(2);
    // 2026-12-27 (site-owner decision, list row "F"): a timeline article is a
    // row without a plate, and what separates two articles is a 1px line in a
    // colour that differs from the page (a filled card and 10px of page
    // background before).
    for (const [index, surface] of surfaces.entries()) {
      expect(surface.background, `timeline row ${index + 1} has no plate`).toBe("rgba(0, 0, 0, 0)");
      expect(surface.rule, `timeline row ${index + 1} ends with a 1px line`).toBe(1);
      expect(surface.ruleColor, `timeline row ${index + 1} line is drawn`).not.toBe("rgba(0, 0, 0, 0)");
      expect(surface.ruleColor, `timeline row ${index + 1} line differs from the page`).not.toBe(surface.pageBackground);
      expect(surface.footBottom, `timeline row ${index + 1} source/share row sits inside the row`)
        .toBeLessThanOrEqual(surface.bottom + 0.5);
    }
    expect(surfaces[1]!.top - surfaces[0]!.bottom, "the next article starts under the line, not over it").toBeGreaterThanOrEqual(0);
  });

  test("featured hero and top-3 are not low-signal release builds", async ({ page }) => {
    await page.goto("/");
    // A nightly / pre-release / RC / staging / per-commit CI build must never
    // occupy the Featured hero or Top-3 decision slots, so a fast-releasing
    // source (e.g. Zed nightly) cannot dominate the prominent area.
    const lowSignal = /nightly|collab-(?:staging|production)|[-_.](?:pre|rc|alpha|beta)\d*\b|\(#\d+\)\s*$/i;

    const featuredTitle = (await page.locator(".featured .featured-title").first().innerText()).trim();
    expect(featuredTitle.length, "featured hero has a title").toBeGreaterThan(0);
    expect(lowSignal.test(featuredTitle), `featured was low-signal: ${featuredTitle}`).toBe(false);

    const topTitles = await page.locator(".top-rank-list .top-rank-item .rank-title").allInnerTexts();
    expect(topTitles.length, "top-3 list rendered").toBeGreaterThan(0);
    for (const t of topTitles) {
      expect(lowSignal.test(t.trim()), `top-3 entry was low-signal: ${t.trim()}`).toBe(false);
    }
  });

  test("dynamic home motion stays responsive and honors reduced motion", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto("/");

    // Since 2026-12-15 the motion is banner-wide (.banner-flow), replacing the
    // Routing diagram tile: packets run along lanes across the whole banner.
    const flow = page.locator("section.banner > .banner-flow");
    const packetAnimation = () =>
      page.locator(".banner-flow .flow-lane").first().evaluate((el) => getComputedStyle(el, "::after").animationName);
    await expect(flow).toHaveCount(1);
    const flowBox = await flow.boundingBox();
    const bannerBox = await page.locator("section.banner").boundingBox();
    expect(flowBox, "banner motion has a desktop box").not.toBeNull();
    expect(Math.abs(flowBox!.height - bannerBox!.height), "banner motion covers the whole banner").toBeLessThanOrEqual(1);
    await expect.poll(packetAnimation).toBe("flow-packet");
    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth))
      .toBe(true);
    await expect(page.locator("[data-reveal].is-visible").first()).toBeVisible({ timeout: 5000 });

    await page.setViewportSize({ width: 390, height: 844 });
    await page.reload();
    // The banner motion is an absolute overlay, so it costs no first-view
    // height on mobile (the first-decision check below still holds it).
    await expect
      .poll(() => flow.evaluate((el) => getComputedStyle(el).position), {
        message: "banner motion stays out of the mobile layout flow",
      })
      .toBe("absolute");
    const firstArticle = page.locator("article.featured").first();
    await expectMobileFirstDecisionNearViewport(page);
    const firstArticleBox = await firstArticle.boundingBox();
    expect(firstArticleBox, "first article visible on mobile").not.toBeNull();
    expect(Math.round(firstArticleBox!.y), "mobile first article remains near the first viewport").toBeLessThanOrEqual(
      MOBILE_FIRST_DECISION_MAX_Y,
    );
    const mobileTargets = await page.locator(".banner-cta, .tb-ctrl, .tb-slide.is-active").evaluateAll((elements) =>
      elements.map((element) => {
        const rect = element.getBoundingClientRect();
        return { width: rect.width, height: rect.height };
      }),
    );
    expect(mobileTargets.length, "mobile hero and ticker expose actionable controls").toBeGreaterThan(0);
    for (const target of mobileTargets) {
      expect(target.width).toBeGreaterThanOrEqual(44);
      expect(target.height).toBeGreaterThanOrEqual(44);
    }
    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth))
      .toBe(true);

    await page.setViewportSize({ width: 768, height: 900 });
    await page.reload();
    const tabletTickerTargets = await page.locator(".tb-ctrl, .tb-slide.is-active").evaluateAll((elements) =>
      elements.map((element) => {
        const rect = element.getBoundingClientRect();
        return { width: rect.width, height: rect.height };
      }),
    );
    expect(tabletTickerTargets.length, "tablet ticker exposes actionable controls").toBeGreaterThan(0);
    for (const target of tabletTickerTargets) {
      expect(target.width).toBeGreaterThanOrEqual(44);
      expect(target.height).toBeGreaterThanOrEqual(44);
    }
    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth))
      .toBe(true);

    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.reload();
    await expect(page.locator("[data-reveal]").first()).toBeVisible();
    // Reduced motion: packets stop at their resting points (still composition).
    await expect.poll(packetAnimation).toBe("none");
    expect(
      await page.locator(".banner-flow .flow-lane").first().evaluate((el) => getComputedStyle(el, "::after").transform),
      "reduced-motion packets rest at a fixed point on their lane",
    ).not.toBe("none");
    if ((await page.locator(".tb-live-dot").count()) > 0) {
      await expect
        .poll(() => page.locator(".tb-live-dot").evaluate((el) => getComputedStyle(el).animationName))
        .toBe("none");
    }
    if ((await page.locator(".ticker-track").count()) > 0) {
      await expect
        .poll(() => page.locator(".ticker-track").first().evaluate((el) => getComputedStyle(el).animationName))
        .toBe("none");
    }
  });

  test("first internal article link opens detail page", async ({ page }) => {
    await page.goto("/");

    const firstEntryLink = page.locator(TIMELINE_ENTRY_LINK_SELECTOR).first();
    await expect(firstEntryLink).toBeVisible();

    await firstEntryLink.click();
    await expect(page).toHaveURL(/\/e\/.+\/$/);

    await expect(page.locator("article.entry-detail")).toBeVisible();
    await expect(page.locator("h1.ed-title")).toBeVisible();
    const bodyState = await page.locator("article.entry-detail").getAttribute("data-body-state");
    const summaryState = await page.locator("article.entry-detail").getAttribute("data-summary-state");
    expect(bodyState).toMatch(/^(ready|queued|waiting|summary-only)$/);
    expect(summaryState).toMatch(/^(ready|pending)$/);

    // Summary-first (LL-112/LL-125): feed-driven detail pages can validly land
    // in exactly one of three honest states: real prose, summary-only digest,
    // or pending-summary. The test must not assume the first internal article
    // link is already enriched.
    await expect(page.locator("body")).not.toContainText("近日中に AI が生成");
    const prose = page.locator(".ed-body-prose");
    const digest = page.locator(".ed-summary-only");
    const pending = page.locator(".ed-pending-summary");
    const sourceCta = page.locator('a.ed-header-cta[target="_blank"]');
    const shareAction = page.locator('button[data-article-share][data-share-variant="detail"]');
    const disclaimer = page.locator(".ed-disclaim");
    const hasProse = (await prose.count()) > 0;
    const hasDigest = (await digest.count()) > 0;
    const hasPending = (await pending.count()) > 0;
    expect([hasProse, hasDigest, hasPending].filter(Boolean)).toHaveLength(1);
    await expect(sourceCta).toHaveCount(1);
    await expect(sourceCta).toBeVisible();
    await expect(sourceCta.locator(".ed-header-cta-copy > .i18n-ja")).toHaveText("元記事を読む");
    await expect(sourceCta.locator("small")).not.toHaveText("");
    await expect(shareAction).toHaveCount(1);
    await expect(shareAction).toBeVisible();
    await expect(shareAction.locator(".share-label.i18n-ja")).toHaveText("この記事をシェア");
    await expect(
      page.locator(
        ".ed-freshness, .rail-freshness, .rail-cta, .ed-cta-row, .ed-summary-only-link, .ed-tldr-source",
      ),
    ).toHaveCount(0);
    await expect(page.locator('article.entry-detail a[target="_blank"]')).toHaveCount(1);
    const adjacentHrefs = await page.locator(".ed-pn-card").evaluateAll((links) =>
      links.map((link) => link.getAttribute("href")).filter(Boolean),
    );
    const relatedHrefs = await page.locator(".ed-rel-card").evaluateAll((links) =>
      links.map((link) => link.getAttribute("href")).filter(Boolean),
    );
    for (const adjacentHref of adjacentHrefs) {
      expect(
        relatedHrefs,
        "previous/next articles are not repeated in related cards",
      ).not.toContain(adjacentHref);
    }

    if (hasProse) {
      expect(bodyState).toBe("ready");
      expect(summaryState).toBe("ready");
      await expect(prose.first()).toBeVisible();
      await expect(digest).toHaveCount(0);
      await expect(pending).toHaveCount(0);
    } else if (hasDigest) {
      expect(summaryState).toBe("ready");
      await expect(digest.first()).toBeVisible();
      if (bodyState === "queued") {
        await expect(digest.locator(".ed-summary-only-head .i18n-ja")).toHaveText(
          "AI 解説本文を準備中",
        );
        await expect(digest.locator(".ed-summary-only-note .i18n-ja")).toContainText(
          "完了時刻は確約できない",
        );
      } else if (bodyState === "waiting") {
        await expect(digest.locator(".ed-summary-only-head .i18n-ja")).toHaveText(
          "解説本文は生成待ち",
        );
        await expect(digest.locator(".ed-summary-only-note .i18n-ja")).toContainText(
          "現在 AI 要約のみ",
        );
        await expect(digest.locator(".ed-summary-only-note .i18n-ja")).toContainText(
          "完了時刻は確約できない",
        );
      } else {
        expect(bodyState).toBe("summary-only");
        await expect(digest.locator(".ed-summary-only-head .i18n-ja")).toHaveText(
          "本文は元記事で確認",
        );
        await expect(digest.locator(".ed-summary-only-note .i18n-ja")).toContainText(
          "このページには AI 要約のみを収録",
        );
      }
      await expect(prose).toHaveCount(0);
      await expect(pending).toHaveCount(0);
      const digestFooterGeometry = await page.evaluate(() => {
        const note = document.querySelector<HTMLElement>(".ed-summary-only-note");
        const footer = document.querySelector<HTMLElement>(".footer-bar");
        if (!note || !footer) return null;
        const noteRect = note.getBoundingClientRect();
        const footerRect = footer.getBoundingClientRect();
        return {
          footerPosition: getComputedStyle(footer).position,
          overlaps:
            noteRect.bottom > footerRect.top &&
            noteRect.top < footerRect.bottom &&
            footerRect.width > 0 &&
            footerRect.height > 0,
        };
      });
      expect(digestFooterGeometry).not.toBeNull();
      expect(digestFooterGeometry!.footerPosition).toBe("static");
      expect(digestFooterGeometry!.overlaps).toBe(false);
    } else {
      expect(bodyState).toBe("summary-only");
      await expect(pending.first()).toBeVisible();
      await expect(pending.first()).toContainText("Summary pending");
      await expect(prose).toHaveCount(0);
      await expect(digest).toHaveCount(0);
    }

    // Every state carries exactly one disclosure. A pending page has nothing
    // AI-generated on it, so its note says that instead of claiming a summary.
    await expect(disclaimer).toHaveCount(1);
    await expect(disclaimer).toBeVisible();
    if (hasPending) {
      await expect(disclaimer).toHaveAttribute("data-disclosure-state", "summary-pending");
      await expect(disclaimer.locator(".i18n-ja")).toContainText("AI 生成の要約・解説はまだありません");
      await expect(disclaimer.locator(".i18n-en")).toContainText(
        "no AI-generated summary or explainer yet",
      );
      await expect(disclaimer.locator(".i18n-ja")).not.toContainText("正確性");
    } else {
      await expect(disclaimer).toHaveAttribute("data-disclosure-state", "generated");
      await expect(disclaimer.locator(".i18n-ja")).toContainText(/^AI 生成の要約/);
      await expect(disclaimer.locator(".i18n-en")).toContainText(/^AI-generated summary/);
    }
  });

  test("desktop summary-only detail keeps its note clear of the footer", async ({ page }) => {
    const index = JSON.parse(readFileSync("data/index.json", "utf8")) as {
      entries: SummaryFixtureEntry[];
    };
    const bodyFile = readBodyStorageFromDisk() as {
      bodies: Record<string, unknown>;
    };
    const summaryOnlyEntry = index.entries.find(
      (entry) =>
        !bodyFile.bodies[entry.id] &&
        // The /e/{id}/ route must actually exist (content policy: usable
        // summary + hot/warm tier; the gate no longer affects routes).
        isBuiltDetailEntry(entry as never) &&
        Boolean(
          summaryForLangWithFallback(entry, "ja").text ||
            summaryForLangWithFallback(entry, "en").text,
        ),
    );
    expect(summaryOnlyEntry, "live summary-only article fixture").toBeTruthy();

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`/e/${summaryOnlyEntry!.id}/`);
    const note = page.locator(".ed-summary-only-note");
    const footer = page.locator(".footer-bar");
    await expect(note).toBeVisible();
    await note.scrollIntoViewIfNeeded();
    const geometry = await page.evaluate(() => {
      const noteElement = document.querySelector<HTMLElement>(".ed-summary-only-note");
      const footerElement = document.querySelector<HTMLElement>(".footer-bar");
      if (!noteElement || !footerElement) return null;
      const noteRect = noteElement.getBoundingClientRect();
      const footerRect = footerElement.getBoundingClientRect();
      return {
        footerPosition: getComputedStyle(footerElement).position,
        overlaps:
          noteRect.bottom > footerRect.top &&
          noteRect.top < footerRect.bottom &&
          footerRect.width > 0 &&
          footerRect.height > 0,
      };
    });
    expect(geometry).toEqual({ footerPosition: "static", overlaps: false });
  });

  test("article body provenance and supporting copy follow the active language", async ({ page }) => {
    const index = JSON.parse(readFileSync("data/index.json", "utf8")) as {
      entries: Array<{ id: string; title?: string; contentSnippet?: string }>;
    };
    const bodyFile = readBodyStorageFromDisk() as {
      bodies: Record<string, { bodyJa?: string; bodyEn?: string }>;
    };
    // web/src/lib/bodies.ts suppresses a stored body whose entry carries no
    // usable source excerpt, so "has a record in bodies.json" is no longer
    // enough to pick a page that renders prose. On the current corpus this
    // find() returned 2741ff56db66670d, whose contentSnippet is "". Derive the
    // fixture through the same guard the page uses.
    const liveById = new Map(index.entries.map((entry) => [entry.id, entry]));
    const bodyEntryId = Object.entries(bodyFile.bodies).find(([id, body]) => {
      const entry = liveById.get(id);
      if (!entry || !hasMeaningfulSourceSnippet(entry)) return false;
      const jaParagraphs = (body.bodyJa ?? "").split(/\n{2,}/).filter(Boolean);
      const enParagraphs = (body.bodyEn ?? "").split(/\n{2,}/).filter(Boolean);
      return jaParagraphs.length >= 3 && enParagraphs.length >= 3;
    })?.[0];
    expect(bodyEntryId, "live article with bilingual long-form body fixture").toBeTruthy();

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`/e/${bodyEntryId}/`);

    const bodyOrigin = page.locator(".ed-disclaim");
    await expect(bodyOrigin).toBeVisible();
    await expect(bodyOrigin).toHaveAttribute(
      "data-body-source",
      "summary-and-collection-metadata",
    );
    await expect(bodyOrigin.locator(":scope > .i18n-ja")).toContainText(
      "要約と収集メタデータ",
    );
    await expect(page.locator("#toc-list-ja")).toBeVisible();
    await expect(page.locator("#toc-list-en")).toBeHidden();
    await expect(page.locator(".reading-card .rail-title > .i18n-ja")).toBeVisible();
    await expect(page.locator(".ed-pn")).toHaveAccessibleName("同カテゴリの前後の記事");
    await expect(page.locator("#ed-fab .ed-fab-label > .i18n-ja")).toHaveText("ページ上部へ");

    await page.getByRole("button", { name: "英語表示に切り替え" }).click();
    await expect(bodyOrigin.locator(":scope > .i18n-en")).toBeVisible();
    await expect(bodyOrigin.locator(":scope > .i18n-en")).toContainText(
      "summaries and collected metadata",
    );
    await expect(page.locator("#toc-list-ja")).toBeHidden();
    await expect(page.locator("#toc-list-en")).toBeVisible();
    await expect(page.locator(".reading-card .rail-title > .i18n-en")).toContainText(
      "Before reading",
    );
    await page.locator(".ed-meta-details > summary").click();
    await expect(
      page.locator(".ed-meta-strip .k > .i18n-en").filter({ hasText: "Source" }).first(),
    ).toBeVisible();
    await expect(page.locator(".ed-pn")).toHaveAccessibleName(
      "Adjacent articles in this category",
    );
    await expect(page.locator("#ed-fab .ed-fab-label > .i18n-en")).toHaveText("Scroll to top");

    // Scroll-spy: the TOC entry for the second section (or second paragraph
    // in the excerpt fallback) activates when its content is in view.
    const secondTocLink = page.locator("#toc-list-en a[data-toc-target]").nth(1);
    const secondTocKey = await secondTocLink.getAttribute("data-toc-target");
    expect(secondTocKey, "EN TOC exposes a second entry").toBeTruthy();
    await page
      .locator(`.ed-body-prose.i18n-en p[data-toc-key="${secondTocKey}"]`)
      .first()
      .evaluate((element) => {
        const rect = element.getBoundingClientRect();
        window.scrollTo({
          top: window.scrollY + rect.top - window.innerHeight * 0.35,
          behavior: "auto",
        });
      });
    await expect
      .poll(() =>
        page.locator(`#toc-list-en a[data-toc-target="${secondTocKey}"].active`).count(),
      )
      .toBe(1);

    await page.setViewportSize({ width: 390, height: 844 });
    await expect(bodyOrigin).toBeVisible();
    const mobileGeometry = await page.evaluate(() => {
      const rect = document.querySelector(".ed-disclaim")?.getBoundingClientRect();
      return {
        scrollWidth: document.documentElement.scrollWidth,
        innerWidth: window.innerWidth,
        origin: rect ? { left: rect.left, right: rect.right, width: rect.width } : null,
      };
    });
    expect(mobileGeometry.scrollWidth).toBeLessThanOrEqual(mobileGeometry.innerWidth + 1);
    expect(mobileGeometry.origin).not.toBeNull();
    expect(mobileGeometry.origin?.left ?? -1).toBeGreaterThanOrEqual(0);
    expect(mobileGeometry.origin?.right ?? Number.POSITIVE_INFINITY).toBeLessThanOrEqual(
      mobileGeometry.innerWidth + 1,
    );
  });

  test("detail share falls back to copying the title and one URL", async ({ page, context }) => {
    await page.addInitScript(() => {
      Object.defineProperty(navigator, "share", { configurable: true, value: undefined });
    });
    await page.goto("/");
    const firstEntryLink = page.locator(TIMELINE_ENTRY_LINK_SELECTOR).first();
    await expect(firstEntryLink).toBeVisible();
    await firstEntryLink.click();
    await expect(page).toHaveURL(/\/e\/.+\/$/);

    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    const shareAction = page.locator('button[data-article-share][data-share-variant="detail"]');
    await expect(shareAction).toHaveAccessibleName(/^この記事をシェア\s*:\s*\S/);
    const titleJa = (await shareAction.getAttribute("data-share-title-ja"))?.trim() ?? "";
    const titleEn = (await shareAction.getAttribute("data-share-title-en"))?.trim() ?? "";
    const url = (await shareAction.getAttribute("data-share-url"))?.trim() ?? "";
    expect(titleJa).toBeTruthy();
    expect(titleEn).toBeTruthy();
    expect(url).toBe(`https://techdb.studio344.net${new URL(page.url()).pathname}`);
    await expect(page.locator('meta[property="article:modified_time"]')).toHaveCount(0);
    const jsonLd = await page.locator('script[type="application/ld+json"]').allTextContents();
    expect(jsonLd.join("\n")).not.toContain('"dateModified"');
    await expect(page.locator("#article-share-status")).toHaveAttribute("aria-live", "polite");
    await expect(page.locator("#article-share-status")).toHaveAttribute("aria-atomic", "true");
    await shareAction.click();
    await expect
      .poll(() => page.evaluate(() => navigator.clipboard.readText()))
      .toBe(`${titleJa}\n${url}`);
    await expect(page.locator("#article-share-status")).toHaveText("タイトルとURLをコピーしました。");

    await page.locator('.lang-btn[data-lang="en"]').click();
    await expect(page.locator("html")).toHaveAttribute("data-lang", "en");
    await expect(shareAction).toHaveAccessibleName(/^Share this article\s*:\s*\S/);
    await shareAction.click();
    await expect
      .poll(() => page.evaluate(() => navigator.clipboard.readText()))
      .toBe(`${titleEn}\n${url.replace("/e/", "/en/e/")}`);
    await expect(page.locator("#article-share-status")).toHaveText("Title and URL copied.");
  });

  test("wide screens fill the article reading column from its gutter", async ({ page }) => {
    const index = JSON.parse(readFileSync("data/index.json", "utf8")) as {
      entries: Array<{ id: string; title?: string; contentSnippet?: string }>;
    };
    const bodyFile = readBodyStorageFromDisk() as {
      bodies: Record<string, { bodyJa?: string; bodyEn?: string }>;
    };
    // Same render-guard derivation as the provenance test above: the previous
    // pick on this corpus was d089c4387b7e1eb4, contentSnippet "".
    const liveById = new Map(index.entries.map((entry) => [entry.id, entry]));
    const bodyEntryId = Object.entries(bodyFile.bodies).find(([id, body]) => {
      const entry = liveById.get(id);
      if (!entry || !hasMeaningfulSourceSnippet(entry)) return false;
      const jaParagraphs = (body.bodyJa ?? "").split(/\n{2,}/).filter(Boolean);
      return jaParagraphs.length >= 4;
    })?.[0];
    expect(bodyEntryId, "live article with a long-form JA body fixture").toBeTruthy();

    for (const width of [2000, 1680, 1440]) {
      await page.setViewportSize({ width, height: 1000 });
      await page.goto(`/e/${bodyEntryId}/`);

      // 項目: derived section headings (概要 / 詳細 / 背景 / 今後の展望) were
      // retired in the site audit because they rarely matched the paragraph
      // they labelled, so a long JA body renders as one unheaded prose column
      // and the TOC falls back to paragraph anchors.
      const headings = page.locator(".ed-body-prose.i18n-ja h2.ed-sec-h");
      expect(await headings.count(), `width ${width}: no derived section headings`).toBe(0);
      const tocLabels = await page.locator("#toc-list-ja .toc-label").allTextContents();
      expect(tocLabels.length, `width ${width}: paragraph TOC entries`).toBeGreaterThanOrEqual(3);
      for (const label of tocLabels) expect(label.trim().length).toBeGreaterThan(0);

      // Full-panel prose: the reading column has no fixed measure; it fills the
      // .ed-body content box.
      const geometry = await page.evaluate(() => {
        const bodyEl = document.querySelector(".ed-body");
        const para = document.querySelector(".ed-body-prose.i18n-ja p");
        const head = document.querySelector(".ed-head");
        const tldr = document.querySelector<HTMLElement>(".ed-tldr");
        if (!bodyEl || !para || !head) return null;
        const bodyRect = bodyEl.getBoundingClientRect();
        const innerLeft = bodyRect.left + Number.parseFloat(getComputedStyle(bodyEl).paddingLeft);
        const headRect = head.getBoundingClientRect();
        const headContentLeft = headRect.left + Number.parseFloat(getComputedStyle(head).paddingLeft);
        const paraRect = para.getBoundingClientRect();
        return {
          leftGap: paraRect.left - innerLeft,
          headContentLeft,
          tldrLeft: tldr && tldr.getClientRects().length > 0 ? tldr.getBoundingClientRect().left : null,
          paraLeft: paraRect.left,
          paraWidth: paraRect.width,
          overflow: document.documentElement.scrollWidth - window.innerWidth,
        };
      });
      const g = requirePresent(geometry, `width ${width}: body geometry is unavailable`);
      expect(Math.abs(g.leftGap), `width ${width}: prose starts at the body gutter`).toBeLessThanOrEqual(1);
      // The byline and the summary are one column beside the picture.
      if (g.tldrLeft !== null) {
        expect(
          Math.abs(g.headContentLeft - g.tldrLeft),
          `width ${width}: the summary shares the byline's left edge`,
        ).toBeLessThanOrEqual(1);
      }
      expect(g.paraWidth, `width ${width}: prose keeps a real measure`).toBeGreaterThan(400);
      expect(g.overflow).toBeLessThanOrEqual(0);
    }
  });

  test("mobile detail gives the original article a clear full-width action", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/");
    const detailHref = await page.locator(TIMELINE_ENTRY_LINK_SELECTOR).first().getAttribute("href");
    expect(detailHref, "home should link to at least one detail page").toBeTruthy();

    for (const width of [390, 621, 720]) {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
      await page.goto(detailHref!);

      const actionStrip = page.locator(".ed-action-strip");
      const sourceCta = actionStrip.locator(".ed-header-cta");
      const copyAction = actionStrip.locator('[data-article-share][data-share-variant="detail"]');
      await expect(actionStrip).toBeVisible();
      await expect(sourceCta).toHaveCount(1);
      await expect(copyAction).toHaveCount(1);
      await expect(sourceCta.locator("small")).toHaveText(/^[a-z0-9.-]+(?::\d+)?$/i);

      const geometry = await page.evaluate(() => {
        const stripEl = document.querySelector(".ed-action-strip");
        const sourceEl = document.querySelector<HTMLElement>(".ed-header-cta");
        const copyEl = document.querySelector('[data-article-share][data-share-variant="detail"]');
        const strip = stripEl?.getBoundingClientRect();
        const source = sourceEl?.getBoundingClientRect();
        const copy = copyEl?.getBoundingClientRect();
        if (!strip || !source || !copy || !sourceEl) return null;
        return {
          stripWidth: strip.width,
          stripLeft: strip.left,
          stripRight: strip.right,
          sourceWidth: source.width,
          sourceHeight: source.height,
          sourceLeft: source.left,
          sourceRight: source.right,
          sourceRadius: Number.parseFloat(
            getComputedStyle(sourceEl).borderTopLeftRadius,
          ),
          copyWidth: copy.width,
          copyHeight: copy.height,
          copyLeft: copy.left,
          copyRight: copy.right,
          viewportWidth: window.innerWidth,
          overflow: document.documentElement.scrollWidth - window.innerWidth,
        };
      });
      const requiredGeometry = requirePresent(
        geometry,
        `width ${width}: detail action geometry is unavailable`,
      );
      // Both actions fill the content column and stay inset from the
      // viewport edges — a full-bleed square CTA next to the inset copy
      // button reads as a broken band (regression guard).
      expect(requiredGeometry.sourceWidth).toBeGreaterThanOrEqual(requiredGeometry.stripWidth - 1);
      expect(requiredGeometry.copyWidth).toBeGreaterThanOrEqual(requiredGeometry.stripWidth - 1);
      expect(Math.abs(requiredGeometry.copyLeft - requiredGeometry.sourceLeft)).toBeLessThanOrEqual(1);
      expect(Math.abs(requiredGeometry.copyRight - requiredGeometry.sourceRight)).toBeLessThanOrEqual(1);
      expect(requiredGeometry.sourceLeft).toBeGreaterThanOrEqual(12);
      expect(requiredGeometry.sourceRight).toBeLessThanOrEqual(requiredGeometry.viewportWidth - 12);
      expect(requiredGeometry.sourceRadius).toBeGreaterThanOrEqual(6);
      expect(requiredGeometry.sourceHeight).toBeGreaterThanOrEqual(52);
      expect(requiredGeometry.copyHeight).toBeGreaterThanOrEqual(52);
      expect(requiredGeometry.overflow).toBeLessThanOrEqual(0);
      await expect(page.locator(".ed-freshness, .rail-freshness")).toHaveCount(0);

      if (width === 390) {
        await page.evaluate(() => window.scrollTo({
          top: document.documentElement.scrollHeight,
          behavior: "instant",
        }));
        const backToTop = page.locator("#ed-fab");
        await expect(backToTop).toHaveAttribute("href", "#");
        await expect(backToTop).toBeVisible();
        const fabGeometry = await page.evaluate(() => {
          const action = document.querySelector<HTMLElement>("#ed-fab");
          const tabbar = document.querySelector<HTMLElement>(".mobile-tabbar");
          if (!action || !tabbar) return null;
          const actionRect = action.getBoundingClientRect();
          const tabbarRect = tabbar.getBoundingClientRect();
          const hit = document.elementFromPoint(
            actionRect.left + actionRect.width / 2,
            actionRect.top + actionRect.height / 2,
          );
          return {
            position: getComputedStyle(action).position,
            inMain: document.querySelector(".entry-main")?.contains(action),
            action: {
              top: actionRect.top,
              right: actionRect.right,
              bottom: actionRect.bottom,
              left: actionRect.left,
              width: actionRect.width,
              height: actionRect.height,
            },
            tabbarTop: tabbarRect.top,
            hitIsAction: hit === action || action.contains(hit),
          };
        });
        expect(fabGeometry).not.toBeNull();
        expect(fabGeometry!.position).toBe("fixed");
        expect(fabGeometry!.inMain).toBe(true);
        expect(fabGeometry!.action.width).toBeGreaterThanOrEqual(44);
        expect(fabGeometry!.action.height).toBeGreaterThanOrEqual(44);
        expect(fabGeometry!.action.bottom).toBeLessThanOrEqual(
          fabGeometry!.tabbarTop - 8,
        );
        expect(fabGeometry!.hitIsAction).toBe(true);
      }
    }
  });

  test("pending detail keeps the source action available without collection freshness", async ({ page }) => {
    await page.goto("/");
    // Pending cards live mostly in default-muted lanes (cline); opt in so the
    // pending-card contract stays exercised under the category filter.
    await enableMutedTimelineCategories(page);
    const pendingCards = page.locator("article.card").filter({ has: page.locator(".summary-state") });
    const pendingCount = await pendingCards.count();
    if (pendingCount === 0) {
      expect(pendingCount, "fully summarized homepage data is a valid state").toBe(0);
      return;
    }

    const pendingCard = pendingCards.first();
    await expect(pendingCard, "pending homepage cards must still render as a valid state").toBeVisible();
    const cardExcerpt = pendingCard.locator("[data-source-excerpt]");
    const cardExcerptText = (await cardExcerpt.count()) > 0
      ? (await cardExcerpt.locator("blockquote").textContent())?.trim() ?? ""
      : "";
    if (cardExcerptText) {
      await expect(cardExcerpt).toHaveAttribute("data-excerpt-scope", "source");
      await expect(cardExcerpt).toContainText("AI 要約ではありません");
    }
    // Regression (2026-12-25): a summary-pending card used to open the
    // original source in a new tab, so "some cards leave the site". Every
    // card now lands on its in-site page; the pending page is noindex, shows
    // the pending state, carries no ad slot, and keeps the source one
    // explicit click away.
    const entryId = requirePresent(
      await pendingCard.getAttribute("data-entry-id"),
      "pending card exposes its entry id",
    );
    const titleLink = pendingCard.locator("h3.title > a").first();
    await expect(titleLink).toHaveAttribute("href", `/e/${entryId}/`);
    await expect(titleLink).not.toHaveAttribute("target", /.*/);
    await expect(titleLink.locator("[data-external-link-hint]")).toHaveCount(0);
    await expect(pendingCard).toHaveAttribute("data-detail-destination", "internal");

    const response = await page.goto(`/e/${entryId}/`);
    expect(response?.status(), "pending entry has a built detail route").toBe(200);
    await expect(page.locator('meta[name="robots"]')).toHaveAttribute("content", "noindex, follow");
    await expect(page.locator("article.entry-detail")).toBeVisible();
    await expect(page.locator(".ed-pending-summary")).toBeVisible();
    await expect(page.locator(".ed-disclaim")).toHaveAttribute(
      "data-disclosure-state",
      "summary-pending",
    );
    await expect(page.locator("[data-ad-placement]")).toHaveCount(0);
    const sourceCta = page.locator(`article.entry-detail a[rel="noopener noreferrer nofollow"][target="_blank"]`).first();
    await expect(sourceCta, "the source stays one explicit click away").toBeVisible();
    await expect(sourceCta).toHaveAttribute("href", /^https?:\/\//);
  });

  test("no home card, lead or Top 3 title leaves the site", async ({ page }) => {
    await page.goto("/");
    await enableMutedTimelineCategories(page);
    const mainLinks = page.locator(
      "main article.card h3.title > a, article.featured .featured-title a, .top-rank-item a.rank-content-link",
    );
    const targets = await mainLinks.evaluateAll((links) =>
      links.map((link) => ({
        href: link.getAttribute("href") ?? "",
        target: link.getAttribute("target"),
      })),
    );
    expect(targets.length).toBeGreaterThan(0);
    const leaving = targets.filter((link) => !link.href.startsWith("/e/") || link.target !== null);
    expect(leaving, "card, lead and Top 3 titles all open an in-site /e/ page").toEqual([]);
  });

  test("timeline category filter mutes noisy lanes by default and persists reader opt-in", async ({ page }) => {
    await page.goto("/");
    const scope = page.locator("[data-category-filter-scope]");
    await expect(scope).toHaveCount(1);

    // Both filtered surfaces must sit INSIDE the scope: the timeline cards and
    // the Daily Summary board. The board's hiding rule is a descendant
    // selector on [data-category-filter-scope] (portal.css) and its rows are
    // collected with scope.querySelectorAll, so moving either block out of the
    // scope would silently stop the board from following the filter. The
    // dedicated board test below skips whenever the committed data snapshot
    // has no entries for the board's base day, so this structural assertion is
    // what actually holds the invariant in CI.
    await expect(scope.locator("[data-daily-summary]")).toHaveCount(1);
    await expect(scope.locator("#timeline")).toHaveCount(1);

    const clineCards = scope.locator('article.card[data-category="cline"]');
    const clineCardCount = await clineCards.count();

    const filter = page.locator("[data-category-filter]");
    await expect(filter).toBeVisible();
    const clineChip = filter.locator('[data-category-toggle="cline"]');
    const claudeChip = filter.locator('[data-category-toggle="claude"]');

    // Default: cline is greyed out and its cards are hidden; normal lanes are on.
    await expect(clineChip).toHaveAttribute("aria-pressed", "false");
    await expect(clineChip).toHaveAttribute("data-state", "muted");
    await expect(claudeChip).toHaveAttribute("aria-pressed", "true");
    if (clineCardCount > 0) {
      await expect(clineCards.first()).toBeHidden();
      await expect(filter.locator("[data-category-filter-note]")).toBeVisible();
    }

    // Opting in re-shows the lane and survives a reload (localStorage).
    await clineChip.click();
    await expect(clineChip).toHaveAttribute("aria-pressed", "true");
    if (clineCardCount > 0) {
      await expect(clineCards.first()).toBeVisible();
    }
    await page.reload({ waitUntil: "domcontentloaded" });
    await expect(
      page.locator('[data-category-filter] [data-category-toggle="cline"]'),
    ).toHaveAttribute("aria-pressed", "true");
    if (clineCardCount > 0) {
      await expect(
        page.locator('[data-category-filter-scope] article.card[data-category="cline"]').first(),
      ).toBeVisible();
    }

    // Toggling back restores the default and the mobile layout stays intact.
    await page.locator('[data-category-filter] [data-category-toggle="cline"]').click();
    await expect(
      page.locator('[data-category-filter] [data-category-toggle="cline"]'),
    ).toHaveAttribute("aria-pressed", "false");
    await page.setViewportSize({ width: 390, height: 844 });
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    ).toBe(true);
  });

  test("Daily Summary top stories follow the category filter", async ({ page }) => {
    await page.goto("/");
    const board = page.locator(".ticker-panel .board");
    if ((await board.count()) === 0) test.skip(true, "no board on this data snapshot");

    const rows = board.locator("li[data-board-row]");
    const mutedRows = board.locator('li[data-board-row][data-catvis="muted"]');
    const visibleRows = board.locator('li[data-board-row][data-catvis="visible"]');
    expect(await rows.count(), "board rows carry filter state").toBeGreaterThan(0);

    // Every rendered row is stamped with its lane, and default-muted lanes are
    // hidden without JavaScript having to run.
    const laneStates = await rows.evaluateAll((elements) =>
      elements.map((element) => ({
        category: element.getAttribute("data-category") ?? "",
        catvis: element.getAttribute("data-catvis") ?? "",
        visible: element.getBoundingClientRect().height > 0,
      })),
    );
    for (const row of laneStates) {
      expect(row.category, "board row exposes its category").not.toBe("");
      expect(["muted", "visible"]).toContain(row.catvis);
      expect(row.visible, `row ${row.category} visibility matches ${row.catvis}`).toBe(
        row.catvis === "visible",
      );
    }
    for (const muted of DEFAULT_MUTED_CATEGORIES) {
      expect(
        laneStates.some((row) => row.category === muted && row.catvis === "visible"),
        `default-muted lane ${muted} must not appear in the visible board`,
      ).toBe(false);
    }

    // The "N items" label counts what is actually shown, and the visible rows
    // renumber contiguously (01, 02, 03 ...) despite the hidden ones.
    const visibleCount = await visibleRows.count();
    await expect(page.locator(".ticker-panel [data-board-count]").first()).toHaveText(
      String(visibleCount),
    );
    // Numbering is counter-driven and only visible rows increment it, so the
    // shown list always reads 01, 02, 03 ... with no gaps where a muted row sat.
    const numbering = await rows.evaluateAll((elements) =>
      elements.map((element) => ({
        catvis: element.getAttribute("data-catvis") ?? "",
        increment: getComputedStyle(element).counterIncrement,
        marker: getComputedStyle(
          element.querySelector(".b-num") as Element,
          "::before",
        ).content,
      })),
    );
    for (const row of numbering) {
      if (row.catvis === "muted") {
        expect(row.increment, "muted rows do not consume a number").toBe("none");
      } else {
        expect(row.increment, "visible rows advance the counter").toContain("board");
        expect(row.marker, "row number comes from the counter").toContain("counter(board");
      }
    }

    // Opting a muted lane back in reveals its board rows and updates the count.
    const hiddenCount = await mutedRows.count();
    if (hiddenCount > 0) {
      const lane = (await mutedRows.first().getAttribute("data-category")) ?? "";
      await page.locator(`[data-category-filter] [data-category-toggle="${lane}"]`).click();
      await expect(board.locator(`li[data-board-row][data-category="${lane}"]`).first()).toBeVisible();
      await expect
        .poll(() => page.locator('.ticker-panel li[data-board-row][data-catvis="visible"]').count())
        .toBeGreaterThan(visibleCount);
      await expect(page.locator(".ticker-panel [data-board-count]").first()).toHaveText(
        String(await visibleRows.count()),
      );
    }
  });

  test("side-column top stories open one row at a time in place without shifting rows", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/");
    const board = page.locator(".ticker-panel .board");
    if ((await board.count()) === 0) test.skip(true, "no board on this data snapshot");
    await expect(board).toHaveAttribute("data-board-expand", "");

    const rows = board.locator('li[data-board-row][data-catvis="visible"]');
    const rowCount = await rows.count();
    if (rowCount < 3) test.skip(true, "needs at least three visible board rows");
    const faces = rows.locator("[data-board-face]");

    // The pointer steps below use raw viewport coordinates (page.mouse.move
    // does not scroll), so the board is centred first. Unscrolled, the third
    // row sits about 50px above the 900px fold once the second row is open
    // (measured 2026-12-26: y=843), and a longer title or a different font
    // pushes it below the fold, where the pointer hits nothing.
    await board.evaluate((element) => element.scrollIntoView({ block: "center", behavior: "instant" }));

    // Closed: the link row is replaced by a one-line title button.
    await expect(rows.first().locator("a.b-row")).toBeHidden();
    await expect(faces.first()).toHaveAttribute("aria-expanded", "false");
    const titleLines = await faces.first().locator(".b-face-title:visible").evaluate((title) => {
      const style = getComputedStyle(title);
      return Math.round(title.getBoundingClientRect().height / parseFloat(style.lineHeight));
    });
    expect(titleLines, "closed rows show a single title line").toBe(1);
    await expect(rows.first().locator("[data-board-detail]")).toBeHidden();

    // The pointer steps below use viewport coordinates, and a point at or past
    // the bottom edge hovers nothing. Where the board sits depends on the data
    // snapshot and the platform fonts (on the Linux CI runner the third row
    // ended up at the bottom edge), so centre the first three rows first.
    await rows.nth(1).evaluate((row) => row.scrollIntoView({ block: "center" }));
    for (const index of [0, 1, 2]) await expect(faces.nth(index)).toBeInViewport({ ratio: 1 });

    // Hover opens the row in place: full title, summary, source and the link.
    const second = rows.nth(1);
    await faces.nth(1).hover();
    await expect(second).toHaveAttribute("data-board-open", "");
    await expect(faces.nth(1)).toHaveAttribute("aria-expanded", "true");
    const detail = second.locator("[data-board-detail]");
    await expect(detail).toBeVisible();
    await expect(detail.locator(".b-detail-title:visible")).toHaveCount(1);
    await expect(detail.locator(".b-detail-src")).toBeVisible();
    const openLink = detail.locator("a.b-open");
    await expect(openLink).toBeVisible();
    await expect(board.locator("li[data-board-open]")).toHaveCount(1);

    // Moving onto the link inside the expanded area keeps the row open.
    await openLink.hover();
    await expect(second).toHaveAttribute("data-board-open", "");

    // Moving down into the next row: the previous row closes, the next opens,
    // and the pointer is still inside the row it opened (equal open heights).
    const third = rows.nth(2);
    const thirdFace = await faces.nth(2).boundingBox();
    const point = { x: thirdFace!.x + 20, y: thirdFace!.y + 4 };
    expect(point.y, "the next row is inside the viewport, so the pointer can reach it").toBeLessThan(
      page.viewportSize()!.height,
    );
    await page.mouse.move(point.x, point.y);
    await expect(third).toHaveAttribute("data-board-open", "");
    await expect(board.locator("li[data-board-open]")).toHaveCount(1);
    const thirdBox = await third.boundingBox();
    expect(point.y, "pointer stays inside the newly opened row").toBeGreaterThanOrEqual(thirdBox!.y);
    expect(point.y).toBeLessThanOrEqual(thirdBox!.y + thirdBox!.height);
    // Settle: a further small move must not hand the hover to another row.
    await page.mouse.move(point.x + 2, point.y + 1);
    await expect(third).toHaveAttribute("data-board-open", "");

    // Leaving the board closes it.
    await page.mouse.move(5, 5);
    await expect(board.locator("li[data-board-open]")).toHaveCount(0);

    // Keyboard: Enter toggles, Escape closes and keeps focus on the row.
    await faces.first().focus();
    await page.keyboard.press("Enter");
    await expect(faces.first()).toHaveAttribute("aria-expanded", "true");
    await page.keyboard.press("Tab");
    await expect(rows.first().locator("a.b-open")).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(faces.first()).toHaveAttribute("aria-expanded", "false");
    await expect(faces.first()).toBeFocused();

    // Outside the side column (folded layout) the plain link rows are kept.
    await page.setViewportSize({ width: 1024, height: 900 });
    await expect(board).not.toHaveAttribute("data-board-expand", "");
    await expect(rows.first().locator("a.b-row")).toBeVisible();
    await expect(faces.first()).toBeHidden();
  });

  test("side-column top stories toggle by tap on touch devices", async ({ browser }) => {
    const context = await browser.newContext({
      viewport: { width: 1280, height: 900 },
      hasTouch: true,
    });
    await serveExternalImagesLocally(context);
    const page = await context.newPage();
    try {
      await page.goto("/");
      const board = page.locator(".ticker-panel .board");
      if ((await board.count()) === 0) test.skip(true, "no board on this data snapshot");
      const rows = board.locator('li[data-board-row][data-catvis="visible"]');
      if ((await rows.count()) < 2) test.skip(true, "needs at least two visible board rows");
      const faces = rows.locator("[data-board-face]");

      await faces.first().tap();
      await expect(faces.first()).toHaveAttribute("aria-expanded", "true");
      await expect(rows.first().locator("a.b-open")).toBeVisible();
      await faces.nth(1).tap();
      await expect(faces.nth(1)).toHaveAttribute("aria-expanded", "true");
      await expect(faces.first()).toHaveAttribute("aria-expanded", "false");
      await faces.nth(1).tap();
      await expect(faces.nth(1)).toHaveAttribute("aria-expanded", "false");
      await expect(board.locator("li[data-board-open]")).toHaveCount(0);
    } finally {
      await context.close();
    }
  });

  test("home decision slots never surface default-muted lanes", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/");

    // Spotlight, Top 3 and the rotating ticker are curated slots: they are
    // built from lanes the site foregrounds, so a muted lane never claims one.
    const decisionHrefs = await page
      .locator(
        'article.featured a[href^="/e/"], .top-rank-item a[href^="/e/"], .ticker-bar a[href^="/e/"]',
      )
      .evaluateAll((links) => links.map((link) => link.getAttribute("href") ?? ""));

    const index = JSON.parse(readFileSync("data/index.json", "utf8")) as {
      entries: Array<{ id: string; category: string }>;
    };
    const categoryById = new Map(index.entries.map((entry) => [entry.id, entry.category]));
    const offenders = decisionHrefs
      .map((href) => href.split("/").filter(Boolean).at(-1) ?? "")
      .map((id) => ({ id, category: categoryById.get(id) ?? "" }))
      .filter((entry) => DEFAULT_MUTED_CATEGORIES.includes(entry.category));

    expect(
      offenders,
      `decision slots must skip muted lanes: ${offenders.map((o) => `${o.id}:${o.category}`).join(",")}`,
    ).toEqual([]);
  });

  // Reader feedback 2026-12-25: on a phone the filter must not sit open above
  // the article list. It folds to one header row that is the toggle, and that
  // row still says how many categories are on / how many articles are hidden.
  for (const route of ["/", "/page/2/"]) {
    test(`mobile category filter is folded behind a 44px toggle that keeps its state readable (${route})`, async ({ page }) => {
      await page.setViewportSize({ width: 390, height: 844 });
      await page.goto(route);

      const filter = page.locator("[data-category-filter]");
      const toggle = filter.locator("[data-category-filter-toggle]");
      const chips = filter.locator("[data-category-toggle]");
      const summary = filter.locator("[data-category-filter-summary]");
      const note = filter.locator("[data-category-filter-note]");
      const shownCount = summary.locator(".i18n-ja [data-category-filter-shown-count]");

      await expect(filter).toBeVisible();
      await expect(toggle).toBeVisible();
      await expect(toggle).toHaveAttribute("aria-expanded", "false");
      await expect(toggle).toHaveAttribute("aria-controls", "cat-filter-panel");
      await expect(toggle).toHaveAccessibleName("表示カテゴリのフィルターを開閉");
      await expect(chips).toHaveCount(CATEGORY_COUNT);
      for (const index of [0, CATEGORY_COUNT - 1]) {
        await expect(chips.nth(index), "closed panel renders no chip").toBeHidden();
      }

      // Closed state still reports the filter: shown categories and, when
      // muted lanes have cards on this page, the hidden-card count.
      const mutedByDefault = await chips.evaluateAll(
        (nodes) => nodes.filter((node) => node.getAttribute("aria-pressed") === "false").length,
      );
      expect(mutedByDefault, "the registry has default-muted lanes").toBeGreaterThan(0);
      await expect(summary).toBeVisible();
      await expect(shownCount).toHaveText(String(CATEGORY_COUNT - mutedByDefault));
      await expect(summary).toContainText(`/ ${CATEGORY_COUNT} カテゴリを表示`);
      const hiddenCards = await page
        .locator('[data-category-filter-scope] article.card[data-catvis="muted"]')
        .count();
      if (hiddenCards > 0) {
        await expect(note).toBeVisible();
        await expect(note.locator(".i18n-ja")).toContainText(`${hiddenCards} 件を非表示中`);
        await expect(toggle).toHaveAccessibleDescription(
          new RegExp(`${CATEGORY_COUNT} カテゴリを表示.*${hiddenCards} 件を非表示中`),
        );
      } else {
        await expect(note).toBeHidden();
        await expect(toggle).toHaveAccessibleDescription(new RegExp(`${CATEGORY_COUNT} カテゴリを表示`));
      }

      // elementFromPoint only answers inside the viewport.
      await filter.evaluate((panel) => panel.scrollIntoView({ block: "center" }));
      const closed = await page.evaluate(() => {
        const panel = document.querySelector<HTMLElement>("[data-category-filter]")!;
        const header = panel.querySelector<HTMLElement>(".cat-filter-header")!;
        const button = panel.querySelector<HTMLElement>("[data-category-filter-toggle]")!;
        const title = panel.querySelector<HTMLElement>(".cat-filter-title")!;
        const panelRect = panel.getBoundingClientRect();
        const headerRect = header.getBoundingClientRect();
        const buttonRect = button.getBoundingClientRect();
        const titleRect = title.getBoundingClientRect();
        const hit = (x: number, y: number) => document.elementFromPoint(x, y)?.closest("[data-category-filter-toggle]") === button;
        return {
          panelHeight: panelRect.height,
          headerHeight: headerRect.height,
          headerWidth: headerRect.width,
          buttonWidth: buttonRect.width,
          buttonHeight: buttonRect.height,
          // The whole header row is the tap target, not just the chevron.
          titleHitsToggle: hit(titleRect.left + 4, titleRect.top + titleRect.height / 2),
          rowEndHitsToggle: hit(headerRect.right - 4, headerRect.top + headerRect.height / 2),
          aboveArticles: panelRect.bottom <= (document.querySelector("#timeline, [data-day-group], .day-header")!.getBoundingClientRect().top + 1),
          overflow: document.documentElement.scrollWidth - window.innerWidth,
        };
      });
      expect(closed.buttonWidth, "toggle box width").toBeGreaterThanOrEqual(44);
      expect(closed.buttonHeight, "toggle box height").toBeGreaterThanOrEqual(44);
      expect(closed.headerHeight, "tappable row height").toBeGreaterThanOrEqual(44);
      expect(closed.headerWidth, "tappable row spans the panel").toBeGreaterThanOrEqual(300);
      expect(closed.titleHitsToggle, "tapping the title toggles").toBe(true);
      expect(closed.rowEndHitsToggle, "tapping the row end toggles").toBe(true);
      expect(closed.panelHeight, "folded filter is one compact row").toBeLessThanOrEqual(72);
      expect(closed.aboveArticles, "folded filter stays above the article list").toBe(true);
      expect(closed.overflow).toBeLessThanOrEqual(0);

      // Keyboard: Enter opens, Tab lands on the first chip, Space closes.
      await toggle.focus();
      await expect(toggle).toBeFocused();
      const focusRing = await toggle.evaluate((node) => {
        const ring = getComputedStyle(node, "::after");
        return { style: ring.outlineStyle, width: Number.parseFloat(ring.outlineWidth) };
      });
      expect(focusRing.style, "keyboard focus draws a ring on the row").toBe("solid");
      expect(focusRing.width).toBeGreaterThanOrEqual(2);
      await page.keyboard.press("Enter");
      await expect(toggle).toHaveAttribute("aria-expanded", "true");
      await expect(filter).toHaveAttribute("data-collapsed", "false");
      for (const index of [0, CATEGORY_COUNT - 1]) {
        await expect(chips.nth(index), "open panel shows every chip").toBeVisible();
      }
      await expect(toggle, "focus stays on the toggle after opening").toBeFocused();
      await page.keyboard.press("Tab");
      await expect(chips.first()).toBeFocused();

      // Toggling a chip updates the state line, and it survives closing.
      const firstOn = filter.locator('[data-category-toggle][aria-pressed="true"]').first();
      await firstOn.click();
      await expect(shownCount).toHaveText(String(CATEGORY_COUNT - mutedByDefault - 1));
      await toggle.focus();
      await page.keyboard.press("Space");
      await expect(toggle).toHaveAttribute("aria-expanded", "false");
      await expect(filter).toHaveAttribute("data-collapsed", "true");
      await expect(chips.first()).toBeHidden();
      await expect(shownCount).toHaveText(String(CATEGORY_COUNT - mutedByDefault - 1));

      // A reload starts folded again and replays the stored choice.
      await page.reload();
      await expect(toggle).toHaveAttribute("aria-expanded", "false");
      await expect(chips.first()).toBeHidden();
      await expect(shownCount).toHaveText(String(CATEGORY_COUNT - mutedByDefault - 1));
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
      ).toBe(true);
    });
  }

  // The note has one count element per language. The English one stayed at
  // "0 hidden" because only the first (Japanese) element was updated.
  test("mobile category filter reports the hidden-article count in English too", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/");

    const filter = page.locator("[data-category-filter]");
    const note = filter.locator("[data-category-filter-note]");
    const hiddenCards = await page
      .locator('[data-category-filter-scope] article.card[data-catvis="muted"]')
      .count();
    expect(hiddenCards, "Home has cards in default-muted lanes").toBeGreaterThan(0);

    await page.locator('header .lang-btn[data-lang="en"]').click();
    await expect(page.locator("html")).toHaveAttribute("data-lang", "en");
    await expect(note).toBeVisible();
    await expect(note.locator(".i18n-ja")).toBeHidden();
    await expect(note.locator(".i18n-en")).toBeVisible();
    await expect(note.locator(".i18n-en")).toHaveText(`${hiddenCards} hidden`);
    await expect(
      note.locator(".i18n-en [data-category-filter-hidden-count]"),
    ).toHaveText(String(hiddenCards));

    // Muting one more lane that has cards raises the English count as well.
    await filter.locator("[data-category-filter-toggle]").click();
    const visibleSlug = await page
      .locator('[data-category-filter-scope] article.card[data-catvis="visible"]')
      .first()
      .getAttribute("data-category");
    await filter.locator(`[data-category-toggle="${visibleSlug}"]`).click();
    const hiddenAfter = await page
      .locator('[data-category-filter-scope] article.card[data-catvis="muted"]')
      .count();
    expect(hiddenAfter).toBeGreaterThan(hiddenCards);
    await expect(note.locator(".i18n-en")).toHaveText(`${hiddenAfter} hidden`);
  });

  test("category filter stays always-open with no toggle above the 720px fold", async ({ page }) => {
    for (const width of [721, 768, 1024, 1280, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto("/");
      const filter = page.locator("[data-category-filter]");
      const chips = filter.locator("[data-category-toggle]");
      await expect(filter, `${width}px shows the filter`).toBeVisible();
      await expect(filter.locator("[data-category-filter-toggle]"), `${width}px renders no toggle`).toBeHidden();
      await expect(filter.locator("[data-category-filter-summary]"), `${width}px renders no state line`).toBeHidden();
      await expect(chips).toHaveCount(CATEGORY_COUNT);
      for (const index of [0, CATEGORY_COUNT - 1]) {
        await expect(chips.nth(index), `${width}px keeps chip ${index} visible`).toBeVisible();
      }
      // The toggle is out of the tab order, and the note keeps its place as a
      // direct flex item of the header (its wrapper has no box).
      const desktop = await filter.evaluate((panel) => {
        const note = panel.querySelector<HTMLElement>("[data-category-filter-note]")!;
        const header = panel.querySelector<HTMLElement>(".cat-filter-header")!;
        const title = panel.querySelector<HTMLElement>(".cat-filter-title")!;
        return {
          stateDisplay: getComputedStyle(panel.querySelector(".cat-filter-state")!).display,
          headerDisplay: getComputedStyle(header).display,
          noteVisible: !note.hidden,
          noteRight: note.getBoundingClientRect().right,
          noteTop: note.getBoundingClientRect().top,
          headerRight: header.getBoundingClientRect().right,
          titleBottom: title.getBoundingClientRect().bottom,
        };
      });
      expect(desktop.stateDisplay, `${width}px state wrapper has no box`).toBe("contents");
      expect(desktop.headerDisplay, `${width}px header stays a flex row`).toBe("flex");
      if (desktop.noteVisible && width < 1181) {
        // Outside the narrow rail the note sits at the row end beside the title.
        expect(Math.abs(desktop.noteRight - desktop.headerRight), `${width}px note hugs the row end`).toBeLessThanOrEqual(1);
        expect(desktop.noteTop, `${width}px note shares the title row`).toBeLessThan(desktop.titleBottom);
      }
    }
  });

  // Site-owner decision 2026-12-26: the trending-topics chip row under the
  // filter (~196px at 390px, ~246px at 320px) folds the same way on a phone.
  // The closed row is the toggle and still names the top topics.
  for (const { route, lang, width, height } of [
    { route: "/", lang: "ja", width: 390, height: 844 },
    { route: "/", lang: "ja", width: 320, height: 568 },
    { route: "/en/", lang: "en", width: 390, height: 844 },
    { route: "/en/", lang: "en", width: 320, height: 568 },
  ] as const) {
    test(`mobile trending topics are folded behind a 44px toggle that names the top topics (${route} at ${width}px)`, async ({ page }) => {
      await page.setViewportSize({ width, height });
      await page.goto(route);
      if (lang === "en") await expect(page.locator("html")).toHaveAttribute("data-lang", "en");

      const topics = page.locator("main.home-main [data-narrow-topics]");
      const toggle = topics.locator("[data-narrow-topics-toggle]");
      const chips = topics.locator("a.narrow-topic-chip");
      const summary = topics.locator("[data-narrow-topics-summary]");
      const scope = topics.locator(".narrow-topics-scope");
      // The hidden rail card keeps the ranking in the DOM (textContent, not
      // innerText, so it reads while the card is display: none).
      const ranked = (await page
        .locator('[data-rail-ranking="topics"] .home-ranked-label')
        .allTextContents()).map((tag) => tag.trim());
      expect(ranked.length, "home has more trending topics than the summary names").toBeGreaterThan(3);

      await expect(topics).toBeVisible();
      await expect(toggle).toBeVisible();
      await expect(toggle).toHaveAttribute("aria-expanded", "false");
      await expect(toggle).toHaveAttribute("aria-controls", "narrow-topics-panel");
      await expect(topics.locator("#narrow-topics-panel")).toHaveCount(1);
      await expect(toggle).toHaveAccessibleName(lang === "ja" ? "話題のトピックを開閉" : "Toggle trending topics");
      await expect(chips).toHaveCount(ranked.length);
      for (const index of [0, ranked.length - 1]) {
        await expect(chips.nth(index), "closed panel renders no chip").toBeHidden();
      }

      // Closed state still says what is behind it: the top three topics in
      // ranking order and how many more there are.
      const more = lang === "ja" ? `ほか${ranked.length - 3}件` : `+${ranked.length - 3} more`;
      await expect(summary).toBeVisible();
      await expect(summary.locator(".narrow-topics-summary-tags")).toHaveText(ranked.slice(0, 3).join(" · "));
      await expect(summary.locator(`.narrow-topics-summary-more .i18n-${lang}`)).toHaveText(more);
      await expect(summary.locator(`.narrow-topics-summary-more .i18n-${lang === "ja" ? "en" : "ja"}`)).toBeHidden();
      await expect(scope, "the chip-number note belongs to the open panel").toBeHidden();
      await expect(toggle).toHaveAccessibleDescription(`${ranked.slice(0, 3).join(" · ")} ${more}`);

      // elementFromPoint only answers inside the viewport.
      await topics.evaluate((panel) => panel.scrollIntoView({ block: "center" }));
      const closed = await page.evaluate(() => {
        const panel = document.querySelector<HTMLElement>("main.home-main [data-narrow-topics]")!;
        const filter = document.querySelector<HTMLElement>("main.home-main [data-category-filter]")!;
        const header = panel.querySelector<HTMLElement>(".narrow-topics-header")!;
        const button = panel.querySelector<HTMLElement>("[data-narrow-topics-toggle]")!;
        const title = panel.querySelector<HTMLElement>(".narrow-topics-title")!;
        const more = panel.querySelector<HTMLElement>(".narrow-topics-summary-more")!;
        const visibleText = (root: Element) =>
          [...root.querySelectorAll<HTMLElement>(".i18n-ja, .i18n-en")].find((node) => node.getClientRects().length > 0)!;
        const panelRect = panel.getBoundingClientRect();
        const filterRect = filter.getBoundingClientRect();
        const headerRect = header.getBoundingClientRect();
        const buttonRect = button.getBoundingClientRect();
        const titleRect = title.getBoundingClientRect();
        const hit = (x: number, y: number) => document.elementFromPoint(x, y)?.closest("[data-narrow-topics-toggle]") === button;
        return {
          panelHeight: panelRect.height,
          filterHeight: filterRect.height,
          filterFolded: filter.dataset.collapsed === "true",
          panelLeft: panelRect.left,
          panelWidth: panelRect.width,
          filterLeft: filterRect.left,
          filterWidth: filterRect.width,
          gapFromFilter: panelRect.top - filterRect.bottom,
          titleTextLeft: visibleText(title).getBoundingClientRect().left,
          filterTitleTextLeft: visibleText(filter.querySelector(".cat-filter-title")!).getBoundingClientRect().left,
          iconSlotWidth: panel.querySelector<HTMLElement>(".narrow-topics-icon")!.getBoundingClientRect().width,
          filterIconSlotWidth: filter.querySelector<HTMLElement>(".cat-filter-icon")!.getBoundingClientRect().width,
          headerHeight: headerRect.height,
          headerWidth: headerRect.width,
          buttonWidth: buttonRect.width,
          buttonHeight: buttonRect.height,
          buttonRight: buttonRect.right,
          filterButtonRight: filter.querySelector("[data-category-filter-toggle]")!.getBoundingClientRect().right,
          moreRight: more.getBoundingClientRect().right,
          buttonLeft: buttonRect.left,
          summaryHeight: panel.querySelector<HTMLElement>("[data-narrow-topics-summary]")!.getBoundingClientRect().height,
          // The whole header row is the tap target, not just the chevron.
          titleHitsToggle: hit(titleRect.left + 4, titleRect.top + titleRect.height / 2),
          rowEndHitsToggle: hit(headerRect.right - 4, headerRect.top + headerRect.height / 2),
          aboveArticles: panelRect.bottom <= document.querySelector("#timeline")!.getBoundingClientRect().top + 1,
          overflow: document.documentElement.scrollWidth - window.innerWidth,
        };
      });
      expect(closed.buttonWidth, "toggle box width").toBeGreaterThanOrEqual(44);
      expect(closed.buttonHeight, "toggle box height").toBeGreaterThanOrEqual(44);
      expect(closed.headerHeight, "tappable row height").toBeGreaterThanOrEqual(44);
      expect(closed.headerWidth, "tappable row spans the panel").toBeGreaterThanOrEqual(width - 60);
      expect(closed.titleHitsToggle, "tapping the title toggles").toBe(true);
      expect(closed.rowEndHitsToggle, "tapping the row end toggles").toBe(true);
      expect(closed.panelHeight, "folded topics are one compact row").toBeLessThanOrEqual(72);
      expect(closed.summaryHeight, "the summary stays on one line").toBeLessThanOrEqual(20);
      expect(closed.moreRight, "the count is never cut off or under the chevron").toBeLessThanOrEqual(closed.buttonLeft);
      expect(closed.aboveArticles, "folded topics stay above the article list").toBe(true);
      expect(closed.overflow).toBeLessThanOrEqual(0);
      // The two folded rows are one repeated pattern: same box, same height,
      // titles and chevrons on the same vertical lines.
      expect(closed.filterFolded, "the filter above is folded too").toBe(true);
      expect(Math.abs(closed.panelHeight - closed.filterHeight), "same closed height as the filter").toBeLessThanOrEqual(1);
      expect(Math.abs(closed.panelLeft - closed.filterLeft), "same left edge as the filter").toBeLessThanOrEqual(0.5);
      expect(Math.abs(closed.panelWidth - closed.filterWidth), "same width as the filter").toBeLessThanOrEqual(0.5);
      expect(Math.abs(closed.buttonRight - closed.filterButtonRight), "chevrons share a column").toBeLessThanOrEqual(0.5);
      expect(Math.abs(closed.titleTextLeft - closed.filterTitleTextLeft), "titles share a left edge").toBeLessThanOrEqual(1);
      // Both icons sit in one fixed slot, so the shared edge does not depend
      // on how wide the fallback font draws the gear (7.8px on macOS, 11.7px
      // on the Linux CI runner).
      expect(closed.iconSlotWidth, "topics icon slot").toBe(12);
      expect(closed.filterIconSlotWidth, "filter icon slot").toBe(12);
      expect(closed.gapFromFilter, "12px between the two rows").toBeGreaterThanOrEqual(11);
      expect(closed.gapFromFilter).toBeLessThanOrEqual(13);

      // Neither state line may wrap in a wider font. At 320px the filter's
      // count and "N hidden" pill fill their column to within 0.3px in the
      // macOS fonts, and the Linux CI ones wrapped the pill, leaving the
      // folded filter 21px taller than the topics row. Wider letter-spacing
      // stands in for such a font on any platform.
      const widerFont = await page.addStyleTag({
        content: ".cat-filter, .narrow-topics { letter-spacing: 1.5px !important; }",
      });
      const widened = await page.evaluate(() => {
        const panel = document.querySelector<HTMLElement>("main.home-main [data-narrow-topics]")!;
        const filter = document.querySelector<HTMLElement>("main.home-main [data-category-filter]")!;
        const note = filter.querySelector<HTMLElement>("[data-category-filter-note]")!;
        return {
          panelHeight: panel.getBoundingClientRect().height,
          filterHeight: filter.getBoundingClientRect().height,
          noteShown: note.getClientRects().length > 0,
          noteRight: note.getBoundingClientRect().right,
          filterButtonLeft: filter.querySelector("[data-category-filter-toggle]")!.getBoundingClientRect().left,
          overflow: document.documentElement.scrollWidth - window.innerWidth,
        };
      });
      expect(widened.filterHeight, "folded filter height in a wider font").toBe(closed.filterHeight);
      expect(widened.panelHeight, "folded topics height in a wider font").toBe(closed.panelHeight);
      if (widened.noteShown) {
        expect(widened.noteRight, "the hidden-count pill is never cut off or under the chevron")
          .toBeLessThanOrEqual(widened.filterButtonLeft);
      }
      expect(widened.overflow).toBeLessThanOrEqual(0);
      await widerFont.evaluate((style) => style.remove());

      // Keyboard: Enter opens, Tab lands on the first topic link, Space closes.
      await toggle.focus();
      await expect(toggle).toBeFocused();
      const focusRing = await toggle.evaluate((node) => {
        const ring = getComputedStyle(node, "::after");
        return { style: ring.outlineStyle, width: Number.parseFloat(ring.outlineWidth) };
      });
      expect(focusRing.style, "keyboard focus draws a ring on the row").toBe("solid");
      expect(focusRing.width).toBeGreaterThanOrEqual(2);
      await page.keyboard.press("Enter");
      await expect(toggle).toHaveAttribute("aria-expanded", "true");
      await expect(topics).toHaveAttribute("data-collapsed", "false");
      await expect(toggle, "focus stays on the toggle after opening").toBeFocused();
      await expect(summary, "open panel swaps the summary for the chip-number note").toBeHidden();
      await expect(scope).toBeVisible();
      const open = await chips.evaluateAll((links) => links.map((link) => {
        const rect = link.getBoundingClientRect();
        return {
          tag: link.firstChild?.textContent?.trim() ?? "",
          href: link.getAttribute("href") ?? "",
          width: rect.width,
          height: rect.height,
        };
      }));
      expect(open.map((chip) => chip.tag), "open chips follow the rail ranking").toEqual(ranked);
      for (const chip of open) {
        expect(chip.href, `${chip.tag} links to its tag page`).toMatch(/^\/(en\/)?t\//);
        expect(chip.height, `${chip.tag} target height`).toBeGreaterThanOrEqual(44);
        expect(chip.width, `${chip.tag} target width`).toBeGreaterThanOrEqual(44);
      }
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth),
        "open panel adds no horizontal scroll",
      ).toBeLessThanOrEqual(0);
      await page.keyboard.press("Tab");
      await expect(chips.first()).toBeFocused();
      await toggle.focus();
      await page.keyboard.press("Space");
      await expect(toggle).toHaveAttribute("aria-expanded", "false");
      await expect(topics).toHaveAttribute("data-collapsed", "true");
      await expect(chips.first()).toBeHidden();
      await expect(summary).toBeVisible();

      // An open panel's links work, and a new page load starts folded again.
      await toggle.click();
      await chips.first().click();
      await expect(page).toHaveURL(new RegExp(`${open[0]!.href.replace(/\/$/, "")}/?$`));
      await page.goto(route);
      await expect(toggle).toHaveAttribute("aria-expanded", "false");
      await expect(topics).toHaveAttribute("data-collapsed", "true");
      await expect(chips.first()).toBeHidden();
    });
  }

  test("trending topic chips stay always-open with no toggle above the 720px fold", async ({ page }) => {
    await page.goto("/");
    const topics = page.locator("main.home-main [data-narrow-topics]");
    for (const width of [721, 768, 1024, 1180]) {
      await page.setViewportSize({ width, height: 900 });
      await expect(topics, `${width}px shows the chip row`).toBeVisible();
      await expect(topics.locator("[data-narrow-topics-toggle]"), `${width}px renders no toggle`).toBeHidden();
      await expect(topics.locator("[data-narrow-topics-summary]"), `${width}px renders no summary`).toBeHidden();
      await expect(topics.locator(".narrow-topics-icon"), `${width}px renders no icon`).toBeHidden();
      await expect(topics.locator("a.narrow-topic-chip").first(), `${width}px keeps the chips visible`).toBeVisible();
      await expect(topics.locator("a.narrow-topic-chip").last(), `${width}px keeps the chips visible`).toBeVisible();
      // The header wrappers have no box, so the title and the note stay
      // inline on one line at the panel's 12px inset, as before the fold.
      const row = await topics.evaluate((panel) => {
        const title = panel.querySelector<HTMLElement>(".narrow-topics-title")!;
        const scope = panel.querySelector<HTMLElement>(".narrow-topics-scope")!;
        const titleRect = title.getBoundingClientRect();
        const scopeRect = scope.getBoundingClientRect();
        return {
          headerDisplay: getComputedStyle(panel.querySelector(".narrow-topics-header")!).display,
          stateDisplay: getComputedStyle(panel.querySelector(".narrow-topics-state")!).display,
          titleDisplay: getComputedStyle(title).display,
          titleInset: titleRect.left - panel.getBoundingClientRect().left,
          scopeGap: scopeRect.left - titleRect.right,
          sameLine: scopeRect.top < titleRect.bottom && scopeRect.bottom > titleRect.top,
          chipsGap: panel.querySelector(".narrow-topics-chips")!.getBoundingClientRect().top - titleRect.bottom,
        };
      });
      expect(row.headerDisplay, `${width}px header wrapper has no box`).toBe("contents");
      expect(row.stateDisplay, `${width}px state wrapper has no box`).toBe("contents");
      expect(row.titleDisplay, `${width}px title stays inline`).toBe("inline");
      expect(row.titleInset, `${width}px title inset (1px border + 12px padding)`).toBeCloseTo(13, 0);
      expect(row.sameLine, `${width}px note shares the title line`).toBe(true);
      // 8px title margin plus the collapsed space between the two.
      expect(row.scopeGap, `${width}px note follows the title`).toBeGreaterThanOrEqual(8);
      expect(row.scopeGap).toBeLessThan(16);
      expect(row.chipsGap, `${width}px chips sit under the title line`).toBeGreaterThan(0);
    }
    await page.setViewportSize({ width: 1440, height: 900 });
    await expect(topics, "the rail card replaces the chip row at 1181px and up").toBeHidden();
    await expect(page.locator('[data-rail-ranking="topics"]')).toBeVisible();
  });

  test("mobile category filter shows every lane in a compact two-column grid", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/");

    const filter = page.locator("[data-category-filter]");
    await expect(filter).toBeVisible();
    const chips = filter.locator("[data-category-toggle]");
    await expect(chips).toHaveCount(CATEGORY_COUNT);
    // Since 2026-12-25 the grid is folded behind the header toggle at <=720px;
    // the geometry contract below is for the opened panel.
    await openCategoryFilterIfFolded(page);
    await expect(chips.first()).toBeVisible();

    const geometry = await page.evaluate(() => {
      const panel = document.querySelector<HTMLElement>("[data-category-filter]");
      const rail = document.querySelector<HTMLElement>(".cat-filter-chips");
      if (!panel || !rail) return null;
      const chipEls = [...rail.querySelectorAll<HTMLElement>("[data-category-toggle]")];
      const rects = chipEls.map((chip) => chip.getBoundingClientRect());
      const columns = new Set(rects.map((rect) => Math.round(rect.left)));
      const rows = new Set(rects.map((rect) => Math.round(rect.top)));
      const panelRect = panel.getBoundingClientRect();
      return {
        panelHeight: panelRect.height,
        columns: columns.size,
        rows: rows.size,
        minChipHeight: Math.min(...rects.map((rect) => rect.height)),
        allChipsVisible: rects.every((rect) => rect.height > 0 && rect.width > 0),
        railScrollsHorizontally: rail.scrollWidth > rail.clientWidth + 1,
        withinViewport: panelRect.left >= 0 && panelRect.right <= window.innerWidth + 1,
        documentOverflow: document.documentElement.scrollWidth - window.innerWidth,
      };
    });
    const g = requirePresent(geometry, "filter geometry is unavailable");

    // Two columns, every lane rendered and reachable without scrolling: the
    // horizontal rail hid the list, and a wrapped pill layout ate ~413px.
    expect(g.columns, "chips lay out in two columns").toBe(2);
    expect(g.rows, "13 chips over two columns need 7 rows").toBe(
      Math.ceil(CATEGORY_COUNT / 2),
    );
    expect(g.allChipsVisible, "no chip is clipped out of the panel").toBe(true);
    expect(g.railScrollsHorizontally, "the chip grid does not scroll sideways").toBe(false);
    // 425px since 2026-12-28 (300px before): 7 rows of 44px, 8px apart, are
    // 420.7px with the header. The panel is folded until the reader opens it.
    expect(g.panelHeight, "opened filter panel stays within 425px").toBeLessThanOrEqual(425);
    // 44px touch target (Apple HIG 44pt, WCAG 2.5.5); 24px, the WCAG 2.2
    // minimum, until 2026-12-28.
    expect(g.minChipHeight).toBeGreaterThanOrEqual(44);
    expect(g.withinViewport).toBe(true);
    expect(g.documentOverflow).toBeLessThanOrEqual(0);

    // Every chip stays operable where it sits, including the last row.
    const lastChip = chips.last();
    await lastChip.click();
    await expect(lastChip).toHaveAttribute("aria-pressed", /true|false/);
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    ).toBe(true);
  });

  test("sidebar category labels stay readable and only marquee when needed", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/");
    await page.evaluate(async () => {
      await document.fonts.ready;
    });

    const copilotItem = page.locator('a.side-item[href="/c/copilot"]').first();
    const opencodeItem = page.locator('a.side-item[href="/c/opencode"]').first();
    const label = opencodeItem.locator(".name");
    const marquee = opencodeItem.locator(".name-marquee");

    await expect(copilotItem).toBeVisible();
    await expect(copilotItem.locator(".name-marquee")).toHaveText("Copilot");
    await expect(copilotItem.locator(".name")).toHaveAttribute("title", "Microsoft: GitHub Copilot");
    await expect(opencodeItem).toBeVisible();
    await expect(label).toHaveAttribute("title", "AI Coding Tools: OpenHands / OpenCode");
    const labelMetrics = await label.evaluate((node) => {
      const rect = node.getBoundingClientRect();
      const style = window.getComputedStyle(node);
      const parsedLineHeight = Number.parseFloat(style.lineHeight);
      const parsedFontSize = Number.parseFloat(style.fontSize);
      const lineHeight = Number.isFinite(parsedLineHeight) ? parsedLineHeight : parsedFontSize * 1.4;
      return {
        whiteSpace: style.whiteSpace,
        height: rect.height,
        lineHeight,
        clientWidth: node.clientWidth,
      };
    });
    const marqueeScrollWidth = await marquee.evaluate((node) => node.scrollWidth);
    expect(labelMetrics.whiteSpace).toBe("nowrap");
    expect(labelMetrics.height, "label should not wrap onto multiple lines").toBeLessThanOrEqual(
      labelMetrics.lineHeight + 2,
    );
    // From 1360px the category rail is clamp(216px, 15vw, 220px) (48b10f12,
    // 2026-12-21): the longest label may be ellipsised at rest. It must then
    // carry data-marquee so hover/focus reveals it, and only then.
    const needsMarquee = marqueeScrollWidth - labelMetrics.clientWidth > 1;
    // The marquee is set up after the first frame and again after fonts load.
    await expect
      .poll(
        async () => (await opencodeItem.getAttribute("data-marquee")) !== null,
        { message: "data-marquee is set exactly when the label overflows" },
      )
      .toBe(needsMarquee);
    if (needsMarquee) {
      await expect(marquee).toHaveCSS("text-overflow", "ellipsis");
      await opencodeItem.hover();
      await expect(marquee).toHaveCSS("animation-name", "side-label-marquee");
      await page.mouse.move(5, 5);
    }
    await expect(copilotItem, "a label that fits never marquees").not.toHaveAttribute("data-marquee");
    const sidebarGeometry = await opencodeItem.evaluate((item) => {
      const box = (selector: string) => {
        const rect = item.querySelector(selector)?.getBoundingClientRect();
        return rect
          ? { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom, width: rect.width }
          : null;
      };
      const itemRect = item.getBoundingClientRect();
      return {
        item: { left: itemRect.left, right: itemRect.right },
        brand: box(".brand-tile"),
        name: box(".name"),
        spark: box(".spark"),
        count: box(".count"),
      };
    });
    const sidebarBrand = requirePresent(sidebarGeometry.brand, "sidebar brand geometry is unavailable");
    const sidebarName = requirePresent(sidebarGeometry.name, "sidebar label geometry is unavailable");
    const sidebarSpark = requirePresent(sidebarGeometry.spark, "sidebar spark geometry is unavailable");
    const sidebarCount = requirePresent(sidebarGeometry.count, "sidebar count geometry is unavailable");
    expect(sidebarName.width, "category label keeps a useful reading width").toBeGreaterThan(80);
    expect(sidebarBrand.right).toBeLessThanOrEqual(sidebarName.left + 1);
    expect(sidebarName.right).toBeLessThanOrEqual(sidebarCount.left + 1);
    expect(sidebarSpark.right).toBeLessThanOrEqual(sidebarCount.left + 1);
    expect(sidebarCount.right).toBeLessThanOrEqual(sidebarGeometry.item.right + 1);

    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth))
      .toBe(true);

    for (const route of ["/categories/", "/c/copilot/"]) {
      for (const width of [1000, 981]) {
        await page.setViewportSize({ width, height: 900 });
        await page.goto(route);
        await page.evaluate(async () => {
          await document.fonts.ready;
          await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
        });
        const layoutMetrics = await page.evaluate(() => {
          const layout = document.querySelector<HTMLElement>(".layout:not(.lane-layout)");
          const sidebar = layout?.querySelector<HTMLElement>("aside.left");
          const main = layout?.querySelector<HTMLElement>("main");
          const items = Array.from(document.querySelectorAll<HTMLElement>("aside.left .side-item"));
          if (!sidebar || !main) return null;
          return {
            sidebarWidth: sidebar.getBoundingClientRect().width,
            mainWidth: main.getBoundingClientRect().width,
            labelsFit: items.length > 0 && items.every((item) => {
              const label = item.querySelector<HTMLElement>(".name");
              return !!label && label.scrollWidth <= label.clientWidth + 1 && !item.hasAttribute("data-marquee");
            }),
            overflow: document.documentElement.scrollWidth - window.innerWidth,
          };
        });
        const requiredLayoutMetrics = requirePresent(
          layoutMetrics,
          `${route} at ${width}px layout geometry is unavailable`,
        );
        expect(requiredLayoutMetrics.sidebarWidth, `${route} at ${width}px keeps a readable sidebar`).toBeGreaterThanOrEqual(228);
        expect(requiredLayoutMetrics.mainWidth, `${route} at ${width}px preserves the main content width`).toBeGreaterThanOrEqual(600);
        expect(requiredLayoutMetrics.labelsFit, `${route} at ${width}px keeps every category label visible`).toBe(true);
        expect(requiredLayoutMetrics.overflow, `${route} at ${width}px should not overflow horizontally`).toBeLessThanOrEqual(0);
      }
    }
  });

  test("sidebar categories are alphabetical with compact icon tiles (no scattered group order)", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto("/");
    const items = page.locator("aside.left a.side-item[href^='/c/']");
    const count = await items.count();
    expect(count, "sidebar lists every category").toBe(CATEGORY_COUNT);

    const labels: string[] = [];
    for (let i = 0; i < count; i++) {
      const item = items.nth(i);
      // Decorative tile text is generated by CSS so it does not pollute the
      // link's accessible name.
      const icon = ((await item.locator(".brand-tile").getAttribute("data-initial")) ?? "").trim();
      expect(icon.length, `category ${i} has a compact icon tile`).toBeGreaterThan(0);
      expect(icon.length, `category ${i} icon tile stays compact`).toBeLessThanOrEqual(3);
      const label = (await item.locator(".name-marquee").innerText()).trim();
      const entryCount = (await item.locator(".count").innerText()).trim().replace(/\s+/g, " ");
      await expect(item).not.toHaveAttribute("aria-label");
      await expect(item).toHaveAccessibleName(`${label} ${entryCount}`);
      labels.push(label);
    }
    // Labels are in case-insensitive A→Z order.
    const sorted = [...labels].sort((a, b) => a.localeCompare(b));
    expect(labels, `sidebar order should be alphabetical: ${labels.join(", ")}`).toEqual(sorted);

    // The categories directory is alphabetical too.
    await page.goto("/categories/");
    const dirNames = await page
      .locator("#category-directory .category-directory-name")
      .allInnerTexts();
    const dirSorted = [...dirNames].sort((a, b) => a.localeCompare(b));
    expect(dirNames, "category directory should be alphabetical").toEqual(dirSorted);
    // Directory items carry emoji icons.
    await expect(page.locator("#category-directory .category-directory-icon").first()).toBeVisible();
  });

  test("Spotlight summary language and fallback badge stay truthful", async ({ page }) => {
    await page.goto("/");

    const jaSummary = page.locator("article.featured .featured-summary.i18n-ja");
    await expect(jaSummary).toBeVisible();
    const jaLang = await jaSummary.getAttribute("lang");
    expect(["ja", "en"]).toContain(jaLang);
    if (jaLang === "en") {
      const badge = jaSummary.locator(
        '.language-fallback-badge[data-fallback-language="en"]',
      );
      await expect(badge.locator(".i18n-ja")).toHaveText("AI 要約 EN");
    } else {
      await expect(jaSummary.locator(".language-fallback-badge")).toHaveCount(0);
    }

    await page.locator('.lang-btn[data-lang="en"]').click();
    const enSummary = page.locator("article.featured .featured-summary.i18n-en");
    await expect(enSummary).toBeVisible();
    const enLang = await enSummary.getAttribute("lang");
    expect(["en", "ja"]).toContain(enLang);
    if (enLang === "ja") {
      const badge = enSummary.locator(
        '.language-fallback-badge[data-fallback-language="ja"]',
      );
      await expect(badge.locator(".i18n-en")).toHaveText("Japanese AI summary");
    } else {
      await expect(enSummary.locator(".language-fallback-badge")).toHaveCount(0);
    }
  });

  test("Spotlight copy describes priority without claiming newest", async ({ page }) => {
    await page.goto("/");

    // Hybrid lead kicker: "Spotlight · <category> · <importance>". It states
    // the priority level instead of the old "summary-ready priority pick"
    // phrase; summary readiness is still the section contract
    // (#today-priority data-decision-eligibility="summary-ready").
    const label = page.locator("article.featured .featured-label");
    await expect(label.locator(".i18n-ja")).toContainText(/^Spotlight · .+ · 重要度 (High|Medium|Info)$/);
    await expect(label.locator(".i18n-ja")).not.toContainText("最新");
    await expect(label.locator(".i18n-en")).toContainText(
      /^Spotlight · .+ · (High priority|Medium priority|Informational)$/,
    );
    await expect(label.locator(".i18n-en")).not.toContainText(/latest|newest/i);
    await expect(page.locator("#today-priority")).toHaveAttribute("data-decision-eligibility", "summary-ready");
    expect(
      await page.locator("article.featured .featured-summary").count(),
      "the Spotlight still carries an AI summary",
    ).toBeGreaterThan(0);
  });

  test("language toggle changes html data-lang", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/");

    const jaBtn = page.locator('.lang-btn[data-lang="ja"]');
    const enBtn = page.locator('.lang-btn[data-lang="en"]');

    await expect(jaBtn).toHaveAttribute("aria-pressed", "true");
    await expect(jaBtn).toHaveAccessibleName("JA 日本語表示中");
    await expect(enBtn).toHaveAccessibleName("EN 英語表示に切り替え");

    await enBtn.click();
    await expect(page.locator("html")).toHaveAttribute("data-lang", "en");
    await expect(enBtn).toHaveAttribute("aria-pressed", "true");
    await expect(jaBtn).toHaveAccessibleName("JA Switch interface to Japanese");
    await expect(enBtn).toHaveAccessibleName("EN English interface active");
    await expect(page.locator(".banner .tagline.tagline-compact.i18n-en")).toContainText(
      /One batch hourly.*about every 6 hours/,
    );
    await page.locator(".mobile-tabbar button[data-menu-trigger]").click();
    const menu = page.locator("#site-menu");
    await expect(menu).toBeVisible();
    await expect(menu.locator("small .i18n-en").first()).toBeVisible();
    await expect(menu.locator("small .i18n-en").first()).not.toHaveText("");
    await expect(menu.locator("small .i18n-ja").first()).toBeHidden();
    await expect(menu.locator("[data-search-trigger] small .i18n-en")).toHaveText(
      "Search by keyword, source, or tag",
    );
    await page.keyboard.press("Escape");

    await jaBtn.click();
    await expect(page.locator("html")).toHaveAttribute("data-lang", "ja");
    await expect(jaBtn).toHaveAttribute("aria-pressed", "true");
    await expect(jaBtn).toHaveAccessibleName("JA 日本語表示中");
    await expect(enBtn).toHaveAccessibleName("EN 英語表示に切り替え");
    for (const button of [jaBtn, enBtn]) {
      const box = await button.boundingBox();
      expect(box, "language toggle has a rendered box").not.toBeNull();
      expect(box!.width, "language toggle meets the mobile target width").toBeGreaterThanOrEqual(44);
      expect(box!.height, "language toggle meets the mobile target height").toBeGreaterThanOrEqual(44);
    }
  });

  test("a fresh browser with no local storage renders JA by default with no lang param", async ({ page }) => {
    await page.goto("/");
    await expect(page.locator("html")).toHaveAttribute("data-lang", "ja");
    await expect(page.locator("html")).toHaveAttribute("lang", "ja");
    await expect(page.locator('.lang-btn[data-lang="ja"]')).toHaveAttribute("aria-pressed", "true");
    await expect(page).toHaveURL(/^https?:\/\/[^/]+\/$/);
  });

  for (const path of ["/en/", "/?lang=en"]) {
    test(`a shared ${path} URL reproduces English in a fresh browser with no local storage`, async ({ page }) => {
      // Simulates a reader opening a link someone shared after switching to
      // EN: no localStorage exists yet, so the URL alone must be truthful.
      // ?lang=en is the form shared before /en/ existed.
      const response = await page.goto(path);
      expect(response?.status()).toBe(200);
      await expect(page.locator("html")).toHaveAttribute("data-lang", "en");
      await expect(page.locator("html")).toHaveAttribute("lang", "en");
      await expect(page.locator('.lang-btn[data-lang="en"]')).toHaveAttribute("aria-pressed", "true");
      await expect(page.locator("article.featured .featured-label .i18n-en")).toBeVisible();
      await expect(page).toHaveURL(/^https?:\/\/[^/]+\/en\/$/);
    });
  }

  test("/en/ pages are served in English without JavaScript and pair with the Japanese page", async ({
    page,
    request,
  }) => {
    await page.goto("/");
    const detailPath = await page.locator(TIMELINE_ENTRY_LINK_SELECTOR).first().getAttribute("href");
    expect(detailPath, "at least one article detail href is available").toBeTruthy();

    const languageLinks = (html: string) =>
      [...html.matchAll(/<link rel="alternate" hreflang="([^"]+)" href="([^"]+)"/g)]
        .map(([, hreflang, href]) => [hreflang, href]);
    const robots = (html: string) => html.match(/<meta name="robots"[^>]*>/)?.[0] ?? null;
    for (const path of ["/", "/about/", "/c/copilot/", detailPath!]) {
      const japanese = await (await request.get(path)).text();
      const response = await request.get(`/en${path}`);
      expect(response.status(), `/en${path}`).toBe(200);
      expect(response.headers()["content-language"]).toBe("en");
      const english = await response.text();
      expect(english).toMatch(/<html lang="en" data-lang="en"/);
      expect(english).toContain(`<link rel="canonical" href="https://techdb.studio344.net/en${path}"`);
      expect(japanese).toContain(`<link rel="canonical" href="https://techdb.studio344.net${path}"`);
      expect(languageLinks(japanese)).toEqual([
        ["ja", `https://techdb.studio344.net${path}`],
        ["en", `https://techdb.studio344.net/en${path}`],
        ["x-default", `https://techdb.studio344.net${path}`],
      ]);
      expect(languageLinks(english)).toEqual(languageLinks(japanese));
      expect(robots(english), `robots of /en${path}`).toBe(robots(japanese));
    }

    expect((await request.get("/en/no-such-page/")).status()).toBe(404);
  });

  test("reloading an English page and switching it back to Japanese keeps the page", async ({ page }) => {
    await page.goto("/en/search/?q=Copilot");
    await expect(page.locator("#pagefind-search-input")).toHaveValue("Copilot");
    await page.reload();
    await expect(page.locator("html")).toHaveAttribute("data-lang", "en");
    await expect(page).toHaveURL(/\/en\/search\/\?q=Copilot$/);
    await page.locator('.lang-btn[data-lang="ja"]').click();
    await expect(page).toHaveURL(/^https?:\/\/[^/]+\/search\/\?q=Copilot$/);
    await expect(page.locator("html")).toHaveAttribute("lang", "ja");
  });

  test("?lang=en on an article/search/category URL is truthful and preserves other query params", async ({
    page,
  }) => {
    await page.goto("/");
    const detailPath = await page.locator(TIMELINE_ENTRY_LINK_SELECTOR).first().getAttribute("href");
    expect(detailPath, "at least one article detail href is available").toBeTruthy();

    // Article detail: a fresh visit with ?lang=en renders English immediately.
    await page.goto(`${detailPath}?lang=en`);
    await expect(page.locator("html")).toHaveAttribute("data-lang", "en");

    // Search: ?lang=en does not clobber the existing ?q= search intent, and
    // the address bar moves to the /en/ form of the same URL.
    await page.goto("/search/?q=Copilot&lang=en");
    await expect(page.locator("html")).toHaveAttribute("data-lang", "en");
    await expect(page.locator("#pagefind-search-input")).toHaveValue("Copilot");
    await expect(page).toHaveURL(/\/en\/search\/\?q=Copilot$/);

    // Category: ?lang=en renders English on a taxonomy destination too.
    await page.goto("/c/copilot/?lang=en");
    await expect(page.locator("html")).toHaveAttribute("data-lang", "en");
  });

  test("?lang=en persists via local storage across navigation to a page without the param", async ({
    page,
  }) => {
    await page.goto("/?lang=en");
    await expect(page.locator("html")).toHaveAttribute("data-lang", "en");

    // A plain internal link (no /en/ prefix) still carries EN forward via
    // localStorage, and the new page's address bar becomes truthful too.
    await page.locator("a.footer-run-link").click();
    await expect(page).toHaveURL(/\/en\/status\/?$/);
    await expect(page.locator("html")).toHaveAttribute("data-lang", "en");
  });

  test("language toggle syncs the URL via replaceState and does not consume back navigation", async ({
    page,
  }) => {
    await page.goto("/");
    await page.goto("/status/");
    await expect(page.locator("html")).toHaveAttribute("data-lang", "ja");
    await expect(page).toHaveURL(/^https?:\/\/[^/]+\/status\/$/);

    const enBtn = page.locator('.lang-btn[data-lang="en"]');
    await enBtn.click();
    await expect(page).toHaveURL(/\/en\/status\/?$/);

    // Back must return to the actual previous *page* (Home), not just undo
    // the toggle: replaceState never pushed a history entry for it. The
    // reader chose English, so Home comes back at its English URL.
    await page.goBack();
    await expect.poll(() => new URL(page.url()).pathname).toBe("/en/");

    await page.goForward();
    await expect(page).toHaveURL(/\/en\/status\/?$/);
  });

  test("language toggle keeps focus on the clicked button", async ({ page }) => {
    await page.goto("/");
    const enBtn = page.locator('.lang-btn[data-lang="en"]');
    await enBtn.click();
    await expect(enBtn).toBeFocused();
    const jaBtn = page.locator('.lang-btn[data-lang="ja"]');
    await jaBtn.click();
    await expect(jaBtn).toBeFocused();
  });

  test("detail TLDR body follows the active language, not just the heading", async ({ page }) => {
    await page.goto("/");
    const detailHrefs = await page.evaluate(() => {
      const hrefs = Array.from(document.querySelectorAll<HTMLAnchorElement>('a[href^="/e/"]'))
        .map((a) => a.getAttribute("href"))
        .filter((href): href is string => !!href);
      return Array.from(new Set(hrefs)).slice(0, 40);
    });

    let matched = false;
    for (const href of detailHrefs) {
      await page.goto(href);
      const tldr = page.locator(".ed-tldr");
      if ((await tldr.count()) === 0 || (await page.locator(".ed-pending-summary").count()) > 0) continue;
      const jaBody = page.locator(".ed-tldr .ed-tldr-body.i18n-ja").first();
      const enBody = page.locator(".ed-tldr .ed-tldr-body.i18n-en").first();
      const enText = ((await enBody.textContent()) ?? "").trim();
      if (!/[A-Za-z]{3}/.test(enText)) continue;

      await expect(jaBody).toBeVisible();
      await expect(enBody).toBeHidden();

      const enBtn = page.locator('.lang-btn[data-lang="en"]');
      await enBtn.click();
      await expect(page.locator("html")).toHaveAttribute("data-lang", "en");
      await expect(jaBody).toBeHidden();
      await expect(enBody).toBeVisible();
      await expect(enBody).toContainText(/[A-Za-z]{3}/);
      matched = true;
      break;
    }

    expect(matched, "at least one enriched detail page should expose a direct English TLDR body").toBe(true);
  });

  test("detail English TLDR labels a Japanese-language fallback", async ({ page }) => {
    const index = JSON.parse(readFileSync("data/index.json", "utf8")) as {
      entries: SummaryFixtureEntry[];
    };
    const fallbackEntry = index.entries.find((entry) => {
      const result = summaryForLangWithFallback(entry, "en");
      return result.isFallback && result.fallbackLang === "ja";
    });
    if (!fallbackEntry) {
      // The generated corpus can validly be fully bilingual. The fallback
      // helper contract remains covered independently in web-data tests.
      expect(fallbackEntry, "a fully bilingual generated corpus is valid").toBeUndefined();
      return;
    }

    await page.goto(`/e/${fallbackEntry.id}/`);
    await page.locator('.lang-btn[data-lang="en"]').click();
    await expect(page.locator("html")).toHaveAttribute("data-lang", "en");
    // Named by what the page has: its summary beside a body, the AI summary alone.
    await expect(page.locator(".ed-tldr-title.i18n-en")).toHaveText(
      (await page.locator(".ed-body-prose").count()) > 0 ? "Summary of this article" : "AI summary",
    );
    const fallbackBody = page.locator(".ed-tldr-body.i18n-en");
    await expect(fallbackBody).toBeVisible();
    await expect(fallbackBody).toHaveAttribute("lang", "ja");
    const badge = fallbackBody.locator(
      '.language-fallback-badge[data-fallback-language="ja"]',
    );
    await expect(badge.locator(".i18n-en")).toHaveText("Japanese AI summary");
    await expect(fallbackBody.locator('[lang="ja"]')).not.toHaveText("");
    await expect(page.locator(".ed-disclaim")).toHaveAttribute("data-generation-scope", "ja-only");
  });

  test("detail Japanese TLDR labels an English-language fallback as a state", async ({ page }) => {
    const index = JSON.parse(readFileSync("data/index.json", "utf8")) as {
      entries: SummaryFixtureEntry[];
    };
    const fallbackEntry = index.entries.find((entry) => {
      const result = summaryForLangWithFallback(entry, "ja");
      return result.isFallback && result.fallbackLang === "en";
    });
    if (!fallbackEntry) {
      expect(fallbackEntry, "a fully bilingual generated corpus is valid").toBeUndefined();
      return;
    }

    await page.goto(`/e/${fallbackEntry.id}/`);
    await expect(page.locator(".ed-tldr-title.i18n-ja")).toHaveText(
      (await page.locator(".ed-body-prose").count()) > 0 ? "この記事の要約" : "AI 要約",
    );
    const fallbackBody = page.locator(".ed-tldr-body.i18n-ja");
    await expect(fallbackBody).toBeVisible();
    await expect(fallbackBody).toHaveAttribute("lang", "en");
    const badge = fallbackBody.locator(
      '.language-fallback-badge[data-fallback-language="en"]',
    );
    await expect(badge.locator(".i18n-ja")).toHaveText("AI 要約 EN");
    await expect(fallbackBody.locator('[lang="en"]')).not.toHaveText("");
    const disclaimer = page.locator(".ed-disclaim");
    await expect(disclaimer).toHaveAttribute("data-generation-scope", "en-only");
    await expect(disclaimer.locator(".i18n-ja")).toContainText("日本語要約は準備中");
  });

  test("an article opens with this site's own drawing, also when its source shares a picture", async ({ page }) => {
    const index = JSON.parse(readFileSync("data/index.json", "utf8")) as {
      entries: Array<DetailAddressableEntry & {
        image?: { src?: string };
      }>;
    };
    // Only addressable (summary-ready) entries have a /e/[id]/ detail route.
    const imageEntry = index.entries.find((entry) => hasUsablePhoto(entry) && isBuiltDetailEntry(entry));
    expect(imageEntry?.image?.src, "the generated corpus contains an entry with a source picture").toBeTruthy();
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`/e/${imageEntry!.id}/`);

    const opening = page.locator(".ed-hero");
    await expect(opening.locator(".hd-ahero-figure img, .hd-ahero-figure picture, .hd-ahero-figure image")).toHaveCount(0);
    await expect(opening.locator("figcaption")).toHaveText(/イメージ図/);
    await expect(opening.locator("figcaption .i18n-ja")).toBeVisible();
    const drawing = opening.locator(".hd-drawing svg");
    await expect(drawing).toBeVisible();
    const box = await opening.locator(".hd-ahero-figure").evaluate((figure) => {
      const outer = figure.getBoundingClientRect();
      const inner = figure.querySelector(".hd-drawing svg")!.getBoundingClientRect();
      return { width: outer.width, height: outer.height, drawn: { width: inner.width, height: inner.height } };
    });
    // From edge to edge, and the drawing covers it (it may still be settling
    // from 1.02x: motion.css).
    expect(box.width).toBeCloseTo(390, 0);
    expect(box.height).toBeGreaterThanOrEqual(264);
    expect(box.drawn.width).toBeGreaterThanOrEqual(box.width - 1);
    expect(box.drawn.height).toBeGreaterThanOrEqual(box.height - 1);

    const first = await drawing.evaluate((svg) => svg.outerHTML);
    await page.reload();
    expect(await drawing.evaluate((svg) => svg.outerHTML), "the same drawing on every visit").toBe(first);
  });

  test("arXiv detail returns to the paper lane instead of Research", async ({ page }) => {
    const index = JSON.parse(readFileSync("data/index.json", "utf8")) as {
      entries: Array<{
        id: string;
        source: string;
        sourceType: string;
        url: string;
      }>;
    };
    // The fixture must be an entry whose detail route is actually built:
    // a summary-pending arXiv row has no page, so an unfiltered pick lands on
    // a 404 as soon as the newest arXiv item is still awaiting its summary.
    const arxivEntry = index.entries.find((entry) => (
      (entry.source.startsWith("arxiv-")
        || entry.sourceType === "paper"
          && /(?:^|\.)arxiv\.org$/i.test(new URL(entry.url).hostname))
      && isBuiltDetailEntry(entry as never)
    ));
    expect(arxivEntry, "the generated corpus contains an arXiv detail entry").toBeTruthy();

    await page.goto(`/e/${arxivEntry!.id}/`);
    await expect(page.locator('.crumb-inner a[href="/arxiv/"]')).toHaveText("arXiv");
    await expect(page.locator('.header-switcher a[href="/arxiv"]')).toHaveClass(/\bactive\b/);
    await expect(page.locator('.mobile-tabbar a[href="/arxiv"]')).toHaveClass(/\bactive\b/);
    await expect(page.locator('.mobile-tabbar a[href="/"]')).not.toHaveClass(/\bactive\b/);
    await expect(page.locator('.mobile-tabbar a[href="/arxiv"]')).not.toHaveAttribute(
      "aria-current",
      "page",
    );
    await expect(page.locator(".ed-cat-pill")).toHaveAttribute("href", "/arxiv/");
    await expect(page.locator(".ed-cat-pill")).toContainText("arXiv");
    await expect(page.locator(".cat-jump-link")).toHaveAttribute("href", "/arxiv/");
    await expect(page.locator(".cat-jump-link .cat-jump-name")).toHaveText("arXiv");
    await expect(page.locator('.cat-jump-link[href="/c/research"]')).toHaveCount(0);
    await page.locator(".ed-meta-details > summary").click();
    const importanceStanding = page.locator('[data-importance-standing="arxiv"] .muted-sm');
    await expect(importanceStanding.locator(".i18n-ja")).toContainText(
      /^\(arXiv \d+件中、同等以上 \d+件\)$/,
    );
    await expect(importanceStanding.locator(".i18n-ja")).not.toContainText("Papers / Benchmarks");
    await expect(page.locator("aside.left .side-item.active")).toHaveCount(0);
    await expect(page.locator('a[href="/c/research"].ed-cat-pill')).toHaveCount(0);
    const format = page.locator(`[data-entry-format="${arxivEntry!.sourceType}"]`);
    await expect(format.locator(".k .i18n-ja")).toHaveText("配信形式");
    await expect(format.locator(".v .i18n-ja")).toHaveText("論文");
    await page.locator('.lang-btn[data-lang="en"]').click();
    await expect(format.locator(".k .i18n-en")).toBeVisible();
    await expect(format.locator(".k .i18n-en")).toHaveText("Format");
    await expect(format.locator(".v .i18n-en")).toHaveText("Paper");
    await expect(format.locator(".v .i18n-ja")).toBeHidden();
    await expect(importanceStanding.locator(".i18n-en")).toContainText(
      /^\(\d+ of \d+ arXiv entries are equal or higher\)$/,
    );
    const moreLink = page.locator(".ed-rel-h-more");
    if (await moreLink.count()) {
      await expect(moreLink).toHaveAttribute("href", "/arxiv/");
    }
  });

  test("detail and category supporting titles follow the active language", async ({ page }) => {
    const index = JSON.parse(readFileSync("data/index.json", "utf8")) as {
      entries: Array<{
        id: string;
        source: string;
        sourceType: string;
        url: string;
      }>;
    };
    // The fixture must be an entry whose detail route is actually built:
    // a summary-pending arXiv row has no page, so an unfiltered pick lands on
    // a 404 as soon as the newest arXiv item is still awaiting its summary.
    const arxivEntry = index.entries.find((entry) => (
      (entry.source.startsWith("arxiv-")
        || entry.sourceType === "paper"
          && /(?:^|\.)arxiv\.org$/i.test(new URL(entry.url).hostname))
      && isBuiltDetailEntry(entry as never)
    ));
    expect(arxivEntry, "the generated corpus contains an arXiv detail entry").toBeTruthy();
    await page.goto(`/e/${arxivEntry!.id}/`);

    const supportingLinks = page.locator(".ed-pn-card, .ed-rel-card, .rail-list > li > a");
    expect(
      await supportingLinks.count(),
      "the detail page exposes at least one supporting article title",
    ).toBeGreaterThan(0);
    const slots = await supportingLinks.evaluateAll((links) => links.map((link) => ({
      ja: link.querySelector<HTMLElement>(".i18n-ja")?.textContent?.trim() ?? "",
      en: link.querySelector<HTMLElement>(".i18n-en")?.textContent?.trim() ?? "",
    })));
    expect(slots.every((slot) => slot.ja.length > 0 && slot.en.length > 0)).toBeTruthy();

    await page.locator('.lang-btn[data-lang="en"]').click();
    const visibleLanguages = await supportingLinks.first().evaluate((link) => ({
      ja: getComputedStyle(link.querySelector<HTMLElement>(".i18n-ja")!).display,
      en: getComputedStyle(link.querySelector<HTMLElement>(".i18n-en")!).display,
    }));
    expect(visibleLanguages.ja).toBe("none");
    expect(visibleLanguages.en).not.toBe("none");

    await page.goto("/categories/");
    const latest = page.locator(".cat-latest").first();
    await expect(latest).toBeVisible();
    await page.locator('.lang-btn[data-lang="en"]').click();
    await expect(latest.locator("strong.i18n-ja")).toBeHidden();
    await expect(latest.locator("strong.i18n-en")).toBeVisible();
    await expect(latest.locator("strong.i18n-en")).not.toHaveText("");
  });

  test("detail page exposes one explicit Pagefind title instead of concatenating language variants", async ({ page }) => {
    await page.goto("/");
    // HybridCard shows a summary only on cover cards; data-summary-state is
    // the card's summary contract for both kinds.
    const detailHref = await page
      .locator('main article.card[data-summary-state="ready"] h3.title a[href^="/e/"]')
      .first()
      .getAttribute("href");
    expect(detailHref, "home should link to at least one detail page").toBeTruthy();
    await page.goto(detailHref!);

    const pagefindTitle = page.locator('meta[data-pagefind-meta="title[content]"]');
    await expect(pagefindTitle).toHaveCount(1);
    const pagefindTitleJa = page.locator('meta[data-pagefind-meta="titleJa[content]"]');
    const pagefindTitleEn = page.locator('meta[data-pagefind-meta="titleEn[content]"]');
    expect(
      await pagefindTitleJa.count() + await pagefindTitleEn.count(),
      "at least one validated language-specific title is indexed",
    ).toBeGreaterThan(0);
    const indexedTitle = ((await pagefindTitle.getAttribute("content")) ?? "").trim();
    const visibleJaTitle = ((await page.locator(".ed-title .i18n-ja .ed-title-text").textContent()) ?? "").trim();
    expect(indexedTitle).toBeTruthy();
    expect(indexedTitle).toBe(visibleJaTitle);
    for (const lang of ["ja", "en"] as const) {
      const titleVariant = page.locator(`.ed-title > .i18n-${lang}`);
      const fallbackLanguage = await titleVariant.getAttribute("data-title-fallback");
      const originBadge = page.locator(
        `.ed-title-provenance > .i18n-${lang} .language-fallback-badge`,
      );
      await expect(titleVariant.locator(".language-fallback-badge")).toHaveCount(0);
      if (fallbackLanguage) {
        await expect(originBadge).toHaveCount(1);
        await expect(originBadge).toHaveAttribute("data-fallback-language", fallbackLanguage);
        await expect(originBadge).not.toHaveAttribute("aria-hidden", "true");
        const expectedLabel = lang === "ja"
          ? `原題 ${fallbackLanguage.toUpperCase()}`
          : `${fallbackLanguage === "ja" ? "Japanese" : "English"} title`;
        await expect(originBadge.locator(`.i18n-${lang}`)).toHaveText(expectedLabel);
        await expect(page.getByRole("heading", { level: 1 })).toHaveAttribute(
          "aria-describedby",
          "article-title-provenance",
        );
      } else {
        await expect(originBadge).toHaveCount(0);
      }
    }
    const activeTitle = page.locator(".ed-title > .i18n-ja .ed-title-text");
    await expect(page.getByRole("heading", { level: 1 })).toHaveAccessibleName(
      ((await activeTitle.textContent()) ?? "").trim(),
    );
    await expect(page.getByRole("heading", { level: 1 })).not.toHaveAccessibleName(
      /原題|English title/,
    );
    const authorityMeta = page.locator('meta[data-pagefind-filter="authority[content]"]');
    await expect(authorityMeta).toHaveCount(1);
    await expect(authorityMeta).toHaveAttribute(
      "content",
      /^(official|paper|community|news|aggregator|source)$/,
    );
    // In "Article details", folded: no badge in the opening.
    const authorityPill = page.locator(".ed-meta-strip [data-source-authority]");
    await expect(authorityPill).toHaveCount(1);
    await expect(authorityPill).toContainText(/公式|論文|コミュニティ|報道|集約|出典/);
    const summaryMetadata = page.locator(
      'meta[data-pagefind-meta="summaryJa[content]"], meta[data-pagefind-meta="summaryEn[content]"]',
    );
    expect(await summaryMetadata.count(), "at least one validated summary is indexed").toBeGreaterThan(0);
    for (let index = 0; index < await summaryMetadata.count(); index++) {
      const content = ((await summaryMetadata.nth(index).getAttribute("content")) ?? "").trim();
      expect(content.length).toBeGreaterThan(0);
      expect(content).not.toMatch(/AI 要約未生成|AI summary pending|後続の Worker run/);
    }
    const generationDisclosure = page.locator(".ed-disclaim");
    await expect(generationDisclosure).toBeVisible();
    await expect(generationDisclosure).toHaveAttribute(
      "data-generation-scope",
      /^(bilingual|ja-only|en-only)$/,
    );
    const generationScope = await generationDisclosure.getAttribute("data-generation-scope");
    if (generationScope === "bilingual") {
      await expect(generationDisclosure.locator(".i18n-ja")).toContainText(
        /日本語版と英語版は言語ごとに独立して生成/,
      );
    } else if (generationScope === "ja-only") {
      await expect(generationDisclosure.locator(".i18n-ja")).toContainText(/英語要約は準備中/);
    } else {
      await expect(generationDisclosure.locator(".i18n-ja")).toContainText(/日本語要約は準備中/);
    }
    await page.locator('.lang-btn[data-lang="en"]').click();
    if (generationScope === "bilingual") {
      await expect(generationDisclosure.locator(".i18n-en")).toContainText(
        /generated independently for each language/i,
      );
    } else if (generationScope === "ja-only") {
      await expect(generationDisclosure.locator(".i18n-en")).toContainText(
        /summary is not yet available/i,
      );
    } else {
      await expect(generationDisclosure.locator(".i18n-en")).toContainText(
        /English summary is currently available/i,
      );
    }
  });

  test("detail title keeps visible provenance outside the semantic heading", async ({ page }) => {
    const index = JSON.parse(readFileSync("data/index.json", "utf8")) as {
      entries: DetailAddressableEntry[];
    };
    const fallbackEntry = index.entries.find(
      (entry) =>
        String(entry.titleJa ?? "").trim()
        && !String(entry.titleEn ?? "").trim()
        && isAddressableDetailEntry(entry),
    );
    if (!fallbackEntry) {
      test.skip(true, "Current generated corpus has no addressable English-title fallback entry.");
      return;
    }

    for (const viewport of [
      { width: 1280, height: 900 },
      { width: 390, height: 844 },
    ]) {
      await page.setViewportSize(viewport);
      await page.goto(`/e/${fallbackEntry.id}/`);
      await page.locator('.lang-btn[data-lang="en"]').click();

      const heading = page.getByRole("heading", { level: 1 });
      await expect(heading).toHaveAccessibleName(fallbackEntry.titleJa!.trim());
      await expect(heading).toHaveAccessibleDescription("Japanese title");
      await expect(heading).toHaveAttribute("aria-describedby", "article-title-provenance");
      await expect(heading).not.toContainText(/Japanese title|原題 JA/);
      await expect(heading.locator(".language-fallback-badge")).toHaveCount(0);

      const provenance = page.locator(
        '.ed-title-provenance > .i18n-en .language-fallback-badge[data-fallback-language="ja"]',
      );
      await expect(provenance).toBeVisible();
      await expect(provenance).not.toHaveAttribute("aria-hidden", "true");
      await expect(provenance.locator(".i18n-en")).toHaveText("Japanese title");
      await expect
        .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth))
        .toBe(true);
    }
  });

  test("detail metadata follows the effective title language", async ({ page }) => {
    const index = JSON.parse(readFileSync("data/index.json", "utf8")) as {
      entries: SummaryFixtureEntry[];
    };
    // Same constraint as the arXiv fixtures: only entries whose detail route
    // is built can be navigated to.
    const correctedEntry = index.entries.find((entry) => (
      entry.lang
      && effectiveTitleLanguage(entry) !== entry.lang
      && isBuiltDetailEntry(entry as never)
    ));
    const targetEntry = correctedEntry
      ?? index.entries.find((entry) => entry.lang && isBuiltDetailEntry(entry as never));
    expect(targetEntry, "current data includes an entry with title language metadata").toBeTruthy();

    const expectedLanguage = effectiveTitleLanguage(targetEntry!);
    await page.goto(`/e/${targetEntry!.id}/`);

    const metadataLanguage = page.locator("[data-entry-language]");
    await expect(metadataLanguage).toHaveAttribute("data-entry-language", expectedLanguage);
    await expect(metadataLanguage.locator(".v > .i18n-ja")).toHaveText(
      expectedLanguage === "ja" ? "日本語" : "英語",
    );
    await expect(metadataLanguage.locator(".v > .i18n-en")).toHaveText(
      expectedLanguage === "ja" ? "Japanese" : "English",
    );
    await expect(page.locator("[data-reading-language]")).toHaveAttribute(
      "data-reading-language",
      expectedLanguage,
    );

    const jsonLdText =
      (await page.locator('script[type="application/ld+json"]').textContent()) ?? "{}";
    expect(jsonLdText).not.toMatch(/[<>&\u2028\u2029]/u);
    const jsonLd = JSON.parse(jsonLdText) as {
      headline?: string;
      description?: string;
      inLanguage?: string;
      url?: string;
    };
    const structuredHeadline = page.locator(
      `.ed-title .i18n-${expectedLanguage} .ed-title-text`,
    );
    expect(jsonLd.headline).toBe((await structuredHeadline.textContent())?.trim());
    expect(jsonLd.description).toBeTruthy();
    expect(jsonLd.inLanguage).toBe(expectedLanguage === "ja" ? "ja-JP" : "en");
    expect(jsonLd.url).toBe(
      await page.locator('link[rel="canonical"]').getAttribute("href"),
    );
  });

  test("detail structured data credits the site and mirrors the visible crumb bar", async ({ page }) => {
    await page.goto("/");
    const firstEntryLink = page.locator(TIMELINE_ENTRY_LINK_SELECTOR).first();
    await expect(firstEntryLink).toBeVisible();
    await firstEntryLink.click();
    await expect(page).toHaveURL(/\/e\/.+\/$/);

    const ldScripts = page.locator('script[type="application/ld+json"]');
    await expect(
      ldScripts,
      "a detail page emits exactly one JSON-LD block",
    ).toHaveCount(1);

    const visibleCrumbs = (
      // Rendered text: the title is in the page in both languages.
      await page.locator(".crumb-bar .crumb-inner > *:not(.sep)").allInnerTexts()
    ).map((label) => label.trim());
    expect(visibleCrumbs).toHaveLength(3);
    expect(visibleCrumbs[0]).toBe("Home");

    const sourceHref = await page.locator("a.ed-header-cta").getAttribute("href");
    expect(sourceHref).toMatch(/^https?:\/\//);

    const laneHref = await page
      .locator(".crumb-bar .crumb-inner a")
      .nth(1)
      .getAttribute("href");
    expect(laneHref).toMatch(/^\/(?:c\/|arxiv)/);
    const laneCrumbPath = laneHref ?? "";
    const laneCrumbUrl = new URL(
      laneCrumbPath.endsWith("/") ? laneCrumbPath : `${laneCrumbPath}/`,
      "https://techdb.studio344.net/",
    ).href;

    const jsonLd = JSON.parse((await ldScripts.textContent()) ?? "{}") as {
      "@type"?: string;
      author?: { "@id"?: string; name?: string };
      publisher?: { "@id"?: string; name?: string };
      isBasedOn?: { url?: string; publisher?: { name?: string } };
      mainEntityOfPage?: {
        breadcrumb?: {
          "@type"?: string;
          itemListElement?: Array<{ position?: number; name?: string; item?: string }>;
        };
      };
    };

    expect(jsonLd["@type"]).toBe("Article");
    expect(jsonLd.author?.name).toBe("TECH Dashboard");
    expect(jsonLd.publisher?.name).toBe("TECH Dashboard");
    expect(jsonLd.author?.["@id"]).toBe(
      "https://techdb.studio344.net/#organization",
    );
    expect(jsonLd.publisher?.["@id"]).toBe(jsonLd.author?.["@id"]);
    expect(jsonLd.isBasedOn?.publisher?.name).toBeTruthy();
    expect(jsonLd.author?.name).not.toBe(jsonLd.isBasedOn?.publisher?.name);
    expect(jsonLd.isBasedOn?.url).toBe(sourceHref);

    const breadcrumb = jsonLd.mainEntityOfPage?.breadcrumb;
    const items = breadcrumb?.itemListElement ?? [];
    expect(breadcrumb?.["@type"]).toBe("BreadcrumbList");
    expect(items.map((item) => item.position)).toEqual([1, 2, 3]);
    expect(items.map((item) => item.name)).toEqual(visibleCrumbs);
    expect(items[0]?.item).toBe("https://techdb.studio344.net/");
    expect(items[1]?.item).toBe(laneCrumbUrl);
    expect(items[2]?.item).toBeUndefined();
  });

  test("home keeps the decision path compact at tablet width", async ({ page }) => {
    const fullLabel = "Microsoft Foundry Engineering, AI Platform, Agent Operations, and Cloud Infrastructure Updates";
    await page.setViewportSize({ width: 768, height: 900 });
    await page.goto("/");
    await expect(page.locator(".banner-right")).toBeHidden();
    await page.evaluate(async () => {
      await document.fonts.ready;
      await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    });
    await page.locator(".featured-src").evaluate((source) => {
      const fullLabel = "Microsoft Foundry Engineering, AI Platform, Agent Operations, and Cloud Infrastructure Updates";
      const label = source.querySelector("[data-source-disclosure-label]");
      if (label) label.textContent = fullLabel;
      const full = source.querySelector("[data-source-disclosure-full]");
      if (full) full.textContent = fullLabel;
    });

    const featuredDisclosure = page.locator(".featured-src.source-disclosure");
    const featuredTrigger = featuredDisclosure.locator("[data-source-disclosure-trigger]");
    const featuredPanel = featuredDisclosure.locator(".source-disclosure-panel");
    const featuredTabletTarget = await featuredTrigger.boundingBox();
    expect(featuredTabletTarget, "tablet Featured source disclosure target should exist").not.toBeNull();
    expect(featuredTabletTarget!.width).toBeGreaterThanOrEqual(44);
    expect(featuredTabletTarget!.height).toBeGreaterThanOrEqual(44);
    await expect(featuredDisclosure).not.toHaveAttribute("open", "");
    await expect(featuredPanel).toBeHidden();
    await featuredTrigger.focus();
    await expect(featuredTrigger).toBeFocused();
    const focusStyle = await featuredTrigger.evaluate((el) => {
      const style = getComputedStyle(el);
      return {
        color: style.outlineColor,
        style: style.outlineStyle,
        width: Number.parseFloat(style.outlineWidth),
      };
    });
    expect(focusStyle.style).not.toBe("none");
    expect(focusStyle.width).toBeGreaterThanOrEqual(2);
    expect(focusStyle.color).not.toBe("rgba(0, 0, 0, 0)");
    await page.keyboard.press("Enter");
    await expect(featuredDisclosure).toHaveAttribute("open", "");
    await expect(featuredPanel).toBeVisible();
    await expect(featuredDisclosure.locator("[data-source-disclosure-full]")).toHaveText(fullLabel);
    await expect(featuredPanel.locator(".source-disclosure-authority")).not.toHaveText("");
    await expect(featuredPanel.locator(".source-disclosure-link")).toHaveAttribute(
      "href",
      /^https:\/\//,
    );
    await expect(featuredPanel.locator(".source-disclosure-link")).toHaveAttribute(
      "rel",
      /noopener/,
    );
    await page.keyboard.press("Enter");
    await expect(featuredDisclosure).not.toHaveAttribute("open", "");
    await expect(featuredPanel).toBeHidden();
    await page.keyboard.press("Space");
    await expect(featuredDisclosure).toHaveAttribute("open", "");
    await expect(featuredPanel).toBeVisible();
    await page.keyboard.press("Space");
    await expect(featuredDisclosure).not.toHaveAttribute("open", "");
    await expect(featuredPanel).toBeHidden();

    // Top-3 source names are plain text since 2026-12-15: the card itself is
    // the entry link, so the ranked source disclosure (and its outbound link)
    // was removed. The full name stays available as the label's title.
    await expect(page.locator(".top-rank .source-disclosure")).toHaveCount(0);
    const rankedSource = page.locator(".top-rank-item .rank-source").first();
    const rankedSourceLabel = (await rankedSource.textContent())?.trim();
    expect(rankedSourceLabel, "tablet ranked source name is rendered").toBeTruthy();
    await expect(rankedSource).toHaveAttribute("title", new RegExp(`^${rankedSourceLabel!.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} · `));

    for (const lang of ["ja", "en"] as const) {
      await page.locator(`.lang-btn[data-lang="${lang}"]`).click();
      await page.evaluate(
        () => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))),
      );
      const metrics = await page.evaluate(() => {
        window.scrollTo({ top: 0, behavior: "instant" });
        const banner = document.querySelector(".banner-inner")?.getBoundingClientRect();
        const main = document.querySelector(".layout main")?.getBoundingClientRect();
        // The ranked source disclosure this test used to click (which also
        // scrolled the panel into view) was removed on 2026-12-15, so the
        // panel is brought into view explicitly before it is measured.
        const topRankElement = document.querySelector(".top-rank");
        topRankElement?.scrollIntoView({ block: "center", behavior: "instant" });
        const topRank = topRankElement?.getBoundingClientRect();
        const footer = document.querySelector(".footer-bar")?.getBoundingClientRect();
        const featuredMeta = document.querySelector(".featured-meta")?.getBoundingClientRect();
        const featuredSource = document.querySelector<HTMLElement>(
          ".featured-src .source-disclosure-label",
        );
        const sourceLabels = Array.from(
          document.querySelectorAll<HTMLDetailsElement>(".featured-src.source-disclosure, .rank-source.source-disclosure"),
        );
        return {
          bannerHeight: banner?.height ?? Number.POSITIVE_INFINITY,
          mainY: main?.y ?? Number.POSITIVE_INFINITY,
          topRankTop: topRank?.top ?? Number.NEGATIVE_INFINITY,
          topRankBottom: topRank?.bottom ?? Number.POSITIVE_INFINITY,
          visibleBottom: Math.min(window.innerHeight, footer?.top ?? window.innerHeight),
          footerHeight: footer?.height ?? Number.POSITIVE_INFINITY,
          featuredMetaHeight: featuredMeta?.height ?? Number.POSITIVE_INFINITY,
          featuredSourceClipped: !!featuredSource
            && featuredSource.scrollWidth > featuredSource.clientWidth
            && getComputedStyle(featuredSource).textOverflow === "ellipsis",
          sourceLabelsRecoverable: sourceLabels.length > 0
            && sourceLabels.every((root) => {
              const visible = root.querySelector("[data-source-disclosure-label]")?.textContent?.trim();
              const full = root.querySelector("[data-source-disclosure-full]")?.textContent?.trim();
              return root.getAttribute("title") === null && !!visible && visible === full;
            }),
          overflow: document.documentElement.scrollWidth - window.innerWidth,
        };
      });
      expect(metrics.bannerHeight).toBeLessThanOrEqual(320);
      expect(metrics.mainY).toBeLessThanOrEqual(500);
      expect(metrics.footerHeight, `${lang}: tablet footer stays on one line`).toBeLessThanOrEqual(36);
      expect(metrics.featuredMetaHeight, `${lang}: tablet Featured metadata stays within two rows`).toBeLessThanOrEqual(50);
      expect(metrics.featuredSourceClipped, `${lang}: long Featured source labels use ellipsis instead of adding rows`).toBe(true);
      expect(metrics.sourceLabelsRecoverable, `${lang}: truncated source labels expose their full value`).toBe(true);
      // The picture-card Top-3 (2026-12-15) still fits one tablet viewport,
      // clear of the fixed footer, once it is scrolled into view.
      expect(metrics.topRankTop, `${lang}: tablet ranked Top-3 starts inside the viewport`).toBeGreaterThanOrEqual(0);
      expect(metrics.topRankBottom, `${lang}: tablet ranked Top-3 keeps a safe gap above the fixed footer`).toBeLessThanOrEqual(
        metrics.visibleBottom - 8,
      );
      expect(metrics.overflow, `${lang}: page should not overflow horizontally`).toBeLessThanOrEqual(0);
    }

    await page.setViewportSize({ width: 390, height: 844 });
    await expect(featuredPanel).toBeHidden();
    const mobileTarget = await featuredTrigger.boundingBox();
    expect(mobileTarget, "mobile source disclosure target should exist").not.toBeNull();
    expect(mobileTarget!.width, "mobile source disclosure target should be at least 44px wide").toBeGreaterThanOrEqual(44);
    expect(mobileTarget!.height, "mobile source disclosure target should be at least 44px high").toBeGreaterThanOrEqual(44);
    await featuredTrigger.click();
    await expect(featuredDisclosure).toHaveAttribute("open", "");
    await expect(featuredPanel).toBeVisible();
    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth))
      .toBe(true);
    await featuredTrigger.click();
    await expect(featuredDisclosure).not.toHaveAttribute("open", "");
    await expect(featuredPanel).toBeHidden();
  });

  test("skip link is keyboard visible and focuses content start", async ({ page }) => {
    await page.goto("/");
    const skip = page.locator(".skip-link");
    await page.keyboard.press("Tab");
    await expect(skip).toBeFocused();
    const transitionDuration = await skip.evaluate((el) => getComputedStyle(el).transitionDuration);
    expect(transitionDuration, "skip link should not animate into view").not.toContain("0.2s");
    const top = await skip.evaluate((el) => Number.parseFloat(getComputedStyle(el).top));
    expect(top, "skip link should be fully visible immediately on focus").toBeGreaterThanOrEqual(0);
    await page.keyboard.press("Enter");
    const contentStart = page.locator("#content-start");
    await expect(contentStart).toBeFocused();
    await expect(contentStart).not.toHaveAttribute("aria-label");
  });

  test("status page renders worker and source health", async ({ page }) => {
    await page.goto("/status/");

    await expect(page.locator(".page-hero #status-heading")).toBeVisible();
    await expect(page.locator("#worker-health-heading")).toBeVisible();
    await expect(page.locator("#source-health-heading")).toBeVisible();
    const workerHealthSection = page.locator(".status-hero");
    await expect(workerHealthSection).toBeVisible();
    await expect(workerHealthSection).not.toHaveAttribute("hidden", "");
    await expect(workerHealthSection).toHaveAttribute("aria-labelledby", "worker-health-heading");
    await expect(workerHealthSection).toHaveAttribute("aria-describedby", "worker-health-summary");
    const runStatus = await workerHealthSection.getAttribute("data-run-status");
    const runState = await workerHealthSection.getAttribute("data-run-state");
    expect(runStatus).toMatch(/^(ok|warn|err)$/);
    expect(runState).toMatch(/^(healthy|missing|late|failed|degraded)$/);
    await expect(workerHealthSection).not.toHaveAttribute("data-source-activity-status");
    const expectedRunTone = {
      healthy: "ok",
      missing: "warn",
      late: "err",
      failed: "err",
      degraded: "warn",
    } as const;
    expect(runStatus).toBe(expectedRunTone[runState as keyof typeof expectedRunTone]);
    await expect(workerHealthSection).toHaveClass(new RegExp(`\\bstatus-hero-${runStatus}\\b`));
    await expect(page.locator(".page-hero")).toHaveClass(
      new RegExp(`\\bpage-hero-status-${runStatus}\\b`),
    );
    await expect(page.locator("#worker-health-summary")).not.toBeEmpty();
    const statusHeroMetrics = page.locator(".page-hero-metric");
    await expect(statusHeroMetrics).toHaveCount(6);
    const statusHeroLabels = await statusHeroMetrics
      .locator(":scope > span > .i18n-ja")
      .allTextContents();
    expect(statusHeroLabels.map((label) => label.trim())).toEqual([
      "稼働状態",
      "収集エラー",
      "要約待ち",
      "本文待ち",
      "直近収集",
      "サイト更新",
    ]);
    const statusHeroValues = await statusHeroMetrics
      .locator(":scope > strong")
      .allTextContents();
    expect(statusHeroValues.every((value) => value.trim().length > 0 && !/NaN|undefined/.test(value))).toBe(true);
    const statusMetricScopes = await statusHeroMetrics.evaluateAll((metrics) =>
      metrics.map((metric) => ({
        scope: metric.getAttribute("data-metric-scope"),
        detail: metric.querySelector(".page-hero-metric-detail")?.textContent?.trim(),
      })),
    );
    expect(statusMetricScopes.every((metric) => Boolean(metric.scope && metric.detail))).toBe(true);
    await expect(page.locator('[data-health-scope="summary-queue"]')).toContainText("AI要約 Queue");
    const collectionMetric = page.locator('[data-health-scope="latest-batch"]');
    await expect(collectionMetric).toContainText(/\d+\/\d+/);
    await expect(page.locator('[data-health-scope="collection-run"]')).toHaveCount(1);
    await expect(page.locator('[data-health-domain="summary-queue"]')).toHaveCount(1);
    const summaryQueueMetric = page.locator('[data-health-scope="summary-queue"]');
    const bodyQueueMetric = page.locator('[data-health-scope="body-queue"]');
    await expect(summaryQueueMetric).toHaveCount(1);
    await expect(bodyQueueMetric).toHaveCount(1);
    await expect(page.locator('[data-health-scope="latest-run-enrichment-budget"]')).toHaveCount(1);
    await expect(page.locator('[data-health-scope="published-artifact"]')).toHaveCount(1);
    await expect(collectionMetric.locator("small > .i18n-en")).toHaveText(
      /batch \d+\/\d+ · \d+ registered sources/,
    );
    const summaryQueueMode = await summaryQueueMetric.getAttribute("data-summary-queue-mode");
    const summaryQueueState = await summaryQueueMetric.getAttribute("data-summary-queue-state");
    const bodyQueueMode = await bodyQueueMetric.getAttribute("data-body-queue-mode");
    const bodyQueueState = await bodyQueueMetric.getAttribute("data-body-queue-state");
    const bodyQueueMerged = await bodyQueueMetric.getAttribute("data-body-queue-merged");
    const bodyQueueEnqueued = await bodyQueueMetric.getAttribute("data-body-queue-enqueued");
    const bodyQueueEnqueueCap = await bodyQueueMetric.getAttribute("data-body-queue-enqueue-cap");
    const bodyBudgetExcluded = await bodyQueueMetric.getAttribute("data-body-queue-budget-excluded-count");
    expect(summaryQueueMode).toMatch(/^(enabled|disabled|missing-binding|error|unknown)$/);
    expect(summaryQueueState).toMatch(
      /^(active|clear|waiting-for-run|paused|unavailable|error|unknown)$/,
    );
    expect(bodyQueueMode).toMatch(/^(enabled|disabled|missing-binding|error|unknown)$/);
    expect(bodyQueueState).toMatch(
      /^(active|clear|waiting-for-run|paused|unavailable|error|unknown)$/,
    );
    if (["missing", "late", "failed"].includes(runState ?? "") && summaryQueueMode === "enabled") {
      expect(summaryQueueState).toBe("waiting-for-run");
      await expect(summaryQueueMetric).toHaveAttribute("data-health-tone", "neutral");
      await expect(summaryQueueMetric).not.toHaveClass(/\b(?:warn|err)\b/);
      await expect(summaryQueueMetric.locator("small > .i18n-en")).toContainText(
        "waiting for a successful run",
      );
    }
    if (["missing", "late", "failed"].includes(runState ?? "") && bodyQueueMode === "enabled") {
      expect(bodyQueueState).toBe("waiting-for-run");
      await expect(bodyQueueMetric).toHaveAttribute("data-health-tone", "neutral");
      await expect(bodyQueueMetric).not.toHaveClass(/\b(?:warn|err)\b/);
      await expect(bodyQueueMetric.locator("small > .i18n-en")).toContainText(
        "waiting for a successful run",
      );
    }
    if (bodyQueueMode !== "enabled") {
      await expect(bodyQueueMetric.locator("strong")).toHaveText("n/a");
      await expect(bodyQueueMetric).not.toHaveAttribute("data-body-queue-state", "clear");
    } else {
      await expect(bodyQueueMetric.locator("strong")).toHaveText(/^\d+$/);
      if (bodyQueueMerged !== "unknown") {
        await expect(bodyQueueMetric.locator("small > .i18n-ja")).toContainText(
          `本文ファイル反映 +${bodyQueueMerged}`,
        );
        await expect(bodyQueueMetric.locator("small > .i18n-en")).toContainText(
          `applied to body file +${bodyQueueMerged}`,
        );
      }
      if (bodyQueueEnqueueCap !== "unknown" && (!bodyBudgetExcluded || bodyBudgetExcluded === "unknown" || bodyBudgetExcluded === "0")) {
        await expect(bodyQueueMetric.locator("small > .i18n-ja")).toContainText(
          `上限 ${bodyQueueEnqueueCap}件/run基準`,
        );
        await expect(bodyQueueMetric.locator("small > .i18n-en")).toContainText(
          `based on a ${bodyQueueEnqueueCap}/run cap`,
        );
      }
      if (bodyBudgetExcluded && bodyBudgetExcluded !== "unknown" && Number(bodyBudgetExcluded) > 0) {
        await expect(bodyQueueMetric).toHaveAttribute("data-body-queue-drain-hours", "unknown");
        await expect(bodyQueueMetric.locator("small > .i18n-ja")).toContainText(
          `保存容量の上限で ${bodyBudgetExcluded} 件は本文生成対象外`,
        );
        await expect(bodyQueueMetric.locator("small > .i18n-en")).toContainText(
          `storage limit excludes ${bodyBudgetExcluded} from explainer generation`,
        );
        await expect(bodyQueueMetric.locator("[data-body-queue-cap-ja]")).toHaveText("");
      }
      if (bodyQueueEnqueued === "unknown") {
        await expect(bodyQueueMetric.locator("small > .i18n-ja")).toContainText(
          "送信件数 未計測",
        );
        await expect(bodyQueueMetric.locator("small > .i18n-en")).toContainText(
          "enqueue count not measured",
        );
      }
    }
    await expect(bodyQueueMetric.locator("small > .i18n-ja")).not.toContainText("回収 +");
    await expect(bodyQueueMetric.locator("small > .i18n-en")).not.toContainText("merged +");
    const enrichmentBudgetMetric = page.locator('[data-health-scope="latest-run-enrichment-budget"]');
    const enrichmentBudgetState = await enrichmentBudgetMetric.getAttribute("data-telemetry-state");
    expect(enrichmentBudgetState).toMatch(/^(recorded|not-recorded)$/);
    if (enrichmentBudgetState === "recorded") {
      await expect(enrichmentBudgetMetric).toContainText("直近runの生成枠 (合計)");
      await expect(enrichmentBudgetMetric.locator("strong")).toHaveText(/^\s*\d+\/\d+\s*$/);
      await expect(enrichmentBudgetMetric.locator("small > .i18n-ja")).toContainText(
        /合計 \d+ 件 \/ 上限 \d+ 件/,
      );
      if (bodyQueueEnqueued === "unknown") {
        await expect(enrichmentBudgetMetric.locator("small > .i18n-ja")).toContainText("本文 未記録");
        await expect(enrichmentBudgetMetric.locator("small > .i18n-en")).toContainText("bodies not recorded");
      }
    } else {
      await expect(enrichmentBudgetMetric.locator("strong > .i18n-en")).toHaveText("Not recorded");
      await expect(enrichmentBudgetMetric.locator("small > .i18n-en")).toContainText(
        "This published snapshot does not include",
      );
    }
    const limitedFilter = page.locator('[data-source-filter="limited"]');
    const allFilter = page.locator('[data-source-filter="all"]');
    const sourceRows = page.locator("#source-health-list .source-item");
    const visibleSourceRows = page.locator("#source-health-list .source-item:not([hidden])");
    const limitedCount = Number(await limitedFilter.getAttribute("data-source-count"));
    const expectedInitialCount = limitedCount > 0 ? limitedCount : await sourceRows.count();
    await expect(limitedFilter).toBeVisible();
    await expect(limitedFilter).toHaveAttribute("aria-pressed", limitedCount > 0 ? "true" : "false");
    await expect(allFilter).toBeVisible();
    await expect(allFilter).toHaveAttribute("aria-pressed", limitedCount > 0 ? "false" : "true");
    await expect(page.locator('[data-category-filter="all"]')).toBeVisible();
    await expect(visibleSourceRows).toHaveCount(expectedInitialCount);
    await expect(page.locator("#source-health-list .source-item:visible")).toHaveCount(expectedInitialCount);
    await expect(page.locator("[data-visible-source-count]").first()).toHaveText(
      String(expectedInitialCount),
    );
    await expect(visibleSourceRows.first().locator(".source-reason-line")).toBeVisible();
    await expect(visibleSourceRows.first()).toHaveAttribute(
      "data-state-source",
      "published-snapshot",
    );
    await expect(page.locator(".status-note[data-state-source='published-snapshot']")).toBeVisible();
    const sourceActivityCopy = await visibleSourceRows.first().locator(
      ".source-reason-line, .source-latest-age",
    ).allInnerTexts();
    expect(sourceActivityCopy.join(" ")).not.toMatch(/\d+(?:(?:m|h|d|w|mo|y) ago|(?:分|時間|日|週間|か月|年)前)/);
    await expect(visibleSourceRows.first().locator(".source-status-badge")).toContainText(
      /最近掲載あり|低活動|長期非掲載|未収録/,
    );
    await expect(visibleSourceRows.first().locator(".source-meta-line")).not.toContainText(/tier|stale\s*>/i);
    await expect(visibleSourceRows.first().locator(".source-latest-line")).toBeVisible();
    await expect(visibleSourceRows.first().locator(".source-time-block")).toHaveAttribute(
      "data-live-entry-count",
      /^\d+$/,
    );
    await expect(page.locator(".source-threshold-note .i18n-ja")).toContainText(
      /Blog 42h \/ 7d.*Community 7d \/ 30d.*Release 30d \/ 120d.*Research 14d \/ 60d/,
    );
    await expect(page.locator(".source-threshold-note .i18n-ja")).toContainText(
      "1値目までが「最近掲載あり」、2値目までが「低活動」",
    );
    await expect(limitedFilter.locator(".i18n-ja")).toHaveText("要確認");
    await expect(visibleSourceRows.first().locator(".source-time-block strong .i18n-ja")).toContainText(
      /^掲載 \d+件$/,
    );
    await expect(page.locator(".source-summary-card").filter({ hasText: "最近掲載あり率" })).toHaveCount(1);
    const sourceActivityStates = await sourceRows.evaluateAll((rows) =>
      rows.map((row) => row.getAttribute("data-source-activity-status")),
    );
    expect(sourceActivityStates.every((state) =>
      ["recent", "low-activity", "long-inactive", "not-listed"].includes(state ?? ""))).toBe(true);
    await expect(page.locator("#source-health-list")).not.toContainText(
      /正常|更新遅延|要確認|障害検出|failed source/i,
    );
    const sourceCoverage = page.locator('[data-health-scope="publication-activity"]');
    const coverageMetrics = await sourceCoverage.evaluate((element) => ({
      healthy: Number(element.getAttribute("data-healthy-source-count")),
      evaluated: Number(element.getAttribute("data-evaluated-source-count")),
      registered: Number(element.getAttribute("data-registered-source-count")),
      notListed: Number(element.getAttribute("data-not-listed-source-count")),
      percentage: Number(element.getAttribute("data-health-percentage")),
    }));
    expect(coverageMetrics.evaluated).toBeGreaterThan(0);
    expect(coverageMetrics.healthy).toBeLessThanOrEqual(coverageMetrics.evaluated);
    expect(coverageMetrics.evaluated).toBeLessThanOrEqual(coverageMetrics.registered);
    expect(coverageMetrics.evaluated + coverageMetrics.notListed).toBe(coverageMetrics.registered);
    expect(coverageMetrics.percentage).toBe(
      Math.round((coverageMetrics.healthy / coverageMetrics.evaluated) * 100),
    );
    await expect(sourceCoverage.locator("p > .i18n-ja")).toHaveText(
      new RegExp(
        `登録\\s*${coverageMetrics.registered}\\s*ソース.*`
        + `評価できる\\s*${coverageMetrics.evaluated}\\s*ソース中\\s*`
        + `${coverageMetrics.healthy}\\s*ソース.*未収録\\s*${coverageMetrics.notListed}\\s*ソース`,
      ),
    );
    const collectionFailures = page.locator('[data-health-scope="collection-failures"]');
    const collectionFailureCountValue = await collectionFailures.getAttribute(
      "data-collection-failure-count",
    );
    const collectionTelemetryState = await collectionFailures.getAttribute(
      "data-collection-telemetry-state",
    );
    if (collectionTelemetryState === "unavailable") {
      expect(collectionFailureCountValue).toBe("unknown");
      await expect(collectionFailures.locator("strong")).toContainText(/記録なし|Not recorded/);
      await expect(collectionFailures).not.toContainText(/すべて成功|completed successfully/);
    } else {
      expect(collectionTelemetryState).toBe("available");
      const collectionFailureCount = Number(collectionFailureCountValue);
      expect(collectionFailureCount).toBeGreaterThanOrEqual(0);
      if (collectionFailureCount === 0) {
        await expect(collectionFailures.locator("strong")).toContainText(/なし|None/);
      } else {
        await expect(collectionFailures.locator(".collection-failure-list li")).toHaveCount(
          collectionFailureCount,
        );
      }
    }
    const summaryServiceSnapshot = page.locator(
      '.status-detail-grid > [data-health-scope="ai-summary-service"]',
    );
    await expect(summaryServiceSnapshot).toHaveAttribute(
      "data-state-source",
      "published-snapshot",
    );
    await expect(summaryServiceSnapshot).toHaveAttribute(
      "data-observed-at",
      /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/,
    );
    await expect(summaryServiceSnapshot.locator("strong > .i18n-en")).toContainText(
      /^Last run: /,
    );
    await expect(summaryServiceSnapshot.locator("small > .i18n-en")).toContainText(
      /Published snapshot:\s+/,
    );

    // The page identity stays concise; operational state belongs to the metric cards and footer.
    await expect(page.locator(".page-hero #status-heading")).toHaveText("Status");
    await expect(page.locator(".page-hero .page-count")).toHaveCount(0);
    const stateLabels = {
      healthy: "OK",
      missing: "NO DATA",
      late: "DELAYED",
      failed: "FAILED",
      degraded: "DEGRADED",
    } as const;
    const expectedStateLabel = stateLabels[runState as keyof typeof stateLabels];
    const expectedTone = expectedRunTone[runState as keyof typeof expectedRunTone];
    await expect(page.getByRole("contentinfo")).toHaveCount(1);
    const footerRunLink = page.locator("footer .footer-run-link");
    await expect(footerRunLink).toHaveAttribute("href", "/status");
    await expect(footerRunLink).toHaveAttribute("data-run-state", runState!);
    const footerStateCopy = {
      healthy: "正常に更新中",
      missing: "更新記録なし",
      late: "更新が遅れています",
      failed: "直近の更新が失敗",
      degraded: "一部の更新に遅れ",
    } as const;
    await expect(footerRunLink.locator("strong .i18n-ja")).toHaveText(
      footerStateCopy[runState as keyof typeof footerStateCopy],
    );
    await expect(footerRunLink).not.toHaveAttribute("aria-label");
    await expect(footerRunLink).toHaveAttribute(
      "title",
      new RegExp(`^collection health: run ${expectedStateLabel.toLowerCase()}\\.`, "i"),
    );
    await expect(footerRunLink).toHaveAccessibleName(
      new RegExp(footerStateCopy[runState as keyof typeof footerStateCopy]),
    );
    const footerRunDetail = await footerRunLink.getAttribute("data-run-detail");
    expect(footerRunDetail).toBeTruthy();
    const footerDot = footerRunLink.locator(".dot");
    await expect(footerDot).toHaveAttribute("data-run-tone", expectedTone);
    await expect(footerDot).toHaveClass(new RegExp(`\\bdot\\b.*\\b${expectedTone}\\b`));
    await expect(footerRunLink.locator(".mono")).toHaveCount(0);
    await expect(footerRunLink).toHaveAttribute("data-body-queue-backlog", /^(unknown|\d+)$/);
    const lastRunTime = footerRunLink.locator("time.footer-run-time");
    await expect(lastRunTime).toHaveCount(1);
    await expect(lastRunTime).toHaveAttribute(
      "datetime",
      /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/,
    );
    await expect(lastRunTime).toContainText(/\S+/);
    await expect(page.locator(".footer-bar .item.mono")).toHaveCount(0);
    await expect(page.locator(".page-hero-copy > p > .i18n-ja")).toContainText("収集、AI要約、AI解説本文");
    await page.locator('.lang-btn[data-lang="en"]').click();
    await expect(page.locator(".page-hero-copy > p > .i18n-en")).toBeVisible();
    await expect(page.locator(".page-hero-copy > p > .i18n-en")).toContainText("Check collection, AI summaries");
    await expect(page.locator("#worker-health-heading > .i18n-en")).toContainText("Collection and enrichment health");
    await expect(visibleSourceRows.first().locator(".source-status-badge > .i18n-en")).toContainText(
      /Recently listed|Low activity|Long inactive|Not listed/,
    );
    await expect(visibleSourceRows.first().locator(".source-reason-line > .i18n-en")).toContainText(
      /latest listing in this published snapshot|No listed entry is available/i,
    );
    await expect(visibleSourceRows.first().locator(".source-latest-line > .i18n-en")).toContainText(
      /Latest article/,
    );
  });

  test("status reaction config health shows configured (ok) when every dependency resolves true", async ({
    page,
  }) => {
    await page.route("**/api/reactions/config", async (route) => {
      expect(route.request().method(), "reaction config health check uses GET").toBe("GET");
      // Small artificial delay so the SSR-neutral "checking" state is observable
      // before the progressive-enhancement fetch resolves, without racing it.
      await new Promise((resolve) => setTimeout(resolve, 1_000));
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          config: {
            databaseBinding: true,
            hmacSecret: true,
            turnstileSecret: true,
            publicSiteKey: true,
            configured: true,
          },
        }),
      });
    });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/status/");

    const card = reactionConfigCard(page);
    await expect(card).toHaveAttribute("data-reaction-config-state", "checking");
    await expect(card.locator("[data-reaction-config-label] > .i18n-ja")).toHaveText("確認中");

    await expect(card).toHaveAttribute("data-reaction-config-state", "configured", { timeout: 5_000 });
    await expect(card.locator("[data-reaction-config-label] > .i18n-ja")).toHaveText("設定済み");
    await expect(card.locator("[data-reaction-config-label] > .i18n-en")).toHaveText("Configured");
    await expect(card.locator("[data-reaction-config-detail] > .i18n-ja")).toContainText(
      "すべて揃っています",
    );
    // The per-secret checklist was removed from the public page (site audit):
    // readers see only the overall state; nothing names a secret.
    await expect(card.locator("[data-reaction-config-flag]")).toHaveCount(0);
    await expect(card).toHaveClass(/reaction-config-card/);
    const beforeColor = await card.evaluate(
      (element) => getComputedStyle(element, "::before").backgroundColor,
    );
    expect(beforeColor).not.toBe("");
  });

  test("status reaction config health shows a neutral not-configured breakdown, never ERR, when partial", async ({
    page,
  }) => {
    await routeReactionConfig(page, {
      config: {
        databaseBinding: true,
        hmacSecret: false,
        turnstileSecret: false,
        publicSiteKey: false,
        configured: false,
      },
    });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/status/");

    const card = reactionConfigCard(page);
    await expect(card).toHaveAttribute("data-reaction-config-state", "not-configured");
    await expect(card.locator("[data-reaction-config-label] > .i18n-ja")).toHaveText("未設定");
    // Public copy stays generic — no secret is named (site audit).
    await expect(card.locator("[data-reaction-config-detail] > .i18n-ja")).toHaveText("匿名いいねは現在利用できません。");
    await expect(card.locator("[data-reaction-config-detail] > .i18n-ja")).not.toContainText("シークレット");
    await expect(card.locator("[data-reaction-config-label] > .i18n-en")).toHaveText("Not configured");

    // "neutral, not ERR": the not-configured state must never carry a warn/err tone class
    // or color — this is an optional feature that degrades safely, not an incident.
    await expect(card).not.toHaveClass(/\berr\b/);
    await expect(card).not.toHaveClass(/\bwarn\b/);
    await expect(card).not.toHaveClass(/tone-error/);
    await expect(card).not.toHaveClass(/tone-warn/);
  });

  test("status reaction config health distinguishes endpoint unavailable from not-configured", async ({
    page,
  }) => {
    await page.route("**/api/reactions/config", async (route) => {
      await route.abort("failed");
    });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/status/");

    const card = reactionConfigCard(page);
    await expect(card).toHaveAttribute("data-reaction-config-state", "unavailable");
    await expect(card.locator("[data-reaction-config-label] > .i18n-ja")).toHaveText("確認できません");
    await expect(card.locator("[data-reaction-config-label] > .i18n-en")).toHaveText(
      "Check unavailable",
    );
    // Distinct wording from the resolved not-configured state (asserted above) so an
    // operator can tell "we don't know" apart from "we checked and it's missing".
    await expect(card.locator("[data-reaction-config-label] > .i18n-en")).not.toHaveText(
      "Not configured",
    );
    await expect(card.locator("[data-reaction-config-detail] > .i18n-en")).toContainText(
      "may be a network or temporary issue",
    );
    // Unresolved: the itemized flag breakdown never appears when we couldn't check at all.
    await expect(card).not.toHaveClass(/\berr\b/);
    await expect(card).not.toHaveClass(/\bwarn\b/);
  });

  test("status reaction config health never exposes secret or key values in the page", async ({
    page,
  }) => {
    const marker = "MARKER-SECRET-VALUE-DO-NOT-RENDER-1234567890";
    await routeReactionConfig(page, {
      config: {
        databaseBinding: true,
        hmacSecret: true,
        turnstileSecret: true,
        publicSiteKey: true,
        configured: true,
        // A malicious/misbehaving endpoint might try to smuggle a value through an
        // unexpected field; the client only ever reads the four known booleans.
        leakedHmacSecret: marker,
        leakedTurnstileSecret: marker,
      },
    });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/status/");

    const card = reactionConfigCard(page);
    await expect(card).toHaveAttribute("data-reaction-config-state", "configured");
    const pageContent = await page.content();
    expect(pageContent).not.toContain(marker);
  });

  test("status reaction config health has accessible descriptions without live-region misuse", async ({
    page,
  }) => {
    await routeReactionConfig(page, {
      config: {
        databaseBinding: false,
        hmacSecret: false,
        turnstileSecret: false,
        publicSiteKey: false,
        configured: false,
      },
    });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/status/");

    const card = reactionConfigCard(page);
    await expect(card).toHaveAttribute("data-reaction-config-state", "not-configured");
    const heading = card.locator("h3.rail-title");
    await expect(heading).toHaveAttribute("id", "reaction-config-heading");
    await expect(card).toHaveAttribute("aria-labelledby", "reaction-config-heading");
    await expect(card).toHaveAttribute("aria-describedby", "reaction-config-detail");
    await expect(card.locator("#reaction-config-detail")).toHaveCount(1);
    // This card resolves once on load; it must not misuse aria-live as if it were a
    // continuously-updating live region.
    await expect(card).not.toHaveAttribute("aria-live");
    await expect(card.locator("[data-reaction-config-label]")).not.toHaveAttribute("aria-live");
    await expect(card.locator("[data-reaction-config-detail]")).not.toHaveAttribute("aria-live");

    await page.locator('.lang-btn[data-lang="en"]').click();
    await expect(card.locator("[data-reaction-config-label] > .i18n-en")).toBeVisible();
    await expect(card.locator("[data-reaction-config-label] > .i18n-ja")).toBeHidden();
  });

  test("status reaction config health resolves without page overflow on mobile (390px)", async ({
    page,
  }) => {
    await routeReactionConfig(page, {
      config: {
        databaseBinding: true,
        hmacSecret: false,
        turnstileSecret: true,
        publicSiteKey: false,
        configured: false,
      },
    });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/status/");

    // The whole `.status-insights` rail (every card in it, not just this one) is
    // intentionally hidden below 1181px in this app's responsive layout, so the
    // reaction-config card is expected to be non-visible here too — this asserts
    // that it still resolves cleanly off-screen (correct state, no overflow) rather
    // than asserting a visibility contract this rail has never had on mobile.
    const card = reactionConfigCard(page);
    await expect(card).toHaveAttribute("data-reaction-config-state", "not-configured");
    await expect(page.locator("aside.status-insights")).toBeHidden();
    await expect(page.locator("#worker-health-heading")).toBeVisible();
    await expect(page.locator("#source-health-heading")).toBeVisible();
    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth))
      .toBe(true);
  });

  test("status publication activity action targets visible main content on mobile", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/status/");

    const action = page.locator('.page-hero-actions a[href="#source-health-heading"]');
    await expect(action).toHaveCount(1);
    await action.evaluate((link: HTMLAnchorElement) => link.click());
    await expect(page).toHaveURL(/\/status\/?#source-health-heading$/);

    const target = page.locator("#source-health-heading");
    await expect(target).toBeVisible();
    expect(await target.evaluate((element) => element.closest("aside") === null)).toBe(true);
    await expect(page.locator("#source-health-list [data-source-activity-status]")).not.toHaveCount(0);
    await expect(page.locator("#attention-list, #attention-list-mobile")).toHaveCount(0);
    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth))
      .toBe(true);
  });

  test("status category insight yields to content until the right rail is available", async ({ page }) => {
    for (const width of [901, 1024, 1100, 1180]) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto("/status/");
      await expect(page.locator("aside.status-insights"), `${width}px keeps the right rail collapsed`).toBeHidden();
      await expect
        .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth))
        .toBe(true);
    }

    for (const width of [1181, 1280, 1359, 1360]) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto("/status/");
      await expect(page.locator("aside.status-insights"), `${width}px shows the status insight rail`).toBeVisible();
      const layoutColumns = await page.locator(".layout").evaluate((layout) =>
        getComputedStyle(layout).gridTemplateColumns.split(" ").filter(Boolean).length,
      );
      expect(layoutColumns, `${width}px keeps the three-column status hierarchy`).toBe(3);
      await expect
        .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth))
        .toBe(true);
    }

    await expect(page.locator(".category-health-list li").first()).toBeVisible();
    await expect(page.locator("aside.status-insights h3.rail-title")).toHaveCount(6);
    await expect(page.locator("aside.status-insights div.rail-title")).toHaveCount(0);
    await expect
      .poll(() =>
        page.locator("aside.status-insights").evaluate((element) => getComputedStyle(element).position),
      )
      .toBe("static");

    const geometry = await page.evaluate(() => {
      const items = Array.from(document.querySelectorAll<HTMLElement>(".category-health-list li"));
      return {
        overflow: document.documentElement.scrollWidth - window.innerWidth,
        items: items.map((item) => {
          const itemRect = item.getBoundingClientRect();
          const detailRect = item.querySelector("small")?.getBoundingClientRect();
          if (!detailRect) {
            throw new Error("status category row is missing its detail geometry");
          }
          return {
            itemLeft: itemRect.left,
            itemRight: itemRect.right,
            detailLeft: detailRect.left,
            detailRight: detailRect.right,
          };
        }),
      };
    });

    expect(geometry.overflow, "status page must not overflow horizontally").toBeLessThanOrEqual(0);
    expect(geometry.items.length).toBeGreaterThan(0);
    for (const item of geometry.items) {
      expect(item.detailLeft).toBeGreaterThanOrEqual(item.itemLeft - 1);
      expect(item.detailRight).toBeLessThanOrEqual(item.itemRight + 1);
    }

    await expect(
      page.locator(".status-insight-card:has(.category-health-list) .rail-title > .i18n-en"),
    ).toContainText("up to 8");
    await page.locator('.lang-btn[data-lang="en"]').click();
    await expect(page.locator(".category-health-list small > .i18n-en").first()).toContainText("not listed");
  });

  test("status separates publication inactivity from collection failures", async ({ page }) => {
    await page.goto("/status/");
    await expect(page.locator("#attention-list, #attention-list-mobile")).toHaveCount(0);

    const longInactiveRows = page.locator(
      '.source-item[data-source-activity-status="long-inactive"]',
    );
    for (let index = 0; index < await longInactiveRows.count(); index++) {
      const row = longInactiveRows.nth(index);
      await expect(row).not.toHaveAttribute("data-source-status");
      await expect(row.locator(".source-status-badge")).toContainText(/長期非掲載|Long inactive/);
      await expect(row.locator(".status.error, .source-status-badge.error")).toHaveCount(0);
      await expect(row.locator(".source-reason-line")).toContainText(
        /長期間掲載がありません|No recent article is listed/,
      );
    }

    const offenders = await longInactiveRows.evaluateAll((rows) =>
      rows
        .map((row) => {
          const count = Number(
            (row.querySelector(".source-time-block") as HTMLElement | null)?.dataset.liveEntryCount ?? "0",
          );
          const reason = ((row.querySelector(".source-reason-line") as HTMLElement | null)?.innerText ?? "").toLowerCase();
          const latest = ((row.querySelector(".source-latest-age") as HTMLElement | null)?.innerText ?? "").toLowerCase();
          return { count, reason, latest };
        })
        .filter(
          (row) =>
            row.count > 0 &&
            (row.reason.includes("収集済み記事なし") ||
              row.reason.includes("通常の掲載間隔内") ||
              row.latest === "記事なし"),
        ),
    );
    expect(
      offenders,
      "data-bearing long-inactive rows should not use no-data or recent-activity copy",
    ).toEqual([]);

    const noDataRows = page.locator(
      '.source-item[data-source-activity-status="not-listed"]',
    );
    for (let index = 0; index < await noDataRows.count(); index++) {
      const row = noDataRows.nth(index);
      await expect(row).not.toHaveAttribute("data-source-status");
      await expect(row).toHaveAttribute("data-source-activity-status", "not-listed");
      await expect(row.locator(".source-status-badge")).toContainText(/未収録|Not listed/);
      await expect(row.locator(".status.error, .source-status-badge.error")).toHaveCount(0);
    }

    const collectionFailures = page.locator('[data-health-scope="collection-failures"]');
    const failureCountValue = await collectionFailures.getAttribute("data-collection-failure-count");
    if (failureCountValue === "unknown") {
      await expect(collectionFailures).toHaveAttribute("data-collection-telemetry-state", "unavailable");
      await expect(collectionFailures.locator(".collection-failure-list li")).toHaveCount(0);
    } else {
      const failureCount = Number(failureCountValue);
      await expect(collectionFailures.locator(".collection-failure-list li")).toHaveCount(failureCount);
    }
  });

  test("top-level page heroes give page context on desktop and mobile", async ({ page }) => {
    const topLevelPaths = [
      "/categories/",
      "/arxiv/",
      "/knowledge/",
      "/status/",
      "/about/",
      "/archive/",
    ];
    for (const path of topLevelPaths) {
      await expectResponsivePageHero(page, path, true);
    }
    await expectResponsivePageHero(page, "/page/2/");
  });

  test("mobile readers can discover site-wide, OPML, and category feeds", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto("/about/");
    const desktopHero = page.locator(".page-hero").first();
    const desktopDescription = desktopHero.locator(".page-hero-description");
    await expect(desktopDescription).toHaveCount(1);
    await expect(desktopDescription).toBeVisible();
    await expect(desktopHero).toHaveAttribute("aria-describedby", "about-heading-description");
    await expect(desktopHero).toHaveAccessibleDescription(
      /TECH Dashboard は、AI coding と agent ecosystem の変化を毎日追う/,
    );

    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/");

    await page.locator(".mobile-menu-trigger").click();
    const aboutMenuItem = page.locator('#site-menu a[href="/about"]');
    await expect(aboutMenuItem).toBeVisible();
    await expect(aboutMenuItem.locator(".i18n-ja")).toContainText("RSS購読");
    await aboutMenuItem.click();
    await expect(page).toHaveURL(/\/about\/?$/);

    const siteWideRss = page.locator('.page-hero-actions a[href="/rss.xml"]');
    const jsonFeed = page.locator('.page-hero-actions a[href="/feed.json"]');
    const opmlBundle = page.locator('.page-hero-actions a[href="/feeds.opml"]');
    const majorRss = page.locator('.sharing-checklist a[href="/rss/major.xml"]');
    const updateHistory = page.locator('.sharing-checklist a[href="/updates/index.json"]');
    await expect(siteWideRss).toBeVisible();
    await expect(jsonFeed).toBeVisible();
    await expect(opmlBundle).toBeVisible();
    await expect(majorRss).toBeVisible();
    await expect(majorRss).toHaveAccessibleName("主要更新RSSを購読");
    await expect(majorRss).toHaveAttribute("type", "application/rss+xml");
    await expect(updateHistory).toBeVisible();
    await expect(updateHistory).toHaveAccessibleName("新着履歴JSONを見る");
    await expect(updateHistory).toHaveAttribute("type", "application/json");
    await expect(siteWideRss.locator(".i18n-ja")).toHaveText("全体RSS");
    await expect(siteWideRss).toHaveAccessibleName("全体RSS");
    await expect(jsonFeed).toHaveAccessibleName("JSON Feed");
    await expect(opmlBundle.locator(".i18n-ja")).toHaveText("OPMLで一括購読");
    await expect(opmlBundle).toHaveAccessibleName("OPMLで一括購読");
    await expect(opmlBundle).toHaveAttribute("type", "text/x-opml");
    const outline = page.locator(
      'head link[rel="outline"][type="text/x-opml"][href="/feeds.opml"]',
    );
    await expect(outline).toHaveCount(1);
    await expect(outline).toHaveAttribute(
      "title",
      "TECH Dashboard public RSS subscriptions",
    );
    const aboutHero = page.locator(".page-hero").first();
    const aboutDescription = aboutHero.locator(".page-hero-description");
    await expect(aboutDescription).toHaveCount(1);
    await expect(aboutHero).toHaveAttribute("aria-describedby", "about-heading-description");
    await expect(aboutHero).toHaveAccessibleDescription(
      /TECH Dashboard は、AI coding と agent ecosystem の変化を毎日追う/,
    );
    await expect(page.locator('.page-hero-actions a[href="/status"]')).toBeHidden();

    await page.locator('.lang-btn[data-lang="en"]').click();
    await expect(siteWideRss.locator(".i18n-en")).toBeVisible();
    await expect(siteWideRss.locator(".i18n-en")).toHaveText("Site-wide RSS");
    await expect(siteWideRss).toHaveAccessibleName("Site-wide RSS");
    await expect(opmlBundle.locator(".i18n-en")).toBeVisible();
    await expect(opmlBundle.locator(".i18n-en")).toHaveText("Subscribe via OPML");
    await expect(opmlBundle).toHaveAccessibleName("Subscribe via OPML");
    await expect(majorRss).toHaveAccessibleName("Subscribe to major updates RSS");
    await expect(updateHistory).toHaveAccessibleName("Open the update history JSON");
    await expect(aboutDescription.locator(".i18n-en")).toHaveAttribute("lang", "en");
    await expect(aboutHero).toHaveAccessibleDescription(
      /TECH Dashboard tracks daily changes across AI coding and the agent ecosystem/,
    );

    for (const viewport of [
      { width: 375, height: 667 },
      { width: 390, height: 844 },
    ]) {
      await page.setViewportSize(viewport);
      await settleResponsiveLayout(page);
      for (const link of [siteWideRss, jsonFeed, opmlBundle, majorRss, updateHistory]) {
        const box = await link.boundingBox();
        expect(box).not.toBeNull();
        expect(box!.width).toBeGreaterThanOrEqual(44);
        expect(box!.height).toBeGreaterThanOrEqual(44);
        expect(box!.x).toBeGreaterThanOrEqual(0);
        expect(box!.x + box!.width).toBeLessThanOrEqual(viewport.width);
      }
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth > window.innerWidth,
        ),
      ).toBe(false);
    }

    await page.goto("/c/copilot/");
    const categoryRss = page.locator('.page-hero-actions a[href="/rss/copilot.xml"]');
    await expect(categoryRss).toBeVisible();
    await expect(categoryRss.locator(".i18n-en")).toHaveText("Category RSS");
    await expect(categoryRss).toHaveAccessibleName("Category RSS");
    const categoryBox = await categoryRss.boundingBox();
    expect(categoryBox).not.toBeNull();
    expect(categoryBox!.height).toBeGreaterThanOrEqual(44);
    await expect(page.locator('.page-hero-actions a[href="/categories"]')).toBeHidden();
    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth))
      .toBe(true);

    for (const width of [320, 375, 390, 414]) {
      await page.setViewportSize({ width, height: width === 375 ? 667 : 844 });
      for (const path of ["/about/", "/c/copilot/"]) {
        await page.goto(path);
        const hero = page.locator(".page-hero").first();
        const priorityActions = page.locator(".page-hero-actions .page-hero-action-mobile");
        await expect(priorityActions.first(), `${path} keeps a mobile feed action at ${width}px`).toBeVisible();
        const geometry = await hero.evaluate((hero) => {
          const box = hero.getBoundingClientRect();
          const description = hero.querySelector<HTMLElement>(".page-hero-description");
          const descriptionRect = description?.getBoundingClientRect();
          const descriptionStyle = description ? getComputedStyle(description) : null;
          const actions = [...hero.querySelectorAll<HTMLElement>(".page-hero-action-mobile")]
            .filter((action) => action.getClientRects().length > 0)
            .map((action) => {
              const rect = action.getBoundingClientRect();
              return { left: rect.left, right: rect.right, height: rect.height };
            });
          return {
            heroHeight: box.height,
            actions,
            descriptionCount: hero.querySelectorAll(".page-hero-description").length,
            descriptionId: description?.id ?? "",
            describedBy: hero.getAttribute("aria-describedby") ?? "",
            descriptionGeometry: descriptionRect
              ? {
                  width: descriptionRect.width,
                  height: descriptionRect.height,
                  position: descriptionStyle?.position ?? "",
                  clipPath: descriptionStyle?.clipPath ?? "",
                }
              : null,
            overflow: document.documentElement.scrollWidth - innerWidth,
          };
        });
        expect(geometry.heroHeight, `${path} stays within the compact hero budget at ${width}px`).toBeLessThan(310);
        expect(geometry.actions.length, `${path} exposes at least one feed action at ${width}px`).toBeGreaterThan(0);
        expect(geometry.descriptionCount, `${path} renders one purpose description at ${width}px`).toBe(1);
        expect(geometry.descriptionId, `${path} exposes the described element at ${width}px`).toBe(
          geometry.describedBy,
        );
        expect(geometry.descriptionGeometry, `${path} description geometry at ${width}px`).not.toBeNull();
        expect(geometry.descriptionGeometry!.position).toBe("absolute");
        expect(geometry.descriptionGeometry!.clipPath).toBe("inset(50%)");
        expect(geometry.descriptionGeometry!.width).toBeLessThanOrEqual(1);
        expect(geometry.descriptionGeometry!.height).toBeLessThanOrEqual(1);
        const englishDescription = (
          await hero.locator(".page-hero-description .i18n-en").textContent()
        )?.trim();
        expect(englishDescription, `${path} English description text at ${width}px`).toBeTruthy();
        await expect(hero).toHaveAccessibleDescription(englishDescription!);
        for (const action of geometry.actions) {
          expect(action.left).toBeGreaterThanOrEqual(0);
          expect(action.right).toBeLessThanOrEqual(width);
          expect(action.height).toBeGreaterThanOrEqual(44);
        }
        expect(geometry.overflow, `${path} has no horizontal overflow at ${width}px`).toBeLessThanOrEqual(0);
      }
    }
  });

  test("top-level heroes share one height and never outgrow the home banner", async ({ page }) => {
    const SUB_PAGES = ["/categories/", "/arxiv/", "/knowledge/"];

    for (const [width, height] of [[1440, 900], [1280, 900], [390, 844]] as const) {
      await page.setViewportSize({ width, height });

      await page.goto("/");
      const homeHeight = await page
        .locator(".banner")
        .evaluate((element) => element.getBoundingClientRect().height);

      const heroes: Array<{ path: string; height: number; metrics: number }> = [];
      for (const path of SUB_PAGES) {
        await page.goto(path);
        heroes.push({
          path,
          ...(await page.locator(".page-hero").first().evaluate((element) => ({
            height: element.getBoundingClientRect().height,
            metrics: element.querySelectorAll(".page-hero-metric").length,
          }))),
        });
      }

      // The three lane heroes are one component with one payload shape, so
      // they must render at one height — /arxiv/ used to run 91px taller than
      // its siblings because its className omitted page-hero-top-level.
      const tallest = Math.max(...heroes.map((hero) => hero.height));
      const shortest = Math.min(...heroes.map((hero) => hero.height));
      expect(
        tallest - shortest,
        `${width}px: lane heroes agree — ${heroes.map((h) => `${h.path} ${Math.round(h.height)}`).join(", ")}`,
      ).toBeLessThanOrEqual(1);
      for (const hero of heroes) {
        expect(hero.metrics, `${hero.path} carries the shared 6-metric payload`).toBe(6);
      }

      // The home banner leads the hierarchy where both are laid out side by
      // side. On mobile the home hero is deliberately compact so the first
      // article stays near the top, so the ordering only holds on desktop.
      if (width >= 1280) {
        expect(
          homeHeight,
          `${width}px: home banner (${Math.round(homeHeight)}) is the tallest hero (${Math.round(tallest)})`,
        ).toBeGreaterThan(tallest);
      }
    }
  });

  test("every route except the home page carries a breadcrumb back to it", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });

    // The home page is the root of the trail, so it has nothing to point back to.
    await page.goto("/");
    await expect(page.locator(".crumb-bar"), "home is the root").toHaveCount(0);

    // Everything else — header switcher destinations, hamburger destinations,
    // and nested routes alike — starts with a link home so the crumb bar never
    // appears and disappears between pages at the same depth.
    const firstCategory = await page
      .goto("/categories/")
      .then(() => page.locator('a[href^="/c/"]').first().getAttribute("href"));
    const routes = [
      "/categories/",
      "/arxiv/",
      "/knowledge/",
      "/digest/",
      "/glossary/",
      "/archive/",
      "/status/",
      "/about/",
      "/editorial-policy/",
      "/writers/",
      "/privacy/",
      "/search/",
      "/page/2/",
      firstCategory,
    ].filter((href): href is string => Boolean(href));

    for (const path of routes) {
      await page.goto(path);
      const crumbs = page.locator(".crumb-bar");
      await expect(crumbs, `${path} renders one breadcrumb bar`).toHaveCount(1);
      await expect(
        crumbs.locator('a[href="/"]'),
        `${path} breadcrumb links back to Home`,
      ).toHaveCount(1);
      await expect(crumbs, `${path} breadcrumb names the page`).not.toBeEmpty();
    }
  });

  test("deep page heroes give page context on desktop and mobile", async ({ page }) => {
    const paths: string[] = [];
    await page.goto("/categories/");
    const firstCategoryHref = await page.locator(".category-card").first().getAttribute("href");
    if (firstCategoryHref) paths.push(firstCategoryHref);

    await page.goto("/archive/");
    const firstMonthHref = await page.locator(".month-card").first().getAttribute("href");
    if (firstMonthHref) paths.push(firstMonthHref);

    await page.goto("/");
    const firstTag = page.locator('a[href^="/t/"]').first();
    if ((await firstTag.count()) > 0) {
      const firstTagHref = await firstTag.getAttribute("href");
      if (firstTagHref) paths.push(firstTagHref);
    }

    for (const path of paths) {
      await expectResponsivePageHero(page, path);
    }
  });

  test("every metric-bearing PageHero explains its population and window", async ({ page }) => {
    test.setTimeout(90_000);
    const paths = [
      "/categories/",
      "/status/",
      "/about/",
      "/archive/",
      "/archive/2026-07/",
      "/knowledge/",
      "/arxiv/",
      "/glossary/",
      "/page/2/",
      "/c/copilot/",
      "/c/copilot/page/2/",
      "/t/claude/",
      "/t/claude/page/2/",
    ];
    await page.goto("/");
    const routeContracts = await page.evaluate(
      async (routePaths) =>
        Promise.all(routePaths.map(async (path) => {
          const response = await fetch(path);
          const html = await response.text();
          const document = new DOMParser().parseFromString(html, "text/html");
          const metrics = [...document.querySelectorAll(".page-hero-metric")];
          return {
            path,
            status: response.status,
            contracts: metrics.map((item) => {
              const describedBy = item.getAttribute("aria-describedby") ?? "";
              const detail = describedBy ? document.getElementById(describedBy) : null;
              return {
                scope: item.getAttribute("data-metric-scope") ?? "",
                describedBy,
                detail: detail?.textContent?.trim() ?? "",
              };
            }),
          };
        })),
      paths,
    );
    for (const { path, status, contracts } of routeContracts) {
      expect(status, `${path} is generated`).toBeLessThan(400);
      expect(contracts.length, `${path} exposes summary metrics`).toBeGreaterThan(0);
      expect(
        contracts.every((metric) =>
          metric.scope.length > 0
          && metric.describedBy.length > 0
          && metric.detail.length > 0),
        `${path} metric contracts are self-explanatory`,
      ).toBe(true);
    }
  });

  test("metric-bearing PageHero stays compact across responsive widths", async ({ page }) => {
    const responsivePaths = [
      "/page/2/",
      "/c/copilot/page/2/",
      "/t/claude/page/2/",
      "/arxiv/",
      "/glossary/",
    ];
    const responsiveViewports = [
      [320, 844, 335],
      [375, 844, 335],
      [390, 844, 335],
      [414, 844, 335],
      [768, 900, 430],
    ] as const;
    const settleLayout = () =>
      page.evaluate(
        () => new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
        ),
      );
    for (const path of responsivePaths) {
      await page.setViewportSize({ width: 320, height: 844 });
      await page.goto(path);
      for (const [width, height, maxHeroHeight] of responsiveViewports) {
        await page.setViewportSize({ width, height });
        await settleLayout();
        const hero = page.locator(".page-hero");
        await expect(hero).toBeVisible();
        const box = await hero.boundingBox();
        expect(box, `${path} hero renders at ${width}px`).not.toBeNull();
        expect(box!.height, `${path} metric detail remains compact at ${width}px`).toBeLessThan(maxHeroHeight);
        expect(
          await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
          `${path} stays within ${width}px`,
        ).toBe(true);
        if (width === 390 && path === "/page/2/") {
          await expect(page.locator('[data-metric-scope="timeline-snapshot"]')).toBeVisible();
        }
        if (width === 390 && path === "/c/copilot/page/2/") {
          await expect(page.locator('[data-metric-scope="category-week-over-week"]')).toBeVisible();
          await expect(page.locator('[data-metric-scope="category-page-position"]')).toBeHidden();
        }
      }
    }
  });

  test("page families keep stable content widths across routes", async ({ page }) => {
    test.setTimeout(60_000);
    const measure = async (path: string, width: number, navigate = true) => {
      await page.setViewportSize({ width, height: 900 });
      if (navigate) {
        await page.goto(path);
      } else {
        await page.evaluate(
          () => new Promise<void>((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
          ),
        );
      }
      return page.evaluate(() => {
        const main = document.querySelector<HTMLElement>(".layout > main");
        const left = document.querySelector<HTMLElement>(".layout > aside.left");
        const tickerInner = document.querySelector<HTMLElement>(".ticker-bar .tb-inner");
        const crumbInner = document.querySelector<HTMLElement>(".crumb-inner");
        const box = (element: HTMLElement | null) => {
          if (!element || element.getClientRects().length === 0) return null;
          const rect = element.getBoundingClientRect();
          return { x: rect.x, width: rect.width, right: rect.right };
        };
        return {
          main: box(main),
          left: box(left),
          tickerInner: box(tickerInner),
          crumbInner: box(crumbInner),
          tickerContentX: tickerInner
            ? tickerInner.getBoundingClientRect().x + parseFloat(getComputedStyle(tickerInner).paddingLeft)
            : null,
          crumbContentX: crumbInner
            ? crumbInner.getBoundingClientRect().x + parseFloat(getComputedStyle(crumbInner).paddingLeft)
            : null,
          overflow: document.documentElement.scrollWidth - window.innerWidth,
        };
      });
    };

    const routeEntries = [
      ["home", "/"],
      ["status", "/status/"],
      ["categories", "/categories/"],
      ["category", "/c/copilot/"],
      ["about", "/about/"],
      ["archive", "/archive/"],
    ] as const;
    const measurements = new Map<
      (typeof routeEntries)[number][0],
      {
        at1280: Awaited<ReturnType<typeof measure>>;
        at1440: Awaited<ReturnType<typeof measure>>;
      }
    >();
    for (const [key, path] of routeEntries) {
      const at1280 = await measure(path, 1280);
      const at1440 = await measure(path, 1440, false);
      measurements.set(key, { at1280, at1440 });
    }
    const at1280 = Object.fromEntries(
      [...measurements].map(([key, value]) => [key, value.at1280]),
    ) as Record<(typeof routeEntries)[number][0], Awaited<ReturnType<typeof measure>>>;
    expect(Math.abs(at1280.home.main!.width - at1280.status.main!.width)).toBeLessThanOrEqual(1);
    const home1280 = at1280.home;
    const categories1280 = at1280.categories;
    for (const key of ["categories", "category", "about", "archive"] as const) {
      const metrics = at1280[key];
      expect(
        Math.abs(metrics.main!.width - categories1280.main!.width),
        `${key} shares the exploration/content main width at 1280px`,
      ).toBeLessThanOrEqual(1);
      expect(
        Math.abs(metrics.left!.x - categories1280.left!.x),
        `${key} shares the left-rail gutter at 1280px`,
      ).toBeLessThanOrEqual(1);
      expect(metrics.overflow, `${key} does not overflow at 1280px`).toBeLessThanOrEqual(0);
    }
    expect(home1280.tickerContentX, "ticker uses the shared page gutter").toBeCloseTo(
      home1280.left!.x,
      0,
    );

    const desktopWidths: number[] = [];
    for (const [key, path] of routeEntries) {
      const metrics = measurements.get(key)!.at1440;
      desktopWidths.push(metrics.main!.width);
      expect(metrics.overflow, `${path} does not overflow at 1440px`).toBeLessThanOrEqual(0);
    }
    expect(Math.max(...desktopWidths) - Math.min(...desktopWidths)).toBeLessThanOrEqual(1);

    const categoryDetail = measurements.get("category")!.at1440;
    expect(categoryDetail.crumbContentX, "breadcrumb uses the shared desktop gutter").toBeCloseTo(
      categoryDetail.left!.x,
      0,
    );
  });

  test("categories page exposes compact category directory", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto("/categories/");

    const directory = page.locator("#category-directory");
    await expect(directory).toBeVisible();
    await expect(page.locator("#category-directory-heading")).toBeVisible();
    await expect(directory.locator("a.category-directory-item")).toHaveCount(CATEGORY_COUNT);
    await expect(directory.getByRole("link", { name: /Copilot/ })).toBeVisible();
    await expect(directory.getByRole("link", { name: /Papers/ })).toBeVisible();
    await expect(page.locator(".category-card")).toHaveCount(CATEGORY_COUNT);
    await expect(page.locator(".category-card").first()).toContainText("live");
    await expect(page.locator(".category-card").first()).not.toContainText("all time");
    const standardCategoryCards = page.locator(".category-card:not([data-research-overview])");
    await expect(page.locator('.cat-types[data-type-scope="category-live-entries"]')).toHaveCount(
      await standardCategoryCards.count(),
    );
    await expect(
      page.locator('[data-research-overview] [data-lane-scope="curated-research"]'),
    ).toHaveCount(1);
    await expect(page.locator(".cat-types-scope .i18n-ja").first()).toHaveText("Live内訳");

    const desktopBox = await directory.boundingBox();
    expect(desktopBox, "category directory desktop box").not.toBeNull();
    expect(desktopBox!.height, "category directory stays scannable on desktop").toBeLessThan(480);
    const desktopCardBoxes = await standardCategoryCards.evaluateAll((cards) =>
      cards.map((card) => card.getBoundingClientRect().height),
    );
    expect(desktopCardBoxes.length, "standard category cards are measured").toBe(CATEGORY_COUNT - 1);
    expect(Math.max(...desktopCardBoxes), "category panels stay dense on desktop").toBeLessThan(220);
    // The Research card has two 12px lane links instead of a footer line
    // (8-10.5px until 2026-12-28) and may take 250px.
    const researchCardBox = await page.locator(".category-card[data-research-overview]").boundingBox();
    expect(researchCardBox, "Research card box").not.toBeNull();
    expect(researchCardBox!.height, "Research card stays compact on desktop").toBeLessThan(250);
    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth))
      .toBe(true);

    const directoryFlow = await directory.evaluate((element) => {
      const rect = element.getBoundingClientRect();
      return { position: getComputedStyle(element).position, top: rect.top };
    });
    expect(directoryFlow.position, "category directory remains in document flow").toBe("static");
    await page.evaluate(() => {
      document.documentElement.style.scrollBehavior = "auto";
      window.scrollTo(0, 900);
    });
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(500);
    const directoryScrolledTop = await directory.evaluate((element) => element.getBoundingClientRect().top);
    expect(
      directoryScrolledTop,
      "category directory scrolls away instead of following the viewport",
    ).toBeLessThan(directoryFlow.top - 500);
    await page.evaluate(() => window.scrollTo(0, 0));
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0);

    await page.setViewportSize({ width: 390, height: 844 });
    await page.reload();
    await expect(directory).toBeVisible();
    const mobileBox = await directory.boundingBox();
    expect(mobileBox, "category directory mobile box").not.toBeNull();
    expect(mobileBox!.height, "category directory stays compact on mobile").toBeLessThan(540);
    const mobileCardBox = await page.locator(".category-card").first().boundingBox();
    expect(mobileCardBox, "mobile category card box").not.toBeNull();
    expect(mobileCardBox!.height, "category panels stay dense on mobile").toBeLessThan(230);
    const mobileTrendBox = await page.locator(".category-card .cat-trend").first().boundingBox();
    expect(mobileTrendBox, "mobile category card trend box").not.toBeNull();
    expect(mobileTrendBox!.height, "category card trend should stay readable on mobile").toBeGreaterThanOrEqual(54);
    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth))
      .toBe(true);

    await directory.getByRole("link", { name: /Copilot/ }).click();
    await expect(page).toHaveURL(/\/c\/copilot\/?$/);
  });

  test("mobile category directory and article titles keep 44px touch targets", async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 667 });
    await page.goto("/categories/");

    const directorySelector = "#category-directory a.category-directory-item";
    await expect(page.locator(directorySelector)).toHaveCount(CATEGORY_COUNT);
    for (const viewport of [
      { width: 375, height: 667 },
      { width: 390, height: 844 },
      { width: 640, height: 844 },
      { width: 641, height: 844 },
    ]) {
      await page.setViewportSize(viewport);
      await settleResponsiveLayout(page);
      await expectTouchTargets(page, directorySelector, `${viewport.width}px category directory`);
    }

    await page.setViewportSize({ width: 390, height: 844 });
    await settleResponsiveLayout(page);
    const agentFrameworks = page.locator(
      '#category-directory a.category-directory-item[href="/c/agent-fw"]',
    );
    await expectTargetOwnsCenter(agentFrameworks, "Agent Frameworks directory link");
    await agentFrameworks.click();
    await expect(page).toHaveURL(/\/c\/agent-fw\/?$/);

    const categoryTitleSelector = "main article.card h3.title > a";
    for (const viewport of [
      { width: 375, height: 667 },
      { width: 390, height: 844 },
      { width: 720, height: 844 },
    ]) {
      await page.setViewportSize(viewport);
      await settleResponsiveLayout(page);
      await expectTouchTargets(page, categoryTitleSelector, `${viewport.width}px category article title`);
    }

    await page.setViewportSize({ width: 390, height: 844 });
    await settleResponsiveLayout(page);
    // The click-through assertion needs an INTERNAL detail link; a
    // summary-pending card correctly links out to its source instead.
    const firstArticle = page
      .locator('main article.card[data-detail-destination="internal"] h3.title > a')
      .first();
    await expectTargetOwnsCenter(firstArticle, "category article title");
    const detailHref = await firstArticle.getAttribute("href");
    expect(detailHref).toMatch(/^\/e\/[a-f0-9]{16}\/$/);
    await firstArticle.click();
    await expect.poll(() => new URL(page.url()).pathname).toBe(detailHref);
  });

  test("Research overview exposes distinct curated and arXiv destinations", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto("/categories/");

    const overview = page.locator('[data-research-overview][data-category="research"]');
    const curated = overview.locator('[data-research-lane="curated"]');
    const arxiv = overview.locator('[data-research-lane="arxiv"]');

    await expect(overview).toHaveCount(1);
    await expect(overview).toHaveJSProperty("tagName", "ARTICLE");
    await expect(overview.locator("a")).toHaveCount(2);
    await expect(overview.locator("a a")).toHaveCount(0);
    await expect(page.locator('a[href="/arxiv/"]')).toHaveCount(1);
    await expect(page.locator('#category-directory a[href="/arxiv/"]')).toHaveCount(0);
    await expect(curated).toHaveAttribute("href", "/c/research/");
    await expect(arxiv).toHaveAttribute("href", "/arxiv/");
    const curatedCount = await curated.getAttribute("data-entry-count");
    const arxivCount = await arxiv.getAttribute("data-entry-count");
    expect(curatedCount).toMatch(/^\d+$/);
    expect(arxivCount).toMatch(/^\d+$/);
    await expect(curated).toHaveAccessibleName(
      `Research arXivを除く選定記事 ${curatedCount} 記事`,
    );
    await expect(arxiv).toHaveAccessibleName(
      `arXiv 論文 専用レーン ${arxivCount} 件`,
    );

    await curated.focus();
    await expect(curated).toBeFocused();
    const curatedFocus = await curated.evaluate((node) => {
      const style = getComputedStyle(node);
      return {
        outlineStyle: style.outlineStyle,
        outlineWidth: Number.parseFloat(style.outlineWidth),
      };
    });
    expect(curatedFocus.outlineStyle).not.toBe("none");
    expect(curatedFocus.outlineWidth).toBeGreaterThanOrEqual(2);
    await page.keyboard.press("Tab");
    await expect(arxiv).toBeFocused();

    await page.locator('.lang-btn[data-lang="en"]').click();
    await expect(curated).toHaveAccessibleName(
      `Curated Research Selected entries, excluding arXiv ${curatedCount} entries`,
    );
    await expect(arxiv).toHaveAccessibleName(
      `arXiv papers Dedicated paper lane ${arxivCount} papers`,
    );

    for (const viewport of [
      { width: 390, height: 844 },
      { width: 768, height: 900 },
      { width: 1000, height: 900 },
      { width: 1280, height: 900 },
    ]) {
      await page.setViewportSize(viewport);
      await page.evaluate(async () => {
        await document.fonts.ready;
        await new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        );
      });

      const geometry = await overview.evaluate((card) => {
        const cardRect = card.getBoundingClientRect();
        const actions = [...card.querySelectorAll<HTMLElement>(".research-lane-link")];
        const rects = actions.map((action) => {
          const rect = action.getBoundingClientRect();
          return {
            left: rect.left,
            right: rect.right,
            top: rect.top,
            bottom: rect.bottom,
            width: rect.width,
            height: rect.height,
            clipped:
              action.scrollWidth > action.clientWidth + 1 ||
              action.scrollHeight > action.clientHeight + 1,
          };
        });
        return {
          card: {
            left: cardRect.left,
            right: cardRect.right,
            top: cardRect.top,
            bottom: cardRect.bottom,
            height: cardRect.height,
          },
          actions: rects,
          overflow: document.documentElement.scrollWidth - window.innerWidth,
        };
      });

      expect(geometry.overflow, `${viewport.width}px page overflow`).toBeLessThanOrEqual(0);
      expect(geometry.actions).toHaveLength(2);
      for (const action of geometry.actions) {
        expect(action.width, `${viewport.width}px link width`).toBeGreaterThanOrEqual(44);
        expect(action.height, `${viewport.width}px link height`).toBeGreaterThanOrEqual(44);
        expect(action.left).toBeGreaterThanOrEqual(geometry.card.left - 1);
        expect(action.right).toBeLessThanOrEqual(geometry.card.right + 1);
        expect(action.top).toBeGreaterThanOrEqual(geometry.card.top - 1);
        expect(action.bottom).toBeLessThanOrEqual(geometry.card.bottom + 1);
        expect(action.clipped, `${viewport.width}px link content should fit`).toBe(false);
      }
      expect(geometry.actions[0]!.right).toBeLessThanOrEqual(geometry.actions[1]!.left);
      expect(
        geometry.card.height,
        `${viewport.width}px Research card stays compact`,
        // 270px / 250px since the lane links are 12px (230px / 220px with
        // 8-10.5px lettering until 2026-12-28). Measured in English, the
        // longer copy: 251px at 390px, 217px at 1280px.
      ).toBeLessThan(viewport.width <= 640 ? 270 : 250);
    }

    const copilotCard = page.locator('.category-card[data-category="copilot"]');
    await expect(copilotCard).toHaveJSProperty("tagName", "A");
    await expect(copilotCard).toHaveAttribute("href", "/c/copilot");
  });

  test("category-owned panels scroll normally while primary sidebar stays sticky", async ({ page }) => {
    for (const width of [1440, 1360]) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto("/c/copilot/");

      const panel = page.locator(".category-side-panel");
      const sidebar = page.locator("aside.left");
      await expect(panel, `category panel visible at ${width}px`).toBeVisible();
      await expect(sidebar, `primary sidebar visible at ${width}px`).toBeVisible();
      // Top sources always states its sample; Trending tags (shared 7-day
      // source ranking, topic-tags.ts) renders only when a topic qualifies.
      await expect(panel.locator(".category-side-scope").first()).toContainText(/先頭|First/);
      const tagCard = panel.locator(".side-card:has(.category-side-tags)");
      const tagCardCount = await tagCard.count();
      await expect(panel.locator(".category-side-scope")).toHaveCount(1 + tagCardCount);
      if (tagCardCount > 0) {
        await expect(tagCard.locator("[data-ranking-scope='topic-sources-7d'] .i18n-ja")).toHaveText(
          "数字は直近7日に取り上げたソース数",
        );
        const tagSources = await tagCard.locator(".tag .c").evaluateAll((counts) =>
          counts.map((count) => Number.parseInt(count.textContent ?? "", 10)),
        );
        expect(tagSources.length).toBeGreaterThan(0);
        expect(tagSources.every((count) => count >= 2), "category tags need two sources").toBe(true);
        expect(
          tagSources.every((count, index) => index === 0 || count <= tagSources[index - 1]!),
          "category tags keep the source-count order",
        ).toBe(true);
        const tagNames = await tagCard.locator(".tag").evaluateAll((tags) =>
          tags.map((tag) => (tag.textContent ?? "").trim().split(/\s+/)[0]),
        );
        expect(
          tagNames.filter((name) => /^#(release|changelog|news|github)$/.test(name ?? "")),
          "format and venue tags are not topics",
        ).toEqual([]);
      }
      const relatedMarker = panel.locator(".category-related-grid a > span").first();
      if (await relatedMarker.count()) {
        await expect(relatedMarker).not.toHaveText("Vs");
      }

      const before = await page.evaluate(() => {
        const panel = document.querySelector(".category-side-panel") as HTMLElement;
        const sidebar = document.querySelector("aside.left") as HTMLElement;
        const panelStyle = getComputedStyle(panel);
        const sidebarStyle = getComputedStyle(sidebar);
        return {
          panelPosition: panelStyle.position,
          panelTop: panel.getBoundingClientRect().top,
          panelHeight: panel.getBoundingClientRect().height,
          sidebarPosition: sidebarStyle.position,
          sidebarStickyTop: Number.parseFloat(sidebarStyle.top),
        };
      });
      expect(before.panelPosition, `category panel is not sticky at ${width}px`).toBe("static");
      expect(before.panelHeight, `category panel keeps its intrinsic height at ${width}px`).toBeLessThan(
        1200,
      );
      expect(before.sidebarPosition, `primary sidebar remains sticky at ${width}px`).toBe("sticky");

      await page.evaluate(() => {
        document.documentElement.style.scrollBehavior = "auto";
        window.scrollTo(0, 900);
      });
      await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(500);

      const after = await page.evaluate(() => {
        const panel = document.querySelector(".category-side-panel") as HTMLElement;
        const sidebar = document.querySelector("aside.left") as HTMLElement;
        return {
          panelTop: panel.getBoundingClientRect().top,
          sidebarTop: sidebar.getBoundingClientRect().top,
          hscroll: document.documentElement.scrollWidth > window.innerWidth,
        };
      });
      expect(
        after.panelTop,
        `category panel leaves the viewport with its content at ${width}px`,
      ).toBeLessThan(before.panelTop - 500);
      expect(
        Math.abs(after.sidebarTop - before.sidebarStickyTop),
        `primary sidebar holds its sticky offset at ${width}px`,
      ).toBeLessThanOrEqual(2);
      expect(after.hscroll, `category detail has no horizontal overflow at ${width}px`).toBe(false);
    }

    for (const { width, sidebarVisible } of [
      { width: 1359, sidebarVisible: true },
      { width: 1000, sidebarVisible: true },
      { width: 900, sidebarVisible: false },
    ]) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto("/c/copilot/");
      const panel = page.locator(".category-side-panel");
      const sidebar = page.locator("aside.left");
      await expect(panel, `category panel yields to the article list at ${width}px`).toBeHidden();
      if (sidebarVisible) {
        await expect(sidebar, `primary sidebar remains visible at ${width}px`).toBeVisible();
        await expect
          .poll(() => sidebar.evaluate((element) => getComputedStyle(element).position))
          .toBe("sticky");
      } else {
        await expect(sidebar, `primary sidebar yields to the article list at ${width}px`).toBeHidden();
      }
      await expect
        .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth))
        .toBe(true);
    }
  });

  test("status source filters only show matching rows", async ({ page }) => {
    await page.goto("/status/");

    const workerHealthSection = page.locator(".status-hero");
    const allRows = page.locator("#source-health-list [data-source-activity-status]");
    const limitedFilter = page.locator('[data-source-filter="limited"]');
    const allFilter = page.locator('[data-source-filter="all"]');
    const limitedCount = Number(await limitedFilter.getAttribute("data-source-count"));
    if (limitedCount > 0) {
      await expect(limitedFilter).toHaveAttribute("aria-pressed", "true");
      const initialStatuses = await allRows.evaluateAll((items) =>
        items
          .filter((item) => !(item as HTMLElement).hidden)
          .map((item) => (item as HTMLElement).dataset.sourceActivityStatus),
      );
      expect(initialStatuses).toHaveLength(limitedCount);
      expect(initialStatuses.every((status) => status !== "recent")).toBe(true);
    }

    await allFilter.click();
    await expect(allFilter).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator("#source-health-list [data-source-activity-status]:visible")).toHaveCount(
      await allRows.count(),
    );
    await expect(page.locator("[data-visible-source-count]").first()).toHaveText(
      String(await allRows.count()),
    );
    await expect(workerHealthSection).toBeVisible();
    await expect(workerHealthSection).not.toHaveAttribute("hidden", "");

    const targetFilter = await page.locator("[data-source-filter]").evaluateAll((buttons) => {
      const candidates = buttons
        .map((button) => {
          const element = button as HTMLElement;
          return {
            value: element.dataset.sourceFilter ?? "all",
            count: Number(element.dataset.sourceCount ?? Number.NaN),
          };
        })
        .filter((candidate) => !["all", "limited"].includes(candidate.value) && candidate.count > 0);
      return candidates[0]?.value ?? "";
    });
    expect(targetFilter, "the current status corpus exposes a non-empty source status").not.toBe("");

    const filterButton = page.locator(`[data-source-filter="${targetFilter}"]`);
    const expectedCount = Number(await filterButton.getAttribute("data-source-count"));
    await filterButton.click();
    await expect(filterButton).toHaveAttribute("aria-pressed", "true");

    const visibleStatuses = await page
      .locator("#source-health-list [data-source-activity-status]")
      .evaluateAll((items) =>
        items
          .filter((item) => !(item as HTMLElement).hidden)
          .map((item) => (item as HTMLElement).dataset.sourceActivityStatus),
      );
    expect(visibleStatuses).toHaveLength(expectedCount);
    expect(visibleStatuses.every((status) => status === targetFilter)).toBeTruthy();
    await expect(workerHealthSection).toBeVisible();
    await expect(workerHealthSection).not.toHaveAttribute("hidden", "");
  });

  test("sources route redirects to unified status page", async ({ page }) => {
    await page.goto("/sources/");

    await expect(page).toHaveURL(/\/status\/?$/);
    await expect(page.locator("#source-health-heading")).toBeVisible();
    const firstVisibleSource = page.locator("#source-health-list .source-item:not([hidden])").first();
    await expect(firstVisibleSource).toBeVisible();
    await expect(firstVisibleSource.locator(".source-status-badge")).toContainText(
      /最近掲載あり|低活動|長期非掲載|未収録/,
    );
    await expect(firstVisibleSource.locator(".source-meta-line")).not.toContainText(/tier|stale\s*>/i);
  });

  test("status category filter only shows matching sources", async ({ page }) => {
    await page.goto("/status/");
    await page.locator('[data-source-filter="all"]').click();

    const targetCategory = await page.locator("[data-category-filter]").evaluateAll((buttons) => {
      const candidates = buttons
        .map((button) => {
          const element = button as HTMLElement;
          return {
            value: element.dataset.categoryFilter ?? "all",
            count: Number(element.querySelector("span")?.textContent ?? "0"),
          };
        })
        .filter((candidate) => candidate.value !== "all" && candidate.count > 0);
      return candidates[0]?.value ?? "copilot";
    });

    const categoryButton = page.locator(`[data-category-filter="${targetCategory}"]`);
    const expectedCount = Number(await categoryButton.locator("span").innerText());
    await categoryButton.click();
    await expect(categoryButton).toHaveAttribute("aria-pressed", "true");

    const visibleCategories = await page.locator("#source-health-list [data-source-category]").evaluateAll((items) =>
      items
        .filter((item) => !(item as HTMLElement).hidden)
        .map((item) => (item as HTMLElement).dataset.sourceCategory),
    );
    expect(visibleCategories).toHaveLength(expectedCount);
    expect(visibleCategories.every((category) => category === targetCategory)).toBeTruthy();
  });

  test("category trends match between sidebar and category cards", async ({ page }) => {
    await page.goto("/categories/");

    const trends = await page.evaluate(() => {
      const cards = Array.from(document.querySelectorAll<HTMLAnchorElement>(".categories-main a.category-card[href^=\"/c/\"]"));
      return cards.map((cardElement) => {
        const href = cardElement.getAttribute("href") ?? "";
        const sidebarBars = Array.from(document.querySelectorAll(`.left a[href="${href}"] .spark i`))
          .map((barElement) => barElement.getAttribute("style"));
        const cardBars = Array.from(cardElement.querySelectorAll(".cat-trend .cat-bar i"))
          .map((barElement) => barElement.getAttribute("style"));
        return { href, sidebarBars, cardBars };
      });
    });

    expect(trends.length).toBeGreaterThan(0);
    for (const trend of trends) {
      expect(trend.sidebarBars).toHaveLength(30);
      expect(trend.cardBars).toEqual(trend.sidebarBars);
    }
  });

  test("research category keeps trend KPIs compact on mobile", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/c/research/");

    const chart = page.locator(".trend .chart");
    const kpis = page.locator(".trend .trend-kpis > span");
    await expect(page.locator(".trend .trend-kpis")).toBeVisible();
    await expect(page.locator(".trend .chart-wrap")).toHaveAttribute(
      "aria-label",
      /^Papers\/Benchmarks trend chart/,
    );
    await expect(page.locator(".trend table caption")).toHaveText(
      "Papers/Benchmarks trend counts",
    );
    await expect(kpis.nth(0)).toBeVisible();
    await expect(kpis.nth(1)).toBeVisible();
    await expect(kpis.nth(2)).toBeHidden();
    await expect(kpis.nth(3)).toBeHidden();
    await expect(chart).toBeHidden();
    await expect(page.locator(".trend .x-axis")).toBeHidden();
    await expect(page.locator(".trend .legend .i18n-ja")).toContainText(
      "現在の Research 一覧",
    );
    await expect(page.locator(".trend .legend .i18n-ja")).not.toContainText(
      "data/stats.json",
    );
    await expect(page.locator(".trend .legend")).toBeHidden();
    const firstArticle = page.locator("article.card").first();
    await expect(firstArticle).toBeVisible();
    const articleBox = await firstArticle.boundingBox();
    expect(articleBox, "first research article has a box").not.toBeNull();
    expect(articleBox!.y, "first research article approaches the first viewport").toBeLessThanOrEqual(780);

    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth))
      .toBe(true);
  });

  test("About trust story and pipeline follow the active language", async ({ page }) => {
    await page.goto("/about/");
    await page.locator('.lang-btn[data-lang="en"]').click();
    await expect(page.locator("[data-about-run-state]")).toHaveAttribute(
      "aria-label",
      /^Collection health:/,
    );
    await expect(page.locator(".page-hero-copy > p .i18n-en")).toContainText(
      "tracks daily changes across AI coding",
    );

    const panels = page.locator(".about-section-grid .about-panel");
    await expect(panels).toHaveCount(3);
    await expect(panels.nth(0).locator("h3 .i18n-en")).toHaveText(
      "A dashboard for not missing important changes",
    );
    await expect(panels.nth(1).locator("h3 .i18n-en")).toContainText(
      "One batch hourly",
    );
    await expect(panels.nth(2).locator("h3 .i18n-en")).toContainText(
      "preserve long-term trends",
    );
    for (let index = 0; index < await panels.count(); index += 1) {
      await expect(panels.nth(index).locator("h3 .i18n-ja")).toBeHidden();
      await expect(panels.nth(index).locator("p .i18n-ja")).toBeHidden();
    }

    const pipelineCards = page.locator(".pipeline-card");
    await expect(pipelineCards).toHaveCount(4);
    for (let index = 0; index < await pipelineCards.count(); index += 1) {
      await expect(pipelineCards.nth(index).locator("h3 .i18n-en")).toBeVisible();
      await expect(pipelineCards.nth(index).locator("p .i18n-en")).toBeVisible();
      await expect(pipelineCards.nth(index).locator("h3 .i18n-ja")).toBeHidden();
      await expect(pipelineCards.nth(index).locator("p .i18n-ja")).toBeHidden();
    }
  });

  test("About states the summary-and-explainer listing contract honestly", async ({ page }) => {
    await page.goto("/about/");
    const assumption = page.locator(".trust-assumption");
    const sharing = page.locator(".sharing-checklist");
    const assumptionJa = assumption.locator("p .i18n-ja");
    const assumptionEn = assumption.locator("p .i18n-en");
    const sharingJa = sharing.locator("p").first().locator(".i18n-ja");
    const sharingEn = sharing.locator("p").first().locator(".i18n-en");
    await expect(assumptionJa).toContainText("要約は読む優先度を判断するための補助");
    await expect(assumptionEn).toContainText("Summaries support triage");
    await expect(assumptionJa).toContainText("共有前に原文を確認");
    await expect(assumptionEn).toContainText("Confirm the original source before sharing");
    await expect(assumptionJa).toContainText("要約待ちや翻訳表示にはラベル");
    await expect(assumptionEn).toContainText("Pending and translated states are labeled");
    // The listing gate (docs/09-editorial-quality-plan.md 4.4): which surfaces it
    // covers, both conditions, and what happens to an article that misses one.
    await expect(sharingJa).toContainText(
      "一覧、検索、Spotlight、優先度 Top 3、RSS、JSON Feed に載せるのは、AI 要約と解説本文がそろった記事だけです。",
    );
    await expect(sharingEn).toContainText(
      "Listings, search, Spotlight, Ranked Top 3, RSS, and JSON Feed carry only articles that have both an AI summary and an explainer.",
    );
    // The one exception (owner's choice, 2026-12-31).
    await expect(sharingJa).toContainText("月別アーカイブだけは、解説本文の有無にかかわらず AI 要約がある記事を載せます。");
    await expect(sharingEn).toContainText(
      "The monthly archive alone lists every article with an AI summary, with or without an explainer.",
    );
    await expect(sharingJa).toContainText("そろう前の記事も個別ページは直接開けて、準備中と表示します。");
    await expect(sharingEn).toContainText(
      "The page of an article still waiting for either can be opened directly and says so.",
    );
    await expect(sharing).not.toContainText("may include newly collected entries");
    const majorFeed = sharing.locator("p").nth(1);
    await expect(majorFeed.locator(".i18n-ja")).toContainText(
      "要約と解説本文がそろった実効重要度 High (3/3) の新着だけを配信します。",
    );
    await expect(majorFeed.locator(".i18n-en")).toContainText(
      "Major updates RSS includes only listed High (3/3) events with a summary and an explainer.",
    );
    await expect(sharingJa).toContainText("要約はトリアージの補助");
    await expect(sharingEn).toContainText("Summaries support triage");
    await expect(sharingJa).toContainText("共有前に原文を確認");
    await expect(sharingEn).toContainText("confirm the original source before sharing");
    const batchHeading = page.locator("[data-worker-batch-total]");
    const batchTotal = await batchHeading.getAttribute("data-worker-batch-total");
    expect(batchTotal).toBeTruthy();
    if (batchTotal !== "unknown") {
      await expect(batchHeading).toContainText("約 6 時間周期");
      await expect(batchHeading.locator("xpath=following-sibling::p[1]")).toContainText(
        new RegExp(`${batchTotal} batch`),
      );
      await page.goto("/status/");
      await expect(page.locator('[data-health-scope="latest-batch"] small')).toContainText(`/${batchTotal}`);
    } else {
      await expect(batchHeading).toContainText("multi-batch");
    }
  });

  test("Privacy prompt pre-paint state matches storage, host, and route policy", async ({
    context,
    baseURL,
  }) => {
    // 2026-08-09: 広告は本番の標準機能となり同意 UI を描画しない。
    // 状態モデルと本テスト群は、広告オフを有料機能として提供する際に
    // ADVERTISING_REQUIRES_CONSENT を true へ戻せばそのまま復活する。
    test.skip(!ADVERTISING_REQUIRES_CONSENT, "consent UI is not rendered while ads are mandatory");
    expect(baseURL).toBeTruthy();
    await context.route(`${PRODUCTION_ORIGIN}/**`, async (route) => {
      const source = new URL(route.request().url());
      const target = new URL(`${source.pathname}${source.search}`, baseURL!);
      const response = await route.fetch({ url: target.href });
      await route.fulfill({ response });
    });
    await context.route("https://pagead2.googlesyndication.com/**", (route) =>
      route.abort("blockedbyclient"));
    await context.route("**/_astro/*.js", (route) =>
      route.abort("blockedbyclient"));

    const validDate = "2026-07-27T00:00:00.000Z";
    const recordCases: Array<{ name: string; storedValue: string | null }> = [
      { name: "absent record", storedValue: null },
      { name: "malformed JSON", storedValue: "not-json" },
      {
        name: "extra record key",
        storedValue: JSON.stringify({
          version: 1,
          advertising: "allowed",
          decidedAt: validDate,
          analytics: "allowed",
        }),
      },
      {
        name: "old record version",
        storedValue: JSON.stringify({
          version: 0,
          advertising: "allowed",
          decidedAt: validDate,
        }),
      },
      {
        name: "invalid advertising choice",
        storedValue: JSON.stringify({
          version: 1,
          advertising: "unknown",
          decidedAt: validDate,
        }),
      },
      {
        name: "invalid decision date",
        storedValue: JSON.stringify({
          version: 1,
          advertising: "allowed",
          decidedAt: "not-a-date",
        }),
      },
      {
        name: "non-canonical decision date",
        storedValue: JSON.stringify({
          version: 1,
          advertising: "allowed",
          decidedAt: "2026-07-27T09:00:00+09:00",
        }),
      },
      {
        name: "allowed record",
        storedValue: JSON.stringify({
          version: 1,
          advertising: "allowed",
          decidedAt: validDate,
        }),
      },
      {
        name: "denied record",
        storedValue: JSON.stringify({
          version: 1,
          advertising: "denied",
          decidedAt: validDate,
        }),
      },
    ];
    const productionScenarios = recordCases.map(({ name, storedValue }) => {
      const expectedConsent = privacyConsentState(parsePrivacyConsent(storedValue));
      const visible = expectedConsent === "undecided";
      return {
        name: `production ${name}`,
        target: `${PRODUCTION_ORIGIN}/`,
        storedValue,
        expectedConsent,
        expectedState: visible ? "visible" : "hidden",
        visible,
      };
    });
    const scenarios: Array<{
      name: string;
      target: string;
      storedValue: string | null;
      expectedConsent: "allowed" | "denied" | "undecided";
      expectedState: "visible" | "hidden";
      visible: boolean;
      failStorageRead?: boolean;
    }> = [
      ...productionScenarios,
      {
        name: "unavailable production storage",
        target: `${PRODUCTION_ORIGIN}/`,
        storedValue: null,
        failStorageRead: true,
        expectedConsent: "undecided",
        expectedState: "visible",
        visible: true,
      },
      {
        name: "production Privacy route",
        target: `${PRODUCTION_ORIGIN}/privacy/`,
        storedValue: null,
        expectedConsent: "undecided",
        expectedState: "hidden",
        visible: false,
      },
      {
        name: "preview host",
        target: new URL("/", baseURL!).href,
        storedValue: null,
        expectedConsent: "undecided",
        expectedState: "hidden",
        visible: false,
      },
    ];

    for (const scenario of scenarios) {
      const scenarioPage = await context.newPage();
      await scenarioPage.setViewportSize({ width: 390, height: 844 });
      await installPrivacyPromptProbe(scenarioPage, {
        storedValue: scenario.storedValue,
        failStorageRead: scenario.failStorageRead,
      });
      const response = await scenarioPage.goto(scenario.target, {
        waitUntil: "domcontentloaded",
      });
      expect(response?.status(), `${scenario.name} response`).toBeLessThan(400);
      const evidence = await collectStablePrivacyLayout(scenarioPage);
      expect(evidence.stable, `${scenario.name} reaches a stable layout`).toBe(true);
      expect(evidence.firstLayout, `${scenario.name} captures initial prompt layout`).not.toBeNull();
      const firstLayout = requirePresent(
        evidence.firstLayout,
        `${scenario.name} initial prompt layout is unavailable`,
      );
      expect(
        firstLayout.rootState,
        `${scenario.name} sets root state before prompt parsing`,
      ).toBe(scenario.expectedState);
      expect(evidence.rootState, `${scenario.name} keeps root state synchronized`).toBe(
        scenario.expectedState,
      );
      expect(
        evidence.advertisingState,
        `${scenario.name} inline parser matches the shared record parser`,
      ).toBe(scenario.expectedConsent);
      await expect(scenarioPage.locator("html")).not.toHaveAttribute(
        "data-privacy-consent-client",
        "ready",
      );
      expect(evidence.overflow, `${scenario.name} has no horizontal overflow`).toBeLessThanOrEqual(
        0,
      );

      if (scenario.visible) {
        expect(
          firstLayout.display,
          `${scenario.name} is visible in its first layout`,
        ).not.toBe("none");
        expect(
          firstLayout.height,
          `${scenario.name} reserves prompt height before client initialization`,
        ).toBeGreaterThan(0);
        expect(evidence.promptVisible, `${scenario.name} stays visible after initialization`).toBe(
          true,
        );
        expect(evidence.promptHidden, `${scenario.name} removes hidden after initialization`).toBe(
          false,
        );
        expect(evidence.promptInert, `${scenario.name} removes inert after initialization`).toBe(
          false,
        );
      } else {
        expect(
          firstLayout.display,
          `${scenario.name} never paints the prompt`,
        ).toBe("none");
        expect(firstLayout.height, `${scenario.name} reserves no prompt height`).toBe(0);
        expect(evidence.promptVisible, `${scenario.name} remains prompt-free`).toBe(false);
        expect(evidence.promptHidden, `${scenario.name} keeps hidden semantics`).toBe(true);
        expect(evidence.promptInert, `${scenario.name} keeps inert semantics`).toBe(true);
      }
      await scenarioPage.close();
    }

    await context.unrouteAll({ behavior: "ignoreErrors" });
  });

  test("Privacy prompt stays operable when the deferred client bundle is blocked", async ({
    page,
    baseURL,
  }) => {
    // 2026-08-09: 広告は本番の標準機能となり同意 UI を描画しない。
    // 状態モデルと本テスト群は、広告オフを有料機能として提供する際に
    // ADVERTISING_REQUIRES_CONSENT を true へ戻せばそのまま復活する。
    test.skip(!ADVERTISING_REQUIRES_CONSENT, "consent UI is not rendered while ads are mandatory");
    expect(baseURL).toBeTruthy();
    let advertisingRequests = 0;
    await routeProductionHostToPreview(page, baseURL!);
    await page.route("https://pagead2.googlesyndication.com/**", async (route) => {
      advertisingRequests += 1;
      await route.abort("blockedbyclient");
    });
    await page.route(`${PRODUCTION_ORIGIN}/_astro/*.js`, (route) =>
      route.abort("blockedbyclient"));
    await installPrivacyPromptProbe(page, { storedValue: null });
    await page.setViewportSize({ width: 390, height: 844 });

    const response = await page.goto(`${PRODUCTION_ORIGIN}/`, {
      waitUntil: "domcontentloaded",
    });
    expect(response?.status()).toBeLessThan(400);
    const initial = await collectStablePrivacyLayout(page);
    const initialLayout = requirePresent(
      initial.firstLayout,
      "deferred-client prompt layout is unavailable",
    );
    expect(initialLayout.display).not.toBe("none");
    expect(initialLayout.height).toBeGreaterThan(0);
    expect(initial.promptVisible).toBe(true);
    expect(initial.promptHidden).toBe(false);
    expect(initial.promptInert).toBe(false);
    expect(initial.rootState).toBe("visible");
    await expect(page.locator("html")).not.toHaveAttribute(
      "data-privacy-consent-client",
      "ready",
    );
    await expect(page.locator('script[src*="googlesyndication"]')).toHaveCount(0);
    expect(advertisingRequests).toBe(0);

    await page.getByRole("button", { name: "広告を許可" }).click();
    const storedValue = await page.evaluate((storageKey) =>
      window.localStorage.getItem(storageKey), PRIVACY_CONSENT_STORAGE_KEY);
    const record = parsePrivacyConsent(storedValue);
    expect(record?.advertising).toBe("allowed");
    const prompt = page.locator(".privacy-consent-prompt");
    await expect(prompt).toBeHidden();
    await expect(prompt).toHaveAttribute("inert", "");
    await expect(page.locator("html")).toHaveAttribute(
      "data-advertising-consent",
      "allowed",
    );
    await expect(page.locator('script[src*="googlesyndication"]')).toHaveCount(0);
    expect(advertisingRequests).toBe(0);
    await page.unrouteAll({ behavior: "ignoreErrors" });
  });

  test("Privacy consent prompt keeps first-load CLS within the good threshold", async ({
    browser,
    baseURL,
  }) => {
    // 2026-08-09: 広告は本番の標準機能となり同意 UI を描画しない。
    // 状態モデルと本テスト群は、広告オフを有料機能として提供する際に
    // ADVERTISING_REQUIRES_CONSENT を true へ戻せばそのまま復活する。
    test.skip(!ADVERTISING_REQUIRES_CONSENT, "consent UI is not rendered while ads are mandatory");
    expect(baseURL).toBeTruthy();
    const results: Array<{ name: string; cls: number }> = [];

    for (const viewport of [
      { name: "mobile", width: 390, height: 844 },
      { name: "desktop", width: 1280, height: 900 },
    ] as const) {
      const context = await browser.newContext({
        viewport: { width: viewport.width, height: viewport.height },
      });
      await serveExternalImagesLocally(context);
      const scenarioPage = await context.newPage();
      await routeProductionHostToPreview(scenarioPage, baseURL!);
      await scenarioPage.route(
        "https://pagead2.googlesyndication.com/**",
        (route) => route.abort("blockedbyclient"),
      );
      await installPrivacyPromptProbe(scenarioPage, {
        storedValue: null,
        measureLayoutShift: true,
      });
      const response = await scenarioPage.goto(`${PRODUCTION_ORIGIN}/`, {
        waitUntil: "domcontentloaded",
      });
      expect(response?.status(), `${viewport.name} response`).toBeLessThan(400);
      const evidence = await collectStablePrivacyLayout(scenarioPage);
      expect(evidence.stable, `${viewport.name} reaches a stable layout`).toBe(true);
      const firstLayout = requirePresent(
        evidence.firstLayout,
        `${viewport.name} initial prompt layout is unavailable`,
      );
      expect(
        firstLayout.display,
        `${viewport.name} prompt participates in the first layout`,
      ).not.toBe("none");
      expect(firstLayout.height).toBeGreaterThan(0);
      expect(evidence.promptVisible).toBe(true);
      expect(evidence.rootState).toBe("visible");
      expect(evidence.overflow).toBeLessThanOrEqual(0);
      expect(evidence.cls, `${viewport.name} exposes LayoutShift metrics`).not.toBeNull();
      expect(evidence.cls!, `${viewport.name} CLS remains good`).toBeLessThanOrEqual(0.1);
      results.push({ name: viewport.name, cls: evidence.cls! });
      await scenarioPage.unrouteAll({ behavior: "ignoreErrors" });
      await context.close();
    }

    console.log(
      `CONSENT_CLS: ${results.map((result) => `${result.name}=${result.cls.toFixed(4)}`).join(" ")}`,
    );
  });

  test("Privacy keeps optional ads off by default and exposes bilingual controls", async ({
    page,
  }) => {
    // 2026-08-09: 広告は本番の標準機能となり同意 UI を描画しない。
    // 状態モデルと本テスト群は、広告オフを有料機能として提供する際に
    // ADVERTISING_REQUIRES_CONSENT を true へ戻せばそのまま復活する。
    test.skip(!ADVERTISING_REQUIRES_CONSENT, "consent UI is not rendered while ads are mandatory");
    let deleteStatus = 200;
    await page.addInitScript(() => window.localStorage.clear());
    await page.route("**/api/reactions/config", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          config: {
            databaseBinding: true,
            hmacSecret: true,
            turnstileSecret: false,
            publicSiteKey: false,
            configured: false,
          },
        }),
      });
    });
    await page.route("**/api/reactions/identity", async (route) => {
      expect(route.request().method()).toBe("DELETE");
      await route.fulfill({
        status: deleteStatus,
        contentType: "application/json",
        body: deleteStatus === 200
          ? JSON.stringify({ identity: { ready: false, deleted: true } })
          : JSON.stringify({ error: { code: "service_unavailable" } }),
      });
    });

    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto("/privacy/");
    await expect(page.locator("body")).toHaveClass(/privacy-page/);
    await expect(page.locator(".footer-bar")).toHaveCSS("position", "static");
    await expect(page.locator("#privacy-heading")).toBeVisible();
    await expect(page.locator('meta[name="description"]')).toHaveAttribute(
      "content",
      /TECH Dashboardのデータ取扱い/,
    );
    // 2026-08-09: 広告は本番の標準機能となり、同意 UI (バナー / 選択ボタン) は
    // 描画しない。preview host なので広告 script も読み込まれない。
    await expect(page.locator(".privacy-consent-prompt")).toHaveCount(0);
    await expect(page.locator("[data-consent-choice]")).toHaveCount(0);
    await expect(page.getByRole("complementary", { name: "プライバシーページの案内" })).toBeVisible();
    await expect(page.locator('script[src*="googlesyndication"]')).toHaveCount(0);
    // クレジットは運営者名のみ。メールアドレスは掲載せず GitHub Issues へ寄せる。
    await expect(page.locator("#contact")).toContainText("Studio344");
    await expect(page.locator("#contact")).toContainText("日本");
    await expect(page.locator("#contact")).not.toContainText("@");
    await expect(page.locator('a[href^="mailto:"]')).toHaveCount(0);
    await expect(page.locator("#contact").locator('a[href*="github.com"]')).toBeVisible();
    const rumPractice = page.locator('[data-privacy-practice="rum"]');
    await expect(rumPractice).toBeVisible();
    await expect(rumPractice.locator("dt .i18n-ja")).toHaveText("パフォーマンス計測 (RUM)");
    await expect(rumPractice.locator("dd > .i18n-ja")).toBeVisible();
    await expect(rumPractice.locator("dd > .i18n-ja")).toContainText(
      "Cloudflare Web Analytics",
    );
    await expect(rumPractice.locator("dd > .i18n-en")).toBeHidden();
    expect(
      await page
        .locator(".privacy-practices > [data-privacy-practice]")
        .evaluateAll((items) => items.map((item) => item.getAttribute("data-privacy-practice"))),
    ).toEqual(["display", "search", "rum", "delivery", "media", "retention"]);

    const denied = page.getByRole("button", { name: "広告なしで続行" });
    await denied.click();
    await expect(denied).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator('[data-consent-status="denied"]')).toBeVisible();
    expect(
      await page.evaluate(() => {
        const value = window.localStorage.getItem("td:privacy-consent:v1");
        return value ? JSON.parse(value) : null;
      }),
    ).toMatchObject({ version: 1, advertising: "denied" });

    const allowed = page.getByRole("button", { name: "広告を許可" });
    await allowed.click();
    await expect(allowed).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator('[data-consent-status="allowed"]')).toBeVisible();
    await expect(page.locator('script[src*="googlesyndication"]')).toHaveCount(0);

    await page.evaluate(() => {
      window.localStorage.setItem("tech-dashboard-arxiv-view", "compact");
    });
    const clearPreferences = page.getByRole("button", { name: "ローカル設定を消去" });
    await clearPreferences.click();
    await expect(clearPreferences).toBeFocused();
    expect(
      await page.evaluate(() => ({
        consent: window.localStorage.getItem("td:privacy-consent:v1"),
        language: window.localStorage.getItem("td:lang"),
        arxiv: window.localStorage.getItem("tech-dashboard-arxiv-view"),
      })),
    ).toEqual({ consent: null, language: null, arxiv: null });

    const deleteOpen = page.locator("[data-reaction-delete-open]");
    await expect(deleteOpen).toHaveAccessibleName("削除を確認");
    await expect(
      page.locator('[data-reaction-delete-availability="ready"]'),
    ).toBeVisible();
    await deleteOpen.click();
    const confirmation = page.locator("[data-reaction-delete-confirmation]");
    await expect(confirmation).toBeVisible();
    await expect(deleteOpen).toHaveAttribute("aria-expanded", "true");
    await expect(page.getByRole("button", { name: "キャンセル" })).toBeFocused();
    await page.getByRole("button", { name: "削除する" }).click();
    await expect(page.locator('[data-privacy-control-status="success"]')).toBeVisible();
    await expect(deleteOpen).toBeFocused();
    await expect(deleteOpen).toHaveAttribute("aria-expanded", "false");

    deleteStatus = 503;
    await deleteOpen.click();
    const deleteConfirm = page.getByRole("button", { name: "削除する" });
    await deleteConfirm.click();
    await expect(page.locator('[data-privacy-control-status="error"]')).toBeVisible();
    await expect(deleteConfirm).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(confirmation).toBeHidden();
    await expect(deleteOpen).toBeFocused();

    await page.locator('.lang-btn[data-lang="en"]').click();
    await expect(page.locator("#privacy-heading .i18n-en")).toBeVisible();
    await expect(page.locator("#privacy-heading .i18n-ja")).toBeHidden();
    await expect(page.locator("#choices .i18n-en").first()).toBeVisible();
    await expect(page.locator('meta[name="description"]')).toHaveAttribute(
      "content",
      /TECH Dashboard privacy, advertising consent/,
    );
    await expect(page.getByRole("group", { name: "Advertising consent setting" })).toBeVisible();
    await expect(page.getByRole("complementary", { name: "Privacy page navigation" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Continue without ads" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Allow advertising" })).toBeVisible();
    await expect(rumPractice.locator("dt .i18n-en")).toHaveText(
      "Performance measurement (RUM)",
    );
    await expect(rumPractice.locator("dd > .i18n-en")).toBeVisible();
    await expect(rumPractice.locator("dd > .i18n-en")).toContainText(
      /independently of optional advertising consent/i,
    );
    await expect(rumPractice.locator("dd > .i18n-ja")).toBeHidden();
    await expect(
      page.getByRole("link", { name: /Privacy policy .*opens in a new tab/ }).first(),
    ).toBeVisible();

    await page.setViewportSize({ width: 390, height: 844 });
    const tabbar = page.getByRole("navigation", { name: "Primary" });
    await tabbar.getByRole("button", { name: /Menu/ }).click();
    const privacyMenuLink = page.locator("#site-menu").getByRole("link", {
      name: /Privacy/,
    });
    await expect(privacyMenuLink).toBeVisible();
    await expect(privacyMenuLink).toHaveAttribute("aria-current", "page");
    await page.keyboard.press("Escape");
    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth))
      .toBe(true);
    const rumGeometry = await rumPractice.evaluate((item) => {
      const itemRect = item.getBoundingClientRect();
      const termRect = item.querySelector("dt")?.getBoundingClientRect();
      const descriptionRect = item.querySelector("dd")?.getBoundingClientRect();
      return {
        viewportWidth: window.innerWidth,
        item: {
          left: itemRect.left,
          right: itemRect.right,
        },
        termBottom: termRect?.bottom ?? 0,
        descriptionTop: descriptionRect?.top ?? 0,
      };
    });
    expect(rumGeometry.item.left).toBeGreaterThanOrEqual(0);
    expect(rumGeometry.item.right).toBeLessThanOrEqual(rumGeometry.viewportWidth);
    expect(rumGeometry.descriptionTop).toBeGreaterThanOrEqual(rumGeometry.termBottom);
    const targetHeights = await page
      .locator(
        ".consent-actions button, .privacy-controls button, .privacy-rail nav a, .third-party-list a, .privacy-contact a",
      )
      .evaluateAll((nodes) =>
        nodes
          .filter((node) => node instanceof HTMLElement && node.getClientRects().length > 0)
          .map((node) => node.getBoundingClientRect().height),
      );
    expect(targetHeights.length).toBeGreaterThan(0);
    expect(targetHeights.every((height) => height >= 44)).toBe(true);

    await page.setViewportSize({ width: 375, height: 667 });
    await deleteOpen.scrollIntoViewIfNeeded();
    await deleteOpen.click();
    await expect(confirmation).toBeVisible();
    await expect
      .poll(async () => {
        const [confirmationBox, tabbarBox] = await Promise.all([
          confirmation.boundingBox(),
          tabbar.boundingBox(),
        ]);
        return confirmationBox && tabbarBox
          ? tabbarBox.y - (confirmationBox.y + confirmationBox.height)
          : -1;
      })
      .toBeGreaterThanOrEqual(8);
    await page.getByRole("button", { name: "Delete data" }).click();
    const errorStatus = page.locator('[data-privacy-control-status="error"]');
    await expect(errorStatus).toBeVisible();
    await expect
      .poll(async () => {
        const [statusBox, tabbarBox] = await Promise.all([
          errorStatus.boundingBox(),
          tabbar.boundingBox(),
        ]);
        return statusBox && tabbarBox
          ? tabbarBox.y - (statusBox.y + statusBox.height)
          : -1;
      })
      .toBeGreaterThanOrEqual(8);
  });

  test("Privacy prompt stays compact, in flow, and clear of priority content", async ({
    page,
    baseURL,
  }) => {
    // 2026-08-09: 広告は本番の標準機能となり同意 UI を描画しない。
    // 状態モデルと本テスト群は、広告オフを有料機能として提供する際に
    // ADVERTISING_REQUIRES_CONSENT を true へ戻せばそのまま復活する。
    test.skip(!ADVERTISING_REQUIRES_CONSENT, "consent UI is not rendered while ads are mandatory");
    expect(baseURL).toBeTruthy();
    await routeProductionHostToPreview(page, baseURL!);
    await page.route("https://pagead2.googlesyndication.com/**", (route) =>
      route.abort("blockedbyclient"));
    await installPrivacyPromptProbe(page, { storedValue: null });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`${PRODUCTION_ORIGIN}/`);
    const prompt = page.locator(".privacy-consent-prompt");
    await expect(prompt).toBeVisible();

    for (const viewport of [
      { width: 320, height: 667 },
      { width: 375, height: 667 },
      { width: 390, height: 844 },
      { width: 414, height: 844 },
      { width: 720, height: 844 },
      { width: 721, height: 900 },
      { width: 768, height: 900 },
      { width: 1280, height: 900 },
      { width: 1440, height: 900 },
    ]) {
      await page.setViewportSize(viewport);
      await page.evaluate(
        () => new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
      );
      const metrics = await page.evaluate(() => {
        const prompt = document.querySelector<HTMLElement>(".privacy-consent-prompt");
        const featured = document.querySelector<HTMLElement>("article.featured");
        const tabbar = document.querySelector<HTMLElement>(".mobile-tabbar");
        const footer = document.querySelector<HTMLElement>(".footer-bar");
        const featuredSummary = document.querySelector<HTMLElement>(".featured-sum.i18n-ja");
        if (!prompt || !featured || !tabbar || !footer || !featuredSummary) return null;
        const promptBox = prompt.getBoundingClientRect();
        const featuredBox = featured.getBoundingClientRect();
        const tabbarBox = tabbar.getBoundingClientRect();
        const footerBox = footer.getBoundingClientRect();
        const featuredSummaryBox = featuredSummary.getBoundingClientRect();
        const intersects = (left: DOMRect, right: DOMRect) =>
          left.left < right.right
          && left.right > right.left
          && left.top < right.bottom
          && left.bottom > right.top;
        const priorityOverlaps = [
          ...document.querySelectorAll<HTMLElement>(
            ".banner, .ticker-bar, article.featured, .top-rank, article.card",
          ),
        ]
          .filter((element) => element.getClientRects().length > 0)
          .filter((element) => intersects(promptBox, element.getBoundingClientRect()))
          .map((element) => element.className);
        const focusableOverlaps = [
          ...document.querySelectorAll<HTMLElement>("a, button, input, summary, [tabindex]"),
        ]
          .filter((element) => !prompt.contains(element) && element.getClientRects().length > 0)
          .filter((element) => intersects(promptBox, element.getBoundingClientRect()))
          .map((element) => element.outerHTML.slice(0, 120));
        const footerFocusableOverlaps = [
          ...document.querySelectorAll<HTMLElement>(
            "a, button, input, summary, [tabindex]",
          ),
        ]
          .filter((element) => !footer.contains(element) && element.getClientRects().length > 0)
          .filter((element) => intersects(footerBox, element.getBoundingClientRect()))
          .map((element) => element.outerHTML.slice(0, 120));
        return {
          position: getComputedStyle(prompt).position,
          promptHidden: prompt.hidden,
          promptInert: prompt.hasAttribute("inert"),
          promptTop: promptBox.top,
          promptLeft: promptBox.left,
          promptRight: promptBox.right,
          promptBottom: promptBox.bottom,
          featuredTop: featuredBox.top,
          featuredSummaryBottom: featuredSummaryBox.bottom,
          tabbarVisible: tabbarBox.width > 0 && tabbarBox.height > 0,
          tabbarTop: tabbarBox.top,
          tabbarLeft: tabbarBox.left,
          tabbarRight: tabbarBox.right,
          tabbarBottom: tabbarBox.bottom,
          priorityOverlaps,
          focusableOverlaps,
          footerPosition: getComputedStyle(footer).position,
          footerFocusableOverlaps,
          targets: [...prompt.querySelectorAll<HTMLElement>("a, button")].map((target) => {
            const box = target.getBoundingClientRect();
            const hit = document.elementFromPoint(
              box.x + box.width / 2,
              box.y + box.height / 2,
            );
            return {
              width: box.width,
              height: box.height,
              left: box.left,
              right: box.right,
              centerHit: hit === target || target.contains(hit),
            };
          }),
          overflow: document.documentElement.scrollWidth - window.innerWidth,
          viewportWidth: window.innerWidth,
          viewportHeight: window.innerHeight,
        };
      });
      expect(metrics, `${viewport.width}px prompt metrics`).not.toBeNull();
      expect(metrics!.position, `${viewport.width}px prompt stays in document flow`).toBe("relative");
      expect(metrics!.promptHidden, `${viewport.width}px prompt is not hidden`).toBe(false);
      expect(metrics!.promptInert, `${viewport.width}px prompt is operable`).toBe(false);
      expect(metrics!.promptTop, `${viewport.width}px prompt stays inside the top edge`).toBeGreaterThanOrEqual(
        0,
      );
      expect(metrics!.promptLeft, `${viewport.width}px prompt stays inside the left edge`).toBeGreaterThanOrEqual(
        0,
      );
      expect(metrics!.promptRight, `${viewport.width}px prompt stays inside the right edge`).toBeLessThanOrEqual(
        metrics!.viewportWidth,
      );
      expect(metrics!.targets.length, `${viewport.width}px exposes consent controls`).toBe(3);
      expect(
        metrics!.targets.every((target) =>
          target.width >= 44
          && target.height >= 44
          && target.left >= 0
          && target.right <= metrics!.viewportWidth
          && target.centerHit
        ),
        `${viewport.width}px consent targets remain at least 44px, visible, and hit-testable`,
      ).toBe(true);
      expect(
        metrics!.priorityOverlaps,
        `${viewport.width}px prompt does not cover priority surfaces`,
      ).toEqual([]);
      expect(
        metrics!.focusableOverlaps,
        `${viewport.width}px prompt does not cover focusable controls`,
      ).toEqual([]);
      expect(
        metrics!.footerFocusableOverlaps,
        `${viewport.width}px footer does not cover focusable controls`,
      ).toEqual([]);
      expect(metrics!.overflow, `${viewport.width}px has no horizontal overflow`).toBeLessThanOrEqual(0);
      expect(
        metrics!.featuredTop - metrics!.promptBottom,
        `${viewport.width}px prompt ends before the first decision card`,
      ).toBeGreaterThanOrEqual(8);

      if (viewport.width <= 720) {
        expect(metrics!.tabbarVisible, `${viewport.width}px keeps the mobile tabbar`).toBe(true);
        expect(metrics!.tabbarLeft, `${viewport.width}px tabbar starts at the viewport edge`).toBe(0);
        expect(metrics!.tabbarRight, `${viewport.width}px tabbar ends at the viewport edge`).toBe(
          metrics!.viewportWidth,
        );
        expect(
          Math.abs(metrics!.tabbarBottom - metrics!.viewportHeight),
          `${viewport.width}px tabbar keeps its bottom-edge contract`,
        ).toBeLessThanOrEqual(LAYOUT_SUBPIXEL_EPSILON_PX);
      } else {
        expect(metrics!.tabbarVisible, `${viewport.width}px hides the mobile tabbar`).toBe(false);
        expect(
          metrics!.footerPosition,
          `${viewport.width}px consent state keeps the footer in normal flow`,
        ).toBe("static");
      }

      if (viewport.width === 375 || viewport.width === 390) {
        expect(
          metrics!.featuredTop,
          `${viewport.width}px keeps the first priority item in the initial decision area`,
        ).toBeLessThanOrEqual(420);
        expect(
          metrics!.tabbarVisible
            ? metrics!.tabbarTop - metrics!.featuredSummaryBottom
            : -1,
          `${viewport.width}px keeps the complete Featured summary above the tabbar`,
        ).toBeGreaterThanOrEqual(8);
      }
    }

    await page.setViewportSize({ width: 390, height: 844 });
    await page.reload({ waitUntil: "domcontentloaded" });
    const promptDetails = page.locator(".privacy-consent-prompt").getByRole("link", {
      name: "プライバシーの詳細",
    });
    const promptDecline = page.locator(".privacy-consent-prompt").getByRole("button", {
      name: "広告を拒否",
    });
    const promptAllow = page.locator(".privacy-consent-prompt").getByRole("button", {
      name: "広告を許可",
    });
    const tabbarMenu = page.getByRole("navigation", { name: "Primary" }).getByRole("button", {
      name: /Menu/,
    });
    await tabbarMenu.focus();
    await page.keyboard.press("Tab");
    await expect(promptDetails).toBeFocused();
    expect(await promptDetails.evaluate((element) => getComputedStyle(element).outlineStyle)).not.toBe(
      "none",
    );
    await page.keyboard.press("Tab");
    await expect(promptDecline).toBeFocused();
    expect(await promptDecline.evaluate((element) => getComputedStyle(element).outlineStyle)).not.toBe(
      "none",
    );
    await page.keyboard.press("Tab");
    await expect(promptAllow).toBeFocused();
    expect(await promptAllow.evaluate((element) => getComputedStyle(element).outlineStyle)).not.toBe(
      "none",
    );

    await page.locator('.lang-btn[data-lang="en"]').click();
    await expect(page.getByRole("group", { name: "Advertising consent" })).toBeVisible();
    await expect(
      page.locator(".privacy-consent-prompt").getByRole("link", {
        name: "Privacy details",
      }),
    ).toBeVisible();
    await expect(
      page.locator(".privacy-consent-prompt").getByRole("button", {
        name: "Decline advertising",
      }),
    ).toBeVisible();
    await expect(
      page.locator(".privacy-consent-prompt").getByRole("button", {
        name: "Allow advertising",
      }),
    ).toBeVisible();
    await page.unrouteAll({ behavior: "ignoreErrors" });
  });

  test("Privacy prompt and narrow Search keep separate hit targets", async ({
    page,
    baseURL,
  }) => {
    // 2026-08-09: 広告は本番の標準機能となり同意 UI を描画しない。
    // 状態モデルと本テスト群は、広告オフを有料機能として提供する際に
    // ADVERTISING_REQUIRES_CONSENT を true へ戻せばそのまま復活する。
    test.skip(!ADVERTISING_REQUIRES_CONSENT, "consent UI is not rendered while ads are mandatory");
    expect(baseURL).toBeTruthy();
    await routeProductionHostToPreview(page, baseURL!);
    await page.route("https://pagead2.googlesyndication.com/**", (route) =>
      route.abort("blockedbyclient"));
    await installPrivacyPromptProbe(page, { storedValue: null });

    for (const viewport of [
      { width: 360, height: 800 },
      { width: 390, height: 844 },
      { width: 768, height: 900 },
    ]) {
      await page.setViewportSize(viewport);
      await page.goto(`${PRODUCTION_ORIGIN}/search/?q=Copilot`, {
        waitUntil: "domcontentloaded",
      });
      const metrics = await page.evaluate(() => {
        const prompt = document.querySelector<HTMLElement>(".privacy-consent-prompt");
        const search = document.querySelector<HTMLElement>(".search.is-open");
        if (!prompt || !search) return null;
        const promptBox = prompt.getBoundingClientRect();
        const searchBox = search.getBoundingClientRect();
        const overlap = Math.max(
          0,
          Math.min(promptBox.bottom, searchBox.bottom)
            - Math.max(promptBox.top, searchBox.top),
        );
        return {
          overlap,
          gap: searchBox.top - promptBox.bottom,
          targetHits: [...prompt.querySelectorAll<HTMLElement>("a, button")].map((target) => {
            const box = target.getBoundingClientRect();
            const hit = document.elementFromPoint(
              box.x + box.width / 2,
              box.y + box.height / 2,
            );
            return hit === target || target.contains(hit);
          }),
          overflow: document.documentElement.scrollWidth - window.innerWidth,
        };
      });
      expect(metrics, `${viewport.width}px Search/consent metrics`).not.toBeNull();
      expect(metrics!.overlap, `${viewport.width}px Search does not cover consent`).toBe(0);
      expect(metrics!.gap, `${viewport.width}px Search clears consent by 8px`).toBeGreaterThanOrEqual(
        8,
      );
      expect(
        metrics!.targetHits,
        `${viewport.width}px each consent target owns its center hit point`,
      ).toEqual([true, true, true]);
      expect(metrics!.overflow, `${viewport.width}px Search has no horizontal overflow`).toBeLessThanOrEqual(
        0,
      );
      for (const language of ["en", "ja"]) {
        await page.locator(`.lang-btn[data-lang="${language}"]`).click();
        await expect
          .poll(async () => {
            const [promptBox, searchBox] = await Promise.all([
              page.locator(".privacy-consent-prompt").boundingBox(),
              page.locator(".search.is-open").boundingBox(),
            ]);
            return promptBox && searchBox
              ? searchBox.y - (promptBox.y + promptBox.height)
              : -1;
          })
          .toBeGreaterThanOrEqual(8);
      }
    }
    await page.unrouteAll({ behavior: "ignoreErrors" });
  });

  test("Narrow Search follows a consent prompt revealed by cross-tab state", async ({
    page,
    baseURL,
  }) => {
    // 2026-08-09: 広告は本番の標準機能となり同意 UI / 撤回経路を出さない。
    // ADVERTISING_REQUIRES_CONSENT を true へ戻せば本テストも復活する。
    test.skip(!ADVERTISING_REQUIRES_CONSENT, "consent UI is not rendered while ads are mandatory");
    expect(baseURL).toBeTruthy();
    await routeProductionHostToPreview(page, baseURL!);
    await page.route("https://pagead2.googlesyndication.com/**", (route) =>
      route.abort("blockedbyclient"));
    await page.addInitScript((storageKey) => {
      window.localStorage.setItem(
        storageKey,
        JSON.stringify({
          version: 1,
          advertising: "denied",
          decidedAt: "2026-07-27T00:00:00.000Z",
        }),
      );
    }, PRIVACY_CONSENT_STORAGE_KEY);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`${PRODUCTION_ORIGIN}/search/?q=Copilot`, {
      waitUntil: "domcontentloaded",
    });

    const prompt = page.locator(".privacy-consent-prompt");
    const search = page.locator(".search.is-open");
    const input = search.getByRole("combobox", { name: "Search updates" });
    await expect(prompt).toBeHidden();
    await expect(search).toBeVisible();
    await expect(input).toBeFocused();

    await page.evaluate((storageKey) => {
      const oldValue = window.localStorage.getItem(storageKey);
      window.localStorage.removeItem(storageKey);
      window.dispatchEvent(new StorageEvent("storage", {
        key: storageKey,
        oldValue,
        newValue: null,
        storageArea: window.localStorage,
      }));
    }, PRIVACY_CONSENT_STORAGE_KEY);

    await expect(prompt).toBeVisible();
    await expect(input).toBeFocused();
    await expect
      .poll(async () => {
        const [promptBox, searchBox] = await Promise.all([
          prompt.boundingBox(),
          search.boundingBox(),
        ]);
        return promptBox && searchBox
          ? searchBox.y - (promptBox.y + promptBox.height)
          : -1;
      })
      .toBeGreaterThanOrEqual(8);
    const targetHits = await prompt.locator("a, button").evaluateAll((targets) =>
      targets.map((target) => {
        const box = target.getBoundingClientRect();
        const hit = document.elementFromPoint(
          box.x + box.width / 2,
          box.y + box.height / 2,
        );
        return hit === target || target.contains(hit);
      }),
    );
    expect(targetHits).toEqual([true, true, true]);
    await page.unrouteAll({ behavior: "ignoreErrors" });
  });

  test("Privacy prompt remains clear of pending and ready article details", async ({
    page,
    baseURL,
  }) => {
    // 2026-08-09: 広告は本番の標準機能となり同意 UI / 撤回経路を出さない。
    // ADVERTISING_REQUIRES_CONSENT を true へ戻せば本テストも復活する。
    test.skip(!ADVERTISING_REQUIRES_CONSENT, "consent UI is not rendered while ads are mandatory");
    expect(baseURL).toBeTruthy();
    await routeProductionHostToPreview(page, baseURL!);
    await page.route("https://pagead2.googlesyndication.com/**", (route) =>
      route.abort("blockedbyclient"));
    await installPrivacyPromptProbe(page, { storedValue: null });

    const entries = (JSON.parse(readFileSync("data/index.json", "utf8")) as {
      entries: Array<SummaryFixtureEntry & { archiveTier?: string }>;
    }).entries.filter((entry) => entry.archiveTier !== "cold" && entry.archiveTier !== "dropped");
    const hasSummary = (entry: SummaryFixtureEntry) =>
      Boolean(
        summaryForLangWithFallback(entry, "ja").text
        || summaryForLangWithFallback(entry, "en").text
      );
    const readyEntry = entries.find(hasSummary);
    expect(readyEntry, "the generated corpus exposes a ready detail fixture").toBeTruthy();
    const fixtures = [
      { state: "ready", entry: readyEntry!, syntheticPending: false },
      { state: "pending", entry: readyEntry!, syntheticPending: true },
    ] as const;

    for (const fixture of fixtures) {
      for (const viewport of [
        { width: 390, height: 844 },
        { width: 1440, height: 900 },
      ]) {
        await page.setViewportSize(viewport);
        await page.goto(`${PRODUCTION_ORIGIN}/e/${fixture.entry.id}/`, {
          waitUntil: "domcontentloaded",
        });
        if (fixture.syntheticPending) {
          await page.evaluate(() => {
            const article = document.querySelector<HTMLElement>("article.entry-detail");
            const head = document.querySelector<HTMLElement>(".ed-head");
            if (!article || !head) throw new Error("article detail fixture is unavailable");
            article.dataset.summaryState = "pending";
            const pending = document.createElement("section");
            pending.className = "ed-pending-summary";
            pending.setAttribute("aria-labelledby", "synthetic-pending-summary-heading");
            pending.innerHTML = [
              '<strong id="synthetic-pending-summary-heading">AI 要約 準備待ち</strong>',
              "<p>AI 要約は準備中です。共有前に元記事を確認してください。</p>",
            ].join("");
            head.after(pending);
          });
        }
        const prompt = page.locator(".privacy-consent-prompt");
        const article = page.locator("article.entry-detail");
        await expect(prompt).toBeVisible();
        await expect(article).toHaveAttribute("data-summary-state", fixture.state);
        const metrics = await page.evaluate(() => {
          const prompt = document.querySelector<HTMLElement>(".privacy-consent-prompt");
          const article = document.querySelector<HTMLElement>("article.entry-detail");
          if (!prompt || !article) return null;
          const promptBox = prompt.getBoundingClientRect();
          const articleBox = article.getBoundingClientRect();
          const intersects = (left: DOMRect, right: DOMRect) =>
            left.left < right.right
            && left.right > right.left
            && left.top < right.bottom
            && left.bottom > right.top;
          const contentOverlaps = [
            ...document.querySelectorAll<HTMLElement>(
              ".ed-hero, .ed-head, .ed-pending-summary, .ed-tldr, .ed-summary-only",
            ),
          ]
            .filter((element) => element.getClientRects().length > 0)
            .filter((element) => intersects(promptBox, element.getBoundingClientRect()))
            .map((element) => element.className);
          const focusableOverlaps = [
            ...document.querySelectorAll<HTMLElement>("a, button, input, [tabindex]"),
          ]
            .filter((element) => !prompt.contains(element) && element.getClientRects().length > 0)
            .filter((element) => intersects(promptBox, element.getBoundingClientRect()))
            .map((element) => element.outerHTML.slice(0, 120));
          return {
            position: getComputedStyle(prompt).position,
            promptBottom: promptBox.bottom,
            articleTop: articleBox.top,
            contentOverlaps,
            focusableOverlaps,
            overflow: document.documentElement.scrollWidth - window.innerWidth,
          };
        });
        expect(metrics, `${fixture.state} ${viewport.width}px detail metrics`).not.toBeNull();
        expect(metrics!.position).toBe("relative");
        expect(metrics!.articleTop - metrics!.promptBottom).toBeGreaterThanOrEqual(0);
        expect(metrics!.contentOverlaps).toEqual([]);
        expect(metrics!.focusableOverlaps).toEqual([]);
        expect(metrics!.overflow).toBeLessThanOrEqual(0);
      }
    }
    await page.unrouteAll({ behavior: "ignoreErrors" });
  });

  test("Privacy deletion fails closed when the runtime endpoint is unavailable", async ({
    page,
  }) => {
    await page.route("**/api/reactions/config", (route) =>
      route.fulfill({
        status: 404,
        contentType: "application/json",
        body: JSON.stringify({ error: { code: "not_found" } }),
      }));
    await page.goto("/privacy/");
    const card = page.locator("[data-reaction-delete-card]");
    await expect(card).toHaveAttribute(
      "data-reaction-delete-state",
      "unavailable",
    );
    await expect(
      card.locator('[data-reaction-delete-availability="unavailable"]'),
    ).toBeVisible();
    await expect(card.locator("[data-reaction-delete-open]")).toBeHidden();
    // Proofread copy: the Japanese no longer welds "preview"/"API" onto kana
    // (web/src/pages/privacy.astro). Match the corrected wording.
    await expect(card).toContainText("静的プレビューでは削除 API を確認できません");
  });

  test("Advertising loads only for current explicit consent on the production host", async ({
    page,
    baseURL,
  }) => {
    // 2026-08-09: 広告は本番の標準機能となり同意 UI / 撤回経路を出さない。
    // ADVERTISING_REQUIRES_CONSENT を true へ戻せば本テストも復活する。
    test.skip(!ADVERTISING_REQUIRES_CONSENT, "consent UI is not rendered while ads are mandatory");
    expect(baseURL).toBeTruthy();
    let advertisingRequests = 0;
    await page.route("https://techdb.studio344.net/**", async (route) => {
      const source = new URL(route.request().url());
      const target = new URL(`${source.pathname}${source.search}`, baseURL!);
      const response = await route.fetch({ url: target.href });
      await route.fulfill({ response });
    });
    await page.route("https://pagead2.googlesyndication.com/**", async (route) => {
      advertisingRequests += 1;
      await route.abort("blockedbyclient");
    });
    await page.goto("https://techdb.studio344.net/");
    await page.evaluate(() => window.localStorage.clear());
    await page.reload();
    const prompt = page.locator(".privacy-consent-prompt");
    await expect(prompt).toBeVisible();
    await expect(page.locator('script[src*="googlesyndication"]')).toHaveCount(0);
    expect(advertisingRequests).toBe(0);

    await page.evaluate(() => {
      window.localStorage.setItem(
        "td:privacy-consent:v1",
        JSON.stringify({
          version: 0,
          advertising: "allowed",
          decidedAt: "2026-07-27T00:00:00.000Z",
        }),
      );
    });
    await page.reload();
    await expect(prompt).toBeVisible();
    await expect(page.locator('script[src*="googlesyndication"]')).toHaveCount(0);
    expect(advertisingRequests).toBe(0);

    await page.evaluate(() => {
      window.localStorage.setItem(
        "td:privacy-consent:v1",
        JSON.stringify({
          version: 1,
          advertising: "allowed",
          decidedAt: "2026-07-27T00:00:00.000Z",
        }),
      );
    });
    await page.reload();
    await expect(prompt).toBeHidden();
    await expect(page.locator('script[src*="googlesyndication"]')).toHaveCount(1);
    await expect.poll(() => advertisingRequests).toBe(1);

    await page.evaluate(() => {
      window.localStorage.setItem(
        "td:privacy-consent:v1",
        JSON.stringify({
          version: 1,
          advertising: "denied",
          decidedAt: "2026-07-27T00:00:00.000Z",
        }),
      );
    });
    await page.reload();
    await expect(prompt).toBeHidden();
    await expect(page.locator('script[src*="googlesyndication"]')).toHaveCount(0);
    expect(advertisingRequests).toBe(1);
    await page.unrouteAll({ behavior: "ignoreErrors" });
  });

  test("Advertising withdrawal unloads active scripts across tabs and restores focus", async ({
    context,
    baseURL,
  }) => {
    // 2026-08-09: 広告は本番の標準機能となり同意 UI / 撤回経路を出さない。
    // ADVERTISING_REQUIRES_CONSENT を true へ戻せば本テストも復活する。
    test.skip(!ADVERTISING_REQUIRES_CONSENT, "consent UI is not rendered while ads are mandatory");
    expect(baseURL).toBeTruthy();
    await context.route("https://techdb.studio344.net/**", async (route) => {
      const source = new URL(route.request().url());
      const target = new URL(`${source.pathname}${source.search}`, baseURL!);
      const response = await route.fetch({ url: target.href });
      await route.fulfill({ response });
    });
    await context.route("https://pagead2.googlesyndication.com/**", (route) =>
      route.abort("blockedbyclient"));

    const settingsPage = await context.newPage();
    await settingsPage.goto("https://techdb.studio344.net/privacy/");
    await settingsPage.evaluate(() => {
      window.localStorage.setItem(
        "td:privacy-consent:v1",
        JSON.stringify({
          version: 1,
          advertising: "allowed",
          decidedAt: "2026-07-27T00:00:00.000Z",
        }),
      );
    });
    await settingsPage.reload();
    await expect(
      settingsPage.locator('script[src*="googlesyndication"]'),
    ).toHaveCount(1);

    const secondPage = await context.newPage();
    await secondPage.goto("https://techdb.studio344.net/");
    await expect(
      secondPage.locator('script[src*="googlesyndication"]'),
    ).toHaveCount(1);

    const denialButton = settingsPage.locator(
      '[data-consent-surface="settings"] [data-consent-choice="denied"]',
    );
    const settingsReload = settingsPage.waitForNavigation({ waitUntil: "domcontentloaded" });
    const secondReload = secondPage.waitForNavigation({ waitUntil: "domcontentloaded" });
    await denialButton.click();
    await Promise.all([settingsReload, secondReload]);

    await expect(
      settingsPage.locator('script[src*="googlesyndication"]'),
    ).toHaveCount(0);
    await expect(
      secondPage.locator('script[src*="googlesyndication"]'),
    ).toHaveCount(0);
    await expect(
      settingsPage.locator(
        '[data-consent-surface="settings"] [data-consent-choice="denied"]',
      ),
    ).toBeFocused();
    expect(
      await secondPage.evaluate(() => {
        const value = window.localStorage.getItem("td:privacy-consent:v1");
        return value ? JSON.parse(value).advertising : null;
      }),
    ).toBe("denied");

    await context.unrouteAll({ behavior: "ignoreErrors" });
    await settingsPage.close();
    await secondPage.close();
  });

  test("Research copy distinguishes selected research from paper-only arXiv browsing", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/c/research/");
    await expect(page.locator(".page-hero h1")).toContainText("Research");
    await expect(page.locator(".page-hero h1")).not.toContainText("Papers / Benchmarks");
    const arxivIds = new Set(
      (JSON.parse(readFileSync("data/index.json", "utf8")) as {
        entries: Array<{ id: string; source: string; sourceType: string; url: string }>;
      }).entries
        .filter((entry) => (
          entry.source.startsWith("arxiv-")
          || entry.sourceType === "paper" && /(?:^|\.)arxiv\.org$/i.test(new URL(entry.url).hostname)
        ))
        .map((entry) => entry.id),
    );
    const researchIds = await page.locator("main article.card h3.title > a").evaluateAll(
      (links) => links
        .map((link) => link.getAttribute("href")?.match(/^\/e\/([^/]+)\//)?.[1])
        .filter((id): id is string => Boolean(id)),
    );
    expect(
      researchIds.filter((id) => arxivIds.has(id)),
      "Research listing excludes entries owned by the arXiv lane",
    ).toEqual([]);
    const callout = page.locator(".research-split-callout");
    await expect(callout).toContainText("選定した論文・レポート");
    await expect(callout).toContainText("arXiv レーンでは論文だけ");
    await expect(callout.getByRole("link", { name: "arXiv Papers" })).toBeVisible();

    await page.locator('.lang-btn[data-lang="en"]').click();
    await expect(page.locator(".page-hero-copy > p > .i18n-en")).toBeVisible();
    await expect(page.locator(".page-hero-copy > p > .i18n-en")).toContainText(
      "Browse Research updates",
    );
    await expect(callout.locator("h2 .i18n-en")).toHaveText(
      "Research includes selected papers and reports",
    );
    await expect(callout.locator("p.i18n-en")).toContainText(
      "dedicated arXiv lane",
    );
    await expect(page.locator(".section-header .sort .i18n-en")).toHaveText("Newest first");
    const sidePanel = page.locator(".category-side-panel");
    await expect(sidePanel.locator(".category-side-note > p.i18n-en")).toContainText(
      "High-volume arXiv papers",
    );
    await expect(sidePanel.locator(".category-side-note .side-action .i18n-en")).toHaveText(
      "Open arXiv Papers",
    );
    const latestTitleEn = sidePanel.locator(".category-latest-link > strong.i18n-en");
    if (await latestTitleEn.count()) {
      await expect(latestTitleEn).toBeVisible();
      await expect(latestTitleEn).not.toHaveText("");
      const renderedLang = await latestTitleEn.getAttribute("lang");
      expect(["en", "ja"]).toContain(renderedLang);
      if (renderedLang === "ja") {
        const badge = latestTitleEn.locator(
          '.language-fallback-badge[data-fallback-language="ja"]',
        );
        await expect(badge.locator(".i18n-en")).toHaveText("Japanese title");
      }
    }
  });

  test("metrics endpoint exposes auto-refresh counts", async ({ request }) => {
    const response = await request.get("/metrics.json");
    expect(response.ok()).toBeTruthy();

    const metrics = await response.json();
    expect(metrics.liveEntries).toBeGreaterThan(0);
    expect(metrics.allTimeEntries).toBeGreaterThanOrEqual(metrics.liveEntries);
    expect(metrics.totalSourceCount).toBeGreaterThan(0);
    expect(metrics.totalCategories).toBeGreaterThan(0);
    expect(metrics.bodyQueueBacklog === null || Number.isFinite(metrics.bodyQueueBacklog)).toBeTruthy();
    expect(metrics.bodyQueueDrainEstimateHours === null || Number.isFinite(metrics.bodyQueueDrainEstimateHours)).toBeTruthy();
    expect(metrics.bodyQueueBudgetExcludedCount === null || Number.isSafeInteger(metrics.bodyQueueBudgetExcludedCount)).toBeTruthy();
    if (metrics.bodyQueueBudgetExcludedCount > 0) {
      expect(metrics.bodyQueueDrainEstimateHours).toBeNull();
    }
    expect(metrics.bodyQueueEnqueued === null || Number.isFinite(metrics.bodyQueueEnqueued)).toBeTruthy();
    expect(metrics.bodyQueueMerged === null || Number.isFinite(metrics.bodyQueueMerged)).toBeTruthy();
    expect(metrics.bodyQueueEnqueueCap === null || Number.isFinite(metrics.bodyQueueEnqueueCap)).toBeTruthy();
    expect(metrics.enrichmentEnqueueCap === null || Number.isFinite(metrics.enrichmentEnqueueCap)).toBeTruthy();
    expect(metrics.enrichmentEnqueued === null || Number.isFinite(metrics.enrichmentEnqueued)).toBeTruthy();
    expect(Number.isFinite(Date.parse(metrics.generatedAt))).toBeTruthy();
  });

  test("archive page links to monthly archive pages", async ({ page }) => {
    await page.goto("/archive/");

    // Archive is a menu destination, so like every page except home it opens
    // with a trail back to the root.
    await expect(page.locator(".crumb-bar")).toHaveCount(1);
    await expect(page.locator("#archive-heading")).toBeVisible();
    await expect(page.locator(".page-hero-metric").filter({ hasText: "All time" })).toHaveCount(0);
    await expect(page.locator('[data-metric-scope="timeline-live"]')).toContainText("Live index");
    const archivePopulations = await page.evaluate(() => {
      const metricValue = (scope: string) =>
        Number(document.querySelector(`[data-metric-scope="${scope}"] strong`)?.textContent?.trim());
      return {
        browsable: metricValue("archive-browsable"),
        stored: metricValue("archive-stored"),
      };
    });
    expect(archivePopulations.browsable).toBeGreaterThan(0);
    expect(archivePopulations.stored).toBeGreaterThan(archivePopulations.browsable);
    await expect(page.locator(".archive-spotlight").filter({ hasText: "Storage mix" })).toContainText(
      "hot = live収録時点の統計用snapshot",
    );
    const peakLabels = await page.locator("a.month-card").evaluateAll((cards) =>
      cards.map((card) => {
        const track = card.querySelector(".month-bar")!;
        const bar = track.querySelector("span")!;
        return {
          peakPercent: Number(card.getAttribute("data-peak-percent")),
          visualBarWidth: Number(card.getAttribute("data-visual-bar-width")),
          renderedBarWidth:
            (bar.getBoundingClientRect().width / track.getBoundingClientRect().width) * 100,
          browsable: Number(card.getAttribute("data-browsable-count")),
          stored: Number(card.getAttribute("data-stored-count")),
          label: card.querySelector(".month-share")?.textContent?.trim() ?? "",
        };
      }),
    );
    expect(peakLabels.length).toBeGreaterThan(0);
    const peakBrowsable = Math.max(...peakLabels.map((metric) => metric.browsable));
    for (const metric of peakLabels) {
      // Premise: only listed articles count, so the data may hold no month below
      // 6% of the peak. Every bar must follow the rule (true share, drawn at 6%
      // or more); tests/web-archive-month-bar.test.ts pins the months below 6%.
      const exactPercent = (metric.browsable / peakBrowsable) * 100;
      expect(metric.peakPercent).toBe(Math.round(exactPercent * 10) / 10);
      expect(metric.visualBarWidth).toBe(Math.max(6, Math.round(exactPercent)));
      expect(Math.abs(metric.renderedBarWidth - metric.visualBarWidth)).toBeLessThan(0.5);
      const expectedLabel = metric.peakPercent > 0 && metric.peakPercent < 1
        ? "<1% of peak"
        : `${metric.peakPercent}% of peak`;
      expect(metric.label).toBe(expectedLabel);
      expect(metric.visualBarWidth).toBeGreaterThanOrEqual(6);
      expect(metric.visualBarWidth).toBeLessThanOrEqual(100);
      expect(metric.browsable).toBeGreaterThan(0);
      expect(metric.stored).toBeGreaterThanOrEqual(metric.browsable);
    }
    const firstMonth = page.locator("a.month-card").first();
    await expect(firstMonth).toBeVisible();
    await expect(firstMonth.locator(".month-share")).toContainText(/% of peak/);
    await expect(firstMonth.locator(".month-category")).toContainText(
      /Top category.*\d+ browsable/,
    );
    await firstMonth.click();
    await expect(page).toHaveURL(/\/archive\/\d{4}-\d{2}\/?$/);
    await expect(page.locator("#archive-month-heading")).toBeVisible();
    const monthPopulations = await page.evaluate(() => {
      const metricValue = (scope: string) =>
        Number(document.querySelector(`[data-metric-scope="${scope}"] strong`)?.textContent?.trim());
      return {
        browsable: metricValue("month-browsable-count"),
        stored: metricValue("month-stored-count"),
      };
    });
    expect(monthPopulations.browsable).toBeGreaterThan(0);
    expect(monthPopulations.stored).toBeGreaterThanOrEqual(monthPopulations.browsable);
    await expect(page.locator('[data-metric-scope="month-top-category"]')).toContainText("Top category");
    await expect(page.locator('[data-metric-scope="month-top-source"]')).toContainText("Top source");
    await expect(page.locator(".page-hero-metric").filter({ hasText: /^Warm/ })).toHaveCount(0);
    await expect(page.locator(".month-rank-scope")).toHaveCount(2);
    await expect(page.locator(".month-rank-scope").first()).toHaveText(
      "Browsable entries in this month",
    );
    await expect(page.locator(".category-strip-label .i18n-ja")).toHaveText(
      "閲覧可能記事のカテゴリ内訳",
    );
  });

  test("archive warm rows keep detail routes while cold rows link to the source", async ({
    page,
  }) => {
    const index = JSON.parse(readFileSync("data/index.json", "utf8")) as {
      entries: Array<{ id: string }>;
    };
    const liveIds = new Set(index.entries.map((entry) => entry.id));
    const archiveIndex = JSON.parse(
      readFileSync("data/archive/_index.json", "utf8"),
    ) as { months: string[] };
    let warmOnly: { id: string; month: string } | null = null;
    let cold: { id: string; month: string; url: string } | null = null;

    for (const month of archiveIndex.months) {
      const archive = JSON.parse(
        readFileSync(`data/archive/${month}.json`, "utf8"),
      ) as {
        entries: Array<{
          id: string;
          url: string;
          archiveTier?: string;
        }>;
      };
      if (!warmOnly) {
        const entry = archive.entries.find(
          (candidate) =>
            candidate.archiveTier === "warm" && !liveIds.has(candidate.id),
        );
        if (entry) warmOnly = { id: entry.id, month };
      }
      if (!cold) {
        // Archive-ONLY cold: a live cold row now keeps a (noindex) route and
        // its card links in-site, so the source-link assertion below needs a
        // row the route builder never sees.
        const entry = archive.entries.find(
          (candidate) =>
            candidate.archiveTier === "cold"
            && !liveIds.has(candidate.id)
            // Monthly pages list every summarized article, with or without
            // an explainer body (isArchiveListableEntry).
            && isArchiveListableEntry(candidate as never),
        );
        if (entry) cold = { id: entry.id, month, url: entry.url };
      }
      if (warmOnly && cold) break;
    }

    expect(warmOnly, "fixture includes a warm entry outside the live index").not.toBeNull();

    const warmResponse = await page.goto(`/e/${warmOnly!.id}/`);
    expect(warmResponse?.status()).toBeLessThan(400);
    await expect(page.locator("article.entry-detail")).toBeVisible();

    // Premise: a cold article outside the live index is listed when it has a
    // summary (isArchiveListableEntry). Without one no card links to a source at
    // all, which is then what the built archive must show.
    if (!cold) {
      const sourceCards = readdirSync("web/dist/archive", { recursive: true, encoding: "utf8" })
        .filter((file) => file.endsWith("index.html"))
        .filter((file) => readFileSync(`web/dist/archive/${file}`, "utf8")
          .includes('data-detail-destination="source"'));
      expect(sourceCards).toEqual([]);
      return;
    }

    await page.goto(`/archive/${cold!.month}/`);
    const coldCard = page.locator(
      `article.card[data-entry-id="${cold!.id}"]`,
    );
    await expect(coldCard).toHaveAttribute("data-detail-destination", "source");
    await expect(coldCard.locator("h3.title > a")).toHaveAttribute(
      "href",
      cold!.url,
    );
    await expect(coldCard.locator("h3.title > a")).toHaveAttribute(
      "target",
      "_blank",
    );
    await expect(coldCard.locator("a.url > .i18n-ja")).toContainText("元記事");
  });

  test("navigation highlights sections without marking ancestor links as the current page", async ({ page }) => {
    await page.goto("/categories/");
    const categoriesShortcut = page.locator('header .nav-shortcut[href="/categories"]');
    await expect(categoriesShortcut).toHaveClass(/active/);
    await expect(categoriesShortcut).toHaveAttribute("aria-current", "page");
    await expect(page.locator('aside.left a.side-item[href="/"]')).not.toHaveClass(/active/);
    await expect(page.locator('aside.left a.side-item[href="/"]')).not.toHaveAttribute("aria-current");

    await page.goto("/c/copilot/");
    await expect(categoriesShortcut).toHaveClass(/active/);
    await expect(categoriesShortcut).not.toHaveAttribute("aria-current");
    const copilotSidebarLink = page.locator('aside.left a.side-item[href="/c/copilot"]');
    await expect(copilotSidebarLink).toHaveClass(/active/);
    await expect(copilotSidebarLink).toHaveAttribute("aria-current", "page");
    await expect(page.locator('.mobile-tabbar a[href="/categories"]')).toHaveClass(/active/);
    await expect(page.locator('.mobile-tabbar a[href="/categories"]')).not.toHaveAttribute("aria-current");

    await page.goto("/archive/");
    await page.locator("header .menu-trigger").click();
    const archiveMenuLink = page.locator('#site-menu a[href="/archive"]');
    await expect(archiveMenuLink).toHaveClass(/active/);
    await expect(archiveMenuLink).toHaveAttribute("aria-current", "page");
    await archiveMenuLink.click();
    const firstMonthHref = await page.locator("a.month-card").first().getAttribute("href");
    expect(firstMonthHref).toBeTruthy();
    await page.goto(firstMonthHref!);
    await page.locator("header .menu-trigger").click();
    await expect(archiveMenuLink).toHaveClass(/active/);
    await expect(archiveMenuLink).not.toHaveAttribute("aria-current");
    await expect(page.locator('aside.left a.side-item[href="/"]')).not.toHaveClass(/active/);

    await page.goto("/");
    const firstTagHref = await page.locator('a[href^="/t/"]').first().getAttribute("href");
    expect(firstTagHref).toBeTruthy();
    await page.goto(firstTagHref!);
    const timelineSidebarLink = page.locator('aside.left a.side-item[href="/"]');
    await expect(timelineSidebarLink).toHaveClass(/active/);
    await expect(timelineSidebarLink).not.toHaveAttribute("aria-current");
  });

  test("search close control only enters the focus order while search is open", async ({ page }) => {
    await page.goto("/");
    const closeSearch = page.getByRole("button", { name: "Close search", includeHidden: true });
    await expect(closeSearch).toBeHidden();
    await expect(closeSearch).toHaveAttribute("hidden", "");

    const shortcutOpener = page.locator('header .nav-shortcut[href="/categories"]');
    await shortcutOpener.focus();
    await expect(shortcutOpener).toBeFocused();
    await page.keyboard.press("/");
    await expect(page.locator("#pagefind-search-input")).toBeFocused();
    await expect(closeSearch).toBeVisible();
    await expect(closeSearch).not.toHaveAttribute("hidden");

    await page.keyboard.press("Escape");
    await expect(closeSearch).toBeHidden();
    await expect(closeSearch).toHaveAttribute("hidden", "");
    await expect(shortcutOpener).toBeFocused();
  });

  test("hamburger menu owns navigation and mobile tabbar stays compact", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto("/");
    await expect(page.locator("header .nav")).toHaveCount(0);
    await expect(page.locator("header .nav-shortcut", { hasText: "Categories" })).toBeVisible();
    await expect(page.locator("header .nav-shortcut", { hasText: "arXiv" })).toBeVisible();
    await expect(page.locator("header .nav-shortcut", { hasText: "Knowledge" })).toBeVisible();
    const desktopMenuButton = page.locator("header .menu-trigger");
    await expect(desktopMenuButton).toBeVisible();
    await expect(desktopMenuButton).toHaveAttribute("aria-expanded", "false");

    await page.setViewportSize({ width: 901, height: 844 });
    const compactSwitcher = page.locator("header .header-switcher");
    await expect(compactSwitcher.getByRole("link", { name: "Categories", exact: true })).toBeVisible();
    await expect(compactSwitcher.getByRole("link", { name: "arXiv", exact: true })).toBeVisible();
    await expect(compactSwitcher.getByRole("link", { name: "Knowledge", exact: true })).toBeVisible();
    await desktopMenuButton.focus();
    const focusRing = await desktopMenuButton.evaluate((button) => {
      const style = getComputedStyle(button);
      return { style: style.outlineStyle, width: Number.parseFloat(style.outlineWidth) };
    });
    expect(focusRing.style).not.toBe("none");
    expect(focusRing.width).toBeGreaterThanOrEqual(3);
    await desktopMenuButton.click();
    const menu = page.locator("#site-menu");
    await expect(menu).toBeVisible();
    await expect(menu).toHaveAttribute("open", "");
    expect(await menu.evaluate((dialog) => dialog.matches(":modal"))).toBe(true);
    await expect(desktopMenuButton).toHaveAttribute("aria-expanded", "true");
    // Primary explore shortcuts (Categories, arXiv, Knowledge) live in the
    // header switcher, never in the hamburger menu (LL-054 avoids duplicates).
    await expect(menu.getByRole("link", { name: /Categories/ })).toHaveCount(0);
    await expect(menu.getByRole("link", { name: /Knowledge/ })).toHaveCount(0);
    await expect(menu.getByRole("link", { name: /Archive/ })).toBeVisible();
    await expect(menu.getByRole("link", { name: /About/ })).toBeVisible();
    await expect(menu.getByRole("link", { name: /Privacy/ })).toBeVisible();
    await expect(menu.getByRole("button", { name: /Search/ })).toBeVisible();
    for (let index = 0; index < 12; index += 1) {
      await page.keyboard.press("Tab");
      expect(
        await page.evaluate(() => {
          const dialog = document.querySelector("#site-menu");
          return Boolean(dialog?.contains(document.activeElement));
        }),
        `modal menu keeps focus on Tab step ${index + 1}`,
      ).toBe(true);
    }
    await page.keyboard.press("Escape");
    await expect(menu).toBeHidden();
    await expect(desktopMenuButton).toBeFocused();

    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/");

    const tabbar = page.getByRole("navigation", { name: "Primary" });
    await expect(tabbar).toBeVisible();
    await expect(page.locator(".footer-bar")).toBeHidden();
    await expect(page.locator("header .nav")).toHaveCount(0);
    await expect(page.locator("header .header-switcher")).toBeHidden();
    await expect(page.locator("header .nav-shortcut")).toHaveCount(3);
    await expect(page.locator("header .menu-trigger")).toBeHidden();
    await expect(tabbar.getByRole("link", { name: "Home" })).toHaveClass(/active/);
    await expect(tabbar.getByRole("link", { name: "Home" })).toHaveAttribute("aria-current", "page");
    const tabbarOrder = await page.evaluate(() => {
      const tabbarNode = document.querySelector(".mobile-tabbar");
      const contentStart = document.querySelector("#content-start");
      const footer = document.querySelector(".footer-bar");
      return {
        beforeContent: Boolean(
          tabbarNode &&
            contentStart &&
            tabbarNode.compareDocumentPosition(contentStart) & Node.DOCUMENT_POSITION_FOLLOWING,
        ),
        beforeFooter: Boolean(
          tabbarNode &&
            footer &&
            tabbarNode.compareDocumentPosition(footer) & Node.DOCUMENT_POSITION_FOLLOWING,
        ),
      };
    });
    expect(tabbarOrder).toEqual({ beforeContent: true, beforeFooter: true });

    const tabbarBox = await tabbar.boundingBox();
    expect(tabbarBox, "mobile tabbar has a rendered box").not.toBeNull();
    expect(Math.round(tabbarBox!.x), "mobile tabbar starts at the viewport edge").toBe(0);
    expect(Math.round(tabbarBox!.width), "mobile tabbar spans the viewport width").toBe(390);
    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth))
      .toBe(true);

    const tabItems = tabbar.locator("a, button");
    await expect(tabItems).toHaveCount(5);
    const itemBoxes = await tabItems.evaluateAll((items) =>
      items.map((item) => {
        const rect = item.getBoundingClientRect();
        return { left: rect.left, right: rect.right, width: rect.width };
      }),
    );
    expect(itemBoxes[0].left, "first mobile tab item starts inside the padded bar").toBeGreaterThanOrEqual(7);
    expect(itemBoxes.at(-1)!.right, "last mobile tab item stays inside the padded bar").toBeLessThanOrEqual(383);
    for (const itemBox of itemBoxes) {
      // 5 items in (390 - 16px padding) ≈ 74-75px each
      expect(Math.round(itemBox.width), `mobile tab item width: ${JSON.stringify(itemBox)}`).toBeGreaterThanOrEqual(66);
      expect(Math.round(itemBox.width), `mobile tab item width too large: ${JSON.stringify(itemBox)}`).toBeLessThanOrEqual(120);
    }

    const openMobileMenu = async () => {
      await tabbar.getByRole("button", { name: /Menu/ }).click();
      await expect(menu).toBeVisible();
    };
    const mobileMenuToggle = page.locator("button.mobile-menu-trigger[data-menu-trigger]");

    await tabbar.getByRole("link", { name: "Categories" }).click();
    await expect(page).toHaveURL(/\/categories\/?$/);
    await expect(page.locator("#categories-heading")).toBeVisible();
    await expect(tabbar.getByRole("link", { name: "Categories" })).toHaveClass(/active/);
    await expect(tabbar.getByRole("button", { name: /Menu/ })).not.toHaveClass(/active/);
    await openMobileMenu();
    const openMobileMenuMetrics = await page.evaluate(() => {
      const dialog = document.querySelector<HTMLDialogElement>("#site-menu");
      const trigger = document.querySelector<HTMLButtonElement>(
        "button.mobile-menu-trigger[data-menu-trigger]",
      );
      const tabbar = document.querySelector<HTMLElement>(".mobile-tabbar");
      const placeholder = document.querySelector<HTMLElement>(".mobile-menu-trigger-placeholder");
      if (!dialog || !trigger || !tabbar || !placeholder) return null;
      const triggerRect = trigger.getBoundingClientRect();
      const placeholderRect = placeholder.getBoundingClientRect();
      const dialogRect = dialog.getBoundingClientRect();
      const hit = document.elementFromPoint(
        triggerRect.left + triggerRect.width / 2,
        triggerRect.top + triggerRect.height / 2,
      );
      return {
        dialogOwnsToggle: dialog.contains(trigger),
        tabbarActionSlots: tabbar.querySelectorAll("a, .mobile-menu-trigger-placeholder").length,
        toggleOccupiesTabbarSlot:
          Math.abs(triggerRect.left - placeholderRect.left) <= 1 &&
          Math.abs(triggerRect.top - placeholderRect.top) <= 1 &&
          Math.abs(triggerRect.width - placeholderRect.width) <= 1 &&
          Math.abs(triggerRect.height - placeholderRect.height) <= 1,
        toggleIsHitTestable:
          hit === trigger || hit?.closest("button.mobile-menu-trigger") === trigger,
        toggleWidth: triggerRect.width,
        toggleHeight: triggerRect.height,
        sheetBottom: dialogRect.bottom,
        tabbarTop: tabbar.getBoundingClientRect().top,
        noHorizontalOverflow: document.documentElement.scrollWidth <= window.innerWidth,
      };
    });
    expect(openMobileMenuMetrics).not.toBeNull();
    expect(openMobileMenuMetrics!.dialogOwnsToggle).toBe(true);
    expect(openMobileMenuMetrics!.tabbarActionSlots).toBe(5);
    expect(openMobileMenuMetrics!.toggleOccupiesTabbarSlot).toBe(true);
    expect(openMobileMenuMetrics!.toggleIsHitTestable).toBe(true);
    expect(openMobileMenuMetrics!.toggleWidth).toBeGreaterThanOrEqual(44);
    expect(openMobileMenuMetrics!.toggleHeight).toBeGreaterThanOrEqual(44);
    expect(openMobileMenuMetrics!.sheetBottom).toBeLessThan(openMobileMenuMetrics!.tabbarTop);
    expect(openMobileMenuMetrics!.noHorizontalOverflow).toBe(true);
    for (let index = 0; index < 8; index += 1) {
      await page.keyboard.press("Tab");
      const focusEvidence = await page.evaluate(() => {
        const dialog = document.querySelector<HTMLDialogElement>("#site-menu");
        const active = document.activeElement as HTMLElement | null;
        if (!dialog || !active) return null;
        const dialogRect = dialog.getBoundingClientRect();
        const activeRect = active.getBoundingClientRect();
        return {
          insideDialog: dialog.contains(active),
          portalledToggle: active.matches(".mobile-menu-trigger.is-dialog-toggle"),
          activeTop: activeRect.top,
          activeBottom: activeRect.bottom,
          dialogTop: dialogRect.top,
          dialogBottom: dialogRect.bottom,
        };
      });
      expect(focusEvidence, `mobile Tab step ${index + 1} has a focused control`).not.toBeNull();
      expect(
        focusEvidence!.insideDialog,
        `mobile modal menu keeps focus on Tab step ${index + 1}`,
      ).toBe(true);
      if (!focusEvidence!.portalledToggle) {
        expect(focusEvidence!.activeTop).toBeGreaterThanOrEqual(focusEvidence!.dialogTop - 0.5);
        expect(focusEvidence!.activeBottom).toBeLessThanOrEqual(focusEvidence!.dialogBottom + 0.5);
      }
    }
    await mobileMenuToggle.click();
    await expect(menu).toBeHidden();
    await expect(mobileMenuToggle).toBeFocused();
    await mobileMenuToggle.click();
    await page.keyboard.press("Escape");
    await expect(menu).toBeHidden();
    await expect(mobileMenuToggle).toBeFocused();
    await mobileMenuToggle.click();
    await page.mouse.click(4, 4);
    await expect(menu).toBeHidden();
    await expect(mobileMenuToggle).toBeFocused();
    await openMobileMenu();
    await expect(menu.getByRole("link", { name: /Categories/ })).toHaveCount(0);
    await expect(menu.getByRole("link", { name: /arXiv/ })).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(menu).toBeHidden();

    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto("/categories/");
    await expect(page.locator("header .nav-shortcut", { hasText: "Categories" })).toHaveClass(/active/);
    await page.locator("header .menu-trigger").click();
    await expect(menu).toBeVisible();
    await expect(menu.getByRole("link", { name: /Categories/ })).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(menu).toBeHidden();

    await page.setViewportSize({ width: 390, height: 844 });
    await openMobileMenu();
    await menu.getByRole("link", { name: /Archive/ }).click();
    await expect(page).toHaveURL(/\/archive\/?$/);

    await openMobileMenu();
    await menu.getByRole("link", { name: /Status/ }).click();
    await expect(page).toHaveURL(/\/status\/?$/);
    await expect(page.locator("#source-health-heading")).toBeVisible();
    const mobileMenuTrigger = tabbar.getByRole("button", { name: /Menu/ });
    await expect(mobileMenuTrigger).toHaveClass(/active/);
    await expect(mobileMenuTrigger).not.toHaveAttribute("aria-current");

    await openMobileMenu();
    await expect(menu.getByRole("link", { name: /Status/ })).toHaveAttribute("aria-current", "page");
    await menu.getByRole("link", { name: /About/ }).click();
    await expect(page).toHaveURL(/\/about\/?$/);
    await expect(page.locator("#about-heading")).toBeVisible();

    await openMobileMenu();
    await menu.getByRole("button", { name: /Search/ }).click();
    await expect(page.locator("#pagefind-search-input")).toBeFocused();
    await expect(page.locator("#pagefind-results")).toBeVisible();
    const mobileLayering = await page.evaluate(() => {
      const search = document.querySelector<HTMLElement>(".search.is-open");
      const header = document.querySelector<HTMLElement>("header");
      return {
        searchZ: Number.parseInt(search ? getComputedStyle(search).zIndex : "0", 10),
        headerZ: Number.parseInt(header ? getComputedStyle(header).zIndex : "0", 10),
      };
    });
    expect(mobileLayering.searchZ, "mobile search stays above the header layer").toBeGreaterThan(mobileLayering.headerZ);
  });

  test("modal menu locks background scrolling and restores every dismiss path", async ({ page }) => {
    const menu = page.locator("#site-menu");
    const captureDocumentState = () =>
      page.evaluate(() => {
        const content = document.querySelector<HTMLElement>("#content-start");
        const header = document.querySelector<HTMLElement>("header .header-inner");
        const contentRect = content?.getBoundingClientRect();
        const headerRect = header?.getBoundingClientRect();
        return {
          scrollX: window.scrollX,
          scrollY: window.scrollY,
          bodyTop: document.body.getBoundingClientRect().top,
          contentTop: contentRect?.top ?? null,
          headerLeft: headerRect?.left ?? null,
          headerWidth: headerRect?.width ?? null,
          htmlStyle: document.documentElement.getAttribute("style") ?? "",
          bodyStyle: document.body.getAttribute("style") ?? "",
          htmlClass: document.documentElement.className,
          bodyClass: document.body.className,
          htmlInert: document.documentElement.hasAttribute("inert"),
          bodyInert: document.body.hasAttribute("inert"),
          htmlOverflow: getComputedStyle(document.documentElement).overflow,
          bodyOverflow: getComputedStyle(document.body).overflow,
          bodyPosition: getComputedStyle(document.body).position,
          horizontalOverflow: document.documentElement.scrollWidth > window.innerWidth,
        };
      });
    const settleLayout = () =>
      page.evaluate(() =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        )
      );
    const setScrollPosition = async () => {
      await page.evaluate(() => window.scrollTo(0, 1200));
      await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(900);
    };
    const expectBackgroundLocked = async (
      before: Awaited<ReturnType<typeof captureDocumentState>>,
    ) => {
      const locked = await captureDocumentState();
      const beforeContentTop = requirePresent(
        before.contentTop,
        "content geometry is unavailable before the dialog opens",
      );
      const beforeHeaderLeft = requirePresent(
        before.headerLeft,
        "header position is unavailable before the dialog opens",
      );
      const beforeHeaderWidth = requirePresent(
        before.headerWidth,
        "header width is unavailable before the dialog opens",
      );
      const lockedContentTop = requirePresent(
        locked.contentTop,
        "content geometry is unavailable while the dialog is open",
      );
      const lockedHeaderLeft = requirePresent(
        locked.headerLeft,
        "header position is unavailable while the dialog is open",
      );
      const lockedHeaderWidth = requirePresent(
        locked.headerWidth,
        "header width is unavailable while the dialog is open",
      );
      expect(locked.scrollY, "fixed-body lock keeps the root scroll offset at zero").toBe(0);
      expect(locked.bodyPosition).toBe("fixed");
      expect(locked.htmlOverflow).toBe("hidden");
      expect(locked.bodyOverflow).toBe("hidden");
      expect(Math.abs(locked.bodyTop - before.bodyTop), "body visual position remains stable").toBeLessThanOrEqual(0.5);
      expect(Math.abs(lockedContentTop - beforeContentTop), "content does not move behind the dialog").toBeLessThanOrEqual(0.5);
      expect(Math.abs(lockedHeaderLeft - beforeHeaderLeft), "scrollbar compensation does not shift the header").toBeLessThanOrEqual(0.5);
      expect(Math.abs(lockedHeaderWidth - beforeHeaderWidth), "scrollbar compensation keeps the header width stable").toBeLessThanOrEqual(0.5);
      expect(locked.horizontalOverflow).toBe(false);
    };
    const expectDocumentRestored = async (
      before: Awaited<ReturnType<typeof captureDocumentState>>,
    ) => {
      await expect(menu).toBeHidden();
      await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(before.scrollY);
      const restored = await captureDocumentState();
      expect(restored.scrollX).toBe(before.scrollX);
      expect(restored.scrollY).toBe(before.scrollY);
      expect(restored.htmlStyle).toBe(before.htmlStyle);
      expect(restored.bodyStyle).toBe(before.bodyStyle);
      expect(restored.htmlClass).toBe(before.htmlClass);
      expect(restored.bodyClass).toBe(before.bodyClass);
      expect(restored.htmlInert).toBe(before.htmlInert);
      expect(restored.bodyInert).toBe(before.bodyInert);
      expect(restored.horizontalOverflow).toBe(false);
    };

    for (const viewport of [
      {
        name: "mobile",
        width: 390,
        height: 844,
        trigger: ".mobile-tabbar button[data-menu-trigger]",
        close: "button.mobile-menu-trigger[data-menu-trigger]",
      },
      {
        name: "desktop",
        width: 1440,
        height: 900,
        trigger: "header .menu-trigger",
        close: "#site-menu [data-menu-close]",
      },
    ] as const) {
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      await page.goto("/");
      await setScrollPosition();
      const before = await captureDocumentState();
      await page.locator(viewport.trigger).click();
      await expect(menu).toBeVisible();
      await settleLayout();
      await expectBackgroundLocked(before);

      await page.mouse.move(4, Math.round(viewport.height / 2));
      await page.mouse.wheel(0, 500);
      await expectBackgroundLocked(before);

      const cdp = await page.context().newCDPSession(page);
      await cdp.send("Emulation.setTouchEmulationEnabled", {
        enabled: true,
        maxTouchPoints: 1,
      });
      await cdp.send("Input.dispatchTouchEvent", {
        type: "touchStart",
        touchPoints: [{ x: 4, y: Math.round(viewport.height * 0.75) }],
      });
      await cdp.send("Input.dispatchTouchEvent", {
        type: "touchMove",
        touchPoints: [{ x: 4, y: Math.round(viewport.height * 0.35) }],
      });
      await cdp.send("Input.dispatchTouchEvent", {
        type: "touchEnd",
        touchPoints: [],
      });
      await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: false });
      await expectBackgroundLocked(before);

      await menu.locator("a").first().focus();
      await page.keyboard.press("PageDown");
      await expectBackgroundLocked(before);
      await page.keyboard.press("Space");
      await expectBackgroundLocked(before);

      await page.evaluate(() => window.scrollBy(0, 500));
      await expectBackgroundLocked(before);

      await page.locator(viewport.close).click();
      await expectDocumentRestored(before);
      await expect(page.locator(viewport.trigger)).toBeFocused();

      await setScrollPosition();
      const beforeEscape = await captureDocumentState();
      await page.locator(viewport.trigger).click();
      await page.keyboard.press("Escape");
      await expectDocumentRestored(beforeEscape);
      await expect(page.locator(viewport.trigger)).toBeFocused();

      await setScrollPosition();
      const beforeBackdrop = await captureDocumentState();
      await page.locator(viewport.trigger).click();
      await page.mouse.click(4, 4);
      await expectDocumentRestored(beforeBackdrop);
      await expect(page.locator(viewport.trigger)).toBeFocused();

      await setScrollPosition();
      const beforeSearch = await captureDocumentState();
      await page.locator(viewport.trigger).click();
      await menu.getByRole("button", { name: /Search/ }).click();
      await expectDocumentRestored(beforeSearch);
      await expect(page.locator("#pagefind-search-input")).toBeFocused();
      await page.locator("#pagefind-search-input").press("Escape");

      await setScrollPosition();
      const beforeNavigation = await captureDocumentState();
      await page.locator(viewport.trigger).click();
      await page.evaluate(() => {
        document.querySelector<HTMLAnchorElement>('#site-menu a[href="/archive"]')
          ?.addEventListener("click", (event) => event.preventDefault(), { once: true });
      });
      await menu.getByRole("link", { name: /Archive/ }).click();
      await expectDocumentRestored(beforeNavigation);
    }
  });

  test("mobile modal menu scrolls internally without moving the document", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 480 });
    await page.goto("/");
    await page.evaluate(() => window.scrollTo(0, 900));
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(600);
    const before = await page.evaluate(() => ({
      scrollY: window.scrollY,
      contentTop: document.querySelector("#content-start")?.getBoundingClientRect().top ?? null,
    }));

    const trigger = page.locator(".mobile-tabbar button[data-menu-trigger]");
    await trigger.click();
    const menu = page.locator("#site-menu");
    const list = menu.locator(".site-menu-list");
    await expect(menu).toBeVisible();
    const initialList = await list.evaluate((element) => ({
      scrollTop: element.scrollTop,
      clientHeight: element.clientHeight,
      scrollHeight: element.scrollHeight,
      overflowY: getComputedStyle(element).overflowY,
      overscrollBehavior: getComputedStyle(element).overscrollBehavior,
    }));
    expect(initialList.scrollHeight).toBeGreaterThan(initialList.clientHeight);
    expect(initialList.overflowY).toBe("auto");
    expect(initialList.overscrollBehavior).toBe("contain");

    const listBox = await list.boundingBox();
    expect(listBox).not.toBeNull();
    await page.mouse.move(
      listBox!.x + listBox!.width / 2,
      listBox!.y + listBox!.height / 2,
    );
    await page.mouse.wheel(0, 300);
    await expect.poll(() => list.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);

    const whileOpen = await page.evaluate(() => ({
      scrollY: window.scrollY,
      contentTop: document.querySelector("#content-start")?.getBoundingClientRect().top ?? null,
    }));
    expect(whileOpen.scrollY).toBe(0);
    expect(
      Math.abs(
        requirePresent(whileOpen.contentTop, "content geometry is unavailable while menu is open")
        - requirePresent(before.contentTop, "content geometry is unavailable before menu opens"),
      ),
    ).toBeLessThanOrEqual(0.5);

    await page.locator("button.mobile-menu-trigger[data-menu-trigger]").click();
    await expect(menu).toBeHidden();
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(before.scrollY);
    await expect(trigger).toBeFocused();
    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth))
      .toBe(true);
  });

  test("menu breakpoint changes close the dialog and focus the visible trigger", async ({ page }) => {
    const menu = page.locator("#site-menu");
    const desktopMenuTrigger = page.locator("header .menu-trigger");
    const tabbar = page.getByRole("navigation", { name: "Primary" });
    const mobileMenuTrigger = tabbar.getByRole("button", { name: /Menu/ });
    const assertFocusedHitTestableTrigger = async (selector: string) => {
      const evidence = await page.evaluate((selector) => {
        const dialog = document.querySelector<HTMLDialogElement>("#site-menu");
        const trigger = document.querySelector<HTMLButtonElement>(selector);
        if (!dialog || !trigger) return null;
        const rect = trigger.getBoundingClientRect();
        const hit = document.elementFromPoint(
          rect.left + rect.width / 2,
          rect.top + rect.height / 2,
        );
        return {
          dialogOpen: dialog.open,
          focused: document.activeElement === trigger,
          visible: trigger.getClientRects().length > 0,
          hitTestable: hit === trigger || hit?.closest("[data-menu-trigger]") === trigger,
        };
      }, selector);
      expect(evidence).toEqual({
        dialogOpen: false,
        focused: true,
        visible: true,
        hitTestable: true,
      });
    };
    const expectNoHorizontalOverflow = async () => {
      await expect
        .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth))
        .toBe(true);
    };

    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto("/");
    await page.evaluate(() => window.scrollTo(0, 900));
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(500);
    const desktopScrollY = await page.evaluate(() => window.scrollY);
    await expect(desktopMenuTrigger).toBeVisible();
    await desktopMenuTrigger.click();
    await expect(menu).toBeVisible();

    await page.setViewportSize({ width: 390, height: 844 });
    await expect(menu).toBeHidden();
    await expect(tabbar).toBeVisible();
    await expect(tabbar.locator("a, button")).toHaveCount(5);
    await assertFocusedHitTestableTrigger(".mobile-tabbar button.mobile-menu-trigger");
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(desktopScrollY);
    await expectNoHorizontalOverflow();

    const mobileScrollY = await page.evaluate(() => window.scrollY);
    await mobileMenuTrigger.click();
    await expect(menu).toBeVisible();
    await page.setViewportSize({ width: 844, height: 390 });
    await expect(menu).toBeHidden();
    await expect(tabbar).toBeHidden();
    await expect(desktopMenuTrigger).toBeVisible();
    await expect(page.locator("header .nav-shortcut")).toHaveCount(3);
    await expect(page.locator("header .nav-shortcut", { hasText: "Categories" })).toBeVisible();
    await expect(page.locator("header .nav-shortcut", { hasText: "arXiv" })).toBeVisible();
    await expect(page.locator("header .nav-shortcut", { hasText: "Knowledge" })).toBeVisible();
    await assertFocusedHitTestableTrigger("header .menu-trigger");
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(mobileScrollY);
    await expectNoHorizontalOverflow();
  });

  test("closing the menu restores the page at once and an immediate reopen stays open", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/");
    await page.evaluate(() => window.scrollTo(0, 900));
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(500);

    // One synchronous task: the browser delivers the dialog's own `close` event a
    // frame later, so nothing the reader can see may depend on it.
    const evidence = await page.evaluate(() => {
      const menu = document.querySelector<HTMLDialogElement>("#site-menu")!;
      const trigger = document.querySelector<HTMLButtonElement>("button.mobile-menu-trigger")!;
      const scrollY = window.scrollY;
      trigger.click();
      const opened = { open: menu.open, locked: document.body.style.position === "fixed" };
      trigger.click();
      const closed = {
        open: menu.open,
        locked: document.body.style.position === "fixed",
        focused: document.activeElement === trigger,
        triggerInTabbar: trigger.closest(".mobile-tabbar") !== null,
        expanded: trigger.getAttribute("aria-expanded"),
        scrollRestored: window.scrollY === scrollY,
      };
      trigger.click();
      return { opened, closed };
    });
    expect(evidence.opened).toEqual({ open: true, locked: true });
    expect(evidence.closed).toEqual({
      open: false,
      locked: false,
      focused: true,
      triggerInTabbar: true,
      expanded: "false",
      scrollRestored: true,
    });

    // Let the late `close` event of the first close arrive.
    const reopened = await page.evaluate(async () => {
      for (let frame = 0; frame < 5; frame += 1) {
        await new Promise((resolve) => requestAnimationFrame(resolve));
      }
      const menu = document.querySelector<HTMLDialogElement>("#site-menu")!;
      return {
        open: menu.open,
        hidden: menu.hidden,
        locked: document.body.style.position === "fixed",
        expanded: document.querySelector("button.mobile-menu-trigger")?.getAttribute("aria-expanded"),
      };
    });
    expect(reopened).toEqual({ open: true, hidden: false, locked: true, expanded: "true" });
    await expect(page.locator("#site-menu")).toBeVisible();
  });

  test("Search opened from the menu on a scrolled page appears inside the viewport", async ({ page }) => {
    for (const viewport of [
      { width: 390, height: 844, trigger: "button.mobile-menu-trigger" },
      { width: 844, height: 900, trigger: "header .menu-trigger" },
      { width: 1280, height: 900, trigger: "header .menu-trigger" },
    ]) {
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      await page.goto("/");
      await page.evaluate(() => window.scrollTo(0, 1200));
      await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(900);
      const scrollY = await page.evaluate(() => window.scrollY);

      await page.locator(viewport.trigger).click();
      await page.locator("#site-menu").getByRole("button", { name: /Search/ }).click();
      const input = page.locator("#pagefind-search-input");
      await expect(input).toBeFocused();
      const box = requirePresent(await input.boundingBox(), "search field has no layout box");
      expect(box.y, `${viewport.width}px search field top`).toBeGreaterThanOrEqual(0);
      expect(box.y + box.height, `${viewport.width}px search field bottom`).toBeLessThanOrEqual(viewport.height);
      expect(await page.evaluate(() => window.scrollY), `${viewport.width}px reading position`).toBe(scrollY);
    }
  });

  test("Search opened on a pinch-zoomed page moves the zoomed area to the field", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/");
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Emulation.setPageScaleFactor", { pageScaleFactor: 2 });
    // Look at the menu button in the bottom bar: the top half is now out of sight.
    const trigger = page.locator("button.mobile-menu-trigger");
    await trigger.focus();
    await expect.poll(() => page.evaluate(() => window.visualViewport!.offsetTop)).toBeGreaterThan(300);

    // Playwright's own click() does not know about the zoomed area.
    await trigger.evaluate((button: HTMLButtonElement) => button.click());
    await page.locator("#site-menu").getByRole("button", { name: /Search/ })
      .evaluate((button: HTMLButtonElement) => button.click());
    const input = page.locator("#pagefind-search-input");
    await expect(input).toBeFocused();
    await expect.poll(() => input.evaluate((field) => {
      const view = window.visualViewport!;
      const rect = field.getBoundingClientRect();
      return rect.top >= view.offsetTop
        && rect.bottom <= view.offsetTop + view.height
        && rect.left < view.offsetLeft + view.width
        && rect.right > view.offsetLeft;
    }), "the search field is inside the zoomed area").toBe(true);
  });

  test("a menu tap made before the page script runs opens the menu once it is ready", async ({ page }) => {
    let releaseScript = () => {};
    const scriptHeld = new Promise<void>((resolve) => {
      releaseScript = resolve;
    });
    let heldRequests = 0;
    await page.route("**/_astro/Portal.astro*.js", async (route) => {
      heldRequests += 1;
      await scriptHeld;
      await route.fallback();
    });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/archive/", { waitUntil: "commit" });
    const menu = page.locator("#site-menu");
    await page.locator(".mobile-tabbar button.mobile-menu-trigger").click();
    await expect.poll(() => heldRequests, "the layout script is still loading").toBeGreaterThan(0);
    await expect(menu).toBeHidden();

    releaseScript();
    await expect(menu).toBeVisible();
    await expect(page.locator("button.mobile-menu-trigger")).toHaveAttribute("aria-expanded", "true");
    await page.keyboard.press("Escape");
    await expect(menu).toBeHidden();
  });

  test("mobile featured panel and thumbnails keep fallback layout", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/");

    await expect(page.locator("header .menu-trigger")).toBeHidden();
    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth))
      .toBe(true);

    const featured = page.locator("article.featured").first();
    await expect(featured).toBeVisible();
    await expectMobileFirstDecisionNearViewport(page);
    const featuredThumb = featured.locator(".featured-thumb").first();
    // The DOM-first card can sit in a default-muted (hidden) category lane;
    // thumbnail-layout assertions must target a card the reader can see.
    const {
      featuredBox,
      thumbBox,
      bodyBox,
      mainBox,
      headerInnerBox,
      logoBox,
      langToggleBox,
      langButtonBoxes,
      tickerInnerBox,
      tickerControlBoxes,
      tickerSlideBox,
      tickerMetaBox,
      tickerTitleBox,
      taglineClipped,
    } = await page.evaluate(() => {
      const rect = (element: Element | null) => {
        if (!element || element.getClientRects().length === 0) return null;
        const box = element.getBoundingClientRect();
        return {
          x: box.x,
          y: box.y,
          width: box.width,
          height: box.height,
          right: box.right,
          bottom: box.bottom,
        };
      };
      const featuredNode = document.querySelector("article.featured");
      const tagline = Array.from(
        document.querySelectorAll<HTMLElement>(".banner .tagline.i18n-ja"),
      ).find((element) => getComputedStyle(element).display !== "none");
      const tickerTitle = Array.from(
        document.querySelectorAll<HTMLElement>(".ticker-bar .tb-slide.is-active .tb-title"),
      ).find((title) => getComputedStyle(title).display !== "none");
      return {
        featuredBox: rect(featuredNode),
        thumbBox: rect(featuredNode?.querySelector(".featured-thumb") ?? null),
        bodyBox: rect(featuredNode?.querySelector(".featured-body") ?? null),
        mainBox: rect(document.querySelector(".layout main")),
        headerInnerBox: rect(document.querySelector("header .header-inner")),
        logoBox: rect(document.querySelector("header .logo")),
        langToggleBox: rect(document.querySelector("header .lang-toggle")),
        langButtonBoxes: Array.from(document.querySelectorAll<HTMLElement>("header .lang-btn")).map((button) => {
          const box = button.getBoundingClientRect();
          return { width: box.width, height: box.height };
        }),
        tickerInnerBox: rect(document.querySelector(".ticker-bar .tb-inner")),
        tickerControlBoxes: Array.from(document.querySelectorAll<HTMLElement>(".ticker-bar .tb-ctrl")).map((control) => {
          const box = control.getBoundingClientRect();
          return { width: box.width, height: box.height };
        }),
        tickerSlideBox: rect(document.querySelector(".ticker-bar .tb-slide.is-active")),
        tickerMetaBox: rect(document.querySelector(".ticker-bar .tb-slide.is-active .tb-meta")),
        tickerTitleBox: rect(tickerTitle ?? null),
        taglineClipped: Boolean(tagline && tagline.scrollHeight > tagline.clientHeight + 1),
      };
    });
    expect(featuredBox, "featured panel has a box").not.toBeNull();
    expect(thumbBox, "featured thumb has a box").not.toBeNull();
    expect(bodyBox, "featured body has a box").not.toBeNull();
    expect(Math.round(featuredBox!.width), "featured stays inside mobile content width").toBeLessThanOrEqual(390);
    expect(Math.round(featuredBox!.y), "first featured article appears without wasted top whitespace").toBeLessThanOrEqual(
      MOBILE_FIRST_DECISION_MAX_Y,
    );
    expect(Math.round(featuredBox!.height), "featured panel is not expanded by hidden fallback/image stacking").toBeLessThanOrEqual(260);
    expect(Math.round(thumbBox!.width), "featured thumb keeps compact mobile column").toBeLessThanOrEqual(110);
    expect(Math.round(thumbBox!.height), "featured media rail fills the card height").toBeGreaterThanOrEqual(Math.round(featuredBox!.height) - 2);
    expect(bodyBox!.x, "featured body sits to the right of the thumbnail").toBeGreaterThanOrEqual(thumbBox!.right - 1);
    expect(
      bodyBox!.x - thumbBox!.right,
      "featured grid does not reserve unused space between the thumbnail and body",
    ).toBeLessThanOrEqual(1);
    expect(
      bodyBox!.width,
      "featured body uses the remaining mobile card width instead of wrapping in the tablet column",
    ).toBeGreaterThanOrEqual(featuredBox!.width - thumbBox!.width - 3);
    expect(mainBox!.x, "mobile Home uses a balanced 16px left gutter").toBeCloseTo(16, 0);
    expect(mainBox!.width, "mobile Home widens its usable content area").toBeGreaterThanOrEqual(357);
    expect(
      Math.abs((logoBox!.y + logoBox!.height / 2) - (langToggleBox!.y + langToggleBox!.height / 2)),
      "mobile header keeps logo and language controls on one aligned row",
    ).toBeLessThanOrEqual(1);
    expect(
      langToggleBox!.y - headerInnerBox!.y,
      "mobile header keeps breathing room above the language controls",
    ).toBeGreaterThanOrEqual(10);
    expect(
      headerInnerBox!.bottom - langToggleBox!.bottom,
      "mobile header keeps breathing room below the language controls",
    ).toBeGreaterThanOrEqual(10);
    expect(logoBox!.right + 8, "mobile header keeps clear space between logo and language controls").toBeLessThanOrEqual(
      langToggleBox!.x,
    );
    expect(langButtonBoxes, "mobile language toggle keeps two controls").toHaveLength(2);
    for (const button of langButtonBoxes) {
      expect(button.width, "mobile language control keeps a 44px touch width").toBeGreaterThanOrEqual(44);
      expect(button.height, "mobile language control keeps a 44px touch height").toBeGreaterThanOrEqual(44);
    }
    expect(taglineClipped, "mobile hero copy is complete instead of line-clamped mid-sentence").toBe(false);
    expect(tickerInnerBox!.height, "mobile ticker is compact without shrinking its controls").toBeLessThanOrEqual(91);
    for (const control of tickerControlBoxes) {
      expect(control.width, "ticker control keeps a 44px touch width").toBeGreaterThanOrEqual(44);
      expect(control.height, "ticker control keeps a 44px touch height").toBeGreaterThanOrEqual(44);
    }
    expect(tickerSlideBox!.height, "ticker headline keeps a 44px touch height").toBeGreaterThanOrEqual(44);
    expect(tickerMetaBox!.bottom, "ticker category and tags occupy the first line").toBeLessThanOrEqual(
      tickerTitleBox!.y,
    );
    expect(tickerTitleBox!.width, "ticker title receives the full mobile headline width").toBeGreaterThanOrEqual(
      tickerSlideBox!.width - 1,
    );
    const assertTopRankIntent = async (width: number, height: number) => {
      await page.setViewportSize({ width, height });
      await page.locator(".top-rank").evaluate((panel) => {
        panel.scrollIntoView({ block: "center" });
      });
      const metrics = await page.evaluate(() => new Promise<{
        cardCount: number;
        reasonCount: number;
        noPageOverflow: boolean;
        panel: { top: number; bottom: number; left: number; right: number };
        tabbar: { top: number; bottom: number } | null;
        footerVisible: boolean;
        cards: Array<{
          top: number;
          bottom: number;
          width: number;
          linkHeight: number;
          horizontalOverflow: boolean;
          contentOutside: boolean;
          summary: {
            width: number;
            clientHeight: number;
            scrollHeight: number;
            whiteSpace: string;
            overflow: string;
            textOverflow: string;
          } | null;
          metaCenterSpread: number;
        }>;
      }>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => {
        const box = (element: Element) => {
          const rect = element.getBoundingClientRect();
          return {
            top: rect.top,
            bottom: rect.bottom,
            left: rect.left,
            right: rect.right,
            width: rect.width,
            height: rect.height,
          };
        };
        const panel = document.querySelector<HTMLElement>(".top-rank")!;
        const tabbar = document.querySelector<HTMLElement>(".mobile-tabbar");
        const footer = document.querySelector<HTMLElement>(".footer-bar");
        const cards = Array.from(
          document.querySelectorAll<HTMLElement>(".top-rank-item"),
        ).map((card) => {
          const cardBox = box(card);
          const contentBoxes = Array.from(card.children)
            .filter((child) => {
              const rect = child.getBoundingClientRect();
              return getComputedStyle(child).display !== "none"
                && rect.width > 0
                && rect.height > 0;
            })
            .map(box);
          const link = card.querySelector<HTMLElement>(".rank-content-link");
          const activeSummary = Array.from(
            card.querySelectorAll<HTMLElement>(".rank-summary > span"),
          ).find((summary) => getComputedStyle(summary).display !== "none");
          const summary = activeSummary
            ? (() => {
                const summaryBox = box(activeSummary);
                const style = getComputedStyle(activeSummary);
                return {
                  width: summaryBox.width,
                  clientHeight: activeSummary.clientHeight,
                  scrollHeight: activeSummary.scrollHeight,
                  whiteSpace: style.whiteSpace,
                  overflow: style.overflow,
                  textOverflow: style.textOverflow,
                };
              })()
            : null;
          const metaChildren = Array.from(
            card.querySelectorAll<HTMLElement>(".rank-meta > *"),
          ).filter((child) => {
            const rect = child.getBoundingClientRect();
            return getComputedStyle(child).display !== "none"
              && rect.width > 0
              && rect.height > 0;
          }).map(box);
          const metaCenters = metaChildren.map(
            (child) => (child.top + child.bottom) / 2,
          );
          return {
            top: cardBox.top,
            bottom: cardBox.bottom,
            width: cardBox.width,
            linkHeight: link?.getBoundingClientRect().height ?? 0,
            horizontalOverflow: card.scrollWidth > card.clientWidth + 1,
            contentOutside: contentBoxes.some((child) =>
              child.left < cardBox.left - 1
              || child.right > cardBox.right + 1
              || child.top < cardBox.top - 1
              || child.bottom > cardBox.bottom + 1
            ),
            summary,
            metaCenterSpread: metaCenters.length > 1
              ? Math.max(...metaCenters) - Math.min(...metaCenters)
              : 0,
          };
        });
        const panelBox = box(panel);
        const tabbarBox = tabbar && getComputedStyle(tabbar).display !== "none"
          ? box(tabbar)
          : null;
        resolve({
          cardCount: cards.length,
          reasonCount: panel.querySelectorAll(".rank-reason").length,
          noPageOverflow:
            document.documentElement.scrollWidth <= window.innerWidth
            && document.body.scrollWidth <= window.innerWidth,
          panel: panelBox,
          tabbar: tabbarBox
            ? { top: tabbarBox.top, bottom: tabbarBox.bottom }
            : null,
          footerVisible: Boolean(
            footer
            && getComputedStyle(footer).display !== "none"
            && footer.getClientRects().length > 0
          ),
          cards,
        });
      }))));

      expect(metrics.cardCount, `${width}px Top 3 keeps exactly three cards`).toBe(3);
      expect(metrics.reasonCount, `${width}px Top 3 has no duplicated reason rows`).toBe(0);
      expect(metrics.noPageOverflow, `${width}px Top 3 creates no page overflow`).toBe(true);
      expect(metrics.footerVisible, `${width}px desktop footer stays out of the mobile viewport`).toBe(false);
      expect(metrics.tabbar, `${width}px mobile tabbar remains available`).not.toBeNull();
      expect(
        metrics.panel.bottom,
        `${width}px centered Top 3 stays above the mobile tabbar`,
      ).toBeLessThanOrEqual(metrics.tabbar!.top - 8);
      expect(metrics.panel.left, `${width}px Top 3 stays inside the left edge`).toBeGreaterThanOrEqual(0);
      expect(metrics.panel.right, `${width}px Top 3 stays inside the right edge`).toBeLessThanOrEqual(width);

      for (const [index, card] of metrics.cards.entries()) {
        expect(card.horizontalOverflow, `${width}px card ${index + 1} has no horizontal content overflow`).toBe(false);
        expect(card.contentOutside, `${width}px card ${index + 1} keeps content inside its panel`).toBe(false);
        expect(card.linkHeight, `${width}px card ${index + 1} keeps a 44px article target`).toBeGreaterThanOrEqual(44);
        expect(card.summary, `${width}px card ${index + 1} has a visible summary`).not.toBeNull();
        expect(card.summary!.whiteSpace, `${width}px card ${index + 1} summary stays on one line`).toBe("nowrap");
        expect(card.summary!.overflow, `${width}px card ${index + 1} summary clips excess text`).toBe("hidden");
        expect(card.summary!.textOverflow, `${width}px card ${index + 1} summary exposes truncation`).toBe("ellipsis");
        expect(
          card.summary!.scrollHeight,
          `${width}px card ${index + 1} summary has no vertical content overflow`,
        ).toBeLessThanOrEqual(card.summary!.clientHeight + 1);
        expect(
          card.summary!.width,
          `${width}px card ${index + 1} summary retains most of the card width`,
        ).toBeGreaterThanOrEqual(card.width - 80);
        expect(
          card.metaCenterSpread,
          `${width}px card ${index + 1} metadata remains one row`,
        ).toBeLessThanOrEqual(1);
        if (index > 0) {
          expect(
            metrics.cards[index - 1]!.bottom,
            `${width}px cards ${index} and ${index + 1} do not overlap`,
          ).toBeLessThanOrEqual(card.top);
        }
      }
    };
    await assertTopRankIntent(390, 844);
    await assertTopRankIntent(375, 667);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.evaluate(() => window.scrollTo(0, 0));
    await expect(page.locator(".top-rank-title .i18n-ja")).toHaveText(/次に見る Top 3/);

    const featuredImage = featured.locator(".featured-thumb.has-image img").first();
    if ((await featuredImage.count()) > 0) {
      await featuredImage.evaluate((img) => img.dispatchEvent(new Event("error")));
      await expect(featuredThumb).toHaveClass(/failed/);
      await expect(featuredThumb.locator(".featured-thumb-fallback")).toBeVisible();
      const fallbackGeometry = await featured.evaluate((node) => {
        const card = node.getBoundingClientRect();
        const thumb = node.querySelector(".featured-thumb")!.getBoundingClientRect();
        const fallback = node.querySelector(".featured-thumb-fallback")!.getBoundingClientRect();
        const body = node.querySelector(".featured-body")!.getBoundingClientRect();
        return {
          cardHeight: card.height,
          thumb: { width: thumb.width, height: thumb.height, right: thumb.right },
          fallback: { width: fallback.width, height: fallback.height },
          body: { x: body.x, width: body.width },
        };
      });
      expect(
        fallbackGeometry.cardHeight - fallbackGeometry.thumb.height,
        "failed image keeps a full-height media rail",
      ).toBeLessThanOrEqual(
        2 + LAYOUT_SUBPIXEL_EPSILON_PX,
      );
      expect(Math.abs(fallbackGeometry.fallback.width - fallbackGeometry.thumb.width)).toBeLessThanOrEqual(1);
      expect(Math.abs(fallbackGeometry.fallback.height - fallbackGeometry.thumb.height)).toBeLessThanOrEqual(1);
      expect(fallbackGeometry.body.x - fallbackGeometry.thumb.right).toBeLessThanOrEqual(1);
    }

    for (const width of [320, 375, 390, 414, 621, 720, 768]) {
      await page.setViewportSize({ width, height: 844 });
      await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));
      const viewportLayout = await page.evaluate(() => {
        const rectFor = (element: Element | null | undefined) => {
          const box = element?.getBoundingClientRect();
          return box
            ? {
                x: box.x,
                y: box.y,
                width: box.width,
                height: box.height,
                right: box.right,
                bottom: box.bottom,
              }
            : null;
        };
        const rect = (selector: string) => rectFor(document.querySelector<HTMLElement>(selector));
        const tickerTitle = Array.from(
          document.querySelectorAll<HTMLElement>(".ticker-bar .tb-slide.is-active .tb-title"),
        ).find((title) => getComputedStyle(title).display !== "none");
        return {
          rootScroll: document.documentElement.scrollWidth,
          bodyScroll: document.body.scrollWidth,
          innerWidth: window.innerWidth,
          featured: rect("article.featured"),
          image: rect("article.featured .featured-thumb"),
          content: rect("article.featured .featured-body"),
          logo: rect("header .logo"),
          langToggle: rect("header .lang-toggle"),
          headerInner: rect("header .header-inner"),
          main: rect(".layout main"),
          tickerSlide: rect(".ticker-bar .tb-slide.is-active"),
          tickerMeta: rect(".ticker-bar .tb-slide.is-active .tb-meta"),
          tickerTitle: rectFor(tickerTitle),
          tickerControls: Array.from(document.querySelectorAll<HTMLElement>(".ticker-bar .tb-ctrl")).map((control) => {
            const box = control.getBoundingClientRect();
            return { width: box.width, height: box.height };
          }),
        };
      });
      expect(viewportLayout.rootScroll, `${width}px root has no horizontal overflow`).toBeLessThanOrEqual(width + 1);
      expect(viewportLayout.bodyScroll, `${width}px body has no horizontal overflow`).toBeLessThanOrEqual(width + 1);
      expect(viewportLayout.image).not.toBeNull();
      expect(viewportLayout.content).not.toBeNull();
      expect(viewportLayout.featured).not.toBeNull();
      expect(viewportLayout.headerInner).not.toBeNull();
      expect(viewportLayout.langToggle).not.toBeNull();
      expect(viewportLayout.tickerSlide).not.toBeNull();
      expect(viewportLayout.tickerMeta).not.toBeNull();
      expect(viewportLayout.tickerTitle).not.toBeNull();
      expect(viewportLayout.content!.x).toBeGreaterThanOrEqual(viewportLayout.image!.right - 1);
      expect(viewportLayout.content!.right).toBeLessThanOrEqual(viewportLayout.featured!.right + 1);
      expect(viewportLayout.langToggle!.y).toBeGreaterThanOrEqual(viewportLayout.headerInner!.y);
      expect(viewportLayout.langToggle!.bottom).toBeLessThanOrEqual(viewportLayout.headerInner!.bottom);
      expect(
        viewportLayout.tickerMeta!.bottom,
        `${width}px ticker metadata stays above the headline`,
      ).toBeLessThanOrEqual(viewportLayout.tickerTitle!.y);
      expect(
        viewportLayout.tickerTitle!.width,
        `${width}px ticker headline uses the full slide width`,
      ).toBeGreaterThanOrEqual(viewportLayout.tickerSlide!.width - 1);

      if (width <= 720) {
        expect(viewportLayout.main!.x, `${width}px Home keeps a 16px gutter`).toBeCloseTo(16, 0);
        expect(viewportLayout.main!.width, `${width}px Home uses the remaining width`).toBeGreaterThanOrEqual(width - 33);
        expect(
          viewportLayout.langToggle!.y - viewportLayout.headerInner!.y,
          `${width}px header keeps breathing room above the language control`,
        ).toBeGreaterThanOrEqual(10);
        expect(
          viewportLayout.headerInner!.bottom - viewportLayout.langToggle!.bottom,
          `${width}px header keeps breathing room below the language control`,
        ).toBeGreaterThanOrEqual(10);
        expect(
          Math.abs(
            (viewportLayout.logo!.y + viewportLayout.logo!.height / 2)
              - (viewportLayout.langToggle!.y + viewportLayout.langToggle!.height / 2),
          ),
          `${width}px header does not wrap`,
        ).toBeLessThanOrEqual(1);
        expect(viewportLayout.logo!.right + 8).toBeLessThanOrEqual(viewportLayout.langToggle!.x);
        expect(
          viewportLayout.featured!.height - viewportLayout.image!.height,
          `${width}px media rail fills the Featured card`,
        ).toBeLessThanOrEqual(
          2 + LAYOUT_SUBPIXEL_EPSILON_PX,
        );
        expect(viewportLayout.content!.width).toBeGreaterThanOrEqual(
          viewportLayout.featured!.width - viewportLayout.image!.width - 3,
        );
        for (const control of viewportLayout.tickerControls) {
          expect(control.width).toBeGreaterThanOrEqual(44);
          expect(control.height).toBeGreaterThanOrEqual(44);
        }
      }
    }

    await page.setViewportSize({ width: 390, height: 844 });
    // Exclude default-muted (hidden) category lanes: spacing is only
    // measurable on cards the reader can actually see.
    // Hybrid home timeline (HybridCard): one column on a phone, each card is
    // media (category line + title beside the picture) / text / foot. Rows
    // are separated by their own insets and a 1px line.
    // 2026-12-26 (picture-led phone card): the text row holds the pending
    // badge only; a summarized card has no text row on a phone. Which of the
    // two the first card is depends on the day's data, so both are stated.
    const cards = page.locator('article.card.hd-card:not([data-catvis="muted"])');
    await expect(cards.first()).toBeVisible();
    expect(await cards.count(), "mobile timeline provides cards for spacing checks").toBeGreaterThanOrEqual(2);
    const cardMetrics = await cards.evaluateAll((nodes) => {
      const rect = (element: Element | null) => {
        if (!element || element.getClientRects().length === 0) return null;
        const box = element.getBoundingClientRect();
        return { x: box.x, y: box.y, width: box.width, height: box.height };
      };
      return nodes.slice(0, 2).map((node) => ({
        state: node.getAttribute("data-summary-state"),
        panel: rect(node),
        media: rect(node.querySelector(".hd-media")),
        title: rect(node.querySelector(".hd-t")),
        text: rect(node.querySelector(".hd-text")),
        foot: rect(node.querySelector(".hd-foot b")),
      }));
    });
    expect(cardMetrics.length, "mobile timeline provides two cards for spacing checks").toBeGreaterThanOrEqual(2);
    const [firstCard, secondCard] = cardMetrics;
    expect(firstCard!.panel, "first mobile timeline card has a visible box").not.toBeNull();
    expect(secondCard!.panel, "second mobile timeline card has a visible box").not.toBeNull();
    expect(firstCard!.media, "mobile card media has a box").not.toBeNull();
    expect(firstCard!.media!.width, "mobile card media spans the card").toBeGreaterThanOrEqual(firstCard!.panel!.width - 1);
    expect(firstCard!.title, "mobile card title has a box").not.toBeNull();
    // 2026-12-27 (list row "F"): the title has the row beside the 96px
    // picture and its 16px gap, no less (the full card width before).
    expect(firstCard!.title!.width, "mobile card title keeps the whole row beside the picture")
      .toBeGreaterThanOrEqual(firstCard!.panel!.width - 96 - 16 - 1);
    for (const [index, card] of [firstCard!, secondCard!].entries()) {
      if (card.state === "ready") {
        expect(card.text, `mobile card ${index + 1} is summarized and shows no summary row`).toBeNull();
      } else {
        expect(card.text, `mobile card ${index + 1} is pending and keeps its state row`).not.toBeNull();
        expect(card.text!.width, `mobile card ${index + 1} state row keeps the full card width`)
          .toBeGreaterThanOrEqual(card.panel!.width - 1);
      }
    }
    expect(firstCard!.foot!.y, "source line sits below the media").toBeGreaterThanOrEqual(firstCard!.media!.y + firstCard!.media!.height);
    expect(
      secondCard!.media!.y - (firstCard!.foot!.y + firstCard!.foot!.height),
      "mobile cards have a visible gap between cards",
    ).toBeGreaterThanOrEqual(12);

    await page.setViewportSize({ width: 1280, height: 900 });
    await page.reload();
    const desktopPhotoCard = page.locator('article.card.hd-photo:not([data-catvis="muted"])').first();
    if ((await desktopPhotoCard.count()) > 0) {
      await expect(desktopPhotoCard).toBeVisible();
      const media = desktopPhotoCard.locator(".hd-media");
      const before = await media.boundingBox();
      const cardImage = media.locator("img").first();
      await cardImage.evaluate((img) => img.dispatchEvent(new Event("error")));
      await expect(desktopPhotoCard).toHaveClass(/is-img-failed/);
      await expect(cardImage).toBeHidden();
      await expect(media.locator(".hd-fallback")).toBeVisible();
      const after = await media.boundingBox();
      expect(Math.abs(after!.height - before!.height), "image failure keeps the media height").toBeLessThanOrEqual(1);
      await expect(media).not.toContainText("NO PREVIEW");
    }
  });

  test("EntryCard category badges use display labels and stay contained", async ({ page }) => {
    const categorySurfaces = [
      ["cursor", "Editor"],
      ["tech-news", "News/Policy"],
      ["agent-fw", "Agent Frameworks"],
      ["local-llm", "Local Models"],
      ["opencode", "OpenHands/OpenCode"],
      ["research", "Papers/Benchmarks"],
    ] as const;

    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/c/cursor/");
    await expect(page.locator("#category-heading")).toContainText("Editor");

    const zedCard = page.locator("article.card").filter({ hasText: "Zed Editor Releases" }).first();
    await expect(zedCard).toBeVisible();
    const zedBadge = zedCard.locator(".badge.cat");
    await expect(zedBadge).toHaveText("Editor");
    await expect(zedBadge).toHaveAttribute("title", "Editor");
    await expect(zedBadge).toHaveAttribute("aria-label", "Category: Editor");

    await page.setViewportSize({ width: 980, height: 844 });
    for (const [slug, displayLabel] of categorySurfaces) {
      await page.goto(`/c/${slug}/`);
      const badges = page.locator("article.card .badge.cat");
      await expect(badges.first()).toHaveText(displayLabel);
      const badgeTexts = (await badges.allInnerTexts()).map((text) => text.trim().toLowerCase());
      expect(badgeTexts, `${slug} category should use display metadata`).not.toContain(slug);
      await expect
        .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth))
        .toBe(true);
    }
  });

  test("decision surfaces expose semantic publication times", async ({ page }) => {
    await page.goto("/");
    // Hybrid cards carry one publication time, in the source line (.hd-foot).
    await expect(
      page.locator('article.card:not([data-catvis="muted"]) .hd-foot time[datetime]').first(),
    ).toBeVisible();
    await expect(page.locator("article.featured .featured-meta time[datetime]").first()).toBeVisible();
    await expect(page.locator(".top-rank-item time.rank-time[datetime]").first()).toBeVisible();

    // Pick the first card that routes to an internal detail page.
    const detailHref = await page.locator('article.card h3.title a[href^="/e/"]').first().getAttribute("href");
    expect(detailHref).toBeTruthy();
    await page.goto(detailHref!);
    // The day of publication is one of the labels above the title (2027-01-02).
    const detailTime = page.locator("#ed-hero .hd-kicker time.ed-published[datetime]");
    await expect(detailTime).toBeVisible();
    await expect(detailTime.locator(".mono")).not.toHaveText("");
    await expect(detailTime.locator(".ed-rel")).not.toHaveText("");
  });

  test("pagefind search returns category intent entries without implicit selection", async ({ page }) => {
    await page.goto("/");

    await page.locator("button[data-search-trigger]:visible").first().click();
    await expect(page.locator("#pagefind-search-input")).toBeFocused();
    await page.locator("#pagefind-search-input").pressSequentially("Copilot");
    await expect(page.locator("#pagefind-results")).toBeVisible({ timeout: 10_000 });
    await expect(page.locator(".search-hit").first()).toBeVisible({ timeout: 10_000 });
    await expect(page.locator(".search-hit-type").first()).toBeVisible({ timeout: 10_000 });
    await expect(page.locator(".search-results-heading")).toContainText("Results");
    await expect(page.locator(".search-ranking-note .i18n-en")).toContainText(
      "grouped by recency",
    );
    await expect(page.locator(".search-hit-type").first()).toHaveText("CATEGORY");
    await expect(page.locator(".search-hit-match").first()).toHaveAttribute(
      "data-match-scope",
      "category",
    );
    await expect(page.locator(".search-hit").first()).toHaveAttribute("href", "/c/copilot/");
    await expect(page.locator(".search-hit.is-active")).toHaveCount(0);
    await expect(page.locator("#pagefind-search-input")).not.toHaveAttribute("aria-activedescendant");
    await page.locator("#pagefind-search-input").press("ArrowDown");
    const firstHit = page.locator(".search-hit").first();
    await expect(firstHit).toHaveClass(/is-active/);
    await expect(page.locator("#pagefind-search-input")).toHaveAttribute(
      "aria-activedescendant",
      (await firstHit.getAttribute("id"))!,
    );

    await page.locator("#pagefind-search-input").fill("open source model");
    await expect(page.locator(".search-hit").first()).toHaveAttribute("href", "/c/local-llm/");
    await expect(page.locator(".search-hit-type").first()).toHaveText("CATEGORY");
    const categoryHrefs = await page.locator(".search-hit-category").evaluateAll((nodes) =>
      nodes.map((node) => (node as HTMLAnchorElement).getAttribute("href") ?? ""),
    );
    expect(categoryHrefs.some((href) => /\/page\/\d+\//.test(href))).toBe(false);
  });

  test("singleton tag links recover their article through exact search", async ({ page }) => {
    test.setTimeout(60_000);

    const index = JSON.parse(readFileSync("data/index.json", "utf8")) as {
      entries: Array<{ id: string; tags?: string[] }>;
    };
    const warmArchiveEntries = readdirSync("data/archive")
      .filter((name) => /^\d{4}-\d{2}\.json$/.test(name))
      .flatMap((name) => {
        const month = JSON.parse(readFileSync(`data/archive/${name}`, "utf8")) as {
          entries?: Array<{ id: string; tags?: string[]; archiveTier?: string }>;
        };
        return (month.entries ?? []).filter((entry) => entry.archiveTier === "warm");
      });
    const indexedEntries = [
      ...new Map(
        [
          // Held (unapproved) entries keep their listing cards AND their
          // (noindex) detail pages, so pagefind can recover them; their tags
          // count toward the singleton set like any released entry's.
          ...index.entries,
          ...warmArchiveEntries,
        ].map((entry) => [entry.id, entry]),
      ).values(),
    ];
    const tagCounts = new Map<string, number>();
    for (const entry of indexedEntries) {
      for (const tag of new Set((entry.tags ?? []).map(normalizeTagKey).filter(Boolean))) {
        tagCounts.set(tag, (tagCounts.get(tag) ?? 0) + 1);
      }
    }
    const singletonTags = [...tagCounts.entries()]
      .filter(([, count]) => count === 1)
      .map(([tag]) => tag);
    // Which listing page happens to show a globally-unique tag is a property of
    // the data snapshot, not of the feature under test. Measured on the
    // 2026-08-27 corpus: 2,741 singleton tags exist and 61 of the 62 listing
    // pages render one, yet the newest 15 unmuted cards on page 1 rendered
    // none, so pinning this to the homepage made an hourly data commit able to
    // fail it. Walk listing pages instead. It must stay a card listing: there
    // tagHref() is called without an entry id, so an `entry=` parameter can
    // only come from the singleton lookup. A detail page passes the entry id
    // explicitly and would make the assertion vacuous.
    // The home timeline (hybrid cards) shows no tag chips, so walk the
    // category listings, which still render EntryCard with its chips.
    const listingPaths = [
      "claude", "copilot", "codex", "gemini", "vscode", "mcp", "tech-news", "research",
      "opencode", "cursor", "cline", "local-llm", "agent-fw",
    ].map((slug) => `/c/${slug}/`);
    const MAX_LISTING_PAGES = listingPaths.length;
    const chipSelector =
      // Held entries link their title to the SOURCE; this recovery journey
      // reads the card's internal /e/{id}/ href, so restrict to those cards.
      'main article.card:not([data-catvis="muted"])[data-detail-destination="internal"] .tag-chip[href^="/search?q="]';
    let tagLinks = page.locator(chipSelector);
    let tagIndex = -1;
    let listingPath = listingPaths[0]!;
    for (let pageNumber = 1; pageNumber <= MAX_LISTING_PAGES; pageNumber++) {
      listingPath = listingPaths[pageNumber - 1]!;
      const response = await page.goto(listingPath);
      if (response !== null && response.status() >= 400) break;
      tagLinks = page.locator(chipSelector);
      tagIndex = await tagLinks.evaluateAll(
        (links, candidates) =>
          links.findIndex((link) => {
            const query = new URL((link as HTMLAnchorElement).href).searchParams.get("q") ?? "";
            return /[a-z]/.test(query) && candidates.includes(query);
          }),
        singletonTags,
      );
      if (tagIndex >= 0) break;
    }
    expect(
      tagIndex,
      `no singleton tag chip on the first ${MAX_LISTING_PAGES} listing pages (last tried ${listingPath})`,
    ).toBeGreaterThanOrEqual(0);
    const tagLink = tagLinks.nth(tagIndex);
    await expect(tagLink).toBeVisible();
    const searchHref = await tagLink.getAttribute("href");
    const detailHref = await tagLink.locator("xpath=ancestor::article[1]").locator("h3.title > a").getAttribute("href");
    expect(searchHref).toBeTruthy();
    expect(detailHref).toBeTruthy();
    const searchUrl = new URL(searchHref!, "http://localhost");
    const query = searchUrl.searchParams.get("q");
    const entryId = detailHref!.match(/^\/e\/([a-f0-9]{16})\/$/)?.[1];
    expect(query).toBeTruthy();
    expect(entryId).toBeTruthy();
    expect(searchUrl.searchParams.get("tag")).toBe(query);
    expect(searchUrl.searchParams.get("entry")).toBe(entryId);

    await tagLink.click();
    const input = page.locator("#pagefind-search-input");
    await expect(input).toBeFocused();
    await expect(input).toHaveValue(query!);
    await expect(page.locator(`.search-hit[href="${detailHref}"]`)).toBeVisible({ timeout: 15_000 });

    const caseVariant = query!.replace(/[a-z]/g, (character) => character.toUpperCase());
    expect(caseVariant).not.toBe(query);
    const caseQuery = new URLSearchParams({
      q: caseVariant,
      tag: caseVariant,
      entry: entryId!,
    });
    await page.goto(`/search?${caseQuery.toString()}`);
    await expect(input).toHaveValue(caseVariant);
    await expect(page.locator(".search-hit").first()).toHaveAttribute("href", detailHref!, { timeout: 15_000 });

    await input.fill(`${caseVariant}-manual`);
    await expect.poll(() => new URL(page.url()).searchParams.has("tag")).toBe(false);
    await expect.poll(() => new URL(page.url()).searchParams.has("entry")).toBe(false);
  });

  test("pagefind ranks same-recency articles by authority then importance", async ({ page }) => {
    await page.goto("/");
    await expectPagefindReady(page);
    await page.evaluate(() => {
      const pagefind = (window as any).__pagefind;
      const now = Date.now();
      // Keep both dates in one recency tier while proving date does not outrank trust signals.
      const recentDay = (ageDays: number) =>
        new Date(now - ageDays * 86400000).toISOString().slice(0, 10);
      const result = (
        url: string,
        title: string,
        authority: string,
        importance: string,
        ageDays: number,
      ) => ({
        data: async () => ({
          url,
          meta: url.startsWith("/e/")
            ? { title, titleEn: title, summaryEn: `${title} explains agent operations.` }
            : { title },
          excerpt: `${title} explains agent operations.`,
          filters: {
            authority: [authority],
            importance: [importance],
            publishedDay: [recentDay(ageDays)],
          },
        }),
      });

      pagefind.search = async () => ({
        results: [
          result("/categories/", "Agent categories", "source", "3", 2),
          result("/e/community-agent/", "Community agent guide", "community", "3", 2),
          result("/e/official-agent-old/", "Official high-importance reference", "official", "3", 4),
          result("/e/official-agent-new/", "Official low-importance update", "official", "1", 2),
        ],
      });
    });

    const opener = page.locator("button[data-search-trigger]:visible").first();
    await opener.click();
    const input = page.locator("#pagefind-search-input");
    await input.fill("agent");
    const hits = page.locator(
      '.search-hit:not([data-result-kind="cold-archive"])',
    );
    await expect(hits).toHaveCount(4);
    expect(await hits.evaluateAll((items) => items.map((item) => item.getAttribute("aria-selected")))).toEqual([
      "false",
      "false",
      "false",
      "false",
    ]);
    expect(await hits.locator(".search-hit-title > span:last-child").allTextContents()).toEqual([
      "Official high-importance reference",
      "Official low-importance update",
      "Community agent guide",
      "Agent categories",
    ]);
    await expect(hits.first().locator(".search-hit-meta")).toContainText("重要度 High");
    await expect(hits.first().locator(".search-hit-match")).toHaveAttribute(
      "data-match-scope",
      "summary",
    );
    await input.press("Enter");
    await expect(page).toHaveURL(/\/search\/\?q=agent$/);
  });

  test("pagefind exact-match accepts a pasted raw feed title that diverged from the localized titles", async ({ page }) => {
    // issue #253: card や元記事・RSS に出る生 feed タイトルは、LLM 訳
    // (titleJa/titleEn) と語句が食い違うことがある。exact 判定は retrieval 後の
    // フィルタなので、titleRaw を比較テキストへ含めないと貼り付け検索が
    // 「一致する結果はありません」に落ちる。live ID は cap eviction で消えるため
    // pin せず、pagefind.search を mock して判定層だけを固定する。
    const RAW_TITLE = "AIエージェントの社内導入で始まる「OAuth地獄」 — 認可を一元管理する";
    const LOCALIZED_TITLE = "AIエージェント社内導入で起きる「OAuth地獄」— 認可を一元管理する";
    await page.goto("/");
    await expectPagefindReady(page);
    await page.evaluate(
      ([raw, localized]) => {
        const pagefind = (window as any).__pagefind;
        const today = new Date().toISOString().slice(0, 10);
        pagefind.search = async () => ({
          results: [
            {
              data: async () => ({
                url: "/e/raw-title-divergence/",
                meta: {
                  title: localized,
                  titleJa: localized,
                  titleEn: "OAuth sprawl in enterprise agent rollouts",
                  titleRaw: raw,
                  summaryJa: "エージェント導入時の認可管理を解説します。",
                  summaryEn: "Explains authorization management for agent rollouts.",
                },
                excerpt: "Explains authorization management.",
                filters: {
                  authority: ["community"],
                  importance: ["2"],
                  publishedDay: [today],
                },
              }),
            },
          ],
        });
      },
      [RAW_TITLE, LOCALIZED_TITLE] as const,
    );

    const opener = page.locator("button[data-search-trigger]:visible").first();
    await opener.click();
    const input = page.locator("#pagefind-search-input");
    await input.fill(RAW_TITLE);

    const hits = page.locator('.search-hit:not([data-result-kind="cold-archive"])');
    await expect(hits).toHaveCount(1);
    // exact 扱い (zero-state ではなく結果リストに載る) かつ match scope は title。
    // resultText から titleRaw を外すと zero-state に落ち toHaveCount(1) が失敗、
    // matchScope から外すと scope が summary に落ちる (両方向で fail することを
    // revert して確認済み)。
    await expect(hits.first().locator(".search-hit-match")).toHaveAttribute(
      "data-match-scope",
      "title",
    );
    await expect(hits.first().locator(".search-hit-title")).toContainText(LOCALIZED_TITLE);
  });

  test("detail body prose fills the article panel on wide screens", async ({ page }) => {
    // 2026-12-21: 40em / 706px の measure 上限を廃止し、本文は .ed-body の
    // 内側幅（タイトル・AI 要約・対話と同じ 32px ガター間）いっぱいに流す。
    // 1680px canvas と左右レールが記事パネル自体の幅を抑えるため、
    // 本文幅は .ed-body の content box と一致することを確かめる。
    // 最新 entry は本文が queue 未生成のことが多く、Timeline 先頭へ飛ぶと
    // .ed-body-prose が存在せず検証が空振りする。live index と bodies.json の
    // 積集合から本文持ち entry をデータ導出する (live ID は pin しない)。
    const index = JSON.parse(readFileSync("data/index.json", "utf8")) as {
      entries: Array<{
        id: string;
        archiveTier?: string;
        title?: string;
        contentSnippet?: string;
      }>;
    };
    const bodies = readBodyStorageFromDisk() as {
      bodies: Record<string, unknown>;
    };
    const withBody = index.entries.find(
      (entry) =>
        entry.archiveTier !== "cold"
        && entry.archiveTier !== "dropped"
        && entry.id in bodies.bodies
        && hasMeaningfulSourceSnippet(entry),
    );
    // 本文持ちが 1 件も無い corpus は有効な状態 (全記事が要約のみ)。
    if (!withBody) return;

    await page.setViewportSize({ width: 1920, height: 1080 });
    await page.goto(`/e/${withBody.id}/`);

    // 既定は JA 表示。EN-only 本文の display:none ブロックを測らないよう
    // 可視の JA prose に限定する。
    const prose = page.locator(".ed-body-prose.i18n-ja p").first();
    await expect(prose, "body-bearing entry renders prose").toBeVisible();
    const { width, bodyInnerWidth } = await prose.evaluate((el) => {
      const body = el.closest<HTMLElement>(".ed-body")!;
      const style = getComputedStyle(body);
      return {
        width: el.getBoundingClientRect().width,
        bodyInnerWidth: body.clientWidth
          - Number.parseFloat(style.paddingLeft)
          - Number.parseFloat(style.paddingRight),
      };
    });
    expect(Math.abs(width - bodyInnerWidth), "prose fills the .ed-body content box").toBeLessThanOrEqual(1);
    expect(width, "prose does not collapse").toBeGreaterThan(400);
  });

  test("tag highlighting keeps body prose identical to the generated body", async ({ page }) => {
    // 実測 2026-08-26: highlightTags が escape 済み markup の上に tag ごとの
    // regex 置換を重ねていたため、短い tag が長い tag の href 内部に一致し、
    // href が `/t/pre-<a class=` のように壊れて属性の残骸が可視本文へ漏れて
    // いた (64 記事 / 211 段落)。fix 後の不変条件を実 DOM で固定する。
    // 候補は「本文に語として現れる tag が、別の tag を語として内包する」
    // entry をデータ導出する (live ID は pin しない)。実測 62 件が候補で、
    // その 62 件全てが修正前の実装で実際に破損していた。
    const index = JSON.parse(readFileSync("data/index.json", "utf8")) as {
      entries: Array<DetailAddressableEntry & { id: string; tags?: string[] }>;
    };
    const bodies = readBodyStorageFromDisk() as {
      bodies: Record<string, { bodyJa?: string; bodyEn?: string }>;
    };
    const escapeTagRegex = (value: string): string =>
      value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const wordRe = (value: string): RegExp =>
      new RegExp(`\\b${escapeTagRegex(value)}\\b`, "i");
    const candidateId = index.entries
      .filter((entry) => isAddressableDetailEntry(entry))
      .filter((entry) => {
        const body = bodies.bodies[entry.id];
        if (!body || !(body.bodyJa || body.bodyEn)) return false;
        const tags = [
          ...new Set(
            (entry.tags ?? []).map((tag) => tag.trim()).filter((tag) => tag.length >= 2),
          ),
        ];
        const text = `${body.bodyJa ?? ""}\n${body.bodyEn ?? ""}`;
        return tags.some(
          (outer) =>
            wordRe(outer).test(text)
            && tags.some(
              (inner) =>
                inner !== outer
                && wordRe(normalizeTagKey(inner)).test(normalizeTagKey(outer)),
            ),
        );
      })
      .map((entry) => entry.id)
      .sort()[0];
    // 衝突 tag 対を本文中に持つ記事が 0 件の corpus は有効な状態。
    if (!candidateId) return;

    const body = bodies.bodies[candidateId];
    expect(body, "candidate carries a generated body").toBeTruthy();
    await page.goto(`/e/${candidateId}/`);

    let comparedParagraphs = 0;
    for (const lang of ["ja", "en"] as const) {
      const text = lang === "ja" ? body?.bodyJa : body?.bodyEn;
      if (!text) continue;
      const expected = sectionizeBody(text, lang).flatMap((section) => section.paragraphs);
      const rendered = await page
        .locator(`.ed-body-prose.i18n-${lang} p[data-toc-key]`)
        .evaluateAll((nodes) => nodes.map((node) => node.textContent ?? ""));
      // 破損時は属性の残骸 (`release">pre-release`) が textContent に混ざる。
      expect(rendered, `${lang} prose renders every generated paragraph verbatim`).toEqual(
        expected,
      );
      comparedParagraphs += expected.length;
    }
    expect(comparedParagraphs, "prose comparison is not vacuous").toBeGreaterThan(0);

    const keywords = page.locator(".ed-body-prose a.kw");
    expect(await keywords.count(), "tag highlighting ran on this body").toBeGreaterThan(0);
    const hrefs = await keywords.evaluateAll((links) =>
      links.map((link) => link.getAttribute("href") ?? ""),
    );
    for (const href of hrefs) {
      // 破損時の href は `/t/pre-<a class=` になり、この形状検査で落ちる。
      expect(href, "keyword href stays a well-formed site route").toMatch(
        /^\/(?:t\/[^"<>\s]+|search\?q=[^"<>\s]+)$/,
      );
    }
  });

  test("pagefind retrieval falls back to relaxed windows when a long pasted title returns nothing", async ({ page }) => {
    // issue #253 第2形態: title === titleJa の記事でも、タイトル全文クエリは
    // Pagefind の CJK トークナイズ都合で retrieval 自体が 0 件になり得る
    // (実測: 全文 0 件 / 語句の窓なら同記事が候補入り)。緩和クエリ
    // (web/src/lib/search-relaxation.ts) で追加取得し、exact 判定は従来どおり
    // 全文 query で行うことを固定する。
    const PASTED_TITLE = "AIにUnityプロジェクトを毎回探索させたくないので、アセット参照MCPを作った検証記事";
    await page.goto("/");
    await expectPagefindReady(page);
    await page.evaluate((pasted) => {
      const pagefind = (window as any).__pagefind;
      const today = new Date().toISOString().slice(0, 10);
      (window as any).__searchCalls = [];
      pagefind.search = async (q: string | null) => {
        (window as any).__searchCalls.push(q);
        // 全文はトークナイズ都合で 0 件、接頭辞 (12 字) なら候補が返る想定を模す。
        if (q !== pasted.slice(0, 12)) return { results: [] };
        return {
          results: [
            {
              data: async () => ({
                url: "/e/prefix-fallback/",
                meta: {
                  title: pasted,
                  titleJa: pasted,
                  titleEn: "Built an asset-reference MCP verification article",
                  summaryJa: "アセット参照の検証記事です。",
                  summaryEn: "A verification article for asset references.",
                },
                excerpt: "A verification article.",
                filters: {
                  authority: ["community"],
                  importance: ["2"],
                  publishedDay: [today],
                },
              }),
            },
          ],
        };
      };
    }, PASTED_TITLE);

    const opener = page.locator("button[data-search-trigger]:visible").first();
    await opener.click();
    await page.locator("#pagefind-search-input").fill(PASTED_TITLE);

    const hits = page.locator('.search-hit:not([data-result-kind="cold-archive"])');
    await expect(hits).toHaveCount(1);
    await expect(hits.first().locator(".search-hit-match")).toHaveAttribute(
      "data-match-scope",
      "title",
    );
    // 全文 → 緩和クエリの順で呼ばれる (短い query では発火しない)。先頭窓は
    // 従来の接頭辞と同じで、後続は語句単位の窓。
    const calls = await page.evaluate(() => (window as any).__searchCalls);
    const relaxed = relaxedCjkSearchQueries(PASTED_TITLE);
    expect(relaxed.length).toBeGreaterThan(0);
    expect(relaxed[0]).toBe([...PASTED_TITLE].slice(0, 12).join(""));
    expect(calls).toEqual([PASTED_TITLE, ...relaxed]);
    expect(calls.length).toBeLessThanOrEqual(1 + RELAXED_QUERY_LIMIT);
  });

  test("ad slots reveal only on the production host, with exactly one push", async ({
    page,
    baseURL,
  }) => {
    // slot ID 未設定の間は AdSlot が何も描画しないため、実マークアップと同形の
    // slot を注入して revealAdSlots のゲートを検証する。ID を設定した瞬間に
    // 本番で効く唯一の分岐なので、pure predicate ではなくここを固定する。
    // 2026-08-09 以降、同意は表示条件ではない (ADVERTISING_REQUIRES_CONSENT=false)。
    // 残る唯一のゲートは本番ドメイン判定で、preview では絶対に出さない。
    await page.route("**/pagead2.googlesyndication.com/**", (route) => route.abort());
    await routeProductionHostToPreview(page, baseURL!);
    await page.addInitScript(() => {
      window.localStorage.clear();
      (window as unknown as { __adPushes?: unknown[] }).__adPushes = [];
      const queue: unknown[] = [];
      Object.defineProperty(window, "adsbygoogle", {
        configurable: true,
        get: () => queue,
        set: () => {},
      });
      const origPush = queue.push.bind(queue);
      queue.push = (...args: unknown[]) => {
        (window as unknown as { __adPushes: unknown[] }).__adPushes.push(args);
        return origPush(...args);
      };
    });

    // slot を注入してから storage イベントで再同期させる。パース順に依存せず
    // revealAdSlots を確実に 1 度だけ通せる (本番では slot はサーバ描画済み)。
    const injectAndSync = async () => {
      await page.evaluate(() => {
        const main = document.querySelector("main");
        if (!main) throw new Error("main element is required for the probe");
        const slot = document.createElement("div");
        slot.className = "ad-slot";
        slot.dataset.adPlacement = "test-probe";
        slot.hidden = true;
        slot.setAttribute("inert", "");
        slot.dataset.adPending = "true";
        const ins = document.createElement("ins");
        ins.className = "adsbygoogle";
        slot.append(ins);
        main.append(slot);
        window.dispatchEvent(new StorageEvent("storage", { key: null }));
      });
    };

    const probe = async () =>
      page.evaluate(() => ({
        count: document.querySelectorAll(".ad-slot").length,
        hidden: (document.querySelector(".ad-slot") as HTMLElement).hidden,
        pending: document.querySelector(".ad-slot[data-ad-pending]") !== null,
        pushes: (window as unknown as { __adPushes: unknown[] }).__adPushes.length,
        scriptLoaded: document.querySelector('script[data-consent="advertising"]') !== null,
      }));

    // preview host: 本番ではないので出さない。
    await page.goto("/");
    await injectAndSync();
    const preview = await probe();
    expect(preview.count, "probe slot is present on preview").toBe(1);
    expect(preview.hidden, "preview host keeps the slot hidden").toBe(true);
    expect(preview.pushes, "preview host pushes nothing").toBe(0);
    expect(preview.scriptLoaded, "preview host loads no AdSense script").toBe(false);

    // 本番 host: 同意を求めず表示し、push はちょうど 1 回。
    await page.goto(`${PRODUCTION_ORIGIN}/`);
    await injectAndSync();
    const production = await probe();
    expect(production.count, "probe slot is present on production").toBe(1);
    expect(production.hidden, "production reveals the slot").toBe(false);
    expect(production.pending, "production clears the pending marker").toBe(false);
    expect(production.pushes, "production pushes exactly once").toBe(1);
    await page.unrouteAll({ behavior: "ignoreErrors" });
  });

  test("Spotlight summary stays above the mobile tabbar", async ({ page }) => {
    // 同意 prompt 前提の geometry テストを skip したため、まだ有効な
    // ファーストビュー契約だけを独立して固定する。Spotlight のタイトル clamp を
    // 3 行に留めている根拠がこの契約で、4 行にすると要約が tabbar の下へ落ちる。
    for (const width of [375, 390]) {
      await page.setViewportSize({ width, height: 844 });
      await page.goto("/");
      const geometry = await page.evaluate(() => {
        const summary = document.querySelector<HTMLElement>(".featured-sum.i18n-ja");
        const tabbar = document.querySelector<HTMLElement>(".mobile-tabbar");
        if (!summary || !tabbar) return null;
        return {
          summaryBottom: summary.getBoundingClientRect().bottom,
          tabbarTop: tabbar.getBoundingClientRect().top,
        };
      });
      // 要素が無い場合は null を返して落とす (空振り防止)。
      expect(geometry, `${width}px exposes the Spotlight summary and tabbar`).not.toBeNull();
      expect(
        geometry!.summaryBottom,
        `${width}px keeps the complete Spotlight summary above the tabbar`,
      ).toBeLessThanOrEqual(geometry!.tabbarTop);
    }
  });

  test("mobile article titles are not clipped mid-title", async ({ page }) => {
    // Fixed line counts only fit the titles that exist when the test is written.
    // Inject a stable long Japanese title so future feed growth cannot silently
    // reintroduce clipping behind a larger clamp.
    // 判定は「clamp 値」ではなく実際の見切れ (scrollHeight > clientHeight) で
    // 行い、フォントや文字数が変わっても意味が保たれるようにする。
    // Spotlight (article.featured) はここに含めない。375px では「タイトル全文」と
    // 「Spotlight 要約を tabbar の上に収める」(下の Privacy prompt テストが固定する
    // ファーストビュー契約) が両立しないため、hero は 3 行 clamp を上限として
    // ファーストビュー契約を優先する。Timeline カードは単一列で下方向へ伸ばせるので
    // 全文表示にできる。
    const stressTitle = "Claude Codeのステータスラインを設定し、複数プロジェクトの実行状態、利用中モデル、作業ディレクトリ、コンテキスト残量、エラー通知、次に取るべき操作までをモバイルでも省略せず確認できるようにする実践ガイド";

    for (const width of [390, 375, 360]) {
      await page.setViewportSize({ width, height: 844 });
      await page.goto("/");
      const stressTarget = page.locator(".card h3.title > a:visible").first();
      await expect(stressTarget).toBeVisible();
      await stressTarget.evaluate((element, title) => {
        element.textContent = title;
      }, stressTitle);
      await page.evaluate(() =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
        )
      );

      const titleMetrics = await page.locator(".card h3.title > a:visible").evaluateAll((elements) =>
        elements.map((element) => {
          const el = element as HTMLElement;
          const rect = el.getBoundingClientRect();
          const style = getComputedStyle(el);
          return {
            text: (el.textContent ?? "").trim(),
            clientHeight: el.clientHeight,
            scrollHeight: el.scrollHeight,
            clientWidth: el.clientWidth,
            scrollWidth: el.scrollWidth,
            targetHeight: rect.height,
            overflow: style.overflow,
            lineClamp: style.webkitLineClamp,
          };
        })
      );
      const clipped = titleMetrics
        .filter((metric) => metric.scrollHeight - metric.clientHeight > 1)
        .map((metric) =>
          `"${metric.text.slice(0, 24)}" ${metric.scrollHeight}px in ${metric.clientHeight}px`
        );
      expect(clipped, `${width}px Timeline titles are fully visible`).toEqual([]);

      const stressed = titleMetrics.find((metric) => metric.text === stressTitle);
      expect(stressed, `${width}px renders the deterministic stress title`).toBeDefined();
      expect(stressed!.scrollWidth, `${width}px stress title does not overflow horizontally`)
        .toBeLessThanOrEqual(stressed!.clientWidth + 1);
      expect(stressed!.targetHeight, `${width}px title link preserves its touch target`)
        .toBeGreaterThanOrEqual(44);
      expect(stressed!.overflow, `${width}px Timeline title overflow stays visible`).toBe("visible");
      expect(stressed!.lineClamp, `${width}px Timeline title has no fixed line clamp`).toBe("none");
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
        `${width}px page has no horizontal overflow`,
      ).toBe(true);
    }

    // Spotlight と Top 3 は first-view density を守る既存 clamp を維持する。
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/");
    const fixedClampContracts = await page.evaluate(() => {
      const hero = document.querySelector<HTMLElement>("article.featured .featured-title > a");
      const topRank = document.querySelector<HTMLElement>(".top-rank-item .rank-title");
      return {
        hero: hero ? getComputedStyle(hero).webkitLineClamp : null,
        topRank: topRank ? getComputedStyle(topRank).webkitLineClamp : null,
      };
    });
    expect(Number(fixedClampContracts.hero), "Spotlight title keeps at least 3 lines")
      .toBeGreaterThanOrEqual(3);
    // Since 2026-12-15 the Top 3 are large picture cards whose titles were
    // enlarged on request so they are no longer cut short: up to 4 lines from
    // 721px and 3 on phones (hybrid.css). 3 is the phone budget — the cards
    // keep one shared height, and the first-view contract above still holds.
    expect(Number(fixedClampContracts.topRank), "Top 3 title keeps its three-line phone clamp")
      .toBe(3);
  });


  test("built detail pages expose titleRaw for entries whose raw title diverged", async ({ page, request }) => {
    // mocked テストは Portal 側の比較層しか守れない。ここでは実ビルドの HTML が
    // data-pagefind-meta="titleRaw" を実際に出力していることを、live ID を pin
    // せずデータから導出した対象で検証する (live-index-cap-eviction の教訓)。
    const raw = JSON.parse(readFileSync("data/index.json", "utf8")) as {
      entries: Array<{
        id: string;
        title?: string;
        titleJa?: string;
        titleEn?: string;
        archiveTier?: string;
      }>;
    };
    const divergent = raw.entries.find(
      (entry) =>
        entry.archiveTier !== "cold"
        && entry.archiveTier !== "dropped"
        && isBuiltDetailEntry(entry as never)
        && !!entry.title
        && entry.title !== entry.titleJa
        && entry.title !== entry.titleEn,
    );
    // 全 entry の訳が原題一致になる corpus では検証対象が存在しない (有効な状態)。
    if (!divergent) return;

    const response = await request.get(`/e/${divergent.id}/`);
    expect(response.status()).toBe(200);
    const html = await response.text();
    expect(html).toContain('data-pagefind-meta="titleRaw"');
  });

  test("pagefind groups recent exact articles ahead of older authority matches", async ({ page }) => {
    await page.goto("/");
    await expectPagefindReady(page);
    await page.evaluate(() => {
      const pagefind = (window as any).__pagefind;
      const result = (
        id: string,
        authority: string,
        importance: string,
        ageDays: number,
      ) => ({
        data: async () => ({
          url: `/e/${id}/`,
          meta: {
            titleEn: `Copilot ${id}`,
            summaryEn: `Copilot ${id} explains the current engineering update.`,
          },
          filters: {
            authority: [authority],
            importance: [importance],
            publishedDay: [new Date(Date.now() - ageDays * 86400000).toISOString().slice(0, 10)],
          },
        }),
      });
      pagefind.search = async () => ({
        results: [
          result("official-archive", "official", "3", 45),
          result("community-current", "community", "2", 2),
        ],
      });
    });

    await page.locator("button[data-search-trigger]:visible").first().click();
    await page.locator("#pagefind-search-input").fill("Copilot");
    const hits = page.locator(
      '.search-hit:not([data-result-kind="cold-archive"])',
    );
    await expect(hits.first()).toHaveAttribute("href", "/c/copilot/");
    const pagefindArticles = page.locator(
      '.search-hit[data-result-kind="article"]',
    );
    await expect(pagefindArticles).toHaveCount(2);
    await expect(pagefindArticles.nth(0)).toHaveAttribute("href", "/e/community-current/");
    await expect(pagefindArticles.nth(1)).toHaveAttribute("href", "/e/official-archive/");
  });

  test("pagefind scans a bounded candidate window before applying recency ranking", async ({ page }) => {
    await page.goto("/");
    await expectPagefindReady(page);
    await page.evaluate(() => {
      const pagefind = (window as any).__pagefind;
      (window as any).__tailCandidateHydrations = 0;
      const result = (
        url: string,
        title: string,
        publishedDay: string,
        exact = true,
      ) => ({
        data: async () => ({
          url,
          meta: {
            title,
            titleEn: title,
            summaryEn: exact
              ? `${title} explains usage metrics for engineering teams.`
              : "A nearby Pagefind candidate without the requested phrase.",
          },
          excerpt: exact
            ? `${title} explains usage metrics for engineering teams.`
            : "A nearby Pagefind candidate without the requested phrase.",
          filters: {
            authority: ["official"],
            importance: ["2"],
            publishedDay: [publishedDay],
          },
        }),
      });
      pagefind.search = async () => ({
        results: [
          ...Array.from({ length: 12 }, (_, index) =>
            result(
              `/e/usage-metrics-archive-${index}/`,
              `Usage metrics archive ${index}`,
              `2026-06-${String(index + 1).padStart(2, "0")}`,
            )),
          ...Array.from({ length: 77 }, (_, index) =>
            result(
              `/t/nearby-${index}/`,
              `Nearby developer tooling ${index}`,
              "2026-07-01",
              false,
            )),
          result(
            "/e/usage-metrics-current/",
            "Usage metrics current release",
            "2026-07-20",
          ),
          ...Array.from({ length: 2 }, (_, index) => ({
            data: async () => {
              (window as any).__tailCandidateHydrations += 1;
              return {
                url: `/t/tail-${index}/`,
                meta: { title: `Tail candidate ${index}` },
                excerpt: "A candidate after the bounded search window.",
                filters: {},
              };
            },
          })),
        ],
      });
    });

    await page.locator("button[data-search-trigger]:visible").first().click();
    await page.locator("#pagefind-search-input").fill("usage metrics");
    await expect(page.locator(".search-hit").first()).toHaveAttribute(
      "href",
      "/e/usage-metrics-current/",
    );
    await expect
      .poll(() => page.evaluate(() => (window as any).__tailCandidateHydrations))
      .toBe(0);
  });

  test("pagefind progressively resolves exact articles beyond the first result batch", async ({ page }) => {
    await page.goto("/");
    await expectPagefindReady(page);
    await page.evaluate(() => {
      const pagefind = (window as any).__pagefind;
      const approximate = Array.from({ length: 35 }, (_, index) => ({
        data: async () => ({
          url: `/t/unrelated-${index}/`,
          meta: { title: `Developer tools ${index}` },
          excerpt: "A nearby Pagefind match without the exact query.",
          filters: {},
        }),
      }));
      pagefind.search = async () => ({
        results: [
          ...approximate,
          {
            data: async () => ({
              url: "/e/exact-release/",
              meta: {
                title: "Exact release reference",
                titleEn: "Exact release reference",
                summaryEn: "Exact release reference with stable provenance.",
              },
              excerpt: "Exact release reference with stable provenance.",
              filters: {
                authority: ["official"],
                importance: ["3"],
                publishedDay: ["2026-07-20"],
              },
            }),
          },
        ],
      });
    });

    await page.locator("button[data-search-trigger]:visible").first().click();
    await page.locator("#pagefind-search-input").fill("release");
    await expect(page.locator(".search-hit-title > span[lang='en']")).toHaveText([
      "Exact release reference",
    ]);
  });

  test("search route restores and synchronizes its shareable query", async ({ page }) => {
    const noSlashResponse = await page.goto("/search?q=Copilot");
    expect(noSlashResponse?.status()).toBe(200);
    await expect(page.locator("#search-page-heading")).toHaveText(/Search/);
    const guide = page.locator("[data-search-page-guide]");
    await expect(guide).toBeHidden();
    const form = page.locator('header form.search[role="search"]');
    const input = form.locator('input[type="search"][name="q"]');
    await expect(form).toHaveAttribute("action", "/search/");
    await expect(form).toHaveAttribute("method", "get");
    await expect(input).toHaveValue("Copilot", { timeout: 10_000 });
    await expect(form).toHaveClass(/is-open/);
    await expect(page.locator("#pagefind-results")).toBeVisible({ timeout: 10_000 });
    await expect
      .poll(() => page.locator("#pagefind-results .search-hit").count(), { timeout: 15_000 })
      .toBeGreaterThan(0);
    const noSlashResults = await page.locator("#pagefind-results .search-hit").evaluateAll((hits) =>
      hits.map((hit) => hit.getAttribute("href")).filter((href): href is string => Boolean(href)),
    );
    expect(noSlashResults.length).toBeGreaterThan(0);

    const slashResponse = await page.goto("/search/?q=Copilot");
    expect(slashResponse?.status()).toBe(200);
    await expect(input).toHaveValue("Copilot", { timeout: 10_000 });
    await expect(guide).toBeHidden();
    await expect(page.locator("#pagefind-results")).toBeVisible({ timeout: 10_000 });
    await expect
      .poll(() => page.locator("#pagefind-results .search-hit").count(), { timeout: 15_000 })
      .toBeGreaterThan(0);
    const slashResults = await page.locator("#pagefind-results .search-hit").evaluateAll((hits) =>
      hits.map((hit) => hit.getAttribute("href")).filter((href): href is string => Boolean(href)),
    );
    expect(slashResults).toEqual(noSlashResults);

    await input.fill("Claude");
    await expect(page).toHaveURL(/\/search\/\?q=Claude$/);
    await expect(guide).toBeHidden();
    await input.fill("");
    await expect(page).toHaveURL(/\/search\/?$/);
    await expect(guide).toBeVisible();
    await input.fill("Claude");
    await page.reload();
    await expect(input).toHaveValue("Claude", { timeout: 10_000 });
    await expect(form).toHaveClass(/is-open/);
  });

  test("search recovers an actual cold article through its archive month anchor", async ({
    page,
  }) => {
    test.setTimeout(60_000);
    const payload = parseColdArchiveSearchPayload(JSON.parse(
      readFileSync("web/dist/cold-archive-search.json", "utf8"),
    ));
    const coldTagCounts = new Map<string, number>();
    for (const entry of payload.entries) {
      for (const tag of new Set(entry.tags.map(normalizeTagKey))) {
        coldTagCounts.set(tag, (coldTagCounts.get(tag) ?? 0) + 1);
      }
    }
    const liveIds = new Set(
      (JSON.parse(readFileSync("data/index.json", "utf8")) as {
        entries: Array<{ id: string }>;
      }).entries.map((entry) => entry.id),
    );
    const archiveRows = (JSON.parse(readFileSync("data/archive/_index.json", "utf8")) as {
      months: string[];
    }).months.flatMap((month) =>
      (JSON.parse(readFileSync(`data/archive/${month}.json`, "utf8")) as {
        entries: Array<{ id: string; url: string; archiveTier?: string }>;
      }).entries);
    const coldRows = new Map(
      archiveRows
        .filter((entry) => entry.archiveTier === "cold")
        .map((entry) => [coldArchiveAnchorId(entry.url), entry]),
    );
    // The listing gate covers this index too: every cold article with a summary
    // and a body is searchable, and no other cold article is.
    expect(payload.entries.map((entry) => entry.anchorId).sort()).toEqual(
      [...coldRows]
        .filter(([, entry]) => isListedEntry(entry as never))
        .map(([anchorId]) => anchorId)
        .sort(),
    );

    // Premise: bodies are kept for live articles, so the searchable cold articles
    // can all be live ones, which have a page in the site. One outside the live
    // index has none and links to its source; it is preferred when there is one.
    const isRouted = (anchorId: string) => liveIds.has(coldRows.get(anchorId)!.id);
    const englishOnly = payload.entries.filter(
      (entry) => !entry.titleJa && entry.titleEn.length >= 12 && entry.tags.length > 0,
    );
    const record = requirePresent(
      englishOnly.find((entry) => !isRouted(entry.anchorId)) ?? englishOnly[0],
      "built cold archive search index has an English-only title fixture",
    );
    const tagFixture = requirePresent(
      payload.entries
        .flatMap((entry) =>
          entry.tags.map((tag) => ({ entry, tag })),
        )
        .find(
          ({ entry, tag }) =>
            coldTagCounts.get(normalizeTagKey(tag)) === 1
            && !normalizeTagKey(`${entry.titleJa} ${entry.titleEn}`)
              .includes(normalizeTagKey(tag)),
        ),
      "built cold archive search index has a unique tag fixture",
    );

    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/");
    await expectPagefindReady(page);
    await page.evaluate(() => {
      const pagefind = (window as any).__pagefind;
      pagefind.search = async () => {
        throw new Error("synthetic Pagefind outage");
      };
    });
    await page.locator("button[data-search-trigger]:visible").first().click();
    const input = page.locator("#pagefind-search-input");
    await input.fill(record.titleEn);
    await expect(input).toBeFocused();

    const coldHit = page.locator(
      `.search-hit[data-result-kind="cold-archive"][href="${record.href}"]`,
    );
    await expect(coldHit).toBeVisible({ timeout: 10_000 });
    await expect(coldHit).toHaveAttribute("data-match-scope", "title");
    await expect(coldHit.locator(".search-hit-type")).toHaveText("ARCHIVE");
    await expect(coldHit.locator(".search-hit-authority")).toHaveCount(1);
    await expect(coldHit.locator(".search-hit-meta")).toContainText("Archive");
    await expect(
      coldHit.locator(".search-hit-title .search-hit-fallback .i18n-ja"),
    ).toHaveText("原文 EN");
    await expect(
      coldHit.locator(".search-hit-title > span[lang='en']"),
    ).toContainText(record.titleEn);
    const geometry = await coldHit.evaluate((hit) => {
      const rect = hit.getBoundingClientRect();
      const center = document.elementFromPoint(
        rect.left + rect.width / 2,
        rect.top + Math.min(rect.height / 2, 22),
      );
      return {
        width: rect.width,
        height: rect.height,
        left: rect.left,
        right: rect.right,
        ownsCenter: center instanceof Node && hit.contains(center),
        noPageOverflow:
          document.documentElement.scrollWidth <= window.innerWidth,
      };
    });
    expect(geometry.height).toBeGreaterThanOrEqual(44);
    expect(geometry.left).toBeGreaterThanOrEqual(0);
    expect(geometry.right).toBeLessThanOrEqual(390);
    expect(geometry.ownsCenter).toBe(true);
    expect(geometry.noPageOverflow).toBe(true);

    await input.fill(tagFixture.tag);
    const tagHit = page.locator(
      `.search-hit[data-result-kind="cold-archive"][href="${tagFixture.entry.href}"]`,
    );
    await expect(tagHit).toBeVisible({ timeout: 10_000 });
    await expect(tagHit).toHaveAttribute("data-match-scope", "tag");

    await input.fill(record.titleEn);
    await page.locator('.lang-btn[data-lang="en"]').click();
    await expect(coldHit.locator(".search-hit-title")).toContainText(
      record.titleEn,
    );
    await expect(
      coldHit.locator(".search-hit-title .search-hit-fallback"),
    ).toHaveCount(0);
    await coldHit.click();

    await expect.poll(() => {
      const url = new URL(page.url());
      return {
        pathname: url.pathname,
        hash: url.hash,
      };
    }).toEqual({
      pathname: `/en/archive/${record.archiveMonth}/`,
      hash: `#${record.anchorId}`,
    });
    const target = page.locator(`#${record.anchorId}`);
    await expect(target).toBeVisible();
    await expect(target).toBeFocused();
    await expect(target).toHaveAttribute("data-archive-tier", "cold");
    await expect(target).toHaveAttribute(
      "data-archive-search-anchor",
      record.anchorId,
    );
    const recordRow = coldRows.get(record.anchorId)!;
    const destination = requirePresent(
      await target.locator("h3.title a").getAttribute("href"),
      "cold archive target has a destination",
    );
    if (isRouted(record.anchorId)) {
      await expect(target).toHaveAttribute("data-detail-destination", "internal");
      expect(destination).toMatch(new RegExp(`^(?:/en)?/e/${recordRow.id}/?$`));
    } else {
      await expect(target).toHaveAttribute("data-detail-destination", "source");
      expect(destination).toMatch(/^https?:\/\//);
    }
    const targetStyle = await target.evaluate((element) => {
      const style = getComputedStyle(element);
      const rect = element.getBoundingClientRect();
      const header = document.querySelector("header")?.getBoundingClientRect();
      return {
        outlineStyle: style.outlineStyle,
        boxShadow: style.boxShadow,
        top: rect.top,
        headerBottom: header?.bottom ?? 0,
      };
    });
    expect(targetStyle.outlineStyle).not.toBe("none");
    expect(targetStyle.boxShadow).not.toBe("none");
    expect(targetStyle.top).toBeGreaterThanOrEqual(
      targetStyle.headerBottom + 8,
    );
    const archiveOverflow = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      viewportWidth: window.innerWidth,
      offenders: Array.from(document.querySelectorAll<HTMLElement>("body *"))
        .map((element) => {
          const rect = element.getBoundingClientRect();
          return {
            selector: `${element.tagName.toLowerCase()}.${element.className}`,
            parent: `${element.parentElement?.tagName.toLowerCase() ?? ""}.${element.parentElement?.className ?? ""}`,
            grandparent: `${element.parentElement?.parentElement?.tagName.toLowerCase() ?? ""}.${element.parentElement?.parentElement?.className ?? ""}`,
            left: rect.left,
            right: rect.right,
          };
        })
        .filter(({ left, right }) => left < -0.5 || right > window.innerWidth + 0.5)
        .slice(0, 10),
    }));
    expect(
      archiveOverflow,
      "the focused cold archive target must not create horizontal overflow",
    ).toEqual({
      scrollWidth: archiveOverflow.viewportWidth,
      viewportWidth: archiveOverflow.viewportWidth,
      offenders: [],
    });

    const recordDetail = await page.goto(`/e/${recordRow.id}/`);
    expect(recordDetail?.status()).toBe(isRouted(record.anchorId) ? 200 : 404);

    // Searchable or not, a cold article outside the live index has no page.
    const warmIds = new Set(
      archiveRows.filter((entry) => entry.archiveTier === "warm").map((entry) => entry.id),
    );
    const archiveOnly = requirePresent(
      [...coldRows.values()].find((entry) => !liveIds.has(entry.id) && !warmIds.has(entry.id)),
      "the archive has a cold article outside the live index",
    );
    const coldDetail = await page.goto(`/e/${archiveOnly.id}/`);
    expect(coldDetail?.status()).toBe(404);
  });

  test("cold tag matches disable the addressable singleton fast path", async ({
    page,
  }) => {
    test.setTimeout(60_000);
    await page.goto("/");
    const coldPayload = parseColdArchiveSearchPayload(JSON.parse(
      readFileSync("web/dist/cold-archive-search.json", "utf8"),
    ));
    const tagRecovery = JSON.parse(
      readFileSync("web/dist/tag-recovery.json", "utf8"),
    ) as Record<string, string>;
    const fixture = requirePresent(
      coldPayload.entries
        .flatMap((entry) =>
          entry.tags.map((tag) => ({
            entry,
            tag: normalizeTagKey(tag),
          })),
        )
        .find(({ entry, tag }) => {
          if (!tagRecovery[tag]) return false;
          // matchScope (Portal.astro) ranks a title match ABOVE a tag match,
          // so a tag that also appears in the entry's title renders as
          // data-match-scope="title" and cannot exercise the tag path this
          // test is about. Pick a tag-only match.
          const titles = `${entry.titleJa ?? ""} ${entry.titleEn ?? ""}`.toLowerCase();
          return !titles.includes(tag.toLowerCase());
        }),
      "actual cold corpus overlaps an addressable singleton tag absent from its title",
    );

    await page.goto(
      `/search/?q=${encodeURIComponent(fixture.tag)}`
      + `&tag=${encodeURIComponent(fixture.tag)}`
      + `&entry=${tagRecovery[fixture.tag]}`,
    );
    const coldHit = page.locator(
      `.search-hit[data-result-kind="cold-archive"][href="${fixture.entry.href}"]`,
    );
    await expect(coldHit).toBeVisible({ timeout: 15_000 });
    await expect(coldHit).toHaveAttribute("data-match-scope", "tag");
    await expect(page.locator(".search-results-heading")).not.toContainText(
      /唯一の記事|only article/i,
    );
  });

  test("cold index failure leaves Pagefind results usable", async ({ page }) => {
    await page.route("**/cold-archive-search.json*", (route) => route.abort());
    await page.goto("/");
    await expectPagefindReady(page);
    await page.evaluate(() => {
      const pagefind = (window as any).__pagefind;
      pagefind.search = async () => ({
        results: [{
          data: async () => ({
            url: "/e/pagefind-survives/",
            meta: {
              titleEn: "Pagefind survives archive index failure",
              summaryEn: "The primary search index remains available.",
            },
            filters: {
              authority: ["official"],
              importance: ["2"],
              publishedDay: ["2026-07-20"],
            },
          }),
        }],
      });
    });

    await page.locator("button[data-search-trigger]:visible").first().click();
    await page.locator("#pagefind-search-input").fill("Pagefind survives");
    const hit = page.locator(
      '.search-hit[data-result-kind="article"][href="/e/pagefind-survives/"]',
    );
    await expect(hit).toBeVisible({ timeout: 10_000 });
    await expect(page.locator(".search-empty")).toHaveCount(0);
  });

  test("slow cold lookup starts tag Pagefind without waiting for the auxiliary index", async ({
    page,
  }) => {
    const coldPayload = parseColdArchiveSearchPayload(JSON.parse(
      readFileSync("web/dist/cold-archive-search.json", "utf8"),
    ));
    const tagRecovery = JSON.parse(
      readFileSync("web/dist/tag-recovery.json", "utf8"),
    ) as Record<string, string>;
    const overlappingTag = requirePresent(
      coldPayload.entries
        .flatMap((entry) => entry.tags.map(normalizeTagKey))
        .find((tag) => Boolean(tagRecovery[tag])),
      "actual cold corpus overlaps an addressable singleton tag",
    );
    await page.route("**/cold-archive-search.json*", async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 1500));
      await route.continue();
    });
    await page.goto("/");
    await expectPagefindReady(page);
    await page.evaluate(() => {
      const pagefind = (window as any).__pagefind;
      (window as any).__pagefindStartedAt = 0;
      pagefind.search = async () => {
        (window as any).__pagefindStartedAt = performance.now();
        return {
          results: [{
            data: async () => ({
              url: "/e/concurrent-pagefind/",
              meta: {
                titleEn: "Concurrent Pagefind result",
                summaryEn: "Primary search starts while archive recovery loads.",
              },
              filters: {
                authority: ["official"],
                importance: ["2"],
                publishedDay: ["2026-07-20"],
              },
            }),
          }],
        };
      };
    });

    await page.evaluate(({ tag, entry }) => {
      const next = new URL(window.location.href);
      next.pathname = "/search/";
      next.searchParams.set("q", tag);
      next.searchParams.set("tag", tag);
      next.searchParams.set("entry", entry);
      window.history.replaceState(window.history.state, "", next);
    }, { tag: overlappingTag, entry: tagRecovery[overlappingTag] });
    await page.locator("button[data-search-trigger]:visible").first().click();
    const startedBeforeInput = await page.evaluate(() => performance.now());
    await page.locator("#pagefind-search-input").fill(overlappingTag);
    await expect.poll(
      () => page.evaluate(() => (window as any).__pagefindStartedAt),
      { timeout: 750 },
    ).toBeGreaterThan(startedBeforeInput);
    await expect(
      page.locator('.search-hit[href="/e/concurrent-pagefind/"]'),
    ).toBeVisible({ timeout: 750 });
  });

  test("cold matches do not satisfy the Pagefind candidate scan threshold", async ({
    page,
  }) => {
    await page.goto("/");
    await expectPagefindReady(page);
    await page.evaluate(() => {
      const pagefind = (window as any).__pagefind;
      const approximate = Array.from({ length: 119 }, (_, index) => ({
        data: async () => ({
          url: `/t/cold-threshold-nearby-${index}/`,
          meta: { title: `Nearby developer reference ${index}` },
          excerpt: "A nearby Pagefind candidate without the requested term.",
          filters: {},
        }),
      }));
      pagefind.search = async () => ({
        results: [
          ...approximate,
          {
            data: async () => ({
              url: "/e/agent-after-cold-threshold/",
              meta: {
                titleEn: "Agent result after the cold threshold",
                summaryEn: "The primary index continues beyond cold matches.",
              },
              filters: {
                authority: ["official"],
                importance: ["3"],
                publishedDay: ["2026-07-20"],
              },
            }),
          },
        ],
      });
    });

    await page.locator("button[data-search-trigger]:visible").first().click();
    await page.locator("#pagefind-search-input").fill("agent");
    await expect(
      page.locator('.search-hit[href="/e/agent-after-cold-threshold/"]'),
    ).toBeVisible({ timeout: 10_000 });
  });

  test("search preserves typing that happens while Pagefind is loading", async ({ page }) => {
    await page.route("**/pagefind/pagefind.js", async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 800));
      await route.continue();
    });
    await page.goto("/search/?q=MCP");
    const input = page.locator("#pagefind-search-input");
    await expect(input).toHaveValue("MCP");
    await input.fill("Copilot");
    await expect(page).toHaveURL(/\/search\/\?q=Copilot$/);
    await expectPagefindReady(page);
    await expect(input).toHaveValue("Copilot");
  });

  test("pagefind prioritizes category intent and hides internal category slugs", async ({ page }) => {
    await page.goto("/");
    await expectPagefindReady(page);
    await page.evaluate(() => {
      const pagefind = (window as any).__pagefind;
      const result = (
        url: string,
        title: string,
        source: string,
        category: string,
      ) => ({
        data: async () => ({
          url,
          meta: url.startsWith("/e/")
            ? { title, titleEn: title, summaryEn: `${title} gives a practical category overview.` }
            : { title },
          excerpt: `${title} gives a practical category overview.`,
          filters: {
            source: [source],
            category: [category],
            authority: ["official"],
            publishedDay: ["2026-07-20"],
          },
        }),
      });
      pagefind.search = async (query: string) => ({
        results: query === "benchmark"
          ? [
              result("/e/benchmark-article/", "Benchmark evaluation guide", "Lab", "research"),
              result("/c/research/", "Papers and Benchmarks", "", "research"),
            ]
          : [
              result("/e/local-model-article/", "Run a local model", "Ollama", "local-llm"),
              result("/c/local-llm/", "Local Models", "", "local-llm"),
            ],
      });
    });

    await page.locator("button[data-search-trigger]:visible").first().click();
    const input = page.locator("#pagefind-search-input");
    await input.fill("local model");
    const hits = page.locator(
      '.search-hit:not([data-result-kind="cold-archive"])',
    );
    await expect(hits).toHaveCount(2);
    await expect(hits.first()).toHaveAttribute("href", "/c/local-llm/");
    await expect(hits.nth(1).locator(".search-hit-meta")).toContainText("Local Models");
    await expect(hits.nth(1).locator(".search-hit-meta")).not.toContainText("local-llm");

    await input.fill("benchmark");
    await expect(hits).toHaveCount(2);
    await expect(hits.first()).toHaveAttribute("href", "/c/research/");
    await expect(hits.nth(1).locator(".search-hit-meta")).toContainText("Papers/Benchmarks");
    await expect(hits.nth(1).locator(".search-hit-meta")).not.toContainText("research");
  });

  test("pagefind renders validated active-language summaries and reader-facing metadata", async ({ page }) => {
    await page.goto("/");
    await expectPagefindReady(page);
    await page.evaluate(() => {
      const pagefind = (window as any).__pagefind;
      pagefind.search = async (query: string) => ({
        results: query.toLowerCase().includes("status")
          ? [{
              data: async () => ({
                url: "/status/",
                meta: { title: "Status dashboard" },
                excerpt: "Status dashboard for collection operations.",
                filters: {},
              }),
            }]
          : query.toLowerCase().includes("unknown metadata")
            ? [{
                data: async () => ({
                  url: "/e/unknown-reader-labels/",
                  meta: {
                    titleEn: "Unknown metadata reference",
                    summaryEn: "Unknown metadata remains readable without exposing internal identifiers.",
                  },
                  excerpt: "RAW_UNKNOWN_EXCERPT",
                  filters: {
                    source: ["internal-source-slug"],
                    category: ["internal-category-slug"],
                  },
                }),
              }]
            : [
                {
                  data: async () => ({
                    url: "/e/raw-excerpt-only/",
                    meta: {
                      titleEn: "Nearby operations reference",
                      summaryEn: "Validated metadata does not contain the requested phrase.",
                    },
                    excerpt: "fallback agent appears only in this raw Pagefind excerpt",
                    filters: {},
                  }),
                },
                {
                  data: async () => ({
                    url: "/e/fallback-agent/",
                    meta: {
                      title: "Fallback agent reference",
                      titleEn: "Fallback agent reference",
                      summaryEn: "Fallback agent summary from validated English metadata.",
                    },
                    excerpt: "RAW_EXCERPT_SHOULD_NOT_RENDER",
                    filters: {
                      source: ["github-copilot"],
                      category: ["local-llm"],
                      authority: ["official"],
                      importance: ["3"],
                      publishedDay: ["2026-07-20"],
                    },
                  }),
                },
              ],
      });
    });

    await page.locator("button[data-search-trigger]:visible").first().click();
    const input = page.locator("#pagefind-search-input");
    await input.fill("fallback agent");
    const hit = page.locator(".search-hit").first();
    await expect(page.locator(".search-hit")).toHaveCount(1);
    await expect(hit.locator(".search-hit-title > span[lang='en']")).toHaveText("Fallback agent reference");
    await expect(hit.locator(".search-hit-title .search-hit-fallback .i18n-ja")).toHaveText("原文 EN");
    await expect(hit.locator(".search-hit-summary")).toHaveText(
      "Fallback agent summary from validated English metadata.",
    );
    await expect(hit.locator(".search-hit-summary")).toHaveAttribute("lang", "en");
    await expect(hit.locator(".search-hit-summary")).not.toContainText("RAW_EXCERPT");
    await expect(hit.locator(".search-hit-excerpt .search-hit-fallback .i18n-ja")).toHaveText("原文 EN");
    await expect(hit.locator(".search-hit-meta")).toContainText("GitHub Copilot Blog");
    await expect(hit.locator(".search-hit-meta")).toContainText("Local Models");
    await expect(hit.locator(".search-hit-meta")).not.toContainText(/github-copilot|local-llm/);
    const authority = hit.locator(".search-hit-authority");
    await expect(authority).toHaveAttribute("data-source-authority", "official");
    await expect(authority.locator(".i18n-ja")).toBeVisible();
    await expect(authority.locator(".i18n-ja")).toHaveText("公式");
    await expect(page.locator("#pagefind-results")).not.toContainText("Nearby operations reference");

    await page.locator('.lang-btn[data-lang="en"]').click();
    await expect(page.locator("html")).toHaveAttribute("data-lang", "en");
    await expect(hit.locator(".search-hit-summary")).toHaveText(
      "Fallback agent summary from validated English metadata.",
    );
    await expect(hit.locator(".search-hit-fallback")).toHaveCount(0);
    await expect(hit.locator(".search-hit-title [lang='en']")).toHaveText("Fallback agent reference");
    await expect(authority.locator(".i18n-en")).toBeVisible();
    await expect(authority.locator(".i18n-en")).toHaveText("Official");

    await input.fill("status");
    await expect(hit.locator(".search-hit-meta")).toContainText("Status page");
    await expect(hit.locator(".search-hit-meta")).not.toContainText("/status/");

    await input.fill("unknown metadata");
    await expect(hit.locator(".search-hit-title")).toHaveText("Unknown metadata reference");
    await expect(hit.locator(".search-hit-meta")).toHaveText("Article");
    await expect(hit.locator(".search-hit-meta")).not.toContainText(
      /internal-source-slug|internal-category-slug|unknown-reader-labels/,
    );
    await expect(hit.locator(".search-hit-summary")).not.toContainText("RAW_UNKNOWN_EXCERPT");
  });

  test("pagefind matches article source labels without exposing internal source ids", async ({ page }) => {
    await page.goto("/");
    await expectPagefindReady(page);
    await page.evaluate(() => {
      const pagefind = (window as any).__pagefind;
      pagefind.search = async () => ({
        results: [
          {
            data: async () => ({
              url: "/e/source-label-search/",
              meta: {
                titleEn: "Agent operations reference",
                summaryEn: "A practical guide to production agent operations.",
              },
              filters: {
                source: ["github-copilot"],
                category: ["agent-fw"],
                authority: ["official"],
              },
            }),
          },
          {
            data: async () => ({
              url: "/e/internal-source-search/",
              meta: {
                titleEn: "Unrelated operations reference",
                summaryEn: "A separate guide without the requested source.",
              },
              filters: {
                source: ["internal-source-slug"],
                category: ["internal-category-slug"],
              },
            }),
          },
        ],
      });
    });

    await page.locator("button[data-search-trigger]:visible").first().click();
    await page.locator("#pagefind-search-input").fill("GitHub Copilot Blog");
    const hit = page.locator(".search-hit");
    await expect(hit).toHaveCount(1);
    await expect(hit).toHaveAttribute("href", "/e/source-label-search/");
    await expect(hit.locator(".search-hit-meta")).toContainText("GitHub Copilot Blog");
    await expect(page.locator("#pagefind-results")).not.toContainText("github-copilot");
    await expect(page.locator("#pagefind-results")).not.toContainText("internal-source-slug");
  });

  test("pagefind keeps hydrated results when another candidate times out", async ({ page }) => {
    await page.goto("/");
    await expectPagefindReady(page);
    await page.evaluate(() => {
      const pagefind = (window as any).__pagefind;
      pagefind.search = async () => ({
        results: [
          { data: () => new Promise(() => {}) },
          {
            data: async () => ({
              url: "/e/resilient-search/",
              meta: {
                title: "Resilient search result",
                titleEn: "Resilient search result",
                summaryEn: "Resilient search keeps successfully hydrated candidates.",
              },
              excerpt: "RAW_TIMEOUT_EXCERPT",
              filters: { authority: ["official"], importance: ["2"] },
            }),
          },
        ],
      });
    });

    await page.locator("button[data-search-trigger]:visible").first().click();
    await page.locator("#pagefind-search-input").fill("resilient search");
    const hit = page.locator(".search-hit");
    await expect(hit).toHaveCount(1, { timeout: 4_000 });
    await expect(hit.locator(".search-hit-title")).toContainText("Resilient search result");
    await expect(hit.locator(".search-hit-summary")).toHaveText(
      "Resilient search keeps successfully hydrated candidates.",
    );
    await expect(page.locator("#pagefind-results")).not.toHaveAttribute("aria-busy");
  });

  test("pagefind exact-result filtering ignores Unicode diacritics", async ({ page }) => {
    test.setTimeout(45_000);
    await page.goto("/");
    await expectPagefindReady(page);
    await page.evaluate(() => {
      const pagefind = (window as any).__pagefind;
      pagefind.search = async () => ({
        results: [
          {
            data: async () => ({
              url: "/e/cafe-result/",
              meta: { titleEn: "Café agent patterns" },
              excerpt: "A result whose exact text contains a Unicode diacritic.",
            }),
          },
          {
            data: async () => ({
              url: "/e/unrelated-result/",
              meta: { titleEn: "Coffee agent patterns" },
              excerpt: "A fuzzy Pagefind result that must not pass exact filtering.",
            }),
          },
        ],
      });
    });

    await page.locator("button[data-search-trigger]:visible").first().click();
    await page.locator("#pagefind-search-input").fill("cafe");
    await expect(page.locator(".search-hit")).toHaveCount(1);
    await expect(page.locator(".search-hit-title > span[lang='en']")).toHaveText(
      "Café agent patterns",
    );
    await expect(page.getByText("Coffee agent patterns")).toHaveCount(0);
  });

  test("pagefind search zero state gives next actions", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/");

    await page.locator("button[data-search-trigger]:visible").first().click();
    await expect(page.locator("#pagefind-search-input")).toBeFocused();
    await page.locator("#pagefind-search-input").pressSequentially("zzzxqv987654nomatch");

    await expect(page.locator("#pagefind-results")).toBeVisible({ timeout: 10_000 });
    await expect(page.locator(".search-empty")).toContainText("No results", { timeout: 10_000 });
    await expect(page.locator(".search-empty")).toContainText("Try a shorter keyword");
    await expect(page.locator(".search-empty a", { hasText: "Browse categories" })).toBeVisible();
    await expect(page.locator(".search-empty a", { hasText: "Check sources" })).toBeVisible();
    await expect(page.locator(".search-empty a", { hasText: "Browse by month" })).toBeVisible();
    await expect(page.locator(".search-hit")).toHaveCount(0);
    const recoveryGeometry = await page.locator(".search-empty-actions").evaluate((actions) => {
      const links = Array.from(actions.querySelectorAll("a")).map((link) => {
        const rect = link.getBoundingClientRect();
        return { width: rect.width, height: rect.height, right: rect.right };
      });
      const actionsRect = actions.getBoundingClientRect();
      return {
        links,
        actionsRight: actionsRect.right,
        noPageOverflow: document.documentElement.scrollWidth <= window.innerWidth,
      };
    });
    expect(recoveryGeometry.noPageOverflow, "search recovery actions should not overflow the mobile page").toBe(true);
    for (const link of recoveryGeometry.links) {
      expect(link.height, "search recovery action should keep a 44px block target").toBeGreaterThanOrEqual(43.5);
      expect(link.right, "search recovery action should remain inside its action group").toBeLessThanOrEqual(
        recoveryGeometry.actionsRight + 1,
      );
    }
  });

  test("closing search invalidates a delayed Pagefind response", async ({ page }) => {
    await page.goto("/", { waitUntil: "domcontentloaded" });
    await expectPagefindReady(page);
    await page.evaluate(() => {
      const pagefind = (window as any).__pagefind;
      pagefind.search = () => new Promise((resolve) => {
        (window as any).__resolveDelayedPagefind = () => resolve({
          results: [{
            data: async () => ({
              url: "/e/delayed-result/",
              meta: { titleEn: "Delayed result must stay closed" },
              excerpt: "A deliberately delayed Pagefind result.",
            }),
          }],
        });
      });
    });

    await page.locator("button[data-search-trigger]:visible").first().click();
    const input = page.locator("#pagefind-search-input");
    const panel = page.locator("#pagefind-results");
    const search = page.locator("header .search");
    await input.fill("delayed");
    await expect(panel).toContainText("Searching for", { timeout: 5_000 });

    await input.press("Escape");
    await expect(search).not.toHaveClass(/is-open/);
    await expect(panel).toBeHidden();
    await expect(input).not.toBeFocused();

    await page.evaluate(() => (window as any).__resolveDelayedPagefind());
    await page.evaluate(() => new Promise<void>((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
    ));

    await expect(search).not.toHaveClass(/is-open/);
    await expect(panel).toBeHidden();
    await expect(panel).toBeEmpty();
    await expect(input).not.toBeFocused();
    await expect(page.getByText("Delayed result must stay closed")).toHaveCount(0);
  });

  test("mobile search close clears state and releases focus", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/");

    await page.locator(".mobile-tabbar").getByRole("button", { name: /Menu/ }).click();
    await page.locator("#site-menu").getByRole("button", { name: /Search/ }).click();

    const search = page.locator("header .search");
    const input = page.locator("#pagefind-search-input");
    const close = page.getByRole("button", { name: "Close search" });
    await expect(search).toHaveClass(/is-open/);
    await expect(input).toBeFocused();
    await expect(close).toBeVisible();

    const [searchBox, closeBox] = await Promise.all([search.boundingBox(), close.boundingBox()]);
    expect(searchBox).not.toBeNull();
    expect(closeBox).not.toBeNull();
    expect(searchBox!.height, "mobile search outer control should be at least 48px tall").toBeGreaterThanOrEqual(48);
    expect(closeBox!.width, "mobile close target should be at least 44px wide").toBeGreaterThanOrEqual(44);
    expect(closeBox!.height, "mobile close target should be at least 44px tall").toBeGreaterThanOrEqual(44);

    await input.fill("Copilot");
    await expect(page.locator("#pagefind-results")).toBeVisible();
    await close.click();
    await expect(input).toHaveValue("");
    await expect(input).not.toBeFocused();
    await expect(page.locator("#pagefind-results")).toBeHidden();
    await expect(search).not.toHaveClass(/is-open/);
    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth))
      .toBe(true);

    await page.setViewportSize({ width: 1280, height: 900 });
    await page.reload();
    const desktopSearch = page.locator("header .search");
    const desktopInput = page.locator("#pagefind-search-input");
    await desktopInput.focus();
    await expect(desktopSearch).toHaveClass(/is-open/);
    const desktopBox = await desktopSearch.boundingBox();
    expect(desktopBox).not.toBeNull();
    expect(desktopBox!.height, "desktop search outer control should be at least 44px tall").toBeGreaterThanOrEqual(44);
  });

  test("narrow Search keeps header controls distinct, operable, and accessible", async ({ page }) => {
    const viewports = [
      { width: 375, height: 667 },
      { width: 390, height: 844 },
      { width: 720, height: 844 },
      { width: 721, height: 844 },
    ];

    for (const viewport of viewports) {
      await page.setViewportSize(viewport);
      await page.goto("/");
      await page.locator("header .lang-btn[data-lang='ja']").click();
      const menuTrigger = viewport.width <= 720
        ? page.locator(".mobile-tabbar button[data-menu-trigger]")
        : page.locator("header .menu-trigger");
      await menuTrigger.click();
      await page.locator("#site-menu [data-search-trigger]").click();

      const search = page.locator("body > header .search.is-open");
      const input = page.locator("#pagefind-search-input");
      const close = page.getByRole("button", { name: "Close search" });
      const jaButton = page.locator("body > header .lang-btn[data-lang='ja']");
      const enButton = page.locator("body > header .lang-btn[data-lang='en']");
      await expect(search).toBeVisible();
      await expect(input).toBeFocused();
      await expect(close).toBeVisible();

      const geometry = await page.evaluate(() => {
        const header = document.querySelector<HTMLElement>("body > header");
        const searchRoot = document.querySelector<HTMLElement>("body > header .search.is-open");
        const input = document.querySelector<HTMLElement>("#pagefind-search-input");
        const closeButton = document.querySelector<HTMLElement>("body > header [data-search-close]");
        const langToggle = document.querySelector<HTMLElement>("body > header .lang-toggle");
        const languageButtons = Array.from(
          document.querySelectorAll<HTMLElement>("body > header .lang-btn"),
        );
        if (!header || !searchRoot || !input || !closeButton || !langToggle) return null;
        const rect = (element: Element) => {
          const box = element.getBoundingClientRect();
          return {
            left: box.left,
            top: box.top,
            right: box.right,
            bottom: box.bottom,
            width: box.width,
            height: box.height,
          };
        };
        const overlapArea = (
          first: ReturnType<typeof rect>,
          second: ReturnType<typeof rect>,
        ) =>
          Math.max(0, Math.min(first.right, second.right) - Math.max(first.left, second.left))
          * Math.max(0, Math.min(first.bottom, second.bottom) - Math.max(first.top, second.top));
        const searchBox = rect(searchRoot);
        const closeBox = rect(closeButton);
        const langBox = rect(langToggle);
        const headerButtons = Array.from(
          header.querySelectorAll<HTMLElement>("a, button"),
        ).filter((element) =>
          !searchRoot.contains(element)
          && element.getClientRects().length > 0
        );
        const hitOwnsCenter = (element: HTMLElement) => {
          const box = element.getBoundingClientRect();
          return element.contains(document.elementFromPoint(
            box.left + box.width / 2,
            box.top + box.height / 2,
          ));
        };
        return {
          headerBottom: header.getBoundingClientRect().bottom,
          searchBox,
          closeBox,
          langBox,
          inputBox: rect(input),
          closeLanguageOverlap: overlapArea(closeBox, langBox),
          searchLanguageOverlap: overlapArea(searchBox, langBox),
          coveredHeaderControls: headerButtons.filter((element) =>
            overlapArea(searchBox, rect(element)) > 0
          ).map((element) => element.getAttribute("aria-label") ?? element.textContent?.trim()),
          hitClose: hitOwnsCenter(closeButton),
          hitLanguages: languageButtons.map(hitOwnsCenter),
          languageButtons: languageButtons.map((button) => ({
            box: rect(button),
            ariaHidden: button.getAttribute("aria-hidden"),
            inert: button.hasAttribute("inert"),
            tabIndex: button.tabIndex,
          })),
          horizontalOverflow: document.documentElement.scrollWidth - window.innerWidth,
        };
      });
      expect(geometry, `${viewport.width}px Search geometry`).not.toBeNull();
      expect(
        geometry!.searchBox.top,
        `${viewport.width}px Search begins below the visible header`,
      ).toBeGreaterThanOrEqual(geometry!.headerBottom + 7);
      expect(geometry!.closeLanguageOverlap, `${viewport.width}px close/language overlap`).toBe(0);
      expect(geometry!.searchLanguageOverlap, `${viewport.width}px Search/language overlap`).toBe(0);
      expect(geometry!.coveredHeaderControls, `${viewport.width}px covered header controls`).toEqual([]);
      expect(geometry!.hitClose, `${viewport.width}px close owns its center hit target`).toBe(true);
      expect(geometry!.hitLanguages, `${viewport.width}px language buttons own their hit targets`).toEqual([
        true,
        true,
      ]);
      expect(geometry!.horizontalOverflow, `${viewport.width}px horizontal overflow`).toBe(0);

      for (const [name, box] of [
        ["Search input", geometry!.inputBox],
        ["Search close", geometry!.closeBox],
        ["language toggle", geometry!.langBox],
        ...geometry!.languageButtons.map((button, index) => [
          index === 0 ? "JA" : "EN",
          button.box,
        ] as const),
      ] as const) {
        expect(box.left, `${viewport.width}px ${name} stays inside the left edge`).toBeGreaterThanOrEqual(0);
        expect(box.right, `${viewport.width}px ${name} stays inside the right edge`).toBeLessThanOrEqual(
          viewport.width,
        );
        expect(box.top, `${viewport.width}px ${name} stays inside the top edge`).toBeGreaterThanOrEqual(0);
        expect(box.bottom, `${viewport.width}px ${name} stays inside the bottom edge`).toBeLessThanOrEqual(
          viewport.height,
        );
        expect(box.width, `${viewport.width}px ${name} keeps a 44px width`).toBeGreaterThanOrEqual(44);
        expect(box.height, `${viewport.width}px ${name} keeps a 44px height`).toBeGreaterThanOrEqual(44);
      }
      expect(
        geometry!.languageButtons.map(({ ariaHidden, inert, tabIndex }) => ({
          ariaHidden,
          inert,
          tabIndex,
        })),
        `${viewport.width}px visible language controls remain semantic and keyboard reachable`,
      ).toEqual([
        { ariaHidden: null, inert: false, tabIndex: 0 },
        { ariaHidden: null, inert: false, tabIndex: 0 },
      ]);

      const headerAccessibility = await page.getByRole("banner").ariaSnapshot();
      expect(headerAccessibility).toContain('button "Close search"');
      expect(headerAccessibility).toContain('button "JA 日本語表示中"');
      expect(headerAccessibility).toContain('button "EN 英語表示に切り替え"');

      await page.keyboard.press("Tab");
      await expect(close).toBeFocused();
      await page.keyboard.press("Shift+Tab");
      await expect(input).toBeFocused();

      if (viewport.width === 390) {
        for (let index = 0; index < 5; index += 1) await page.keyboard.press("Tab");
        await expect(jaButton).toBeFocused();
        await page.keyboard.press("Tab");
        await expect(enButton).toBeFocused();
        await page.keyboard.press("Enter");
        await expect(page.locator("html")).toHaveAttribute("data-lang", "en");
        await expect(page).toHaveURL(/^https?:\/\/[^/]+\/en\//);
        await expect(search).toBeVisible();
        await expect(enButton).toBeFocused();
        await jaButton.click();
        await expect(page.locator("html")).toHaveAttribute("data-lang", "ja");
      }

      if (viewport.width === 375) await input.press("Escape");
      else await close.click();
      await expect(search).toBeHidden();
      await expect(page.locator("[data-menu-trigger]:visible").first()).toBeFocused();
    }
  });

  test("short tablet Search keeps its final result inside the viewport", async ({ page }) => {
    const scenarios = [
      { path: "/", width: 721, height: 600, breadcrumb: false },
      { path: "/c/copilot/", width: 721, height: 667, breadcrumb: true },
    ];

    for (const scenario of scenarios) {
      await page.setViewportSize({ width: scenario.width, height: scenario.height });
      await page.goto(scenario.path);
      await expect(page.locator(".crumb-bar")).toHaveCount(scenario.breadcrumb ? 1 : 0);
      await expectPagefindReady(page);
      await page.evaluate(() => {
        const pagefind = (window as any).__pagefind;
        pagefind.search = async () => ({
          results: Array.from({ length: 10 }, (_, index) => {
            const title = `Release result ${index + 1} with enough detail for a stable row height`;
            return {
              data: async () => ({
                url: `/e/short-tablet-result-${index + 1}/`,
                meta: {
                  title,
                  titleEn: title,
                  summaryEn: `${title}. This deterministic summary keeps the result row measurable.`,
                },
                excerpt: `${title}. This deterministic excerpt keeps the result row measurable.`,
                filters: {
                  authority: ["official"],
                  category: ["copilot"],
                  importance: ["2"],
                  source: ["github-copilot"],
                },
              }),
            };
          }),
        });
      });

      await page.locator("header .menu-trigger").click();
      await page.locator("#site-menu [data-search-trigger]").click();
      const input = page.locator("#pagefind-search-input");
      const close = page.getByRole("button", { name: "Close search" });
      const panel = page.locator("#pagefind-results");
      const hits = panel.locator(".search-hit");
      await input.fill("release");
      await expect(hits).toHaveCount(10);
      await panel.evaluate((element) => {
        element.scrollTop = element.scrollHeight;
      });

      const geometry = await page.evaluate(() => {
        const panel = document.querySelector<HTMLElement>("#pagefind-results");
        const hits = Array.from(document.querySelectorAll<HTMLElement>("#pagefind-results .search-hit"));
        const input = document.querySelector<HTMLElement>("#pagefind-search-input");
        const close = document.querySelector<HTMLElement>("[data-search-close]");
        if (!panel || !input || !close || hits.length === 0) return null;
        const rect = (element: Element) => {
          const box = element.getBoundingClientRect();
          return {
            left: box.left,
            top: box.top,
            right: box.right,
            bottom: box.bottom,
            width: box.width,
            height: box.height,
          };
        };
        return {
          panel: rect(panel),
          last: rect(hits.at(-1)!),
          input: rect(input),
          close: rect(close),
          scrollTop: panel.scrollTop,
          maxScrollTop: panel.scrollHeight - panel.clientHeight,
          horizontalOverflow: document.documentElement.scrollWidth - window.innerWidth,
          focused: document.activeElement === input,
        };
      });
      expect(geometry, `${scenario.path} short-tablet geometry`).not.toBeNull();
      expect(geometry!.panel.bottom, `${scenario.path} panel keeps 12px viewport clearance`).toBeLessThanOrEqual(
        scenario.height - 11,
      );
      expect(geometry!.last.bottom, `${scenario.path} final result is reachable after internal scroll`).toBeLessThanOrEqual(
        geometry!.panel.bottom,
      );
      expect(geometry!.scrollTop, `${scenario.path} results use internal scrolling`).toBeGreaterThan(0);
      expect(geometry!.scrollTop, `${scenario.path} results reach the internal scroll end`).toBeCloseTo(
        geometry!.maxScrollTop,
        0,
      );
      expect(geometry!.horizontalOverflow, `${scenario.path} does not create horizontal overflow`).toBe(0);
      expect(geometry!.focused, `${scenario.path} keeps Search focus while results scroll`).toBe(true);
      for (const [name, box] of [
        ["Search input", geometry!.input],
        ["Search close", geometry!.close],
      ] as const) {
        expect(box.width, `${scenario.path} ${name} keeps a 44px width`).toBeGreaterThanOrEqual(44);
        expect(box.height, `${scenario.path} ${name} keeps a 44px height`).toBeGreaterThanOrEqual(44);
      }
      await close.click();
      await expect(panel).toBeHidden();
      await expect(page.locator("header .menu-trigger")).toBeFocused();
    }
  });

  test("closing search restores focus to the trigger that opened it", async ({ page }) => {
    await page.goto("/");
    const search = page.locator("header .search");
    const input = page.locator("#pagefind-search-input");
    const trigger = page.locator("button[data-search-trigger]:visible").first();
    await expect(trigger).toBeVisible();

    // Close button restores focus to the opener.
    await trigger.click();
    await expect(search).toHaveClass(/is-open/);
    await expect(input).toBeFocused();
    await page.getByRole("button", { name: "Close search" }).click();
    await expect(search).not.toHaveClass(/is-open/);
    await expect(trigger).toBeFocused();

    // Escape from the input restores focus to the same opener.
    await trigger.click();
    await expect(search).toHaveClass(/is-open/);
    await expect(input).toBeFocused();
    await input.press("Escape");
    await expect(search).not.toHaveClass(/is-open/);
    await expect(trigger).toBeFocused();

    // Keyboard shortcuts can open search when no element owns focus. Closing
    // must still return focus to an equivalent visible navigation control.
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await expect.poll(() => page.evaluate(() => document.activeElement === document.body)).toBe(true);
    await page.keyboard.press("/");
    await expect(input).toBeFocused();
    await page.getByRole("button", { name: "Close search" }).click();
    const fallbackFocus = await page.evaluate(() => {
      const el = document.activeElement as HTMLElement | null;
      return {
        menuTrigger: Boolean(el?.hasAttribute("data-menu-trigger")),
        visible: Boolean(el?.isConnected && el.getClientRects().length > 0),
      };
    });
    expect(fallbackFocus).toEqual({ menuTrigger: true, visible: true });
  });

  test("mobile Menu -> Search close returns focus to a visible menu trigger", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/");
    const search = page.locator("header .search");
    const input = page.locator("#pagefind-search-input");

    await page.locator(".mobile-tabbar button[data-menu-trigger]").click();
    const menu = page.locator("#site-menu");
    await expect(menu).toBeVisible();
    await menu.locator("button[data-search-trigger]").click();
    await expect(search).toHaveClass(/is-open/);
    await expect(input).toBeFocused();

    // Opening search closed the menu, hiding the in-menu opener. Escape must fall
    // back to a visible menu trigger, never dropping focus onto <body>.
    await input.press("Escape");
    await expect(search).not.toHaveClass(/is-open/);
    const active = await page.evaluate(() => {
      const el = document.activeElement as HTMLElement | null;
      if (!el) return null;
      return {
        hasMenuTrigger: el.hasAttribute("data-menu-trigger"),
        visible: el.isConnected && el.getClientRects().length > 0,
      };
    });
    expect(active).not.toBeNull();
    expect(active!.hasMenuTrigger, "focus should land on a menu trigger").toBe(true);
    expect(active!.visible, "the restored focus target must be visible").toBe(true);
  });

  test("status publication activity is reachable on mobile without a huge scroll", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/status/");

    const sourceHeading = page.locator("#source-health-heading");
    await expect(sourceHeading).toBeVisible();
    const box = await sourceHeading.boundingBox();
    expect(box).not.toBeNull();
    expect(box!.y, "publication activity must not be buried thousands of px down").toBeLessThan(2600);

    const firstSource = page.locator("#source-health-list .source-item:not([hidden])").first();
    await expect(firstSource).toBeVisible();
    const rowBox = await firstSource.boundingBox();
    expect(rowBox).not.toBeNull();
    expect(rowBox!.y, "first publication activity row should be quickly reachable").toBeLessThan(3000);
    await expect(page.locator("#attention-list, #attention-list-mobile")).toHaveCount(0);
    await expect(page.locator("aside.status-insights")).toBeHidden();
    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth))
      .toBe(true);
  });

  test("home and about run-state match the shared footer run tone (LL-126)", async ({ page }) => {
    await page.goto("/");
    const footerTone = await page
      .locator(".footer-bar .dot[data-run-tone]")
      .first()
      .getAttribute("data-run-tone");
    expect(footerTone).toMatch(/^(ok|warn|err)$/);
    const heroRunState = page.locator(".banner-run-state[data-run-tone]");
    if (footerTone === "ok") {
      await expect(
        heroRunState,
        "Home hides normal collection health to preserve decision-space density",
      ).toBeHidden();
    } else {
      const heroTone = await heroRunState.first().getAttribute("data-run-tone");
      expect(heroTone, "Home warning tone must equal the shared footer tone").toBe(footerTone);
    }

    await page.goto("/about/");
    const aboutFooterTone = await page
      .locator(".footer-bar .dot[data-run-tone]")
      .first()
      .getAttribute("data-run-tone");
    const aboutTone = await page
      .locator(".about-dl dd[data-run-tone]")
      .first()
      .getAttribute("data-run-tone");
    expect(aboutTone).toMatch(/^(ok|warn|err)$/);
    expect(aboutTone, "About run tone must equal the shared footer tone").toBe(aboutFooterTone);
  });

  test("article detail explains source authority, importance denominator, and category standing", async ({ page }) => {
    await page.route("https://icons.duckduckgo.com/ip3/**", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "image/svg+xml",
        body: '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><rect width="32" height="32" fill="#0f766e"/></svg>',
      });
    });
    await page.goto("/");
    const summarizedCard = page
      // Held entries link out to the SOURCE; this journey needs an internal
      // detail destination.
      .locator('main article.card:not([data-catvis="muted"])[data-detail-destination="internal"][data-summary-state="ready"]')
      .first();
    const summarizedEntryLink = summarizedCard.locator('h3.title > a[href^="/e/"]');
    await expect(summarizedEntryLink).toBeVisible();
    await summarizedEntryLink.click();
    await expect(page).toHaveURL(/\/e\/.+\/$/);

    const metadataDetails = page.locator(".ed-meta-details");
    const strip = page.locator(".ed-meta-strip");
    await expect(strip).toBeHidden();
    await metadataDetails.locator("summary").click();
    await expect(strip).toBeVisible();

    // The opening names the source without a badge (site owner, 2027-01-02:
    // "importance and the official and AI badges look cluttered").
    const opening = page.locator("#ed-hero");
    await expect(opening.locator(".ed-src-name")).toBeVisible();
    await expect(opening.locator("[data-source-authority], [data-hero-source-authority], [data-importance-level], .ai-badge"))
      .toHaveCount(0);
    const bylineFaviconBox = await page.locator(".ed-byline .ed-favicon").boundingBox();
    expect(bylineFaviconBox, "source favicon has visible geometry").not.toBeNull();
    expect(
      Math.max(bylineFaviconBox!.width, bylineFaviconBox!.height),
      "the 32px favicon endpoint is not upscaled beyond 16 CSS pixels",
    ).toBeLessThanOrEqual(16);

    const authorityPill = strip.locator("[data-source-authority]");
    await expect(authorityPill).toHaveCount(1);
    await expect(authorityPill).toHaveAttribute(
      "data-source-type",
      /^(blog|release|changelog|paper|community)$/,
    );
    await expect(authorityPill).toHaveAttribute(
      "title",
      /^(Official|Paper|Community|News|Aggregator|Source) source \(.+\)( · registry tier \d+)?$/,
    );
    await expect(authorityPill.locator(".pill-authority-label")).toHaveCount(1);

    // Source average shows the actual listed sample and explicit 1-3 scale.
    const srcAvg = strip.locator("[data-source-sample-count]");
    await expect(srcAvg).toHaveCount(1);
    const sampleCount = Number(await srcAvg.getAttribute("data-source-sample-count"));
    expect(sampleCount).toBeGreaterThan(0);
    await expect(srcAvg.locator(".k .i18n-ja")).toContainText(`掲載直近 ${sampleCount} 件・最大 30 件`);
    await expect(srcAvg.locator(".v")).toContainText("/ 3");
    await expect(srcAvg.locator(".v")).toContainText("1=Info · 2=Medium · 3=High");
    await expect(strip).toContainText(/件中、同等以上 \d+件/);
    const sourceCta = page.locator(".ed-header-cta");
    await expect(sourceCta).toHaveCount(1);
    await expect(sourceCta).toHaveAttribute("href", /^https?:\/\//);
    await expect(sourceCta.locator(".ed-header-cta-copy > .i18n-ja")).toHaveText("元記事を読む");
    await expect(sourceCta.locator("small")).not.toHaveText("");
    await expect(page.locator(".ed-hot-pill")).toHaveCount(0);
  });

  test("entry titles never blank in either language mode (LL-029)", async ({ page }) => {
    await page.goto("/");

    // Sample a wide net across the first timeline page (12 entries) so the
    // assertion covers JA-source entries with no English title.
    const titles = await page.locator("article.card h3.title").evaluateAll((nodes) =>
      nodes.map((node) => {
        const ja = node.querySelector(".i18n-ja")?.textContent ?? "";
        const enNode = node.querySelector(".i18n-en");
        const en = enNode?.textContent ?? "";
        const enLang = enNode?.getAttribute("lang") ?? "";
        const enOrigin = enNode
          ?.querySelector(".language-fallback-badge")
          ?.getAttribute("data-fallback-language") ?? "";
        return { ja: ja.trim(), en: en.trim(), enLang, enOrigin };
      }),
    );

    expect(titles.length).toBeGreaterThan(0);
    for (const t of titles) {
      // After LL-029 the title must be non-empty in both language slots,
      // even if the EN slot falls back to the JA original with a semantic badge.
      expect(t.ja.length, `ja title blank: ${JSON.stringify(t)}`).toBeGreaterThan(0);
      expect(t.en.length, `en title blank: ${JSON.stringify(t)}`).toBeGreaterThan(0);
      expect(["en", "ja"], `EN title has explicit provenance: ${JSON.stringify(t)}`).toContain(
        t.enLang,
      );
      if (t.enLang === "ja") {
        expect(t.enOrigin, `JA fallback is labeled: ${JSON.stringify(t)}`).toBe("ja");
      } else {
        expect(t.enOrigin, `native EN title has no fallback badge: ${JSON.stringify(t)}`).toBe("");
      }
    }
  });

  test("lane pages use a LEFT rail like Timeline, not a right one (LL-095)", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    for (const path of ["/arxiv/", "/knowledge/"]) {
      await page.goto(path);
      // Lane pages must NOT show the Timeline category sidebar (aside.left).
      await expect(page.locator(".layout aside.left")).toHaveCount(0);
      await expect(page.locator(".layout.lane-layout")).toBeVisible();
      // The lane rail (code meaning / tags / sources + identity) is present and
      // on the LEFT — same navigation side as Timeline/Categories.
      const rail = page.locator(".layout aside.lane-rail");
      await expect(rail).toBeVisible();
      await expect(page.locator(".layout aside.right")).toHaveCount(0);
      const sides = await page.evaluate(() => {
        const r = document.querySelector(".lane-rail") as HTMLElement;
        const m = document.querySelector(".layout main") as HTMLElement;
        return { railLeft: r.getBoundingClientRect().left, mainLeft: m.getBoundingClientRect().left };
      });
      expect(sides.railLeft, `${path} rail is left of main`).toBeLessThan(sides.mainLeft);
      await expect
        .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth))
        .toBe(true);
    }
  });

  test("arXiv opens on filters and papers without a duplicate source overview", async ({ page }) => {
    await page.goto("/arxiv/#source=arxiv-cs-ai");
    await expect(page.locator(".page-hero-metric").filter({ hasText: /^Showing/ })).toHaveCount(0);
    const arxivLast30d = page.locator('[data-metric-scope="arxiv-published-last-30d"]');
    await expect(arxivLast30d).toBeVisible();
    await expect(arxivLast30d.locator(".page-hero-metric-detail .i18n-en")).toContainText(
      "Archive-backed source totals",
    );
    await expect(page.locator(".page-hero-metric-detail")).toHaveCount(6);
    expect(
      await page.locator(".arxiv-layout > main > section").evaluateAll((sections) =>
        sections.map((section) => section.id || section.className),
      ),
      "the arXiv main column starts with controls and contains one paper timeline",
    ).toEqual(["paper-controls", "arxiv-timeline"]);
    await expect(page.locator(".paper-controls")).toBeVisible();
    await expect(page.locator(".paper-filter-tabs .paper-filter-btn").first()).toBeVisible();
    await expect(page.locator("#arxiv-timeline")).toBeVisible();
    await expect(page.locator('button[data-paper-filter="arxiv-cs-ai"][aria-pressed="true"]')).toHaveCount(2);
    const visiblePapers = page.locator('[data-paper-view-panel="cards"] [data-paper-entry]:visible');
    expect(await visiblePapers.count()).toBeGreaterThan(0);
    expect(await visiblePapers.evaluateAll((entries) =>
      entries.every((entry) => (entry as HTMLElement).dataset.source === "arxiv-cs-ai"),
    )).toBe(true);

    await page.locator('.paper-filter-tabs [data-paper-filter="arxiv-cs-cl"]').click();
    await expect(page).toHaveURL(/\/arxiv\/#source=arxiv-cs-cl$/);
    await expect(page.locator('button[data-paper-filter="arxiv-cs-cl"][aria-pressed="true"]')).toHaveCount(2);
    await expect(page.locator(".page-hero-metric").filter({ hasText: /^Showing/ })).toHaveCount(0);

    await page.evaluate(() => {
      window.location.hash = "source=arxiv-cs-lg";
    });
    await expect(page.locator('button[data-paper-filter="arxiv-cs-lg"][aria-pressed="true"]')).toHaveCount(2);

    await page.evaluate(() => {
      window.location.hash = "arxiv-cs-se";
    });
    await expect(page.locator('button[data-paper-filter="arxiv-cs-se"][aria-pressed="true"]')).toHaveCount(2);

    await page.locator('.paper-filter-tabs [data-paper-filter="all"]').click();
    await expect(page).toHaveURL(/\/arxiv\/$/);
    await expect(page.locator('.paper-filter-tabs [data-paper-filter="all"]')).toHaveAttribute("aria-pressed", "true");
  });

  test("mobile Spotlight, arXiv titles, filters, and view controls keep 44px targets", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 375, height: 667 });
    await page.goto("/");
    for (const viewport of [
      { width: 375, height: 667 },
      { width: 390, height: 844 },
      { width: 720, height: 844 },
    ]) {
      await page.setViewportSize(viewport);
      await settleResponsiveLayout(page);
      await expectTouchTargets(
        page,
        "article.featured .featured-title > a",
        `${viewport.width}px Spotlight title`,
      );
    }

    await page.setViewportSize({ width: 375, height: 667 });
    await page.goto("/arxiv/");
    const arxivControls = ".paper-controls .paper-filter-btn, .paper-controls .paper-view-btn";
    const arxivTitles = '[data-paper-view-panel="cards"] article.card h3.title > a';
    await expect(page.locator(arxivControls)).toHaveCount(7);
    for (const viewport of [
      { width: 375, height: 667 },
      { width: 390, height: 844 },
      { width: 720, height: 844 },
    ]) {
      await page.setViewportSize(viewport);
      await settleResponsiveLayout(page);
      await expectTouchTargets(page, arxivControls, `${viewport.width}px arXiv controls`);
      await expectTouchTargets(page, arxivTitles, `${viewport.width}px arXiv article titles`);
    }

    await page.setViewportSize({ width: 721, height: 844 });
    await settleResponsiveLayout(page);
    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth))
      .toBe(true);

    await page.setViewportSize({ width: 390, height: 844 });
    await settleResponsiveLayout(page);
    const sourceFilter = page.locator(
      '.paper-filter-tabs [data-paper-filter="arxiv-cs-cl"]',
    );
    await expectTargetOwnsCenter(sourceFilter, "arXiv source filter");
    await sourceFilter.click();
    await expect(sourceFilter).toHaveAttribute("aria-pressed", "true");
    const filteredCards = page.locator(
      '[data-paper-view-panel="cards"] [data-paper-entry]:visible',
    );
    expect(await filteredCards.count()).toBeGreaterThan(0);
    expect(
      await filteredCards.evaluateAll((entries) =>
        entries.every((entry) => (entry as HTMLElement).dataset.source === "arxiv-cs-cl")
      ),
    ).toBe(true);

    const compactView = page.locator('[data-paper-view="compact"]');
    await expectTargetOwnsCenter(compactView, "arXiv Compact view control");
    await compactView.click();
    await expect(compactView).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator('[data-paper-view-panel="compact"]')).toBeVisible();
    await expect(page.locator('[data-paper-view-panel="cards"]')).toBeHidden();

    const compactArticleLinks =
      '[data-paper-view-panel="compact"] [data-paper-entry]:not([hidden]) > a.row';
    for (const viewport of [
      { width: 375, height: 667 },
      { width: 390, height: 844 },
    ]) {
      await page.setViewportSize(viewport);
      await settleResponsiveLayout(page);
      await expectTouchTargets(
        page,
        compactArticleLinks,
        `${viewport.width}px arXiv Compact article links`,
      );
    }

    const firstCompactArticle = page.locator(`${compactArticleLinks}[href^="/e/"]`).first();
    await expectTargetOwnsCenter(firstCompactArticle, "arXiv Compact article link");
    const compactDetailHref = await firstCompactArticle.getAttribute("href");
    expect(compactDetailHref).toMatch(/^\/e\/[a-f0-9]{16}\/$/);
    await firstCompactArticle.click();
    await expect.poll(() => new URL(page.url()).pathname).toBe(compactDetailHref);
    await page.goBack();
    await expect(page.locator('[data-paper-view-panel="compact"]')).toBeVisible();
    await expect(page.locator('[data-paper-view="compact"]')).toHaveAttribute(
      "aria-pressed",
      "true",
    );

    const cardsView = page.locator('[data-paper-view="cards"]');
    await cardsView.click();
    await expect(cardsView).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator('[data-paper-view-panel="cards"]')).toBeVisible();
  });

  test("mobile secondary links keep the WCAG 24px minimum tap size", async ({ page }) => {
    // 44px は主要導線の基準 (上のテスト)。ここは高頻度の副次リンク —
    // card のタグ chip、記事詳細のパンくず・関連トピック、月別 Archive の
    // all-link — が WCAG 2.5.8 の最小 24px を下回らないことを固定する。
    // 実測 2026-08-08: chip 22px / crumb 17px / topic 18px / all-link 20px が
    // すべて 24px 未満だった (probe による回帰基準)。
    const expectMinTapHeight = async (selector: string, label: string) => {
      const targets = page.locator(selector);
      const count = await targets.count();
      expect(count, `${label} exposes targets`).toBeGreaterThan(0);
      const heights = await targets.evaluateAll((nodes) =>
        nodes
          .filter((node) => {
            const rect = node.getBoundingClientRect();
            const style = window.getComputedStyle(node);
            return rect.width > 0 && rect.height > 0 && style.visibility !== "hidden";
          })
          .map((node) => node.getBoundingClientRect().height),
      );
      expect(heights.length, `${label} has visible targets`).toBeGreaterThan(0);
      for (const height of heights) {
        expect(height, `${label} keeps a 24px tap height`).toBeGreaterThanOrEqual(24);
      }
    };

    await page.setViewportSize({ width: 390, height: 844 });
    // Tag chips live on EntryCard listings; the hybrid home cards have none.
    await page.goto("/c/claude/");
    await expectMinTapHeight(".card .tag-chip", "390px card tag chips");

    await page.goto("/");
    const firstDetail = page.locator(TIMELINE_ENTRY_LINK_SELECTOR).first();
    const detailHref = await firstDetail.getAttribute("href");
    expect(detailHref).toBeTruthy();
    await page.goto(detailHref!);
    await expectMinTapHeight(".crumb-inner a", "390px detail breadcrumb links");
    await expectMinTapHeight(".ed-topic-links a", "390px detail topic links");

    await page.goto("/archive/");
    const monthHref = await page.locator('a[href^="/archive/2"]').first().getAttribute("href");
    expect(monthHref).toBeTruthy();
    await page.goto(monthHref!);
    await expectMinTapHeight(".month-nav .all-link", "390px archive all-months link");
  });

  test("arXiv exposes a localized RSS subscription action and autodiscovery", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto("/arxiv/");

    const feedAction = page.locator(
      '.page-hero-actions a[href="/rss/arxiv.xml"]',
    );
    await expect(feedAction).toBeVisible();
    await expect(feedAction.locator(".i18n-ja")).toHaveText("arXiv RSSを購読");
    await expect(feedAction.locator(".i18n-en")).toBeHidden();
    await expect(
      page.locator(
        'head link[rel="alternate"][type="application/rss+xml"][href="/rss/arxiv.xml"]',
      ),
    ).toHaveCount(1);
    await expect(
      page.locator(
        'head link[rel="alternate"][type="application/rss+xml"][href="/rss/arxiv.xml"]',
      ),
    ).toHaveAttribute("title", "TECH Dashboard | arXiv Papers");
    await expect(
      page.locator(
        'head link[rel="alternate"][type="application/feed+json"][href="/feed.json"]',
      ),
    ).toHaveAttribute("title", "TECH Dashboard site-wide JSON Feed");
    await expect(feedAction).toHaveAttribute("type", "application/rss+xml");
    await feedAction.focus();
    await expect(feedAction).toBeFocused();

    await page.locator('.lang-btn[data-lang="en"]').click();
    await expect(feedAction.locator(".i18n-ja")).toBeHidden();
    await expect(feedAction.locator(".i18n-en")).toHaveText(
      "Subscribe to arXiv RSS",
    );
    await expect(feedAction.locator(".i18n-en")).toBeVisible();

    for (const width of [721, 720, 390]) {
      await page.setViewportSize({ width, height: 844 });
      await page.evaluate(
        () => new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
        ),
      );
      await expect(feedAction).toBeVisible();
      const geometry = await page.evaluate(() => {
        const action = document.querySelector(
          '.page-hero-actions a[href="/rss/arxiv.xml"]',
        ) as HTMLElement | null;
        if (!action) throw new Error("arXiv RSS action is missing");
        const rect = action.getBoundingClientRect();
        return {
          width: rect.width,
          height: rect.height,
          left: rect.left,
          right: rect.right,
          viewportWidth: window.innerWidth,
          overflow: document.documentElement.scrollWidth > window.innerWidth,
        };
      });
      expect(geometry.left).toBeGreaterThanOrEqual(0);
      expect(geometry.right).toBeLessThanOrEqual(geometry.viewportWidth);
      expect(geometry.overflow).toBe(false);
      if (width <= 720) {
        expect(geometry.width).toBeGreaterThanOrEqual(44);
        expect(geometry.height).toBeGreaterThanOrEqual(44);
      }
    }
  });

  test("Knowledge exposes a localized RSS subscription action and autodiscovery", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto("/knowledge/");

    const feedAction = page.locator(
      '.page-hero-actions a[href="/rss/knowledge.xml"]',
    );
    await expect(feedAction).toBeVisible();
    await expect(feedAction.locator(".i18n-ja")).toHaveText("Knowledge RSSを購読");
    await expect(feedAction.locator(".i18n-en")).toBeHidden();
    const alternate = page.locator(
      'head link[rel="alternate"][type="application/rss+xml"][href="/rss/knowledge.xml"]',
    );
    await expect(alternate).toHaveCount(1);
    await expect(alternate).toHaveAttribute(
      "title",
      "TECH Dashboard | Knowledge & Best Practices",
    );
    await expect(
      page.locator(
        'head link[rel="alternate"][type="application/feed+json"][href="/feed.json"]',
      ),
    ).toHaveAttribute("title", "TECH Dashboard site-wide JSON Feed");
    await expect(feedAction).toHaveAttribute("type", "application/rss+xml");
    await feedAction.focus();
    await expect(feedAction).toBeFocused();

    await page.locator('.lang-btn[data-lang="en"]').click();
    await expect(feedAction.locator(".i18n-ja")).toBeHidden();
    await expect(feedAction.locator(".i18n-en")).toHaveText(
      "Subscribe to Knowledge RSS",
    );
    await expect(feedAction.locator(".i18n-en")).toBeVisible();

    for (const viewport of [
      { width: 375, height: 667 },
      { width: 390, height: 844 },
    ]) {
      await page.setViewportSize(viewport);
      await settleResponsiveLayout(page);
      await expect(feedAction).toBeVisible();
      const geometry = await page.evaluate(() => {
        const action = document.querySelector(
          '.page-hero-actions a[href="/rss/knowledge.xml"]',
        ) as HTMLElement | null;
        if (!action) throw new Error("Knowledge RSS action is missing");
        const rect = action.getBoundingClientRect();
        return {
          width: rect.width,
          height: rect.height,
          left: rect.left,
          right: rect.right,
          viewportWidth: window.innerWidth,
          overflow: document.documentElement.scrollWidth > window.innerWidth,
        };
      });
      expect(geometry.width).toBeGreaterThanOrEqual(44);
      expect(geometry.height).toBeGreaterThanOrEqual(44);
      expect(geometry.left).toBeGreaterThanOrEqual(0);
      expect(geometry.right).toBeLessThanOrEqual(geometry.viewportWidth);
      expect(geometry.overflow).toBe(false);
    }
  });

  test("lane pages never collapse into a 3-column timeline grid (LL-091)", async ({ page }) => {
    // The timeline .layout has responsive media queries (a 200px sidebar and a
    // 3-col :has(aside.right) rule for 901-1180px) that previously bled into
    // .lane-layout, adding a phantom empty left column at mid widths. Lane
    // pages must stay 2-col (>=981px) or 1-col (<=980px), never 3-col, and
    // never show aside.left, at any width.
    const widths = [1280, 1180, 1100, 1000, 981, 980, 901, 768, 390];
    for (const path of ["/knowledge/", "/arxiv/"]) {
      await page.setViewportSize({ width: widths[0], height: 1000 });
      await page.goto(path);
      for (const width of widths) {
        await page.setViewportSize({ width, height: 1000 });
        await page.evaluate(
          () => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))),
        );
        const info = await page.evaluate(() => {
          const layout = document.querySelector(".layout") as HTMLElement | null;
          const cols = layout ? getComputedStyle(layout).gridTemplateColumns : "";
          return {
            colCount: cols ? cols.split(/\s+/).filter(Boolean).length : 0,
            hasLeft: !!document.querySelector(".layout aside.left"),
            hscroll: document.documentElement.scrollWidth > window.innerWidth,
          };
        });
        expect(info.hasLeft, `${path} @${width} must not show Timeline sidebar`).toBe(false);
        expect(info.colCount, `${path} @${width} column count`).toBeLessThanOrEqual(2);
        expect(info.hscroll, `${path} @${width} horizontal scroll`).toBe(false);
      }
    }
  });

  test("knowledge lane is a primary explore shortcut and groups by source", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });

    // Knowledge is a primary explore destination: it lives in the header
    // switcher (alongside Categories and arXiv), not in the hamburger menu
    // (LL-054 keeps direct shortcuts out of the menu to avoid duplicates).
    await page.goto("/");
    const knowledgeShortcut = page.locator("header .nav-shortcut", { hasText: "Knowledge" });
    await expect(knowledgeShortcut).toBeVisible();
    await knowledgeShortcut.click();
    await expect(page).toHaveURL(/\/knowledge\/?$/);
    // On the Knowledge page the header shortcut is active and the menu does
    // not own the current page.
    await expect(page.locator("header .nav-shortcut.knowledge")).toHaveClass(/active/);

    // Lane pages must NOT show the Timeline category sidebar (aside.left).
    await expect(page.locator(".layout aside.left")).toHaveCount(0);
    await expect(page.locator(".layout.lane-layout")).toBeVisible();

    // Page renders its hero and at least one source group, separate from news.
    await expect(page.locator("#knowledge-heading")).toBeVisible();
    const groups = page.locator(".knowledge-source-group");
    await expect(groups.first()).toBeVisible();
    const groupCount = await groups.count();
    expect(groupCount, "knowledge page shows source groups").toBeGreaterThan(0);
    // Six metrics, like every other top-level hero: the three sub-page heroes
    // carry the same payload so their rendered heights match (2 rows x 3).
    await expect(page.locator(".page-hero-metric")).toHaveCount(6);
    await expect(page.locator(".page-hero-metric-detail")).toHaveCount(6);
    const knowledgeMetricScopes = await page.locator(".page-hero-metric").evaluateAll((metrics) =>
      metrics.map((metric) => ({
        scope: metric.getAttribute("data-metric-scope") ?? "",
        detail: metric.querySelector(".page-hero-metric-detail")?.textContent?.trim() ?? "",
      })),
    );
    expect(
      knowledgeMetricScopes.every((metric) => metric.scope.length > 0 && metric.detail.length > 0),
      "Knowledge hero metrics explain their population or time window",
    ).toBe(true);
    const sourceDescriptions = await groups
      .locator(".knowledge-source-desc .i18n-ja")
      .allInnerTexts();
    expect(sourceDescriptions).toHaveLength(groupCount);
    expect(
      new Set(sourceDescriptions).size,
      "each Knowledge source explains its specific scope",
    ).toBe(groupCount);
    expect(sourceDescriptions).not.toContain("ベストプラクティス / 技術知見ソース。");
    await page.locator('.lang-btn[data-lang="en"]').click();
    await expect(groups.first().locator(".knowledge-source-desc .i18n-en")).toBeVisible();
    await page.locator('.lang-btn[data-lang="ja"]').click();

    // Every group exposes a source heading + at least one card. Cards keep one
    // uniform height and show this site's own drawing.
    const allHeights: number[] = [];
    let imageCardCount = 0;
    let cardTotal = 0;
    for (let i = 0; i < groupCount; i++) {
      const group = groups.nth(i);
      await expect(group.locator("h2")).toBeVisible();
      const cards = group.locator(".kg-card");
      const cardCount = await cards.count();
      expect(cardCount, "each knowledge source group has at least one card").toBeGreaterThan(0);
      const structures = await cards.evaluateAll((nodes) =>
        nodes.map((card) => ({
          hasImageClass: card.classList.contains("has-image"),
          noImageClass: card.classList.contains("no-image"),
          hasThumb: card.querySelector(".kg-thumb") !== null,
        })),
      );
      for (const structure of structures) {
        if (structure.hasImageClass) imageCardCount++;
        cardTotal++;
        expect(
          structure.hasImageClass || structure.noImageClass,
          `group ${i} card declares its media state`,
        ).toBe(true);
        expect(
          structure.hasThumb,
          `group ${i} thumbnail slot matches real image state`,
        ).toBe(structure.hasImageClass);
      }
      for (let c = 0; c < cardCount; c++) {
        const box = await cards.nth(c).boundingBox();
        if (box) allHeights.push(Math.round(box.height));
      }
    }
    // All knowledge cards must be the same height (uniform grid, image-agnostic).
    const uniqueHeights = [...new Set(allHeights)];
    expect(
      uniqueHeights,
      `all knowledge cards share one height, got ${JSON.stringify(uniqueHeights)}`,
    ).toEqual([152]);
    expect(imageCardCount, "every Knowledge card shows a drawing").toBe(cardTotal);

    // Lane rail "Sources" nav is alphabetical (A->Z by label) with favicon icons,
    // matching the rest of the site's category/source lists (LL-103).
    const sourceLabels = await page
      .locator(".knowledge-source-list .knowledge-source-link strong")
      .allInnerTexts();
    expect(sourceLabels.length, "knowledge sources nav has entries").toBeGreaterThan(1);
    const sortedLabels = [...sourceLabels].sort((a, b) => a.localeCompare(b));
    expect(sourceLabels, `knowledge sources should be alphabetical: ${sourceLabels.join(", ")}`).toEqual(
      sortedLabels,
    );
    expect(
      await page.locator(".knowledge-source-list .kg-src-favicon").count(),
      "each knowledge source has a favicon icon",
    ).toBe(sourceLabels.length);

    const sourceLink = page.locator(".knowledge-source-list .knowledge-source-link").nth(1);
    const sourceHref = await sourceLink.getAttribute("href");
    expect(sourceHref, "Knowledge source link has a hash destination").toMatch(/^#kg-/);
    await sourceLink.click();
    await expect(page).toHaveURL(new RegExp(`${sourceHref}$`));
    const sourceTargetId = sourceHref!.slice(1);
    await expect
      .poll(() =>
        page.evaluate((targetId) => {
          const target = document.getElementById(targetId);
          const header = document.querySelector("header");
          if (!target || !header) return false;
          return target.getBoundingClientRect().top >= header.getBoundingClientRect().bottom + 8;
        }, sourceTargetId),
      )
      .toBe(true);
    const targetedGroup = page.locator(".knowledge-source-group").filter({
      has: page.locator(`[id="${sourceTargetId}"]`),
    });
    await expect(targetedGroup).toHaveCount(1);
    expect(
      await targetedGroup.evaluate((group) => getComputedStyle(group).boxShadow),
      "the selected Knowledge source group has a visible target state",
    ).not.toBe("none");

    await page.setViewportSize({ width: 768, height: 900 });
    const tabletCardHeights = await page.locator(".kg-card").evaluateAll((cards) => [
      ...new Set(cards.map((card) => Math.round(card.getBoundingClientRect().height))),
    ]);
    expect(
      tabletCardHeights,
      `tablet Knowledge cards share one height, got ${JSON.stringify(tabletCardHeights)}`,
    ).toEqual([152]);
    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth))
      .toBe(true);

    // On mobile, Knowledge is a direct tab in the bottom tabbar (not in the
    // menu). Selecting it marks the Knowledge tab active, not the Menu trigger.
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/knowledge/");
    const mobileCardGeometry = await page.locator(".kg-card").evaluateAll((cards) =>
      cards.map((card) => {
        const cardRect = card.getBoundingClientRect();
        const linkRect = (card.querySelector(".kg-card-link") as HTMLElement).getBoundingClientRect();
        const thumb = card.querySelector(".kg-thumb") as HTMLElement | null;
        const thumbRect = thumb?.getBoundingClientRect();
        const bodyRect = (card.querySelector(".kg-body") as HTMLElement).getBoundingClientRect();
        return {
          cardHeight: cardRect.height,
          hasThumb: thumbRect !== undefined,
          hasImageClass: card.classList.contains("has-image"),
          noImageClass: card.classList.contains("no-image"),
          thumbWidth: thumbRect?.width ?? null,
          thumbHeight: thumbRect?.height ?? null,
          centerDelta: thumbRect
            ? (thumbRect.top + thumbRect.bottom) / 2 - (cardRect.top + cardRect.bottom) / 2
            : null,
          bodyOverlap: thumbRect ? thumbRect.right - bodyRect.left : null,
          textWidthDelta: linkRect.width - bodyRect.width,
          textStartDelta: bodyRect.left - linkRect.left,
        };
      }),
    );
    expect(mobileCardGeometry.length, "mobile Knowledge cards are present").toBeGreaterThan(0);
    for (const geometry of mobileCardGeometry) {
      expect(
        geometry.cardHeight,
        "mobile Knowledge card keeps its uniform height",
      ).toBeCloseTo(148, 1);
      expect(geometry.hasThumb, "thumbnail slot matches real image state").toBe(
        geometry.hasImageClass,
      );
      if (geometry.hasThumb) {
        const thumbWidth = requirePresent(geometry.thumbWidth, "mobile thumbnail width is unavailable");
        const thumbHeight = requirePresent(geometry.thumbHeight, "mobile thumbnail height is unavailable");
        expect(
          Math.abs(thumbWidth - thumbHeight),
          "mobile thumbnail stays square",
        ).toBeLessThanOrEqual(1);
        expect(thumbWidth, "mobile thumbnail remains compact").toBeGreaterThanOrEqual(80);
        expect(
          thumbWidth,
          "mobile thumbnail does not become a full-height strip",
        ).toBeLessThanOrEqual(88);
        expect(
          Math.abs(requirePresent(geometry.centerDelta, "mobile thumbnail center is unavailable")),
          "mobile thumbnail is vertically centered",
        ).toBeLessThanOrEqual(1);
        expect(
          requirePresent(geometry.bodyOverlap, "mobile thumbnail overlap is unavailable"),
          "mobile thumbnail does not overlap card content",
        ).toBeLessThanOrEqual(0);
      } else {
        expect(geometry.thumbWidth).toBeNull();
        expect(geometry.thumbHeight).toBeNull();
        expect(geometry.centerDelta).toBeNull();
        expect(geometry.bodyOverlap).toBeNull();
        expect(geometry.noImageClass, "text-only card declares no-image state").toBe(true);
        expect(
          geometry.textWidthDelta,
          "text-only card body expands across the card",
        ).toBeLessThanOrEqual(2);
        expect(
          geometry.textStartDelta,
          "text-only card body starts at the card edge",
        ).toBeLessThanOrEqual(1);
      }
    }
    const imageCard = page.locator(".kg-card.has-image").first();
    await expect(imageCard, "image failure fixture remains available").toBeAttached();
    const imageHref = await imageCard.locator(".kg-card-link").getAttribute("href");
    expect(imageHref, "image card has a stable detail href").toBeTruthy();
    const stableImageCard = page.locator(
      `.kg-card:has(.kg-card-link[href="${imageHref}"])`,
    );
    const bodyWidthBefore = await stableImageCard.locator(".kg-body").evaluate((body) =>
      body.getBoundingClientRect().width,
    );
    await stableImageCard.locator(".kg-thumb img").dispatchEvent("error");
    await expect(stableImageCard).toHaveClass(/no-image/);
    await expect(stableImageCard.locator(".kg-thumb")).toHaveCount(0);
    const bodyWidthAfter = await stableImageCard.locator(".kg-body").evaluate((body) =>
      body.getBoundingClientRect().width,
    );
    expect(bodyWidthAfter, "failed image releases the thumbnail column").toBeGreaterThan(
      bodyWidthBefore,
    );
    const tabbar = page.getByRole("navigation", { name: "Primary" });
    await expect(tabbar.getByRole("link", { name: /Knowledge/ })).toHaveClass(/active/);
    await expect(tabbar.getByRole("button", { name: /Menu/ })).not.toHaveClass(/active/);
    // Knowledge must not also appear inside the hamburger menu (no duplicate).
    await tabbar.getByRole("button", { name: /Menu/ }).click();
    await expect(page.locator("#site-menu").getByRole("link", { name: /Knowledge/ })).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth))
      .toBe(true);
  });

  test("Knowledge and detail likes hydrate, toggle idempotently, and roll back safely", async ({ page }) => {
    const stateById = new Map<string, { count: number; liked: boolean }>();
    const readBatches: string[][] = [];
    const mutations: Array<Record<string, unknown>> = [];
    const requestOrder: string[] = [];
    let identityRequests = 0;
    let failNextMutationStatus: 429 | 500 | "network" | undefined;
    let failNextMutationCode: "challenge_unavailable" | undefined;

    await page.addInitScript(() => {
      type ReactionTestWindow = Window & {
        __TECHDB_REACTION_SITE_KEY__?: string;
        __TECHDB_REACTION_TURNSTILE_LABEL__?: string | null;
        turnstile?: {
          ready(callback: () => void): void;
          render(
            container: HTMLElement,
            options: { callback: (token: string) => void },
          ): string;
          execute(widgetId: string): void;
          remove(widgetId: string): void;
        };
      };
      const target = window as ReactionTestWindow;
      const callbacks = new Map<string, (token: string) => void>();
      target.__TECHDB_REACTION_SITE_KEY__ = "1x00000000000000000000AA";
      target.turnstile = {
        ready(callback) {
          callback();
        },
        render(container, options) {
          target.__TECHDB_REACTION_TURNSTILE_LABEL__ = container.getAttribute("aria-label");
          callbacks.set("reaction-test-widget", options.callback);
          return "reaction-test-widget";
        },
        execute(widgetId) {
          queueMicrotask(() => callbacks.get(widgetId)?.("test-turnstile-token"));
        },
        remove(widgetId) {
          callbacks.delete(widgetId);
        },
      };
    });
    await page.route("**/api/reactions?*", async (route) => {
      const ids = new URL(route.request().url()).searchParams
        .get("ids")
        ?.split(",")
        .filter(Boolean) ?? [];
      readBatches.push(ids);
      const reactions = ids.map((id) => {
        const snapshot = stateById.get(id) ?? { count: 7, liked: false };
        stateById.set(id, snapshot);
        return { id, ...snapshot };
      });
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ reactions }),
      });
    });
    await mockReactionIdentity(page, () => {
      identityRequests += 1;
      requestOrder.push("identity");
    });
    await page.route(REACTION_MUTATION_URL_RE, async (route) => {
      if (await rejectMutationWithoutIdentity(route)) return;
      const id = decodeURIComponent(new URL(route.request().url()).pathname.split("/").pop() ?? "");
      const payload = route.request().postDataJSON() as Record<string, unknown>;
      requestOrder.push("mutation");
      mutations.push(payload);
      await new Promise((resolve) => setTimeout(resolve, 120));
      if (failNextMutationCode) {
        const code = failNextMutationCode;
        failNextMutationCode = undefined;
        await route.fulfill({
          status: 503,
          contentType: "application/json",
          body: JSON.stringify({
            error: {
              code,
              message: "Verification service unavailable",
            },
          }),
        });
        return;
      }
      if (failNextMutationStatus) {
        const status = failNextMutationStatus;
        failNextMutationStatus = undefined;
        if (status === "network") {
          await route.abort("failed");
          return;
        }
        await route.fulfill({
          status,
          contentType: "application/json",
          body: JSON.stringify({
            error: {
              code: status === 429 ? "rate_limited" : "mutation_failed",
              message: status === 429 ? "Too many requests" : "Mutation failed",
            },
          }),
        });
        return;
      }

      const current = stateById.get(id) ?? { count: 0, liked: false };
      const liked = payload.liked === true;
      const next = {
        liked,
        count: Math.max(0, current.count + (current.liked === liked ? 0 : liked ? 1 : -1)),
      };
      stateById.set(id, next);
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ reaction: { id, ...next } }),
      });
    });

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/");
    await expect(page.locator("[data-reaction-control]")).toHaveCount(0);
    await page.goto("/knowledge/");
    const cards = page.locator(".kg-card");
    const cardCount = await cards.count();
    expect(cardCount, "Knowledge exposes multiple likeable cards").toBeGreaterThan(1);
    const knowledgeExplainer = page.locator(".knowledge-reaction-note");
    await expect(knowledgeExplainer).toBeVisible();
    await expect(knowledgeExplainer.locator(".i18n-ja")).toContainText(
      "記事の保存・お気に入りではなく、Featured、Top 3、重要度、掲載順位には影響しません",
    );
    await expect(
      knowledgeExplainer.getByRole("link", { name: "仕組みとプライバシー" }),
    ).toBeVisible();
    await expect(page.locator("[data-reaction-button]:not(:disabled)")).toHaveCount(cardCount);
    const reactionLiveRegion = page.locator("#reaction-status-live");
    await expect(reactionLiveRegion).toHaveCount(1);
    await expect(reactionLiveRegion).toHaveAttribute("role", "status");
    await expect(reactionLiveRegion).toHaveAttribute("aria-live", "polite");
    await expect(reactionLiveRegion).toHaveAttribute("aria-atomic", "true");
    expect(readBatches.length, "count hydration uses bounded batches").toBe(
      Math.ceil(cardCount / 50),
    );
    expect(
      readBatches.every((batch) => batch.length > 0 && batch.length <= 50),
      "every count request stays within the API batch limit",
    ).toBe(true);

    const card = cards.first();
    const cardLink = card.locator(".kg-card-link");
    const detailHref = await cardLink.getAttribute("href");
    expect(detailHref, "Knowledge card links to an article detail").toBeTruthy();
    await expect(card.locator("a button")).toHaveCount(0);
    const control = card.locator("[data-reaction-control]");
    const button = control.locator("[data-reaction-button]");
    const count = control.locator("[data-reaction-count]");
    const cardTitleJa = (await card.locator(".kg-title .i18n-ja").innerText()).trim();
    const cardTitleEn = (await card.locator(".kg-title .i18n-en").innerText()).trim();
    const secondCard = cards.nth(1);
    const secondButton = secondCard.locator("[data-reaction-button]");
    const secondCardTitleJa = (
      await secondCard.locator(".kg-title .i18n-ja").innerText()
    ).trim();
    expect(secondCardTitleJa).not.toBe(cardTitleJa);
    await expect(button).toHaveAccessibleName(`いいね 記事: ${cardTitleJa} 7件`);
    await expect(secondButton).toHaveAccessibleName(`いいね 記事: ${secondCardTitleJa} 7件`);
    await expect(
      control.locator('.i18n-ja [data-reaction-article-prefix]'),
    ).toHaveAttribute("lang", "ja");
    await expect(
      control.locator('.i18n-en [data-reaction-article-prefix]'),
    ).toHaveAttribute("lang", "en");
    await expect(
      control.locator('.i18n-ja [data-reaction-article-title]'),
    ).toHaveAttribute(
      "lang",
      (await card.locator(".kg-title .i18n-ja").getAttribute("lang")) ?? "ja",
    );
    await expect(
      control.locator('.i18n-en [data-reaction-article-title]'),
    ).toHaveAttribute(
      "lang",
      (await card.locator(".kg-title .i18n-en").getAttribute("lang")) ?? "en",
    );
    const describedBy = (await button.getAttribute("aria-describedby"))?.split(/\s+/) ?? [];
    const contextId = describedBy.find((id) => id.endsWith("-context"));
    expect(contextId, "like button references its anonymous public reaction context").toBeTruthy();
    await expect(page.locator(`#${contextId}`)).toContainText(
      "匿名の公開いいねです。記事の保存・お気に入りではなく、Featured、Top 3、重要度、掲載順位には影響しません。",
    );
    await expect(control.locator("[data-reaction-visible-label] .i18n-ja")).toHaveText("いいね");
    await expect(control.locator("[data-reaction-visible-label] .i18n-en")).toBeHidden();
    await expect(button).toHaveAttribute("aria-pressed", "false");
    await expect(count).toHaveText("7");
    const buttonBox = await button.boundingBox();
    expect(buttonBox?.width, "card like target is at least 44px wide").toBeGreaterThanOrEqual(44);
    expect(buttonBox?.height, "card like target is at least 44px high").toBeGreaterThanOrEqual(44);
    const readyCardInsets = await card.evaluate((node) => {
      const title = node.querySelector<HTMLElement>(".kg-title");
      const source = node.querySelector<HTMLElement>(".kg-src");
      return {
        title: title ? Number.parseFloat(getComputedStyle(title).paddingRight) : -1,
        source: source ? Number.parseFloat(getComputedStyle(source).paddingRight) : -1,
      };
    });
    expect(readyCardInsets, "a ready like control reserves its overlay width").toEqual({
      title: 70,
      source: 70,
    });
    await cardLink.focus();
    await expect(cardLink).toBeFocused();
    const cardLinkFocus = await cardLink.evaluate((node) => {
      const style = getComputedStyle(node);
      return {
        style: style.outlineStyle,
        width: Number.parseFloat(style.outlineWidth),
        offset: Number.parseFloat(style.outlineOffset),
      };
    });
    expect(cardLinkFocus.style, "Knowledge card links retain a solid keyboard focus indicator").toBe(
      "solid",
    );
    expect(cardLinkFocus.width, "Knowledge card focus ring is at least 2px wide").toBeGreaterThanOrEqual(
      2,
    );
    expect(cardLinkFocus.offset, "Knowledge card focus ring clears the card edge").toBeGreaterThanOrEqual(
      2,
    );
    await cardLink.hover();
    await expect
      .poll(() =>
        card.evaluate((node) => Math.round(new DOMMatrix(getComputedStyle(node).transform).m42)),
      )
      .toBe(-2);
    expect(
      await cardLink.evaluate((node) => getComputedStyle(node).transform),
      "the whole card moves as one interaction group",
    ).toBe("none");

    await button.click();
    await expect(button).toHaveAttribute("aria-busy", "true");
    await expect(button).toHaveAttribute("aria-pressed", "true");
    await expect(count).toHaveText("8");
    await expect(button).toHaveAttribute("aria-busy", "false");
    await expect(control.locator("[data-reaction-status]")).toContainText("いいねしました。");
    expect(identityRequests, "identity is established once before the first mutation").toBe(1);
    expect(requestOrder.slice(0, 2)).toEqual(["identity", "mutation"]);
    expect(
      await page.evaluate(
        () =>
          (
            window as Window & {
              __TECHDB_REACTION_TURNSTILE_LABEL__?: string | null;
            }
          ).__TECHDB_REACTION_TURNSTILE_LABEL__,
      ),
      "Turnstile uses the active Japanese label",
    ).toBe("人間による操作の確認（ボット対策）");

    await button.focus();
    await page.keyboard.press("Space");
    await expect(button).toHaveAttribute("aria-busy", "true");
    await expect(button).toHaveAttribute("aria-pressed", "false");
    await expect(count).toHaveText("7");
    await expect(button).toHaveAttribute("aria-busy", "false");
    await expect(button).toBeFocused();

    failNextMutationStatus = 500;
    await button.click();
    await expect(button).toHaveAttribute("aria-busy", "true");
    await expect(count).toHaveText("8");
    await expect(button).toHaveAttribute("aria-busy", "false");
    await expect(button).toHaveAttribute("aria-pressed", "false");
    await expect(count).toHaveText("7");
    await expect(control.locator("[data-reaction-status]")).toContainText(
      "いいねを更新できませんでした。",
    );
    const reactionToast = page.locator("#reaction-error-toast");
    await expect(reactionToast).toBeVisible();
    await expect(reactionToast.locator("[data-reaction-toast-copy]")).toContainText(
      "いいねを更新できませんでした。",
    );
    await expect(reactionToast).not.toHaveAttribute("role", "status");
    await expect(reactionToast).not.toHaveAttribute("aria-live");
    await expect(reactionLiveRegion).toHaveText(
      "いいねを更新できませんでした。通信環境を確認して、もう一度お試しください。",
    );
    await expect(button).toBeFocused();
    await reactionToast.getByRole("button", { name: "通知を閉じる" }).click();
    await expect(reactionToast).toBeHidden();
    await expect(button).toBeFocused();

    failNextMutationStatus = 429;
    await button.click();
    await expect(button).toHaveAttribute("aria-busy", "false");
    await expect(button).toHaveAttribute("aria-pressed", "false");
    await expect(count).toHaveText("7");
    await expect(control.locator("[data-reaction-status]")).toContainText(
      "操作が多すぎます。",
    );
    await expect(reactionToast).toBeVisible();
    await expect(reactionToast.locator("[data-reaction-toast-copy]")).toContainText(
      "操作が多すぎます。",
    );

    failNextMutationCode = "challenge_unavailable";
    await button.click();
    await expect(button).toHaveAttribute("aria-busy", "false");
    await expect(button).toHaveAttribute("aria-pressed", "false");
    await expect(reactionToast.locator("[data-reaction-toast-copy]")).toContainText(
      "ボット対策の確認サービスを一時利用できません。",
    );

    expect(mutations.map((payload) => payload.liked)).toEqual([true, false, true, true, true]);
    expect(
      mutations.every(
        (payload) =>
          payload.turnstileToken === "test-turnstile-token" &&
          Object.keys(payload).sort().join(",") === "liked,turnstileToken",
      ),
      "each mutation carries only the desired state and one-time challenge token",
    ).toBe(true);

    await page.locator('.lang-btn[data-lang="en"]').click();
    await expect(button).toHaveAccessibleName(`Like Article: ${cardTitleEn} 7 likes`);
    await expect(control.locator("[data-reaction-visible-label] .i18n-ja")).toBeHidden();
    await expect(control.locator("[data-reaction-visible-label] .i18n-en")).toHaveText("Like");
    await expect(control.locator("[data-reaction-status]")).toContainText(
      "The verification service is temporarily unavailable.",
    );
    await expect(reactionToast.locator("[data-reaction-toast-copy]")).toContainText(
      "The verification service is temporarily unavailable.",
    );
    await reactionToast.getByRole("button", { name: "Dismiss notification" }).click();

    await page.setViewportSize({ width: 768, height: 900 });
    await expect(knowledgeExplainer).toBeVisible();
    const tabletCardBox = await card.boundingBox();
    const tabletButtonBox = await button.boundingBox();
    expect(tabletCardBox?.height, "Knowledge card keeps its tablet height").toBeCloseTo(152, 1);
    expect(tabletButtonBox?.width, "tablet like target is at least 44px wide").toBeGreaterThanOrEqual(
      44,
    );
    expect(tabletButtonBox?.height, "tablet like target is at least 44px high").toBeGreaterThanOrEqual(
      44,
    );
    expect(
      tabletButtonBox && tabletCardBox
        ? tabletButtonBox.x >= tabletCardBox.x &&
            tabletButtonBox.x + tabletButtonBox.width <= tabletCardBox.x + tabletCardBox.width
        : false,
      "tablet like target stays within the Knowledge card",
    ).toBe(true);
    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth))
      .toBe(true);

    await page.setViewportSize({ width: 390, height: 844 });
    await expect(knowledgeExplainer).toBeVisible();
    const cardBox = await card.boundingBox();
    const mobileButtonBox = await button.boundingBox();
    expect(cardBox?.height, "Knowledge card keeps its mobile height").toBeCloseTo(148, 1);
    expect(mobileButtonBox?.width, "mobile like target is at least 44px wide").toBeGreaterThanOrEqual(
      44,
    );
    expect(mobileButtonBox?.height, "mobile like target is at least 44px high").toBeGreaterThanOrEqual(
      44,
    );
    expect(
      mobileButtonBox && cardBox
        ? mobileButtonBox.x >= cardBox.x &&
            mobileButtonBox.x + mobileButtonBox.width <= cardBox.x + cardBox.width
        : false,
      "mobile like target stays within the Knowledge card",
    ).toBe(true);
    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth))
      .toBe(true);

    await page.setViewportSize({ width: 375, height: 667 });
    await expect(knowledgeExplainer).toBeVisible();
    failNextMutationStatus = "network";
    await button.click();
    await expect(button).toHaveAttribute("aria-busy", "false");
    await expect(button).toHaveAttribute("aria-pressed", "false");
    await expect(button).toBeFocused();
    await expect(reactionToast).toBeVisible();
    await expect(reactionToast.locator("[data-reaction-toast-copy]")).toContainText(
      "Check your connection",
    );
    expect(
      await page.evaluate(
        () =>
          (
            window as Window & {
              __TECHDB_REACTION_TURNSTILE_LABEL__?: string | null;
            }
          ).__TECHDB_REACTION_TURNSTILE_LABEL__,
      ),
      "Turnstile uses the active English label",
    ).toBe("Human verification");
    const [toastBox, tabbarBox] = await Promise.all([
      reactionToast.boundingBox(),
      page.locator(".mobile-tabbar").boundingBox(),
    ]);
    expect(toastBox, "reaction error toast has visible geometry").not.toBeNull();
    expect(tabbarBox, "mobile tabbar has visible geometry").not.toBeNull();
    expect(
      toastBox!.y + toastBox!.height,
      "reaction toast stays above the fixed mobile tabbar",
    ).toBeLessThanOrEqual(tabbarBox!.y + 1);
    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth))
      .toBe(true);
    await reactionToast.getByRole("button", { name: "Dismiss notification" }).click();

    await page.goto(detailHref!);
    const detailControl = page.locator(".ed-reaction-panel [data-reaction-control]");
    await expect(detailControl).toHaveCount(1);
    await expect(page.locator(".ed-action-strip [data-reaction-control]")).toHaveCount(0);
    await expect(page.locator(".ed-reaction-panel")).toBeVisible();
    const detailButton = detailControl.getByRole("button", { name: /Like/ });
    await expect(detailButton).toBeEnabled();
    await expect(detailButton).toHaveAttribute("aria-pressed", "false");
    await expect(detailControl.locator("[data-reaction-count]")).toHaveText("7");
    const detailButtonBox = await detailButton.boundingBox();
    expect(detailButtonBox?.width, "detail like target is at least 44px wide").toBeGreaterThanOrEqual(44);
    expect(detailButtonBox?.height, "detail like target is at least 44px high").toBeGreaterThanOrEqual(44);
    const reactionExplainer = page.locator("[data-reaction-explainer]");
    await expect(reactionExplainer).toBeVisible();
    await expect(reactionExplainer.locator("p > .i18n-en")).toContainText(
      "not saved articles or bookmarks",
    );
    const privacyLink = reactionExplainer.getByRole("link", {
      name: "How it works and privacy",
    });
    await expect(privacyLink).toHaveAttribute("href", "/privacy#anonymous-reactions");
    const actionTargetHeights = await page.locator(".ed-action-strip a, .ed-action-strip button").evaluateAll(
      (nodes) =>
        nodes
          .filter((node) => node instanceof HTMLElement && node.getClientRects().length > 0)
          .map((node) => node.getBoundingClientRect().height),
    );
    expect(actionTargetHeights.length, "detail action strip exposes interactive targets").toBeGreaterThan(0);
    expect(
      actionTargetHeights.every((height) => height >= 44),
      `detail action targets stay at least 44px high: ${JSON.stringify(actionTargetHeights)}`,
    ).toBe(true);

    await privacyLink.click();
    await expect(page).toHaveURL(/\/en\/privacy\/?#anonymous-reactions$/);
    const privacyTarget = page.locator("#anonymous-reactions");
    await expect(privacyTarget).toBeVisible();
    await expect
      .poll(async () => {
        const targetBox = await privacyTarget.boundingBox();
        const headerBox = await page.locator("header").boundingBox();
        return targetBox && headerBox ? targetBox.y - (headerBox.y + headerBox.height) : -1;
      })
      .toBeGreaterThanOrEqual(8);
    await expect(privacyTarget).toHaveCSS("border-color", /rgb/);
    await expect(page.locator('.privacy-rail a[href="#anonymous-reactions"] .i18n-en')).toHaveText(
      "Anonymous likes",
    );
  });

  test("a lost mutation response is reconciled as success from authoritative state", async ({
    page,
  }) => {
    const stateById = new Map<string, { count: number; liked: boolean }>();
    let targetId = "";
    let mutationApplied = false;
    let mutationRequests = 0;
    let reconciliationRequests = 0;

    await page.addInitScript(() => {
      type ReactionResponseLossWindow = Window & {
        __TECHDB_REACTION_SITE_KEY__?: string;
        turnstile?: {
          ready(callback: () => void): void;
          render(
            container: HTMLElement,
            options: { callback: (token: string) => void },
          ): string;
          execute(widgetId: string): void;
          remove(widgetId: string): void;
        };
      };
      const target = window as ReactionResponseLossWindow;
      let callback: ((token: string) => void) | undefined;
      target.__TECHDB_REACTION_SITE_KEY__ = "1x00000000000000000000AA";
      target.turnstile = {
        ready(readyCallback) {
          readyCallback();
        },
        render(_container, options) {
          callback = options.callback;
          return "reaction-response-loss-widget";
        },
        execute() {
          queueMicrotask(() => callback?.("reaction-response-loss-token"));
        },
        remove() {
          callback = undefined;
        },
      };
    });
    await page.route("**/api/reactions?*", async (route) => {
      const ids = new URL(route.request().url()).searchParams
        .get("ids")
        ?.split(",")
        .filter(Boolean) ?? [];
      if (mutationApplied && ids.length === 1 && ids[0] === targetId) {
        reconciliationRequests += 1;
      }
      const targetStillPending =
        mutationApplied &&
        ids.length === 1 &&
        ids[0] === targetId &&
        reconciliationRequests === 1;
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          reactions: ids.map((id) => ({
            id,
            ...(targetStillPending
              ? { count: 7, liked: false }
              : (stateById.get(id) ?? { count: 7, liked: false })),
          })),
        }),
      });
    });
    await mockReactionIdentity(page);
    await page.route(REACTION_MUTATION_URL_RE, async (route) => {
      if (await rejectMutationWithoutIdentity(route)) return;
      const id = decodeURIComponent(new URL(route.request().url()).pathname.split("/").pop() ?? "");
      mutationRequests += 1;
      stateById.set(id, { count: 8, liked: true });
      mutationApplied = true;
      await route.abort("failed");
    });

    await page.goto("/knowledge/");
    const control = page.locator("[data-reaction-control]").first();
    const button = control.locator("[data-reaction-button]");
    const count = control.locator("[data-reaction-count]");
    await expect(control).toHaveAttribute("data-state", "ready");
    targetId = (await control.getAttribute("data-entry-id")) ?? "";
    expect(targetId).toMatch(/^[a-f0-9]{16}$/);

    await button.click();
    await expect(button).toHaveAttribute("aria-busy", "false");
    await expect(button).toHaveAttribute("aria-pressed", "true");
    await expect(count).toHaveText("8");
    await expect(control.locator("[data-reaction-status]")).toHaveText("いいねしました。");
    await expect(page.locator("#reaction-status-live")).toHaveText("いいねしました。");
    await expect(page.locator("#reaction-error-toast")).toBeHidden();
    expect(mutationRequests).toBe(1);
    expect(reconciliationRequests).toBe(2);
  });

  test("a stale successful reconciliation cannot overwrite a newer like retry", async ({ page }) => {
    const stateById = new Map<string, { count: number; liked: boolean }>();
    let targetId = "";
    let mutationCount = 0;
    let releaseStaleRead!: () => void;
    let markStaleReadStarted!: () => void;
    const staleReadGate = new Promise<void>((resolve) => {
      releaseStaleRead = resolve;
    });
    const staleReadStarted = new Promise<void>((resolve) => {
      markStaleReadStarted = resolve;
    });

    await page.addInitScript(() => {
      type ReactionRaceWindow = Window & {
        __TECHDB_REACTION_SITE_KEY__?: string;
        turnstile?: {
          ready(callback: () => void): void;
          render(
            container: HTMLElement,
            options: { callback: (token: string) => void },
          ): string;
          execute(widgetId: string): void;
          remove(widgetId: string): void;
        };
      };
      const target = window as ReactionRaceWindow;
      let callback: ((token: string) => void) | undefined;
      target.__TECHDB_REACTION_SITE_KEY__ = "1x00000000000000000000AA";
      target.turnstile = {
        ready(readyCallback) {
          readyCallback();
        },
        render(_container, options) {
          callback = options.callback;
          return "reaction-race-widget";
        },
        execute() {
          queueMicrotask(() => callback?.("reaction-race-token"));
        },
        remove() {
          callback = undefined;
        },
      };
    });

    await page.route("**/api/reactions?*", async (route) => {
      const ids = new URL(route.request().url()).searchParams
        .get("ids")
        ?.split(",")
        .filter(Boolean) ?? [];
      if (
        targetId &&
        mutationCount === 1 &&
        ids.length === 1 &&
        ids[0] === targetId
      ) {
        markStaleReadStarted();
        await staleReadGate;
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            reactions: [{ id: targetId, count: 7, liked: false }],
          }),
        });
        return;
      }

      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          reactions: ids.map((id) => ({
            id,
            ...(stateById.get(id) ?? { count: 7, liked: false }),
          })),
        }),
      });
    });
    await mockReactionIdentity(page);
    await page.route(REACTION_MUTATION_URL_RE, async (route) => {
      if (await rejectMutationWithoutIdentity(route)) return;
      const id = decodeURIComponent(new URL(route.request().url()).pathname.split("/").pop() ?? "");
      mutationCount += 1;
      if (mutationCount === 1) {
        await route.fulfill({
          status: 503,
          contentType: "application/json",
          body: JSON.stringify({
            error: { code: "mutation_failed", message: "Mutation failed" },
          }),
        });
        return;
      }

      const next = { count: 8, liked: true };
      stateById.set(id, next);
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ reaction: { id, ...next } }),
      });
    });

    await page.goto("/knowledge/");
    const control = page.locator("[data-reaction-control]").first();
    const button = control.locator("[data-reaction-button]");
    const count = control.locator("[data-reaction-count]");
    await expect(control).toHaveAttribute("data-state", "ready");
    targetId = (await control.getAttribute("data-entry-id")) ?? "";
    expect(targetId).toMatch(/^[a-f0-9]{16}$/);

    await button.click();
    await staleReadStarted;
    await expect(button).toHaveAttribute("aria-busy", "false");
    await expect(button).toHaveAttribute("aria-pressed", "false");
    await expect(count).toHaveText("7");

    await button.click();
    await expect(button).toHaveAttribute("aria-busy", "false");
    await expect(button).toHaveAttribute("aria-pressed", "true");
    await expect(count).toHaveText("8");

    releaseStaleRead();
    await page.waitForTimeout(100);
    await expect(button).toHaveAttribute("aria-busy", "false");
    await expect(button).toHaveAttribute("aria-pressed", "true");
    await expect(count).toHaveText("8");
    await expect(page.locator("#reaction-error-toast")).toBeHidden();
    expect(mutationCount).toBe(2);
  });

  test("a stale successful reconciliation cannot revive controls after service shutdown", async ({
    page,
  }) => {
    let firstId = "";
    let secondId = "";
    let firstMutationFailed = false;
    let releaseStaleRead!: () => void;
    let markStaleReadStarted!: () => void;
    const staleReadGate = new Promise<void>((resolve) => {
      releaseStaleRead = resolve;
    });
    const staleReadStarted = new Promise<void>((resolve) => {
      markStaleReadStarted = resolve;
    });

    await page.addInitScript(() => {
      type ReactionShutdownWindow = Window & {
        __TECHDB_REACTION_SITE_KEY__?: string;
        turnstile?: {
          ready(callback: () => void): void;
          render(
            container: HTMLElement,
            options: { callback: (token: string) => void },
          ): string;
          execute(widgetId: string): void;
          remove(widgetId: string): void;
        };
      };
      const target = window as ReactionShutdownWindow;
      let callback: ((token: string) => void) | undefined;
      target.__TECHDB_REACTION_SITE_KEY__ = "1x00000000000000000000AA";
      target.turnstile = {
        ready(readyCallback) {
          readyCallback();
        },
        render(_container, options) {
          callback = options.callback;
          return "reaction-shutdown-widget";
        },
        execute() {
          queueMicrotask(() => callback?.("reaction-shutdown-token"));
        },
        remove() {
          callback = undefined;
        },
      };
    });

    await page.route("**/api/reactions?*", async (route) => {
      const ids = new URL(route.request().url()).searchParams
        .get("ids")
        ?.split(",")
        .filter(Boolean) ?? [];
      if (
        firstMutationFailed &&
        firstId &&
        ids.length === 1 &&
        ids[0] === firstId
      ) {
        markStaleReadStarted();
        await staleReadGate;
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            reactions: [{ id: firstId, count: 8, liked: true }],
          }),
        });
        return;
      }

      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          reactions: ids.map((id) => ({ id, count: 7, liked: false })),
        }),
      });
    });
    await mockReactionIdentity(page);
    await page.route(REACTION_MUTATION_URL_RE, async (route) => {
      if (await rejectMutationWithoutIdentity(route)) return;
      const id = decodeURIComponent(new URL(route.request().url()).pathname.split("/").pop() ?? "");
      if (id === firstId) {
        firstMutationFailed = true;
        await route.fulfill({
          status: 500,
          contentType: "application/json",
          body: JSON.stringify({
            error: { code: "mutation_failed", message: "Mutation failed" },
          }),
        });
        return;
      }

      expect(id).toBe(secondId);
      await route.fulfill({
        status: 503,
        contentType: "application/json",
        body: JSON.stringify({
          error: { code: "service_unavailable", message: "Unavailable" },
        }),
      });
    });

    await page.goto("/knowledge/");
    const controls = page.locator("[data-reaction-control]");
    expect(await controls.count()).toBeGreaterThanOrEqual(2);
    const firstControl = controls.nth(0);
    const secondControl = controls.nth(1);
    const firstButton = firstControl.locator("[data-reaction-button]");
    const secondButton = secondControl.locator("[data-reaction-button]");
    await expect(firstControl).toHaveAttribute("data-state", "ready");
    await expect(secondControl).toHaveAttribute("data-state", "ready");
    firstId = (await firstControl.getAttribute("data-entry-id")) ?? "";
    secondId = (await secondControl.getAttribute("data-entry-id")) ?? "";
    expect(firstId).toMatch(/^[a-f0-9]{16}$/);
    expect(secondId).toMatch(/^[a-f0-9]{16}$/);
    expect(secondId).not.toBe(firstId);

    await firstButton.click();
    await staleReadStarted;
    await expect(firstButton).toHaveAttribute("aria-busy", "false");

    await secondButton.click();
    await expect(page.locator("[data-reaction-control]:visible")).toHaveCount(0);
    await expect(page.locator(".knowledge-reaction-note")).toBeHidden();

    releaseStaleRead();
    await page.waitForTimeout(100);
    await expect(firstControl).toHaveAttribute("data-state", "unavailable");
    await expect(firstControl).toHaveAttribute("aria-hidden", "true");
    await expect(page.locator("[data-reaction-control]:visible")).toHaveCount(0);
    await expect(page.getByRole("button", { name: /いいね/ })).toHaveCount(0);
  });

  test("failed mutation reconciliation reports within one bounded deadline", async ({ page }) => {
    await page.addInitScript(() => {
      type ReactionDeadlineWindow = Window & {
        __TECHDB_REACTION_SITE_KEY__?: string;
        __TECHDB_REACTION_RECONCILIATION_READS__?: number;
        turnstile?: {
          ready(callback: () => void): void;
          render(
            container: HTMLElement,
            options: { callback: (token: string) => void },
          ): string;
          execute(widgetId: string): void;
          remove(widgetId: string): void;
        };
      };
      const target = window as ReactionDeadlineWindow;
      const nativeFetch = window.fetch.bind(window);
      let mutationAttempted = false;
      let turnstileCallback: ((token: string) => void) | undefined;
      target.__TECHDB_REACTION_SITE_KEY__ = "1x00000000000000000000AA";
      target.__TECHDB_REACTION_RECONCILIATION_READS__ = 0;
      target.turnstile = {
        ready(callback) {
          callback();
        },
        render(_container, options) {
          turnstileCallback = options.callback;
          return "reaction-deadline-widget";
        },
        execute() {
          queueMicrotask(() => turnstileCallback?.("reaction-deadline-token"));
        },
        remove() {
          turnstileCallback = undefined;
        },
      };
      window.fetch = async (input, init = {}) => {
        const requestUrl = input instanceof Request ? input.url : String(input);
        const url = new URL(requestUrl, window.location.origin);
        if (!url.pathname.startsWith("/api/reactions")) {
          return nativeFetch(input, init);
        }
        if (url.pathname === "/api/reactions/identity") {
          return new Response(JSON.stringify({ identity: { ready: true } }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        }
        if (init.method === "PUT") {
          mutationAttempted = true;
          throw new TypeError("mutation response lost");
        }

        const ids = url.searchParams.get("ids")?.split(",").filter(Boolean) ?? [];
        if (mutationAttempted && ids.length === 1) {
          target.__TECHDB_REACTION_RECONCILIATION_READS__ =
            (target.__TECHDB_REACTION_RECONCILIATION_READS__ ?? 0) + 1;
          return new Promise<Response>((_resolve, reject) => {
            const rejectAborted = () => reject(new DOMException("Aborted", "AbortError"));
            if (init.signal?.aborted) rejectAborted();
            else init.signal?.addEventListener("abort", rejectAborted, { once: true });
          });
        }
        return new Response(
          JSON.stringify({
            reactions: ids.map((id) => ({ id, count: 7, liked: false })),
          }),
          {
            status: 200,
            headers: { "Content-Type": "application/json" },
          },
        );
      };
    });

    await page.goto("/knowledge/");
    const control = page.locator("[data-reaction-control]").first();
    const button = control.locator("[data-reaction-button]");
    const toast = page.locator("#reaction-error-toast");
    await expect(control).toHaveAttribute("data-state", "ready");

    await button.click();
    const startedAt = Date.now();
    await expect(toast).toBeVisible({ timeout: 7_000 });
    expect(
      Date.now() - startedAt,
      "reconciliation uses one deadline instead of stacking request timeouts",
    ).toBeLessThan(6_500);
    await expect(control.locator("[data-reaction-status]")).toContainText(
      "いいねを更新できませんでした。",
    );
    const reads = await page.evaluate(
      () =>
        (
          window as Window & {
            __TECHDB_REACTION_RECONCILIATION_READS__?: number;
          }
        ).__TECHDB_REACTION_RECONCILIATION_READS__ ?? 0,
    );
    expect(reads).toBeGreaterThanOrEqual(2);
    expect(reads).toBeLessThanOrEqual(4);
  });

  test("large like counts stay compact without losing the exact accessible value", async ({ page }) => {
    await page.addInitScript(() => {
      (window as Window & { __TECHDB_REACTION_SITE_KEY__?: string })
        .__TECHDB_REACTION_SITE_KEY__ = "1x00000000000000000000AA";
    });
    await page.route("**/api/reactions?*", async (route) => {
      const ids = new URL(route.request().url()).searchParams.get("ids")?.split(",") ?? [];
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          reactions: ids.filter(Boolean).map((id) => ({
            id,
            liked: false,
            count: 999_999,
          })),
        }),
      });
    });

    await page.goto("/knowledge/");
    const control = page.locator("[data-reaction-control]").first();
    await expect(control).toHaveAttribute("data-state", "ready");
    await expect(control.locator("[data-reaction-count]")).toHaveText("1M");
    await expect(control.locator("[data-reaction-count-exact]")).toHaveText("999,999件");
    await expect(control.getByRole("button")).toHaveAccessibleName(/999,999件/);

    await page.locator('.lang-btn[data-lang="en"]').click();
    await expect(control.locator("[data-reaction-count]")).toHaveText("1M");
    await expect(control.locator("[data-reaction-count-exact]")).toHaveText("999,999 likes");
    await expect(control.getByRole("button")).toHaveAccessibleName(/999,999 likes/);
  });

  test("like controls fail closed without public configuration or API availability", async ({ page }) => {
    let apiRequests = 0;
    await page.route("**/api/reactions?*", async (route) => {
      apiRequests += 1;
      await route.fulfill({
        status: 503,
        contentType: "application/json",
        body: JSON.stringify({
          error: { code: "service_not_configured", message: "Unavailable" },
        }),
      });
    });

    await page.goto("/knowledge/");
    const controls = page.locator("[data-reaction-control]");
    const controlCount = await controls.count();
    expect(controlCount, "Knowledge exposes reaction controls").toBeGreaterThan(0);
    const unavailableControl = controls.first();
    const unavailableButton = unavailableControl.locator("[data-reaction-button]");
    await expect(unavailableControl).toHaveAttribute("data-state", "unavailable");
    await expect(unavailableControl).toHaveAttribute("aria-hidden", "true");
    await expect(unavailableControl).toBeHidden();
    await expect(unavailableButton).toBeDisabled();
    await expect(page.getByRole("button", { name: /いいね/ })).toHaveCount(0);
    await expect(page.locator(".knowledge-reaction-note")).toBeHidden();
    expect(apiRequests, "missing public site key prevents API traffic").toBe(0);

    const unavailableCard = unavailableControl.locator("xpath=ancestor::article[1]");
    const unavailableCardInsets = await unavailableCard.evaluate((node) => {
      const title = node.querySelector<HTMLElement>(".kg-title");
      const source = node.querySelector<HTMLElement>(".kg-src");
      return {
        title: title ? Number.parseFloat(getComputedStyle(title).paddingRight) : -1,
        source: source ? Number.parseFloat(getComputedStyle(source).paddingRight) : -1,
      };
    });
    expect(
      unavailableCardInsets,
      "an unavailable optional control releases the card title and source width",
    ).toEqual({ title: 0, source: 0 });
    const unavailableHref = await unavailableCard.locator(".kg-card-link").getAttribute("href");
    expect(unavailableHref, "unavailable card still has its article destination").toBeTruthy();
    await unavailableCard.locator(".kg-card-link").click();
    await page.waitForURL((url) => url.pathname === unavailableHref);

    await page.addInitScript(() => {
      (window as Window & { __TECHDB_REACTION_SITE_KEY__?: string })
        .__TECHDB_REACTION_SITE_KEY__ = "1x00000000000000000000AA";
    });
    await page.goto("/knowledge/");
    await expect
      .poll(() => apiRequests, { message: "configured controls attempt count hydration" })
      .toBeGreaterThan(0);
    await expect(page.locator("[data-reaction-button]:disabled")).toHaveCount(controlCount);
    await expect(page.locator("[data-reaction-control]:visible")).toHaveCount(0);
    await expect(page.getByRole("button", { name: /いいね/ })).toHaveCount(0);
    await expect(page.locator(".knowledge-reaction-note")).toBeHidden();
    expect(apiRequests, "a permanent count failure stops later hydration batches").toBe(1);
  });

  test("permanent reaction service failures remove controls without blocking article navigation", async ({ page }) => {
    let identityRequests = 0;
    let mutationRequests = 0;
    await page.addInitScript(() => {
      type ReactionFailureWindow = Window & {
        __TECHDB_REACTION_SITE_KEY__?: string;
        turnstile?: {
          ready(callback: () => void): void;
          render(
            container: HTMLElement,
            options: { callback: (token: string) => void },
          ): string;
          execute(widgetId: string): void;
          remove(widgetId: string): void;
        };
      };
      const target = window as ReactionFailureWindow;
      let callback: ((token: string) => void) | undefined;
      target.__TECHDB_REACTION_SITE_KEY__ = "1x00000000000000000000AA";
      target.turnstile = {
        ready(readyCallback) {
          readyCallback();
        },
        render(_container, options) {
          callback = options.callback;
          return "reaction-permanent-failure-widget";
        },
        execute() {
          queueMicrotask(() => callback?.("reaction-permanent-failure-token"));
        },
        remove() {
          callback = undefined;
        },
      };
    });
    await page.route("**/api/reactions?*", async (route) => {
      const ids = new URL(route.request().url()).searchParams.get("ids")?.split(",") ?? [];
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          reactions: ids.filter(Boolean).map((id) => ({ id, liked: false, count: 7 })),
        }),
      });
    });
    await mockReactionIdentity(page, () => {
      identityRequests += 1;
    });
    await page.route(REACTION_MUTATION_URL_RE, async (route) => {
      if (await rejectMutationWithoutIdentity(route)) return;
      mutationRequests += 1;
      await route.fulfill({
        status: 503,
        contentType: "application/json",
        body: JSON.stringify({
          error: { code: "service_unavailable", message: "Unavailable" },
        }),
      });
    });

    await page.goto("/knowledge/");
    const control = page.locator("[data-reaction-control]").first();
    const button = control.locator("[data-reaction-button]");
    const card = control.locator("xpath=ancestor::article[1]");
    const cardLink = card.locator(".kg-card-link");
    await expect(control).toHaveAttribute("data-state", "ready");
    await button.focus();
    await button.click();

    await expect(page.locator("[data-reaction-control]:visible")).toHaveCount(0);
    await expect(page.locator(".knowledge-reaction-note")).toBeHidden();
    await expect(page.getByRole("button", { name: /いいね/ })).toHaveCount(0);
    await expect(cardLink).toBeFocused();
    expect(identityRequests).toBe(1);
    expect(mutationRequests).toBe(1);

    const detailHref = await cardLink.getAttribute("href");
    expect(detailHref, "the unavailable control releases the article link").toBeTruthy();
    await cardLink.click();
    await page.waitForURL((url) => url.pathname === detailHref);
  });

  test("reconciliation service failure restores focus to the affected article link", async ({
    page,
  }) => {
    let mutationFailed = false;
    let reconciliationRequests = 0;
    await page.addInitScript(() => {
      type ReactionFailureWindow = Window & {
        __TECHDB_REACTION_SITE_KEY__?: string;
        turnstile?: {
          ready(callback: () => void): void;
          render(
            container: HTMLElement,
            options: { callback: (token: string) => void },
          ): string;
          execute(widgetId: string): void;
          remove(widgetId: string): void;
        };
      };
      const target = window as ReactionFailureWindow;
      let callback: ((token: string) => void) | undefined;
      target.__TECHDB_REACTION_SITE_KEY__ = "1x00000000000000000000AA";
      target.turnstile = {
        ready(readyCallback) {
          readyCallback();
        },
        render(_container, options) {
          callback = options.callback;
          return "reaction-reconciliation-failure-widget";
        },
        execute() {
          queueMicrotask(() => callback?.("reaction-reconciliation-failure-token"));
        },
        remove() {
          callback = undefined;
        },
      };
    });
    await page.route("**/api/reactions?*", async (route) => {
      const ids = new URL(route.request().url()).searchParams.get("ids")?.split(",") ?? [];
      if (mutationFailed && ids.length === 1) {
        reconciliationRequests += 1;
        await route.fulfill({
          status: 503,
          contentType: "application/json",
          body: JSON.stringify({
            error: { code: "service_unavailable", message: "Unavailable" },
          }),
        });
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          reactions: ids.filter(Boolean).map((id) => ({ id, liked: false, count: 7 })),
        }),
      });
    });
    await mockReactionIdentity(page);
    await page.route(REACTION_MUTATION_URL_RE, async (route) => {
      if (await rejectMutationWithoutIdentity(route)) return;
      mutationFailed = true;
      await route.fulfill({
        status: 500,
        contentType: "application/json",
        body: JSON.stringify({
          error: { code: "mutation_failed", message: "Mutation failed" },
        }),
      });
    });

    await page.goto("/knowledge/");
    const control = page.locator("[data-reaction-control]").first();
    const button = control.locator("[data-reaction-button]");
    const card = control.locator("xpath=ancestor::article[1]");
    const cardLink = card.locator(".kg-card-link");
    await expect(control).toHaveAttribute("data-state", "ready");
    await button.focus();
    await button.click();

    await expect(page.locator("[data-reaction-control]:visible")).toHaveCount(0);
    await expect(cardLink).toBeFocused();
    const reactionToast = page.locator("#reaction-error-toast");
    await expect(reactionToast).toBeVisible();
    await expect(reactionToast.locator("[data-reaction-toast-copy]")).toContainText(
      "いいね機能を一時的に利用できません。",
    );
    expect(reconciliationRequests).toBe(1);
  });

  test("stale batched hydration cannot restore controls after a permanent service failure", async ({
    page,
  }) => {
    let batchRequests = 0;
    let delayedBatchCompleted = false;
    let releaseDelayedBatch!: () => void;
    let markDelayedBatchStarted!: () => void;
    const delayedBatchGate = new Promise<void>((resolve) => {
      releaseDelayedBatch = resolve;
    });
    const delayedBatchStarted = new Promise<void>((resolve) => {
      markDelayedBatchStarted = resolve;
    });

    await page.addInitScript(() => {
      type ReactionGenerationWindow = Window & {
        __TECHDB_REACTION_SITE_KEY__?: string;
        turnstile?: {
          ready(callback: () => void): void;
          render(
            container: HTMLElement,
            options: { callback: (token: string) => void },
          ): string;
          execute(widgetId: string): void;
          remove(widgetId: string): void;
        };
      };
      const target = window as ReactionGenerationWindow;
      let callback: ((token: string) => void) | undefined;
      target.__TECHDB_REACTION_SITE_KEY__ = "1x00000000000000000000AA";
      target.turnstile = {
        ready(readyCallback) {
          readyCallback();
        },
        render(_container, options) {
          callback = options.callback;
          return "reaction-generation-widget";
        },
        execute() {
          queueMicrotask(() => callback?.("reaction-generation-token"));
        },
        remove() {
          callback = undefined;
        },
      };
    });
    await page.route("**/api/reactions?*", async (route) => {
      const requestNumber = ++batchRequests;
      const ids = new URL(route.request().url()).searchParams
        .get("ids")
        ?.split(",")
        .filter(Boolean) ?? [];
      if (requestNumber === 2) {
        markDelayedBatchStarted();
        await delayedBatchGate;
      }
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          reactions: ids.map((id) => ({ id, liked: false, count: 7 })),
        }),
      });
      if (requestNumber === 2) delayedBatchCompleted = true;
    });
    await mockReactionIdentity(page);
    await page.route(REACTION_MUTATION_URL_RE, async (route) => {
      if (await rejectMutationWithoutIdentity(route)) return;
      await route.fulfill({
        status: 503,
        contentType: "application/json",
        body: JSON.stringify({
          error: { code: "service_unavailable", message: "Unavailable" },
        }),
      });
    });

    await page.goto("/knowledge/");
    const controls = page.locator("[data-reaction-control]");
    const controlCount = await controls.count();
    expect(controlCount, "the corpus exercises more than one hydration batch").toBeGreaterThan(50);
    const firstControl = controls.first();
    const firstButton = firstControl.locator("[data-reaction-button]");
    await expect(firstControl).toHaveAttribute("data-state", "ready");
    await delayedBatchStarted;

    await firstButton.click();
    await expect(page.locator("[data-reaction-control]:visible")).toHaveCount(0);
    await expect(page.locator(".knowledge-reaction-note")).toBeHidden();

    releaseDelayedBatch();
    await expect
      .poll(() => delayedBatchCompleted, { message: "the stale hydration request completed" })
      .toBe(true);
    await page.waitForTimeout(100);
    await expect(
      page.locator('[data-reaction-control][data-state="unavailable"]'),
    ).toHaveCount(controlCount);
    await expect(page.locator('[data-reaction-control][data-state="ready"]')).toHaveCount(0);
    await expect(page.locator("[data-reaction-control]:visible")).toHaveCount(0);
    await expect(page.locator(".knowledge-reaction-note")).toBeHidden();
  });

  test("anonymous identity bootstrap is serialized across same-origin tabs", async ({ page, context }) => {
    let activeIdentityRequests = 0;
    let maxActiveIdentityRequests = 0;
    let identityRequests = 0;
    let mutationRequests = 0;
    const stateById = new Map<string, { count: number; liked: boolean }>();

    await context.addInitScript(() => {
      type ReactionLockWindow = Window & {
        __TECHDB_REACTION_SITE_KEY__?: string;
        turnstile?: {
          ready(callback: () => void): void;
          render(
            container: HTMLElement,
            options: { callback: (token: string) => void },
          ): string;
          execute(widgetId: string): void;
          remove(widgetId: string): void;
        };
      };
      const target = window as ReactionLockWindow;
      let callback: ((token: string) => void) | undefined;
      target.__TECHDB_REACTION_SITE_KEY__ = "1x00000000000000000000AA";
      target.turnstile = {
        ready(readyCallback) {
          readyCallback();
        },
        render(_container, options) {
          callback = options.callback;
          return "reaction-lock-widget";
        },
        execute() {
          queueMicrotask(() => callback?.("reaction-lock-token"));
        },
        remove() {
          callback = undefined;
        },
      };
    });
    await context.route("**/api/reactions?*", async (route) => {
      const ids = new URL(route.request().url()).searchParams.get("ids")?.split(",") ?? [];
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          reactions: ids.filter(Boolean).map((id) => ({
            id,
            ...(stateById.get(id) ?? { count: 7, liked: false }),
          })),
        }),
      });
    });
    await context.route("**/api/reactions/identity", async (route) => {
      identityRequests += 1;
      activeIdentityRequests += 1;
      maxActiveIdentityRequests = Math.max(
        maxActiveIdentityRequests,
        activeIdentityRequests,
      );
      await new Promise((resolve) => setTimeout(resolve, 120));
      activeIdentityRequests -= 1;
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        headers: {
          "Set-Cookie":
            `${REACTION_VOTER_COOKIE_NAME}=22222222-2222-4222-8222-222222222222; Path=/; HttpOnly; Secure; SameSite=Lax`,
        },
        body: JSON.stringify({ identity: { ready: true } }),
      });
    });
    await context.route(REACTION_MUTATION_URL_RE, async (route) => {
      if (await rejectMutationWithoutIdentity(route)) return;
      mutationRequests += 1;
      const id = decodeURIComponent(new URL(route.request().url()).pathname.split("/").pop() ?? "");
      const current = stateById.get(id) ?? { count: 7, liked: false };
      const next = current.liked ? current : { count: current.count + 1, liked: true };
      stateById.set(id, next);
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ reaction: { id, ...next } }),
      });
    });

    const secondPage = await context.newPage();
    await Promise.all([page.goto("/knowledge/"), secondPage.goto("/knowledge/")]);
    expect(
      await page.evaluate(() => "locks" in navigator),
      "Chromium exposes the Web Locks API used for same-origin identity serialization",
    ).toBe(true);
    const firstButton = page.locator("[data-reaction-button]").first();
    const secondButton = secondPage.locator("[data-reaction-button]").first();
    await expect(firstButton).toBeEnabled();
    await expect(secondButton).toBeEnabled();

    await Promise.all([firstButton.click(), secondButton.click()]);
    await expect(firstButton).toHaveAttribute("aria-busy", "false");
    await expect(secondButton).toHaveAttribute("aria-busy", "false");
    await expect(firstButton).toHaveAttribute("aria-pressed", "true");
    await expect(secondButton).toHaveAttribute("aria-pressed", "true");
    expect(identityRequests, "each tab confirms the shared cookie exactly once").toBe(2);
    expect(
      maxActiveIdentityRequests,
      "the Web Lock prevents concurrent identity bootstrap requests",
    ).toBe(1);
    expect(mutationRequests).toBe(2);
    await secondPage.close();
  });

  test("Turnstile script loading recovers on the next like attempt", async ({ page }) => {
    let scriptRequests = 0;
    let mutationRequests = 0;
    await page.addInitScript(() => {
      (window as Window & { __TECHDB_REACTION_SITE_KEY__?: string })
        .__TECHDB_REACTION_SITE_KEY__ = "1x00000000000000000000AA";
    });
    await page.route("https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit", async (route) => {
      scriptRequests += 1;
      if (scriptRequests === 1) {
        await route.abort("failed");
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: "application/javascript",
        body: `
          (() => {
            let callback;
            window.turnstile = {
              ready(readyCallback) { readyCallback(); },
              render(_container, options) {
                callback = options.callback;
                return "retry-widget";
              },
              execute() { queueMicrotask(() => callback?.("retry-token")); },
              remove() {}
            };
          })();
        `,
      });
    });
    await page.route("**/api/reactions?*", async (route) => {
      const ids = new URL(route.request().url()).searchParams.get("ids")?.split(",") ?? [];
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          reactions: ids.filter(Boolean).map((id) => ({ id, liked: false, count: 7 })),
        }),
      });
    });
    await mockReactionIdentity(page);
    await page.route(REACTION_MUTATION_URL_RE, async (route) => {
      if (await rejectMutationWithoutIdentity(route)) return;
      mutationRequests += 1;
      const id = decodeURIComponent(new URL(route.request().url()).pathname.split("/").pop() ?? "");
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ reaction: { id, liked: true, count: 8 } }),
      });
    });

    await page.goto("/knowledge/");
    const control = page.locator("[data-reaction-control]").first();
    const button = control.locator("[data-reaction-button]");
    await expect(button).toBeEnabled();

    await button.click();
    await expect(button).toHaveAttribute("aria-busy", "false");
    await expect(button).toHaveAttribute("aria-pressed", "false");
    await expect(control.locator("[data-reaction-status]")).toContainText(
      "ボット対策の確認を完了できませんでした。",
    );
    await expect(page.locator("#reaction-error-toast")).toBeVisible();
    await expect(
      page.locator("#reaction-error-toast [data-reaction-toast-copy]"),
    ).toContainText("ボット対策の確認を完了できませんでした。");
    expect(scriptRequests).toBe(1);
    expect(mutationRequests).toBe(0);
    await expect(page.locator('script[data-techdb-turnstile-loader="true"]')).toHaveCount(0);

    await button.click();
    await expect(button).toHaveAttribute("aria-busy", "false");
    await expect(button).toHaveAttribute("aria-pressed", "true");
    await expect(control.locator("[data-reaction-count]")).toHaveText("8");
    expect(scriptRequests).toBe(2);
    expect(mutationRequests).toBe(1);
  });

  test("glossary is a menu destination with working search filter", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });

    // Glossary is a SECONDARY destination: it lives in the hamburger menu
    // (#site-menu navItems), not in the header explore switcher (R-015).
    await page.goto("/");
    await expect(page.locator("header .nav-shortcut", { hasText: "Glossary" })).toHaveCount(0);
    await page.locator("header .menu-trigger").click();
    const menuLink = page.locator("#site-menu").getByRole("link", { name: /Glossary/ });
    await expect(menuLink).toBeVisible();
    await menuLink.click();
    await expect(page).toHaveURL(/\/glossary\/?$/);

    // Lane page must NOT show the Timeline category sidebar (aside.left).
    await expect(page.locator(".layout aside.left")).toHaveCount(0);
    await expect(page.locator(".layout.lane-layout")).toBeVisible();

    // Hero + term cards + category groups render.
    await expect(page.locator("#glossary-heading")).toBeVisible();
    await expect(page.locator(".page-hero-metric-detail")).toHaveCount(3);
    await expect(page.locator('[data-metric-scope="glossary-topic-groups"]')).toContainText("用語分類");
    await expect(page.locator('[data-metric-scope="glossary-editorial-picks"]')).toContainText(
      "編集マーク付き・期間集計なし",
    );
    const cards = page.locator("[data-gl-term]");
    const totalCards = await cards.count();
    expect(totalCards, "glossary renders term cards").toBeGreaterThan(20);
    const groups = page.locator("[data-gl-group]");
    expect(await groups.count(), "glossary groups terms by category").toBeGreaterThan(1);

    // Decorative hero illustration + a category icon tile on every card.
    await expect(page.locator(".gl-hero-art")).toBeVisible();
    expect(
      await page.locator('[data-view-panel="category"] .gl-card .gl-icon').count(),
      "every category-view card has an icon tile",
    ).toBeGreaterThan(20);

    // Both view panels exist in the DOM but only the active one is RENDERED.
    // (Regression guard: a class-level `display` must not defeat [hidden], or
    // both panels show at once and the toggle becomes a no-op.)
    const renderedCards = () =>
      cards.evaluateAll((els) => els.filter((e) => (e as HTMLElement).offsetParent !== null).length);
    const catTerms = await page.locator('[data-view-panel="category"] [data-gl-term]').count();
    expect(await renderedCards(), "only the category panel renders by default").toBe(catTerms);

    // A-Z 目次: an alphabetical index bar with jump links.
    const azLinks = page.locator(".gl-az a[data-az-letter]");
    expect(await azLinks.count(), "A-Z index exposes jump links").toBeGreaterThan(5);

    // Toggle to A-Z view: category panel hides, alphabetical panel shows, and
    // the rendered card count stays at one panel's worth (not doubled).
    await page.locator('[data-view-btn="alpha"]').click();
    await expect(page.locator('[data-view-panel="alpha"]')).toBeVisible();
    await expect(page.locator('[data-view-panel="category"]')).toBeHidden();
    expect(await renderedCards(), "only the alpha panel renders after toggle").toBe(catTerms);

    // Clicking an A-Z letter scrolls its letter section into view.
    const firstLetter = await azLinks.first().getAttribute("data-az-letter");
    await azLinks.first().click();
    await expect(page.locator(`#gl-az-${firstLetter}`)).toBeVisible();

    // Search filters down to matching terms (visually, not just by attribute).
    const search = page.locator("#glossary-search");
    await search.fill("harness");
    await expect.poll(renderedCards).toBeLessThan(catTerms);
    await expect.poll(renderedCards).toBeGreaterThan(0);

    // No matches shows an explicit empty state.
    await search.fill("zzzznotarealterm");
    await expect(page.locator("[data-gl-empty]")).toBeVisible();
    await search.fill("");
    await expect(page.locator("[data-gl-empty]")).toBeHidden();

    // No horizontal scroll on desktop.
    expect(await page.evaluate(() =>
      document.documentElement.scrollWidth <= window.innerWidth,
    )).toBe(true);

    // On mobile, glossary is menu-owned: the Menu trigger is active and the
    // Glossary link is reachable from the hamburger menu. No horizontal scroll.
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/glossary/");
    const tabbar = page.getByRole("navigation", { name: "Primary" });
    await expect(tabbar.getByRole("button", { name: /Menu/ })).toHaveClass(/active/);
    await tabbar.getByRole("button", { name: /Menu/ }).click();
    await expect(page.locator("#site-menu").getByRole("link", { name: /Glossary/ })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth))
      .toBe(true);
  });

  test("Poko and the original TECH Guide remain illustrated, readable, and truthful on article detail", async ({ page }) => {
    const index = JSON.parse(readFileSync("data/index.json", "utf8")) as {
      entries: Array<{ id: string }>;
    };
    const bodyFile = readBodyStorageFromDisk() as {
      bodies: Record<string, { chat?: unknown }>;
    };
    const hasChat = (entry: { id: string }) => (
      Array.isArray(bodyFile.bodies[entry.id]?.chat)
      && isBuiltDetailEntry(entry as never)
    );
    const chatEntry = index.entries.find((entry) => entry.id === "60582ab80f6848d9" && hasChat(entry))
      ?? index.entries.find(hasChat);
    expect(chatEntry, "the corpus contains a built detail route carrying a chat").toBeTruthy();

    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(`/e/${chatEntry!.id}/`);
    const chat = page.locator("[data-article-chat]");
    await expect(chat).toBeVisible();
    await expect(chat).toHaveAttribute("data-cast-art", "original-provisional");
    await expect(chat.locator(".ed-chat-cast")).toHaveCount(0);
    await expect(chat.locator("#ed-chat-poko-art")).toHaveCount(1);
    await expect(chat.locator("#ed-chat-guide-art")).toHaveCount(1);
    expect(await chat.locator("#ed-chat-guide-art > *").count()).toBeGreaterThan(7);
    const pokoArt = chat.locator("#ed-chat-poko-art");
    await expect(pokoArt).toHaveAttribute("viewBox", "0 0 144 206");
    const drawing = await pokoArt.evaluate((symbol) => {
      const bounds = (part: string) => {
        const node = symbol.querySelector<SVGGraphicsElement>(`[data-poko-part="${part}"]`);
        if (!node) throw new Error(`Poko illustration is missing ${part}`);
        const { x, y, width, height } = node.getBBox();
        return { x, y, width, height };
      };
      const face = symbol.querySelector<SVGEllipseElement>('[data-poko-part="face"]');
      const chat = symbol.closest(".ed-chat");
      if (!face || !chat) throw new Error("Poko face or palette is missing");
      const css = getComputedStyle(chat);
      return {
        parts: [...symbol.querySelectorAll("[data-poko-part]")].map((part) => part.getAttribute("data-poko-part")),
        leftLeaf: bounds("leaf-left"),
        rightLeaf: bounds("leaf-right"),
        hood: bounds("hood"),
        body: bounds("body"),
        face: bounds("face"),
        feet: bounds("feet"),
        pouch: bounds("pouch"),
        eyeRims: symbol.querySelectorAll('[data-poko-part="eyes"] ellipse[fill="var(--poko-eye-white)"]').length,
        faceRatio: Number(face.getAttribute("rx")) / Number(face.getAttribute("ry")),
        colors: {
          felt: css.getPropertyValue("--poko-felt").trim(),
          leaf: css.getPropertyValue("--poko-leaf").trim(),
          cream: css.getPropertyValue("--poko-cream").trim(),
          pouch: css.getPropertyValue("--poko-pouch").trim(),
        },
        hasRaster: /<image\b|data:image\/|\.png\b/i.test(symbol.outerHTML),
        usesGoldBody: symbol.outerHTML.includes("var(--important)"),
      };
    });
    expect(drawing.parts).toEqual([
      "leaf-left", "leaf-right", "feet", "arms", "body", "hood", "face",
      "cheeks", "eyes", "brows", "nose", "mouth", "strap", "pouch",
    ]);
    expect(drawing.face.width / drawing.hood.width).toBeGreaterThanOrEqual(0.82);
    expect(drawing.faceRatio).toBeGreaterThan(1.4);
    expect(drawing.body.width / drawing.hood.width).toBeLessThan(0.8);
    expect(drawing.body.height / drawing.hood.height).toBeGreaterThan(0.8);
    expect(drawing.eyeRims).toBe(2);
    expect(drawing.leftLeaf.x + drawing.leftLeaf.width / 2).toBeLessThan(drawing.face.x + drawing.face.width / 2);
    expect(drawing.rightLeaf.x + drawing.rightLeaf.width / 2).toBeGreaterThan(drawing.face.x + drawing.face.width / 2);
    expect(Math.max(drawing.leftLeaf.y, drawing.rightLeaf.y)).toBeLessThan(drawing.face.y);
    expect(drawing.pouch.x + drawing.pouch.width / 2).toBeLessThan(drawing.face.x + drawing.face.width / 2);
    expect(drawing.pouch.y).toBeGreaterThan(drawing.face.y + drawing.face.height / 2);
    expect(drawing.feet.y + drawing.feet.height).toBeGreaterThan(drawing.pouch.y + drawing.pouch.height);
    expect(drawing.colors).toEqual({
      felt: "#407569", leaf: "#536523", cream: "#ffe2b2", pouch: "#dfa21d",
    });
    expect(drawing.hasRaster).toBe(false);
    expect(drawing.usesGoldBody).toBe(false);
    await expect(chat.getByRole("heading", { name: /ポコとTECHガイド/ })).toBeVisible();
    await expect(chat.locator(".ed-chat-notes p")).toHaveCount(1);
    await expect(chat.locator(".ed-chat-provenance")).toHaveCount(0);
    await expect(chat.locator(".ed-chat-origin .i18n-ja")).toContainText("ポコと当サイトのTECHガイド");
    await expect(chat.locator(".ed-chat-origin .i18n-ja")).toContainText("記事の要約と収集した情報");
    await expect(chat.locator(".ed-chat-origin .i18n-ja")).toContainText("AI生成の対話");
    expect(await chat.locator(".ed-chat-notes").innerText()).not.toMatch(/試作絵|元画像|旧配役|site-drawn|source image|Earlier scripts/i);
    const bubbles = chat.locator(".ed-chat-bubble");
    await expect(bubbles).toHaveCount(6);
    await expect(chat.locator(".ed-chat-turn[data-speaker='a']")).toHaveCount(3);
    await expect(chat.locator(".ed-chat-turn[data-speaker='b']")).toHaveCount(3);
    const stored = requirePresent(
      validateArticleChat(bodyFile.bodies[chatEntry!.id]?.chat),
      "selected article has a valid six-turn bilingual chat",
    );
    expect(await chat.locator(".ed-chat-text.i18n-ja").allTextContents())
      .toEqual(stored.map((turn) => presentArticleChatTurn(turn).ja));
    expect(await chat.locator(".ed-chat-text.i18n-en").allTextContents())
      .toEqual(stored.map((turn) => presentArticleChatTurn(turn).en));
    await expect(chat.locator(".ed-chat-text.i18n-ja").first()).toBeVisible();
    await expect(chat.locator(".ed-chat-text.i18n-en").first()).toBeHidden();
    if (chatEntry!.id === "60582ab80f6848d9") {
      await expect(chat.locator(".ed-chat-text.i18n-ja").first()).toContainText("AI");
      await expect(chat.locator(".ed-chat-text.i18n-en").first()).toContainText("AI");
    }
    await expect(chat.locator(".ed-chat-turn .ed-chat-face-outside").first()).toBeVisible();
    await expect(chat.locator(".ed-chat-turn .ed-chat-face-inline").first()).toBeHidden();
    const contrastRatios = await chat.evaluate((node) => {
      const canvas = document.createElement("canvas");
      canvas.width = 1;
      canvas.height = 1;
      const ctx = canvas.getContext("2d")!;
      const luminance = (color: string) => {
        ctx.fillStyle = color;
        ctx.fillRect(0, 0, 1, 1);
        const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data;
        const linear = (value: number) => {
          const channel = value / 255;
          return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
        };
        return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
      };
      return [...node.querySelectorAll<HTMLElement>(".ed-chat-bubble")].flatMap((bubble) => {
        const background = luminance(getComputedStyle(bubble).backgroundColor);
        return [...bubble.querySelectorAll<HTMLElement>(".ed-chat-name, .ed-chat-text.i18n-ja")].map((text) => {
          const foreground = luminance(getComputedStyle(text).color);
          return (Math.max(background, foreground) + 0.05) / (Math.min(background, foreground) + 0.05);
        });
      });
    });
    expect(Math.min(...contrastRatios), "speaker names and prose maintain 4.5:1 contrast").toBeGreaterThanOrEqual(4.5);
    const desktopLefts = await bubbles.evaluateAll((nodes) =>
      [...new Set(nodes.map((node) => Math.round(node.getBoundingClientRect().left)))],
    );
    expect(desktopLefts.length, "desktop alternates the bubble sides").toBeGreaterThan(1);

    const readStyles = () => chat.evaluate((node) => {
      const panel = getComputedStyle(node);
      const unique = (values: string[]) => [...new Set(values)];
      const fills = (speaker: string) => unique(
        [...node.querySelectorAll(`[data-speaker="${speaker}"] .ed-chat-bubble`)]
          .map((bubble) => getComputedStyle(bubble).backgroundColor),
      );
      return {
        panel: {
          background: panel.backgroundColor,
          borders: [
            panel.borderTopWidth, panel.borderRightWidth,
            panel.borderBottomWidth, panel.borderLeftWidth,
          ],
        },
        pokoFills: fills("a"),
        guideFills: fills("b"),
        outlines: unique([...node.querySelectorAll(".ed-chat-bubble")]
          .map((bubble) => getComputedStyle(bubble).borderTopColor)),
        textSizes: unique([...node.querySelectorAll(".ed-chat-text")]
          .map((text) => getComputedStyle(text).fontSize)),
        avatarSizes: unique([...node.querySelectorAll(".ed-chat-turn .ed-chat-face")]
          .filter((face) => getComputedStyle(face).display !== "none")
          .map((face) => {
            const rect = face.getBoundingClientRect();
            return `${Math.round(rect.width)}x${Math.round(rect.height)}`;
          })),
        pokoViewBoxes: unique([...node.querySelectorAll("[data-chat-character='poko'] svg")]
          .map((svg) => svg.getAttribute("viewBox") ?? "")),
      };
    });
    const chosenStyles = {
      panel: { background: "rgba(0, 0, 0, 0)", borders: ["1px", "0px", "0px", "0px"] },
      pokoFills: ["rgb(44, 58, 54)"],
      guideFills: ["rgb(37, 48, 63)"],
      outlines: ["rgba(0, 0, 0, 0)"],
      textSizes: ["15px"],
      avatarSizes: ["32x32"],
      pokoViewBoxes: ["8 2 128 128"],
    };
    expect(await readStyles(), "hairline only, one fixed fill per speaker, no bubble outline")
      .toEqual(chosenStyles);
    // The fills must not follow the article's category colour.
    await page.evaluate(() => {
      for (const node of document.querySelectorAll<HTMLElement>("*")) {
        if (node.style.getPropertyValue("--cat-color")) node.style.setProperty("--cat-color", "#ff0000");
      }
      document.documentElement.style.setProperty("--cat-color", "#ff0000");
    });
    expect(await readStyles(), "the category colour does not change the dialogue").toEqual(chosenStyles);
    await page.setViewportSize({ width: 390, height: 844 });
    expect(await readStyles(), "phones keep the same dialogue style").toEqual(chosenStyles);
    await page.setViewportSize({ width: 1280, height: 900 });

    expect(await chat.evaluate((node) =>
      [...node.querySelectorAll("*")].filter((element) => getComputedStyle(element).position === "fixed").length,
    ), "article chat container has no fixed descendants").toBe(0);

    for (const width of [1280, 1181, 981, 980, 948, 768, 414, 390, 375, 320]) {
      await page.setViewportSize({ width, height: width === 375 ? 667 : 844 });
      await chat.scrollIntoViewIfNeeded();
      const layout = await chat.evaluate((node) => {
        const text = node.querySelector<HTMLElement>(".ed-chat-text.i18n-ja")!;
        const inside = node.querySelector<HTMLElement>(".ed-chat-turn .ed-chat-face-inline")!;
        const outside = node.querySelector<HTMLElement>(".ed-chat-turn .ed-chat-face-outside")!;
        const headRect = node.querySelector(".ed-chat-head")!.getBoundingClientRect();
        const notesRect = node.querySelector(".ed-chat-notes")!.getBoundingClientRect();
        const duoRect = node.querySelector(".ed-chat-duo")!.getBoundingClientRect();
        const badge = node.querySelector<HTMLElement>(".ed-chat-origin .ai-badge")!;
        const badgeRect = badge.getBoundingClientRect();
        const originText = node.querySelector<HTMLElement>(".ed-chat-origin .i18n-ja")!;
        const originRect = originText.getBoundingClientRect();
        const phrases = [...originText.querySelectorAll<HTMLElement>(".ed-chat-term")].map((phrase) => {
          const value = phrase.textContent ?? "";
          const word = phrase.firstChild;
          if (!word || word.nodeType !== Node.TEXT_NODE) throw new Error("Poko disclosure phrase is missing");
          const rows = new Set<number>();
          for (let index = 0; index < value.length; index++) {
            const range = document.createRange();
            range.setStart(word, index);
            range.setEnd(word, index + 1);
            rows.add(Math.round(range.getBoundingClientRect().top));
          }
          return {
            value,
            rows: rows.size,
            fragments: phrase.getClientRects().length,
            width: phrase.getBoundingClientRect().width,
          };
        });
        const figures = [...node.querySelectorAll<SVGUseElement>(".ed-chat-duo use, .ed-chat-face-inline use")]
          .filter((use) => use.getClientRects().length > 0)
          .map((use) => ({
            href: use.getAttribute("href"),
            width: use.getBBox().width,
            height: use.getBBox().height,
          }));
        const chatRect = node.getBoundingClientRect();
        const pokoRect = node.querySelector<HTMLElement>(".ed-chat-duo [data-chat-character='poko']")!.getBoundingClientRect();
        const guideRect = node.querySelector<HTMLElement>(".ed-chat-duo [data-chat-character='tech-guide']")!.getBoundingClientRect();
        return {
          lefts: [...new Set([...node.querySelectorAll(".ed-chat-bubble")].map((el) =>
            Math.round(el.getBoundingClientRect().left)))],
          textWidth: text.getBoundingClientRect().width,
          fontSize: Number.parseFloat(getComputedStyle(text).fontSize),
          insideDisplay: getComputedStyle(inside).display,
          outsideDisplay: getComputedStyle(outside).display,
          castNameFragments: [...node.querySelectorAll<HTMLElement>(".ed-chat-h .ed-chat-cast-name")]
            .filter((name) => name.getClientRects().length > 0)
            .map((name) => name.getClientRects().length),
          figures,
          headerPortraits: {
            poko: { left: pokoRect.left, right: pokoRect.right, width: pokoRect.width, height: pokoRect.height },
            guide: { left: guideRect.left, right: guideRect.right, width: guideRect.width, height: guideRect.height },
            chatRight: chatRect.right,
          },
          originLayout: {
            headLeft: headRect.left,
            headWidth: headRect.width,
            notesLeft: notesRect.left,
            notesWidth: notesRect.width,
            notesTop: notesRect.top,
            duoBottom: duoRect.bottom,
            badgeGap: originRect.left - badgeRect.right,
            badgeTop: badgeRect.top,
            badgeClipped: badge.scrollWidth > badge.clientWidth + 1,
            textTop: originRect.top,
            textOverflow: originText.scrollWidth > originText.clientWidth + 1,
            phrases,
            textWidth: originRect.width,
          },
          overflow: document.documentElement.scrollWidth > window.innerWidth,
        };
      });
      expect(layout.overflow, `${width}px article has no horizontal scrolling`).toBe(false);
      expect(layout.castNameFragments, `${width}px keeps the cast name unbroken`).toEqual([1]);
      expect(layout.originLayout.textOverflow, `${width}px disclosure text stays readable`).toBe(false);
      expect(layout.originLayout.badgeClipped, `${width}px AI badge stays readable`).toBe(false);
      expect(layout.originLayout.badgeGap, `${width}px badge does not crowd the text`).toBeGreaterThanOrEqual(7);
      expect(Math.abs(layout.originLayout.badgeTop - layout.originLayout.textTop)).toBeLessThanOrEqual(1);
      expect(layout.originLayout.phrases.map((phrase) => phrase.value))
        .toEqual(["記事の要約", "収集した情報", "読みどころを", "AI生成"]);
      for (const phrase of layout.originLayout.phrases) {
        expect(phrase.rows, `${width}px ${phrase.value} stays on one line`).toBe(1);
        expect(phrase.fragments, `${width}px ${phrase.value} has one painted fragment`).toBe(1);
        expect(phrase.width, `${width}px ${phrase.value} fits inside the disclosure text`).toBeLessThan(layout.originLayout.textWidth);
      }
      expect(Math.abs(layout.originLayout.notesLeft - layout.originLayout.headLeft)).toBeLessThanOrEqual(1);
      expect(Math.abs(layout.originLayout.notesWidth - layout.originLayout.headWidth)).toBeLessThanOrEqual(1);
      expect(layout.originLayout.notesTop - layout.originLayout.duoBottom).toBeGreaterThanOrEqual(7);
      expect(layout.headerPortraits.poko.height, `${width}px Poko is larger than Guide`).toBeGreaterThan(layout.headerPortraits.guide.height);
      expect(layout.headerPortraits.guide.left, `${width}px both portraits are visible`).toBeGreaterThan(layout.headerPortraits.poko.left);
      expect(layout.headerPortraits.guide.right, `${width}px duo stays within the dialogue`).toBeLessThanOrEqual(layout.headerPortraits.chatRight);
      expect(layout.figures.length, `${width}px has painted Poko + TECH Guide`).toBeGreaterThanOrEqual(2);
      for (const figure of layout.figures) {
        expect(["#ed-chat-poko-art", "#ed-chat-guide-art"]).toContain(figure.href);
        expect(figure.width).toBeGreaterThan(30);
        expect(figure.height).toBeGreaterThan(40);
      }
      if (width <= 640) {
        expect(layout.lefts, `${width}px bubbles align for prose reading`).toHaveLength(1);
        expect(layout.insideDisplay).not.toBe("none");
        expect(layout.outsideDisplay).toBe("none");
        expect(layout.fontSize).toBeGreaterThanOrEqual(15);
        expect(layout.textWidth, `${width}px preserves the prose measure`)
          .toBeGreaterThanOrEqual(width === 375 ? 275 : width - 105);
      }
    }

    await page.setViewportSize({ width: 2000, height: 900 });
    const wide = await chat.evaluate((node) => {
      const prose = document.querySelector(".ed-body-prose.i18n-ja")?.getBoundingClientRect();
      const header = node.querySelector(".ed-chat-head")!.getBoundingClientRect();
      const notes = node.querySelector(".ed-chat-notes")!.getBoundingClientRect();
      return {
        chat: node.getBoundingClientRect().width,
        chatLeft: node.getBoundingClientRect().left,
        prose: prose?.width ?? null,
        proseLeft: prose?.left ?? null,
        header: header.width,
        notes: notes.width,
        leftGap: notes.left - header.left,
      };
    });
    // The dialogue fills the panel exactly as the prose does (no fixed measure).
    if (wide.prose !== null) {
      expect(Math.abs(wide.chat - wide.prose), "the dialogue spans the prose width").toBeLessThanOrEqual(1);
    }
    if (wide.proseLeft !== null) {
      expect(Math.abs(wide.chatLeft - wide.proseLeft), "the dialogue starts on the prose edge")
        .toBeLessThanOrEqual(1);
    }
    expect(Math.abs(wide.notes - wide.header)).toBeLessThanOrEqual(1);
    expect(Math.abs(wide.leftGap)).toBeLessThanOrEqual(1);

    await page.setViewportSize({ width: 390, height: 844 });
    await page.locator('.lang-btn[data-lang="en"]').click();
    await expect(chat.getByRole("heading", { name: /Poko & TECH Guide/ })).toBeVisible();
    await expect(chat.locator(".ed-chat-turn[data-speaker='a'] .ed-chat-name .i18n-en").first()).toHaveText("Poko");
    await expect(chat.locator(".ed-chat-turn[data-speaker='b'] .ed-chat-name .i18n-en").first()).toHaveText("TECH Guide");
    await expect(chat.locator(".ed-chat-origin .i18n-ja")).toBeHidden();
    await expect(chat.locator(".ed-chat-origin .i18n-en")).toBeVisible();
    await expect(chat.locator(".ed-chat-text.i18n-ja").first()).toBeHidden();
    await expect(chat.locator(".ed-chat-text.i18n-en").first()).toBeVisible();
    expect(await chat.locator(".ed-chat-text.i18n-en").allTextContents())
      .toEqual(stored.map((turn) => presentArticleChatTurn(turn).en));
    await expect(chat.locator(".ed-chat-origin .i18n-en")).toContainText("AI-generated conversation");
    await expect(chat.locator(".ed-chat-origin .i18n-en")).toContainText("summary and collected source details");
    expect(await chat.locator(".ed-chat-notes").innerText()).not.toMatch(/試作絵|元画像|旧配役|site-drawn|source image|Earlier scripts/i);
    for (const width of [390, 375, 320, 948, 980, 981, 1280, 2000]) {
      await page.setViewportSize({ width, height: width <= 390 ? 844 : 900 });
      const englishNote = await chat.evaluate((node) => {
        const head = node.querySelector(".ed-chat-head")!.getBoundingClientRect();
        const notes = node.querySelector(".ed-chat-notes")!.getBoundingClientRect();
        const duo = node.querySelector(".ed-chat-duo")!.getBoundingClientRect();
        const badge = node.querySelector<HTMLElement>(".ed-chat-origin .ai-badge")!;
        const en = node.querySelector<HTMLElement>(".ed-chat-origin .i18n-en")!;
        return {
          leftGap: notes.left - head.left,
          widthGap: notes.width - head.width,
          topGap: notes.top - duo.bottom,
          badgeGap: en.getBoundingClientRect().left - badge.getBoundingClientRect().right,
          badgeClipped: badge.scrollWidth > badge.clientWidth + 1,
          textOverflow: en.scrollWidth > en.clientWidth + 1,
          pageOverflow: document.documentElement.scrollWidth > innerWidth,
        };
      });
      expect(Math.abs(englishNote.leftGap), `${width}px EN note starts at the header edge`).toBeLessThanOrEqual(1);
      expect(Math.abs(englishNote.widthGap), `${width}px EN note uses the full header`).toBeLessThanOrEqual(1);
      expect(englishNote.topGap, `${width}px EN note sits below the art`).toBeGreaterThanOrEqual(7);
      expect(englishNote.badgeGap).toBeGreaterThanOrEqual(7);
      expect(englishNote.badgeClipped).toBe(false);
      expect(englishNote.textOverflow).toBe(false);
      expect(englishNote.pageOverflow).toBe(false);
    }
    await page.emulateMedia({ reducedMotion: "reduce" });
    expect(await chat.locator(".ed-chat-duo svg").first().evaluate((svg) => ({
      animation: getComputedStyle(svg).animationName,
      transition: getComputedStyle(svg).transitionDuration,
    }))).toEqual({ animation: "none", transition: "0s" });
    await expect(chat.locator("[data-reveal]")).toHaveCount(0);
    await expect(chat.locator("a, button, [tabindex]")).toHaveCount(0);
  });

  test("existing speaker addresses are restaged without rewriting Sora product facts", async ({ page }) => {
    const index = JSON.parse(readFileSync("data/index.json", "utf8")) as {
      entries: Array<{ id: string }>;
    };
    const bodies = readBodyStorageFromDisk() as {
      bodies: Record<string, { chat?: Array<{ s: "a" | "b"; ja: string; en: string }> }>;
    };
    const address = index.entries.find((entry) =>
      isBuiltDetailEntry(entry as never)
      && bodies.bodies[entry.id]?.chat?.some((turn) =>
        turn.s === "b" && /,\s*Sora[.!?]\s*$/.test(turn.en) && /\byou\b/i.test(turn.en)
      ),
    );
    if (address) {
      await page.goto(`/e/${address.id}/?lang=en`);
      const turn = page.locator("[data-article-chat] .ed-chat-b[data-speaker='b'] .ed-chat-text.i18n-en")
        .filter({ hasText: /,\s*Poko[.!?]\s*$/ });
      await expect(turn).toHaveCount(1);
      await expect(turn).toBeVisible();
    }
    const product = index.entries.find((entry) =>
      isBuiltDetailEntry(entry as never)
      && bodies.bodies[entry.id]?.chat?.some((turn) =>
        turn.s === "b" && /\bSora is shutting down\b/i.test(turn.en)
      ),
    );
    test.skip(!address && !product, "No legacy vocative or Sora product remains in this built corpus; pure fixtures cover both.");
    if (product) {
      await page.goto(`/e/${product.id}/?lang=en`);
      await expect(page.locator("[data-article-chat] .ed-chat-b .ed-chat-text.i18n-en")
        .filter({ hasText: /Sora is shutting down/i })).toHaveCount(1);
    }
  });

  test("article chat survives blocked image requests and is absent when no stored chat exists", async ({ page }) => {
    const index = JSON.parse(readFileSync("data/index.json", "utf8")) as {
      entries: Array<{ id: string }>;
    };
    const bodyFile = readBodyStorageFromDisk() as {
      bodies: Record<string, { chat?: unknown }>;
    };
    const chatEntry = index.entries.find((entry) => (
      Array.isArray(bodyFile.bodies[entry.id]?.chat) && isBuiltDetailEntry(entry as never)
    ));
    expect(chatEntry).toBeTruthy();
    await page.route("**/*.svg", (route) => route.abort());
    await page.goto(`/e/${chatEntry!.id}/`);
    await expect(page.locator(".ed-chat-duo [data-chat-character='poko'] svg use")).toHaveAttribute("href", "#ed-chat-poko-art");
    await expect(page.locator(".ed-chat-duo [data-chat-character='tech-guide'] svg use")).toHaveAttribute("href", "#ed-chat-guide-art");
    expect(await page.locator(".ed-chat-duo svg use").first().evaluate((use: SVGUseElement) => use.getBBox().width))
      .toBeGreaterThan(30);

    const withoutChat = index.entries.find((entry) => (
      !Array.isArray(bodyFile.bodies[entry.id]?.chat) && isBuiltDetailEntry(entry as never)
    ));
    if (withoutChat) {
      await page.goto(`/e/${withoutChat.id}/`);
      await expect(page.locator("[data-article-chat]")).toHaveCount(0);
      // The title h1 lives in the full-width hero region above the
      // three-column layout (outside <main>, beside the sidebar's aside).
      await expect(page.getByRole("heading", { level: 1 })).toHaveCount(1);
      await expect(page.locator("#ed-hero h1.ed-title")).toBeVisible();
      await expect(page.locator("main .ed-body, main .ed-pending-summary, main .ed-tldr").first()).toBeVisible();
    }
  });

  test("article chat portraits and dialogue survive without client JavaScript", async ({ browser, baseURL }) => {
    if (!baseURL) throw new Error("Playwright baseURL is required for static article verification");
    const index = JSON.parse(readFileSync("data/index.json", "utf8")) as {
      entries: Array<{ id: string }>;
    };
    const bodies = readBodyStorageFromDisk() as {
      bodies: Record<string, { chat?: unknown }>;
    };
    const entry = index.entries.find((item) => (
      Array.isArray(bodies.bodies[item.id]?.chat) && isBuiltDetailEntry(item as never)
    ));
    expect(entry).toBeTruthy();
    const context = await browser.newContext({ javaScriptEnabled: false, viewport: { width: 390, height: 844 } });
    await serveExternalImagesLocally(context);
    try {
      const staticPage = await context.newPage();
      await staticPage.goto(new URL(`/e/${entry!.id}/`, baseURL).href);
      const chat = staticPage.locator("[data-article-chat]");
      await expect(chat.getByRole("heading", { name: /ポコとTECHガイド/ })).toBeVisible();
      await expect(chat.locator(".ed-chat-text.i18n-ja")).toHaveCount(6);
      await expect(chat.locator(".ed-chat-duo [data-chat-character]")).toHaveCount(2);
      expect(await chat.locator(".ed-chat-duo svg use").first().evaluate((use: SVGUseElement) => use.getBBox().width))
        .toBeGreaterThan(30);
      await expect(chat.locator(".ed-chat-turn .ed-chat-face-inline").first()).toBeVisible();
      expect(await staticPage.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    } finally {
      await context.close();
    }
  });

  test("English pages keep every Japanese string translated or marked as Japanese", async ({ page }) => {
    // R-030: in EN mode a Japanese string may only remain when it is marked
    // lang="ja" (original titles, glossary definitions). Feed-supplied tags and
    // source names are data, not interface copy.
    const unmarkedJapanese = () =>
      page.evaluate(() => {
        const found: string[] = [];
        for (const root of document.querySelectorAll(".page-hero, .layout, main")) {
          const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
          for (let node = walker.nextNode(); node; node = walker.nextNode()) {
            const text = (node.textContent ?? "").trim();
            const parent = node.parentElement;
            if (!parent || !/[\u3041-\u3096\u30a1-\u30fa\u4e00-\u9fff]/.test(text)) continue;
            // An English variant may quote a Japanese name; it is not leftover copy.
            if (parent.closest("script, style, .tag, .kg-tag, .tag-chip, .src, .i18n-en")) continue;
            if (parent.closest("[lang]")?.getAttribute("lang") === "ja") continue;
            if (parent.getClientRects().length === 0) continue;
            found.push(text.slice(0, 80));
          }
        }
        return [...new Set(found)];
      });

    for (const path of [
      "/en/knowledge/",
      "/en/categories/",
      "/en/archive/",
      "/en/search/",
      "/en/status/",
      "/en/editorial-policy/",
      "/en/page/2/",
      "/en/t/claude/",
    ]) {
      await page.goto(path);
      await expect(page.locator("html")).toHaveAttribute("data-lang", "en");
      expect(await unmarkedJapanese(), `${path} unmarked Japanese`).toEqual([]);
    }

    await page.goto("/en/arxiv/");
    await expect(page.locator("#arxiv-timeline-heading > .i18n-en")).toHaveText("arXiv papers");
    expect(await unmarkedJapanese(), "/en/arxiv/ cards unmarked Japanese").toEqual([]);
    await page.locator('[data-paper-view="compact"]').click();
    await expect(page.locator('[data-paper-view-panel="compact"] a.row .title > .i18n-en').first()).toBeVisible();
    expect(await unmarkedJapanese(), "/en/arxiv/ compact unmarked Japanese").toEqual([]);

    await page.goto("/en/glossary/");
    const search = page.locator("#glossary-search");
    await expect(page.locator("#glossary-heading > .i18n-en")).toHaveText("AI / LLM glossary");
    await expect(search).toHaveAttribute("placeholder", /^Search terms/);
    await expect(page.getByRole("searchbox", { name: "Search terms" })).toBeVisible();
    await expect(page.getByRole("group", { name: "List order" })).toBeVisible();
    await expect(page.locator("[data-gl-term]:visible .gl-def").first()).toHaveAttribute("lang", "ja");
    expect(await unmarkedJapanese(), "/en/glossary/ unmarked Japanese").toEqual([]);
    await search.fill("zzzznotarealterm");
    await expect(page.locator("[data-gl-empty] .i18n-en").first()).toBeVisible();
    await expect(page.locator("[data-gl-empty] .i18n-ja").first()).toBeHidden();

    await page.locator('.lang-btn[data-lang="ja"]').click();
    await expect(search).toHaveAttribute("placeholder", /^用語を検索/);
    await expect(page.getByRole("searchbox", { name: "用語を検索" })).toBeVisible();
  });
});
