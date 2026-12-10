/**
 * Does the Mac answer what the companion asks of it now? Its heartbeat says only that it is up: a
 * Mac whose server just restarted, or that is busy taking its hosts back, is heard and connected
 * while a call asked of it waits out its whole deadline (2026-12-10: after each of two deploy
 * restarts the phone's queue read of a session on a dev host took 10 to 20 s, each one alone).
 *
 * The control relay (web/routes/v1-control-relay.ts) says here how its calls went. Only a CHEAP
 * read that went out and got no answer makes the Mac `suspect` (the detail, the controls, the
 * queue: a heavy read or a write can run past its deadline on a healthy Mac, and a call that was
 * never sent says nothing). Any answer that arrives after that read was asked clears the mark, and
 * it lasts SUSPECT_MS at most, after which the next read asks again.
 *
 * Who reads this decides what a suspect Mac means for it (session-channel/companion-host-ops.ts
 * macSlow): a read with another source is answered from it; a read only the Mac can answer still
 * goes to it, and its answer is what clears the mark.
 */

/** How long one unanswered cheap read keeps the Mac suspect when nothing it answered since says otherwise. */
export const SUSPECT_MS = 30_000

/** The newest unanswered cheap read: when it was asked, and when its deadline ran out. */
let unansweredAskedAt = 0
let unansweredAt = 0
/** When the Mac last answered a call. */
let answeredAt = 0

/** The Mac answered a call (any reply, a refusal too). */
export function notePrimaryAnswered(at = Date.now()): void {
  answeredAt = Math.max(answeredAt, at)
}

/** A cheap read asked of the Mac at `askedAt` went out and got no answer by `at`. */
export function notePrimaryUnanswered(askedAt: number, at = Date.now()): void {
  if (askedAt < unansweredAskedAt) return
  unansweredAskedAt = askedAt
  unansweredAt = at
}

/**
 * A cheap read got no answer, the Mac has answered nothing since that read was asked (so a long
 * call that runs out after a newer one was answered marks nothing), and that was under SUSPECT_MS ago.
 */
export function primarySuspect(now = Date.now()): boolean {
  return unansweredAskedAt > answeredAt && now - unansweredAt < SUSPECT_MS
}

export function _resetPrimaryAnswersForTesting(): void {
  unansweredAskedAt = 0
  unansweredAt = 0
  answeredAt = 0
}
