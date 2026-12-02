import { describe, expect, it } from 'vitest'
import { BEAT_PERIOD_MS, foldBeat, gapMs, latestRun, onThisClock, overlapMs, overlaps, pushChange, type Run } from '../../scripts/leader-switch/plugin-backend-remote-timing.js'

const run = (gen: string, firstAt: number, lastAt: number): Run => ({ gen, pid: 1, firstAt, lastAt })

describe('the placed plugin rehearsal\'s timing (plugin-backend-remote-timing)', () => {
  it('puts a machine\'s clock on this computer\'s: its clock minus the offset', () => {
    expect(onThisClock([run('a', 10_500, 12_500)], 500)).toEqual([run('a', 10_000, 12_000)])
  })

  it('says two runs overlap by the time both were going, a run lasting one beat past its last beat', () => {
    expect(overlapMs(run('a', 0, 10_000), run('b', 20_000, 30_000))).toBe(0)
    expect(overlapMs(run('a', 0, 10_000), run('b', 10_100, 20_000))).toBe(BEAT_PERIOD_MS - 100)
    expect(overlapMs(run('a', 0, 10_000), run('b', 5_000, 20_000))).toBe(5_000 + BEAT_PERIOD_MS)
  })

  it('lists only the pairs that overlap by more than the clocks\' uncertainty', () => {
    const there = [run('t1', 0, 10_000)]
    const here = [run('h1', 10_100, 20_000), run('h2', 9_000, 9_500)]
    expect(overlaps(there, here, 1).map((o) => o.b.gen)).toEqual(['h1', 'h2'])
    expect(overlaps(there, [run('h1', 10_100, 20_000)], 300)).toEqual([])
  })

  it('measures the gap from the stop to the start, negative when the start came first', () => {
    expect(gapMs(run('a', 0, 10_000), run('b', 25_000, 30_000))).toBe(25_000 - 10_000 - BEAT_PERIOD_MS)
    expect(gapMs(run('a', 0, 10_000), run('b', 9_000, 30_000))).toBeLessThan(0)
  })

  it('finds the latest run and folds beats by generation, the last beat only moving forward', () => {
    const runs = new Map<string, Run>()
    foldBeat(runs, { gen: 'g1', pid: 7, firstAt: 100, at: 100 })
    foldBeat(runs, { gen: 'g1', pid: 7, firstAt: 100, at: 600 })
    foldBeat(runs, { gen: 'g1', pid: 7, firstAt: 100, at: 300 })
    foldBeat(runs, { gen: 'g2', pid: 8, firstAt: 900, at: 900 })
    foldBeat(runs, { gen: 3, pid: 8 })
    foldBeat(runs, null)
    expect([...runs.values()]).toEqual([{ gen: 'g1', pid: 7, firstAt: 100, lastAt: 600 }, { gen: 'g2', pid: 8, firstAt: 900, lastAt: 900 }])
    expect(latestRun([...runs.values()])?.gen).toBe('g2')
    expect(latestRun([])).toBeNull()
  })

  it('keeps each change of the stage words once', () => {
    const log: string[] = []
    for (const w of ['a', 'a', 'b', '', 'b', 'a']) pushChange(log, w)
    expect(log).toEqual(['a', 'b', 'a'])
  })
})
