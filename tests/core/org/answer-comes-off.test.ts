/**
 * An answer comes off a message of his (src/core/org/answer-comes-off.ts): `answer_off`, and an agent's split of a message whose
 * answer others share. The card keeps an answer on each message it answers and once more as a reply, which is what he reads:
 * the question must read as unanswered, the words are never lost, and nothing else on the card changes. Invented garden data.
 */
import { describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-answer-comes-off'))

import { updateConfig } from '../../../src/core/config-manager.js'
import { setRequestResponse } from '../../../src/core/org/request-response-switch.js'
import { LIVE_THREADS_FLAGS } from '../../helpers/live-threads-flags.js'
import { sharedAnswerStays, takeAnswerOff } from '../../../src/core/org/answer-comes-off.js'
import { status5Of, unansweredOf } from '../../../src/core/org/thread-status5.js'
import type { ThreadReply } from '../../../src/core/org/thread-requests.js'
import type { ThreadMessage } from '../../../src/core/org/thread-message-types.js'
import type { OrgThread } from '../../../src/core/org/thread-types.js'

const at = (min: number, s = 0) => new Date(Date.UTC(2026, 11, 8, 9, min) + s * 1000).toISOString()
const STRAW = 'Barley straw keeps the pond clear, one bale for the whole summer.'
const shared = { at: at(31), text: STRAW }
/** The card's own copy, filed by the turn's card line a moment after the chat's time of the words. */
const copy = (more: Partial<ThreadReply> = {}): ThreadReply => ({ id: 'rp-0000000000a1', name: 'A1', from: 'summary', kind: 'answer', at: at(31, 1), filedAt: at(31, 1), text: STRAW, placed: true, ...more })
const msg = (id: string, min: number, req: number, round: string | undefined, more: object = {}): ThreadMessage => ({ id, text: `Question ${id}?`, at: at(min), via: 'chat', req, ...(round ? { round } : {}), ...more } as ThreadMessage)
const card = (...messages: ThreadMessage[]): OrgThread => ({ id: 'th-0000000000a1', title: 'Pond', state: 'answered', createdAt: at(1), updatedAt: at(40), messages } as unknown as OrgThread)
const off = (t: OrgThread, id: string): OrgThread => { const r = takeAnswerOff(t, id, 'agent', at(90)); if ('code' in r) throw new Error(r.message); return r }
const split = (t: OrgThread, ...ids: string[]): OrgThread => sharedAnswerStays(t, new Set(ids), 'agent', at(90))
const of = (t: OrgThread, id: string) => t.messages.find((m) => m.id === id)! as ThreadMessage & { replies?: ThreadReply[] }

describe('an agent takes a message elsewhere: an answer it shares with one that stays is left behind', () => {
  it('the copy under the one that goes moves to the one that stays, with its id and his read mark', () => {
    const acted = { at: at(35), how: 'ack' as const }
    const t = split(card(msg('a', 10, 1, 'A', { answer: shared, replies: [copy({ for: [2], acted })] }), msg('c', 30, 2, 'B', { answer: shared })), 'a')
    expect([of(t, 'a').answer, of(t, 'a').replies]).toEqual([undefined, undefined])
    expect(of(t, 'a').answerOff).toMatchObject({ replyAt: shared.at })
    expect(of(t, 'c').answer).toEqual(shared)
    expect(of(t, 'c').replies).toEqual([copy({ name: 'B1', acted })])
  })
  it('the copy under the one that stays is left there, and names the Request that left no more', () => {
    const t = split(card(msg('a', 10, 1, 'A', { answer: shared }), msg('c', 30, 2, 'B', { answer: shared, replies: [copy({ name: 'B1', for: [1] })] })), 'a')
    expect(of(t, 'c').replies).toEqual([copy({ name: 'B1' })])
  })
  it('moved to a later message of a Request, it takes that Request\'s round and next name', () => {
    const own = copy({ id: 'rp-0000000000a2', name: 'B1', text: 'It takes a barrow.', at: at(21), filedAt: at(21) })
    const t = split(card(msg('b', 20, 2, 'B', { replies: [own] }), msg('c', 25, 2, undefined, { answer: shared }), msg('d', 30, 3, 'C', { answer: shared, replies: [copy({ name: 'C1', for: [2] })] })), 'd')
    expect(of(t, 'c').replies).toMatchObject([{ id: 'rp-0000000000a1', name: 'B2' }])
    expect(of(t, 'b').replies).toEqual([own])
  })
  it('only the copy says it answers one that stays: it goes there', () => {
    const t = split(card(msg('a', 10, 1, 'A'), msg('c', 30, 2, 'B', { answer: shared, replies: [copy({ name: 'B1', for: [1] })] })), 'c')
    expect(of(t, 'a').replies).toMatchObject([{ id: 'rp-0000000000a1', name: 'A1' }])
    expect([of(t, 'c').answer, of(t, 'c').replies]).toEqual([undefined, undefined])
  })
  it('an answer of its own goes with it, and one all of whose messages go goes with them: nothing is written', () => {
    const own = card(msg('a', 10, 1, 'A', { answer: { at: at(11), text: 'It takes a barrow.' } }), msg('c', 30, 2, 'B', { answer: shared, replies: [copy({ name: 'B1' })] }))
    expect(split(own, 'a')).toBe(own)
    const both = card(msg('a', 10, 1, 'A', { answer: shared }), msg('c', 30, 2, 'B', { answer: shared, replies: [copy({ name: 'B1', for: [1] })] }))
    expect(split(both, 'a', 'c')).toBe(both)
  })
})

describe('answer_off', () => {
  it.each([['a moment after the words in the chat', at(31, 1)], ['minutes before them, by a call of the same turn', at(20)]])('the only question it answers waits, and its words stay as no answer: the copy filed %s', (_when, filed) => {
    const t = card(msg('a', 10, 1, 'A', { answer: shared, replies: [copy({ at: filed, filedAt: filed })] }))
    expect(unansweredOf(t as never)).toEqual([])
    const after = off(t, 'a')
    expect(of(after, 'a').replies).toMatchObject([{ id: 'rp-0000000000a1', text: STRAW, kind: 'update', noAnswer: true }])
    expect(unansweredOf(after as never)).toEqual(['a'])
  })
  it('a copy that grew from the answer comes off as well', () => {
    const after = off(card(msg('a', 10, 1, 'A', { answer: shared, replies: [copy({ text: `${STRAW}\n\nThe spare bale is in the shed.` })] })), 'a')
    expect(unansweredOf(after as never)).toEqual(['a'])
  })
  it('another question that has the answer keeps it', () => {
    const after = off(card(msg('a', 10, 1, 'A', { answer: shared, replies: [copy({ for: [2] })] }), msg('c', 30, 2, 'B', { answer: shared })), 'a')
    expect([of(after, 'a').answer, of(after, 'a').replies]).toEqual([undefined, undefined])
    // `for` gone: it says no more that it answers the question it came off.
    expect(of(after, 'c').replies).toEqual([copy({ name: 'B1' })])
  })
  it.each([['words of their own', 'It takes a barrow.', STRAW], ['the same short words', 'Done.', 'Done.']])('replies stored before they had a place, all under the first message of the number, with %s: the one of that message comes off', (_what, first, second) => {
    const old = (id: string, name: string, text: string, when: string) => { const { placed: _p, ...r } = copy({ id, name, text, at: when, filedAt: when }); return r }
    const t = card(msg('a', 10, 1, 'A', { answer: { at: at(12), text: first }, replies: [old('rp-0000000000a1', 'A1', first, at(12)), old('rp-0000000000a2', 'A2', second, at(31))] }), msg('b', 30, 1, undefined, { answer: { at: at(31), text: second } }))
    const after = off(t, 'b')
    expect(of(after, 'a').replies![0]).toEqual(of(t, 'a').replies![0])
    expect(of(after, 'a').replies![1]).toMatchObject({ kind: 'update', noAnswer: true })
    expect(unansweredOf(after as never)).toEqual(['b'])
  })
  it('the same short words said later to another message are its own answer, and stay', () => {
    const done = { at: at(12), text: 'Done.' }, later = copy({ id: 'rp-0000000000a2', name: 'A2', text: 'Done.', at: at(50), filedAt: at(50) })
    const after = off(card(msg('a', 10, 1, 'A', { answer: done, replies: [copy({ text: 'Done.', at: at(12), filedAt: at(12) })] }), msg('b', 40, 1, undefined, { replies: [later] })), 'a')
    expect(of(after, 'b').replies).toEqual([later])
    expect(unansweredOf(after as never)).not.toContain('b')
  })
  it('with each message read on its own, a question stored before that rule waits in what the card says too', async () => {
    await updateConfig({ experimental: LIVE_THREADS_FLAGS } as never); setRequestResponse(true)
    try {
      const said = (t: OrgThread) => status5Of(t as never, Date.parse(at(95))).unanswered
      const old = card(msg('a', 10, 1, 'A', { answer: shared, replies: [copy()] })), today = card(msg('a', 10, 1, 'A', { ownAnswer: true, answer: shared, replies: [copy()] }))
      for (const t of [old, today]) { expect(said(t)).toBeUndefined(); expect(said(off(t, 'a'))).toEqual(['a']) }
    } finally { setRequestResponse(false); await updateConfig({ experimental: {} } as never) }
  })
  it('a decision put to him under the same question is no answer to it: the question waits, the decision asks on, and his pick answers only the decision', async () => {
    await updateConfig({ experimental: LIVE_THREADS_FLAGS } as never); setRequestResponse(true)
    try {
      const read = (t: OrgThread) => status5Of(t as never, Date.parse(at(95)))
      const ask = (more: Partial<ThreadReply> = {}) => copy({ id: 'rp-0000000000a2', name: 'A2', kind: 'ask', text: 'Which straw should the pond example use?', at: at(32), filedAt: at(32), options: ['Barley', 'Lavender'], ...more } as Partial<ThreadReply>)
      const stands = { ...card(msg('a', 10, 1, 'A', { ownAnswer: true, answer: shared, replies: [copy(), ask()] })), state: 'needs', askText: 'Which straw should the pond example use?', options: ['Barley', 'Lavender'] } as OrgThread
      expect(read(stands).unanswered).toBeUndefined()
      const after = off(stands, 'a')
      expect(read(after)).toMatchObject({ thread: 'decide', unanswered: ['a'], messages: { 'rp-0000000000a2': 'decide' } })
      // The decision taken back leaves its words as an answer of their old time: still none to the question.
      const back = { ...after, state: 'answered', messages: after.messages.map((m) => ({ ...m, replies: (m as { replies?: ThreadReply[] }).replies!.map((r) => (r.kind === 'ask' ? { ...r, kind: 'answer', ask: r.text } : r)) })) } as unknown as OrgThread
      expect(read(back).unanswered).toEqual(['a'])
      // He picked: the decision is over, and his question still has no answer.
      const picked = { ...after, state: 'answered', messages: after.messages.map((m) => ({ ...m, replies: (m as { replies?: ThreadReply[] }).replies!.map((r) => (r.kind === 'ask' ? { ...r, acted: { at: at(93), how: 'choice' } } : r)) })) } as unknown as OrgThread
      expect(read(picked).unanswered).toEqual(['a'])
      // Words said to it since are its answer.
      const m = picked.messages[0] as ThreadMessage & { replies: ThreadReply[] }
      expect(read({ ...picked, messages: [{ ...m, replies: [...m.replies, copy({ id: 'rp-0000000000a3', name: 'A3', text: 'The straw goes in by the inlet.', at: at(94), filedAt: at(94) })] }] } as OrgThread).unanswered).toBeUndefined()
    } finally { setRequestResponse(false); await updateConfig({ experimental: {} } as never) }
  })
})
