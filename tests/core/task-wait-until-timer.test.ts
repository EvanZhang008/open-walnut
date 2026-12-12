/**
 * The wait_until timer (src/core/task-wait-until.ts) is armed again after every sweep, a failed one too.
 *
 * sweepWaitUntil arms the timer only at its end, so a sweep that threw on one task (its hand-back's write
 * failed) left no timer for every other tracked deadline until the next task event.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-wait-until-timer'))

const NOW = Date.parse('2026-12-12T08:00:00.000Z')
const due = { id: 'task-due', title: 'Due', phase: 'WAITING', wait_until: new Date(NOW - 60_000).toISOString() }
const later = { id: 'task-later', title: 'Later', phase: 'WAITING', wait_until: new Date(NOW + 3_600_000).toISOString() }

vi.mock('../../src/core/task-manager.js', () => ({
  listTasks: async () => [due, later],
  getTask: async (id: string) => (id === due.id ? due : later),
  updateTaskRaw: async () => { throw new Error('disk full') },
}))
vi.mock('../../src/core/session-tracker.js', () => ({ getSessionsForTask: async () => [] }))
vi.mock('../../src/core/snooze-read.js', () => ({ readSnoozedUntil: async () => null }))

import { startWaitUntilWatch, stopWaitUntilWatch, trackedWaitUntil, waitUntilArmed } from '../../src/core/task-wait-until.js'
import { log } from '../../src/logging/index.js'

describe('the wait_until timer', () => {
  beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(NOW) })
  afterEach(() => { stopWaitUntilWatch(); vi.useRealTimers(); vi.restoreAllMocks() })

  it('is armed again after a sweep that failed, for the deadlines still tracked', async () => {
    const warn = vi.spyOn(log.task, 'warn')
    startWaitUntilWatch({ ephemeral: false })
    await vi.waitFor(() => expect(waitUntilArmed()).toBe(true))
    // The due task's sweep: its hand-back's write throws, so the sweep ends in an error.
    await vi.advanceTimersByTimeAsync(1_500)
    await vi.waitFor(() => expect(warn.mock.calls.some((c) => c[0] === 'wait_until sweep failed')).toBe(true))
    expect(trackedWaitUntil().has(due.id)).toBe(false)
    expect(trackedWaitUntil().has(later.id)).toBe(true)
    expect(waitUntilArmed(), 'the later task\'s deadline has a timer').toBe(true)
  })
})
