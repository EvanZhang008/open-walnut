/**
 * The clocks of the rehearsal's machines, against this computer's: each machine reached through an agent
 * (machine-io.ts AgentIO: rehearsal (b), and its fake-B mode) is read with machine-ops' `now`, five round trips, the
 * shortest kept: its offset is `there - midpoint`, true to within half that round trip. Read once when the world
 * starts (noteClockAtStart) and again at each comparison: the bound counts both round trips and how far the offset
 * moved between them (a clock that drifts or steps). A machine that is this computer has no offset and bound 0.
 */
import { ioAt, type MachineIO } from './machine-io.js'
import type { ClockGap } from './one-leader.js'

export interface ClockReading { offsetMs: number; halfRttMs: number; at: number }

const atStart = new Map<MachineIO, ClockReading>()

const isLocal = (io: MachineIO) => io.where === 'local'

export async function readClock(io: MachineIO): Promise<ClockReading> {
  if (isLocal(io)) return { offsetMs: 0, halfRttMs: 0, at: Date.now() }
  let best: ClockReading | null = null
  for (let i = 0; i < 5; i++) {
    const t0 = Date.now()
    const there = await io.op('now')
    const t1 = Date.now()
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

/** The machine's offset from this computer now, and the bound that covers every moment since the world's start. */
export async function clockOf(io: MachineIO): Promise<{ offsetMs: number; boundMs: number; said: string }> {
  if (isLocal(io)) return { offsetMs: 0, boundMs: 0, said: 'this computer' }
  const now = await readClock(io)
  const start = atStart.get(io) ?? now
  const drift = Math.abs(now.offsetMs - start.offsetMs)
  const boundMs = Math.max(start.halfRttMs, now.halfRttMs) + drift
  return { offsetMs: now.offsetMs, boundMs, said: `${io.where}: offset ${now.offsetMs.toFixed(0)} ms (at the start ${start.offsetMs.toFixed(0)} ms), half round trip ${now.halfRttMs.toFixed(0)} ms` }
}

/** Machine b's clock minus machine a's (by the homes' machines), with the sum of both bounds. */
export async function clockGap(aHome: string, bHome: string): Promise<ClockGap & { said: string }> {
  const ia = ioAt(aHome)
  const ib = ioAt(bHome)
  if (ia === ib) return { offsetMs: 0, boundMs: 0, said: 'one clock' }
  const [ca, cb] = await Promise.all([clockOf(ia), clockOf(ib)])
  return { offsetMs: cb.offsetMs - ca.offsetMs, boundMs: ca.boundMs + cb.boundMs, said: `${ca.said}; ${cb.said}` }
}

/** Every machine read at the start, read again now (the run's end): its line for the run's TIME lines. */
export async function clockReport(): Promise<Record<string, string>> {
  const out: Record<string, string> = {}
  for (const io of atStart.keys()) {
    const c = await clockOf(io).catch((err: Error) => ({ offsetMs: NaN, boundMs: NaN, said: `${io.where}: not read at the end (${err.message})` }))
    out[`clock of ${io.where} minus this computer's at the end`] = `${c.said}; every cross-machine comparison widened by ${c.boundMs.toFixed(0)} ms`
  }
  return out
}
