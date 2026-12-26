/**
 * The pause between two backfill batches (src/core/search/backfill-pacing.ts batchPauseMs). The passage
 * worker holds 1 to 2 GB through a pause, and a pause saves no work, so none may be long: on a Mac, whose
 * free memory is near zero by design, each was 15 s and kept the worker up 3.3 h longer a day (2026-12-26).
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { batchPauseMs } from '../../src/core/search/backfill-pacing.js'
import { BACKFILL_QUERY_QUIET_MS } from '../../src/lib/hybrid-search/index.js'
import { callsOf } from '../helpers/source-calls.js'

describe('the pause between two backfill batches', () => {
  it('is short on a Mac however little memory reads free, and however busy the CPU is', () => {
    for (const free of [0, 0.003, 0.02, 0.5]) for (const busy of [0, 0.4, 0.6, 0.8, 1]) {
      expect(batchPauseMs({ busy, free, cores: 12, platform: 'darwin' })).toBeLessThanOrEqual(1_500)
    }
  })

  it('grows with the CPU\'s use', () => {
    const at = (busy: number) => batchPauseMs({ busy, free: 0.5, cores: 12, platform: 'linux' })
    expect([at(0.1), at(0.5), at(0.9)]).toEqual([25, 250, 1_500])
  })

  it('still holds back where free memory means free memory', () => {
    expect(batchPauseMs({ busy: 0, free: 0.02, cores: 12, platform: 'linux' })).toBe(15_000)
  })

  it('leaves a busy machine of few cores its CPU', () => {
    expect(batchPauseMs({ busy: 0.9, free: 0.5, cores: 2, platform: 'darwin' })).toBe(10_000)
    expect(batchPauseMs({ busy: 0.6, free: 0.5, cores: 2, platform: 'darwin' })).toBe(1_500)
  })

  it('waits a query out instead of trying again at once', () => {
    expect(batchPauseMs({ busy: 0, free: 0.5, cores: 12, platform: 'darwin', forQuery: true })).toBe(BACKFILL_QUERY_QUIET_MS)
  })

  it('is the one rule: the walk reads free memory only to hand it on, after the kernel\'s own pressure stopped it', () => {
    const src = readFileSync(path.join(import.meta.dirname, '../../src/core/search/wiring.ts'), 'utf8')
    expect(src.match(/os\.freemem\(\)/g)).toHaveLength(1)
    expect(callsOf(src, 'batchPauseMs').map((c) => c.replace(/\s+/g, ' '))).toEqual([
      "batchPauseMs({ busy: cpuBusyFraction(), free: os.freemem() / os.totalmem(), cores: os.cpus().length, platform: process.platform, forQuery: last?.yielded === 'query', })",
    ])
    const pressure = src.indexOf('if (memoryPressureShedding()) return 60_000;')
    expect(pressure).toBeGreaterThan(-1)
    expect(pressure).toBeLessThan(src.indexOf('return batchPauseMs('))
  })
})
