/**
 * A task's Needs you that is its own thread's (source thread) names that thread and says what it
 * asks in the thread's own words, never a pointer to it (2026-11-30: a list of what needed the user
 * read 'Answer the thread "<title>"' and nothing else). threadCounts carries the first waiting
 * thread's id and words; deriveUserStatus says them; askThreadOf hands every surface the thread to
 * draw. The surfaces are held by tests/web/thread-ask-surfaces-guard.test.ts.
 */
import { describe, expect, it } from 'vitest'
import { askThreadOf, deriveUserStatus, needsLineOf, type UserStatusInput } from '../../src/core/user-status.js'
import { threadCounts } from '../../src/core/org/thread-groups.js'
import type { ViewThread } from '../../src/core/org/thread-view.js'

const NOW = Date.parse('2026-11-30T12:00:00.000Z')
const ago = (min: number) => new Date(NOW - min * 60_000).toISOString()

type T = ViewThread & { id: string; title: string; state: string; updatedAt: string }
const thread = (id: string, over: Partial<T> = {}): T => ({
  id, title: `Thread ${id}`, state: 'needs', updatedAt: ago(10), needsAt: ago(10), by: 'task:node',
  messages: [{ id: `${id}-m`, at: ago(30), text: 'Which beds get the new compost?' }], ...over,
} as T)

const base: Partial<UserStatusInput> = { hasSession: true, phaseChangedAt: ago(60), phase: 'IN_PROGRESS', processStatus: 'idle' }

describe('threadCounts names the first thread that waits on him, with its own words', () => {
  it('its ask, else its summary\'s first sentence, never its title; the newest one first', () => {
    const older = thread('th-1', { title: 'Compost beds', ask: 'Pick the beds for the compost', needsAt: ago(50) })
    const newer = thread('th-2', { title: 'Seed order', reply: 'Decision: Order the tomato seeds this week or wait for the sale? The sale starts Friday.', needsAt: ago(5) })
    const c = threadCounts([older, newer], NOW)
    expect(c).toMatchObject({ needs: 2, id: 'th-2', title: 'Seed order' })
    expect(c.ask).toBe('Order the tomato seeds this week or wait for the sale?')
    expect(threadCounts([older], NOW).ask).toBe('Pick the beds for the compost')
    // A thread with no ask and no summary says nothing beyond its title: no words are made up.
    expect(threadCounts([thread('th-3', { title: 'Hedge trim' })], NOW).ask).toBeUndefined()
  })

  it('carries no words when nothing waits on him (a result to read, a watched one)', () => {
    const read = thread('th-4', { state: 'answered', ask: 'Is the fence done?', messages: [{ id: 'm', at: ago(20), text: 'Is the fence done?', answer: { text: 'Yes.', at: ago(10) } }] })
    const c = threadCounts([read], NOW)
    expect(c.needs).toBe(0)
    expect(c.ask).toBeUndefined()
  })
})

describe('a task\'s Needs you that is its thread\'s', () => {
  const counts = (over: object = {}) => ({ shown: 3, needs: 3, title: 'Seed order', id: 'th-2', ask: 'Order the tomato seeds this week or wait for the sale?', ...over })

  it('says what the thread asks and names the thread, with how many more wait', () => {
    const s = deriveUserStatus({ ...base, threads: counts() }, NOW)
    expect(s).toMatchObject({ state: 'needs', source: 'thread', ask: 'Order the tomato seeds this week or wait for the sale?' })
    expect(s.ask).not.toMatch(/Answer the thread/)
    expect(askThreadOf(s)).toEqual({ id: 'th-2', title: 'Seed order', ask: 'Order the tomato seeds this week or wait for the sale?', more: 2 })
    // Every one-line surface reads the same words (needsLineOf).
    expect(needsLineOf(s)?.text).toBe('Order the tomato seeds this week or wait for the sale?')
  })

  it('a thread with no words of its own is said by its title, never as a pointer', () => {
    const s = deriveUserStatus({ ...base, threads: counts({ ask: undefined, needs: 1 }) }, NOW)
    expect(s.ask).toBe('Seed order')
    expect(askThreadOf(s)).toMatchObject({ id: 'th-2', more: 0 })
  })

  it('names no thread for any other status, for a lead, or for a status that names none (an older row)', () => {
    expect(askThreadOf({ state: 'needs', source: 'session', ask: 'Approve the plan?', threads: counts() } as never)).toBeNull()
    expect(askThreadOf(deriveUserStatus({ ...base, isLead: true, threads: counts() }, NOW))).toBeNull()
    expect(askThreadOf({ state: 'needs', source: 'thread', ask: 'Answer the thread "Seed order"' } as never)).toBeNull()
    expect(askThreadOf(undefined)).toBeNull()
  })
})
