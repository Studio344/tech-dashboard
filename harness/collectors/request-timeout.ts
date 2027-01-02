/**
 * Longest wait for one feed. Without it a site that accepts the connection and
 * then goes silent holds its source, and with it the whole hourly run, for
 * minutes. A source that runs out of time is reported like any failed source
 * and is tried again on the next run.
 */
export const FEED_TIMEOUT_MS = 30_000;
