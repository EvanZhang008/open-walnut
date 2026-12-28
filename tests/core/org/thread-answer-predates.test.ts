/**
 * A reply older than his message is never filed as its answer (experiment threads_one_matter_open,
 * src/core/org/thread-answer-write.ts answerPredates). Invented garden data.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { branchFor } from '../../../src/core/org/thread-layers.js'
import { fileAnswer, setAnswers } from '../../../src/core/org/thread-answer-write.js'
import { setOneMatterOpen } from '../../../src/core/org/thread-one-object-switch.js'
import type { OrgThread, ThreadMessage } from '../../../src/core/org/threads-model.js'

const thread = (id: string, over: Partial<OrgThread> & { ref?: string; text?: string } = {}): OrgThread => {
  const { ref, text, ...rest } = over
  return {
    id, title: `Thread ${id}`, state: 'working', messages: [], createdAt: '2026-12-08T10:00:00.000Z', updatedAt: '2026-12-08T10:00:00.000Z', by: 'task:aaaaaaaa-1111-4222-8333-555555555555',
    ...(ref || text ? { opener: { text: text ?? '', at: '2026-12-08T10:00:00.000Z', from: 'trigger', by: 'task:aaaaaaaa-1111-4222-8333-555555555555', ...(ref ? { ref } : {}) } } : {}),
    ...rest,
  } as OrgThread
}

describe('an agent\'s sub-thread and an answer older than his question', () => {
  afterEach(() => setOneMatterOpen(false))
  const AGENT = 'task:aaaaaaaa-1111-4222-8333-555555555555' as const
  const review = thread('th-aaaaaaaa0001', { title: 'Review of the trellis change', text: 'Opened for https://code.example.org/garden/pull/42' })
  const comments = thread('th-aaaaaaaa0005', { title: 'Comments on https://code.example.org/garden/pull/42' })
  const seeds = thread('th-aaaaaaaa0006', { title: 'Seed order' })
  const file = { threads: [review, comments, seeds] }
  const at = '2026-12-08T12:00:00.000Z'

  it('an agent hangs a thread under another about the same object as under any other (2026-12-26)', () => {
    setOneMatterOpen(true)
    for (const t of [comments, seeds]) expect(branchFor(file, t.id, { id: review.id, via: 'said' }, AGENT, at)?.id).toBe(review.id)
  })

  it('on: a reply written days before his message is never filed as its answer; one after it, a letter\'s, or off: filed', () => {
    const msg = { id: 'tm-aaaaaaaa0001', at: '2026-12-07T18:00:00.000Z', text: 'And the trellis paint?', via: 'follow-up' } as ThreadMessage
    const old = { text: 'The trellis is built.', at: '2026-12-03T04:00:00.000Z' }
    const later = { text: 'Green paint, on Friday.', at: '2026-12-07T18:05:00.000Z' }
    setOneMatterOpen(true)
    expect(fileAnswer(msg, old)).toBe(msg)
    expect(fileAnswer(msg, { ...old, at: '2026-12-07T17:59:30.000Z' }).answer?.text).toBe(old.text)
    expect(fileAnswer(msg, later).answer?.text).toBe(later.text)
    expect(fileAnswer({ ...msg, via: 'letter' } as ThreadMessage, { ...old, from: 'letter' }).answer?.text).toBe(old.text)
    setOneMatterOpen(false)
    expect(fileAnswer(msg, old).answer?.text).toBe(old.text)
  })

  it('on: the chat\'s read of a turn (setAnswers) and the answered check\'s replace keep an old reply off too', () => {
    setOneMatterOpen(true)
    const msg = { id: 'tm-aaaaaaaa0002', at: '2026-12-07T18:00:00.000Z', text: 'And the trellis paint?', via: 'follow-up' } as ThreadMessage
    const t = { ...thread('th-aaaaaaaa0009'), messages: [msg] } as OrgThread
    const old = { text: 'The trellis is built.', at: '2026-12-03T04:00:00.000Z' }
    expect(setAnswers({ threads: [t] } as never, new Map([[msg.id, old]])).changed).toEqual([])
    expect(setAnswers({ threads: [t] } as never, new Map([[msg.id, old]]), { replace: true }).changed).toEqual([])
    expect(setAnswers({ threads: [t] } as never, new Map([[msg.id, { ...old, at: '2026-12-07T18:02:00.000Z' }]])).changed).toEqual([t.id])
  })
})
