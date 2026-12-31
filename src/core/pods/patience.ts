/**
 * How long a step on a pod may take, counted only while this Walnut could look after it.
 *
 * A pod is opened, woken and set up by the leader, often a laptop. Counted on the wall clock, a deadline
 * ran out while the laptop slept: a pod that was fine was given up in the first second after the wake,
 * and the other cluster too, since no link was back yet (2026-12-31). So these do not count:
 *  - this machine asleep, and no Walnut running on it (lib/sleep-ledger.ts);
 *  - no link to any other machine (host-link-ledger.ts), for at most OFFLINE_MAX_MS; when fewer than two
 *    were linked to begin with, that machine being off looks the same, so for at most ONE_MACHINE_MAX_MS.
 * After the latest of them there is always BACK_MS left, for the links and the controllers to come back.
 * One cluster or one host away while others answer does count: that is a failure to act on.
 *
 * Every wait in this folder is one of these (tests/core/pods/patience.test.ts).
 */
import { serverDownIntervals, sleepIntervals } from '../../lib/sleep-ledger.js'
import { machinesLinkedAt, noLinkIntervals } from '../../providers/host-link-ledger.js'

/** Our own number: links redial and a controller answers well within it. */
export const BACK_MS = 3 * 60_000
/** Our own number: past a night with no link to any machine, the machines are gone and not the network. */
export const OFFLINE_MAX_MS = 12 * 60 * 60_000
/** Our own number: long enough for a ride with no network, short enough that a cluster that is off is told the same day. */
export const ONE_MACHINE_MAX_MS = 60 * 60_000

export interface Patience { leftMs(): number; over(): boolean }

/** Up to `ms` from `since` (wall clock). */
export function patience(ms: number, from: number = Date.now()): Patience {
  const since = Number.isFinite(from) ? from : Date.now()
  const offlineMax = machinesLinkedAt(since) > 1 ? OFFLINE_MAX_MS : ONE_MACHINE_MAX_MS
  const leftMs = () => {
    if (ms === Infinity) return Infinity
    const now = Date.now()
    const away = [...sleepIntervals(since, now), ...serverDownIntervals(since, now), ...noLinkIntervals(since, Math.min(now, since + offlineMax))].sort((a, z) => a.start - z.start)
    let gone = 0
    let end = since
    for (const a of away) { gone += Math.max(0, a.end - Math.max(a.start, end)); end = Math.max(end, a.end) }
    const left = ms - (now - since - gone)
    return Math.max(0, away.length ? Math.max(left, BACK_MS - (now - end)) : left)
  }
  return { leftMs, over: () => leftMs() <= 0 }
}

/** Aborts once `p` is over: for work that asks between its steps whether to go on. `clear` when it is done. */
export function patienceSignal(p: Patience, why: string, everyMs = 5_000): { signal: AbortSignal; stop(why: string): void; clear(): void } {
  const ctl = new AbortController()
  const timer = setInterval(() => { if (p.over()) ctl.abort(new Error(why)) }, everyMs)
  timer.unref?.()
  return { signal: ctl.signal, stop: (w) => ctl.abort(new Error(w)), clear: () => clearInterval(timer) }
}
