export type DailyBoardEmptyReason = "summary-pending" | "shown-above" | "no-entries" | null;

export function dailyEntryCount<T>(
  entries: readonly T[],
  dayKey: string,
  entryDayKey: (entry: T) => string,
): number {
  return entries.reduce(
    (count, entry) => count + (entryDayKey(entry) === dayKey ? 1 : 0),
    0,
  );
}

export function dailyDisplayCount(
  dayKey: string,
  todayKey: string,
  liveCount: number,
  statsCount: number | undefined,
): number {
  return dayKey === todayKey ? liveCount : statsCount ?? liveCount;
}

export function dailyBoardBaseDayKey(
  todayKey: string,
  yesterdayKey: string,
  todayBoardEntryCount: number,
  yesterdayBoardEntryCount: number,
): string {
  if (todayBoardEntryCount > 0) return todayKey;
  return yesterdayBoardEntryCount > 0 ? yesterdayKey : todayKey;
}

/** One day of ranked board candidates (best first). */
export interface DailyBoardDay<T> {
  dayKey: string;
  entries: readonly T[];
}

export interface DailyBoardRow<T> {
  entry: T;
  dayKey: string;
  /** Same-series release rows of the same day folded into this row. */
  siblingCount: number;
  /** In a default-muted lane: rendered, but hidden until the reader opts in. */
  muted: boolean;
}

export interface DailyBoardPolicy<T> {
  sourceOf: (entry: T) => string;
  /** Grouping key for release/changelog siblings, or null for other rows. */
  releaseKeyOf: (entry: T) => string | null;
  isMuted: (entry: T) => boolean;
  visibleLimit: number;
  mutedLimit: number;
  maxPerSource: number;
}

/**
 * Pick the "top stories" rows. The base day (first in `days`) ranks first;
 * older days only fill in while the board still has fewer default-visible
 * rows than `visibleLimit`. Without this, a day whose stories all sit in
 * default-muted lanes (one Local Models story, say) rendered a board that the
 * category filter emptied completely. Rows already chosen are never displaced
 * by an older day, and an older day is only scanned as a whole, so its muted
 * rows stay available to readers who enable those lanes.
 */
export function pickDailyBoardRows<T>(
  days: readonly DailyBoardDay<T>[],
  policy: DailyBoardPolicy<T>,
): DailyBoardRow<T>[] {
  const rows: DailyBoardRow<T>[] = [];
  const sourceRows = new Map<string, number>();
  let visibleRows = 0;
  let mutedRows = 0;
  for (const day of days) {
    if (visibleRows >= policy.visibleLimit) break;
    // Release siblings fold only within their own day so "+N" never hides
    // that a series also shipped on another date.
    const seenReleaseKeys = new Map<string, number>();
    for (const entry of day.entries) {
      const releaseKey = policy.releaseKeyOf(entry);
      if (releaseKey !== null) {
        const index = seenReleaseKeys.get(releaseKey);
        if (index !== undefined) {
          rows[index]!.siblingCount += 1;
          continue;
        }
      }
      const source = policy.sourceOf(entry);
      if ((sourceRows.get(source) ?? 0) >= policy.maxPerSource) continue;
      const muted = policy.isMuted(entry);
      // Each lane fills its own budget; a full muted budget must not stop the
      // scan for further visible rows (and vice versa).
      if (muted ? mutedRows >= policy.mutedLimit : visibleRows >= policy.visibleLimit) {
        continue;
      }
      if (releaseKey !== null) seenReleaseKeys.set(releaseKey, rows.length);
      rows.push({ entry, dayKey: day.dayKey, siblingCount: 0, muted });
      sourceRows.set(source, (sourceRows.get(source) ?? 0) + 1);
      if (muted) mutedRows += 1;
      else visibleRows += 1;
      if (visibleRows >= policy.visibleLimit && mutedRows >= policy.mutedLimit) break;
    }
  }
  return rows;
}

/** "today" only when every picked row is from the current JST day. */
export function dailyBoardScope(
  rowDayKeys: readonly string[],
  todayKey: string,
  baseDayKey: string,
): "today" | "latest" {
  if (rowDayKeys.length === 0) return baseDayKey === todayKey ? "today" : "latest";
  return rowDayKeys.every((key) => key === todayKey) ? "today" : "latest";
}

/**
 * Why the board has no rows. `shownAboveCount` is the number of board-ready
 * stories of the base day that were left out because the Spotlight / Top 3
 * above already show them: in that case the day is not "pending", its stories
 * are simply further up the page.
 */
export function dailyBoardEmptyReason(
  dayEntryCount: number,
  readyEntryCount: number,
  shownAboveCount = 0,
): DailyBoardEmptyReason {
  if (readyEntryCount > 0) return null;
  if (shownAboveCount > 0) return "shown-above";
  return dayEntryCount > 0 ? "summary-pending" : "no-entries";
}
