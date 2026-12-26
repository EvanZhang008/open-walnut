/**
 * A 503 whose body says `host_reconnecting` (HOST_RECONNECTING, core/hosts/remote-read-bound.ts):
 * the route's designed answer that the host it reads through is not reachable now. Every route
 * that answers one carries that code (link-failure-answer.ts, the history, files and session
 * routes), in `code` or in a v1 `error.code`, so it is recognized here once, from the body,
 * whichever route sent it. Real use counts such an answer as unreachable, as an op call's is,
 * never as the route's own server error; any other 503 stays one (2026-11-23: deploys cut the
 * clouddev link and the history route's "Reconnecting" answers rang as its server errors).
 */
import type { Response } from 'express'
import { HOST_RECONNECTING } from '../../core/hosts/remote-read-bound.js'
import { NOTES_INDEX_BUILDING } from '../../core/notes-index-errors.js'

const HOST_UNREACHABLE = Symbol('walnut.hostUnreachableAnswer')
const SERVER_STOP = Symbol('walnut.serverStopAnswer')
const INDEX_BUILDING = Symbol('walnut.indexBuildingAnswer')
const KEPT_COPY = Symbol('walnut.keptCopyAnswer')
type Marked = Response & { [KEPT_COPY]?: true; [HOST_UNREACHABLE]?: true; [SERVER_STOP]?: true; [INDEX_BUILDING]?: true }

/**
 * The 503 code of work this server's own stop cut short (core/server-stopping.ts ServerStoppingError,
 * host-exec-target.ts hostAwayError while stopping, transfers, engine switches). The stop is logged
 * once (`SERVER EXIT`), so such an answer logs at info, never a warn line each: 2026-12-01 each deploy
 * cut the nine clouddev job reads in flight, nine warn lines a deploy, and with the Mac's sleeps
 * rang the log-spike alarm (tests/core/hosts/repeat-answers.test.ts).
 */
export const SERVER_STOP_CODE = 'server_restarting'

/**
 * Every 503 code that says the machine the answer lives on is not reachable now: this host's own
 * (HOST_RECONNECTING) and a replica's words for its Mac or its bridge being away. Each literal 503 a
 * route answers, and each 503 a host call throws in src/core/hosts, is either one of these or listed as the
 * route's own (tests/web/host-away-503-ratchet.test.ts),
 * so a new route's host-away answer cannot ring as its server error (2026-11-26: the budget route).
 */
export const HOST_AWAY_CODES: ReadonlySet<string> = new Set([
  // host_offline: a host call's (host_exec, host_http, host_mcp_call, host_copy) "the host is not
  // reachable or was lost under the call" (core/hosts/host-exec-target.ts hostAwayError). 2026-12-01:
  // while the Mac slept, six job reads polling clouddev answered it 31 times in an hour, each a warn
  // line, because the code was missing here (tests/web/host-away-503-ratchet.test.ts now reads core's).
  HOST_RECONNECTING, 'host_offline', 'bridge_offline', 'bridge_unavailable', 'bridge_unconfirmed', 'primary_unreachable', 'primary_unavailable', 'primary_only',
  'leader_only', 'needs_leader', 'vault_not_here', 'not_here',
])

/** The error code of a body, in either shape a route answers: `{ code }` or `{ error: { code } }`. */
function codeOf(body: unknown): string | undefined {
  if (!body || typeof body !== 'object') return undefined
  const b = body as { code?: unknown; error?: unknown }
  if (typeof b.code === 'string') return b.code
  const inner = !!b.error && typeof b.error === 'object' ? (b.error as { code?: unknown }).code : undefined
  return typeof inner === 'string' ? inner : undefined
}

/** Watch this response's JSON body for a host-unreachable 503 (the request logger calls it once per request). */
export function watchHostUnreachableAnswer(res: Response): void {
  // A response with no JSON writer (a bare stub) has no body to read: nothing to watch.
  if (typeof res.json !== 'function') return
  const json = res.json.bind(res)
  res.json = ((body?: unknown) => {
    const code = res.statusCode === 503 ? codeOf(body) : undefined
    const copy = body as { degraded?: unknown; stale?: unknown } | null | undefined
    if (res.statusCode < 400 && copy && typeof copy === 'object' && (copy.degraded || copy.stale === true)) (res as Marked)[KEPT_COPY] = true
    if (code && HOST_AWAY_CODES.has(code)) (res as Marked)[HOST_UNREACHABLE] = true
    if (code === SERVER_STOP_CODE) (res as Marked)[SERVER_STOP] = true
    if (code === NOTES_INDEX_BUILDING) (res as Marked)[INDEX_BUILDING] = true
    return json(body)
  }) as Response['json']
}

/**
 * True when this answer was a copy kept here because the live read did not come (`degraded`, or the
 * history route's `stale`): it does not say the host is back, so it ends no outage's repeat count
 * (away-repeat.ts). A poll of the newest page beside an older one would otherwise warn every time.
 */
export function isKeptCopyAnswer(res: Response): boolean {
  return (res as Marked)[KEPT_COPY] === true
}

/** True when this response was a 503 saying its host is not reachable now. */
export function isHostUnreachableAnswer(res: Response): boolean {
  return res.statusCode === 503 && (res as Marked)[HOST_UNREACHABLE] === true
}

/** True when this response was a 503 saying this server's own stop cut the work short. */
export function isServerStopAnswer(res: Response): boolean {
  return res.statusCode === 503 && (res as Marked)[SERVER_STOP] === true
}

/**
 * True when this response was a 503 saying that the notes are still being indexed. The page asks again
 * every two seconds until they are, so each is one info line, and real use never counts it as an error.
 */
export function isIndexBuildingAnswer(res: Response): boolean {
  return res.statusCode === 503 && (res as Marked)[INDEX_BUILDING] === true
}
