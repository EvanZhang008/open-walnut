/**
 * Words he began before a question came answer nothing he saw: his send says how far the card went then (`drewTo`), and one that names no
 * question leaves one put since to wait, with no box and in the box of another Request (request-replied.ts askedSince, threads-model.ts
 * fileMessage). Sent with the question before him they answer it, as they do from a client that says nothing of its card.
 */
import { describe, expect, it } from 'vitest'
import { fileMessage, type OrgThread, type ThreadsFile } from '../../../src/core/org/threads-model'
import { askedSince } from '../../../src/core/org/request-replied'

const at = (min: number) => `2026-05-01T10:${String(min).padStart(2, '0')}:00.000Z`
const ID = 'th-00000000be01', ASKED = 20
const question = { id: 'rp-00000000be02', name: 'A2', at: at(ASKED), filedAt: at(ASKED), placed: true, kind: 'ask', from: 'ask', text: 'It has not flowered.', ask: 'May I dig out the rose bed?', options: ['Dig it out', 'Leave it'], askId: 'ask-dig' }
const card = (more: object = {}) => ({
  id: ID, title: 'The rose bed', titled: true, createdAt: at(1), updatedAt: at(ASKED), latest: question.text, state: 'needs', ask: question.ask, askId: question.askId, needsAt: at(ASKED), reply: question.text, replyAt: at(ASKED),
  options: [{ id: 'o1', label: 'Dig it out' }, { id: 'o2', label: 'Leave it' }],
  messages: [{ id: 'tm-00000000be01', at: at(2), text: 'how is the rose bed', via: 'chat', req: 1, round: 'A', readsNothing: true, replies: [{ id: 'rp-00000000be01', name: 'A1', at: at(5), filedAt: at(5), placed: true, kind: 'answer', from: 'answer', text: 'The bed is edged.' }, question] }], ...more,
}) as unknown as OrgThread
const say = (more: object, t = card()) => {
  const r = fileMessage({ version: 1, threads: [t] } as unknown as ThreadsFile, { text: 'Leave it by the shed', via: 'follow-up', threadId: ID, messageId: 'tm-00000000be09', newThreadId: 'th-00000000be09', at: at(30), ...more } as never)
  return { state: r.thread.state, ask: r.thread.askId, took: r.message.took?.askId, on: r.message.onQuestion?.askId }
}
const WAITS = { state: 'needs', ask: 'ask-dig', took: undefined, on: undefined }

describe('words begun before the question came', () => {
  it.each([
    ['in no box', { drewTo: at(10) }],
    ['said with the press alone', { press: { drewTo: at(10) } }],
    ['as a follow-up of that Request', { drewTo: at(10), re: 'tm-00000000be01', reReplies: ['A0'] }],
  ])('leave it to wait: %s', (_how, more) => expect(say(more)).toEqual(WAITS))
  it.each([
    ['the question was before him', { drewTo: at(ASKED) }],
    ['the client says nothing of its card', {}],
  ])('are his answer when %s', (_how, more) => expect(say(more)).toMatchObject({ took: 'ask-dig', on: 'ask-dig' }))
  it('end neither of two questions put since, the card\'s own and one kept open beside it', () => {
    const t = card(), his = t.messages[0] as unknown as { replies: unknown[] }
    his.replies.splice(1, 0, { ...question, id: 'rp-00000000be03', name: 'A3', at: at(15), filedAt: at(15), ask: 'Shall I edge the path?', askId: 'ask-edge', options: ['Edge it', 'Not now'], undecided: true })
    const r = fileMessage({ version: 1, threads: [t] } as unknown as ThreadsFile, { text: 'Leave it by the shed', via: 'follow-up', threadId: ID, messageId: 'tm-00000000be09', newThreadId: 'th-00000000be09', at: at(30), drewTo: at(10) } as never)
    expect(r.thread.messages[0]!.replies!.filter((x) => (x as { askId?: string }).askId).map((x) => (x as { acted?: unknown }).acted)).toEqual([undefined, undefined])
    expect(r.thread.state).toBe('needs')
  })
  it('is told by the send alone, and a question asked anew in place is the one he had', () => {
    expect(askedSince(card() as never, { at: at(30) })).toBe(false)
    expect(askedSince(card() as never, { at: at(30), drewTo: at(10) })).toBe(true)
    const worded = { ...question, at: at(8), filedAt: at(8), wordedAt: at(25) }
    const t = card({ needsAt: at(8) })
    ;(t.messages[0] as unknown as { replies: unknown[] }).replies[1] = worded
    expect(askedSince(t as never, { at: at(30), drewTo: at(10) })).toBe(false)
  })
})
