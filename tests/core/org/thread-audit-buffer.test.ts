/**
 * New threads gather, then the node's check runs (src/core/org/thread-audit-buffer.ts): at 5 new
 * threads, or 30 minutes after the first, whichever comes first, and not before; a pass of the node
 * empties its buffer. And a check's note with only repeats goes into the node's session at most once
 * in 30 minutes, an unasked decision always (thread-audit-tell.ts mayWake).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const runs: Array<{ id: string; buffered?: boolean }> = []
vi.mock('../../../src/core/org/thread-audit.js', () => ({
  runThreadAuditSoon: async (id: string, _now: number, opts: { buffered?: boolean } = {}) => { runs.push({ id, ...opts }); return null },
}))

import { BUFFER_COUNT, BUFFER_WAIT_MS, bufferDue, bufferLimits, bufferPassed, buffersNow, clearBuffers, noteOpened } from '../../../src/core/org/thread-audit-buffer.js'
import { WAKE_GAP_MS, mayWake, wakeGapMs } from '../../../src/core/org/thread-audit-tell.js'
import type { AuditFinding } from '../../../src/core/org/thread-audit-rules.js'

const T0 = Date.parse('2026-11-29T12:00:00Z')
const MIN = 60_000

beforeEach(() => { runs.length = 0; clearBuffers(); vi.useFakeTimers() })
afterEach(() => { clearBuffers(); vi.useRealTimers(); delete process.env.WALNUT_THREAD_BUFFER_COUNT; delete process.env.WALNUT_THREAD_BUFFER_MS })

describe('the buffer rule', () => {
  it('reads at 5, or 30 minutes after the first, and waits otherwise (pure)', () => {
    expect(BUFFER_COUNT).toBe(5)
    expect(BUFFER_WAIT_MS).toBe(30 * MIN)
    expect(bufferDue(5, T0, T0)).toBe(0)
    expect(bufferDue(1, T0, T0 + 30 * MIN)).toBe(0)
    expect(bufferDue(4, T0, T0 + 10 * MIN)).toBe(20 * MIN)
  })

  it('the two numbers take an override for tests', () => {
    process.env.WALNUT_THREAD_BUFFER_COUNT = '2'
    process.env.WALNUT_THREAD_BUFFER_MS = '1000'
    expect(bufferLimits()).toEqual({ count: 2, waitMs: 1000 })
    process.env.WALNUT_THREAD_BUFFER_COUNT = 'nonsense'
    expect(bufferLimits().count).toBe(BUFFER_COUNT)
  })

  it('the fifth new thread runs the node\'s pass at once, once', async () => {
    for (let i = 0; i < 4; i++) noteOpened('node-a', 1, T0 + i * MIN)
    expect(runs).toEqual([])
    expect(buffersNow()).toEqual({ 'node-a': 4 })
    noteOpened('node-a', 1, T0 + 5 * MIN)
    await vi.waitFor(() => expect(runs).toEqual([{ id: 'node-a', buffered: true }]))
    expect(buffersNow()).toEqual({})
    // Its 30-minute timer went with it.
    await vi.advanceTimersByTimeAsync(31 * MIN)
    expect(runs).toHaveLength(1)
  })

  it('one new thread runs it 30 minutes after it came, not before', async () => {
    noteOpened('node-b', 1, Date.now())
    await vi.advanceTimersByTimeAsync(29 * MIN)
    expect(runs).toEqual([])
    await vi.advanceTimersByTimeAsync(1 * MIN + 10)
    expect(runs).toEqual([{ id: 'node-b', buffered: true }])
  })

  it('a pass of the node in between empties it: nothing runs for those', async () => {
    noteOpened('node-c', 3, Date.now())
    bufferPassed('node-c')
    await vi.advanceTimersByTimeAsync(31 * MIN)
    expect(runs).toEqual([])
    // Each node has its own.
    noteOpened('node-d', 4, Date.now())
    noteOpened('node-e', 4, Date.now())
    expect(buffersNow()).toEqual({ 'node-d': 4, 'node-e': 4 })
  })
})

describe('the check sends a note with only repeats at most once in 30 minutes', () => {
  const f = (kind: AuditFinding['kind']) => ({ kind }) as AuditFinding
  it('an unasked decision always goes in; repeats once a gap; stale or thin never', () => {
    expect(WAKE_GAP_MS).toBe(30 * MIN)
    expect(wakeGapMs()).toBe(WAKE_GAP_MS)
    expect(mayWake([f('repeat')], undefined, T0)).toBe(true)
    expect(mayWake([f('unasked'), f('thin')], undefined, T0)).toBe(true)
    expect(mayWake([f('stale'), f('thin')], undefined, T0)).toBe(false)
    expect(mayWake([f('repeat')], new Date(T0 - 29 * MIN).toISOString(), T0)).toBe(false)
    expect(mayWake([f('repeat')], new Date(T0 - 30 * MIN).toISOString(), T0)).toBe(true)
    // The gap is for repeats only: an unasked decision goes in right after another note.
    expect(mayWake([f('unasked')], new Date(T0 - 1 * MIN).toISOString(), T0)).toBe(true)
    expect(mayWake([f('repeat'), f('unasked')], new Date(T0 - 1 * MIN).toISOString(), T0)).toBe(true)
  })
})
