/**
 * Wall-clock helpers: local day keys and how a time of day reads. PURE.
 *
 * Everything here works in the SERVER's local time zone, because that is the
 * person's own clock: a day log named YYYY-MM-DD covers their local calendar day, and a
 * "Started" time is the time their own clock showed.
 */

export const MINUTE_MS = 60_000

/** Local YYYY-MM-DD for an epoch-ms instant. */
export function localDayKey(now: number): string {
  const date = new Date(now)
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${date.getFullYear()}-${month}-${day}`
}

/**
 * "h:mm AM" or "h:mm PM" (local), for the sidebar's "Started ..., ends ...": the 12-hour clock with no
 * leading zero that every other Walnut screen writes (web/src/utils/time.ts clockTime).
 */
export function clockTime(epochMs: number): string {
  const date = new Date(epochMs)
  const h = date.getHours()
  return `${h % 12 || 12}:${String(date.getMinutes()).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`
}
