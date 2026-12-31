/**
 * How long a held job read leaves its host's answer to come back, per host, from what that host's
 * recent answers took.
 *
 * A read under a caller's deadline (a session's gateway, a relayed op) asks the host to hold it for
 * what is left less this margin, and gives the answer the margin to get back (host-exec-jobs.ts
 * readOn, host-exec-wait.ts readAgain). The margin was a fixed 2 s. 2026-12-10: clouddev at load 110
 * on 48 cores sent its answer 2.3 s after the wait at p80, 5 s at p90, 8 s at p95 (it was 0.25 s at
 * p90 the day before); one held read in eight ran out and came back 503, the host still linked.
 *
 * So each read that held its whole wait notes how much longer its answer took, timed around the send
 * alone (host-exec.ts readJob; a read that ended early on new output says nothing about it), a read that
 * ran out notes more than the time its wait left it, and the next read leaves the slowest of the last
 * answers but one, plus half a second: at most 8 s, and at most half of what the caller has once that
 * is over 4 s (the old 2 s is the floor). A read that comes back early costs a call; one that runs out
 * costs its whole wait and a 503.
 */
const MIN_MS = 2_000
const MAX_MS = 8_000
const PAD_MS = 500
/** The answers remembered per host: about the last minutes of a polled run. */
const KEPT = 20
/** A sample past this says the read was lost, not slow. */
const SAMPLE_MAX_MS = 30_000

const lags = new Map<string, number[]>()
/** Per host, whether each of its last held reads ran out (KEPT of them). */
const ranOut = new Map<string, boolean[]>()
/**
 * A host whose last KEPT held reads ran out at least this often keeps answering late; fewer is the
 * tail every loaded machine has. 2026-12-31: over 50 test machines at full CPU, 592 of 36,000 held
 * reads (1.6%) ran out, each asked again and answered. One warn per host and hour made 62 an hour.
 */
const OFTEN = 3

/** A held read's answer came `ms` after its wait ended (a read that ran out: more than its margin). */
export function noteAnswerLag(host: string, ms: number): void {
  if (!Number.isFinite(ms) || ms < 0) return
  const xs = lags.get(host) ?? []
  xs.push(Math.min(ms, SAMPLE_MAX_MS))
  if (xs.length > KEPT) xs.shift()
  lags.set(host, xs)
}

/** The margin the next held read on `host` leaves its answer, with `budgetMs` left for the whole call. */
export function answerMarginMs(host: string, budgetMs: number): number {
  const xs = lags.get(host)
  let want = MIN_MS
  if (xs && xs.length > 0) {
    const sorted = [...xs].sort((a, b) => a - b)
    // The slowest but one: one odd answer does not halve every read's wait.
    want = Math.max(MIN_MS, Math.min(MAX_MS, sorted[Math.max(0, sorted.length - 2)]! + PAD_MS))
  }
  return Math.max(MIN_MS, Math.min(want, Number.isFinite(budgetMs) ? Math.floor(budgetMs / 2) : want))
}

/**
 * Note what one held read's answer told: `waitMs` asked of the host, sent at `sentAt`, answered now.
 * `held`: the read held its whole wait (the run still goes, nothing new came), so the time past the
 * wait is the way back; a read that ended early on output says nothing of it. `ranOutAfterMs`: the
 * call's timer ended it first, that long after it was sent, so the way back was longer than what the
 * wait left of it.
 */
export function noteHeldRead(host: string, waitMs: number, sentAt: number, outcome: { held: boolean } | { ranOutAfterMs: number }, now = Date.now()): void {
  if (waitMs <= 0) return
  const late = 'ranOutAfterMs' in outcome
  ranOut.set(host, [...(ranOut.get(host) ?? []), late].slice(-KEPT))
  if ('ranOutAfterMs' in outcome) { noteAnswerLag(host, Math.max(0, outcome.ranOutAfterMs - waitMs) + 1_000); return }
  if (!outcome.held) return
  const lag = now - sentAt - waitMs
  if (lag >= 0) noteAnswerLag(host, lag)
}

/** The held reads on `host` keep running out, not one of many. */
export function answersLateOften(host: string): boolean {
  return (ranOut.get(host) ?? []).filter(Boolean).length >= OFTEN
}

/** Tests: forget every host's answers. */
export function resetAnswerMarginsForTest(): void {
  lags.clear()
  ranOut.clear()
}
