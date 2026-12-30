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
 * to 60 in a bad hour (their caps), over the log spike's floor of 30, and the holds are the ones the
 * histogram line already reports.
 *
 * The record has a name of its own, apart from a stall's `event-loop stall flight record`, because
 * every reader of that line takes each one for a stall of a second or more: the log alarms count
 * them (2026-11-20 their spike found the board scan that held the loop for one to six seconds),
 * and a drill fails on one outside its pause (tests/helpers/replica-cluster.ts stallsOutsidePause).
 */
export const SHORT_HOLD_RECORD_MESSAGE = 'event-loop short hold flight record'

/**
 * The flight record of a stall of a second or more. One the machine caused (its final verdict
 * `starved` or `paging`) is written under a name of its own, so the log alarms leave it to the
 * stall alarms (`eventloop.starved` is the one that measures those holds); one that was Walnut's, or has no verdict,
 * keeps the line the log alarms count, since that line is how they find Walnut's own stalls
 * (2026-11-20, the board scan). 2026-12-18 08Z on the Mac: an Instruments trace another task ran
 * filled the machine's memory (36 GB in the compressor of 48, 60 MB free, 3 GB a minute swapped
 * out); 43 flight records came in 4 minutes, 27 of them `starved`, and the log spike opened a
 * "fix Walnut" task for them while the stall alarm, which splits them by cause, read OK.
 *
 * Both names start alike, so a reader that greps the first finds both (scripts/walnut-logs.sh stalls).
 */
export const STALL_RECORD_MESSAGE = 'event-loop stall flight record'
export const MACHINE_STALL_RECORD_MESSAGE = `${STALL_RECORD_MESSAGE} (machine)`

/** The name a stall's flight record is written under, by its final hold context. */
export function stallRecordMessageOf(hold: Record<string, unknown> | undefined): string {
  return stallCauseOf(hold) === 'machine' ? MACHINE_STALL_RECORD_MESSAGE : STALL_RECORD_MESSAGE
}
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

interface HeldEvidence {
  blocking?: { calls?: ReadonlyArray<{ kind?: unknown; what?: unknown; label?: unknown; site?: unknown; ms?: unknown; maxMs?: unknown }> }
  holds?: ReadonlyArray<{ id?: unknown; gapMs?: unknown; cap?: unknown; unfiled?: unknown }>
}

/** The share of the hold one blocking call (or one noted hold) must cover to be named as what held it. */
const HELD_BY_SHARE = 0.7

/**
 * What held the loop, for both stall lines: the blocking call that covers it, else the flight record
 * that carries the longest hold's id (written once the profile is cut, so it can only be pointed to;
 * a stall's own record has it in `holdIds`), else null: also when that hold keeps no record.
 * `stallMs` is the line's own length. The probe's lateness leaves out what ran before the probe was
 * due, so a longer noted hold is the hold.
 *
 * The line's suspectSection is what was open meanwhile, and that is rarely what held it: of the 86
 * lines of a second or more on 2026-12-22 to 24, 45 named a background section that was only
 * waiting, while a forced collection or a SQLite commit held the loop.
 */
export function heldByOf(stallMs: number, evidence: HeldEvidence): string | null {
  const gapOf = (h: { gapMs?: unknown } | undefined) => Number(h?.gapMs) || 0
  const callMs = (c: { ms?: unknown; maxMs?: unknown } | undefined) => Number(c?.maxMs ?? c?.ms) || 0
  const hold = [...(evidence.holds ?? [])].sort((a, b) => gapOf(b) - gapOf(a))[0]
  const least = Math.max(stallMs, gapOf(hold)) * HELD_BY_SHARE
  const top = [...(evidence.blocking?.calls ?? [])].sort((a, b) => callMs(b) - callMs(a))[0]
  if (top && callMs(top) >= least) return [top.kind, top.what, top.label ?? top.site].filter(Boolean).join(' ').slice(0, 160)
  return hold?.id && !hold.cap && !hold.unfiled && gapOf(hold) >= least ? `flight record ${String(hold.id)}` : null
}

export function stallMetricOf(hold: Record<string, unknown> | undefined): string {
  return stallCauseOf(hold) === 'machine' ? STALL_MACHINE_METRIC : STALL_OWN_METRIC
}
