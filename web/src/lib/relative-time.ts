const RELATIVE_TIME_REFRESH_EVENT = "techdb:refresh-relative-time";
const RELATIVE_TIME_TICK_EVENT = "techdb:clocktick";
const RELATIVE_TIME_REFRESH_MS = 60_000;

export type RelativeTimeLang = "ja" | "en";

type Age = "now" | "m" | "h" | "d" | "w" | "mo" | "y";

const JA_UNITS: Record<Exclude<Age, "now">, string> = {
  m: "分前", h: "時間前", d: "日前", w: "週間前", mo: "か月前", y: "年前",
};

function ageLabel(unit: Age, count: number, lang: RelativeTimeLang): string {
  if (unit === "now") return lang === "en" ? "just now" : "たった今";
  return lang === "en" ? `${count}${unit} ago` : `${count}${JA_UNITS[unit]}`;
}

/** How long ago, for the reader's language. Pages are built in Japanese. */
export function relativeTime(iso: string | null, now = new Date(), lang: RelativeTimeLang = "ja"): string {
  const timestamp = iso ? Date.parse(iso) : Number.NaN;
  if (!Number.isFinite(timestamp)) return lang === "en" ? "date unknown" : "日付不明";

  const mins = Math.floor((now.getTime() - timestamp) / 60_000);
  if (mins < 1) return ageLabel("now", 0, lang);
  if (mins < 60) return ageLabel("m", mins, lang);
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return ageLabel("h", hrs, lang);
  const days = Math.floor(hrs / 24);
  if (days < 7) return ageLabel("d", days, lang);
  const weeks = Math.floor(days / 7);
  if (weeks < 5) return ageLabel("w", weeks, lang);
  const months = Math.floor(days / 30);
  if (months < 12) return ageLabel("mo", months, lang);
  // Days 360 to 364 are past twelve 30-day months but short of 365 days.
  return ageLabel("y", Math.max(1, Math.floor(days / 365)), lang);
}

/** The same for a calendar day, which has no clock time to count hours from. */
export function relativeDay(day: string, now = new Date(), lang: RelativeTimeLang = "ja"): string {
  const parsed = Date.parse(day);
  if (Number.isNaN(parsed)) return "";
  const days = Math.floor((now.getTime() - parsed) / 86_400_000);
  if (days <= 0) return lang === "en" ? "today" : "今日";
  if (days < 30) return ageLabel("d", days, lang);
  const months = Math.floor(days / 30);
  if (months < 12) return ageLabel("mo", months, lang);
  // Days 360 to 364 are past twelve 30-day months but short of 365 days.
  return ageLabel("y", Math.max(1, Math.floor(days / 365)), lang);
}

/** A label inside copy that exists in one language only stays in that one. */
function labelLang(element: HTMLElement): RelativeTimeLang {
  const copy = element.closest(".i18n-ja, .i18n-en");
  if (copy) return copy.classList.contains("i18n-en") ? "en" : "ja";
  return document.documentElement.dataset.lang === "en" ? "en" : "ja";
}

function relativeTimestamp(element: HTMLElement): string | null {
  const explicit = element.dataset.datetime;
  if (explicit) return explicit;
  if (element instanceof HTMLTimeElement) return element.dateTime || element.getAttribute("datetime");
  return null;
}

export function refreshRelativeTimes(root: ParentNode = document, now = new Date()): void {
  root.querySelectorAll<HTMLElement>("[data-relative-time]").forEach((element) => {
    const timestamp = relativeTimestamp(element);
    if (!timestamp) return;
    const lang = labelLang(element);
    const { relativePrefix = "", relativePrefixEn = relativePrefix, relativeSuffix = "" } = element.dataset;
    const prefix = lang === "en" ? relativePrefixEn : relativePrefix;
    element.textContent = `${prefix}${relativeTime(timestamp, now, lang)}${relativeSuffix}`;
  });
}

export function initializeRelativeTimes(): void {
  const globalState = window as Window & { __techDashboardRelativeTimes?: boolean };
  if (globalState.__techDashboardRelativeTimes) return;
  globalState.__techDashboardRelativeTimes = true;

  const refresh = () => {
    const now = new Date();
    refreshRelativeTimes(document, now);
    document.dispatchEvent(new CustomEvent(RELATIVE_TIME_TICK_EVENT, {
      detail: { nowMs: now.getTime() },
    }));
  };
  refresh();
  window.setInterval(() => {
    if (document.visibilityState === "visible") refresh();
  }, RELATIVE_TIME_REFRESH_MS);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") refresh();
  });
  document.addEventListener(RELATIVE_TIME_REFRESH_EVENT, refresh);
  document.addEventListener("techdb:languagechange", () => refreshRelativeTimes());
}
