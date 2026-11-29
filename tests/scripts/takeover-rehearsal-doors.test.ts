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
