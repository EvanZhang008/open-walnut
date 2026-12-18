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
  BOOT_RAMP_S, MEASURED_EVENTS, WAKE_RAMP_MS, _resetHandlerGrowthForTesting, burstHandlerRows, handlerStep, measuredWork, recentHandlerGrowth,
} from '../../../src/core/observability/bus-handler-memory.js'
import { log } from '../../../src/logging/index.js'
import { EventBus } from '../../../src/core/event-bus.js'
import { meterRemoteWait, remoteWaitStrands } from '../../../src/core/remote-wait.js'
import { LOCAL_HOST_KEY } from '../../../src/core/host-model-catalog.js'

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
    // Both edges run their hooks as strands of the handler's wait meter, each naming its step as it settles.
    expect(dispatcher.match(/await this\.runHooks\(event, filtered, hookPoint, payload\)/g)).toHaveLength(2)
    expect(dispatcher).toMatch(/remoteWaitStrands\(hooks\.map\(h => \(\) => this\.dispatchHook\(h, hookPoint, payload\)\)\)/)
    expect(dispatcher).toMatch(/run\.finally\(\(\) => handlerStep\(event, 'session-hooks', hooks\[i\]\.id\)\)/)
    // The thread answers' read is measured once it has its place among the turn-end reads (inTurnEndPlace), not its wait for one.
    expect(answers).toMatch(/answersForSession\(d\.sessionId!, d\.taskId, endedAt, \(work\) => measuredWork\('org-thread-answers', 'session:result', work\)\)/)
    expect(answers).toMatch(/return await \(measured \? measured\(fn\) : fn\(\)\)/)
    // Every handler runs under its mark's meter, so its waits on other hosts report into it.
    const eventBus = fs.readFileSync(path.join(root, 'event-bus.ts'), 'utf8')
    expect(eventBus).toMatch(/runMeasured\(mark, \(\) => subscriber\.handler\(event\)\)/)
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

  // 2026-12-18 02:38Z, the Mac: 34 s after a 6-minute sleep, session-request-watch read +702 MB in
  // 5,026 ms with no host wait, inside a burst that had risen 3,464 to 5,567 MB in the 14 s before it.
  it('a handler that starts inside the wake ramp is marked wake and logs no line of its own; the same growth after it does', async () => {
    const warn = vi.spyOn(log.obs, 'warn').mockImplementation(() => undefined)
    try {
      const wokeAt = clock - 34_000
      _resetHandlerGrowthForTesting(() => clock, undefined, () => wokeAt)
      const bus = new EventBus()
      let release!: () => void
      bus.subscribe('session-hooks', () => new Promise<void>((resolve) => { release = resolve }), { global: true })
      bus.emit('task:phase-changed', { taskId: 't1' }, ['*'])
      footprintMb += 702
      clock += 5_026
      release()
      await new Promise((r) => setTimeout(r, 0))
      expect(recentHandlerGrowth().map((r) => [r.growMb, r.wake])).toEqual([[702, true]])
      expect(burstHandlerRows()).toEqual(['session-hooks<task:phase-changed +702MB 5026ms wake'])
      expect(warn.mock.calls.filter((c) => c[0] === 'memory grew while a bus handler ran')).toHaveLength(0)
      // Past the ramp, the same growth is the handler's: a row without the mark, and its line.
      clock = wokeAt + WAKE_RAMP_MS + 1
      bus.emit('task:phase-changed', { taskId: 't1' }, ['*'])
      footprintMb += 702
      release()
      await new Promise((r) => setTimeout(r, 0))
      expect(recentHandlerGrowth().find((r) => !r.wake)?.growMb).toBe(702)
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

  // 2026-12-15 18:30:04Z, the Mac: session-request-watch ran 6,117 ms on a task's phase edge, 6,106 ms
  // of it one transcript read on clouddev, while other work (a 1.4 GB local transcript's bounded tail,
  // other host reads) grew the process; its row read +377 MB and warned.
  describe('what grew while a handler only waited on another host', () => {
    const warns = (spy: { mock: { calls: unknown[][] } }) => spy.mock.calls.filter((c) => c[0] === 'memory grew while a bus handler ran')
    const tick = () => new Promise((r) => setTimeout(r, 0))

    it('is not its own: no warn, no step named, and the total and the wait stay on the row', async () => {
      const warn = vi.spyOn(log.obs, 'warn').mockImplementation(() => undefined)
      const info = vi.spyOn(log.obs, 'info').mockImplementation(() => undefined)
      try {
        const bus = new EventBus()
        let answer!: () => void
        bus.subscribe('session-hooks', async (event) => {
          await meterRemoteWait('clouddev', () => new Promise<void>((resolve) => { answer = resolve }))
          handlerStep(event, 'session-hooks', 'session-request-watch')
        }, { global: true })
        bus.emit('task:phase-changed', { taskId: 't1' }, ['*'])
        // Other work grows the process 400 MB while the read is on the link.
        footprintMb += 400
        clock += 6_106
        answer()
        await tick()
        expect(recentHandlerGrowth().map((r) => [r.growMb, r.totalMb, r.awaitedMb, r.awaitedMs, r.awaitedOn, r.steps]))
          .toEqual([[0, 400, 400, 6_106, 'clouddev', undefined]])
        expect(burstHandlerRows()).toEqual(['session-hooks<task:phase-changed +0MB 6106ms awaited +400MB 6106ms on clouddev'])
        expect(warns(warn)).toHaveLength(0)
        // Still findable: one info line with its total and its wait.
        expect(info.mock.calls.filter((c) => c[0] === 'memory grew while a bus handler waited on another host').map((c) => c[1]))
          .toMatchObject([{ growMb: 0, totalMb: 400, awaitedMb: 400 }])
      } finally { warn.mockRestore(); info.mockRestore() }
    })

    it('a handler that grows on its own still warns, and so does its own growth after a host wait', async () => {
      const warn = vi.spyOn(log.obs, 'warn').mockImplementation(() => undefined)
      try {
        const bus = new EventBus()
        let answer: (() => void) | null = null
        bus.subscribe('grows', async () => {
          if (answer === null) { footprintMb += 400; return }
          await meterRemoteWait('clouddev', () => new Promise<void>((resolve) => { answer = resolve }))
          footprintMb += 400
        }, { global: true })
        bus.emit('session:result', { sessionId: 's1' }, ['*'])
        await tick()
        expect(recentHandlerGrowth().map((r) => [r.growMb, r.awaitedMs])).toEqual([[400, undefined]])
        expect(warns(warn)).toHaveLength(1)
        // Past the line's minute: a host wait that grew 50 MB, then 400 MB of the handler's own.
        clock += 61_000
        answer = () => undefined
        bus.emit('session:result', { sessionId: 's1' }, ['*'])
        footprintMb += 50
        answer()
        await tick()
        expect(recentHandlerGrowth()[0]).toMatchObject({ growMb: 400, totalMb: 450, awaitedMb: 50 })
        expect(warns(warn)).toHaveLength(2)
      } finally { warn.mockRestore() }
    })

    it('two handlers at once each keep their own meter: one\'s host wait never counts for the other', async () => {
      const bus = new EventBus()
      let answer!: () => void
      let done!: () => void
      bus.subscribe('waits', () => meterRemoteWait('clouddev', () => new Promise<void>((resolve) => { answer = resolve })), { global: true })
      // Its own await (a local file read): no wait on another host.
      bus.subscribe('works', () => new Promise<void>((resolve) => { done = resolve }), { global: true })
      bus.emit('session:result', { sessionId: 's1' }, ['*'])
      footprintMb += 400
      clock += 3_000
      done()
      answer()
      await tick()
      const by = Object.fromEntries(recentHandlerGrowth().map((r) => [r.subscriber, [r.growMb, r.awaitedMb, r.awaitedMs]]))
      expect(by).toEqual({ works: [400, undefined, undefined], waits: [0, 400, 3_000] })
    })

    it('a wait on this machine\'s own daemon beside the host wait is the handler\'s own (its work runs in this process)', async () => {
      const bus = new EventBus()
      let answer!: () => void
      let local!: () => void
      bus.subscribe('both', () => Promise.all([
        meterRemoteWait('clouddev', () => new Promise<void>((resolve) => { answer = resolve })),
        meterRemoteWait(LOCAL_HOST_KEY, () => new Promise<void>((resolve) => { local = resolve })),
      ]), { global: true })
      bus.emit('session:result', { sessionId: 's1' }, ['*'])
      footprintMb += 300
      local()
      await tick()
      footprintMb += 100
      answer()
      await tick()
      expect(recentHandlerGrowth().map((r) => [r.growMb, r.totalMb, r.awaitedMb])).toEqual([[300, 400, 100]])
    })

    it('hooks run as strands: one hook\'s host read never hides another hook\'s own growth', async () => {
      await measuredWork('session-hooks', 'task:phase-changed', async () => {
        let answer!: () => void
        let done!: () => void
        const runs = remoteWaitStrands([
          () => meterRemoteWait('clouddev', () => new Promise<void>((resolve) => { answer = resolve })),
          () => new Promise<void>((resolve) => { done = resolve }),
        ])
        // Grown while the second hook still runs its own code: the handler's.
        footprintMb += 300
        clock += 1_000
        done()
        await runs[1]
        // Grown while only the first hook waits on the host: not the handler's.
        footprintMb += 200
        clock += 2_000
        answer()
        await Promise.allSettled(runs)
      })
      expect(recentHandlerGrowth().map((r) => [r.growMb, r.totalMb, r.awaitedMb, r.awaitedMs])).toEqual([[300, 500, 200, 2_000]])
    })

    it('other work\'s memory freed inside the wait never hides the handler\'s own growth', async () => {
      const warn = vi.spyOn(log.obs, 'warn').mockImplementation(() => undefined)
      try {
        const bus = new EventBus()
        let answer!: () => void
        bus.subscribe('grows', async () => {
          footprintMb += 400
          await meterRemoteWait('clouddev', () => new Promise<void>((resolve) => { answer = resolve }))
        }, { global: true })
        bus.emit('session:result', { sessionId: 's1' }, ['*'])
        // A collection frees 300 MB of other work's while the handler waits.
        footprintMb -= 300
        clock += 1_000
        answer()
        await tick()
        expect(recentHandlerGrowth().map((r) => [r.growMb, r.totalMb, r.awaitedMb])).toEqual([[400, 100, -300]])
        expect(warns(warn)).toHaveLength(1)
      } finally { warn.mockRestore() }
    })

    it('the burst line ranks rows by all they grew, so one that grew inside its waits stays in the eight', async () => {
      const bus = new EventBus()
      let answer!: () => void
      bus.subscribe('waits', () => meterRemoteWait('clouddev', () => new Promise<void>((resolve) => { answer = resolve })), { global: true })
      bus.emit('session:result', { sessionId: 's1' }, ['*'])
      footprintMb += 350
      clock += 1_000
      answer()
      await tick()
      const own = new EventBus()
      own.subscribe('own', () => { footprintMb += 100 }, { global: true })
      own.emit('task:updated', { taskId: 't1' }, ['*'])
      expect(recentHandlerGrowth().map((r) => r.subscriber)).toEqual(['waits', 'own'])
    })

    it('a handler that throws at once still ends its measurement', () => {
      const bus = new EventBus()
      bus.subscribe('throws', () => { footprintMb += 120; throw new Error('sync boom') }, { global: true })
      bus.emit('task:updated', { taskId: 't1' }, ['*'])
      expect(recentHandlerGrowth().map((r) => [r.subscriber, r.growMb])).toEqual([['throws', 120]])
    })
  })
})
