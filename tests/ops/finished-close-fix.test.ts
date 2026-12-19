/**
 * After a node's finished close is refused (threads_node_closes_finished, src/core/org/thread-node-close.ts),
 * the call the refusal offers (src/ops/thread-corrected-call.ts withCorrectedCall) is never one refused the same way
 * again (2026-12-10 review): for "waits on his decision" it drops close_why, which would take the same
 * refused path. Another node's close meets the same rules (any task writes any thread). Every row of that
 * table is walked in tests/ops/corrected-call-guard.test.ts; here the refusals are the model's own.
 */
import { afterEach, describe, expect, it } from 'vitest'
import * as model from '../../src/core/org/threads-model.js'
import { FINISHED_DOOR, forgetNodeCloses, setNodeCloses } from '../../src/core/org/thread-node-close.js'
import { withCorrectedCall } from '../../src/ops/thread-corrected-call.js'

const at = (sec: number) => new Date(Date.UTC(2026, 11, 10, 9, 0, sec)).toISOString()
const by = 'task:lead' as const
const file = (extra: Partial<model.OrgThread> = {}): model.ThreadsFile => ({ version: 1, taskId: 'lead', threads: [{
  id: 'th-aaaaaa', title: 'Rosemary spot', state: 'answered', createdAt: at(0), updatedAt: at(5), by, latest: 'Rosemary spot: a pot on the step.',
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

  it('close_why on a thread that is closed already: no refusal and no second close, the thread keeps the close it has', () => {
    // 2026-12-17: a node's finished close of a thread it had dropped an hour before (a closed thread
    // still reads its last state, answered) went down the reaction path, was refused not_reacted, and
    // the refusal offered the very call it had sent.
    setNodeCloses(true)
    const was = { how: 'dropped' as const, at: at(10), by, told: true }
    for (const closed of [file({ closed: was }), file({ closed: { ...was, how: 'acked' as const } }), file({ closed: { ...was, by: 'agent' as const } })]) {
      const sent = { close: 'acked' as const, close_why: 'The rosemary is potted.' }
      const r = model.updateThread(closed, 'th-aaaaaa', sent, by, at(20))
      // Nothing written: the same file, the close as it was, no clock moved.
      expect(r.file).toBe(closed)
      expect(r.thread.closed).toEqual(closed.threads[0]!.closed)
      expect(r.thread.updatedAt).toBe(at(5))
      // With more in the same call, the rest is written and the close stays the one it had.
      const more = model.updateThread(closed, 'th-aaaaaa', { ...sent, title: 'Rosemary pot' }, by, at(20))
      expect(more.thread.title).toBe('Rosemary pot')
      expect(more.thread.closed).toEqual(closed.threads[0]!.closed)
    }
    // A person's own close, and a node's close without close_why, keep their rules: the reaction path.
    const dropped = file({ closed: was })
    expect(() => model.updateThread(dropped, 'th-aaaaaa', { close: 'acked' }, by, at(20))).toThrow(/Not closed/)
  })

  it('with the finished door off, close_why on a closed thread is still held to his reaction, and the hint never offers the call that was sent', () => {
    setNodeCloses(false)
    const closed = file({ closed: { how: 'dropped', at: at(10), by: 'agent', told: true } })
    const sent = { close: 'acked' as const, close_why: 'The rosemary is potted.' }
    const first = refusalOf(closed, sent, by)
    expect(first.message).toContain('Not closed')
    expect(first.message).not.toContain(FINISHED_DOOR)
    const { id: _id, ...offered } = first.offered ?? { id: '' }
    expect(offered).not.toEqual(sent)
  })

  it('his words quoted that are not in the thread: the same quote is not offered again', () => {
    const sent = { close: 'acked' as const, user_words: 'please close the rosemary thread' }
    const r = refusalOf(file(), sent, by)
    expect(r.message).toContain('The user_words you quoted are not in a message of his')
    expect(r.offered).toBeNull()
    expect(r.message).not.toContain('The call that goes through')
    // Without them, his words are what the refusal offers, as before.
    expect(refusalOf(file(), { close: 'acked' }, by).offered).toHaveProperty('user_words')
  })

  it('another node\'s thread: its finished close goes through as the holder\'s would', () => {
    setNodeCloses(true)
    expect(model.updateThread(file(), 'th-aaaaaa', { close: 'acked', close_why: 'Over.' }, 'task:other', at(20)).thread.closed?.why).toBe('Over.')
  })
})
