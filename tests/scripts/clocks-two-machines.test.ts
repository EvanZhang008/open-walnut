/**
 * The rehearsals' cross-machine checks (scripts/leader-switch/rehearsal.ts checkOneLeader, checkNoOverlap) on a world
 * whose B is reached through an agent (rehearsal (b): over ssh) see two clocks, whatever the measured offset, and
 * widen by a bound measured to sub-millisecond and rounded up (scripts/leader-switch/clocks.ts).
 *
 * The reason: when B is on another machine and the agent round trip is under 1 ms, a millisecond clock reads 0 ms
 * offset and 0 ms round trip, so a check that relies on it would say "one clock" and widen by 0.
 */
import { afterEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Checks, checkNoOverlap, checkOneLeader } from '../../scripts/leader-switch/rehearsal.js'
import { clockGap, linkBound, readClock } from '../../scripts/leader-switch/clocks.js'
import { registerMachineRoot, type MachineIO } from '../../scripts/leader-switch/machine-io.js'
import { runOp, wallAtEdge, type OpName } from '../../scripts/leader-switch/machine-ops.js'
import type { Machine } from '../../scripts/leader-switch/world.js'
import { mayActLog, type MayActLine } from '../../src/core/leader/switch/records.js'

const undo: Array<() => void> = []
afterEach(() => { for (const f of undo.splice(0)) f() })

const tmp = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'clocks-')); undo.push(() => fs.rmSync(d, { recursive: true, force: true })); return d }

/** An agent's channel that answers on this computer (as the fake-B mode's does): its round trip well under 1 ms. */
function agentHere(where: string, o: { skewMs?: number; delayMs?: number } = {}): MachineIO {
  return {
    where,
    op: (async (name: OpName, ...args: unknown[]) => {
      if (o.delayMs) await new Promise((r) => setTimeout(r, o.delayMs))
      if (name === 'wallEdge') return wallAtEdge() + (o.skewMs ?? 0)
      return runOp(name, args as never)
    }) as MachineIO['op'],
  }
}

function writeMayAct(home: string, lines: Array<Omit<MayActLine, 'at'>>): void {
  const file = mayActLog(home)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, lines.map((l) => JSON.stringify({ at: new Date(l.t).toISOString(), ...l })).join('\n') + '\n')
}

/** A on this computer, B under a root its agent reaches: A led under record 7 and stopped, B leads under 8 after. */
function world(io?: MachineIO): { a: Machine; b: Machine; stoppedAt: string; startedAt: string } {
  const aHome = path.join(tmp(), 'home')
  const bRoot = tmp()
  const bHome = path.join(bRoot, 'home')
  if (io) undo.push(registerMachineRoot(bRoot, io))
  const t0 = Date.now() - 60_000
  writeMayAct(aHome, [
    { t: t0, machine: 'machine-a', event: 'lease', mayAct: true, record: 7 },
    { t: t0 + 1_000, machine: 'machine-a', event: 'door', mayAct: true },
    { t: t0 + 2_000, machine: 'machine-a', event: 'lost', mayAct: false, record: 7 },
  ])
  writeMayAct(bHome, [
    { t: t0 + 12_000, machine: 'machine-b', event: 'lease', mayAct: true, record: 8 },
    { t: t0 + 12_010, machine: 'machine-b', event: 'door', mayAct: true },
  ])
  const m = (id: string, home: string) => ({ id, home }) as unknown as Machine
  return { a: m('machine-a', aHome), b: m('machine-b', bHome), stoppedAt: new Date(t0 + 3_000).toISOString(), startedAt: new Date(t0 - 1_000).toISOString() }
}

const CLOCK_LINE = /acted only before it stopped|never two leaders/

describe('a B reached through an agent is a second clock in every cross-machine check', () => {
  it('checkOneLeader and checkNoOverlap say two clocks and widen by at least 1 ms, though the round trip reads under 1 ms', async () => {
    const w = world(agentHere('ssh fake-b'))
    const c = new Checks()
    await checkOneLeader(c, 'A -> B', w.a, w.b, { stoppedAt: w.stoppedAt, startedAt: w.startedAt })
    await checkNoOverlap(c, 'A -> B', w.a, w.b)
    const lines = c.all.filter((l) => CLOCK_LINE.test(l.name))
    expect(lines).toHaveLength(2)
    for (const l of lines) {
      expect(l.ok, l.detail).toBe(true)
      expect(l.detail).not.toMatch(/one clock/)
      const m = /two clocks: offset (-?\d+\.\d) ms, bound (\d+\.\d) ms/.exec(l.detail)
      expect(m, l.detail).not.toBeNull()
      expect(Number(m![2])).toBeGreaterThanOrEqual(1)
      expect(l.detail).toMatch(/ssh fake-b: offset -?\d+\.\d ms \(at the start -?\d+\.\d ms\), half round trip \d+\.\d ms, bound \d+\.\d ms/)
    }
  })

  it('both machines on this computer: one clock, no widening', async () => {
    const w = world()
    const c = new Checks()
    await checkOneLeader(c, 'A -> B', w.a, w.b, { stoppedAt: w.stoppedAt, startedAt: w.startedAt })
    await checkNoOverlap(c, 'A -> B', w.a, w.b)
    for (const l of c.all.filter((x) => CLOCK_LINE.test(x.name))) expect(l.detail).toMatch(/one clock/)
    expect(await clockGap(w.a.home, w.b.home)).toMatchObject({ clocks: 1, offsetMs: 0, boundMs: 0 })
  })
})

describe('the clock reading, to sub-millisecond, rounded up', () => {
  it('a bound is rounded up to 0.1 ms and is never under 1 ms across a link', () => {
    expect(linkBound(0)).toBe(1)
    expect(linkBound(0.04)).toBe(1)
    expect(linkBound(1)).toBe(1)
    expect(linkBound(1.01)).toBe(1.1)
    expect(linkBound(2)).toBe(2)
    expect(linkBound(57.33)).toBe(57.4)
  })

  it('reads a skew with sub-millisecond precision, and a slow channel widens the round trip', async () => {
    const fast = await readClock(agentHere('ssh skewed', { skewMs: 250.5 }))
    expect(Math.abs(fast.offsetMs - 250.5)).toBeLessThanOrEqual(fast.halfRttMs + 0.5)
    expect(fast.offsetMs % 1).not.toBe(0)
    const slow = await readClock(agentHere('ssh slow', { delayMs: 20 }))
    expect(slow.halfRttMs).toBeGreaterThanOrEqual(9)
    expect(Math.abs(slow.offsetMs)).toBeLessThanOrEqual(slow.halfRttMs + 1)
  })
})
