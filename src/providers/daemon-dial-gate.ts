/**
 * The host dial gate: no new link to a daemon or a host from a server that is stopping, or from a
 * trial start for the whole life of its process.
 *
 * Stopping: stopServer drops every daemon link (disconnectAllDaemons) and empties the pool, but
 * routes, WS clients and timers keep running until the HTTP server closes, and the next
 * `getDaemonConnection` used to dial the host again from scratch. 2026-11-10: a deploy's outgoing
 * server re-dialled clouddev 3 s after it dropped it, ran "daemon reconnected, redelivering pending
 * messages" and resumed a session's CLI, seconds before the new server did the same: two servers
 * delivering one queue. The stop closes the gate at its entry (existing connected links still
 * answer until they are dropped); the next startServer in this process opens it again (tests start
 * and stop many).
 *
 * Trial: a trial start (the boot policy's trial column, boot-policy.ts: a leader switch's test start
 * of the new leader, or the restore drill's boot check) speaks to no host. 2026-11-29: a switch's
 * trial ran the session runner's startup recovery, which sent a queued line to a lead session still
 * running on the old machine's daemon. The trial declares no home move (moved-home.ts), so that
 * daemon kept the new home as a Walnut of its own; the leading server's move was then refused
 * there (`own_record_same`) and so were its stops of the sessions (`not_owned`, `other_walnut`).
 * Declaring the move from the trial is no answer: a trial that rolls back would leave every host
 * following a home that never led. So every dial refuses instead, with `trial_dials_no_host`,
 * tagged `no-link` (the command never reached the host): a delivery, a stop or any session op
 * fails closed and its row waits for the server that leads. setBootMode closes it when a boot
 * turns trial (one place, both purposes), and it stays closed through the trial's own stop (whose
 * setBootMode('normal') opens nothing): only the next startServer of the process opens it.
 *
 * Two checks, because the two closures reach different code:
 *   - `assertDaemonDialsOpen` / `daemonDialsClosed`: either closure. The daemon pool and the code
 *     beside it (host-lost.ts, the transfer client) read these.
 *   - `assertNoTrialDial` / `trialDialRefusal`: the trial alone. The dials outside the pool (an
 *     ssh one-shot, the terminal's ssh, the stream lane, the companion's session stream, the
 *     in-process runtime's start and connect) read these,
 *     so a stopping server outside a trial does exactly what it did before.
 * Every dial site in src/ is listed in tests/core/leader/switch/trial-dials-no-host.test.ts, which
 * fails on one that is not.
 *
 * Zero imports beyond link-failure: the pool, the boot policy and the server all load it.
 */
import { markLinkFailure } from './link-failure.js'

let closed = false
/** The trial's purpose while a trial start runs ('leader-switch' or 'restore-drill'), else null. */
let trial: string | null = null

/** The code of a dial refused in a trial start. */
export const TRIAL_DIAL_REFUSED = 'trial_dials_no_host'

/** A dial a trial start refused: the command never reached the host (tagged `no-link`). */
export class TrialDialRefused extends Error {
  readonly code = TRIAL_DIAL_REFUSED
  constructor(readonly target: string, readonly purpose: string) {
    super(`Not connecting to ${target}: a ${purpose} trial start speaks to no host; the server that leads connects`)
    this.name = 'TrialDialRefused'
  }
}

/** stopServer's entry: from now on no connection is dialled or re-dialled. */
export function closeDaemonDials(): void { closed = true }
/**
 * startServer only: a new boot of this process, so both closures clear (a trial start's boot closes
 * the trial gate again before anything dials).
 */
export function resetDaemonDialsForBoot(): void { closed = false; trial = null }
/**
 * Undo the stop's closure only (the Demo's last confirm, commands/demo-server.ts): a trial start
 * stays a trial start, whatever reopens, until the next startServer.
 */
export function reopenDaemonDials(): void { closed = false }
/** Whether either closure holds: the server stops, or it is a trial start. */
export function daemonDialsClosed(): boolean { return closed || trial !== null }

/**
 * Whether this process is a trial start whose dials are refused: the trial reports it (TrialServerInfo,
 * GET /api/leader/status) and the switch and the restore drill check it before trusting the trial.
 */
export function trialDialsClosed(): boolean { return trial !== null }

/** setBootMode only (boot-policy.ts): a trial start closes every dial until the next startServer. */
export function closeDaemonDialsForTrial(purpose: string): void { trial = purpose }

/** The trial's refusal of a dial of `target` (tagged `no-link`) when this process is a trial start, else null. */
export function trialDialRefusal(target: string): TrialDialRefused | null {
  return trial === null ? null : markLinkFailure(new TrialDialRefused(target, trial), 'no-link')
}

/** Throw the trial's refusal when this process is a trial start; nothing otherwise. */
export function assertNoTrialDial(target: string): void {
  const refused = trialDialRefusal(target)
  if (refused) throw refused
}

/** Throw a link failure when the server is stopping or is a trial start; the server that leads dials for itself. */
export function assertDaemonDialsOpen(hostKey: string): void {
  assertNoTrialDial(hostKey)
  if (!closed) return
  throw markLinkFailure(
    new Error(`Not connecting to ${hostKey}: this Walnut server is shutting down, and the next one connects`),
    'no-link',
  )
}
