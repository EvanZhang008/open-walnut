/**
 * A request's recorded time is its time awake, never the Mac's sleep inside it.
 *
 * 2026-12-12 01:36:25Z a history read began a few seconds before the Mac slept and was answered at
 * the wake: the request log said `→ 200 (334776ms)`, of which 330,556 ms were sleep (the page saw
 * 4,287 ms). Real use already took the sleep out of a slow GET; the log line, the http.request
 * histogram and every non-GET did not. Each of them reads the awake time now, the line names the
 * sleep (`sleptMs`), and real use is handed the sleep the logger measured, so its own measure (with
 * its margin past the wake) never takes it out a second time.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Request, Response } from 'express'
import { EventEmitter } from 'node:events'

import { requestLogger, setRouteRecoveryPublisher } from '../../src/web/middleware/request-logger.js'
import { log } from '../../src/logging/index.js'
import { resetMetrics, snapshot } from '../../src/core/observability/metrics.js'
import { __resetSleepLedgerForTest, noteSleepSinceLastLook } from '../../src/lib/sleep-ledger.js'
import { _resetUsageRecorderForTesting, flushUsage } from '../../src/core/usage-watch/record.js'
import { closeUsageWatchStore, readHours, setUsageWatchFile } from '../../src/core/usage-watch/store.js'

const T0 = Date.parse('2026-12-12T01:36:25Z')
let wall = T0
let mono = 0
let dir: string
let lines: Array<{ message: string; meta?: Record<string, unknown> }> = []

/** The Mac sleeps: its wall clock moves on, its monotonic clock does not. Nothing looks until later. */
function macSleeps(ms: number): void {
  wall += ms
}

/** Time passes awake: both clocks move, and the event-loop probe looks. */
function awake(ms: number): void {
  wall += ms
  mono += ms
  noteSleepSinceLastLook()
}

function start(method: string, url: string, route: { baseUrl: string; path: string }) {
  const res = new EventEmitter() as unknown as Response & EventEmitter
  ;(res as unknown as { statusCode: number }).statusCode = 200
  ;(res as unknown as { headersSent: boolean }).headersSent = true
  ;(res as unknown as Record<string, unknown>).setHeader = () => res
  ;(res as unknown as Record<string, unknown>).getHeader = () => undefined
  ;(res as unknown as Record<string, unknown>).locals = {}
  const req = {
    method, originalUrl: url, path: url.split('?')[0], query: {}, headers: {},
    baseUrl: route.baseUrl, route: { path: route.path },
  } as unknown as Request
  requestLogger(req, res, () => {})
  return () => res.emit('finish')
}

const HISTORY = { baseUrl: '/api/sessions', path: '/:sessionId/history' }

function msOf(line: { message: string }): number {
  return Number(/\((\d+)ms\)$/.exec(line.message)?.[1])
}

beforeEach(() => {
  wall = T0
  mono = 0
  lines = []
  __resetSleepLedgerForTest({ now: () => wall, monoNow: () => mono })
  vi.spyOn(Date, 'now').mockImplementation(() => wall)
  vi.spyOn(log.web, 'info').mockImplementation((message, meta) => { lines.push({ message: String(message), meta: meta as Record<string, unknown> }) })
  vi.spyOn(log.web, 'warn').mockImplementation(() => {})
  resetMetrics()
  setRouteRecoveryPublisher(null)
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'req-slept-'))
  setUsageWatchFile(path.join(dir, 'usage-watch.sqlite'))
  _resetUsageRecorderForTesting(true)
})

afterEach(() => {
  vi.restoreAllMocks()
  closeUsageWatchStore()
  setUsageWatchFile(null)
  _resetUsageRecorderForTesting(false)
  __resetSleepLedgerForTest(null)
  fs.rmSync(dir, { recursive: true, force: true })
})

function usageMax(name: string): { calls: number; msMax: number; msSum: number } {
  flushUsage(wall + 60_000)
  const rows = readHours(0).filter((r) => r.kind === 'http' && r.name === name)
  return {
    calls: rows.reduce((n, r) => n + r.agg.calls, 0),
    msMax: Math.max(...rows.map((r) => r.agg.msMax)),
    msSum: rows.reduce((n, r) => n + r.agg.msSum, 0),
  }
}

describe('a request the Mac slept through', () => {
  it('logs, measures and counts its awake time, and the line names the sleep', () => {
    const finish = start('GET', '/api/sessions/s1/history?tail=13', HISTORY)
    awake(3_000)
    macSleeps(330_556)
    // The wake: the probe looks one second in, the answer goes out 1.2 s in.
    awake(1_000)
    awake(220)
    finish()

    expect(lines).toHaveLength(1)
    expect(msOf(lines[0])).toBe(4_220)
    expect(lines[0].meta?.sleptMs).toBe(330_556)
    const hist = snapshot().series.find((s) => s.name === 'http.request')
    expect(hist?.max).toBe(4_220)
    // Real use is handed the sleep the logger measured: the awake time, taken out once.
    expect(usageMax('GET /api/sessions/:sessionId/history')).toEqual({ calls: 1, msMax: 4_220, msSum: 4_220 })
  })

  it('a write spanning a sleep counts its awake time too (real use only took sleep out of slow reads)', () => {
    const finish = start('POST', '/api/sessions/s1/messages', { baseUrl: '/api/sessions', path: '/:sessionId/messages' })
    awake(500)
    macSleeps(600_000)
    awake(700)
    finish()
    expect(msOf(lines[0])).toBe(1_200)
    expect(usageMax('POST /api/sessions/:sessionId/messages').msMax).toBe(1_200)
  })

  it('a sleep that ended before the request began is not its own, though no probe had looked yet', () => {
    awake(1_000)
    macSleeps(400_000)
    // Woken, and the request arrives before the event-loop probe looked.
    const finish = start('GET', '/api/sessions/s1/history', HISTORY)
    awake(6_000)
    finish()
    expect(msOf(lines[0])).toBe(6_000)
    expect(lines[0].meta?.sleptMs).toBeUndefined()
    expect(usageMax('GET /api/sessions/:sessionId/history').msMax).toBe(6_000)
  })

  it('a request awake throughout reads exactly as before', () => {
    const finish = start('GET', '/api/sessions/s1/history', HISTORY)
    awake(1_629)
    finish()
    expect(msOf(lines[0])).toBe(1_629)
    expect(lines[0].meta?.sleptMs).toBeUndefined()
  })
})
