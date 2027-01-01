/**
 * A task's Needs you that is its own thread's (source thread) names that thread and says what it
 * asks in the thread's own words, never a pointer to it: a line like 'Answer the thread "<title>"'
 * does not say what is being asked. threadCounts carries the first waiting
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

// A card that holds the task's own question (heldAsk) is not counted in `needs`, for the status asks it. Once a later turn leaves the
// status asking nothing (its report is older than the turn), the question still waits there, so the task still reads Needs you for it.
describe('a card holding the task\'s own question it asks no more', () => {
  const held = (over: Partial<T> = {}) => thread('th-9', { title: 'Tulip bed', ask: 'Which bed gets the tulips?', options: [{ label: 'North' }, { label: 'South' }], heldAsk: { id: 'ask-000000000009', ask: 'Which bed gets the tulips?' }, ...over } as never)

  it('counts in no `needs`, and is named as the one held', () => {
    expect(threadCounts([held()], NOW)).toMatchObject({ needs: 0, held: { id: 'th-9', title: 'Tulip bed', ask: 'Which bed gets the tulips?' } })
    // Another waiting on him is the one named: the held card names nothing then.
    expect(threadCounts([held(), thread('th-1', { ask: 'Pick the beds for the compost' })], NOW).held).toBeUndefined()
  })

  it('is the task\'s Needs you once its turn ended with nothing asked, and names that card', () => {
    const threads = threadCounts([held()], NOW)
    const s = deriveUserStatus({ ...base, phase: 'NEED_ACTION', threads }, NOW)
    expect(s).toMatchObject({ state: 'needs', source: 'thread', ask: 'Which bed gets the tulips?' })
    expect(askThreadOf(s)).toMatchObject({ id: 'th-9', more: 0 })
    // While a turn runs it is Working, and a lead keeps its counts.
    expect(deriveUserStatus({ ...base, processStatus: 'running', threads }, NOW).state).toBe('working')
    expect(deriveUserStatus({ ...base, isLead: true, phase: 'NEED_ACTION', threads }, NOW).source).not.toBe('thread')
  })
})

