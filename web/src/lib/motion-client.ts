/**
 * motion-client.ts — the script half of web/src/styles/motion.css.
 *
 * `data-enter` is "wait" while an element is below the viewport and "run"
 * while it animates; then the attribute is removed and the element is plain
 * again. An element that is already on screen (or above it, after a restored
 * scroll position or a #fragment) is never touched, so nothing the reader can
 * see is hidden first. With reduced motion this module does nothing.
 */

const REDUCED_MOTION = "(prefers-reduced-motion: reduce)";

/** Elements that arrive on scroll. `[data-reveal]` has its own observer. */
const ENTER_TARGETS = [
  ".hd-card",
  ".ed-body-prose .ed-sec-h",
  ".ed-analysis",
  ".ed-rel-card",
  ".ed-pn-card",
].join(",");

const STAGGER_MS = 40;
const STAGGER_STEPS = 4;
/** A filter change animates what is on screen, never a whole timeline. */
const REPLAY_LIMIT = 12;

function prefersReducedMotion(): boolean {
  return window.matchMedia(REDUCED_MOTION).matches;
}

function run(element: HTMLElement, order: number): void {
  element.style.setProperty("--enter-delay", `${(order % STAGGER_STEPS) * STAGGER_MS}ms`);
  element.dataset.enter = "run";
}

function clear(element: HTMLElement): void {
  delete element.dataset.enter;
  element.style.removeProperty("--enter-delay");
}

/** Plays the entrance of elements a filter has just put back on the page. */
export function playEnter(elements: readonly HTMLElement[]): void {
  if (elements.length === 0 || prefersReducedMotion()) return;
  elements
    .filter((element) => {
      const box = element.getBoundingClientRect();
      return box.height > 0 && box.bottom > 0 && box.top < window.innerHeight;
    })
    .slice(0, REPLAY_LIMIT)
    .forEach(run);
}

export function initMotion(): void {
  if (prefersReducedMotion()) return;

  document.addEventListener("animationend", (event) => {
    const target = event.target;
    if (!(target instanceof HTMLElement)) return;
    if (target.dataset.enter === "run") clear(target);
    if (target.dataset.mediaEnter === "run") delete target.dataset.mediaEnter;
  });

  const observer = new IntersectionObserver((entries) => {
    let order = 0;
    for (const entry of entries) {
      const element = entry.target as HTMLElement;
      if (element.dataset.enter === "wait") {
        // Jumped past (End key, #fragment): shown, not animated out of sight.
        const passed = entry.boundingClientRect.bottom <= 0;
        if (!entry.isIntersecting && !passed) continue;
        observer.unobserve(element);
        if (passed) clear(element);
        else run(element, order++);
        continue;
      }
      // First report: only what is laid out below the viewport waits.
      const box = entry.boundingClientRect;
      if (box.height > 0 && box.top >= window.innerHeight) {
        element.dataset.enter = "wait";
        waitForPicture(element);
      } else {
        observer.unobserve(element);
      }
    }
    // A tenth of the element, so the movement is seen and not spent on the
    // first pixel row. No bottom margin: the last element could never pass it.
  }, { threshold: 0.1 });
  document.querySelectorAll<HTMLElement>(ENTER_TARGETS).forEach((target) => observer.observe(target));

  window.matchMedia(REDUCED_MOTION).addEventListener("change", (event) => {
    if (!event.matches) return;
    observer.disconnect();
    document.querySelectorAll<HTMLElement>("[data-enter]").forEach(clear);
  });
}

/** A picture still on its way fades in over the card's own background. */
function waitForPicture(card: HTMLElement): void {
  const picture = card.querySelector<HTMLImageElement>(".hd-media > img");
  if (!picture || picture.complete) return;
  picture.dataset.mediaEnter = "wait";
  picture.addEventListener("load", () => { picture.dataset.mediaEnter = "run"; }, { once: true });
  picture.addEventListener("error", () => { delete picture.dataset.mediaEnter; }, { once: true });
}
