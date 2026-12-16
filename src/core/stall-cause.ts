/**
 * Whose fault an event-loop stall is: Walnut's own work, or the machine.
 *
 * The stall flight recorder gives every probe-late hold of a second or more a
 * verdict (stall-recorder-hold.ts). `starved` and `paging` mean the loop thread
 * barely ran in the hold because the machine did not run it (CPU or memory
 * pressure, swap), so no Walnut code path is there to fix. On 2026-11-09 the
 * health alarm counted every stall alike and opened a "fix Walnut" task for 17
 * holds of 18 that read `starved` (the server ran 22 ms of CPU in a 2.9 s hold,
 * load 42 to 175, 315 MB free, 17 GB in the compressor, the disk 6 GB from full).
 * A hold the loop spent waiting inside its own synchronous call (the kept profile on time and
 * mostly in writeFileSync, openSync, spawn or a SQLite statement) reads `off-cpu`, Walnut's:
 * the kernel made the call slow, but Walnut made it on the loop (2026-12-09).
 *
 * So each stall is counted under one of two health metrics: the own one feeds
 * the `eventloop.stall` alarm (a fix task), the machine one `eventloop.starved`
 * (shown on the Health page). A hold with no verdict (the recorder is off, or it
 * was under a second) counts as Walnut's: nothing showed it was the machine.
 */

import type { HoldVerdict } from './stall-recorder-hold.js'

export type StallCause = 'own' | 'machine'

export const STALL_OWN_METRIC = 'eventloop.stall.own'
export const STALL_MACHINE_METRIC = 'eventloop.stall.machine'

/**
 * The warn lines the event-loop monitor writes for each stall it sees (subsystem
 * `web`). They are the per-event record of what the two stall alarms judge, so
 * the log alarms leave them to those (AlarmDef.logLines): 2026-11-16 the log
 * spike rang on 30 "probe late" lines in an hour, 24 of them holds under a
 * second and 6 the machine's, while the stall alarm read OK.
 */
export const STALL_LOG_SUBSYSTEM = 'web'
export const PROBE_LATE_MESSAGE = 'event-loop blocked (probe late)'
export const HISTOGRAM_STALL_MESSAGE = 'event-loop stall detected (histogram)'
/**
 * The stall flight recorder's lines for the short holds (stall-recorder-short.ts): the flight
 * record of a hold of 250 ms and up that kept no whole profile window, and the line that counts
 * such holds past their hourly cap. Left to the stall alarms like the two above: the records come
 * to 30 in a bad hour (their cap), which is the log spike's floor, and the holds are the ones the
 * histogram line already reports.
 *
 * The record has a name of its own, apart from a stall's `event-loop stall flight record`, because
 * every reader of that line takes each one for a stall of a second or more: the log alarms count
 * them (2026-11-20 their spike found the board scan that held the loop for one to six seconds),
 * and a drill fails on one outside its pause (tests/helpers/replica-cluster.ts stallsOutsidePause).
 */
export const SHORT_HOLD_RECORD_MESSAGE = 'event-loop short hold flight record'
export const SHORT_HOLDS_CAPPED_MESSAGE = 'event-loop short holds past the hourly slice cap'

/** Every verdict, classified. A new verdict fails to compile until it is listed here. */
export const CAUSE_OF_VERDICT: Readonly<Record<HoldVerdict, StallCause>> = {
  cpu: 'own',
  gc: 'own',
  // A blocking call on the loop (sync I/O, a lock) is Walnut code.
  'off-cpu': 'own',
  starved: 'machine',
  paging: 'machine',
}

export function stallCauseOf(hold: Record<string, unknown> | undefined): StallCause {
  const v = hold?.verdict
  if (typeof v === 'string' && Object.prototype.hasOwnProperty.call(CAUSE_OF_VERDICT, v)) {
    return CAUSE_OF_VERDICT[v as HoldVerdict]
  }
  return 'own'
}

export function stallMetricOf(hold: Record<string, unknown> | undefined): string {
  return stallCauseOf(hold) === 'machine' ? STALL_MACHINE_METRIC : STALL_OWN_METRIC
}
