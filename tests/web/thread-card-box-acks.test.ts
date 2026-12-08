/**
 * Every Acknowledge a box of a thread card draws is one the server reads alone (threads_card_boxes,
 * review round 1: M1, S3, P1). The keys guard (tests/web/thread-card-keys-guard.test.ts) lets the
 * box's button through on the strength of this file: for every kind of box (BOX_KINDS, enumerated),
 * a card that draws one is built; where the box carries an Acknowledge, the server's own function
 * (thread-answer-ack.ts ackAnswersOn, the one the store runs) is run on exactly the id and time the
 * box sends, and that box must leave the card's open boxes while every other box stays. A new kind
 * of box fails until it is given a card here and its Acknowledge, if any, is proven the same way.
 *
 * Also: what the card puts outside Earlier because he never read it (one reply shared with another
 * thread) is an open box, with the Acknowledge the server takes for it; a message of his that waits
 * for nothing (a plain "ok, thanks", an old question the summary answered since) is history behind
 * Earlier, and only what the server still counts as asking (cardView `asks`) is an open "No answer
 * yet" (review round 2, R2-1); and a real answer that also hands a part on keeps
 * its Acknowledge, while a reply that only hands it on is "No answer yet" with none. Invented data.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { cardView, setReadsNothingRead, type ViewMessage, type ViewThread } from '../../src/core/org/thread-view'
import { setReplyIsCard } from '../../src/core/org/reply-is-card-switch'
import { setReplyTag } from '../../src/core/org/reply-card-switch'
import { setOneMatter } from '../../src/core/org/one-matter-switch'
import { ackAnswersOn, type AnswersAck } from '../../src/core/org/thread-answer-ack'
import { BOX_KINDS, boxesOfCard, cardAckKept, hasBoxAck, readByCard, type BoxKind, type CardBox, type CardBoxes } from '../../web/src/components/org/thread-card-boxes-model'
import { showsAcknowledge } from '../../web/src/components/org/thread-card-actions'

const NOW = Date.parse('2026-11-10T12:00:00.000Z')
const at = (minAgo: number) => new Date(NOW - minAgo * 60_000).toISOString()
type M = ViewMessage
type T = ViewThread<M> & { id: string; state: string; closed?: unknown; replyIs?: string }
const msg = (id: string, minAgo: number, text: string, answer?: { text: string; minAgo: number; interim?: boolean; handedTo?: string[] }, extra: Partial<M> = {}): M => ({
  id, at: at(minAgo), text, readsNothing: true,
  ...(answer ? { answer: { text: answer.text, at: at(answer.minAgo), part: true, ...(answer.interim ? { interim: true } : {}), ...(answer.handedTo ? { handedTo: answer.handedTo } : {}) } } : {}),
  ...extra,
} as M)
const thread = (x: Partial<T>): T => ({ id: 'th-barn', state: 'answered', messages: [], updatedAt: at(0), ...x })
const boxesOf = (t: T, shared: ReadonlySet<string> = new Set(), decision = false) => boxesOfCard(t, cardView(t, shared, { reply: true }), shared, decision, NOW)
const after = (t: T, a: AnswersAck<M>): T => (a.ok ? { ...t, messages: a.messages, ...(a.entriesRead ? { entriesRead: a.entriesRead } : {}) } : t)

const inForce = (on: boolean) => { setReplyIsCard(on); setReplyTag(on); setOneMatter(on) }
beforeAll(() => { inForce(true); setReadsNothingRead(() => true) })
afterAll(() => { inForce(false); setReadsNothingRead(() => false) })

const HOLD = 'Asking the timber yard about the fence posts now, and the price of the green paint for the shed door; back with both shortly, before the yard closes at five.'

/** One card per kind of box: the card, whether the box gets an Acknowledge, and whether it is a decision card. */
const CARDS: Record<BoxKind, { t: T; ack: boolean; decision?: boolean }> = {
  answer: { ack: true, t: thread({ messages: [msg('tm-0000a1', 30, 'Which gates need hinges?', { text: 'The north gate and the barn gate.', minAgo: 28 })] }) },
  holding: { ack: false, t: thread({ state: 'working', messages: [msg('tm-0000b1', 10, 'What do the posts cost?', { text: HOLD, minAgo: 9, interim: true })] }) },
  waiting: { ack: false, t: thread({ state: 'working', messages: [msg('tm-0000c1', 5, 'Can the shop deliver today?')] }) },
  update: { ack: true, t: thread({ reply: 'The posts are set; the paint comes next week.', replyAt: at(5), messages: [msg('tm-0000d1', 40, 'Are the posts in?', { text: 'Going in now.', minAgo: 38 }, { readAt: at(30) })] }) },
  opener: { ack: true, t: thread({ state: 'working', opener: { text: 'The hinge order for the barn is late.', at: at(20), from: 'node' } } as Partial<T>) },
  decision: { ack: false, decision: true, t: thread({ state: 'needs', reply: 'Paint the shed door green or red?', replyAt: at(5), messages: [] }) },
}

const ofKind = (t: T, kind: BoxKind, decision = false): CardBox<M> | undefined => {
  const b = boxesOf(t, new Set(), decision)
  return [b.decision, ...b.open].find((x) => x?.kind === kind) ?? undefined
}

describe('every Acknowledge a box draws is one the server reads alone', () => {
  it('every kind of box has a card here (a new kind fails until it does)', () => {
    expect(Object.keys(CARDS).sort()).toEqual([...BOX_KINDS].sort())
    for (const kind of BOX_KINDS) expect(ofKind(CARDS[kind].t, kind, CARDS[kind].decision), kind).toBeDefined()
  })

  for (const kind of BOX_KINDS) {
    it(`a box of kind ${kind}: ${CARDS[kind].ack ? 'its Acknowledge is read alone and leaves only that box' : 'no Acknowledge'}`, () => {
      const { t, ack, decision } = CARDS[kind]
      const box = ofKind(t, kind, decision)!
      if (!ack) { expect(box.ack).toBeNull(); return }
      expect(box.ack).not.toBeNull()
      // Beside another open box that must stay: an unread answer of his, older than the node's update.
      const other = msg('tm-0000ff', 18, 'And the barn door?', { text: 'Rehung this morning.', minAgo: 15 })
      const both: T = { ...t, messages: [...t.messages, other] }
      const before = boxesOf(both).open.map((x) => x.key)
      expect(before).toContain(box.key)
      const a = ackAnswersOn(both, [box.ack!], at(0))
      expect(a.ok, JSON.stringify(a)).toBe(true)
      const left = boxesOf(after(both, a)).open.map((x) => x.key)
      expect(left).toEqual(before.filter((k) => k !== box.key))
    })
  }

  // A box's own Acknowledge is about the words that box showed: taken, nothing newer read (thread-answer-ack.ts ackAnswersOn).
  it('a box read at a stale time is taken with nothing read: its newer words stay an open box', () => {
    for (const kind of BOX_KINDS.filter((k) => CARDS[k].ack)) {
      const { t } = CARDS[kind]
      const box = ofKind(t, kind)!
      const a = ackAnswersOn(t, [{ ...box.ack!, at: at(90) }], at(0), undefined, true)
      expect(a.ok, kind).toBe(true)
      expect(boxesOf(after(t, a)).open.map((x) => x.key), kind).toEqual(boxesOf(t).open.map((x) => x.key))
    }
  })

  it('several boxes read at stale times at once (Acknowledge all) are refused, nothing read', () => {
    const t = thread({ messages: [msg('tm-0000e1', 30, 'Which gates need hinges?', { text: 'The north gate.', minAgo: 28 }), msg('tm-0000e2', 20, 'And the latches?', { text: 'Two, for the barn.', minAgo: 18 })] })
    const acks = boxesOf(t).open.map((b) => b.ack).filter((x) => x !== null)
    expect(acks.length).toBe(2)
    const a = ackAnswersOn(t, acks.map((k) => ({ ...k!, at: at(90) })), at(0))
    expect(a.ok).toBe(false)
  })
})

describe('nothing he never read waits behind Earlier', () => {
  it('one reply shared with another thread is an open box, and its Acknowledge is read', () => {
    const t = thread({ messages: [msg('tm-0001a1', 30, 'Is the gate painted?', { text: 'Yes, and the fence of the other field too.', minAgo: 28 })] })
    const shared = new Set(['tm-0001a1'])
    const b = boxesOf(t, shared)
    expect(b.earlier).toEqual([])
    const box = b.open.find((x) => x.key === 'tm-0001a1')!
    expect(box.ack).toEqual({ id: 'tm-0001a1', at: at(28) })
    const a = ackAnswersOn(t, [box.ack!], at(0), shared)
    expect(a.ok, JSON.stringify(a)).toBe(true)
    expect(boxesOf(after(t, a), shared).open.map((x) => x.key)).not.toContain('tm-0001a1')
  })

  it('an old question the summary answered since is history: behind Earlier, never an open "No answer yet"', () => {
    // No reply was ever filed under the first; the node answered a later one, and its summary since.
    const t = thread({
      reply: 'Rehung this morning; the orchard is mowed on Fridays.', replyAt: at(1),
      messages: [msg('tm-0001b1', 40, 'Who mows the orchard?'), msg('tm-0001b2', 3, 'And the barn door?', { text: 'Rehung this morning.', minAgo: 1 })],
    })
    const b = boxesOf(t)
    expect(b.open.map((x) => x.key)).not.toContain('tm-0001b1')
    const old = b.earlier.find((x) => x.key === 'tm-0001b1')!
    expect(old).toMatchObject({ kind: 'waiting', ack: null })
  })

  // Review round 2, R2-1: a plain reaction of his waits for nothing.
  const reactions = (extra: Partial<T> = {}) => thread({
    messages: [
      msg('tm-0001c1', 50, 'Which hinge for the gate?', { text: 'The heavy strap hinge.', minAgo: 49 }, { readAt: at(48) }),
      msg('tm-0001c2', 45, 'ok, thanks'),
      msg('tm-0001c3', 40, 'And the paint?', { text: 'Oil paint, two coats.', minAgo: 39 }, { readAt: at(38) }),
      msg('tm-0001c4', 30, 'great, thanks'),
    ],
    ...extra,
  })
  for (const closed of [false, true]) {
    it(`two answers read, each followed by "thanks": no open "No answer yet", both reactions behind Earlier${closed ? ' (a closed card)' : ''}`, () => {
      const t = reactions(closed ? { closed: { how: 'acked', at: at(20), by: 'human' } } : {})
      const b = boxesOf(t)
      expect(b.open.filter((x) => x.kind === 'waiting')).toEqual([])
      expect(b.earlier.map((x) => x.key)).toEqual(expect.arrayContaining(['tm-0001c2', 'tm-0001c4']))
      for (const x of b.earlier) expect(x.ack, x.key).toBeNull()
    })

    it(`a real question with no answer yet, which the server counts as waiting, is an open "No answer yet" box${closed ? ' (a closed card)' : ''}`, () => {
      const base = reactions()
      const t = { ...base, state: 'working', messages: [...base.messages, msg('tm-0001c5', 5, 'Can the hinges go on today?')], ...(closed ? { closed: { how: 'acked', at: at(1), by: 'human' } } : {}) } as T
      // His messages since the last answer are one exchange (exchangesOf): the reaction and the question asked after it.
      const card = cardView(t, new Set(), { reply: true })
      expect(card.asks?.map((x) => x.messages.map((m) => m.id))).toEqual([['tm-0001c4', 'tm-0001c5']])
      const waiting = boxesOf(t).open.filter((x) => x.kind === 'waiting')
      expect(waiting.map((x) => [x.key, x.ack])).toEqual([['tm-0001c4', null]])
      expect(waiting[0].messages.map((m) => m.id)).toEqual(['tm-0001c4', 'tm-0001c5'])
      expect(boxesOf(t).earlier.map((x) => x.key)).toContain('tm-0001c2')
    })
  }

  it('behind Earlier is only what he read, or what waits for nothing: never an answer he has not read, never what still asks', () => {
    const states = [...Object.values(CARDS), { t: reactions() }, { t: reactions({ state: 'working', messages: [...reactions().messages, msg('tm-0001c5', 5, 'Can the hinges go on today?')] }) }]
    for (const { t, decision } of states as Array<{ t: T; decision?: boolean }>) {
      const asks = new Set((cardView(t, new Set(), { reply: true }).asks ?? []).flatMap((x) => x.messages.map((m) => m.id)))
      for (const x of boxesOf(t, new Set(), decision).earlier) {
        // A no-answer exchange reads as history here: it holds nothing to acknowledge, and the server no longer waits on it.
        expect(x.exchange?.known || !x.exchange?.answer, x.key).toBe(true)
        expect(x.ack, x.key).toBeNull()
        expect(x.messages.some((m) => asks.has(m.id)), x.key).toBe(false)
      }
    }
  })
})

describe('a reply that hands a part on', () => {
  it('a real answer with a handed-to task keeps its Acknowledge and shows the task', () => {
    const t = thread({ messages: [msg('tm-0002a1', 30, 'Paint the shed door and order the posts', { text: 'The door is painted; the posts order went to the yard task.', minAgo: 28, handedTo: ['task-yard-1'] })] })
    const [box] = boxesOf(t).open
    expect(box).toMatchObject({ kind: 'answer', handedTo: ['task-yard-1'], ack: { id: 'tm-0002a1', at: at(28) } })
  })

  it('a reply that only hands it on is "No answer yet", with no Acknowledge', () => {
    const t = thread({ state: 'working', messages: [msg('tm-0002b1', 10, 'Order the posts', { text: 'Handed to the yard task.', minAgo: 9, interim: true, handedTo: ['task-yard-1'] })] })
    const [box] = boxesOf(t).open
    expect(box).toMatchObject({ kind: 'holding', handedTo: ['task-yard-1'], ack: null })
  })
})

describe('a boxed card never loses its only Acknowledge, and never shows both kinds (M2)', () => {
  /**
   * Card states and whether the card without boxes draws an Acknowledge: its card-wide key (on an
   * open card whose result is in, showsAcknowledge, the same gate OrgThreads.tsx draws it behind) or
   * an entry's own key (an unread answer of an open card). `carried`: a result a task below carries
   * for his thread here (PoppedThreadCard.tsx: its key closes it on its task).
   */
  const read = (m: M) => ({ ...m, readAt: at(1) })
  const STATES: Array<{ name: string; t: T; carried?: boolean }> = [
    { name: 'every answer read', t: thread({ messages: [read(msg('tm-0003a1', 30, 'Is the gate hung?', { text: 'Yes.', minAgo: 28 }))] }) },
    { name: 'a done card (its quiet Acknowledge)', t: thread({ reply: 'All three gates are hung.', replyAt: at(20), reactedAt: at(10), messages: [read(msg('tm-0003b1', 30, 'Hang the gates', { text: 'All three gates are hung.', minAgo: 20 }))] } as Partial<T>) },
    { name: 'a carried result of a task below', carried: true, t: thread({ reply: 'The yard task ordered the posts.', replyAt: at(5), messages: [] }) },
    { name: 'one unread answer', t: CARDS.answer.t },
    { name: 'an update of the node', t: CARDS.update.t },
    { name: 'its opener, at work', t: CARDS.opener.t },
    { name: 'holding words only', t: CARDS.holding.t },
    { name: 'a question waiting', t: CARDS.waiting.t },
  ]
  const switchOffShows = (t: T, b: CardBoxes<M>) => showsAcknowledge(t) || hasBoxAck(b)
  for (const { name, t, carried } of STATES) {
    it(name, () => {
      const raw = boxesOf(t)
      const b = carried ? readByCard(raw) : raw
      const box = hasBoxAck(b)
      const foot = showsAcknowledge(t) && cardAckKept(true, b)
      if (switchOffShows(t, raw)) expect(box || foot, 'at least one Acknowledge').toBe(true)
      expect(box && foot, 'never a box Acknowledge beside the card one').toBe(false)
      if (carried) expect(foot, 'a carried result keeps the key that closes it on its task').toBe(true)
    })
  }
  it('without boxes the card keeps its key as before', () => {
    for (const { t } of STATES) expect(cardAckKept(false, boxesOf(t))).toBe(true)
  })
})
