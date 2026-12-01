/**
 * The three Threads modes of the + menu's Threads row (experiment threads_modes; 2026-11-30, the
 * user: "off ... on hybrid ... thread only mode"): the web reads Threads only by the server's own
 * rule (src/core/org/keeps-threads.ts threadsOnlyFor), and the bottom box of Threads only sends a
 * short remark to the one decision card waiting on him and files the rest by subject (threads-only-sends.ts).
 */
import { describe, it, expect, vi } from 'vitest'
vi.mock('@/api/client', () => ({ apiPatch: vi.fn() }))
import { keepsThreads, threadsOnlyFor } from '../../src/core/org/keeps-threads.js'
import { threadsModeOf } from '../../web/src/components/sessions/session-threads-model.js'
import { filedUnder, isShortRemark, onlySendTarget, type OnlySend } from '../../web/src/components/sessions/threads-only-sends.js'

describe('threads mode', () => {
  it('the web and the server agree on Threads only, for every switch and experiment value', () => {
    for (const org_role of [undefined, 'router', 'main', 'lead'] as const) for (const threads_on of [undefined, true, false] as const)
      for (const threads_only of [undefined, true, false] as const) for (const every of [false, true]) for (const modes of [false, true]) {
        const task = { org_role, threads_on, threads_only } as never
        const label = JSON.stringify({ org_role, threads_on, threads_only, every, modes })
        expect(threadsModeOf(task, every, modes) === 'only', label).toBe(threadsOnlyFor(task, modes, every))
        expect(threadsModeOf(task, every, modes) === 'off', label).toBe(!keepsThreads(task, every, modes))
      }
  })

  it('reads off, on and only; with the experiment off, Threads only reads as On', () => {
    expect(threadsModeOf({ threads_on: false } as never, false, true)).toBe('off')
    expect(threadsModeOf({ threads_on: true } as never, false, true)).toBe('on')
    expect(threadsModeOf({ threads_on: true, threads_only: true } as never, false, true)).toBe('only')
    expect(threadsModeOf({ threads_on: true, threads_only: true } as never, false, false)).toBe('on')
    // Threads only without Threads is off: off always wins.
    expect(threadsModeOf({ threads_on: false, threads_only: true } as never, false, true)).toBe('off')
  })

  it('Main and a lead read On by default, and Off or Only once he set it, only under the experiment', () => {
    expect(threadsModeOf({ org_role: 'main' } as never, false, true)).toBe('on')
    expect(threadsModeOf({ org_role: 'lead', threads_on: false } as never, false, true)).toBe('off')
    expect(threadsModeOf({ org_role: 'lead', threads_on: false } as never, false, false)).toBe('on')
    expect(threadsModeOf({ org_role: 'main', threads_on: true, threads_only: true } as never, false, true)).toBe('only')
  })
})

describe('the bottom box of Threads only', () => {
  it('a short remark answers the one card only while it waits on his decision', () => {
    expect(isShortRemark('ok thanks')).toBe(true)
    expect(isShortRemark('好的，就这么办')).toBe(true)
    expect(isShortRemark('ok?')).toBe(false)
    // Chinese has no spaces: a new ask of a few characters is no remark (review 2026-11-30).
    expect(isShortRemark('\u628a\u90e8\u7f72\u811a\u672c\u6539\u6210\u5148\u8dd1\u6d4b\u8bd5')).toBe(false)
    expect(isShortRemark('Deploy the fix now')).toBe(false)
    expect(isShortRemark('/compact')).toBe(false)
    expect(isShortRemark('OK, thanks!')).toBe(true)
    expect(isShortRemark('Book a rental car with a child seat for the whole week')).toBe(false)
    expect(onlySendTarget('ok', { id: 'th-a', needs: true })).toBe('th-a')
    expect(onlySendTarget('ok', { id: 'th-a', needs: false })).toBeNull()
    expect(onlySendTarget('Is the hotel refundable?', { id: 'th-a', needs: true })).toBeNull()
    expect(onlySendTarget('ok', null)).toBeNull()
  })

  it('finds the thread a send was filed under by its words, not an older same message', () => {
    const at = Date.parse('2026-11-30T10:00:00Z')
    const send: OnlySend = { id: 1, sessionId: 's', text: 'Is the hotel  refundable?', at, from: null, known: new Set() }
    const old = { id: 'th-old', messages: [{ text: 'Is the hotel refundable?', at: '2026-11-29T10:00:00Z' }] }
    const now = { id: 'th-now', messages: [{ text: 'Is the hotel refundable?', at: '2026-11-30T10:00:01Z' }] }
    expect(filedUnder(send, [old])).toBeNull()
    expect(filedUnder(send, [old, now])?.id).toBe('th-now')
    expect(filedUnder({ ...send, threadId: 'th-old' }, [old, now])?.id).toBe('th-old')
  })
})
