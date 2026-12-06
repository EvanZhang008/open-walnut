/**
 * stopServer's steps are bounded and named (src/web/shutdown-steps.ts).
 *
 * 2026-11-12: a deploy's smoke boot was cut off by the 7 s shutdown bail while
 * the external session importer's stop waited on a whole import pass, and the
 * bail's line did not say where it hung.
 */
import { describe, it, expect, vi, afterEach } from 'vitest'
import {
  beginShutdownSteps, shutdownStep, shutdownStepNow, shutdownStepSuffix, shutdownGraceMs,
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
    expect(shutdownStepSuffix()).toBe(' after="hangs" (0ms)')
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
