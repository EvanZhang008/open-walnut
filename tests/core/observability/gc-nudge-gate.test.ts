/**
 * The forced full collection never stalls a person (2026-12-15): on the Mac 65 asks held the loop
 * 23 s in six and a half hours, up to 3,069 ms, three of them in the minute after a wake. An ask the
 * memory ledger wants waits while a request from the person's app or page is in flight (or just ended),
 * in the minutes after a wake, and when its predicted pause is over the 300 ms a click has; past the
 * emergency line it still asks. Clocks are fake: the wall clock and the monotonic one move only
 * when a test says so, and a fake collection "takes" the time it adds to them.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { EventEmitter } from 'node:events'
import type { Request, Response } from 'express'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { nudgeGcOnRise, nudgeGcUnderPressure, sampleMemory, GC_NUDGE_EVERY_MS, _resetMemoryLedgerForTesting } from '../../../src/core/observability/memory-ledger.js'
import {
  GC_NUDGE_EMERGENCY_GAP_MS, GC_NUDGE_EMERGENCY_MB, GC_NUDGE_PERSON_TAIL_MS, GC_NUDGE_WAKE_QUIET_MS, predictGcPauseMs,
} from '../../../src/core/observability/gc-nudge-gate.js'
import { APP_IN_FLIGHT_STALE_MS, __resetBackgroundTurnsForTest, noteAppRequest } from '../../../src/core/background-turns.js'
import { requestLogger } from '../../../src/web/middleware/request-logger.js'
import { __resetSleepLedgerForTest, noteSleepSinceLastLook } from '../../../src/lib/sleep-ledger.js'
import { _resetMemoryPressureForTest, applyPressureReading } from '../../../src/core/memory-pressure.js'
import { _resetUsageRecorderForTesting } from '../../../src/core/usage-watch/record.js'
import { closeUsageWatchStore, setUsageWatchFile } from '../../../src/core/usage-watch/store.js'
import { resetMetrics } from '../../../src/core/observability/metrics.js'
import { log } from '../../../src/logging/index.js'

/** A JS heap with plenty of garbage over the last full collection: the ledger's own rules want an ask. */
const HEAP = 10_000
/** A footprint the prior predicts well under 300 ms for (about 195 ms). */
const SMALL = 2000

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

/** A request through the real request logger; answers its finish. */
function request(url: string, headers: Record<string, string> = {}): () => void {
  const res = new EventEmitter() as unknown as Response & EventEmitter
  ;(res as unknown as { statusCode: number }).statusCode = 200
  ;(res as unknown as { headersSent: boolean }).headersSent = true
  ;(res as unknown as Record<string, unknown>).setHeader = () => res
  ;(res as unknown as Record<string, unknown>).getHeader = () => undefined
  ;(res as unknown as Record<string, unknown>).locals = {}
  const req = { method: 'GET', originalUrl: url, path: url, query: {}, headers, baseUrl: '/api/tasks', route: { path: '/' } } as unknown as Request
  requestLogger(req, res, () => {})
  return () => { res.emit('finish') }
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
    const finish = request('/api/tasks')
    // The tick and the rise probe both want one; neither asks.
    nudgeGcUnderPressure(wall, gc, SMALL, HEAP)
    expect(nudgeGcOnRise(wall, gc, 1600, HEAP)).toBe(false)
    expect(nudgeGcOnRise(wall + 2_000, gc, 1600 + 600, HEAP)).toBe(false)
    awake(20_000)
    nudgeGcUnderPressure(wall, gc, SMALL, HEAP)
    expect(gc).not.toHaveBeenCalled()
    finish()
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
    expect(sampleCounts()).toBe('asked tick=1 rise=0 emergency=0 skipped person=4 wake=0 pause=1 emergencyGap=0')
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

  it('a request whose end was lost stops holding it after APP_IN_FLIGHT_STALE_MS', () => {
    const gc = gcTaking(50)
    awake(60_000)
    noteAppRequest()
    awake(APP_IN_FLIGHT_STALE_MS - 1)
    nudgeGcUnderPressure(wall, gc, SMALL, HEAP)
    expect(gc).not.toHaveBeenCalled()
    awake(1)
    nudgeGcUnderPressure(wall, gc, SMALL, HEAP)
    expect(gc).toHaveBeenCalledTimes(1)
  })
})

describe('after a wake', () => {
  it('no ask in the first GC_NUDGE_WAKE_QUIET_MS, then the ledger asks again', () => {
    const gc = gcTaking(50)
    awake(60_000)
    sleeps(2 * 60 * 60_000)
    const wokeAt = wall
    awake(1_000)
    nudgeGcUnderPressure(wall, gc, SMALL, HEAP)
    expect(nudgeGcOnRise(wall, gc, 1600, HEAP)).toBe(false)
    expect(nudgeGcOnRise(wall + 2_000, gc, 1600 + 600, HEAP)).toBe(false)
    awake(wokeAt + GC_NUDGE_WAKE_QUIET_MS - 1 - wall)
    nudgeGcUnderPressure(wall, gc, SMALL, HEAP)
    expect(gc).not.toHaveBeenCalled()
    awake(1)
    nudgeGcUnderPressure(wall, gc, SMALL, HEAP)
    expect(gc).toHaveBeenCalledTimes(1)
    expect(sampleCounts()).toBe('asked tick=1 rise=0 emergency=0 skipped person=0 wake=3 pause=0 emergencyGap=0')
  })
})

describe('the predicted pause', () => {
  it('skips an ask predicted over 300 ms: unmeasured past 3 GB, or scaled up from a slow one measured at or under it', () => {
    awake(60_000)
    // No measurement: the prior, 100 ms per GB.
    expect(predictGcPauseMs(wall, 3500)).toBe(342)
    const gc = gcTaking(900)
    nudgeGcUnderPressure(wall, gc, 3500, HEAP)
    expect(gc).not.toHaveBeenCalled()
    // At 2 GB the prior says 195 ms: it asks, and the collection took 900 ms.
    nudgeGcUnderPressure(wall, gc, SMALL, HEAP)
    expect(gc).toHaveBeenCalledTimes(1)
    expect(predictGcPauseMs(wall, SMALL)).toBe(900)
    expect(predictGcPauseMs(wall, 2 * SMALL)).toBe(1800)
    awake(GC_NUDGE_EVERY_MS)
    nudgeGcUnderPressure(wall, gc, SMALL, HEAP)
    expect(gc).toHaveBeenCalledTimes(1)
    expect(nudgeLines.at(-1)).toMatchObject({ beforeMb: SMALL, gcMs: 900, predictedMs: 195, heapMb: HEAP })
    // A slow pause at 2 GB says nothing about 1.8 GB.
    nudgeGcUnderPressure(wall, gc, 1800, HEAP)
    expect(gc).toHaveBeenCalledTimes(2)
    expect(sampleCounts()).toBe('asked tick=2 rise=0 emergency=0 skipped person=0 wake=0 pause=2 emergencyGap=0')
  })

  it('a measured pause speaks for 6 hours', () => {
    awake(60_000)
    const gc = gcTaking(900)
    const at = wall
    nudgeGcUnderPressure(wall, gc, SMALL, HEAP)
    awake(at + 6 * 60 * 60_000 - wall)
    expect(predictGcPauseMs(wall, SMALL)).toBe(900)
    awake(1)
    expect(predictGcPauseMs(wall, SMALL)).toBe(195)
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
    // Climbing on past it inside GC_NUDGE_EMERGENCY_GAP_MS: the ledger wants one again, the gate waits.
    expect(nudgeGcOnRise(wall + 6_000, gc, GC_NUDGE_EMERGENCY_MB + 1024, HEAP)).toBe(false)
    expect(gc).toHaveBeenCalledTimes(1)
    awake(GC_NUDGE_EMERGENCY_GAP_MS)
    noteAppRequest()
    expect(nudgeGcOnRise(wall, gc, GC_NUDGE_EMERGENCY_MB + 1024, HEAP)).toBe(true)
    expect(gc).toHaveBeenCalledTimes(2)
    expect(nudgeLines.at(-1)).toMatchObject({ beforeMb: GC_NUDGE_EMERGENCY_MB, emergency: 'footprint', gcMs: 2500 })
    expect(sampleCounts()).toBe('asked tick=0 rise=0 emergency=2 skipped person=0 wake=0 pause=0 emergencyGap=1')
  })

  it('the kernel at critical asks under the footprint line too; at warn the rules hold', () => {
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
