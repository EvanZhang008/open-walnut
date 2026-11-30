/**
 * The rehearsals' "never two leaders" checks across two machines' clocks (scripts/leader-switch/one-leader.ts): by the
 * records each machine acted under, and by time with the other machine's clock taken onto the old leader's and
 * widened by the measured bound in the direction that fails. On one computer (bound 0) the result is the plain
 * comparison it always was.
 *
 * The seeded skew: B's clock runs 500 ms ahead of A's. B acted 200 ms before A's stop (two leaders), but its own
 * clock wrote 300 ms after it, so the old check (B's raw time after A's stop) passed.
 */
import { describe, expect, it } from 'vitest'
import { actingSpans, judgeOneLeader, overlappingSpans, type ClockGap } from '../../scripts/leader-switch/one-leader.js'
import type { MayActLine } from '../../src/core/leader/switch/records.js'

const T0 = Date.parse('2026-11-30T05:00:00.000Z')
const iso = (ms: number) => new Date(T0 + ms).toISOString()
const line = (machine: string, ms: number, event: MayActLine['event'], mayAct: boolean, record?: number): MayActLine =>
  ({ at: iso(ms), t: T0 + ms, machine, event, mayAct, ...(record !== undefined ? { record } : {}) })

const A = (ms: number, event: MayActLine['event'], mayAct: boolean, record?: number) => line('machine-a', ms, event, mayAct, record)
const B = (ms: number, event: MayActLine['event'], mayAct: boolean, record?: number) => line('machine-b', ms, event, mayAct, record)

/** The check as it was: raw times of both machines, compared as if on one clock. */
function oldCheck(la: MayActLine[], lb: MayActLine[], stoppedAt: string, startedAt: string): boolean {
  const lastActA = Math.max(0, ...la.filter((l) => l.mayAct).map((l) => l.t))
  const since = Date.parse(startedAt)
  const firstActB = Math.min(Infinity, ...lb.filter((l) => l.mayAct && l.t > since).map((l) => l.t))
  const stopped = Date.parse(stoppedAt)
  return lastActA <= stopped && firstActB > stopped && la.filter((l) => l.event === 'door' && l.mayAct && l.t >= firstActB).length === 0
}

const SKEW: ClockGap = { clocks: 2, offsetMs: 500, boundMs: 10 }
// A leads under record 7 and acts up to 150 ms before its stop at 0 (its clock).
const la = [A(-60_000, 'lease', true, 7), A(-400, 'door', true), A(-150, 'door', true), A(-100, 'lost', false)]
const stoppedAt = iso(0)
const startedAt = iso(-30_000)

describe('never two leaders across two clocks', () => {
  it('a B that acted before A stopped fails, though its own clock wrote it after (the old check passed it)', () => {
    // B really acted at -200 (A's clock); its clock, 500 ms ahead, wrote +300.
    const lb = [B(300, 'lease', true, 8), B(320, 'door', true)]
    expect(oldCheck(la, lb, stoppedAt, startedAt)).toBe(true)
    const v = judgeOneLeader({ a: { id: 'machine-a', lines: la }, b: { id: 'machine-b', lines: lb }, stoppedAt, startedAt, clock: SKEW })
    expect(v.byTime.ok).toBe(false)
    expect(v.byTime.why).toMatch(/two clocks: offset 500.0 ms, bound 10.0 ms/)
    expect(v.byTime.why).toMatch(/1 door\(s\) of machine-a at or after machine-b's first act/)
  })

  it('the bound widens toward failing: a B 5 ms after the stop on A\'s clock fails with a 10 ms bound, passes with none', () => {
    const lb = [B(505, 'lease', true, 8)]
    expect(judgeOneLeader({ a: { id: 'machine-a', lines: la }, b: { id: 'machine-b', lines: lb }, stoppedAt, startedAt, clock: SKEW }).byTime.ok).toBe(false)
    expect(judgeOneLeader({ a: { id: 'machine-a', lines: la }, b: { id: 'machine-b', lines: lb }, stoppedAt, startedAt, clock: { clocks: 2, offsetMs: 500, boundMs: 0 } }).byTime.ok).toBe(true)
  })

  it('on one clock it is the plain comparison', () => {
    const lb = [B(2_000, 'lease', true, 8), B(2_010, 'door', true)]
    const v = judgeOneLeader({ a: { id: 'machine-a', lines: la }, b: { id: 'machine-b', lines: lb }, stoppedAt, startedAt, clock: { clocks: 1, offsetMs: 0, boundMs: 0 } })
    expect(v.byTime.ok).toBe(oldCheck(la, lb, stoppedAt, startedAt))
    expect(v.byTime.ok).toBe(true)
    expect(v.byTime.why).toMatch(/one clock/)
    expect(v.byRecord).toMatchObject({ ok: true, why: 'machine-a acted under records up to 7, machine-b from 8' })
  })

  it('by record, with no clock: A acting under a record at or above one B acted under fails, whatever the times say', () => {
    // A re-led under record 9 after B's 8 (times look fine: A's acts before its stop, B's after).
    const la2 = [...la.slice(0, 2), A(-300, 'lease', true, 9), A(-150, 'door', true)]
    const lb = [B(2_000, 'lease', true, 8), B(2_010, 'door', true)]
    expect(oldCheck(la2, lb, stoppedAt, startedAt)).toBe(true)
    const v = judgeOneLeader({ a: { id: 'machine-a', lines: la2 }, b: { id: 'machine-b', lines: lb }, stoppedAt, startedAt, clock: { clocks: 1, offsetMs: 0, boundMs: 0 } })
    expect(v.byTime.ok).toBe(true)
    expect(v.byRecord.ok).toBe(false)
    expect(v.byRecord.why).toBe('machine-a acted under records up to 9, machine-b from 8')
  })

  it('a B acting line under no record it named fails the record order (it cannot be placed)', () => {
    const lb = [B(2_000, 'door', true), B(2_010, 'lease', true, 8)]
    expect(judgeOneLeader({ a: { id: 'machine-a', lines: la }, b: { id: 'machine-b', lines: lb }, stoppedAt, startedAt, clock: { clocks: 1, offsetMs: 0, boundMs: 0 } }).byRecord.why)
      .toMatch(/1 acting line\(s\) of machine-b under no record it named/)
  })
})

describe('the acting spans never overlap across two clocks', () => {
  it('a B span its clock wrote after A\'s span overlaps once on A\'s clock (the old raw comparison saw none)', () => {
    const lb = [B(300, 'lease', true, 8)]
    const raw = actingSpans(la).flatMap((x) => actingSpans(lb).filter((y) => x[0] < y[1] && y[0] < x[1]))
    expect(raw).toEqual([])
    expect(overlappingSpans(la, lb, SKEW)).toHaveLength(1)
  })

  it('on one clock, spans one after the other do not overlap', () => {
    expect(overlappingSpans(la, [B(2_000, 'lease', true, 8)], { clocks: 1, offsetMs: 0, boundMs: 0 })).toEqual([])
  })
})
