/**
 * Whole-panel click for article cards whose only link is the title.
 *
 * A panel opts in with `data-panel-click`; its first heading link
 * (`h3 a[href]`) is the main link. A click on the panel's own surface
 * (padding, summary, meta, thumbnail) follows that link. The title stays the
 * one link and the one focus stop, so keyboard order and screen-reader output
 * are unchanged: nothing is announced twice.
 *
 * Not a CSS stretched link, on purpose: these panels hold other controls
 * (tags, share, source link, disclosures) and selectable summary text, and an
 * overlay would sit on top of both.
 *
 * The home Spotlight lead has the same behaviour in its own script
 * (index.astro); the home timeline cards and Top 3 use a stretched link.
 */

/** Elements that keep their own click behaviour inside a panel. */
export const PANEL_OWN_CONTROLS =
  "a, button, summary, details, input, select, textarea, label, [role='button'], [data-panel-click-ignore]";

export const PANEL_SELECTOR = "[data-panel-click]";
export const PANEL_MAIN_LINK_SELECTOR = "h3 a[href]";

export interface PanelClickFacts {
  /** `event.defaultPrevented`: another handler already dealt with the click. */
  defaultPrevented: boolean;
  /** The click landed on (or inside) a control with its own behaviour. */
  onOwnControl: boolean;
  /** Text selected when the click ended (`getSelection().toString()`). */
  selectedText: string;
}

/**
 * A panel click navigates only when nothing else claimed it and the reader
 * was not selecting text (a drag-select ends in a click on the panel).
 */
export function isPanelNavigationClick(facts: PanelClickFacts): boolean {
  if (facts.defaultPrevented || facts.onOwnControl) return false;
  return facts.selectedText.trim() === "";
}

function mainLinkFor(event: MouseEvent): HTMLAnchorElement | null {
  const target = event.target;
  if (!(target instanceof Element)) return null;
  const panel = target.closest<HTMLElement>(PANEL_SELECTOR);
  if (!panel) return null;
  const control = target.closest(PANEL_OWN_CONTROLS);
  const navigates = isPanelNavigationClick({
    defaultPrevented: event.defaultPrevented,
    // A control outside the panel (the panel itself nested in a link) is not
    // the panel's own control.
    onOwnControl: control !== null && panel.contains(control),
    selectedText: window.getSelection()?.toString() ?? "",
  });
  if (!navigates) return null;
  return panel.querySelector<HTMLAnchorElement>(PANEL_MAIN_LINK_SELECTOR);
}

/** Delegated once per document; panels added later are covered too. */
export function initPanelClick(root: Document = document): void {
  // The ready flag must not be `data-panel-click` itself: on <html> that would
  // make the whole page one panel and send any click to its first heading link.
  if (root.documentElement.dataset.panelClickReady === "true") return;
  root.documentElement.dataset.panelClickReady = "true";

  root.addEventListener("click", (event) => {
    if (event.button !== 0) return;
    const link = mainLinkFor(event);
    if (!link) return;
    if (event.metaKey || event.ctrlKey || event.shiftKey) {
      window.open(link.href, "_blank", "noopener");
      return;
    }
    // Same as activating the title itself: target and rel are the link's own.
    link.click();
  });

  root.addEventListener("auxclick", (event) => {
    if (event.button !== 1) return;
    const link = mainLinkFor(event);
    if (link) window.open(link.href, "_blank", "noopener");
  });
}
