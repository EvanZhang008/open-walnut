/**
 * The longest a page's polled read waits on a session's host before it answers without it (the kept
 * state, or the host's reconnecting answer). Under the usage watch's slow read (SLOW_READ_MS, 5 s) and
 * under the page's own timeout for the poll, so a host that does not answer makes the poll say so
 * quickly instead of holding it: the next poll asks again, and a late answer comes with it.
 *
 * 2026-11-23: the supervision read waited past the page's 8 s timeout on a loaded host. 2026-12-01: the
 * budget read waited its 10 s on clouddev's daemon that did not answer (after a link drop at 17:42Z and
 * the Mac's wake at 18:14Z), 12 slow reads in an hour. tests/web/routes/read-waits-under-slow-read.test.ts
 * holds every polled host read to it.
 */
export const POLLED_HOST_READ_MS = 4_500

/**
 * The ceiling of a polled request that joins a shared read already known slow: one that ran past an
 * earlier request's whole ceiling and goes on (remote-read-bound.ts sharedHostRead). Waiting out a
 * whole POLLED_HOST_READ_MS again for it only holds the page's connection: the page shows the copy
 * it holds marked loading, asks again and joins the same read, and its result goes to whoever asks
 * next. A read nobody waited out before keeps the whole ceiling.
 *
 * 2026-12-10: after clouddev's server updated at 15:49Z, and again after the Mac's restart at 15:50Z,
 * two open pages' history polls each waited the whole 4.5 s, about 7 each in a row, to serve the same
 * kept copy, while each read on the host took 13 to 27 s.
 */
export const POLLED_JOIN_SLOW_READ_MS = 1_500

/**
 * The ceiling of a page's request (preferCopy, with a ceiling) that joins a read already known slow:
 * POLLED_JOIN_SLOW_READ_MS at most, within its own. Any other request keeps its own (empty). Used by
 * remote-read-bound.ts for a shared read an earlier request gave up on, and through slowJoinWaitMs
 * by sessions/host-history-inflight.ts for a host-judged read older than a whole ceiling.
 */
export function joinCeilingOf(ask: { preferCopy?: boolean; answerByAt?: number }): { answerByAt: number; answerByMs: number } | Record<string, never> {
  if (ask.preferCopy !== true || ask.answerByAt === undefined || !Number.isFinite(ask.answerByAt)) return {}
  const now = Date.now()
  const answerByAt = Math.min(ask.answerByAt, now + POLLED_JOIN_SLOW_READ_MS)
  return { answerByAt, answerByMs: Math.max(0, answerByAt - now) }
}

/**
 * How long a page's request that joins a read started at `startedAt` waits for it before it answers
 * "still loading": null while the read is younger than a whole POLLED_HOST_READ_MS (wait for it as
 * before) or the request has no ceiling, else its joinCeilingOf. Only a wait on a read already under
 * way: the read itself is bounded where it started.
 */
export function slowJoinWaitMs(startedAt: number, answerByAt: number): number | null {
  if (Date.now() - startedAt < POLLED_HOST_READ_MS) return null
  const c = joinCeilingOf({ preferCopy: true, answerByAt })
  return 'answerByMs' in c ? c.answerByMs : null
}

/**
 * A request's own ceiling on its host reads (remote-read-bound.ts `answerByMs`), counted from when the
 * request arrived: what is left of POLLED_HOST_READ_MS. Past it the read answers "still loading" and goes
 * on; the page keeps what it shows and asks again, joining the read (a shared one keeps its result).
 *
 * 2026-12-01: GET /api/sessions/:id/history held its requests 5 to 20 s on clouddev reads right after the
 * link came back, the Mac woke or restarted, or the host's daemon restarted (15 slow reads in a day, 10 in
 * the hour of 17:42Z), while the same reads took 0.3 s once warm: its reads were bounded by progress
 * alone, which lets a read that keeps arriving hold its request for a minute.
 */
export function requestReadWait(requestAt: number): { answerByMs: number } {
  return { answerByMs: Math.max(0, requestAt + POLLED_HOST_READ_MS - Date.now()) }
}

/**
 * How long a page's request whose answer this server already holds a copy of waits on a connected
 * host before it answers that copy marked loading (remote-read-bound.ts `copyHeldMs`). The read and
 * its own waits (its copy on disk, a host back soon) keep the request's whole ceiling, and the page's
 * next ask (HISTORY_LOADING_JOIN_GAP_MS later) joins the read and gets the fresh answer. A request
 * with no copy keeps the whole POLLED_HOST_READ_MS: an answer of nothing is worth waiting for, and
 * so does a request whose link is still being dialled (a degraded answer there is "Reconnecting").
 *
 * 2026-12-10/11: on clouddev, reached through a relay, a small answer waited behind the multi-MB
 * answers on the one link (one-way p90 2.9 s, p95 7.6 s, p99 13.9 s) while the host's own read took
 * 4 to 100 ms; 1 in 7 full history reads held its request to the 4.5 s ceiling to serve the copy
 * this server already had.
 */
export const COPY_HELD_READ_MS = 400

/** What is left of COPY_HELD_READ_MS since the request arrived (remote-read-bound.ts `copyHeldMs`). */
export function copyHeldWait(requestAt: number): { copyHeldMs: number } {
  return { copyHeldMs: Math.max(0, requestAt + COPY_HELD_READ_MS - Date.now()) }
}
