/**
 * How a chat message in a node relates to the threads before it. Timing does not show which subject
 * a message is about, so a join by timing could take an unrelated card out of view.
 *
 * The setup: thread A holds an answered question, the task's turn-end status question may open
 * thread B for its own bookkeeping, and a chat message follows within the join window.
 *  1. The message joins no thread by its timing, whether or not B is visible to the user: it opens
 *     its own thread until the agent files it.
 *  2. A thread the node opened that the user can see (needs, answered) also starts a new conversation.
 *  3. The threads before the message (needs, answered, pending) keep their state.
 *  4. A thread the user acknowledged is never reopened by a node; the user's own Follow up reopens it.
 */
import { describe, expect, it } from 'vitest'
import {
  emptyThreads, fileMessage, setAnswers, updateThread, ThreadError, type OrgThread, type ThreadState, type ThreadsFile,
} from '../../../src/core/org/threads-model.js'

const T0 = Date.UTC(2026, 0, 5, 9, 0, 0)
const at = (s: number) => new Date(T0 + s * 1000).toISOString()

/** A first question with its answer: thread A, by default answered, the answer still unread on its card. */
function asked(state: ThreadState = 'answered'): { f: ThreadsFile; a: OrgThread } {
  let f = emptyThreads('task-1')
  const r = fileMessage(f, { text: 'What does the oven timer start, a whole new count each time?', via: 'chat', at: at(0), joinRecent: 180_000 })
  f = setAnswers(r.file, new Map([[r.message.id, { text: 'Yes: each time it rings it starts a new count.', at: at(30) }]])).file
  f = updateThread(f, r.thread.id, { title: 'What the oven timer starts', reply: 'Each time it rings it starts a new count.', state, ...(state === 'needs' ? { user_kind: 'user_own', user_kind_why: 'A design choice for the user.', options: [{ label: 'Keep one count' }, { label: 'A count each time' }] } : {}) }, 'task:task-1', at(32)).file
  return { f, a: f.threads.find((t) => t.id === r.thread.id)! }
}

/** The status question opens a thread for the task's own bookkeeping (status-threads.ts planThreadWrites opens). */
function nodeOpens(f: ThreadsFile, state: ThreadState, s: number): ThreadsFile {
  const t: OrgThread = {
    id: 'th-b00000000001', title: 'Oven timer change in progress', titled: true, state, messages: [],
    opener: { text: 'The new timer steps are being written.', at: at(s), from: 'node', by: 'task:task-1' },
    createdAt: at(s), updatedAt: at(s), by: 'task:task-1',
  }
  return { ...f, threads: [...f.threads, t] }
}

const follow = (f: ThreadsFile, s: number) =>
  fileMessage(f, { text: 'Could the oven itself ring at a set time, without a separate count?', via: 'chat', at: at(s), joinRecent: 180_000 })

describe('a follow-up in the chat and the thread it follows', () => {
  // The agent decides which thread a chat message belongs to (its reply's card lines, thread_update),
  // never the message's timing (points 1 and 3 above).
  it('a bookkeeping thread the node opened (hidden from the user): a chat message joins nothing by its timing, A keeps its card', () => {
    for (const hidden of ['working', 'pending'] as const) {
      const { f, a } = asked()
      const r = follow(nodeOpens(f, hidden, 60), 120)
      expect(r.created, hidden).toBe(true)
      expect(r.thread.id).not.toBe(a.id)
      expect(r.joined).toBeUndefined()
      expect(r.file.threads.find((t) => t.id === a.id)!.state).toBe('answered')
    }
  })

  it('a thread the node opened that the user can see still starts a new conversation', () => {
    for (const seen of ['needs', 'answered'] as const) {
      const { f, a } = asked()
      const r = follow(nodeOpens(f, seen, 60), 120)
      expect(r.created, seen).toBe(true)
      expect(r.thread.id).not.toBe(a.id)
    }
  })

  it('a thread waiting on a decision, answered or pending: a chat message right after moves none of them by its timing', () => {
    for (const state of ['needs', 'answered', 'pending'] as const) {
      const { f, a } = asked(state)
      const r = follow(nodeOpens(f, 'working', 60), 120)
      expect(r.thread.id, state).not.toBe(a.id)
      expect(r.file.threads.find((t) => t.id === a.id)!.state, state).toBe(state)
    }
  })
})

describe('a thread the user acknowledged stays closed', () => {
  it('a node may not reopen it; the user\'s own Follow up still does', () => {
    const { f, a } = asked()
    const acked = updateThread(f, a.id, { close: 'acked' }, 'human', at(60)).file
    expect(() => updateThread(acked, a.id, { reopen: true, reply: 'More on this.' }, 'task:task-1', at(120)))
      .toThrowError(ThreadError)
    try { updateThread(acked, a.id, { reopen: true }, 'task:task-1', at(120)) } catch (err) {
      expect((err as ThreadError).message).toContain('new thread')
    }
    const his = fileMessage(acked, { text: 'One more thing on this', via: 'follow-up', threadId: a.id, at: at(120) })
    expect(his.created).toBe(false)
    expect(his.thread.closed).toBeUndefined()
  })
})
