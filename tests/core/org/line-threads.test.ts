/**
 * A task's lines read as threads of its own (src/core/org/line-threads.ts), so every
 * task has threads without anyone opening them: one per line, opened and gone with it,
 * never stored, and every line state reads as a thread state.
 */
import { describe, it, expect } from 'vitest'
import { LINE_STATES, type TaskLine } from '../../../src/core/task-lines.js'
import { isLineThreadId, lineThreads } from '../../../src/core/org/line-threads.js'
import { THREAD_STATES } from '../../../src/core/org/threads-model.js'

const AT = '2099-01-01T10:40:00Z'

describe('a task\'s lines as threads', () => {
  it('a task with an ask and a watch: the ask is a thread that needs an answer, the watch is a thread kept quiet', () => {
    const lines: TaskLine[] = [
      { id: 'item:lt-1', kind: 'ask', state: 'needs', what: 'Approve the seed list', item: 'lt-1' },
      { id: 'watch:0', kind: 'watch', state: 'waiting', what: 'Oven timer watch', until: '2099-01-01T11:00:00Z' },
    ]
    const out = lineThreads({ state: 'needs', source: 'session', lines } as never, AT)
    expect(out.map((t) => [t.id, t.state, t.title])).toEqual([
      ['line:item:lt-1', 'needs', 'Approve the seed list'],
      ['line:watch:0', 'pending', 'Oven timer watch'],
    ])
    expect(out[0].opener?.ref).toBe('lt-1')
    expect(out[0].ask).toBe('Approve the seed list')
    expect(out[1].ask).toBeUndefined()
    expect(out.every((t) => isLineThreadId(t.id) && t.messages.length === 0 && !t.closed)).toBe(true)
  })

  it('every line state reads as a thread state, and no lines are no threads', () => {
    for (const state of LINE_STATES) {
      const [t] = lineThreads({ state: 'waiting', source: 'session', lines: [{ id: 'x', kind: 'wait', state, what: 'x' }] } as never, AT)
      expect(THREAD_STATES, state).toContain(t.state)
    }
    expect(lineThreads(undefined, AT)).toEqual([])
    // A status that is a stored thread's own ("Answer the thread X") is that thread: no second one.
    const own = lineThreads({ state: 'needs', source: 'thread', lines: [{ id: 'status:needs', kind: 'ask', state: 'needs', what: 'Answer the thread "Shelf labels"' }] } as never, AT)
    expect(own).toEqual([])
    expect(lineThreads({ state: 'working', source: 'session' } as never, AT)).toEqual([])
  })
})
