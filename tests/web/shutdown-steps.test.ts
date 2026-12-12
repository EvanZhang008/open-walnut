/**
 * stopServer's steps are bounded and named (src/web/shutdown-steps.ts).
 *
 * 2026-11-12: a deploy's smoke boot was cut off by the 7 s shutdown bail while
 * the external session importer's stop waited on a whole import pass, and the
 * bail's line did not say where it hung.
 */
import { describe, it, expect, vi, afterEach } from 'vitest'
import {
  beginShutdownSteps, extendShutdownBail, shutdownStep, shutdownStepNow, shutdownStepSuffix, shutdownGraceMs,
  beginShutdownWork, shutdownWork, shutdownStepsStillRunning, settleShutdownWork,
  SHUTDOWN_STEPS_RESERVE_MS, SHUTDOWN_STEP_DEFAULT_MS, SHUTDOWN_AFTER_CLOSE_KEEP_MS, SHUTDOWN_EXIT_MARGIN_MS,
} from '../../src/web/shutdown-steps.js'
import { HTTP_DRAIN_GRACE_MS } from '../../src/web/http-close.js'
import { SHUTDOWN_BAIL_MS } from '../../src/commands/web.js'

afterEach(() => { vi.useRealTimers() })

describe('shutdownStep', () => {
  it('a step that never ends is left behind after its budget', async () => {
    vi.useFakeTimers()
    beginShutdownSteps({ bailMs: SHUTDOWN_BAIL_MS })
    let done = false
    const step = shutdownStep('hangs', () => new Promise(() => {}), { budgetMs: 800 }).then(() => { done = true })
    await vi.advanceTimersByTimeAsync(799)
    expect(done).toBe(false)
    expect(shutdownStepNow()?.name).toBe('hangs')
    expect(shutdownStepSuffix()).toContain('step="hangs"')
    await vi.advanceTimersByTimeAsync(1)
    await step
    expect(done).toBe(true)
    expect(shutdownStepNow()).toBeNull()
    expect(shutdownStepSuffix()).toBe(' after="hangs" (0ms) slowest="hangs" (800ms)')
  })

  it('a step with no budget of its own gets the default', async () => {
    vi.useFakeTimers()
    beginShutdownSteps({ bailMs: SHUTDOWN_BAIL_MS })
    let done = false
    const step = shutdownStep('hangs', () => new Promise(() => {})).then(() => { done = true })
    await vi.advanceTimersByTimeAsync(SHUTDOWN_STEP_DEFAULT_MS - 1)
    expect(done).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    await step
    expect(done).toBe(true)
  })

  it('steps together never wait longer than the shared budget', async () => {
    vi.useFakeTimers()
    const t0 = Date.now()
    beginShutdownSteps({ bailMs: SHUTDOWN_BAIL_MS })
    const all = (async () => {
      for (let i = 0; i < 10; i++) await shutdownStep(`hang ${i}`, () => new Promise(() => {}), { budgetMs: 3_000 })
    })()
    const budget = SHUTDOWN_BAIL_MS - SHUTDOWN_STEPS_RESERVE_MS
    await vi.advanceTimersByTimeAsync(budget + 10)
    await all
    expect(Date.now() - t0).toBeLessThanOrEqual(budget + 10) // wall-clock-ok: vi.useFakeTimers fakes Date.now, the span is the fake clock advanced
  })

  it('a step that throws, sync or async, counts as done and the next one runs', async () => {
    beginShutdownSteps({ bailMs: SHUTDOWN_BAIL_MS })
    const ran: string[] = []
    await shutdownStep('sync throw', () => { throw new Error('boom') })
    await shutdownStep('async throw', async () => { throw new Error('boom') })
    await shutdownStep('next', () => { ran.push('next') })
    expect(ran).toEqual(['next'])
  })

  it('a fast step is awaited to its end', async () => {
    beginShutdownSteps({ bailMs: SHUTDOWN_BAIL_MS })
    let wrote = false
    await shutdownStep('write', async () => { await new Promise((r) => setTimeout(r, 20)); wrote = true })
    expect(wrote).toBe(true)
  })

  it('with no bail (a test stopping a server in process) a slow step is awaited to its end', async () => {
    vi.useFakeTimers()
    beginShutdownSteps()
    let done = false
    const step = shutdownStep('slow', () => new Promise((r) => setTimeout(r, 20_000))).then(() => { done = true })
    await vi.advanceTimersByTimeAsync(19_999)
    expect(done).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    await step
    expect(done).toBe(true)
  })

  it('the steps leave the bail room for the HTTP close and the exit', () => {
    expect(SHUTDOWN_BAIL_MS - SHUTDOWN_STEPS_RESERVE_MS).toBeGreaterThanOrEqual(4_000)
  })
})

/**
 * 2026-12-06: a deploy's teardown spent the steps' budget, then about a second
 * outside any step (an 875 ms stall), and the HTTP close's fixed 1 s drain ran
 * into the 7 s bail; the bail's line named no step.
 */
describe('the time between steps and the HTTP close', () => {
  it('a bail between steps names the last step that ended and how long ago', async () => {
    vi.useFakeTimers()
    beginShutdownSteps({ bailMs: SHUTDOWN_BAIL_MS })
    expect(shutdownStepSuffix()).toBe('')
    await shutdownStep('search index', () => {})
    await vi.advanceTimersByTimeAsync(875)
    expect(shutdownStepSuffix()).toBe(' after="search index" (875ms)')
    beginShutdownSteps({ bailMs: SHUTDOWN_BAIL_MS })
    expect(shutdownStepSuffix()).toBe('')
  })

  // 2026-12-07: the loop sat 5.7 s in the notes watcher's close between two steps; the bail, held
  // with it, landed 5 ms into the next step and its line named only that step.
  it('a bail names the slowest stretch so far when it is not where the bail landed', async () => {
    vi.useFakeTimers()
    beginShutdownSteps({ bailMs: SHUTDOWN_BAIL_MS })
    await shutdownStep('search index', () => {})
    vi.setSystemTime(Date.now() + 2_000) // the synchronous stops after it held the loop (inside the steps' budget)
    void shutdownStep('change watch', () => new Promise(() => {}), { budgetMs: 1_000 })
    await vi.advanceTimersByTimeAsync(5)
    expect(shutdownStepSuffix()).toBe(' step="change watch" (5ms) slowest="after search index" (2000ms)')
    beginShutdownSteps({ bailMs: SHUTDOWN_BAIL_MS })
    expect(shutdownStepSuffix()).toBe('')
  })

  it('the drain grace is whole while the bail is far, and shrinks to what it leaves', () => {
    const t0 = 1_000_000
    beginShutdownSteps({ bailMs: SHUTDOWN_BAIL_MS, now: t0 })
    expect(shutdownGraceMs(HTTP_DRAIN_GRACE_MS, SHUTDOWN_AFTER_CLOSE_KEEP_MS, t0 + 1_000)).toBe(HTTP_DRAIN_GRACE_MS)
    // The incident: the close began about 0.9 s before the bail.
    expect(shutdownGraceMs(HTTP_DRAIN_GRACE_MS, SHUTDOWN_AFTER_CLOSE_KEEP_MS, t0 + SHUTDOWN_BAIL_MS - 900)).toBe(0)
    expect(shutdownGraceMs(HTTP_DRAIN_GRACE_MS, SHUTDOWN_AFTER_CLOSE_KEEP_MS, t0 + SHUTDOWN_BAIL_MS - SHUTDOWN_AFTER_CLOSE_KEEP_MS - 400)).toBe(400)
    expect(shutdownGraceMs(HTTP_DRAIN_GRACE_MS, SHUTDOWN_AFTER_CLOSE_KEEP_MS, t0 + SHUTDOWN_BAIL_MS + 5_000)).toBe(0)
  })

  it('with no bail the grace is what the caller asked', () => {
    beginShutdownSteps()
    expect(shutdownGraceMs(HTTP_DRAIN_GRACE_MS)).toBe(HTTP_DRAIN_GRACE_MS)
  })

  it('the HTTP close run as a step after the close ends before the bail, however late it starts', async () => {
    vi.useFakeTimers()
    const t0 = Date.now()
    beginShutdownSteps({ bailMs: SHUTDOWN_BAIL_MS })
    // The steps spent their budget and the code between them ate most of the reserve.
    await vi.advanceTimersByTimeAsync(SHUTDOWN_BAIL_MS - 900)
    const grace = shutdownGraceMs(HTTP_DRAIN_GRACE_MS)
    // A close whose last connection ends only when cut, at the grace.
    let closed = false
    const step = shutdownStep('http close', () => new Promise<void>((r) => setTimeout(() => { closed = true; r() }, grace)),
      { budgetMs: HTTP_DRAIN_GRACE_MS + 1_000, afterClose: true })
    await vi.advanceTimersByTimeAsync(grace)
    await step
    expect(closed).toBe(true)
    // Room is left for the steps after the close and the exit.
    expect(t0 + SHUTDOWN_BAIL_MS - Date.now()).toBeGreaterThanOrEqual(SHUTDOWN_EXIT_MARGIN_MS) // wall-clock-ok: vi.useFakeTimers fakes Date.now
  })
})

/**
 * A leader switch's stop: `walnut web` widens its bail by the commit window for the
 * final batch, which runs after the HTTP close. The steps' clock was told the usual
 * bail only, so a step after the batch (the permit's release) was budgeted against a
 * bail that had passed: 0 ms, however much of the widened bail was left.
 */
describe('a switch stop, whose bail is widened by the commit window', () => {
  const WINDOW_MS = 60_000

  it('a step after a final batch that ran past the usual bail still gets its budget', async () => {
    vi.useFakeTimers()
    beginShutdownSteps({ bailMs: SHUTDOWN_BAIL_MS })
    // The steps and the HTTP close, inside the usual bail.
    await vi.advanceTimersByTimeAsync(SHUTDOWN_BAIL_MS - 500)
    extendShutdownBail(WINDOW_MS)
    // The final batch: 20 s, well past the usual bail and well inside the window.
    await vi.advanceTimersByTimeAsync(20_000)
    let released = false
    let ended = false
    const step = shutdownStep('leader permit release', () => new Promise<void>((r) => setTimeout(() => { released = true; r() }, 1_000)),
      { budgetMs: 3_500, afterClose: true }).then(() => { ended = true })
    // The step waits for the release: against the bail that passed it ended here, at once, with the release undone.
    await vi.advanceTimersByTimeAsync(999)
    expect(ended).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    await step
    expect(released).toBe(true)
  })

  it('the widened bail still bounds it: a batch that used the whole window leaves the step only what is left', async () => {
    vi.useFakeTimers()
    beginShutdownSteps({ bailMs: SHUTDOWN_BAIL_MS })
    extendShutdownBail(WINDOW_MS)
    // 800 ms before the widened bail.
    await vi.advanceTimersByTimeAsync(SHUTDOWN_BAIL_MS + WINDOW_MS - 800)
    let done = false
    const step = shutdownStep('leader permit release', () => new Promise(() => {}), { budgetMs: 3_500, afterClose: true }).then(() => { done = true })
    await vi.advanceTimersByTimeAsync(800 - SHUTDOWN_EXIT_MARGIN_MS - 1)
    expect(done).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    await step
    expect(done).toBe(true)
  })

  it('the steps\' shared budget does not grow with the bail: the window stays the final batch\'s', async () => {
    vi.useFakeTimers()
    beginShutdownSteps({ bailMs: SHUTDOWN_BAIL_MS })
    extendShutdownBail(WINDOW_MS)
    // A step that is not after the close still shares the usual steps' budget.
    await vi.advanceTimersByTimeAsync(SHUTDOWN_BAIL_MS - SHUTDOWN_STEPS_RESERVE_MS)
    let done = false
    const step = shutdownStep('late', () => new Promise(() => {})).then(() => { done = true })
    await vi.advanceTimersByTimeAsync(0)
    await step
    expect(done).toBe(true)
  })

  it('with no bail nothing is widened: every step is awaited to its end', async () => {
    beginShutdownSteps()
    extendShutdownBail(WINDOW_MS)
    expect(shutdownGraceMs(HTTP_DRAIN_GRACE_MS)).toBe(HTTP_DRAIN_GRACE_MS)
    let wrote = false
    await shutdownStep('write', async () => { await new Promise((r) => setTimeout(r, 20)); wrote = true }, { afterClose: true })
    expect(wrote).toBe(true)
  })
})

describe('shutdownWork: stop work the stop does not wait for', () => {
  it('counts as still running until it ends, so a handover\'s released can wait for it', async () => {
    beginShutdownWork()
    beginShutdownSteps({ bailMs: SHUTDOWN_BAIL_MS })
    let finish: () => void = () => {}
    shutdownWork('last counts', () => new Promise<void>((r) => { finish = r }))
    shutdownWork('last counts', () => {})
    expect(shutdownStepsStillRunning()).toEqual(['last counts', 'last counts #2'])
    await vi.waitFor(() => expect(shutdownStepsStillRunning()).toEqual(['last counts']))
    // A wait shorter than the work answers what still runs; one past its end answers nothing.
    expect(await settleShutdownWork(10)).toEqual(['last counts'])
    setTimeout(() => finish(), 20)
    expect(await settleShutdownWork(5_000)).toEqual([])
  })

  it('work started before the steps\' start is still counted after it (stopServer starts work, then the steps)', async () => {
    beginShutdownWork()
    let finish: () => void = () => {}
    shutdownWork('port hold', () => new Promise<void>((r) => { finish = r }))
    beginShutdownSteps({ bailMs: SHUTDOWN_BAIL_MS })
    expect(shutdownStepsStillRunning()).toEqual(['port hold'])
    // The next stop's fresh record forgets it.
    beginShutdownWork()
    expect(shutdownStepsStillRunning()).toEqual([])
    finish()
  })

  it('a throw is logged and ends it', async () => {
    beginShutdownWork()
    beginShutdownSteps({ bailMs: SHUTDOWN_BAIL_MS })
    shutdownWork('throws', () => { throw new Error('nope') })
    expect(await settleShutdownWork(5_000)).toEqual([])
  })

  it('a step that overran is waited for the same way', async () => {
    beginShutdownWork()
    beginShutdownSteps({ bailMs: SHUTDOWN_BAIL_MS })
    let finish: () => void = () => {}
    await shutdownStep('slow store', () => new Promise<void>((r) => { finish = r }), { budgetMs: 5 })
    expect(shutdownStepsStillRunning()).toEqual(['slow store'])
    setTimeout(() => finish(), 20)
    expect(await settleShutdownWork(5_000)).toEqual([])
  })
})
