/**
 * The card's own "Acknowledge n replies" on a card drawn as boxes (thread-card-ack.ts boxesAckAll), beside
 * each box's own Acknowledge: its count (the open boxes drawn with an Acknowledge), its gate (two or more;
 * never the compact card, a card waiting on a decision, a closed card, a box behind Earlier) and its one
 * write (the patch a card without boxes sends for "Acknowledge all": ackAnswersPatch). Invented data.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { cardView, setReadsNothingRead, type ViewMessage, type ViewThread } from '../../src/core/org/thread-view'
import { setReplyIsCard } from '../../src/core/org/reply-is-card-switch'
import { setReplyTag } from '../../src/core/org/reply-card-switch'
import { setOneMatter } from '../../src/core/org/one-matter-switch'
import { ackAnswersOn } from '../../src/core/org/thread-answer-ack'
import { boxesOfCard, readByCard } from '../../web/src/components/org/thread-card-boxes-model'
import { ACK_ALL_MIN, ackAnswersPatch, ackRepliesLabel, boxesAckAll } from '../../web/src/components/org/thread-card-ack'

const NOW = Date.parse('2026-11-10T12:00:00.000Z')
const at = (minAgo: number) => new Date(NOW - minAgo * 60_000).toISOString()
type M = ViewMessage
type T = ViewThread<M> & { id: string; state: string; closed?: unknown }
const msg = (id: string, minAgo: number, text: string, answerText: string, extra: Partial<M> = {}): M => ({
  id, at: at(minAgo), text, readsNothing: true, answer: { text: answerText, at: at(minAgo - 2), part: true }, ...extra,
} as M)
const thread = (x: Partial<T>): T => ({ id: 'th-orchard', state: 'answered', messages: [], updatedAt: at(0), ...x })
const boxesOf = (t: T, decision = false) => boxesOfCard(t, cardView(t, new Set(), { reply: true }), new Set(), decision, NOW)

/** `n` unread answers, oldest first. */
const unread = (n: number): M[] => Array.from({ length: n }, (_, i) => msg(`tm-00a${i + 1}`, 60 - i * 10, `Question ${i + 1} about the pear trees?`, `Answer ${i + 1}: prune in February.`))

beforeAll(() => { setReplyIsCard(true); setReplyTag(true); setOneMatter(true); setReadsNothingRead(() => true) })
afterAll(() => { setReplyIsCard(false); setReplyTag(false); setOneMatter(false); setReadsNothingRead(() => false) })

describe('the count and the gate of "Acknowledge n replies"', () => {
  for (const n of [0, 1, 2, 5]) {
    it(`${n} unread answers: ${n >= ACK_ALL_MIN ? `the button counts ${n}` : 'no card button'}`, () => {
      const t = thread({ messages: unread(n) })
      const all = boxesAckAll(t, boxesOf(t))
      if (n >= ACK_ALL_MIN) expect(all?.n).toBe(n)
      else expect(all).toBeNull()
    })
  }

  it('the label comes from one function, with the count', () => {
    expect(ackRepliesLabel(3)).toBe('Acknowledge 3 replies')
    expect(ackRepliesLabel(1), 'one left after his presses one by one').toBe('Acknowledge 1 reply')
    expect(ACK_ALL_MIN).toBe(2)
  })

  it('on a card that has the button, the count follows his presses down to one (`min: 1`), none at nothing left', () => {
    const t = thread({ messages: unread(2) })
    const b = boxesOf(t)
    const [first, second] = b.open.flatMap((x) => (x.ack ? [x.ack] : []))
    const left = boxesAckAll(t, b, { min: 1, greyed: (a) => a.id === first!.id })!
    expect(left.n).toBe(1)
    expect(left.patch).toEqual(ackAnswersPatch([second!]))
    expect(boxesAckAll(t, b, { min: 1, greyed: () => true })).toBeNull()
  })

  it('its patch names exactly the open boxes drawn with an Acknowledge, each { id, at } as drawn, in one write', () => {
    const t = thread({ messages: unread(3) })
    const b = boxesOf(t)
    const all = boxesAckAll(t, b)!
    const drawn = b.open.flatMap((x) => (x.ack ? [x.ack] : []))
    expect(all.patch).toEqual({ ack_answers: drawn })
    expect(all.patch).toEqual(ackAnswersPatch(drawn))
    expect(Object.keys(all.patch)).toEqual(['ack_answers'])
  })

  it('the server reads every one of those boxes alone from that one patch (the card has none left)', () => {
    const t = thread({ messages: unread(3) })
    const all = boxesAckAll(t, boxesOf(t))!
    const a = ackAnswersOn(t, all.patch.ack_answers!, at(0), undefined, true)
    expect(a.ok).toBe(true)
    if (a.ok) expect(boxesOf({ ...t, messages: a.messages, ...(a.entriesRead ? { entriesRead: a.entriesRead } : {}) }).open.filter((x) => x.ack)).toEqual([])
  })

  it('a box behind Earlier is not counted and not read', () => {
    const [first, ...rest] = unread(3)
    const t = thread({ messages: [{ ...first!, readAt: at(1) } as M, ...rest] })
    const b = boxesOf(t)
    expect(b.earlier.map((x) => x.key)).toContain(first!.id)
    const all = boxesAckAll(t, b)!
    expect(all.n).toBe(2)
    expect(all.patch.ack_answers!.map((a) => a.id)).not.toContain(first!.id)
  })

  it('one unread box left among read ones: no card button (that box\'s own Acknowledge is the last)', () => {
    const [first, second, third] = unread(3)
    const t = thread({ messages: [{ ...first!, readAt: at(1) } as M, { ...second!, readAt: at(1) } as M, third!] })
    expect(boxesAckAll(t, boxesOf(t))).toBeNull()
  })

  it('a card waiting on his decision draws none (its decision answers it), though two boxes carry one', () => {
    const t = thread({ state: 'needs', reply: 'Prune the pear trees now or in February?', replyAt: at(5), messages: unread(2) })
    const b = boxesOf(t, true)
    expect(boxesAckAll(t, b, { decides: false })?.n).toBe(2)
    expect(boxesAckAll(t, b, { decides: true })).toBeNull()
  })

  it('a closed card draws none', () => {
    const t = thread({ messages: unread(3), closed: { how: 'acked', at: at(1), by: 'human' } })
    expect(boxesAckAll(t, boxesOf(t))).toBeNull()
  })

  it('a card of a task below whose own Acknowledge reads the boxes (readByCard: no box carries one) draws none', () => {
    const t = thread({ messages: unread(3) })
    expect(boxesAckAll(t, readByCard(boxesOf(t)))).toBeNull()
  })

  it('the compact card draws only its newest box, so it draws no card button', () => {
    const t = thread({ messages: unread(3) })
    expect(boxesAckAll(t, boxesOf(t), { compact: true })).toBeNull()
    expect(boxesAckAll(t, boxesOf(t), { compact: false })?.n).toBe(3)
  })

  it('the count follows boxes he greyed one by one, and goes at one left', () => {
    const t = thread({ messages: unread(3) })
    const b = boxesOf(t)
    const ids = b.open.map((x) => x.ack!.id)
    const greyedFirst = (n: number) => (a: { id: string }) => ids.slice(0, n).includes(a.id)
    expect(boxesAckAll(t, b, { greyed: greyedFirst(0) })?.n).toBe(3)
    expect(boxesAckAll(t, b, { greyed: greyedFirst(1) })?.n).toBe(2)
    expect(boxesAckAll(t, b, { greyed: greyedFirst(2) })).toBeNull()
    expect(boxesAckAll(t, b, { greyed: greyedFirst(1) })!.patch.ack_answers!.map((a) => a.id)).toEqual(ids.slice(1))
  })
})
