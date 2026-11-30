/**
 * The clocks of the rehearsal's machines, against this computer's, to sub-millisecond precision: each machine reached
 * through an agent (machine-io.ts AgentIO: rehearsal (b) over ssh, and its fake-B mode) reads its wall clock at a
 * millisecond edge (machine-ops wallEdge: exact to microseconds), while this computer times the exchange with
 * performance.now() and reads its own wall clock at an edge too. Five exchanges, the shortest kept: the offset is the
 * other machine's reading minus this computer's wall clock at the exchange's midpoint, true to within half the
 * exchange. Read once when the world starts (noteClockAtStart) and again at each comparison: the bound counts both
 * half round trips and how far the offset moved between them, rounded up to 0.1 ms and never under 1 ms for a
 * machine across a link. A machine that is this computer is the same clock: no offset, bound 0.
 */
import { ioAt, type MachineIO } from './machine-io.js'
import { wallAtEdge } from './machine-ops.js'
import type { ClockGap } from './one-leader.js'

export interface ClockReading { offsetMs: number; halfRttMs: number; at: number }

const atStart = new Map<MachineIO, ClockReading>()

const isLocal = (io: MachineIO) => io.where === 'local'

/** The least bound a machine across a link can have: a real network hop is never under it. */
export const MIN_LINK_BOUND_MS = 1

/** A measured uncertainty as the checks use it: rounded up to 0.1 ms, at least MIN_LINK_BOUND_MS. */
export function linkBound(ms: number): number {
  const up = Math.ceil(Math.max(0, ms) * 10 - 1e-9) / 10
  return Math.max(MIN_LINK_BOUND_MS, up)
}

/** This computer's wall clock now, to sub-millisecond: a millisecond edge, then performance.now() from it. */
function localWall(): () => number {
  const edge = wallAtEdge()
  const p0 = performance.now()
  return () => edge + (performance.now() - p0)
}

export async function readClock(io: MachineIO): Promise<ClockReading> {
  if (isLocal(io)) return { offsetMs: 0, halfRttMs: 0, at: Date.now() }
  const wall = localWall()
  let best: ClockReading | null = null
  for (let i = 0; i < 5; i++) {
    const t0 = wall()
    const there = await io.op('wallEdge')
    const t1 = wall()
    const r = { offsetMs: there - (t0 + t1) / 2, halfRttMs: (t1 - t0) / 2, at: t1 }
    if (!best || r.halfRttMs < best.halfRttMs) best = r
  }
  return best!
}

/** The first reading of a machine's clock (the world's start); later readings are bounded against it. */
export async function noteClockAtStart(io: MachineIO): Promise<ClockReading> {
  const r = await readClock(io)
  if (!atStart.has(io)) atStart.set(io, r)
  return atStart.get(io)!
}

const ms1 = (n: number) => `${n.toFixed(1)} ms`

/** The machine's offset from this computer now, and the bound that covers every moment since the world's start. */
export async function clockOf(io: MachineIO): Promise<{ offsetMs: number; boundMs: number; local: boolean; said: string }> {
  if (isLocal(io)) return { offsetMs: 0, boundMs: 0, local: true, said: 'this computer' }
  const now = await readClock(io)
  const start = atStart.get(io) ?? now
  const drift = Math.abs(now.offsetMs - start.offsetMs)
  const boundMs = linkBound(Math.max(start.halfRttMs, now.halfRttMs) + drift)
  return { offsetMs: now.offsetMs, boundMs, local: false, said: `${io.where}: offset ${ms1(now.offsetMs)} (at the start ${ms1(start.offsetMs)}), half round trip ${ms1(now.halfRttMs)}, bound ${ms1(boundMs)}` }
}

/**
 * Machine b's clock minus machine a's (by the machines that hold their homes), with the sum of both bounds. Two
 * machines whenever the homes are reached through different ways (this computer, an agent): two clocks, whatever
 * the measured offset.
 */
export async function clockGap(aHome: string, bHome: string): Promise<ClockGap & { said: string }> {
  const ia = ioAt(aHome)
  const ib = ioAt(bHome)
  if (ia === ib) return { clocks: 1, offsetMs: 0, boundMs: 0, said: 'one clock' }
  const [ca, cb] = await Promise.all([clockOf(ia), clockOf(ib)])
  return { clocks: 2, offsetMs: cb.offsetMs - ca.offsetMs, boundMs: ca.boundMs + cb.boundMs, said: [ca, cb].filter((c) => !c.local).map((c) => c.said).join('; ') }
}

/** Every machine read at the start, read again now (the run's end): its line for the run's TIME lines. */
export async function clockReport(): Promise<Record<string, string>> {
  const out: Record<string, string> = {}
  for (const io of atStart.keys()) {
    const c = await clockOf(io).catch((err: Error) => ({ offsetMs: NaN, boundMs: NaN, local: false, said: `${io.where}: not read at the end (${err.message})` }))
    out[`clock of ${io.where} minus this computer's at the end`] = `${c.said}; every cross-machine comparison widened by ${ms1(c.boundMs)}`
  }
  return out
}
