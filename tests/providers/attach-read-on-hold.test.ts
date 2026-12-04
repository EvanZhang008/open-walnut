/**
 * A read-on's slot has a longest hold (2026-12-04 review S3; providers/claude-code-session.ts
 * openCatchUp, attach-evidence.ts LEADER_READ_ON_HOLD_MS): a window whose replay never reaches its
 * last line (a host link that hangs without dropping) gives its slot back after the hold, with one
 * warn row, and stays open; four such windows no longer turn the read-on off for the process. A
 * window that ends in time leaves no timer behind. Fake timers; no wall clock.
 */
import { describe, it, expect, vi, afterEach } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-attach-read-on-hold'))

import { ClaudeCodeSession } from '../../src/providers/claude-code-session.js'
import { createReadOnBudget, LEADER_READ_ON_HOLD_MS, LEADER_READ_ON_MAX_OPEN, LEADER_READ_ON_WAIT_MS } from '../../src/providers/attach-evidence.js'
import { log } from '../../src/logging/index.js'

afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks() })

const holdRows = (warn: ReturnType<typeof vi.spyOn>) => warn.mock.calls.filter((c) => String(c[0]).includes('longest hold'))

describe('a read-on slot held past its hold comes back', () => {
  it('four windows that never reach their last line: the next read-on reads on after the hold', async () => {
    vi.useFakeTimers()
    const warn = vi.spyOn(log.session, 'warn')
    const b = createReadOnBudget()
    const stuck = Array.from({ length: LEADER_READ_ON_MAX_OPEN }, () => new ClaudeCodeSession('task-hold', 'Garden'))
    for (const s of stuck) s.openCatchUp(100, 9_000, undefined, (await b.take(8_900))!)
    expect(b.reading).toBe(LEADER_READ_ON_MAX_OPEN)
    // One more waits its time and gets none: the bound is full of hung windows.
    let fifth: (() => void) | null | undefined
    void b.take(8_900).then((r) => { fifth = r })
    await vi.advanceTimersByTimeAsync(LEADER_READ_ON_WAIT_MS + 1)
    expect(fifth).toBeNull()
    await vi.advanceTimersByTimeAsync(LEADER_READ_ON_HOLD_MS)
    expect(b.reading, 'every held slot came back').toBe(0)
    expect(holdRows(warn)).toHaveLength(LEADER_READ_ON_MAX_OPEN)
    expect(stuck.every((s) => s.lineCaughtUp(5_000)), 'the windows stay open: their lines are still marked').toBe(true)
    expect(typeof await b.take(8_900), 'the read-on goes on').toBe('function')
    // The window's own end later gives nothing back twice.
    for (const s of stuck) s.closeCatchUp()
    expect(b.reading).toBe(1)
  })

  it('a window that ends in time clears its hold: no timer left, no warn later', async () => {
    vi.useFakeTimers()
    const warn = vi.spyOn(log.session, 'warn')
    const b = createReadOnBudget()
    const before = vi.getTimerCount()
    const s = new ClaudeCodeSession('task-hold', 'Garden')
    s.openCatchUp(100, 9_000, undefined, (await b.take(8_900))!)
    expect(vi.getTimerCount()).toBe(before + 1)
    s.closeCatchUp()
    expect(vi.getTimerCount(), 'the hold is cleared with the window').toBe(before)
    expect(b.reading).toBe(0)
    await vi.advanceTimersByTimeAsync(LEADER_READ_ON_HOLD_MS * 2)
    expect(holdRows(warn)).toEqual([])
  })
})
