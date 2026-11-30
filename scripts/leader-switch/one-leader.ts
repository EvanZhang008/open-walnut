/**
 * "Never two leaders", judged from the two machines' may-act logs (records.ts appendMayAct), so that it never passes
 * because two clocks disagree:
 *
 *   by record   each line is read under the permit record its process held when it wrote it (the record a lease or
 *               lost line names, carried to the door lines after it in the same log: one process writes them in
 *               order). The old leader acts only under records below every record the new leader acts under. No
 *               clock is read.
 *   by time     the new leader's times are taken onto the old leader's clock with the offset the rehearsal measured
 *               between the two machines, and every comparison is widened by that measurement's bound in the
 *               direction that fails. On one computer the bound is 0 and the result is the plain comparison.
 *
 * The old leader's stop time (the final mark's `stoppedAt`) and its job's start are on the old leader's clock.
 */
import type { MayActLine } from '../../src/core/leader/switch/records.js'

/**
 * Machine b's clock minus machine a's, and how far the truth may be from it (either way), as measured; `clocks`: 1 when
 * both are this computer (offset and bound 0), 2 when they are two machines, whatever the measured values.
 */
export interface ClockGap {
  clocks: 1 | 2
  offsetMs: number
  boundMs: number
}
export const ONE_CLOCK: ClockGap = { clocks: 1, offsetMs: 0, boundMs: 0 }

export const clockSaid = (g: ClockGap): string => (g.clocks === 1 ? 'one clock' : `two clocks: offset ${g.offsetMs.toFixed(1)} ms, bound ${g.boundMs.toFixed(1)} ms`)

const iso = (t: number): string => (Number.isFinite(t) && t > 0 ? new Date(t).toISOString() : 'never')

/** Each line with the record its process held when it wrote it (undefined before the first line that names one). */
export function underRecords(lines: MayActLine[]): Array<MayActLine & { under?: number }> {
  let under: number | undefined
  return lines.map((l) => {
    if (typeof l.record === 'number') under = l.record
    return { ...l, under }
  })
}

export interface OneLeaderInput {
  a: { id: string; lines: MayActLine[] }
  b: { id: string; lines: MayActLine[] }
  /** The old leader's stop (the final mark's stoppedAt), on a's clock. */
  stoppedAt?: string
  /** This switch's start (its source job's), on a's clock: b's acting before it is an earlier lead, not this switch's. */
  startedAt?: string
  /** b's clock relative to a's. */
  clock: ClockGap
}

export interface OneLeaderVerdict {
  /** a acted only before its stop, b only after it, and no door of a's after b's first act (times, widened). */
  byTime: { ok: boolean; why: string }
  /** a's acting records all below b's acting records of this switch (no clock). */
  byRecord: { ok: boolean; why: string }
}

export function judgeOneLeader(o: OneLeaderInput): OneLeaderVerdict {
  const { offsetMs, boundMs } = o.clock
  // b's time on a's clock, at its earliest (the side a comparison "b after" fails on) and its latest.
  const bEarliest = (t: number) => t - offsetMs - boundMs
  const bLatest = (t: number) => t - offsetMs + boundMs
  const acting = (ls: Array<MayActLine & { under?: number }>) => ls.filter((l) => l.mayAct)
  const la = underRecords(o.a.lines)
  const lb = underRecords(o.b.lines)
  const since = o.startedAt ? Date.parse(o.startedAt) : o.stoppedAt ? Date.parse(o.stoppedAt) - 60_000 : 0
  const stopped = o.stoppedAt ? Date.parse(o.stoppedAt) : NaN
  const actA = acting(la)
  // b's lines of this switch: any that may be after `since` (its latest reading), so none of them is left out.
  const actB = acting(lb).filter((l) => bLatest(l.t) > since)
  const lastActA = Math.max(0, ...actA.map((l) => l.t))
  const firstActB = Math.min(Infinity, ...actB.map((l) => l.t))
  const firstB = Number.isFinite(firstActB) ? bEarliest(firstActB) : Infinity
  const overlap = actA.filter((l) => l.event === 'door' && l.t >= firstB)
  const doorsA = actA.filter((l) => l.event === 'door').length
  const doorsB = actB.filter((l) => l.event === 'door').length
  const clock = clockSaid(o.clock)
  const timeOk = lastActA <= stopped && firstB > stopped && overlap.length === 0
  const byTime = {
    ok: timeOk,
    why: `${o.a.id}: last 'may act' at ${iso(lastActA)}, stopped ${o.stoppedAt ?? 'never'}; ${o.b.id}: first 'may act' at ${iso(firstActB)}`
      + `${o.clock.clocks === 2 ? ` (on ${o.a.id}'s clock at the earliest ${iso(firstB)})` : ''}; ${clock}; doors allowed ${doorsA} on ${o.a.id}, ${doorsB} on ${o.b.id}`
      + `${overlap.length ? `; ${overlap.length} door(s) of ${o.a.id} at or after ${o.b.id}'s first act` : ''}`,
  }
  const recA = actA.map((l) => l.under).filter((n): n is number => n !== undefined)
  const recB = actB.map((l) => l.under).filter((n): n is number => n !== undefined)
  const maxA = recA.length ? Math.max(...recA) : -Infinity
  const minB = recB.length ? Math.min(...recB) : Infinity
  const unread = actB.length - recB.length
  const byRecord = {
    ok: recB.length > 0 && unread === 0 && maxA < minB,
    why: `${o.a.id} acted under records up to ${recA.length ? maxA : 'none'}, ${o.b.id} from ${recB.length ? minB : 'none'}`
      + `${unread ? `; ${unread} acting line(s) of ${o.b.id} under no record it named` : ''}`,
  }
  return { byTime, byRecord }
}

/** The acting spans of one machine's may-act log: from a line that may act to the next that may not (door lines aside). */
export function actingSpans(lines: MayActLine[]): Array<[number, number]> {
  const out: Array<[number, number]> = []
  let open: number | null = null
  for (const l of lines.filter((x) => x.event !== 'door')) {
    if (l.mayAct && open === null) open = l.t
    if (!l.mayAct && open !== null) { out.push([open, l.t]); open = null }
  }
  if (open !== null) out.push([open, Infinity])
  return out
}

/** Pairs of spans of a and b that may overlap: b's spans on a's clock, each widened by the bound on both ends. */
export function overlappingSpans(a: MayActLine[], b: MayActLine[], clock: ClockGap): Array<{ a: [number, number]; b: [number, number] }> {
  const sb = actingSpans(b).map(([y1, y2]) => [y1 - clock.offsetMs - clock.boundMs, y2 - clock.offsetMs + clock.boundMs] as [number, number])
  return actingSpans(a).flatMap((x) => sb.filter((y) => x[0] < y[1] && y[0] < x[1]).map((y) => ({ a: x, b: y })))
}
