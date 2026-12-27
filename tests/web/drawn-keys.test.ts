/** A card that draws one message has a key for that message alone (web/src/components/org/drawn-keys.ts): made-up threads. */
import { describe, expect, it } from 'vitest'
import { status5Of } from '../../src/core/org/thread-status5'
import { cardView } from '../../src/core/org/thread-view'
import { withRepliesPressed, pressedReplies } from '../../src/core/org/thread-press-replies'
import { namingReplies } from '../../web/src/api/org-threads'
import { ackAnswersPatch } from '../../web/src/components/org/thread-card-ack'
import { conversationsOf } from '../../web/src/components/org/conversation-status'
import { threadHoldsUnread, namedAsDrawn, withUnreadDrawn } from '../../web/src/components/org/drawn-keys'
import { acksOf } from '../../web/src/components/org/request-one-answer'
import { boxesOfCard } from '../../web/src/components/org/thread-card-boxes-model'
import { partStandingOf, pressUndoOf } from '../../web/src/components/sessions/chat-thread-card-model'

const at = (m: number) => new Date(Date.parse('2026-01-02T10:00:00.000Z') + m * 60_000).toISOString()
const NOW = Date.parse(at(60)), NONE: ReadonlySet<string> = new Set()
const reply = (n: number, m: number, text: string, more: object = {}) => ({ name: `A${n}`, id: `rp-00000000000${n}`, at: at(m), filedAt: at(m), kind: 'answer', from: 'answer', text, ...more })
const FIRST = 'The pump holds its pressure for a day.', SECOND = 'The spare belt is one size too small.', NEWEST = 'The new belt is on and the pump runs quietly.'
/** One question of his with three answers: the message keeps the newest as its answer, as the store does. */
const raw = (replies = [reply(1, 1, FIRST), reply(2, 2, SECOND), reply(3, 3, NEWEST)], over: object = {}) => ({
  id: 'th-00000000d001', title: 'The pump', state: 'answered', createdAt: at(0), updatedAt: at(3), reply: NEWEST, replyAt: at(3),
  messages: [{ id: 'tm-0000000000d1', at: at(0), text: 'how is the pump', via: 'chat', req: 4, round: 'A', answer: { text: NEWEST, at: at(3) }, replies }], ...over,
})
const served = (t: object) => ({ ...t, status5: status5Of(t as never, NOW) }) as never
const compact = (t: never) => namedAsDrawn(boxesOfCard(t, cardView(t, NONE, { reply: true }), NONE, false, NOW), t, conversationsOf(t))
const sent = (acks: Parameters<typeof ackAnswersPatch>[0]) => namingReplies(ackAnswersPatch(acks))
const unreadAfter = (t: never, acks: Parameters<typeof ackAnswersPatch>[0]) => {
  const after = withRepliesPressed(t as { messages: object[] }, pressedReplies(t, acks).replies, at(10))
  return Object.entries(status5Of(after as never, NOW).messages).filter(([, s]) => s === 'read').map(([id]) => id)
}
const part = (t: never, words: string) => partStandingOf(t, NONE, NOW, { at: at(3), streaming: false, turnAt: at(3) }, { words, closed: true }, true)

describe('the key of a card that draws one message', () => {
  it('compact, it names the newest answer it draws, and the two it does not draw stay his to read', () => {
    const t = served(raw())
    const box = compact(t).open.at(-1)!
    expect(box.text).toBe(NEWEST)
    expect(sent(acksOf(box))).toEqual({ ack_replies: [{ req: 4, name: 'A3', words: NEWEST }] })
    expect(unreadAfter(t, acksOf(box))).toEqual(['rp-000000000001', 'rp-000000000002'])
  })
  it('a reply\'s own card in the chat names the same one, and its Undo finds the press by it', () => {
    const t = served(raw())
    const { answer, foot } = part(t, NEWEST)
    expect(foot).toBe('ack')
    expect(sent([answer!.ack!, ...(answer!.also ?? [])])).toEqual({ ack_replies: [{ req: 4, name: 'A3', words: NEWEST }] })
    // Read, as the server answers it, and drawn again after a reload: greyed Acknowledged, with its Undo.
    const read = served({ ...raw([reply(1, 1, FIRST), reply(2, 2, SECOND), reply(3, 3, NEWEST, { acted: { at: at(10), how: 'ack' } })]), messages: [{ ...raw().messages[0]!, readAt: at(10), replies: [reply(1, 1, FIRST), reply(2, 2, SECOND), reply(3, 3, NEWEST, { acted: { at: at(10), how: 'ack' } })] }], ackUndo: [{ at: at(59), boxes: [answer!.ack!.id] }] })
    const now = part(read, NEWEST)
    expect(now).toMatchObject({ foot: 'read', how: 'acknowledged' })
    expect(pressUndoOf(undefined, now, read, undefined, { by: 'human', at: at(59) }, NOW)).toEqual({ at: at(59), boxes: [answer!.ack!.id] })
  })
  it('the same words under another message of his are read with it', () => {
    const t = raw()
    const two = served({ ...t, messages: [t.messages[0], { id: 'tm-0000000000d2', at: at(1), text: 'and the belt', via: 'chat', req: 5, round: 'B', answer: { text: NEWEST, at: at(3) }, replies: [reply(4, 3, NEWEST)] }] })
    const names = acksOf(compact(two).open.at(-1)!).map((a) => a.id).sort()
    expect(names).toEqual(['#4 A3', '#5 A4'])
  })
  it('words no reply records keep the message\'s own key', () => {
    const { replies: _r, req: _q, ...m } = raw().messages[0]!
    const t = served({ ...raw(), messages: [m] })
    expect(sent(acksOf(compact(t).open.at(-1)!))).toEqual({ ack_answers: [{ id: 'tm-0000000000d1', at: at(3) }] })
  })
  it('with the newest read and an older one not, no key reads it unseen: it is drawn, with the key that reads it alone', () => {
    const replies = [reply(1, 1, FIRST), reply(3, 3, NEWEST, { acted: { at: at(5), how: 'ack' } })]
    const t = served({ ...raw(), messages: [{ ...raw().messages[0]!, readAt: at(5), replies }] })
    expect(compact(t).open.some((b) => b.ack)).toBe(false)
    expect(threadHoldsUnread(conversationsOf(t))).toBe(true)
    const next = withUnreadDrawn(boxesOfCard(t, cardView(t, NONE, { reply: true }), NONE, false, NOW), t, conversationsOf(t)).open.filter((b) => b.ack)
    expect(next.map((b) => [b.text, b.messages.map((m) => m.id)])).toEqual([[FIRST, ['tm-0000000000d1']]])
    expect(sent(acksOf(next[0]!))).toEqual({ ack_replies: [{ req: 4, name: 'A1', words: FIRST }] })
  })
})
