/**
 * After a node's finished close is refused (threads_node_closes_finished, src/core/org/thread-node-close.ts),
 * the call the refusal offers (src/ops/org-threads.ts withCorrectedCall) is never one refused the same way
 * again (2026-12-10 review): for "waits on his decision" it drops close_why, which would take the same
 * refused path; for another node's thread it offers no retry, as that node closes it.
 */
import { afterEach, describe, expect, it } from 'vitest'
import * as model from '../../src/core/org/threads-model.js'
import { forgetNodeCloses, setNodeCloses } from '../../src/core/org/thread-node-close.js'
import { withCorrectedCall } from '../../src/ops/org-threads.js'

const at = (sec: number) => new Date(Date.UTC(2026, 11, 10, 9, 0, sec)).toISOString()
const by = 'task:lead' as const
const file = (extra: Partial<model.OrgThread> = {}): model.ThreadsFile => ({ version: 1, taskId: 'lead', threads: [{
  id: 'th-aaaaaa', title: 'Rosemary spot', state: 'answered', createdAt: at(0), updatedAt: at(5), by,
  messages: [{ id: 'tm-aaaaaa', at: at(0), text: 'Where should the rosemary go?', via: 'chat', answer: { text: 'A pot on the step.', at: at(5) } }],
  ...extra,
}] })

/** The refusal of `args` on `f` by `who`, and the call it offers (null when none). */
function refusalOf(f: model.ThreadsFile, args: model.ThreadPatch, who: model.ThreadWriter): { message: string; offered: Record<string, unknown> | null } {
  let err: unknown
  try { model.updateThread(f, 'th-aaaaaa', args, who, at(20)) } catch (e) { err = e }
  expect(err).toBeInstanceOf(Error)
  try { withCorrectedCall('thread_update', { id: 'th-aaaaaa', ...args }, ['id', 'close', 'close_why', 'user_words'], err) } catch (e) {
    const message = (e as Error).message
    const m = /The call that goes through: thread_update (\{.*?\})(?: |$)/.exec(message)
    return { message, offered: m ? JSON.parse(m[1]!) as Record<string, unknown> : null }
  }
  throw new Error('withCorrectedCall did not throw')
}

afterEach(() => forgetNodeCloses())

describe('the call a finished-close refusal offers is not refused the same way again', () => {
  it('waits on his decision: the offered call has no close_why, and is not that refusal again', () => {
    setNodeCloses(true)
    const needs = file({ state: 'needs', options: [{ id: 'pot', label: 'A pot' }, { id: 'bed', label: 'The bed' }] })
    const first = refusalOf(needs, { close: 'dropped', close_why: 'No longer needed.' }, by)
    expect(first.message).toContain('waits on his decision')
    expect(first.offered).not.toBeNull()
    expect(first.offered).not.toHaveProperty('close_why')
    expect(first.offered).toHaveProperty('user_words')
    const { id: _id, ...again } = first.offered!
    let second = ''
    try { model.updateThread(needs, 'th-aaaaaa', again as model.ThreadPatch, by, at(30)) } catch (e) { second = (e as Error).message }
    expect(second).not.toContain('waits on his decision')
  })

  it('another node\'s thread: no retry is offered', () => {
    setNodeCloses(true)
    const other = refusalOf(file(), { close: 'acked', close_why: 'Over.' }, 'task:other')
    expect(other.message).toContain('only that node closes it')
    expect(other.offered).toBeNull()
  })
})
