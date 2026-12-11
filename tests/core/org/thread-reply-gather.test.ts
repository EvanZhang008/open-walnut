/**
 * The gather window of his replies counts from his first reply of a burst
 * (src/core/org/thread-reply.ts scheduleWake), whatever wake was already waiting.
 *
 * 2026-12-11 (tests/e2e/threads-pop-up.test.ts "five quick replies to one owner are one message"):
 * after a reply went, Walnut left a re-check wake for its owner (it still had a reply claimed, not
 * yet read). His next five quick replies joined that wake, which fired just after the first of them,
 * so the first went alone and the other four as a second message. A wake no reply started is now
 * started again by the first reply that finds it; replies after that join it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-thread-reply-gather'))

import { _pendingWakes, _wakeDueAt, holdReplyWakesForTest, scheduleWake, startThreadReplies } from '../../../src/core/org/thread-reply.js'

// One owner per case: the wakes live in the module, and a cleared timer leaves its entry.
let n = 0
let OWNER = ''

beforeEach(() => {
  OWNER = `task-owner-${++n}`
  vi.useFakeTimers({ now: new Date('2026-12-11T10:00:00Z') })
  process.env.WALNUT_THREAD_REPLY_GATHER_MS = '1000'
})

afterEach(() => {
  // No wake may fire into Walnut's stores here: the rule is when it is due, not what it sends.
  vi.clearAllTimers()
  vi.useRealTimers()
  delete process.env.WALNUT_THREAD_REPLY_GATHER_MS
})

describe('the gather window of his replies', () => {
  it('a reply that finds a re-check wake waiting starts the window again from itself; the next replies join it', () => {
    const t0 = Date.now()
    scheduleWake(OWNER)
    expect(_wakeDueAt(OWNER)).toBe(t0 + 1000)
    vi.advanceTimersByTime(900)
    scheduleWake(OWNER, { reply: true })
    expect(_wakeDueAt(OWNER)).toBe(t0 + 1900)
    vi.advanceTimersByTime(300)
    scheduleWake(OWNER, { reply: true })
    scheduleWake(OWNER)
    expect(_wakeDueAt(OWNER)).toBe(t0 + 1900)
    expect(_pendingWakes()).toContain(OWNER)
  })

  it('a re-check wake never moves a reply\'s window', () => {
    const t0 = Date.now()
    scheduleWake(OWNER, { reply: true })
    vi.advanceTimersByTime(500)
    scheduleWake(OWNER)
    expect(_wakeDueAt(OWNER)).toBe(t0 + 1000)
  })

  it('a hold takes the wakes already waiting too, and its release starts one a reply asked for as a reply\'s', () => {
    scheduleWake(OWNER)
    const release = holdReplyWakesForTest()
    expect(_pendingWakes()).toEqual([])
    expect(_wakeDueAt(OWNER)).toBeUndefined()
    vi.advanceTimersByTime(5_000)
    scheduleWake(OWNER, { reply: true })
    expect(_pendingWakes()).toEqual([])
    const at = Date.now()
    release()
    expect(_pendingWakes()).toContain(OWNER)
    expect(_wakeDueAt(OWNER)).toBe(at + 1000)
  })

  it('a release starts a held re-check as a re-check: the next reply still starts its window from itself', () => {
    scheduleWake(OWNER)
    const release = holdReplyWakesForTest()
    release()
    const t0 = Date.now()
    expect(_wakeDueAt(OWNER)).toBe(t0 + 1000)
    vi.advanceTimersByTime(600)
    scheduleWake(OWNER, { reply: true })
    expect(_wakeDueAt(OWNER)).toBe(t0 + 1600)
  })

  it('a stop ends a hold: wakes after it are scheduled, and the old release starts nothing', () => {
    // A test that threw before its release left the hold on, and every wake after it was swallowed.
    const replies = startThreadReplies({ firstMs: 3_600_000 })
    const release = holdReplyWakesForTest()
    scheduleWake(OWNER, { reply: true })
    replies.stop()
    expect(_pendingWakes()).not.toContain(OWNER)
    scheduleWake(OWNER)
    expect(_pendingWakes()).toContain(OWNER)
    const due = _wakeDueAt(OWNER)
    vi.advanceTimersByTime(300)
    release()
    expect(_wakeDueAt(OWNER)).toBe(due)
  })
})
