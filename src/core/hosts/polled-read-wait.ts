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
