/**
 * A thread card as a stack of boxes (experiment threads_card_boxes; web/src/components/org/
 * thread-card-boxes-model.ts): which of the card's messages become boxes, which go behind Earlier,
 * which carry Acknowledge, holding words, an update with the summary it replaced, a decision first,
 * and where words being written go. Read through the card's own view (thread-view.ts cardView with
 * the reply option), as the drawing reads it.
 *
 * Fails when a box he must still read goes behind Earlier, a box without a real answer gets an
 * Acknowledge, holding words lose their seen mark or gain an Acknowledge, an update loses its
 * earlier summary, or a decision is not the first box.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { cardView, setReadsNothingRead, type ViewMessage, type ViewThread } from '../../src/core/org/thread-view'
import { boxesOfCard, cardBoxesOf, compactLineOf, earlierNew, readByCard } from '../../web/src/components/org/thread-card-boxes-model'
import { liveAnswers, liveBoxes as markLive, liveRowsThread } from '../../web/src/components/org/card-live-thread'
import { liveCardsOf } from '../../web/src/components/org/card-stream-model'
import { LiveStore } from '../../web/src/components/org/card-stream'
import { cardOpenLine, cardTagLine } from '../../src/lib/card-tag'
import { drawnSummary } from '../../src/core/org/thread-reply-view'
import { named } from '../../src/core/org/which-message-name.js'

const NOW = Date.parse('2026-11-10T12:00:00.000Z')
const at = (minAgo: number) => new Date(NOW - minAgo * 60_000).toISOString()
type M = ViewMessage
const msg = (id: string, minAgo: number, text: string, answer?: { text: string; minAgo: number; interim?: boolean; handedTo?: string[] }, extra: Partial<M> = {}): M => ({
  id, at: at(minAgo), text, readsNothing: true,
  ...(answer ? { answer: { text: answer.text, at: at(answer.minAgo), part: true, ...(answer.interim ? { interim: true } : {}), ...(answer.handedTo ? { handedTo: answer.handedTo } : {}) } } : {}),
  ...extra,
} as M)
type T = ViewThread<M> & { closed?: unknown; replyIs?: string }
const boxes = (raw: T, decision = false, t = named(raw)) => boxesOfCard(t, cardView(t, new Set(), { reply: true }), new Set(), decision, NOW)

beforeAll(() => setReadsNothingRead(() => true))
afterAll(() => setReadsNothingRead(() => false))

const HINGES = 'Two gates need new hinges: the north gate and the barn gate.'
const SHOP = 'The farm shop has them and delivers on Thursdays.'
const HOLD = 'Asking the timber yard about the fence posts now, and the price of the green paint for the shed door; back with both shortly, before the yard closes at five.'

describe('the boxes of a card', () => {
  it('each follow-up of his is its own box, oldest first; what he acknowledged goes behind Earlier', () => {
    const t: T = {
      state: 'answered', reply: SHOP, replyAt: at(20), replyIs: 'reply',
      messages: [
        msg('tm-0000000000a1', 60, 'Is the orchard fence still standing?', { text: 'Yes, all of it.', minAgo: 58 }, { readAt: at(50) }),
        msg('tm-0000000000a2', 40, 'Which gates need hinges?', { text: HINGES, minAgo: 38 }),
        msg('tm-0000000000a3', 25, 'Where do we get them?', { text: SHOP, minAgo: 20 }),
      ],
    }
    const b = boxes(t)
    expect(b.open.map((x) => x.key)).toEqual(['tm-0000000000a2', 'tm-0000000000a3'])
    expect(b.open.map((x) => x.kind)).toEqual(['answer', 'answer'])
    expect(b.open.map((x) => x.text)).toEqual([HINGES, SHOP])
    // Each real answer has its own Acknowledge, of exactly that answer as the card drew it.
    expect(b.open.map((x) => x.ack)).toEqual([{ id: 'tm-0000000000a2', at: at(38) }, { id: 'tm-0000000000a3', at: at(20) }])
    // Earlier: only the one he acknowledged, with no Acknowledge.
    expect(b.earlier.map((x) => [x.key, x.kind, x.ack])).toEqual([['tm-0000000000a1', 'answer', null]])
    expect(b.decision).toBeNull()
  })

  it('a follow-up with no answer yet is a box saying so, with no Acknowledge, never behind Earlier', () => {
    const t: T = {
      state: 'working', reply: HINGES, replyAt: at(38), replyIs: 'reply',
      messages: [msg('tm-0000000000b1', 40, 'Which gates need hinges?', { text: HINGES, minAgo: 38 }), msg('tm-0000000000b2', 5, 'Can the shop deliver today?')],
    }
    const b = boxes(t)
    expect(b.open.map((x) => [x.key, x.kind])).toEqual([['tm-0000000000b1', 'answer'], ['tm-0000000000b2', 'waiting']])
    const waiting = b.open[1]
    expect(waiting.ack).toBeNull()
    expect(waiting.text).toBeUndefined()
    expect(waiting.asked).toBe(at(5))
    expect(b.earlier).toEqual([])
  })

  it('holding words are the answer text with no Acknowledge, and are marked seen once on screen', () => {
    const t: T = {
      state: 'working', reply: HOLD, replyAt: at(9), replyIs: 'reply',
      messages: [msg('tm-0000000000c1', 10, 'What do the posts and the paint cost?', { text: HOLD, minAgo: 9, interim: true })],
    }
    const [box] = boxes(t).open
    expect(box.kind).toBe('holding')
    expect(box.text).toBe(HOLD)
    expect(box.ack).toBeNull()
    // The same write as their old Acknowledge: the message, as of the time of those words.
    expect(box.seen).toEqual({ id: 'tm-0000000000c1', at: at(9), text: HOLD })
    // Read already (his ack_answers wrote readAt): no second write, and the box stays (his question still waits).
    const read: T = { ...t, messages: [{ ...t.messages[0], readAt: at(9) }] }
    const [again] = boxes(read).open
    expect(again.kind).toBe('holding')
    expect(again.seen).toBeUndefined()
    // Bare holding words ("on it") are no words for him: nothing to mark.
    const bare: T = { ...t, messages: [msg('tm-0000000000c2', 10, 'And the paint?', { text: 'On it, back shortly.', minAgo: 9, interim: true })] }
    expect(boxes(bare).open[0].seen).toBeUndefined()
  })

  it('a reply that handed his request on shows the tasks under its words', () => {
    const t: T = { state: 'working', messages: [msg('tm-0000000000d1', 10, 'Paint the shed door', { text: HOLD, minAgo: 9, interim: true, handedTo: ['task-shed-1'] })] }
    expect(boxes(t).open[0].handedTo).toEqual(['task-shed-1'])
  })

  it('an update of the node\'s own is a box with its own Acknowledge; the note it carries is the node\'s earlier update, never a box of its own: behind Earlier, new while its summary is unread (2026-12-06, one thing is one box)', () => {
    const older = 'Looked at the gates; the order comes next.'
    const entries = [
      { key: 'description', kind: 'description' as const, text: 'The hinges are ordered for Thursday.', at: at(5), described: true as const, earlier: older },
    ]
    for (const unread of [false, true]) {
      const b = cardBoxesOf({ exchanges: [], entries, waiting: [], shared: new Set(), decision: false, closed: false, history: [{ key: 'earlier-note', text: older, under: at(5), ...(unread ? { unread: true as const } : {}) }] })
      expect(b.open.map((x) => x.key)).toEqual(['description'])
      expect(b.open[0]).toMatchObject({ kind: 'update', key: 'description', ackId: 'description', messages: [], ack: { id: 'description', at: at(5) } })
      expect(b.open[0]).not.toHaveProperty('earlierSummary')
      expect(b.earlier.map((x) => [x.key, x.kind, x.history, x.text, x.ack, x.before, x.unread ?? false])).toEqual([['earlier-note', 'update', true, older, null, at(5), unread]])
      expect(earlierNew(b)).toBe(unread ? 1 : 0)
    }
  })

  it('a summary older than an answer (M1): its own open box before the answer, then its own box once the answer is read, behind Earlier only once it is read', () => {
    const older = 'Looked at the gates; the order comes next.'
    const t: T = {
      state: 'answered', reply: older, replyAt: at(30),
      messages: [msg('tm-0000000000e1', 31, 'Is the order in?', { text: 'The hinges are ordered.', minAgo: 20 })],
    }
    const got = boxes(t)
    expect(got.open.map((x) => [x.kind, x.history ?? false, x.text, x.ack?.id])).toEqual([['update', true, older, 'description'], ['answer', false, 'The hinges are ordered.', 'tm-0000000000e1']])
    expect(got.earlier).toEqual([])
    // He read the answer: the summary is still unread, its own update box.
    const answerRead: T = { ...t, messages: [{ ...t.messages[0]!, readAt: at(10) }] }
    const one = boxes(answerRead)
    expect(one.open.map((x) => [x.kind, x.text, x.ack])).toEqual([['update', older, { id: 'description', at: at(30) }]])
    // Its own Acknowledge read it: behind Earlier, with its time.
    const done = boxes({ ...answerRead, entriesRead: { description: at(30) } } as T)
    expect(done.open).toEqual([])
    expect(done.earlier.filter((x) => x.kind === 'update').map((x) => [x.text, x.at, x.ack])).toEqual([[older, at(30), null]])
  })

  it('the earlier note a write carried with the summary: behind Earlier after the folded exchanges, new while its summary is unread and read with it, from its own field or the summary\'s end', () => {
    const NOTE = 'The first plan put the beds along the fence.'
    const read = msg('tm-0000000000e2', 40, 'Where do the beds go?', { text: 'By the shed now.', minAgo: 35 })
    const reply = `By the shed now.\n\n**Earlier on this card:** ${NOTE}`
    const stored: T = { state: 'answered', reply, replyAt: at(35), replyIs: 'reply', reactedAt: at(1), messages: [{ ...read, readAt: at(2) }] } as T
    for (const t of [stored, drawnSummary(stored)]) {
      const b = boxes(t)
      expect(b.open).toEqual([])
      expect(b.earlier.map((x) => [x.key, x.history ?? false])).toEqual([['tm-0000000000e2', false], ['earlier-note', true]])
      expect(b.earlier[1]).toMatchObject({ text: NOTE, ack: null, messages: [] })
    }
    // Unread: the one box of the answer the summary is, whose Acknowledge reads both; the note behind Earlier, new.
    const unread: T = { state: 'answered', reply, replyAt: at(35), replyIs: 'reply', messages: [read] } as T
    for (const t of [unread, drawnSummary(unread)]) {
      const b = boxes(t)
      expect(b.open.map((x) => [x.key, x.kind, x.ack])).toEqual([['tm-0000000000e2', 'answer', { id: 'tm-0000000000e2', at: at(35) }]])
      expect(b.earlier.map((x) => [x.key, x.unread ?? false, x.before ?? null])).toEqual([['earlier-note', true, at(35)]])
      expect(b.earlier[0]).toMatchObject({ text: NOTE, ack: null })
      expect(earlierNew(b)).toBe(1)
      // That answer read: the note stays behind Earlier, no longer new.
      const done = boxes({ ...t, messages: [{ ...read, readAt: at(2) }] } as T)
      expect(done.open).toEqual([])
      expect(done.earlier.map((x) => [x.key, x.unread ?? false])).toEqual([['tm-0000000000e2', false], ['earlier-note', false]])
      expect(earlierNew(done)).toBe(0)
    }
    // Said already by an answer there: no second copy.
    const said: T = { ...stored, messages: [{ ...read, readAt: at(2), answer: { ...read.answer!, text: `By the shed now. ${NOTE}` } }] } as T
    expect(boxes(said).earlier.filter((x) => x.history)).toEqual([])
    // A short note inside a longer answer is not said by it (F4): it stays.
    const short: T = { ...stored, reply: 'By the shed now.\n\n**Earlier on this card:** Done.', messages: [{ ...read, readAt: at(2), answer: { ...read.answer!, text: 'By the shed now. Done.' } }] } as T
    expect(boxes(short).earlier.filter((x) => x.history).map((x) => x.text)).toEqual(['Done.'])
  })

  it('a closed card marks nothing behind Earlier unread: it has no Acknowledge to read it with (review of 2026-12-06, N2)', () => {
    const NOTE = 'The first plan put the beds along the fence.'
    const t: T = { state: 'answered', reply: `By the shed now.\n\n**Earlier on this card:** ${NOTE}`, replyAt: at(35), replyIs: 'reply', messages: [msg('tm-0000000000e3', 40, 'Where do the beds go?', { text: 'By the shed now.', minAgo: 35 })] } as T
    expect(earlierNew(boxes(t))).toBe(1)
    const closed = boxes({ ...t, closed: true })
    expect(closed.earlier.filter((x) => x.history).map((x) => [x.text, x.unread ?? false])).toEqual([[NOTE, false]])
    expect(earlierNew(closed)).toBe(0)
  })

  it('the compact card above a chat: one line that opens the card whole, with the one dot while Earlier holds what he has not read, and no line with nothing to count (review of 2026-12-06, M1)', () => {
    // Other open boxes, nothing unread behind Earlier: the line as it was.
    expect(compactLineOf(1, 0, 0)).toEqual({ text: '1 earlier answer', dot: false })
    expect(compactLineOf(1, 0, 0, true), 'one said after it').toEqual({ text: '1 more message', dot: false })
    expect(compactLineOf(2, 3, 0)).toEqual({ text: '2 earlier answers', dot: false })
    // Both: one line, the answers' words, with the dot; its name says both.
    expect(compactLineOf(1, 1, 1)).toEqual({ text: '1 earlier answer', dot: true, label: '1 earlier answer; Earlier, 1 entry, 1 unread' })
    // Only Earlier holds something unread: "Earlier · N" with the dot.
    expect(compactLineOf(0, 2, 1)).toEqual({ text: 'Earlier · 2', dot: true, label: 'Earlier, 2 entries, 1 unread' })
    // Nothing to count and nothing unread: no line.
    expect(compactLineOf(0, 0, 0)).toBeNull()
    expect(compactLineOf(0, 4, 0)).toBeNull()
    // Read off a real card: the answer the summary is, its note unread; and once read.
    const NOTE = 'The first plan put the beds along the fence.'
    const read = msg('tm-0000000000e4', 40, 'Where do the beds go?', { text: 'By the shed now.', minAgo: 35 })
    const t: T = { state: 'answered', reply: `By the shed now.\n\n**Earlier on this card:** ${NOTE}`, replyAt: at(35), replyIs: 'reply', messages: [read] } as T
    const b = boxes(t)
    expect(b.open).toHaveLength(1)
    expect(compactLineOf(b.open.length - 1, b.earlier.length, earlierNew(b))).toMatchObject({ text: 'Earlier · 1', dot: true })
    const done = boxes({ ...t, messages: [{ ...read, readAt: at(2) }] } as T)
    expect(compactLineOf(Math.max(0, done.open.length - 1), done.earlier.length, earlierNew(done))).toBeNull()
  })

  it('a card with an earlier note draws one box fewer, never none: the note is behind Earlier in the full card, the compact card and with the card\'s own Acknowledge (2026-12-06)', () => {
    const NOTE = 'The first plan put the beds along the fence.'
    const t: T = { state: 'answered', reply: `The beds are by the shed now.\n\n**Earlier on this card:** ${NOTE}`, replyAt: at(5), messages: [msg('tm-0000000000n1', 30, 'Is the hose mended?', { text: 'Mended with a new clip.', minAgo: 28 })] } as T
    for (const form of [t, drawnSummary(t)]) {
      const b = boxes(form)
      expect(b.open.map((x) => x.key)).toEqual(['tm-0000000000n1', 'description'])
      expect(b.open.every((x) => !x.history), 'no open box is an earlier update a newer summary replaced').toBe(true)
      expect(b.earlier.map((x) => [x.key, x.unread ?? false])).toEqual([['earlier-note', true]])
      // The card's own Acknowledge reads them all: no box reads another then, and Earlier stays as it is.
      const byCard = readByCard(b)
      expect(byCard.open.every((x) => !x.ack)).toBe(true)
      expect(byCard.earlier).toEqual(b.earlier)
    }
  })

  it('a card draws as many open boxes as it holds things for him (each unread entry, an older summary under it, each question still waiting), never a box for a replaced summary: the shared cases (2026-12-06)', () => {
    const file = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../fixtures/thread-one-thing/cases.json'), 'utf8')) as { now: string; cases: Array<{ name: string; thread: T; expected: { boxes: { open: number; earlierNew: number } } }> }
    expect(file.cases.length).toBeGreaterThanOrEqual(15)
    for (const raw of file.cases) {
      const c = { ...raw, thread: named(raw.thread) }
      const card = cardView(c.thread, new Set(), { reply: true })
      const b = boxesOfCard(c.thread, card, new Set(), false, Date.parse(file.now))
      const entries = card.entries ?? []
      const things = entries.length + entries.filter((e) => e.previous).length + (card.asks ?? card.waiting).length
      expect({ open: b.open.length, earlierNew: earlierNew(b) }, c.name).toEqual(c.expected.boxes)
      expect(b.open.length, `${c.name}: one box per thing`).toBe(things)
      expect(b.open.filter((x) => x.history && !x.ack).map((x) => x.key), `${c.name}: a replaced summary is never a box with nothing to acknowledge`).toEqual([])
    }
  })

  it('a description he read that no exchange answered goes behind Earlier as an update', () => {
    const t: T = { state: 'answered', reply: 'The orchard is mowed.', replyAt: at(30), messages: [], entriesRead: { description: at(30) } } as T
    const b = boxes(t)
    expect(b.open).toEqual([])
    expect(b.earlier.map((x) => [x.kind, x.text, x.ack])).toEqual([['update', 'The orchard is mowed.', null]])
  })

  it('a decision is the first box, with no Acknowledge, and the follow-ups after it', () => {
    const t: T = {
      state: 'needs', reply: 'Paint the fence this weekend or next?', replyAt: at(30),
      messages: [msg('tm-0000000000f1', 20, 'Is the paint dry by Sunday?', { text: 'Yes, in a day.', minAgo: 18 })],
    }
    const b = boxes(t, true)
    expect(b.decision).toMatchObject({ kind: 'decision', ack: null, text: 'Paint the fence this weekend or next?', messages: [] })
    expect(b.open.map((x) => [x.key, x.kind])).toEqual([['tm-0000000000f1', 'answer']])
    expect(b.open[0].ack).not.toBeNull()
    // The question is in its own box, never again as an earlier update.
    expect(b.earlier.filter((x) => x.history)).toEqual([])
    // The node's reply that asks it, as the answer to his message: that box is the decision, no Acknowledge.
    const asks: T = { state: 'needs', reply: 'Which green, dark or light?', replyAt: at(5), replyIs: 'reply', messages: [msg('tm-0000000000f2', 6, 'Paint the fence', { text: 'Which green, dark or light?', minAgo: 5 })] }
    const d = boxes(asks, true)
    expect(d.decision).toMatchObject({ kind: 'decision', key: 'tm-0000000000f2', ack: null })
    expect(d.open).toEqual([])
  })

  it('a closed card has no Acknowledge on any box', () => {
    const t: T = { state: 'answered', closed: { by: 'node' }, messages: [msg('tm-0000000000g1', 20, 'Done with the gate?', { text: 'Yes.', minAgo: 18 })] }
    for (const b of [...boxes(t).open, ...boxes(t).earlier]) expect(b.ack).toBeNull()
  })

  it('no box with an Acknowledge is ever behind Earlier, and every message of his is in exactly one box', () => {
    const t: T = {
      state: 'working', reply: HOLD, replyAt: at(3), replyIs: 'reply',
      messages: [
        msg('tm-0000000000h1', 50, 'One?', { text: 'First.', minAgo: 49 }, { readAt: at(45) }),
        msg('tm-0000000000h2', 40, 'Two?', { text: 'Second.', minAgo: 39 }),
        msg('tm-0000000000h3', 4, 'Three?', { text: HOLD, minAgo: 3, interim: true }),
        msg('tm-0000000000h4', 1, 'Four?'),
      ],
    }
    const b = boxes(t)
    expect(b.earlier.every((x) => x.ack === null)).toBe(true)
    const ids = [...b.open, ...b.earlier].flatMap((x) => x.messages.map((m) => m.id))
    expect(ids.sort()).toEqual(t.messages.map((m) => m.id).sort())
    expect(b.open.map((x) => x.kind)).toEqual(['answer', 'holding', 'waiting'])
  })

  it('words being written go in the box of the message they answer, never another', () => {
    const t: T = { state: 'working', messages: [msg('tm-0000000000i1', 30, 'Gates?', { text: HINGES, minAgo: 29 }), msg('tm-0000000000i2', 2, 'Posts?')] }
    const { open } = liveBoxes(t)
    expect(open.map((b) => [b.key, b.kind, !!b.live])).toEqual([['tm-0000000000i1', 'answer', false], ['tm-0000000000i2', 'answer', true]])
    expect(open[0]!.text).toBe(HINGES)
  })
})

/**
 * The live words meet the boxes (threads_card_boxes with threads_card_stream): the card draws the
 * thread with the answer being written filed as the store files it (card-live-thread.ts), so the box
 * it is in is the box the stored answer takes: same key, same kind, same place (2026-12-10 live slot
 * review: no slot of its own, no copied row).
 */
const LIVE_AT = at(0)
const liveBoxes = (t: T, sid?: string) => markLive(boxes(liveRowsThread(t as never, { at: LIVE_AT }, sid).t as never))
const shape = (b: ReturnType<typeof boxes>) => b.open.map((x) => [x.key, x.kind, x.messages.map((m) => m.id), !!x.ack])
/** The thread as the store holds it after the turn: the answer under his messages it answers. */
const filed = (t: T, ids: string[], text = 'Stored words.', extra: Partial<T> = {}): T => ({ ...t, state: 'answered', reply: text, replyIs: 'reply', replyAt: LIVE_AT, ...extra, messages: t.messages.map((m) => (ids.includes(m.id) ? { ...m, answer: { text, at: LIVE_AT, part: true } } : m)) } as T)

describe('the live words meet the boxes (threads_card_boxes with threads_card_stream)', () => {
  // 2026-12-05, real use: an interim message before the tool calls and the final reply each opened the
  // thread (review r5, F3). The live box draws useLiveWords(t), which reads the session's LiveStore under the thread's id.
  const slotWords = (t: T & { id: string }, msgs: string[]) => {
    const box = liveBoxes(t).open.find((b) => !!b.live)
    const store = new LiveStore()
    store.put(liveCardsOf(msgs, false))
    return { key: box?.key, kind: box?.kind, words: store.card(t.id)?.words }
  }
  const GLASS = 'th-0a1b2c3d4e5f'
  const glass: T & { id: string } = { id: GLASS, state: 'working', messages: [msg('tm-0000000000l6', 4, 'Is the greenhouse warm enough?')] } as never
  const interim = [cardOpenLine(GLASS), 'Checking the thermometer now.', cardTagLine(GLASS, 'working')].join('\n')

  it('a later message of the turn that opens the thread again: the box of his message shows the interim words, then the final reply under them', () => {
    expect(slotWords(glass, [interim])).toEqual({ key: 'tm-0000000000l6', kind: 'answer', words: 'Checking the thermometer now.' })
    expect(slotWords(glass, [interim, cardOpenLine(GLASS)])).toEqual({ key: 'tm-0000000000l6', kind: 'answer', words: 'Checking the thermometer now.' })
    expect(slotWords(glass, [interim, [cardOpenLine(GLASS), 'It holds 14 degrees at night.', cardTagLine(GLASS)].join('\n')])).toEqual({ key: 'tm-0000000000l6', kind: 'answer', words: 'Checking the thermometer now.\n\nIt holds 14 degrees at night.' })
  })

  it('a later message with words and the line but no opening: the box of his message shows the words above that line under the ones before (review r5, F1)', () => {
    expect(slotWords(glass, [interim, 'It holds 14 degrees at night.'])).toMatchObject({ key: 'tm-0000000000l6', words: 'Checking the thermometer now.' })
    expect(slotWords(glass, [interim, ['It holds 14 degrees at night.', cardTagLine(GLASS)].join('\n')])).toEqual({ key: 'tm-0000000000l6', kind: 'answer', words: 'Checking the thermometer now.\n\nIt holds 14 degrees at night.' })
  })

  it('holding words: the answer being written takes the place of that box\'s holding words, as the stored answer does (M1)', () => {
    const t: T = { state: 'working', messages: [msg('tm-0000000000l1', 10, 'Do we have a saw for the old trees?', { text: HOLD, minAgo: 9, interim: true })] }
    expect(boxes(t).open.map((b) => b.kind)).toEqual(['holding'])
    expect(shape(liveBoxes(t))).toEqual(shape(boxes(filed(t, ['tm-0000000000l1']))))
    expect(shape(liveBoxes(t))).toEqual([['tm-0000000000l1', 'answer', ['tm-0000000000l1'], true]])
  })

  // 2026-12-06: his second question on the card waits in the queue while the turn answers the first
  // (core/org/turn-queued.ts `queued`). Both wait in one box; the words answer the first only.
  it('his later question still queued: the words under the first, the second waiting after it, as the stored answer leaves them', () => {
    const SID = 'sess-live-1'
    const q1 = msg('tm-0000000000q1', 6, 'How many seed trays for the frames?')
    const q2 = msg('tm-0000000000q2', 2, 'And which compost goes in them?')
    const t = { state: 'working', messages: [q1, q2], queued: { [SID]: [q2.id] } } as T & { queued: Record<string, string[]> }
    expect(boxes(t).open.map((b) => [b.key, b.kind, b.messages.map((m) => m.id)])).toEqual([[q1.id, 'waiting', [q1.id, q2.id]]])
    // While written, the thread stays at work for his queued question: the words under the first, the second still waiting after it.
    const after = { ...t, messages: [{ ...q1, answer: { text: 'Twelve trays.', at: LIVE_AT, part: true } } as M, q2] }
    expect(shape(liveBoxes(t, SID))).toEqual(shape(boxes(after)))
    expect(shape(liveBoxes(t, SID)).map((x) => x.slice(0, 2))).toEqual([[q1.id, 'answer'], [q2.id, 'waiting']])
    // The server says nothing waits: under his newest, as the store files a turn whose start a page cannot know (reply-part.ts turnMessages).
    expect(shape(liveBoxes(t))).toEqual(shape(boxes(filed(t, [q2.id]))))
  })

  // turnadd (lib/card-turn.ts joinTurnWords): the running turn wrote two messages for the thread.
  it('a turn of two messages, his later question queued: the box being answered gets both messages\' words joined, the queued one none', () => {
    const SID = 'sess-live-2'
    const TH = 'th-0a1b2c3d4e5f'
    const q1 = msg('tm-0000000000j1', 6, 'How many seed trays fit the cold frame?')
    const q2 = msg('tm-0000000000j2', 2, 'And which compost goes in them?')
    const t = { id: TH, state: 'working', messages: [q1, q2], queued: { [SID]: [q2.id] } } as T & { id: string; queued: Record<string, string[]> }
    const first = [cardOpenLine(TH), 'Forty trays fit.', cardTagLine(TH)].join('\n')
    const second = [cardOpenLine(TH), 'One more thing: line each tray'].join('\n')
    expect(liveCardsOf([first, second], false).get(TH)).toEqual({ thread: TH, words: 'Forty trays fit.\n\nOne more thing: line each tray', writing: true })
    expect(shape(liveBoxes(t, SID)).map((x) => [x[0], x[2]])).toEqual([[q1.id, [q1.id]], [q2.id, [q2.id]]])
    expect(liveBoxes(t, SID).open.find((b) => !!b.live)?.messages.map((m) => m.id)).toEqual([q1.id])
  })

  it('his first question on holding words, his second still queued: never the second\'s box, and the first\'s only as the store files it', () => {
    const SID = 'sess-live-1'
    const q1 = msg('tm-0000000000h1', 8, 'Do we have a saw for the old trees?', { text: HOLD, minAgo: 7, interim: true })
    const q2 = msg('tm-0000000000h2', 3, 'And is the ladder long enough?')
    const t = { state: 'working', messages: [q1, q2], queued: { [SID]: [q2.id] } } as T & { queued: Record<string, string[]> }
    expect(boxes(t).open.map((b) => [b.key, b.kind])).toEqual([[q1.id, 'holding'], [q2.id, 'waiting']])
    // The store's one rule (reply-part.ts partMessageIds; 2026-12-10 review 2, F2): a result never fills
    // the first's holding words while a newer message of his there still waits (mayFillHeld), so the
    // words are the node's own update, the first keeping its holding words and the second waiting.
    const known = liveBoxes(t, SID)
    expect(shape(known)).toEqual(shape(boxes(filed(t, []))))
    expect(known.open.filter((b) => !!b.live).map((b) => b.key)).toHaveLength(1)
    expect(known.open.filter((b) => !!b.live).map((b) => b.key)).not.toContain(q1.id)
    expect(known.open.filter((b) => !!b.live).map((b) => b.key)).not.toContain(q2.id)
    // Today's rule picked the newest: the second question's box, the first keeping its holding words.
    expect(shape(liveBoxes(t))).toEqual(shape(boxes(filed(t, [q2.id]))))
    expect(liveBoxes(t).open.find((b) => !!b.live)?.key).toBe(q2.id)
  })

  it('no message of his waits: the node\'s own update, as the stored card draws it (M6)', () => {
    const t: T = { state: 'answered', messages: [msg('tm-0000000000l2', 10, 'Is the gate primed?', { text: 'Yes.', minAgo: 9 }, { readAt: at(8) })] }
    expect(liveAnswers(t as never, undefined)).toEqual([])
    const live = liveBoxes(t)
    const stored = boxes(filed(t, []))
    expect(shape(live)).toEqual(shape(stored))
    expect(live.open.find((b) => !!b.live)?.kind).toBe(stored.open[stored.open.length - 1]!.kind)
  })

  it('his message behind Earlier (a plain reaction): the answer under it, in the box its stored answer takes', () => {
    const t: T = {
      state: 'answered',
      messages: [msg('tm-0000000000l3', 30, 'Which oil for the hinges?', { text: 'The light machine oil.', minAgo: 29 }, { readAt: at(28) }), msg('tm-0000000000l4', 20, 'ok, thanks')],
    }
    expect(liveAnswers(t as never, undefined).map((m) => m.id)).toEqual(['tm-0000000000l4'])
    expect(shape(liveBoxes(t))).toEqual(shape(boxes(filed(t, ['tm-0000000000l4']))))
    expect(liveBoxes(t).open.map((x) => x.key)).toContain('tm-0000000000l4')
  })

  it('the stored answer takes the words\' place in the same box (its key), so the row is never drawn anew', () => {
    const before: T = { state: 'working', messages: [msg('tm-0000000000l5', 3, 'Are the posts in?')] }
    const live = liveBoxes(before).open.find((b) => !!b.live)!
    const stored = boxes(filed(before, ['tm-0000000000l5'], 'All twelve, set in gravel.')).open.find((x) => x.key === live.key)!
    expect(stored).toMatchObject({ key: live.key, kind: live.kind, text: 'All twelve, set in gravel.' })
  })

  it('the end line is never read: the box is the answer until the store writes (2026-12-10 brief, rule 2)', () => {
    const t: T = { state: 'working', messages: [msg('tm-0000000000l7', 3, 'Is the shed roof sound?')] }
    expect(liveBoxes(t).open.map((b) => [b.kind, !!b.live, b.text])).toEqual([['answer', true, '']])
  })
})

describe('Show in chat finds his message in the session history', () => {
  it('exactly his words, nearest in time, within ten minutes; a prefix or another message never', async () => {
    const { chatIndexOf } = await import('../../web/src/components/org/thread-chat-jump')
    const rows = [
      { role: 'user' as const, text: 'Paint the gate', timestamp: at(30) },
      { role: 'assistant' as const, text: 'Painted.', timestamp: at(29) },
      { role: 'user' as const, text: 'Paint the gate', timestamp: at(3) },
      { role: 'user' as const, text: 'Paint the gate\n\n/tmp/picture.png', timestamp: at(1) },
    ]
    expect(chatIndexOf(rows, { text: 'Paint the gate', at: at(3) })).toBe(2)
    expect(chatIndexOf(rows, { text: 'Paint the gate', at: at(31) })).toBe(0)
    // Exactly his words, never a prefix either way (review round 1, S4): a longer row of the chat
    // that begins with them, or a short earlier row ("ok") his longer message begins with, is not it.
    expect(chatIndexOf(rows.slice(3), { text: 'Paint the gate', at: at(1) })).toBeNull()
    expect(chatIndexOf([{ role: 'user' as const, text: 'ok', timestamp: at(2) }], { text: 'ok, and the fence too', at: at(2) })).toBeNull()
    // Spacing is the chat's own normalisation: the same words still match.
    expect(chatIndexOf(rows, { text: '  Paint   the\ngate ', at: at(3) })).toBe(2)
    // No time to tell rows of the same words apart: not found, never the first one.
    expect(chatIndexOf(rows, { text: 'Paint the gate', at: 'not a time' })).toBeNull()
    expect(chatIndexOf(rows, { text: 'Paint the fence', at: at(3) })).toBeNull()
    expect(chatIndexOf(rows, { text: 'Paint the gate', at: at(60) })).toBeNull()
    expect(chatIndexOf(rows, { text: '  ', at: at(3) })).toBeNull()
  })

  // Review round 2, R2-2: the one match the server takes (thread-row-words.ts rowMatches), so what
  // Walnut put around his words on either side never hides his row.
  it('a filed message with the composer\'s framing, one with a picture, one with a hint after his words: each finds its row', async () => {
    const { chatIndexOf } = await import('../../web/src/components/org/thread-chat-jump')
    const { backToThreadLine } = await import('../../src/lib/composed-framing')
    const { attachmentHeaderBlock } = await import('../../src/lib/attachment-headers')
    const { renderHintBlock } = await import('../../src/core/hints/hint-format')
    const words = 'Is the barn roof dry after the rain?'
    const row = (text: string, raw?: string) => ({ role: 'user' as const, text, timestamp: at(2), ...(raw ? { rawText: raw } : {}) })
    // Framed: the filed message keeps the framing line, the chat row does not.
    const framed = `${backToThreadLine('Barn repairs')}\n\n${words}`
    expect(chatIndexOf([row(words)], { text: framed, at: at(2) })).toBe(0)
    // A picture: its header leads the row as the model got it.
    const pic = '/tmp/barn/roof.png'
    expect(chatIndexOf([row(words, `${attachmentHeaderBlock('images', [pic])}${words}`)], { text: words, images: [pic], at: at(2) })).toBe(0)
    // A picture alone: matched by the picture.
    expect(chatIndexOf([row('', attachmentHeaderBlock('images', [pic]))], { text: '', images: [pic], at: at(2) })).toBe(0)
    // A hint after his words, in the raw row only.
    expect(chatIndexOf([row(words, `${words}\n\n${renderHintBlock('threads', 'Walnut text of the threads hint.')}`)], { text: words, at: at(2) })).toBe(0)
    // And still never another message.
    expect(chatIndexOf([row(words)], { text: 'Is the barn door shut?', at: at(2) })).toBeNull()
  })
})
