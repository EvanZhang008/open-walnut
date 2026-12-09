/**
 * A background update of a host's Walnut server waits while this machine's network settles after a
 * wake or a network change (host-wake-signal.ts notes both, daemon-reconnect-cause.ts keeps the last;
 * a server started right after a wake also counts the machine's own wake time, noteMachineWokeAt).
 *
 * 2026-12-09 01:41Z: the Mac woke on a weak network, a deploy restarted the server 23 s later, and the
 * new build's background update of the dev host's daemon pushed a 36 MB delta and then the whole
 * 88 MB file from 01:45 to 01:58. Each single stream ran into its 3 minute timeout instead of being
 * cut in seconds, as it is on a good network, and while one ran the other link to the same machine
 * carried nothing the Mac sent: the host saw the Mac's sockets silent for 2 minutes, every open to the
 * host's server timed out after 10 s, and four of the user's messages to sessions there waited 7 to 9
 * minutes. The lines went 26 s after the 88 MB stream was killed. No person waits on such an update
 * (the running build keeps serving), so an automatic one is not started until no wake or network
 * change was seen for UPDATE_SETTLE_AFTER_SIGNAL_MS. Signals come only around a sleep or a network
 * change (none in the steady hours of that day), so a steady machine never waits. It is asked once,
 * before anything is read or sent: an update already uploading is not stopped by it, and one asked
 * for, asked over busy, or overdue (daemon-update-behind.ts) does not wait for it.
 */
import { lastHostSignalAt } from './daemon-reconnect-cause.js'

/** How long after the last wake or network change an automatic update waits. */
export const UPDATE_SETTLE_AFTER_SIGNAL_MS = 10 * 60_000

/** One reason, the same each time it holds, so the postpone is said once (daemon-hold-news.ts). */
export const NETWORK_SETTLE_WHY = `this machine woke or changed network in the last ${UPDATE_SETTLE_AFTER_SIGNAL_MS / 60_000} minutes; the update waits until its links settle`

let machineWokeAt = 0

/**
 * The machine's own last wake (the kernel's), read at this server's start: a server started after
 * the wake (a deploy right after it) saw no signal of it.
 */
export function noteMachineWokeAt(at: number): void {
  if (Number.isFinite(at) && at > machineWokeAt) machineWokeAt = at
}

/** Tests: forget the wake noted at start. */
export function _resetMachineWokeAtForTesting(): void {
  machineWokeAt = 0
}

/**
 * How long an automatic update still waits for the network to settle (0: it may go). Never more
 * than the window: a clock set back after a wake does not stretch it.
 */
export function networkSettleLeftMs(now: number = Date.now(), lastSignalAt: number = Math.max(lastHostSignalAt(), machineWokeAt)): number {
  if (!(lastSignalAt > 0)) return 0
  return Math.min(UPDATE_SETTLE_AFTER_SIGNAL_MS, Math.max(0, lastSignalAt + UPDATE_SETTLE_AFTER_SIGNAL_MS - now))
}
