/**
 * The first usage pass after a server start (usage/collection.ts scheduleFirstUsagePass).
 * 2026-12-16 to 12-19: at 2 minutes the local host's scan ran in the server's own process on top
 * of the start's other work, and the Mac's footprint peaks of 3.5 to 5.8 GB at 124 to 155 s after a
 * start fell inside it. A machine that already holds usage records now waits 10 minutes; a fresh
 * install (no record yet) still reads at 2 minutes, so its Usage & Costs page is not empty for 10.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'
vi.mock('../../../src/constants.js', () => createMockConstants('usage-first-pass'))
import {
  scheduleFirstUsagePass, USAGE_FIRST_PASS_AFTER_START_MS, USAGE_FIRST_PASS_FRESH_MS,
} from '../../../src/core/usage/collection.js'

const root = path.resolve(import.meta.dirname, '../../..')
const read = (rel: string) => fs.readFileSync(path.join(root, rel), 'utf8')

describe('the first usage pass after a start', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })

  it('waits at least 10 minutes on a machine that already has usage records', () => {
    expect(USAGE_FIRST_PASS_AFTER_START_MS).toBeGreaterThanOrEqual(10 * 60_000)
    const kick = vi.fn()
    const stale = vi.fn(() => true)
    scheduleFirstUsagePass(kick, { hasRecord: () => true, stale })
    vi.advanceTimersByTime(USAGE_FIRST_PASS_AFTER_START_MS - 1)
    expect(kick).not.toHaveBeenCalled()
    expect(stale).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(kick).toHaveBeenCalledTimes(1)
  })

  it('skips the pass at 10 minutes when the records are not stale', () => {
    const kick = vi.fn()
    scheduleFirstUsagePass(kick, { hasRecord: () => true, stale: () => false })
    vi.advanceTimersByTime(60 * 60_000)
    expect(kick).not.toHaveBeenCalled()
  })

  it('reads at 2 minutes on a fresh install with no usage record yet', () => {
    expect(USAGE_FIRST_PASS_FRESH_MS).toBeLessThanOrEqual(2 * 60_000)
    const kick = vi.fn()
    scheduleFirstUsagePass(kick, { hasRecord: () => false, stale: () => true })
    vi.advanceTimersByTime(USAGE_FIRST_PASS_FRESH_MS - 1)
    expect(kick).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(kick).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(60 * 60_000)
    expect(kick).toHaveBeenCalledTimes(1)
  })

  it('takes an empty usage store for a fresh install by default', () => {
    const kick = vi.fn()
    scheduleFirstUsagePass(kick)
    vi.advanceTimersByTime(USAGE_FIRST_PASS_FRESH_MS)
    expect(kick).toHaveBeenCalledTimes(1)
  })

  it('a cancel before the first mark stops it', () => {
    const kick = vi.fn()
    const cancel = scheduleFirstUsagePass(kick, { hasRecord: () => false, stale: () => true })
    cancel()
    vi.advanceTimersByTime(60 * 60_000)
    expect(kick).not.toHaveBeenCalled()
  })

  it('is what server.ts schedules after the usage-collect schedule', () => {
    const server = read('src/web/server.ts')
    const at = server.indexOf("runPeriodic('usage-collect'")
    expect(at).toBeGreaterThan(-1)
    // The usage-collect block, up to its wiring-failure warning.
    const end = server.indexOf('usage collection wiring failed', at)
    expect(end).toBeGreaterThan(at)
    const wiring = server.slice(at, end)
    expect(wiring).toMatch(/scheduleFirstUsagePass\(\(\) => handle\.kick\(\)\)/)
    expect(wiring, 'no second boot kick with its own delay').not.toMatch(/setTimeout\(/)
  })
})
