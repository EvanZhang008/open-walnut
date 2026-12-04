/**
 * One host outage is one warn line per caller and route, not one per poll.
 *
 * A route whose answer lives on a host that is away answers 503 (host_reconnecting and the other
 * HOST_AWAY_CODES) or, for a write whose command went out, 504 host_no_answer (link-failure-answer.ts).
 * A panel polling such a route keeps getting that answer until the host is back, and each poll was a
 * warn line (two, through sendLinkFailure). 2026-12-04: a clouddev tunnel drop left three open session
 * panels polling `GET /api/usage/sessions/:id` for five minutes, 123 warn lines, and the log-spike alarm
 * rang. The outage itself is the host link's to report (it logs its own drop and reconnect).
 *
 * So the first such answer a caller gets from a route is the signal (warn); its repeats within the hour
 * (core/hosts/repeat-answers.ts) log at info and carry `repeats`, until that route answers that caller
 * again (noteRouteAnswered), when the next away answer is a new outage's first. The route's path has
 * its ids folded (route-condition.ts), so each session's poll of one route is one signal.
 *
 * The request logger asks it for every host-away answer, whichever route sent it; sendLinkFailure asks
 * it before writing its own line, and the request logger reads the same count back for that request.
 * Ratchet: tests/web/away-repeat.test.ts.
 */
import type { Request } from 'express'
import { normalizeRoutePath } from '../../core/notifications/route-condition.js'
import { forgetFinalAnswer, noteFinalAnswer } from '../../core/hosts/repeat-answers.js'
import { callerOf } from './handled-failure.js'

type Req = Parameters<typeof callerOf>[0] & Pick<Request, 'method' | 'originalUrl'> & { url?: string }

/** This request's count, so the route's line and the request log's line judge it once. */
const counted = new WeakMap<object, number>()
/** Keys with an away answer noted, so a route's success costs nothing when no outage is noted. */
const active = new Set<string>()
const ACTIVE_MAX = 500

function keyOf(req: Req): string {
  return `away-route\u0000${req.method} ${normalizeRoutePath(req.originalUrl ?? req.url ?? '')}\u0000${callerOf(req)}`
}

/** The same away answers this caller got from this route before this one (0 on an outage's first). */
export function noteRouteAway(req: Req): number {
  const had = counted.get(req)
  if (had !== undefined) return had
  const key = keyOf(req)
  const repeats = noteFinalAnswer(key)
  counted.set(req, repeats)
  active.delete(key)
  active.add(key)
  if (active.size > ACTIVE_MAX) active.delete(active.values().next().value as string)
  return repeats
}

/** The count noteRouteAway gave this request, or undefined when it was not an away answer. */
export function routeAwayCounted(req: object): number | undefined {
  return counted.get(req)
}

/** The route answered this caller (a 2xx or 3xx): its next away answer is a new outage's first. */
export function noteRouteAnswered(req: Req): void {
  if (active.size === 0) return
  const key = keyOf(req)
  if (active.delete(key)) forgetFinalAnswer(key)
}
