/**
 * fold-disclosure-client.ts — the phone fold shared by the timeline category
 * filter (CategoryFilter.astro) and the trending-topics chip row
 * (TimelineRightRail.astro).
 *
 * Wires the header toggle that folds a panel at <=720px. portal.css shows the
 * button and honours `data-collapsed` only there, so this is inert on wider
 * screens. The panel starts closed on every load; `data-collapsed` on the
 * root and `aria-expanded` on the button always move together.
 */
export function initFoldDisclosure(foldRoot: Element, toggleSelector: string): void {
  const root = foldRoot as HTMLElement;
  const toggle = root.querySelector<HTMLElement>(toggleSelector);
  if (!toggle) return;
  toggle.addEventListener("click", () => {
    const expand = root.dataset.collapsed !== "false";
    root.dataset.collapsed = expand ? "false" : "true";
    toggle.setAttribute("aria-expanded", expand ? "true" : "false");
  });
}
