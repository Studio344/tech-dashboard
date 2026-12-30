/** Narrowest bar, in percent of the track: a small month must stay visible. */
export const ARCHIVE_MONTH_BAR_MIN_WIDTH = 6;

export interface ArchiveMonthBar {
  /** Drawn width in percent, never below ARCHIVE_MONTH_BAR_MIN_WIDTH. */
  barWidth: number;
  /** The true share of the peak month, to one decimal. Never raised to the minimum. */
  peakPercent: number;
  /** `peakPercent` as printed on the card; "<1" for a non-empty month below 1%. */
  peakShareLabel: string;
}

/** The bar of one month card on /archive/, relative to the busiest month. */
export function archiveMonthBar(count: number, maxMonthCount: number): ArchiveMonthBar {
  const exactPeakPercent = (count / maxMonthCount) * 100;
  const peakPercent = Math.round(exactPeakPercent * 10) / 10;
  return {
    barWidth: Math.max(ARCHIVE_MONTH_BAR_MIN_WIDTH, Math.round(exactPeakPercent)),
    peakPercent,
    peakShareLabel: count > 0 && peakPercent < 1 ? "<1" : String(peakPercent),
  };
}
