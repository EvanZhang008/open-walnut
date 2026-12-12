/**
 * The bus names what grew while a turn or task event's handler ran (bus-handler-memory.ts): the
 * server's biggest memory jumps start right after a session's turn ends, and its CPU profile holds
 * almost no samples of them (2026-12-06), so the handler rows are what the burst line can name.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { _setFootprintReaderForTesting } from '../../../src/core/observability/footprint.js'
import {
  BOOT_RAMP_S, MEASURED_EVENTS, _resetHandlerGrowthForTesting, burstHandlerRows, handlerStep, measuredWork, recentHandlerGrowth,
} from '../../../src/core/observability/bus-handler-memory.js'
import { log } from '../../../src/logging/index.js'
import { EventBus } from '../../../src/core/event-bus.js'

const MB = 1048576
let footprintMb = 1000
let reads = 0
let clock = 1_000_000

beforeEach(() => {
  footprintMb = 1000
  reads = 0
  clock = 1_000_000
  _setFootprintReaderForTesting(() => { reads++; return footprintMb * MB })
  _resetHandlerGrowthForTesting(() => clock)
})
afterEach(() => {
  _setFootprintReaderForTesting(undefined)
  _resetHandlerGrowthForTesting()
})

describe('memory grown while a bus handler ran', () => {
  // 2026-12-07, the Mac: main-ai's turn-end handler grew 190 to 266 MB in under a second four times
  // in a day, and its row could not say which of its awaited steps grew.
  it('a handler names the step that grew on its row, and two runs of it at once each keep their own', async () => {
    const bus = new EventBus()
    const releases: Array<() => void> = []
    bus.subscribe('main-ai', async (event) => {
      handlerStep(event, 'main-ai', 'broadcast')
      await new Promise<void>((resolve) => releases.push(resolve))
      handlerStep(event, 'main-ai', 'git-pull')
      footprintMb += 210
      handlerStep(event, 'main-ai', 'phase')
      footprintMb += 30
    }, { global: true })
    bus.emit('session:result', { sessionId: 's1' }, ['*'])
    bus.emit('session:result', { sessionId: 's2' }, ['*'])
    // The first run grows 5 MB while it waits (a step too small to name).
    footprintMb += 5
    releases[0]()
    await new Promise((r) => setTimeout(r, 0))
    releases[1]()
    await new Promise((r) => setTimeout(r, 0))
    const rows = recentHandlerGrowth()
    // The second run waited across the first one's growth: its wait shows it, its own steps as its own.
    expect(rows.map((r) => [r.growMb, r.steps])).toEqual([[485, 'git-pull+245 phase+210 rest+30'], [245, 'phase+210 rest+30']])
    // A step of a subscriber or event that is not being measured is nothing.
    expect(() => handlerStep({}, 'main-ai', 'x')).not.toThrow()
  })

  // 2026-12-12 02:11Z, the Mac: seven main-ai rows of 61 to 244 MB after a wake, none naming a step:
  // all of it grew after the last named step, and that rest was only named beside an earlier one.
  it('growth after the last named step is named even when no earlier step grew', async () => {
    const bus = new EventBus()
    bus.subscribe('main-ai', async (event) => {
      handlerStep(event, 'main-ai', 'broadcast')
      handlerStep(event, 'main-ai', 'usage')
      await Promise.resolve()
      footprintMb += 180
    }, { global: true })
    bus.emit('session:result', { sessionId: 's1' }, ['*'])
    await new Promise((r) => setTimeout(r, 0))
    expect(recentHandlerGrowth().map((r) => [r.growMb, r.steps])).toEqual([[180, 'rest+180']])
  })

  it('work a subscriber starts later is measured as its own row (measuredWork)', async () => {
    const out = await measuredWork('org-thread-answers', 'session:result', async () => { footprintMb += 120; clock += 300; return 7 })
    expect(out).toBe(7)
    expect(recentHandlerGrowth().map((r) => [r.subscriber, r.event, r.growMb, r.ms, r.steps])).toEqual([['org-thread-answers', 'session:result', 120, 300, undefined]])
    await expect(measuredWork('x', 'session:result', async () => { footprintMb += 60; throw new Error('boom') })).rejects.toThrow('boom')
    expect(recentHandlerGrowth().map((r) => r.subscriber)).toContain('x')
  })

  it('the turn-end work that runs off the bus is measured: the hooks dispatcher hands its promise back, the thread answers read inside measuredWork', () => {
    const root = path.join(__dirname, '../../../src/core')
    const dispatcher = fs.readFileSync(path.join(root, 'session-hooks/dispatcher.ts'), 'utf8')
    expect(dispatcher).toMatch(/bus\.subscribe\('session-hooks', \(event\) => \{[\s\S]{0,400}?return this\.handleEvent\(event\)/)
    const answers = fs.readFileSync(path.join(root, 'org/thread-answers.ts'), 'utf8')
    expect(dispatcher.match(/\.finally\(\(\) => handlerStep\(event, 'session-hooks', h\.id\)\)/g)).toHaveLength(2)
    expect(answers).toMatch(/measuredWork\('org-thread-answers', 'session:result', \(\) => answersForSession\(/)
  })

  it('names an async handler of a turn event that grew, with its growth and time, and not a quiet one beside it', async () => {
    const bus = new EventBus()
    let release!: () => void
    bus.subscribe('turn-end-work', () => new Promise<void>((resolve) => { release = resolve }), { global: true })
    bus.subscribe('quiet', () => undefined, { global: true })
    bus.emit('session:result', { sessionId: 's1' }, ['*'])
    // The work grows the process by 700 MB and takes 900 ms before it settles.
    footprintMb = 1700
    clock += 900
    release()
    await new Promise((r) => setTimeout(r, 0))
    const rows = recentHandlerGrowth()
    expect(rows.map((r) => [r.subscriber, r.event, r.growMb, r.ms])).toEqual([['turn-end-work', 'session:result', 700, 900]])
  })

  it('a sync handler is measured too, and one that grew little and ran fast is not kept', () => {
    const bus = new EventBus()
    bus.subscribe('grows', () => { footprintMb += 120 }, { global: true })
    bus.subscribe('small', () => { footprintMb += 10 }, { global: true })
    bus.emit('task:phase-changed', { taskId: 't1' }, ['*'])
    expect(recentHandlerGrowth().map((r) => [r.subscriber, r.growMb])).toEqual([['grows', 120]])
  })

  it('never reads the footprint for an event outside the measured set (the streaming deltas)', () => {
    const bus = new EventBus()
    bus.subscribe('any', () => undefined, { global: true })
    for (let i = 0; i < 50; i++) bus.emit('session:text-delta', { delta: 'x' }, ['*'])
    expect(reads).toBe(0)
    expect(MEASURED_EVENTS.has('session:text-delta')).toBe(false)
    // Exactly the turn and task events the jumps follow: a streaming event added here would cost a
    // read per delta, so a new member is a decision this list makes.
    expect([...MEASURED_EVENTS].sort()).toEqual([
      'board:changed', 'session:ended', 'session:result', 'session:started', 'session:status-changed',
      'task:created', 'task:phase-changed', 'task:updated',
    ])
  })

  it('a handler that rejects or throws is still the bus\'s failure as before, and its growth is still named', async () => {
    const bus = new EventBus()
    let ran = 0
    bus.subscribe('rejects', async () => { footprintMb += 400; throw new Error('boom') }, { global: true })
    bus.subscribe('throws', () => { throw new Error('sync boom') }, { global: true })
    bus.subscribe('after', () => { ran++ }, { global: true })
    expect(() => bus.emit('session:result', {}, ['*'])).not.toThrow()
    await new Promise((r) => setTimeout(r, 0))
    // The subscribers after a failing one still run.
    expect(ran).toBe(1)
    expect(recentHandlerGrowth().map((r) => [r.subscriber, r.growMb])).toEqual([['rejects', 400]])
  })

  it('a slow handler that grew nothing is not kept', async () => {
    const bus = new EventBus()
    let release!: () => void
    bus.subscribe('awaits-a-host', () => new Promise<void>((resolve) => { release = resolve }), { global: true })
    bus.emit('task:updated', {}, ['*'])
    clock += 5_000
    release()
    await new Promise((r) => setTimeout(r, 0))
    expect(recentHandlerGrowth()).toEqual([])
  })

  it('keeps only the last half minute for the burst line, the most growth first', () => {
    const bus = new EventBus()
    let grow = 0
    bus.subscribe('h', () => { footprintMb += grow }, { global: true })
    grow = 200; bus.emit('task:updated', {}, ['*'])
    clock += 31_000
    grow = 80; bus.emit('task:updated', {}, ['*'])
    grow = 400; bus.emit('session:ended', {}, ['*'])
    expect(recentHandlerGrowth().map((r) => [r.event, r.growMb])).toEqual([['session:ended', 400], ['task:updated', 80]])
  })

  // 2026-12-12 12:05Z, the Mac: session-request-watch awaited 4 s from the 4th second of a start and
  // its row read +381 MB, which fired the handler-growth watch; every start grows 500 to 1,150 MB in
  // its first ten seconds with no handler running.
  it('a handler that starts inside the boot ramp is marked boot and logs no line of its own; the same growth after it does', async () => {
    const warn = vi.spyOn(log.obs, 'warn').mockImplementation(() => undefined)
    try {
      let up = 4
      _resetHandlerGrowthForTesting(() => clock, () => up)
      const bus = new EventBus()
      let release!: () => void
      bus.subscribe('session-hooks', () => new Promise<void>((resolve) => { release = resolve }), { global: true })
      bus.emit('task:phase-changed', { taskId: 't1' }, ['*'])
      // The start grows the process while the handler awaits; the ramp ends while it still runs.
      footprintMb += 381
      clock += 3_967
      up = BOOT_RAMP_S + 5
      release()
      await new Promise((r) => setTimeout(r, 0))
      expect(recentHandlerGrowth().map((r) => [r.growMb, r.boot])).toEqual([[381, true]])
      expect(burstHandlerRows()).toEqual(['session-hooks<task:phase-changed +381MB 3967ms boot'])
      expect(warn.mock.calls.filter((c) => c[0] === 'memory grew while a bus handler ran')).toHaveLength(0)
      // Past the ramp, the same growth is the handler's: a row without the mark, and its line.
      bus.emit('task:phase-changed', { taskId: 't1' }, ['*'])
      footprintMb += 381
      release()
      await new Promise((r) => setTimeout(r, 0))
      expect(recentHandlerGrowth().find((r) => !r.boot)?.growMb).toBe(381)
      expect(warn.mock.calls.filter((c) => c[0] === 'memory grew while a bus handler ran')).toHaveLength(1)
    } finally { warn.mockRestore() }
  })

  it('no footprint (Linux, a failed read): nothing is measured and nothing breaks', () => {
    _setFootprintReaderForTesting(null)
    const bus = new EventBus()
    let ran = 0
    bus.subscribe('h', () => { ran++ }, { global: true })
    bus.emit('session:result', {}, ['*'])
    expect(ran).toBe(1)
    expect(recentHandlerGrowth()).toEqual([])
  })
})
