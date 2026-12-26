/**
 * One host outage is one warn line per caller and request path, not one per poll.
 *
 * A route whose answer lives on a host that is away answers 503 (host_reconnecting and the other
 * HOST_AWAY_CODES) or, for a write whose command went out, 504 host_no_answer (link-failure-answer.ts).
 * A panel polling such a route keeps getting that answer until the host is back, and each poll was a
 * warn line (two, through sendLinkFailure). 2026-12-04: a clouddev tunnel drop left three open session
 * panels polling `GET /api/usage/sessions/:id` for five minutes, 123 warn lines, and the log-spike alarm
 * rang. The outage itself is the host link's to report (it logs its own drop and reconnect).
 *
 * So the first such answer a caller gets for a path is the signal (warn); its repeats within the hour
 * (core/hosts/repeat-answers.ts) log at info and carry `repeats`, until that path answers that caller
 * again from the host itself (noteRouteAnswered; a kept copy does not count), when the next away answer is a new outage's first. The key is the path
 * itself, ids kept: one route serves sessions on several hosts, and a healthy host's panel answering
 * must not reset the count of an away host's panel.
 *
 * The request logger asks it for every host-away answer, whichever route sent it; sendLinkFailure asks
 * it before writing its own line, and the request logger reads the same count back for that request.
 * Ratchet: tests/web/away-repeat.test.ts.
 */
import type { Request } from 'express'
import { forgetFinalAnswer, noteFinalAnswer } from '../../core/hosts/repeat-answers.js'
import { callerOf } from './handled-failure.js'

type Req = Parameters<typeof callerOf>[0] & Pick<Request, 'method' | 'originalUrl'> & { url?: string }

/** This request's count, so the route's line and the request log's line judge it once. */
const counted = new WeakMap<object, number>()
/**
 * The paths with an away answer noted, each with its callers and when it was last noted: a success
 * looks up its path first (a string split), and only a noted path pays for working out its caller.
 */
const active = new Map<string, { callers: Set<string>; at: number }>()
const ACTIVE_MAX = 500
/** As long as repeat-answers.ts counts a repeat: an older entry has nothing left to forget. */
const KEEP_MS = 60 * 60_000

function pathKey(req: Req): string {
  return `${req.method} ${String(req.originalUrl ?? req.url ?? '').split('?')[0]}`
}

function keyOf(path: string, caller: string): string {
  return `away-route\u0000${path}\u0000${caller}`
}

/** The same away answers this caller got for this path before this one (0 on an outage's first). */
export function noteRouteAway(req: Req, now = Date.now()): number {
  const had = counted.get(req)
  if (had !== undefined) return had
  const path = pathKey(req)
  const caller = callerOf(req)
  const repeats = noteFinalAnswer(keyOf(path, caller), now)
  counted.set(req, repeats)
  const entry = active.get(path) ?? { callers: new Set<string>(), at: now }
  entry.callers.add(caller)
  entry.at = now
  active.delete(path)
  active.set(path, entry)
  if (active.size > ACTIVE_MAX) {
    // The oldest path goes, and its counts with it: its next away answer warns again, never stays quiet.
    const [oldest, gone] = active.entries().next().value as [string, { callers: Set<string> }]
    active.delete(oldest)
    for (const c of gone.callers) forgetFinalAnswer(keyOf(oldest, c))
  }
  return repeats
}

/** The count noteRouteAway gave this request, or undefined when it was not an away answer. */
export function routeAwayCounted(req: object): number | undefined {
  return counted.get(req)
}

/** The path answered this caller (a 2xx or 3xx): its next away answer is a new outage's first. */
export function noteRouteAnswered(req: Req, now = Date.now()): void {
  if (active.size === 0) return
  const path = pathKey(req)
  const entry = active.get(path)
  if (!entry) return
  if (now - entry.at >= KEEP_MS) {
    active.delete(path)
    for (const c of entry.callers) forgetFinalAnswer(keyOf(path, c))
    return
  }
  const caller = callerOf(req)
  if (!entry.callers.delete(caller)) return
  forgetFinalAnswer(keyOf(path, caller))
  if (entry.callers.size === 0) active.delete(path)
}

/** Tests: forget every noted path. */
export function resetRouteAwayForTest(): void {
  active.clear()
}
