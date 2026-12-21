/**
 * What this machine recorded of its own sleeps and wakes around a check's run (lib/sleep-ledger.ts),
 * in the shape checkStrainOf reads (trigger-check-core.ts MachineRecord): the daemon reads its own
 * host's, the server its own and adds its starved spans (core/cron/server-machine-record.ts). The caller
 * names where the window begins (trigger-check-core.ts strainWindowStart).
 *
 * A sleep is looked for a day back from the window, so one that began before the run is told with its
 * whole length (a night's sleep reads as the 835 s or 9 h it was, not the part inside the window).
 *
 * A sleep is placed at the first look at the clocks after it (sleep-ledger.ts), so a process that looks
 * only when a check fails would place a sleep of hours ago at that failure: the daemon looks on every
 * trigger tick and at every run's start (noteMachineClocks), the server every second. A forward step
 * of the wall clock of more than 5 s (a VM resumed, an NTP step) reads as a sleep too; the server's one
 * excuse per run of failures (trigger-apply.ts) bounds what that can excuse.
 *
 * Imports only the sleep ledger: the daemon carries this file, and trigger logic reaches its area
 * modules only as their `judge` (tests/providers/daemon-task-logic-ratchet.test.ts).
 */
import { noteSleepSinceLastLook, sleepIntervals, wakesWithoutSleep } from '../lib/sleep-ledger.js'

/** How far back a sleep that ended in the window is looked for, to tell its whole length. */
const SLEEP_LOOK_BACK_MS = 24 * 60 * 60_000

export interface OwnMachineRecord {
  sleeps: Array<{ start: number; end: number }>
  wakes: number[]
}

/** This machine's sleeps that ended in [since, toMs], and its wakes with no sleep there. */
export function ownMachineRecord(since: number, toMs: number): OwnMachineRecord {
  return {
    sleeps: sleepIntervals(since - SLEEP_LOOK_BACK_MS, toMs).filter((s) => s.end >= since),
    // wakesWithoutSleep takes (from, to]: one at the window's first millisecond counts too.
    wakes: wakesWithoutSleep(since - 1, toMs),
  }
}

/** Look at the clocks now, so a sleep since the last look is placed where it ended (sleep-ledger.ts). */
export function noteMachineClocks(): void {
  noteSleepSinceLastLook()
}
