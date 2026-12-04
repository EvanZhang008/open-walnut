/**
 * One outage is one warning per route in the browser log, not one per poll.
 *
 * A page that polls (each open session panel reads its budget every 15 s) gets the same
 * coming-back 503 (coming-back-codes.ts) on every poll while a host is away. Each was a
 * `console.warn`, which the page forwards to the server log, so one host outage read as a spike
 * of warnings there. 2026-12-04: clouddev was unreachable for four minutes, two panels polled
 * `GET /api/usage/sessions/<id>?absent=null`, and the page sent a warn line a poll (47 that day),
 * beside the server's own lines for the same polls (the log-spike alarm rang).
 *
 * So the first such answer for a route (its path with ids folded, so every session's poll is the
 * same route) and code is a warning, and its repeats within the hour are info, until that route
 * answers OK again: the next outage's first answer is a warning again.
 * Guard: tests/web/coming-back-repeats.test.ts.
 */

/** A repeat counts within this long of the last such answer. */
const KEEP_MS = 60 * 60_000
/** Routes remembered at most (the oldest go first). */
const MAX = 200

/** route -> code -> time of its last coming-back answer */
const seen = new Map<string, Map<string, number>>()

/** A path segment that is an id, not part of the route (the server's rule: route-condition.ts). */
const ID_SEGMENT = /^(?=(?:.*\d){2}).{8,}$|^\d+$/

/** `METHOD /path/:id/...`: the query dropped and every id segment folded. */
export function comingBackRoute(method: string, path: string): string {
  const bare = path.split('#')[0]!.split('?')[0]!
  return `${method.toUpperCase()} ${bare.split('/').map((seg) => (ID_SEGMENT.test(safeDecode(seg)) ? ':id' : seg)).join('/')}`
}

function safeDecode(seg: string): string {
  try { return decodeURIComponent(seg) } catch { return seg }
}

/** Note a coming-back answer with `code`; true when the same route already had one within the hour. */
export function noteComingBack(method: string, path: string, code: string, now = Date.now()): boolean {
  const route = comingBackRoute(method, path)
  const codes = seen.get(route) ?? new Map<string, number>()
  const last = codes.get(code)
  codes.set(code, now)
  seen.delete(route)
  seen.set(route, codes)
  if (seen.size > MAX) seen.delete(seen.keys().next().value as string)
  return last !== undefined && now - last < KEEP_MS
}

/** The route answered: its next coming-back answer is a new outage's first. Free when nothing is noted. */
export function noteRouteAnswered(method: string, path: string): void {
  if (seen.size === 0) return
  seen.delete(comingBackRoute(method, path))
}

/** Tests: forget every answer. */
export function resetComingBackRepeatsForTest(): void {
  seen.clear()
}
