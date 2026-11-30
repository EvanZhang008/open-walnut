/**
 * The takeover rehearsal's no-duplicate check (scripts/leader-switch/takeover-rehearsal.ts checkNeverTwo) reads the
 * door lines as the product acts on them: a kind whose op id goes to the witnesses first runs only after its `send`
 * line, and a check line no send and no refusal followed counts as run. Found by the remote cut world: a slot A
 * checked with its lease, then could not register (cut off), was read as run on both machines.
 */
import { describe, expect, it } from 'vitest'
import { checkNeverTwo } from '../../scripts/leader-switch/takeover-rehearsal.js'
import { Checks } from '../../scripts/leader-switch/rehearsal.js'
import type { MayActLine } from '../../src/core/leader/switch/records.js'

const door = (machine: string, t: number, kind: string, opId: string, mayAct: boolean, why?: string): MayActLine =>
  ({ at: new Date(t).toISOString(), t, machine, event: 'door', mayAct, kind, opId, ...(why ? { why } : {}) })

function noDuplicate(la: MayActLine[], lb: MayActLine[]): boolean {
  const c = new Checks()
  checkNeverTwo(c, 't', la, lb)
  return c.all.find((x) => x.name.includes('no duplicate'))!.ok
}

describe('the takeover rehearsal reads door lines as the product acts on them', () => {
  const ranOnB = [door('machine-b', 10, 'cron-fire', 'job:1', true), door('machine-b', 11, 'cron-fire', 'job:1', true, 'send')]

  it('a slot whose op id no majority took was released unrun: run once, on B', () => {
    const a = [door('machine-a', 1, 'cron-fire', 'job:1', true), door('machine-a', 2, 'cron-fire', 'job:1', false, 'op not registered with a majority')]
    expect(noDuplicate(a, ranOnB)).toBe(true)
  })

  it('a check no send and no refusal followed counts as run, and so does a send on both', () => {
    expect(noDuplicate([door('machine-a', 1, 'cron-fire', 'job:1', true)], ranOnB)).toBe(false)
    expect(noDuplicate([door('machine-a', 1, 'cron-fire', 'job:1', true), door('machine-a', 2, 'cron-fire', 'job:1', true)], ranOnB)).toBe(false)
    expect(noDuplicate([door('machine-a', 1, 'mail-send', 'mail:k1', true, 'send')], [door('machine-b', 10, 'mail-send', 'mail:k1', true, 'send')])).toBe(false)
  })

  it('a kind that registers no op id passed at its check line', () => {
    expect(noDuplicate([door('machine-a', 1, 'trigger-fire', 'tr:1', true)], [door('machine-b', 10, 'trigger-fire', 'tr:1', true)])).toBe(false)
  })
})

describe('never two leaders between two clocks (checkNeverTwo with the measured gap, one-leader.ts ClockGap)', () => {
  const lease = (machine: string, t: number, until: number): MayActLine => ({ at: new Date(t).toISOString(), t, machine, event: 'lease', mayAct: true, until })
  const neverTwo = (gapMs: number, gap?: { offsetMs: number; boundMs: number }): boolean => {
    const c = new Checks()
    // A's lease ends at 10 000 on its clock; B's first lease is `gapMs` later, as B's own clock wrote it.
    checkNeverTwo(c, 't', [lease('machine-a', 5_000, 10_000)], [lease('machine-b', 10_000 + gapMs, 70_000)], gap ? { clocks: 2, ...gap } : undefined)
    return c.all.find((x) => x.name.includes('never two leaders'))!.ok
  }

  it('compares on one clock as written', () => {
    expect(neverTwo(1_000)).toBe(true)
    expect(neverTwo(-1)).toBe(false)
  })

  it('takes B\'s times onto A\'s clock and moves them earlier by the bound: a gap a skewed clock made fails', () => {
    // B's clock 2 s ahead: its first lease, 1 s after A's end as B wrote it, was 1 s before it on A's clock.
    expect(neverTwo(1_000, { offsetMs: 2_000, boundMs: 0 })).toBe(false)
    // A gap within the measurement's bound is not proven.
    expect(neverTwo(1_000, { offsetMs: 0, boundMs: 1_500 })).toBe(false)
    expect(neverTwo(2_000, { offsetMs: 0, boundMs: 1_500 })).toBe(true)
    // B's clock behind: its times are later on A's.
    expect(neverTwo(-500, { offsetMs: -2_000, boundMs: 100 })).toBe(true)
  })
})
