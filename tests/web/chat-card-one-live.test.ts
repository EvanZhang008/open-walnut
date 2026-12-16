/**
 * One live card per thread in one chat (web/src/components/sessions/chat-card-fold.ts), 2026-12-16 QA on
 * production: one decision drawn as two white "Needs you" cards, each with Acknowledge (a Stop hook refused
 * the reply, the session wrote it again in the same turn), and two cards of one thread from two replies,
 * the older one not greyed. Each is reproduced here on the rule that draws it (partStandingOf), then folded
 * by place: the older card asks nothing, the newest asks once, and what the older asked moves to it.
 *
 * The guard walks every way two cards of one thread can be drawn in one chat (each source of a chat card
 * row: a saved row, a streaming row, a rewrite in the same turn, a later turn, a merge, a light row) and
 * fails when two carry keys. And his Acknowledge's Undo: there after a reload while in reach, gone after
 * it with or without one (pressUndoOf). Invented garden data.
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { OrgThread } from '../../web/src/api/org-threads'
import { cardAsksOf, cardFolds, drawnCardsStore, foldedAcksOf, liveStandingOf, newerCardDrawn, olderCardsOf, type DrawnCard } from '../../web/src/components/sessions/chat-card-fold'
import { partStandingOf, pressUndoOf, type PartFoot, type PartStanding } from '../../web/src/components/sessions/chat-thread-card-model'
import { SEEN_UNDO_MS } from '../../src/core/org/card-seen'

const NOW = Date.parse('2026-12-16T09:00:00.000Z')
const SID = 'sess-garden-live'
const T_ID = 'th-00000000ce01'
const MERGED = 'th-00000000ce02'
const EMPTY: ReadonlySet<string> = new Set()
const iso = (ms: number) => new Date(ms).toISOString()
const at = (min: number) => iso(NOW - min * 60_000)

const ASKED = at(30)
/** The refused reply's row, then its rewrite 5 s later in the same turn (the Stop hook's blocking error between). */
const REFUSED_AT = at(29)
const REWRITE_AT = iso(Date.parse(REFUSED_AT) + 5_000)
/** The turn's end, a moment after the rewrite: the turn's mark is placed on its last row (turn-wrote.ts), the rewrite. */
const END_AT = iso(Date.parse(REWRITE_AT) + 1_200)
const WORDS = 'Decide: mulch the strawberry bed with straw now, or wait for the last frost? I suggest straw now: the runners are out and the soil is warm.'

type Msg = { id: string; at: string; text: string; answer?: { at: string; text: string; filedAt?: string } }
function thread(messages: Msg[], extra: Record<string, unknown> = {}): OrgThread {
  return {
    id: T_ID, title: 'Strawberry mulch', titled: true, state: 'needs', createdAt: at(120), updatedAt: at(1), by: 'agent',
    messages: messages.map((m) => ({ id: m.id, at: m.at, text: m.text, via: 'chat', sid: SID, ...(m.answer ? { answer: { ...m.answer, part: true, sid: SID } } : {}) })),
    ...extra,
  } as unknown as OrgThread
}
const closed = (words: string) => ({ words, closed: true })
const drawn = (at: number, standing: PartStanding | null, words = WORDS, thread = T_ID, done = true): DrawnCard => ({ thread, at, closed: done, words, standing })

/** What each card of `cards` (one chat) draws: folded or live, and whether it carries any key (Reply or Acknowledge). */
function keysOf(cards: DrawnCard[]): Array<{ folded: boolean; keys: boolean }> {
  const store = drawnCardsStore()
  cards.forEach((c, i) => store.set(`k${i}`, c))
  return cards.map((c) => {
    const folded = cardFolds(newerCardDrawn(store.cards(), c), false)
    const asks = cardAsksOf(folded)
    // A card with no end line has no keys yet (its standing waits for it); a finished one has a Reply at least.
    return { folded, keys: c.closed && (asks.reply || asks.ack) }
  })
}

describe('1: a reply a Stop hook refused and its rewrite in the same turn (QA r8)', () => {
  it('today, a summary box: each row finds the one box by its words, so both cards stand `ack`, white, each with Acknowledge', () => {
    // The node's own summary holds the words, filed at the turn's end: neither row has an answer filed at its time.
    const t = thread([{ id: 'tm-00000000ce11', at: at(60), text: 'Plan the strawberry bed.', answer: { at: at(59), text: 'Started.' } }], { reply: WORDS, replyAt: END_AT })
    const refused = partStandingOf(t, EMPTY, NOW, { at: REFUSED_AT, streaming: false }, closed(WORDS))
    const rewrite = partStandingOf(t, EMPTY, NOW, { at: REWRITE_AT, streaming: false, turnAt: END_AT }, closed(WORDS))
    expect(refused.foot).toBe('ack')
    expect(rewrite.foot).toBe('ack')
    expect(refused.answer?.box).toBe(rewrite.answer?.box)
    // Folded by place: the refused row's card asks nothing; the rewrite alone asks, and its press reads the one box once.
    const cards = [drawn(Date.parse(REFUSED_AT), refused), drawn(Date.parse(REWRITE_AT), rewrite)]
    expect(keysOf(cards)).toEqual([{ folded: true, keys: false }, { folded: false, keys: true }])
    expect(foldedAcksOf(rewrite.answer!.ack, olderCardsOf(cards, cards[1]!))).toEqual([])
  })

  it('today, an answer to his message read from the first row: the first card stands `ack`, the rewrite `updated` (the order QA saw inverted); the rewrite takes the box over', () => {
    // The store files his message's answer once, at the refused row's own time, and stamps it after the turn.
    const t = thread([{ id: 'tm-00000000ce12', at: ASKED, text: 'Mulch the strawberries?', answer: { at: REFUSED_AT, text: WORDS, filedAt: iso(Date.parse(END_AT) + 1_000) } }])
    const refused = partStandingOf(t, EMPTY, NOW, { at: REFUSED_AT, streaming: false }, closed(WORDS))
    const rewrite = partStandingOf(t, EMPTY, NOW, { at: REWRITE_AT, streaming: false, turnAt: END_AT }, closed(WORDS))
    expect(refused.foot).toBe('ack')
    // Found by neither time, and by its words only for an answer written at or after its own row: "Updated", a newer box exists.
    expect(rewrite.foot).toBe('updated')
    expect(rewrite.answer).toBeNull()
    const cards = [drawn(Date.parse(REFUSED_AT), refused), drawn(Date.parse(REWRITE_AT), rewrite)]
    expect(keysOf(cards)).toEqual([{ folded: true, keys: false }, { folded: false, keys: true }])
    // The newest card takes over the box of the older card with the very same words: it asks the decision once.
    const live = liveStandingOf(rewrite, WORDS, olderCardsOf(cards, cards[1]!))
    expect(live).toBe(refused)
    expect(live?.answer?.ack).toEqual({ id: 'tm-00000000ce12', at: REFUSED_AT })
  })

  it('words that differ never take another card\'s box; a card that found its own box keeps it', () => {
    const own: PartStanding = { answer: null, foot: 'updated' }
    const older = [drawn(1, { answer: { box: 'b1', ack: { id: 'b1', at: at(5) } }, foot: 'ack' }, 'Water the beans first.')]
    expect(liveStandingOf(own, WORDS, older)).toBe(own)
    const mine: PartStanding = { answer: { box: 'b2', ack: { id: 'b2', at: at(4) } }, foot: 'ack' }
    expect(liveStandingOf(mine, 'Water the beans first.', older)).toBe(mine)
    // No standing yet (still written): nothing taken over.
    expect(liveStandingOf(null, WORDS, older)).toBeNull()
  })
})

describe('2: two cards of one thread from two replies, the older not greyed (QA WebKit r6, Chromium r10)', () => {
  it('today, the newer reply\'s words in no box (not on the card): nothing replaced the older box, so it stays `ack`, white with its keys', () => {
    const t = thread([{ id: 'tm-00000000ce13', at: ASKED, text: 'Mulch the strawberries?', answer: { at: REFUSED_AT, text: WORDS } }])
    const older = partStandingOf(t, EMPTY, NOW, { at: REFUSED_AT, streaming: false }, closed(WORDS))
    const NEWER = 'The straw came; I spread it this morning.'
    const newer = partStandingOf(t, EMPTY, NOW, { at: at(10), streaming: false }, closed(NEWER))
    expect(older.foot).toBe('ack')
    expect(newer.foot).toBe('missing')
    // Folded by place: the older asks nothing; the newer card's Acknowledge (its seen mark) reads the older box too.
    const cards = [drawn(Date.parse(REFUSED_AT), older), drawn(Date.parse(at(10)), newer, NEWER)]
    expect(keysOf(cards)).toEqual([{ folded: true, keys: false }, { folded: false, keys: true }])
    expect(liveStandingOf(newer, NEWER, olderCardsOf(cards, cards[1]!))).toBe(newer)
    expect(foldedAcksOf(null, olderCardsOf(cards, cards[1]!))).toEqual([{ id: 'tm-00000000ce13', at: REFUSED_AT }])
  })

  it('two open boxes (an answer and the summary): the newer card\'s press reads both, its own first', () => {
    const a1 = { id: 'tm-00000000ce14', at: at(20) }
    const a2 = { id: 'description', at: at(10) }
    const older = [drawn(Date.parse(at(20)), { answer: { box: a1.id, ack: a1 }, foot: 'ack' }, 'Straw or pine needles?')]
    expect(foldedAcksOf(a2, older)).toEqual([a1])
    // The same box twice (a rewrite): read once.
    expect(foldedAcksOf(a1, older)).toEqual([])
    // A box read already, or a card that asks nothing: nothing to add.
    expect(foldedAcksOf(a2, [drawn(1, { answer: { box: a1.id, ack: null }, foot: 'read', how: 'read' })])).toEqual([])
  })
})

describe('guard: in one chat, at most one card of a thread carries keys, whatever made the two', () => {
  const FOOTS: PartFoot[] = ['ack', 'read', 'replaced', 'updated', 'kept', 'missing']
  const T0 = Date.parse(at(20))
  const T1 = Date.parse(at(10))
  const st = (foot: PartFoot): PartStanding => ({ answer: foot === 'updated' || foot === 'missing' ? null : { box: 'b', ack: foot === 'ack' ? { id: 'b', at: at(20) } : null }, foot })
  /** Every source of a chat card row a second card of the thread can come from, as the chat draws it. */
  const SOURCES: Record<string, (older: PartStanding, newer: PartStanding) => DrawnCard[]> = {
    'a rewrite in the same turn (Stop hook refused the first)': (o, n) => [drawn(T0, o), drawn(T0 + 5_000, n)],
    'two replies in two turns': (o, n) => [drawn(T0, o), drawn(T1, n, 'Other words.')],
    'a newer reply still streaming, then its end line': (o, n) => [drawn(T0, o), drawn(Number.POSITIVE_INFINITY, n)],
    'a thread merged into this one since (its card follows it)': (o, n) => [drawn(T0, o, WORDS, T_ID), drawn(T1, n, WORDS, T_ID)],
    'a light row then a full card': (o, n) => [drawn(T0, o, 'Working on it.'), drawn(T1, n)],
    'three writes of one decision': (o, n) => [drawn(T0, o), drawn(T0 + 5_000, o), drawn(T1, n)],
  }
  for (const [source, make] of Object.entries(SOURCES)) {
    it(source, () => {
      for (const a of FOOTS) for (const b of FOOTS) {
        const cards = make(st(a), st(b))
        const keyed = keysOf(cards).filter((c) => c.keys).length
        expect(keyed, `${source}: older ${a}, newer ${b}`).toBe(1)
        // Only the newest card is live.
        expect(keysOf(cards).at(-1)!.keys, `${source}: older ${a}, newer ${b}`).toBe(true)
      }
    })
  }

  it('another thread\'s card never folds a card; a newer card with no end line folds nothing yet (one keyed at a time)', () => {
    const cards = [drawn(T0, st('ack')), drawn(T1, st('ack'), WORDS, MERGED)]
    expect(keysOf(cards).map((c) => c.keys)).toEqual([true, true])
    const streaming = [drawn(T0, st('ack')), drawn(Number.POSITIVE_INFINITY, null, WORDS, T_ID, false)]
    expect(keysOf(streaming).filter((c) => c.keys).length).toBe(1)
  })

  it('every chat card is drawn through ChatCardPieces inside the chat history, which gives the drawn-cards store', () => {
    const web = join(__dirname, '../../web/src/components/sessions')
    const src = (f: string) => readFileSync(join(web, f), 'utf8')
    expect(src('chat-cards.tsx').match(/<ChatThreadCard\b/g)?.length).toBe(1)
    expect(src('SessionChatHistory.tsx')).toMatch(/<DrawnCardsContext\.Provider value=\{drawnCards\}>/)
    // The card's keys come only through what it asks, and its fold only from its place.
    const card = src('chat-thread-card.tsx')
    expect(card).toMatch(/const folded = cardFolds\(cardsDrawn\.newer, !!reply\.row\);/)
    expect(card).toMatch(/const boxAck = asks\.ack \? ack : null;/)
    expect(card).toMatch(/const replyKey = asks\.reply \? reply\.key : null;/)
  })
})

describe('3: his Acknowledge\'s Undo, on a reload or not (pressUndoOf)', () => {
  const PRESSED_AT = iso(NOW - 60_000)
  const pressed = thread([], { ackUndo: [{ at: PRESSED_AT, boxes: ['description'] }] })
  const readByPress: PartStanding = { answer: { box: 'description', ack: null, ackId: 'description' }, foot: 'read', how: 'acknowledged' }

  it('a press made here: its Undo while in reach, gone after SEEN_UNDO_MS without a reload', () => {
    const press = { ack: { id: 'description', at: at(30) }, undoAt: PRESSED_AT }
    expect(pressUndoOf(press, readByPress, pressed, undefined, NOW)).toEqual({ at: PRESSED_AT, boxes: ['description'] })
    expect(pressUndoOf(press, readByPress, pressed, undefined, Date.parse(PRESSED_AT) + SEEN_UNDO_MS + 30_000)).toBeNull()
    // Not filed yet by the server: no Undo to offer.
    expect(pressUndoOf({ ack: press.ack }, readByPress, pressed, undefined, NOW)).toBeNull()
    // A press that read the folded cards' boxes too takes them all back.
    expect(pressUndoOf({ ...press, boxes: ['description', 'tm-00000000ce15'] }, readByPress, pressed, undefined, NOW)?.boxes).toEqual(['description', 'tm-00000000ce15'])
  })

  it('after a reload (no press here): the server\'s record of the press that read this box, while in reach; after it, none', () => {
    expect(pressUndoOf(undefined, readByPress, pressed, undefined, NOW)).toEqual({ at: PRESSED_AT, boxes: ['description'] })
    expect(pressUndoOf(undefined, readByPress, pressed, undefined, Date.parse(PRESSED_AT) + SEEN_UNDO_MS)).toBeNull()
    // The server said it came too late: offered no more.
    expect(pressUndoOf(undefined, readByPress, pressed, { undoGone: true }, NOW)).toBeNull()
  })

  it('no Undo for a box read another way, a box not read, or a record of other boxes', () => {
    expect(pressUndoOf(undefined, { ...readByPress, how: 'read' }, pressed, undefined, NOW)).toBeNull()
    expect(pressUndoOf(undefined, { answer: { box: 'description', ack: { id: 'description', at: at(30) }, ackId: 'description' }, foot: 'ack' }, pressed, undefined, NOW)).toBeNull()
    expect(pressUndoOf(undefined, readByPress, thread([], { ackUndo: [{ at: PRESSED_AT, boxes: ['tm-00000000ce16'] }] }), undefined, NOW)).toBeNull()
  })

  it('the model finds the record for a box read by his press: its ack id rides on the standing', () => {
    const t = thread([{ id: 'tm-00000000ce17', at: at(60), text: 'Plan the strawberry bed.', answer: { at: at(59), text: 'Started.' } }], {
      reply: WORDS, replyAt: at(20), entriesRead: { description: at(20) }, ackUndo: [{ at: PRESSED_AT, boxes: ['description'] }],
    })
    const s = partStandingOf(t, EMPTY, NOW, { at: at(20), streaming: false }, closed(WORDS))
    expect(s.foot).toBe('read')
    expect(s.how).toBe('acknowledged')
    expect(pressUndoOf(undefined, s, t, undefined, NOW)).toEqual({ at: PRESSED_AT, boxes: ['description'] })
  })
})
