/**
 * One agent's sweep of ids that do not exist is a few warn lines per route, not one per id.
 *
 * A read of a record by id that Walnut does not hold answers 404, and that is the route working:
 * the caller asked whether it exists. An agent that checks a list of ids it found elsewhere (the
 * transcripts on a host, the directories of a cleanup) gets many such answers in a row, each for a
 * different id, so markRepeatAnswer (one id read again) never quiets them. 2026-11-16 one agent
 * looked up 2998 transcript ids; 2026-12-08 (UTC) an agent mapped 156 transcripts on a dev host to Walnut
 * sessions, 34 of them subagent or foreign sessions, and its 47 `GET /api/sessions/<id> → 404`
 * lines in 94 seconds rang the log-spike alarm.
 *
 * So for a caller that is an agent or a script (x-walnut-caller-sid, or a caller kind), the first
 * LOOKUP_MISS_WARN misses of a route (its ids folded) in an hour from the first log at warn, and
 * the rest at info with `misses`, the count before this one. A person's browser keeps one warn per
 * 404: a panel asking for records that are gone is a bug of the panel. A 404 its route already
 * marked as a repeat of one id (markRepeatAnswer) is quiet by that rule and does not count here. Ratchet:
 * tests/web/lookup-miss.test.ts.
 */
import type { Request } from 'express'
import { CALLER_KIND_HEADER } from '../../lib/cli-sender.js'
import { callerOf } from './handled-failure.js'

/** The misses of one route an agent gets at warn within the hour; the next ones are info. */
export const LOOKUP_MISS_WARN = 5
/** A caller's count of a route starts again this long after its first miss. */
const WINDOW_MS = 60 * 60_000
/** The (caller, route) counts kept at most; the oldest go first, and its next miss warns again. */
const MAX = 1_000

/** Its own map, not repeat-answers.ts: a sweep's keys must never push out a poll's. */
const counts = new Map<string, { n: number; since: number }>()

type Req = Parameters<typeof callerOf>[0] & Pick<Request, 'method'>

function hasHeader(req: Pick<Request, 'headers'>, name: string): boolean {
  const raw = req.headers[name]
  const v = Array.isArray(raw) ? raw[0] : raw
  return typeof v === 'string' && v.trim() !== ''
}

/** A route with its ids folded: request-logger's routeShape, plus an all-digit segment. */
function shapeOf(route: string): string {
  return route.split('/').map((seg) => (/^\d+$/.test(seg) ? ':id' : seg)).join('/')
}

/**
 * For a read answered 404: the same caller's misses of this route before this one in the current
 * hour, or undefined when the caller is a person (no count is kept for them).
 */
export function noteLookupMiss(req: Req, route: string, now = Date.now()): number | undefined {
  if (req.method !== 'GET' && req.method !== 'HEAD') return undefined
  if (!hasHeader(req, 'x-walnut-caller-sid') && !hasHeader(req, CALLER_KIND_HEADER)) return undefined
  const key = `${callerOf(req)}\u0000${req.method} ${shapeOf(route)}`
  const last = counts.get(key)
  const fresh = !last || now - last.since >= WINDOW_MS
  const before = fresh ? 0 : last.n
  counts.delete(key)
  counts.set(key, { n: before + 1, since: fresh ? now : last.since })
  if (counts.size > MAX) counts.delete(counts.keys().next().value as string)
  return before
}

/** True when this miss is past the ones that warn. */
export function isQuietLookupMiss(misses: number | undefined): boolean {
  return misses !== undefined && misses >= LOOKUP_MISS_WARN
}

/** Tests: forget every count. */
export function resetLookupMissesForTest(): void {
  counts.clear()
}
