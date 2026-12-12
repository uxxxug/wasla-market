/**
 * `REPUTATION_RATING_REVISION_WINDOW_HOURS` — the rater's self-service window.
 *
 * Absent or empty ⇒ `null`: not configured, self-service revision refused, the
 * administrative path only. There is deliberately no default here; the value is an
 * owner decision. Anything present but malformed stops the service at start-up
 * instead of silently opening or closing the window.
 *
 * The upper bound (8760 h = one year) is a sanity limit against typos, not a
 * policy value.
 */
export const REVISION_WINDOW_ENV = "REPUTATION_RATING_REVISION_WINDOW_HOURS";
const MAX_WINDOW_HOURS = 8760;

export function parseRevisionWindowHours(raw: string | undefined): number | null {
  if (raw === undefined || raw.trim() === "") return null;
  const text = raw.trim();
  if (!/^[0-9]+$/.test(text)) {
    throw new Error(`${REVISION_WINDOW_ENV} must be a whole number of hours, 1..${MAX_WINDOW_HOURS}`);
  }
  const hours = Number(text);
  if (!Number.isSafeInteger(hours) || hours < 1 || hours > MAX_WINDOW_HOURS) {
    throw new Error(`${REVISION_WINDOW_ENV} must be a whole number of hours, 1..${MAX_WINDOW_HOURS}`);
  }
  return hours;
}
