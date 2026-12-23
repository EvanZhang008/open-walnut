/**
 * The forced full collection never stalls a person (2026-12-15): on the Mac 65 asks held the loop
 * 23 s in six and a half hours, up to 3,069 ms, three of them in the minute after a wake. An ask the
 * nudge wants waits while a request from the person's app or page is in flight (or just ended), in
 * the minutes after a wake, and when its predicted pause is over the 300 ms a click has (but one
 * refresh measures again once the app was quiet 10 min); past the emergency line it still asks. Clocks are fake: the wall clock and the monotonic one move only
 * when a test says so, and a fake collection "takes" the time it adds to them.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { EventEmitter } from 'node:events'
import type { Request, Response } from 'express'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { sampleMemory, _resetMemoryLedgerForTesting } from '../../../src/core/observability/memory-ledger.js'
import { nudgeGcOnRise, nudgeGcUnderPressure, GC_NUDGE_EVERY_MS, GC_NUDGE_RISE_MB, GC_NUDGE_RSS_MB, GC_NUDGE_CRITICAL_RSS_MB } from '../../../src/core/observability/gc-nudge.js'
import {
  GC_NUDGE_EMERGENCY_GAP_MS, GC_NUDGE_EMERGENCY_MB, GC_NUDGE_EMERGENCY_RISE_GAP_MS, GC_NUDGE_EMERGENCY_RISE_MB, GC_NUDGE_HIGH_MB, GC_NUDGE_PERSON_TAIL_MS,
  GC_NUDGE_WAKE_QUIET_MS, GC_PAUSE_MEMORY_MS, GC_PAUSE_REFRESH_AWAY_MS, GC_PAUSE_REFRESH_EVERY_MS, judgeGcAsk, noteEmergencyGcPause, noteGcPause, noteGcReading,
  predictGcPauseMs,
} from '../../../src/core/observability/gc-nudge-gate.js'
import { APP_IN_FLIGHT_STALE_MS, __resetBackgroundTurnsForTest, appRequestQuietMs, noteAppRequest } from '../../../src/core/background-turns.js'
import { requestLogger } from '../../../src/web/middleware/request-logger.js'
import { __resetSleepLedgerForTest, noteSleepSinceLastLook } from '../../../src/lib/sleep-ledger.js'
import { _resetMemoryPressureForTest, applyPressureReading } from '../../../src/core/memory-pressure.js'
import { _resetUsageRecorderForTesting } from '../../../src/core/usage-watch/record.js'
import { closeUsageWatchStore, setUsageWatchFile } from '../../../src/core/usage-watch/store.js'
import { resetMetrics } from '../../../src/core/observability/metrics.js'
import { log } from '../../../src/logging/index.js'

/** A JS heap with plenty of garbage over the last full collection: the ledger's own rules want an ask. */
const HEAP = 10_000
/** A footprint the prior predicts well under 300 ms for (250 ms; a rise of GC_NUDGE_RISE_MB over it still fits the 300). */
const SMALL = 2560

let wall = Date.parse('2026-12-15T02:00:00Z')
let mono = 0
let dir: string
let nudgeLines: Array<Record<string, unknown>> = []

/** Time passes awake: both clocks move. */
function awake(ms: number): void { wall += ms; mono += ms }
/** The machine sleeps (only the wall clock moves), and the event-loop probe looks as it wakes. */
function sleeps(ms: number): void { wall += ms; noteSleepSinceLastLook() }
/** A fake full collection that holds the loop `ms`. */
function gcTaking(ms: number) { return vi.fn(() => { awake(ms) }) }

/** A request through the real request logger; answers its end (`finish`, or `close` for an aborted one). */
function request(url: string, headers: Record<string, string> = {}): (event?: 'finish' | 'close') => void {
  const res = new EventEmitter() as unknown as Response & EventEmitter
  ;(res as unknown as { statusCode: number }).statusCode = 200
  ;(res as unknown as { headersSent: boolean }).headersSent = true
  ;(res as unknown as Record<string, unknown>).setHeader = () => res
  ;(res as unknown as Record<string, unknown>).getHeader = () => undefined
  ;(res as unknown as Record<string, unknown>).locals = {}
  const req = { method: 'GET', originalUrl: url, path: url, query: {}, headers, baseUrl: '/api/tasks', route: { path: '/' } } as unknown as Request
  requestLogger(req, res, () => {})
  return (event = 'finish') => { res.emit(event) }
}

beforeEach(() => {
  wall = Date.parse('2026-12-15T02:00:00Z')
  mono = 0
  nudgeLines = []
  __resetSleepLedgerForTest({ now: () => wall, monoNow: () => mono })
  __resetBackgroundTurnsForTest()
  _resetMemoryLedgerForTesting()
  _resetMemoryPressureForTest()
  vi.spyOn(Date, 'now').mockImplementation(() => wall)
  vi.spyOn(log.obs, 'info').mockImplementation((message, meta) => {
    if (message === 'memory gc nudge') nudgeLines.push(meta as Record<string, unknown>)
  })
  vi.spyOn(log.web, 'info').mockImplementation(() => {})
  vi.spyOn(log.web, 'warn').mockImplementation(() => {})
  resetMetrics()
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gc-gate-'))
  setUsageWatchFile(path.join(dir, 'usage-watch.sqlite'))
  _resetUsageRecorderForTesting(true)
})

afterEach(() => {
  vi.restoreAllMocks()
  closeUsageWatchStore()
  setUsageWatchFile(null)
  _resetUsageRecorderForTesting(false)
  _resetMemoryPressureForTest()
  __resetBackgroundTurnsForTest()
  __resetSleepLedgerForTest(null)
  fs.rmSync(dir, { recursive: true, force: true })
})

/** The `gcNudge` note of the next `memory sample` line. */
function sampleCounts(): string {
  const info = vi.mocked(log.obs.info)
  info.mockClear()
  sampleMemory(wall)
  const line = info.mock.calls.find((c) => c[0] === 'memory sample')?.[1] as Record<string, unknown> | undefined
  return String(line?.gcNudge)
}

describe('a person using Walnut', () => {
  it('no ask while a request from the app is in flight, nor in the second after it ended; 2 s after, it asks when the pause fits', () => {
    const gc = gcTaking(50)
    awake(60_000)
    const end = request('/api/tasks')
    // The tick and the rise probe both want one; neither asks. The probe's ask 2 s later is the same one.
    nudgeGcUnderPressure(wall, gc, SMALL, HEAP)
    expect(nudgeGcOnRise(wall, gc, 2000, HEAP)).toBe(false)
    expect(nudgeGcOnRise(wall + 2_000, gc, 2000 + 600, HEAP)).toBe(false)
    awake(20_000)
    nudgeGcUnderPressure(wall, gc, SMALL, HEAP)
    expect(gc).not.toHaveBeenCalled()
    end()
    // A click's follow-up reads start within the tail.
    awake(GC_NUDGE_PERSON_TAIL_MS - 1)
    nudgeGcUnderPressure(wall, gc, SMALL, HEAP)
    expect(gc).not.toHaveBeenCalled()
    awake(2_000 - (GC_NUDGE_PERSON_TAIL_MS - 1))
    // 2 s after: a pause predicted over 300 ms still waits, one that fits asks.
    nudgeGcUnderPressure(wall, gc, 3500, HEAP)
    expect(gc).not.toHaveBeenCalled()
    nudgeGcUnderPressure(wall, gc, SMALL, HEAP)
    expect(gc).toHaveBeenCalledTimes(1)
    expect(sampleCounts()).toBe('asked tick=1 rise=0 refresh=0 high=0 emergency=0 skipped person=2 wake=0 pause=1')
  })

  it('an aborted request (close, no finish) ends it too, and a finish then a close ends it once, at the finish', () => {
    const gc = gcTaking(50)
    awake(60_000)
    const aborted = request('/api/tasks')
    nudgeGcUnderPressure(wall, gc, SMALL, HEAP)
    aborted('close')
    awake(GC_NUDGE_PERSON_TAIL_MS - 1)
    nudgeGcUnderPressure(wall, gc, SMALL, HEAP)
    expect(gc).not.toHaveBeenCalled()
    awake(1)
    nudgeGcUnderPressure(wall, gc, SMALL, HEAP)
    expect(gc).toHaveBeenCalledTimes(1)
    awake(GC_NUDGE_EVERY_MS)
    const done = request('/api/tasks')
    done('finish')
    awake(900)
    // The close that follows every finish is not a second end: the tail still counts from the finish.
    done('close')
    awake(100)
    nudgeGcUnderPressure(wall, gc, SMALL, HEAP)
    expect(gc).toHaveBeenCalledTimes(2)
  })

  it('a page that only polls (the session status read every 5 s) does not hold it off for ever', () => {
    const gc = gcTaking(50)
    awake(60_000)
    for (let i = 0; i < 12 && gc.mock.calls.length === 0; i++) {
      request('/api/sessions/status')()
      awake(2_000)
      nudgeGcUnderPressure(wall, gc, SMALL, HEAP)
      awake(3_000)
    }
    expect(gc).toHaveBeenCalledTimes(1)
  })

  it('a request that just started holds it too, and an agent\'s or a session\'s does not', () => {
    const gc = gcTaking(50)
    awake(60_000)
    request('/api/tasks', { 'x-walnut-caller-sid': 'session-1' })()
    const open = request('/api/tasks', { 'x-walnut-caller-kind': 'automation' })
    nudgeGcUnderPressure(wall, gc, SMALL, HEAP)
    expect(gc).toHaveBeenCalledTimes(1)
    open()
    awake(GC_NUDGE_EVERY_MS)
    noteAppRequest()
    nudgeGcUnderPressure(wall, gc, SMALL, HEAP)
    expect(gc).toHaveBeenCalledTimes(1)
  })

  it('a request whose end was lost stops holding it after APP_IN_FLIGHT_STALE_MS; its late end still counts', () => {
    const gc = gcTaking(50)
    awake(60_000)
    const startedAt = wall
    const end = noteAppRequest()
    awake(APP_IN_FLIGHT_STALE_MS - 1)
    nudgeGcUnderPressure(wall, gc, SMALL, HEAP)
    expect(gc).not.toHaveBeenCalled()
    awake(1)
    nudgeGcUnderPressure(wall, gc, SMALL, HEAP)
    expect(gc).toHaveBeenCalledTimes(1)
    expect(appRequestQuietMs(wall)).toBe(wall - startedAt)
    // Forgotten as stale, then it ends: the app was busy until now. A second end changes nothing.
    end()
    expect(appRequestQuietMs(wall)).toBe(0)
    awake(500)
    end()
    expect(appRequestQuietMs(wall)).toBe(500)
  })

})

describe('after a wake', () => {
  it('no ask in the first GC_NUDGE_WAKE_QUIET_MS, then the nudge asks again', () => {
    const gc = gcTaking(50)
    awake(60_000)
    sleeps(2 * 60 * 60_000)
    const wokeAt = wall
    awake(1_000)
    nudgeGcUnderPressure(wall, gc, SMALL, HEAP)
    expect(nudgeGcOnRise(wall, gc, 2000, HEAP)).toBe(false)
    expect(nudgeGcOnRise(wall + 2_000, gc, 2000 + 600, HEAP)).toBe(false)
    awake(wokeAt + GC_NUDGE_WAKE_QUIET_MS - 1 - wall)
    nudgeGcUnderPressure(wall, gc, SMALL, HEAP)
    expect(gc).not.toHaveBeenCalled()
    awake(1)
    nudgeGcUnderPressure(wall, gc, SMALL, HEAP)
    expect(gc).toHaveBeenCalledTimes(1)
    expect(sampleCounts()).toBe('asked tick=1 rise=0 refresh=0 high=0 emergency=0 skipped person=0 wake=2 pause=0')
  })
})

describe('the footprint line', () => {
  it('no ask under 2.5 GB, however much it rose: 81 of the Mac\'s asks under 2 GB freed a median of -1 MB (2026-12-22)', () => {
    const gc = gcTaking(70)
    nudgeGcUnderPressure(wall, gc, 1_000, HEAP)
    awake(60_000)
    nudgeGcUnderPressure(wall, gc, GC_NUDGE_RSS_MB - 1, HEAP)
    expect(nudgeGcOnRise(wall, gc, GC_NUDGE_RSS_MB - 1, HEAP)).toBe(false)
    expect(gc).not.toHaveBeenCalled()
    expect(GC_NUDGE_RSS_MB).toBeGreaterThanOrEqual(2_500)
    nudgeGcUnderPressure(wall, gc, GC_NUDGE_RSS_MB, HEAP)
    expect(gc).toHaveBeenCalledTimes(1)
  })

  it('with the kernel at critical the line is 1.5 GB: one pause beats paging', () => {
    const gc = gcTaking(70)
    awake(60_000)
    applyPressureReading('critical', wall)
    nudgeGcUnderPressure(wall, gc, GC_NUDGE_CRITICAL_RSS_MB - 1, HEAP)
    expect(gc).not.toHaveBeenCalled()
    nudgeGcUnderPressure(wall, gc, GC_NUDGE_CRITICAL_RSS_MB, HEAP)
    expect(gc).toHaveBeenCalledTimes(1)
  })
})

describe('the predicted pause', () => {
  it('skips an ask predicted over 300 ms: unmeasured past 3 GB, or the median of three slow ones near this footprint', () => {
    awake(60_000)
    const gc = gcTaking(900)
    // A page polls, so the person counts as here (no refresh for being away), 2 s before each tick.
    const tick = (footprintMb: number): void => { request('/api/sessions/status')(); awake(2_000); nudgeGcUnderPressure(wall, gc, footprintMb, HEAP) }
    // Too few measurements: the prior, 100 ms per GB.
    expect(predictGcPauseMs(wall, 3500)).toBe(342)
    tick(3500)
    expect(gc).not.toHaveBeenCalled()
    // At 2.5 GB the prior says 250 ms: it asks, and the collection took 900 ms. One slow pause moves nothing.
    tick(SMALL)
    expect(gc).toHaveBeenCalledTimes(1)
    expect(predictGcPauseMs(wall, SMALL)).toBe(250)
    awake(GC_NUDGE_EVERY_MS)
    tick(SMALL)
    expect(nudgeLines.at(-1)).toMatchObject({ beforeMb: SMALL, gcMs: 900, predictedMs: 250, heapMb: HEAP })
    awake(GC_NUDGE_EVERY_MS)
    tick(SMALL)
    expect(gc).toHaveBeenCalledTimes(3)
    // Three: their median, scaled to the footprint, for footprints within 512 MB.
    expect(predictGcPauseMs(wall, SMALL)).toBe(900)
    expect(predictGcPauseMs(wall, 2400)).toBe(844)
    expect(predictGcPauseMs(wall, 3200)).toBe(313)
    awake(GC_NUDGE_EVERY_MS)
    tick(SMALL)
    expect(gc).toHaveBeenCalledTimes(3)
    expect(sampleCounts()).toBe('asked tick=3 rise=0 refresh=0 high=0 emergency=0 skipped person=0 wake=0 pause=2')
  })

  it('a median: one slow pause among fast ones (a collection that met CPU contention) changes nothing', () => {
    awake(60_000)
    noteGcPause(wall, SMALL, 100)
    noteGcPause(wall, SMALL, 3_000)
    noteGcPause(wall, SMALL, 100)
    expect(predictGcPauseMs(wall, SMALL)).toBe(100)
  })

  it('a measured pause speaks for GC_PAUSE_MEMORY_MS', () => {
    awake(60_000)
    const at = wall
    for (let i = 0; i < 3; i++) noteGcPause(at, SMALL, 900)
    awake(GC_PAUSE_MEMORY_MS)
    expect(predictGcPauseMs(wall, SMALL)).toBe(900)
    awake(1)
    expect(predictGcPauseMs(wall, SMALL)).toBe(250)
  })

  it('skips never call a refresh while requests keep coming: a person may be using it between them', () => {
    const gc = gcTaking(100)
    awake(60_000)
    for (let i = 0; i < 3; i++) noteGcPause(wall, SMALL, 900)
    // The page polls every 30 s for 40 min: dozens of skips in a row, never a refresh.
    for (let i = 0; i < 80; i++) {
      request('/api/sessions/status')()
      awake(2_000)
      nudgeGcUnderPressure(wall, gc, SMALL, HEAP)
      awake(28_000)
    }
    expect(gc).not.toHaveBeenCalled()
    expect(sampleCounts()).toBe('asked tick=0 rise=0 refresh=0 high=0 emergency=0 skipped person=0 wake=0 pause=80')
  })

  it('a refresh only after GC_PAUSE_REFRESH_AWAY_MS with no request from the app, then at most every 15 min', () => {
    const gc = gcTaking(100)
    awake(60_000)
    for (let i = 0; i < 3; i++) noteGcPause(wall, SMALL, 900)
    request('/api/tasks')()
    awake(GC_PAUSE_REFRESH_AWAY_MS - 1)
    nudgeGcUnderPressure(wall, gc, SMALL, HEAP)
    expect(gc).not.toHaveBeenCalled()
    awake(1)
    const refreshedAt = wall
    nudgeGcUnderPressure(wall, gc, SMALL, HEAP)
    expect(gc).toHaveBeenCalledTimes(1)
    awake(GC_NUDGE_EVERY_MS)
    nudgeGcUnderPressure(wall, gc, SMALL, HEAP)
    expect(nudgeLines.at(-1)).toMatchObject({ refresh: true, gcMs: 100, predictedMs: 900 })
    // Still slow by the median (900, 900, 900, 100), the app still quiet: no second refresh inside 15 min.
    expect(gc).toHaveBeenCalledTimes(1)
    awake(refreshedAt + GC_PAUSE_REFRESH_EVERY_MS - 1 - wall)
    nudgeGcUnderPressure(wall, gc, SMALL, HEAP)
    expect(gc).toHaveBeenCalledTimes(1)
    awake(1)
    nudgeGcUnderPressure(wall, gc, SMALL, HEAP)
    expect(gc).toHaveBeenCalledTimes(2)
  })
})

describe('a high footprint', () => {
  /** The app asked something and got its answer 2 s ago: nobody waits, and no refresh is due. */
  function answered(): void {
    noteAppRequest()()
    awake(2_000)
  }

  it('a climb is collected by 5 GB while nobody waits, not at the emergency line (the Mac, 2026-12-22)', () => {
    const gc = gcTaking(400)
    awake(60_000)
    const askedAt = [3300, 3900, 4400, 5000, 5600, 6100].filter((mb) => {
      answered()
      return nudgeGcOnRise(wall, gc, mb, HEAP)
    })
    expect(askedAt).toEqual([5000])
    expect(sampleCounts()).toBe('asked tick=0 rise=0 refresh=0 high=1 emergency=0 skipped person=0 wake=0 pause=1')
  })

  it('never while a person waits or just after a wake: only the emergency line passes those', () => {
    awake(60_000)
    noteAppRequest()
    expect(judgeGcAsk(wall, GC_NUDGE_HIGH_MB, 'rise')).toMatchObject({ ask: false, reason: 'person' })
    expect(judgeGcAsk(wall, GC_NUDGE_EMERGENCY_MB, 'rise')).toMatchObject({ ask: true, emergency: 'footprint' })
    __resetBackgroundTurnsForTest()
    sleeps(60 * 60_000)
    awake(60_000)
    expect(judgeGcAsk(wall, GC_NUDGE_HIGH_MB, 'rise')).toMatchObject({ ask: false, reason: 'wake' })
  })

  it('a footprint that stays there with slow pauses asks at most once per GC_NUDGE_HIGH_GAP_MS', () => {
    awake(60_000)
    let asks = 0
    for (let i = 0; i < 150; i++) {
      answered()
      const v = judgeGcAsk(wall, GC_NUDGE_HIGH_MB + 100, 'rise')
      if (!v.ask) continue
      asks++
      expect(v).toMatchObject({ high: true, emergency: null })
      noteGcPause(wall, GC_NUDGE_HIGH_MB + 100, 900)
    }
    // 150 looks 2 s apart: five minutes.
    expect(asks).toBe(10)
  })
})

describe('the emergency line', () => {
  it('past GC_NUDGE_EMERGENCY_MB it asks while a person waits, after a wake and over the budget, at most every 30 s', () => {
    const gc = gcTaking(2500)
    awake(60_000)
    sleeps(60 * 60_000)
    awake(1_000)
    noteAppRequest()
    expect(predictGcPauseMs(wall, GC_NUDGE_EMERGENCY_MB)).toBeGreaterThan(300)
    nudgeGcUnderPressure(wall, gc, GC_NUDGE_EMERGENCY_MB, HEAP)
    expect(gc).toHaveBeenCalledTimes(1)
    // Climbing on inside GC_NUDGE_EMERGENCY_GAP_MS: the normal rules decide, and a person waits.
    expect(nudgeGcOnRise(wall + 6_000, gc, GC_NUDGE_EMERGENCY_MB + 1024, HEAP)).toBe(false)
    expect(gc).toHaveBeenCalledTimes(1)
    awake(GC_NUDGE_EMERGENCY_GAP_MS)
    noteAppRequest()
    expect(nudgeGcOnRise(wall, gc, GC_NUDGE_EMERGENCY_MB + 1024, HEAP)).toBe(true)
    expect(gc).toHaveBeenCalledTimes(2)
    expect(nudgeLines.at(-1)).toMatchObject({ beforeMb: GC_NUDGE_EMERGENCY_MB, emergency: 'footprint', gcMs: 2500 })
    // Neither 2.5 s pause feeds the prediction of a normal ask.
    expect(predictGcPauseMs(wall, 6000)).toBe(586)
    expect(sampleCounts()).toBe('asked tick=0 rise=0 refresh=0 high=0 emergency=2 skipped person=1 wake=0 pause=0')
  })

  it('the kernel at critical asks under the footprint line too, a request in flight or not; at warn the rules hold', () => {
    const gc = gcTaking(50)
    awake(60_000)
    noteAppRequest()
    applyPressureReading('warn', wall)
    nudgeGcUnderPressure(wall, gc, 3500, HEAP)
    expect(gc).not.toHaveBeenCalled()
    applyPressureReading('critical', wall)
    nudgeGcUnderPressure(wall, gc, 3500, HEAP)
    expect(gc).toHaveBeenCalledTimes(1)
    nudgeGcUnderPressure(wall + 1, gc, 3500, HEAP)
    expect(nudgeLines.at(-1)).toMatchObject({ emergency: 'critical' })
  })

  it('at critical inside the 30 s gap the normal rules decide: an ask that fits goes ahead', () => {
    const gc = gcTaking(50)
    awake(60_000)
    applyPressureReading('critical', wall)
    nudgeGcUnderPressure(wall, gc, SMALL, HEAP)
    expect(gc).toHaveBeenCalledTimes(1)
    expect(nudgeGcOnRise(wall + 6_000, gc, SMALL + GC_NUDGE_RISE_MB, HEAP)).toBe(true)
    expect(gc).toHaveBeenCalledTimes(2)
    expect(sampleCounts()).toBe('asked tick=0 rise=1 refresh=0 high=0 emergency=1 skipped person=0 wake=0 pause=0')
  })

  it('an emergency\'s pauses never raise the prediction of a normal ask', () => {
    const gc = gcTaking(900)
    awake(60_000)
    applyPressureReading('critical', wall)
    for (let i = 0; i < 3; i++) {
      nudgeGcUnderPressure(wall, gc, SMALL, HEAP)
      awake(GC_NUDGE_EVERY_MS)
    }
    expect(gc).toHaveBeenCalledTimes(3)
    expect(predictGcPauseMs(wall, SMALL)).toBe(250)
    applyPressureReading('normal', wall)
    nudgeGcUnderPressure(wall, gc, SMALL, HEAP)
    expect(gc).toHaveBeenCalledTimes(4)
  })
})

describe('a climb inside the emergency gap (2026-12-16 05:32Z on the Mac, after a wake)', () => {
  /** Just after a wake, with a request from the app in flight: every normal ask is skipped. */
  function wokeWithAPersonWaiting(): () => void {
    awake(60_000)
    sleeps(8 * 60_000)
    awake(1_000)
    return noteAppRequest()
  }

  it('an emergency at 6452 MB that left 5830 MB, then 9125 MB 10 s later: asks again, past the person and the wake', () => {
    wokeWithAPersonWaiting()
    expect(judgeGcAsk(wall, 6452, 'rise')).toMatchObject({ ask: true, emergency: 'footprint' })
    noteGcReading(5830)
    awake(10_000)
    noteAppRequest()
    expect(9125 - 5830).toBeGreaterThanOrEqual(GC_NUDGE_EMERGENCY_RISE_MB)
    expect(judgeGcAsk(wall, 9125, 'rise')).toMatchObject({ ask: true, emergency: 'footprint' })
    // A further 2 GB inside GC_NUDGE_EMERGENCY_RISE_GAP_MS waits: at most one such ask per 5 s.
    awake(GC_NUDGE_EMERGENCY_RISE_GAP_MS - 1_000)
    expect(judgeGcAsk(wall, 9125 + GC_NUDGE_EMERGENCY_RISE_MB, 'rise')).toMatchObject({ ask: false, reason: 'person' })
    awake(1_000)
    expect(judgeGcAsk(wall, 9125 + GC_NUDGE_EMERGENCY_RISE_MB, 'rise')).toMatchObject({ ask: true, emergency: 'footprint' })
    expect(sampleCounts()).toBe('asked tick=0 rise=0 refresh=0 high=0 emergency=3 skipped person=1 wake=0 pause=0')
  })

  it('the rise gap counts from the end of the last emergency pause: a 2 s pause, then 5 s more', () => {
    wokeWithAPersonWaiting()
    expect(judgeGcAsk(wall, 6452, 'rise')).toMatchObject({ ask: true, emergency: 'footprint' })
    noteEmergencyGcPause(2_000)
    noteGcReading(5830)
    awake(GC_NUDGE_EMERGENCY_RISE_GAP_MS + 1_000)
    noteAppRequest()
    expect(judgeGcAsk(wall, 9125, 'rise')).toMatchObject({ ask: false, reason: 'person' })
    awake(1_000)
    expect(judgeGcAsk(wall, 9125, 'rise')).toMatchObject({ ask: true, emergency: 'footprint' })
  })

  it('6900 MB 10 s after that emergency is no such rise: the gap and the normal rules still hold it', () => {
    const first = wokeWithAPersonWaiting()
    expect(judgeGcAsk(wall, 6452, 'rise')).toMatchObject({ ask: true })
    noteGcReading(5830)
    awake(10_000)
    const second = noteAppRequest()
    expect(judgeGcAsk(wall, 6900, 'rise')).toMatchObject({ ask: false, reason: 'person' })
    // With nobody waiting the wake still holds it; once the 30 s gap is over the emergency asks again.
    first()
    second()
    awake(GC_NUDGE_PERSON_TAIL_MS + 1_000)
    expect(judgeGcAsk(wall, 6900, 'rise')).toMatchObject({ ask: false, reason: 'wake' })
    awake(GC_NUDGE_EMERGENCY_GAP_MS)
    expect(judgeGcAsk(wall, 6900, 'rise')).toMatchObject({ ask: true, emergency: 'footprint' })
  })

  it('through the nudge: the reading after the emergency is the floor the rise counts from', () => {
    const gc = gcTaking(1878)
    wokeWithAPersonWaiting()
    nudgeGcUnderPressure(wall, gc, 6452, HEAP)
    expect(gc).toHaveBeenCalledTimes(1)
    awake(2_000)
    expect(nudgeGcOnRise(wall, gc, 5830, HEAP)).toBe(false)
    awake(8_000)
    noteAppRequest()
    expect(nudgeGcOnRise(wall, gc, 9125, HEAP)).toBe(true)
    expect(gc).toHaveBeenCalledTimes(2)
    // Under 2 GB over the floor inside the gap: the person still holds it off.
    awake(GC_NUDGE_EMERGENCY_RISE_GAP_MS)
    noteAppRequest()
    expect(nudgeGcOnRise(wall, gc, 9125 + GC_NUDGE_EMERGENCY_RISE_MB - 600, HEAP)).toBe(false)
    expect(gc).toHaveBeenCalledTimes(2)
  })
})

describe('WALNUT_GC_NUDGE=0', () => {
  it('still turns every ask off, the emergency one included', () => {
    const gc = gcTaking(50)
    vi.stubEnv('WALNUT_GC_NUDGE', '0')
    try {
      awake(60_000)
      nudgeGcUnderPressure(wall, gc, GC_NUDGE_EMERGENCY_MB * 2, HEAP)
      expect(nudgeGcOnRise(wall + 6_000, gc, GC_NUDGE_EMERGENCY_MB * 3, HEAP)).toBe(false)
    } finally { vi.unstubAllEnvs() }
    expect(gc).not.toHaveBeenCalled()
  })
})
