/** The time a pod is given: only what this machine could use of it. */
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { __resetSleepLedgerForTest } from '../../../src/lib/sleep-ledger.js'
import { __resetHostLinkLedgerForTest, noLinkIntervals, noteHostLinkDown, noteHostLinkUp } from '../../../src/providers/host-link-ledger.js'
import { BACK_MS, OFFLINE_MAX_MS, ONE_MACHINE_MAX_MS, patience, patienceSignal } from '../../../src/core/pods/patience.js'

const MIN = 60_000
let wall = 0, mono = 0
/** Awake for `ms`. */
const pass = (ms: number) => { wall += ms; mono += ms; vi.setSystemTime(wall) }
const sleep = (ms: number) => { patience(MIN).leftMs(); wall += ms; vi.setSystemTime(wall) }

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  wall = Date.parse('2026-05-01T00:00:00Z'); mono = 0; vi.setSystemTime(wall)
  __resetSleepLedgerForTest({ now: () => wall, monoNow: () => mono })
  __resetHostLinkLedgerForTest()
})
afterEach(() => { __resetSleepLedgerForTest(); __resetHostLinkLedgerForTest(); vi.useRealTimers() })

describe('how long is left', () => {
  it('runs out awake and online, as a clock would', () => {
    const p = patience(15 * MIN)
    pass(14 * MIN); expect(p.leftMs()).toBe(MIN)
    pass(MIN); expect(p.over()).toBe(true)
  })
  it('stands still while this machine sleeps, and leaves time for the links after the wake', () => {
    const p = patience(15 * MIN)
    pass(5 * MIN); sleep(120 * MIN)
    expect(p.leftMs()).toBe(10 * MIN)
    pass(9 * MIN); sleep(60 * MIN)
    expect(p.leftMs()).toBe(BACK_MS)
    pass(BACK_MS); expect(p.over()).toBe(true)
  })
  it('is not used up by a night of short wakes, and ends once the machine stays awake', () => {
    const p = patience(15 * MIN)
    for (let i = 0; i < 40; i++) { pass(MIN); sleep(14 * MIN) }
    expect(p.over()).toBe(false)
    pass(BACK_MS); expect(p.over()).toBe(true)
  })
  it('stands still while no machine can be reached, but not while only one cannot', () => {
    noteHostLinkUp('desk', wall); noteHostLinkUp('ctl', wall); noteHostLinkUp('pod-a', wall); noteHostLinkUp('__local__', wall)
    const p = patience(15 * MIN)
    noteHostLinkDown('ctl', wall); pass(10 * MIN)
    expect(p.leftMs()).toBe(5 * MIN)
    noteHostLinkDown('desk', wall); pass(60 * MIN)
    expect(p.leftMs()).toBe(5 * MIN)
    noteHostLinkUp('desk', wall); pass(5 * MIN)
    expect(p.over()).toBe(true)
  })
  it('does not wait for ever for machines that never come back', () => {
    noteHostLinkUp('desk', wall); noteHostLinkUp('ctl', wall)
    pass(1)
    const p = patience(15 * MIN)
    noteHostLinkDown('desk', wall); noteHostLinkDown('ctl', wall)
    pass(OFFLINE_MAX_MS + 14 * MIN); expect(p.over()).toBe(false)
    pass(MIN); expect(p.over()).toBe(true)
  })
  it.each([['the only other machine', false], ['the only one left of two', true]])('%s going off looks like no network, and is waited for an hour, not half a day', (_n, two) => {
    noteHostLinkUp('ctl', wall); if (two) { noteHostLinkUp('old', wall); pass(MIN); noteHostLinkDown('old', wall) }
    pass(MIN)
    const p = patience(15 * MIN)
    noteHostLinkDown('ctl', wall)
    pass(ONE_MACHINE_MAX_MS + 14 * MIN); expect(p.over()).toBe(false)
    pass(MIN); expect(p.over()).toBe(true)
  })
  it('counts from now when its start cannot be read', () => {
    const p = patience(MIN, NaN)
    expect(p.leftMs()).toBe(MIN); pass(MIN); expect(p.over()).toBe(true)
  })
  it('knows no offline time before any link was seen', () => { expect(noLinkIntervals(wall - MIN, wall)).toEqual([]) })
  it('stops what asks its signal, with the reason', async () => {
    vi.useRealTimers()
    const s = patienceSignal({ leftMs: () => 0, over: () => true }, 'too slow', 1)
    await vi.waitFor(() => expect(s.signal.aborted).toBe(true))
    expect((s.signal.reason as Error).message).toBe('too slow'); s.clear()
  })
})

describe('every wait on a pod', () => {
  const dir = path.resolve(__dirname, '../../../src/core/pods')
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.ts') && f !== 'patience.ts').map((f) => ({ f, text: fs.readFileSync(path.join(dir, f), 'utf8') }))
  it('counts patience, never the wall clock, which a sleep uses up', () => {
    const bad = files.flatMap(({ f, text }) => text.split('\n').flatMap((l, i) => (/while \([^)]*Date\.now|Date\.now\(\) *[<>]=? *(until|end|deadline)\b|(?<!\.)\b(until|end|deadline)\b *= *[^=]*Date\.now\(\) *\+/.test(l) ? [`${f}:${i + 1} ${l.trim()}`] : [])))
    expect(bad).toEqual([])
  })
  it('and a file relayed to or from one can be stopped: a slow link alone would hold it for hours', () => {
    const bad = files.flatMap(({ f, text }) => text.split('\n').filter((l) => /\brelayFile\(/.test(l) && !/signal/.test(l)).map((l) => `${f}: ${l.trim()}`))
    expect(bad).toEqual([])
  })
  it('and one a pod waits for while it opens passes the bulk uploads when it is small', () => {
    const lines = files.filter(({ f }) => f === 'host.ts' || f === 'manager.ts').flatMap(({ text }) => text.split('\n').filter((l) => /\brelayFile\(/.test(l)))
    expect(lines.length).toBeGreaterThan(2)
    expect(lines.filter((l) => !/smallFirst: true/.test(l))).toEqual([])
  })
})
