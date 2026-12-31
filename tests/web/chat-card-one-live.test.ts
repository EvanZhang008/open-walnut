/**
 * Two cards of one thread in one chat (web/src/components/sessions/chat-card-fold.ts). Two shapes are
 * covered: one decision drawn as two white "Needs you" cards, each with Acknowledge (a Stop hook refuses
 * the reply, the session writes it again in the same turn), and two cards of one thread from two replies,
 * the older one not greyed. Each is built here on the rule that draws it (partStandingOf), then checked
 * against the fold rule: only the user's Acknowledge may fold a card, and then only one whose very words
 * a newer card shows; any other older card stays where it is with its own words and keys, an unacknowledged
 * duplicate too, so nothing unread is hidden. A card's Acknowledge reads only what it shows.
 *
 * The guard walks every way two cards of one thread can be drawn in one chat (each source of a chat card
 * row: a saved row, a streaming row, a rewrite in the same turn, a later turn, a merge, a light row, an
 * older card with other open words) and fails when a card the user has not acknowledged folds or loses its
 * keys, or when an Acknowledge would read a folded card's box. It also covers the Undo of an Acknowledge:
 * there after a reload while in reach, only for a press made on this card, gone after it with or without
 * one (pressUndoOf). Invented garden data.
 *
 * A refused reply and its rewrite in one turn come to the fold model only when the refused row is drawn at
 * all: short words before the turn's answer sit in its "Worked for" fold (fold-rows.ts joinsQuiet), live and
 * after a reload alike (turn-shape.ts watchedTurn), so the chat draws the rewrite's card alone until the user opens
 * the fold. Section 1b walks that turn rule and the fold model together (chat-thread-card-one-live.spec.ts).
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { OrgThread } from '../../web/src/api/org-threads'
import * as fold from '../../web/src/components/sessions/chat-card-fold'
import { cardAsksOf, cardFolds, foldsUnder, liveStandingOf, newerCardsOf, olderCardsOf, pressHolds, sameWords, type DrawnCard } from '../../web/src/components/sessions/chat-card-fold'
import { PRESS_MARK_SLACK_MS, partStandingOf, pressNames, pressUndoOf, type PartFoot, type PartStanding } from '../../web/src/components/sessions/chat-thread-card-model'
import { HUMAN_BY, SEEN_UNDO_MS } from '../../src/core/org/card-seen'
import { pressedReplies, withRepliesPressed } from '../../src/core/org/thread-press-replies'
import { status5Of } from '../../src/core/org/thread-status5'
import { isNarration, joinsQuiet, placeRead } from '../../web/src/components/sessions/fold-rows'
import { shapeTurns, watchedTurn } from '../../web/src/utils/turn-shape'
import { isHistorySentRow, isHistoryUserTurn } from '../../src/lib/history-turn-window'

const NOW = Date.parse('2026-12-16T09:00:00.000Z')
const SID = 'sess-garden-live'
const T_ID = 'th-00000000ce01'
const OTHER = 'th-00000000ce02'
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
const OTHER_WORDS = 'The straw came; I spread it this morning.'

type Msg = { id: string; at: string; text: string; answer?: { at: string; text: string; filedAt?: string } }
function thread(messages: Msg[], extra: Record<string, unknown> = {}): OrgThread {
  return {
    id: T_ID, title: 'Strawberry mulch', titled: true, state: 'needs', createdAt: at(120), updatedAt: at(1), by: 'agent',
    messages: messages.map((m) => ({ id: m.id, at: m.at, text: m.text, via: 'chat', sid: SID, ...(m.answer ? { answer: { ...m.answer, part: true, sid: SID } } : {}) })),
    ...extra,
  } as unknown as OrgThread
}
const closed = (words: string) => ({ words, closed: true })

/** A card as the chat draws it before the store: its own standing, its words, light or not. */
interface Drawn { at: number; own: PartStanding | null; words: string; thread?: string; light?: boolean; done?: boolean; /** His own mark on this card (card-seen.ts), its Undo out of reach. */ mark?: boolean }
/** As the card asks it: his mark on it, and no box of it open again since. */
const ackedOf = (c: Pick<Drawn, 'mark'>, s: PartStanding | null) => s?.foot !== 'ack' && !!c.mark
/** What each card of one chat draws, as chat-thread-card.tsx reads the store: oldest first, each standing from the cards above it. */
function chat(cards: Drawn[]) {
  const order = cards.map((c, i) => ({ c, i })).sort((a, b) => a.c.at - b.c.at)
  const put: DrawnCard[] = []
  const standing = new Map<number, PartStanding | null>()
  for (const { c, i } of order) {
    const me = { thread: c.thread ?? T_ID, at: c.at }
    const s = liveStandingOf(c.own, c.words, olderCardsOf(put, me))
    standing.set(i, s)
    put.push({ thread: me.thread, at: c.at, closed: c.done ?? true, words: c.words, standing: s })
  }
  return cards.map((c, i) => {
    const s = standing.get(i) ?? null
    const newer = newerCardsOf(put, { thread: c.thread ?? T_ID, at: c.at })
    const folded = cardFolds(foldsUnder({ ackedAt: ackedOf(c, s) ? at(24 * 60) : null, words: c.words }, newer, NOW), false)
    const asks = cardAsksOf(folded)
    const finished = c.done ?? true
    return { folded, standing: s, keys: finished && (asks.reply || asks.ack), newer, words: c.words }
  })
}

describe('1: a reply a Stop hook refused and its rewrite in the same turn (QA r8)', () => {
  it('today, a summary box: each row finds the one box by its words, so both stand `ack` and stay; his Acknowledge on the first folds it', () => {
    const t = thread([{ id: 'tm-00000000ce11', at: at(60), text: 'Plan the strawberry bed.', answer: { at: at(59), text: 'Started.' } }], { reply: WORDS, replyAt: END_AT })
    const refused = partStandingOf(t, EMPTY, NOW, { at: REFUSED_AT, streaming: false }, closed(WORDS))
    const rewrite = partStandingOf(t, EMPTY, NOW, { at: REWRITE_AT, streaming: false, turnAt: END_AT }, closed(WORDS))
    expect(refused.foot).toBe('ack')
    expect(rewrite.foot).toBe('ack')
    expect(refused.answer?.box).toBe(rewrite.answer?.box)
    const [a, b] = chat([{ at: Date.parse(REFUSED_AT), own: refused, words: WORDS }, { at: Date.parse(REWRITE_AT), own: rewrite, words: WORDS }])
    expect([a!.folded, b!.folded]).toEqual([false, false])
    expect(b!.standing?.answer?.ack).toEqual(rewrite.answer?.ack)
    // One box: his press on either closes it for both, and only the one he pressed folds.
    const read: PartStanding = { answer: { box: 'description', ack: null }, foot: 'read', how: 'acknowledged' }
    const after = (pressed: number) => chat([REFUSED_AT, REWRITE_AT].map((x, i) => ({ at: Date.parse(x), own: read, words: WORDS, mark: i === pressed }))).map((c) => c.folded)
    expect(after(0)).toEqual([true, false])
    expect(after(1)).toEqual([false, false])
  })

  it('today, an answer read from the first row: the first stands `ack`, the rewrite `updated` (the order QA saw inverted); the rewrite takes the box over', () => {
    // The store files his message's answer once, at the refused row's own time, and stamps it after the turn.
    const t = thread([{ id: 'tm-00000000ce12', at: ASKED, text: 'Mulch the strawberries?', answer: { at: REFUSED_AT, text: WORDS, filedAt: iso(Date.parse(END_AT) + 1_000) } }])
    const refused = partStandingOf(t, EMPTY, NOW, { at: REFUSED_AT, streaming: false }, closed(WORDS))
    const rewrite = partStandingOf(t, EMPTY, NOW, { at: REWRITE_AT, streaming: false, turnAt: END_AT }, closed(WORDS))
    expect(refused.foot).toBe('ack')
    // Found by neither time, and by its words only for an answer written at or after its own row: "Updated".
    expect(rewrite.foot).toBe('updated')
    expect(rewrite.answer).toBeNull()
    const [a, b] = chat([{ at: Date.parse(REFUSED_AT), own: refused, words: WORDS }, { at: Date.parse(REWRITE_AT), own: rewrite, words: WORDS }])
    expect(b!.standing).toBe(refused)
    expect(b!.standing?.answer?.ack).toEqual({ id: 'tm-00000000ce12', at: REFUSED_AT })
    expect([a!.folded, b!.folded]).toEqual([false, false])
  })

  it('words that differ never take another card\'s box; a card that found its own box keeps it', () => {
    const own: PartStanding = { answer: null, foot: 'updated' }
    const older: DrawnCard[] = [{ thread: T_ID, at: 1, closed: true, words: 'Water the beans first.', standing: { answer: { box: 'b1', ack: { id: 'b1', at: at(5) } }, foot: 'ack' } }]
    expect(liveStandingOf(own, WORDS, older)).toBe(own)
    const mine: PartStanding = { answer: { box: 'b2', ack: { id: 'b2', at: at(4) } }, foot: 'ack' }
    expect(liveStandingOf(mine, 'Water the beans first.', older)).toBe(mine)
    expect(liveStandingOf(null, WORDS, older)).toBeNull()
  })
})

describe('1b: the refused reply\'s row in its turn, on a reload and live', () => {
  const LONG = `${WORDS}\n\n- Straw: keeps the berries clean.\n- Wait: no frost on the flowers.`
  /** His ask, the reply a Stop hook refused, the hook's note the CLI put in, the rewrite. */
  const rows = (words: string) => [
    { role: 'user' as const, text: 'Mulch the strawberries?' },
    { role: 'assistant' as const, text: words },
    { role: 'user' as const, injected: true, text: 'Stop hook feedback:\nName the bed you mean before you send.' },
    { role: 'assistant' as const, text: words },
  ]
  for (const [name, words] of [['short words (narration)', WORDS], ['words with a list (not narration)', LONG]] as const) {
    it(name, () => {
      const msgs = rows(words)
      const [turn, ...more] = shapeTurns(msgs, { isSent: isHistorySentRow, isPerson: isHistoryUserTurn, isCleanNoAction: () => false, streaming: false })
      expect(more).toEqual([])
      expect(turn!.kind).toBe('answered')
      expect(turn!.answer).toBe(3)
      for (const [how, t] of [['reload', turn!], ['live', watchedTurn(turn!, msgs)]] as const) {
        const quiet = (g: number) => joinsQuiet(placeRead(t, g, { role: 'reads', labelled: false, narration: isNarration(msgs[g]!.text), forcedOpen: false, personAt: 0, liveBeforeEnd: false }))
        // The spec's shape: short words fold into the turn's fold; words with a list stay drawn.
        expect(quiet(1), `${name}, ${how}`).toBe(isNarration(words))
        // Drawn by the turn rule and not acknowledged: each keeps its keys.
        const own: PartStanding = { answer: { box: 'description', ack: { id: 'description', at: END_AT } }, foot: 'ack' }
        const drawn: Drawn[] = [1, 3].filter((g) => !quiet(g)).map((g) => ({ at: g === 1 ? Date.parse(REFUSED_AT) : Date.parse(REWRITE_AT), own, words }))
        const cards = chat(drawn)
        expect(cards.filter((c) => c.keys).length, `${name}, ${how}`).toBe(drawn.length)
        expect(cards.at(-1)!.folded).toBe(false)
      }
    })
  }
})

describe('2: two cards of one thread from two replies, the older not greyed (QA WebKit r6, Chromium r10)', () => {
  it('today, the newer reply\'s words in no box: the older box stays open (`ack`); other words he has not seen, so it stays a live card with its keys', () => {
    const t = thread([{ id: 'tm-00000000ce13', at: ASKED, text: 'Mulch the strawberries?', answer: { at: REFUSED_AT, text: WORDS } }])
    const older = partStandingOf(t, EMPTY, NOW, { at: REFUSED_AT, streaming: false }, closed(WORDS))
    const newer = partStandingOf(t, EMPTY, NOW, { at: at(10), streaming: false }, closed(OTHER_WORDS))
    expect(older.foot).toBe('ack')
    expect(newer.foot).toBe('missing')
    const [a, b] = chat([{ at: Date.parse(REFUSED_AT), own: older, words: WORDS }, { at: Date.parse(at(10)), own: newer, words: OTHER_WORDS }])
    expect(a!.folded).toBe(false)
    expect(a!.standing?.answer?.ack).toEqual({ id: 'tm-00000000ce13', at: REFUSED_AT })
    expect(b!.folded).toBe(false)
    // The newer card takes nothing of the older: its words differ.
    expect(b!.standing).toBe(newer)
  })

  it('the older box replaced or read, the newer card with other words: it stays where it is (2026-12-23)', () => {
    for (const foot of ['replaced', 'read', 'updated', 'kept', 'missing'] as PartFoot[]) {
      const [a] = chat([{ at: 1, own: { answer: null, foot }, words: WORDS }, { at: 2, own: { answer: { box: 'b', ack: { id: 'b', at: at(1) } }, foot: 'ack' }, words: OTHER_WORDS }])
      expect(a!.folded, foot).toBe(false)
    }
  })
})

describe('guard: in one chat, only a card he acknowledged folds, and only under its own words again, whatever made the two cards', () => {
  const FOOTS: PartFoot[] = ['ack', 'read', 'replaced', 'updated', 'kept', 'missing']
  const T0 = Date.parse(at(20))
  const T1 = Date.parse(at(10))
  const st = (foot: PartFoot, box = 'b'): PartStanding => ({ answer: foot === 'updated' || foot === 'missing' ? null : { box, ack: foot === 'ack' ? { id: box, at: at(20) } : null }, foot })
  /** Every source of a chat card row a second card of the thread can come from, as the chat draws it. */
  const SOURCES: Record<string, (older: PartFoot, newer: PartFoot) => Drawn[]> = {
    'a rewrite in the same turn (Stop hook refused the first): the same words': (o, n) => [{ at: T0, own: st(o), words: WORDS }, { at: T0 + 5_000, own: st(n), words: WORDS }],
    'two replies in two turns': (o, n) => [{ at: T0, own: st(o, 'b1'), words: WORDS }, { at: T1, own: st(n, 'b2'), words: OTHER_WORDS }],
    'an older card with different open words': (o, n) => [{ at: T0, own: st(o, 'b1'), words: 'Net the blueberries this week?' }, { at: T1, own: st(n, 'b2'), words: WORDS }],
    'a newer reply still streaming (no end line yet)': (o, n) => [{ at: T0, own: st(o), words: WORDS }, { at: Number.POSITIVE_INFINITY, own: n === 'ack' ? null : null, words: WORDS, done: false }],
    'a newer reply streamed, its end line come': (o, n) => [{ at: T0, own: st(o), words: WORDS }, { at: Number.POSITIVE_INFINITY, own: st(n), words: WORDS }],
    'a thread merged into this one since (its card follows it)': (o, n) => [{ at: T0, own: st(o, 'b1'), words: WORDS }, { at: T1, own: st(n, 'b2'), words: OTHER_WORDS }],
    'a light row then a full card': (o, n) => [{ at: T0, own: st(o), words: 'Working on it.', light: true }, { at: T1, own: st(n), words: WORDS }],
    'one decision asked twice in other words': (o, n) => [{ at: T0, own: st(o, 'b1'), words: WORDS }, { at: T1, own: st(n, 'b2'), words: OTHER_WORDS }],
    'two questions on one thread': (o, n) => [{ at: T0, own: st(o, 'b1'), words: WORDS }, { at: T1, own: st(n, 'b2'), words: OTHER_WORDS }],
    'three writes of one decision': (o, n) => [{ at: T0, own: st(o), words: WORDS }, { at: T0 + 5_000, own: st(o), words: WORDS }, { at: T1, own: st(n), words: WORDS }],
  }
  for (const [source, make] of Object.entries(SOURCES)) {
    it(source, () => {
      for (const a of FOOTS) for (const b of FOOTS) for (const mark of [false, true]) {
        const drawn = make(a, b).map((c) => ({ ...c, mark }))
        const cards = chat(drawn)
        const why = `${source}: older ${a}, newer ${b}, ${mark ? 'acknowledged' : 'not acknowledged'}`
        cards.forEach((c, i) => {
          expect(c.folded, why).toBe(mark && c.standing?.foot !== 'ack' && c.newer.some((n) => n.at < NOW && sameWords(n.words, c.words)))
          if (!c.folded) expect(c.keys, why).toBe(drawn[i]!.done !== false)
        })
        // The newest finished card is live.
        const last = cards.filter((_, i) => drawn[i]!.done !== false).at(-1)!
        expect(last.folded, why).toBe(false)
      }
    })
  }

  it('another thread\'s card never folds a card', () => {
    const cards = chat([{ at: T0, own: st('read'), words: WORDS, mark: true }, { at: T1, own: st('ack'), words: WORDS, thread: OTHER }])
    expect(cards.map((c) => c.folded)).toEqual([false, false])
  })

  /** One question of his with several answers, each drawn by its own reply's card in the chat: [words, minute]. */
  const answers = (...said: Array<[string, number]>): OrgThread => {
    const t = thread([{ id: 'tm-0000000000e1', at: ASKED, text: 'How are the beds?', answer: { at: at(said.at(-1)![1]), text: said.at(-1)![0] } }]) as unknown as { messages: Array<Record<string, unknown>> }
    t.messages[0] = { ...t.messages[0], req: 1, round: 'A', replies: said.map(([text, m], i) => ({ name: `A${i + 1}`, id: `rp-00000000000${i + 1}`, at: at(m), filedAt: at(m), kind: 'answer', from: 'answer', text })) }
    return { ...t, status5: status5Of(t as never, NOW) } as unknown as OrgThread
  }
  /** What he has not read once he pressed Acknowledge on the card that draws `words`, as the server files the press. */
  const unreadAfterPress = (t: OrgThread, words: string, min: number): string[] => {
    const { answer } = partStandingOf(t, EMPTY, NOW, { at: at(min), streaming: false, turnAt: at(min) }, closed(words), true)
    const names = pressNames({ ack: answer!.ack!, ...(answer!.also ? { also: answer!.also } : {}) })
    const after = withRepliesPressed(t as never, pressedReplies(t as never, names).replies, iso(NOW))
    return Object.entries(status5Of(after as never, NOW).messages).filter(([, s]) => s === 'read').map(([id]) => id)
  }
  const [STRAW, BEANS, FROST] = ['The straw is on the strawberry bed.', 'The beans need a taller frame.', 'The frost cloth is ready in the shed.']

  it('an Acknowledge reads only the reply its card draws: the others of the same question stay unread (review r1 blocker)', () => {
    const t = answers([STRAW, 29], [BEANS, 20], [FROST, 10])
    expect(unreadAfterPress(t, FROST, 10)).toEqual(['rp-000000000001', 'rp-000000000002'])
  })

  it('two replies of one question written at the same moment: the one the card does not draw stays unread', () => {
    const t = answers([STRAW, 10], [FROST, 10])
    expect(unreadAfterPress(t, FROST, 10)).toEqual(['rp-000000000001'])
  })

  it('the press sends those names and no others, and the seen mark reads no box', () => {
    expect(Object.keys(fold)).not.toContain('foldedAcksOf')
    const card = readFileSync(join(__dirname, '../../web/src/components/sessions/chat-thread-card.tsx'), 'utf8')
    // What the two cases above read is what the key sends: the names of the drawn reply, made in one place.
    expect(card).toMatch(/named = pressNames\(pressed\)/)
    expect(card.match(/ackAnswersPatch\(/g)?.length).toBe(2)
    expect(card.match(/ackAnswersPatch\(named\)/g)?.length).toBe(2)
    const onMark = card.slice(card.indexOf('const onMark = '), card.indexOf('const onUnmark = '))
    expect(onMark).not.toMatch(/state\.update/)
    // Refused as changed only when its own box was skipped (review r1 item 4).
    expect(card).toMatch(/skipped: \(s\) => \{ if \(s\.some\(\(x\) => x\.id === ack\.id\)\)/)
  })

  it('every chat card is drawn through ChatCardPieces inside the chat history, which gives the drawn-cards store; keys only through what it asks', () => {
    const web = join(__dirname, '../../web/src/components/sessions')
    const src = (f: string) => readFileSync(join(web, f), 'utf8')
    expect(src('chat-cards.tsx').match(/<ChatThreadCard\b/g)?.length).toBe(1)
    expect(src('SessionChatHistory.tsx')).toMatch(/<DrawnCardsContext\.Provider value=\{drawnCards\}>/)
    const card = src('chat-thread-card.tsx')
    expect(card).toMatch(/const boxAck = asks\.ack && !bare \? ack : null;/)
    expect(card).toMatch(/const cardReply = asks\.reply \? reply\.key : null;/)
  })
})

describe('3: his Acknowledge\'s Undo, on a reload or not, only for a press on this card (pressUndoOf)', () => {
  const PRESSED_AT = iso(NOW - 60_000)
  const pressed = thread([], { ackUndo: [{ at: PRESSED_AT, boxes: ['description'] }] })
  const readByPress: PartStanding = { answer: { box: 'description', ack: null }, foot: 'read', how: 'acknowledged' }
  /** This card's own seen mark, written by the same press a moment after the box read. */
  const mine = { by: HUMAN_BY, at: iso(Date.parse(PRESSED_AT) + 400) }

  it('a press made here: its Undo while in reach, gone after SEEN_UNDO_MS without a reload', () => {
    const press = { ack: { id: 'description', at: at(30) }, undoAt: PRESSED_AT }
    expect(pressUndoOf(press, readByPress, pressed, undefined, mine, NOW)).toEqual({ at: PRESSED_AT, boxes: ['description'] })
    expect(pressUndoOf(press, readByPress, pressed, undefined, mine, Date.parse(PRESSED_AT) + SEEN_UNDO_MS + 30_000)).toBeNull()
    // Not filed yet by the server: no Undo to offer.
    expect(pressUndoOf({ ack: press.ack }, readByPress, pressed, undefined, mine, NOW)).toBeNull()
  })

  it('after a reload (no press here): the server\'s record that goes with this card\'s own mark, while in reach; after it, none', () => {
    expect(pressUndoOf(undefined, readByPress, pressed, undefined, mine, NOW)).toEqual({ at: PRESSED_AT, boxes: ['description'] })
    expect(pressUndoOf(undefined, readByPress, pressed, undefined, mine, Date.parse(PRESSED_AT) + SEEN_UNDO_MS)).toBeNull()
    expect(pressUndoOf(undefined, readByPress, pressed, { undoGone: true }, mine, NOW)).toBeNull()
  })

  it('a press elsewhere on the same box (the Threads list, another card): no Undo on this card (review r1 item 5)', () => {
    // No mark of this card: its box was read by a press that was not this card's.
    expect(pressUndoOf(undefined, readByPress, pressed, undefined, null, NOW)).toBeNull()
    // This card's mark from another time (an earlier press, undone and pressed again elsewhere): not this record.
    expect(pressUndoOf(undefined, readByPress, pressed, undefined, { by: HUMAN_BY, at: iso(Date.parse(PRESSED_AT) - PRESS_MARK_SLACK_MS - 1_000) }, NOW)).toBeNull()
    // A session's mark is not his press.
    expect(pressUndoOf(undefined, readByPress, pressed, undefined, { by: 'task:garden', at: mine.at }, NOW)).toBeNull()
  })

  it('no Undo for a box read another way, a box not read, or a record of other boxes', () => {
    expect(pressUndoOf(undefined, { ...readByPress, how: 'read' }, pressed, undefined, mine, NOW)).toBeNull()
    expect(pressUndoOf(undefined, { answer: { box: 'description', ack: { id: 'description', at: at(30) } }, foot: 'ack' }, pressed, undefined, mine, NOW)).toBeNull()
    expect(pressUndoOf(undefined, readByPress, thread([], { ackUndo: [{ at: PRESSED_AT, boxes: ['tm-00000000ce16'] }] }), undefined, mine, NOW)).toBeNull()
  })

  it('an older card he pressed, a newer card of its thread below: whole with its Undo while in reach, on a reload or not; folded after it (chat-thread-card-foot.spec.ts)', () => {
    // The newer card says the same again: by the fold rule alone the older would fold at once and lose its Undo.
    const newer: DrawnCard[] = [{ thread: T_ID, at: NOW - 30_000, closed: true, words: WORDS, standing: { answer: null, foot: 'missing' } }]
    const under = foldsUnder({ ackedAt: at(24 * 60), words: WORDS }, newer, NOW)
    expect(under).toBe(true)
    const press = { ack: { id: 'description', at: at(30) }, undoAt: PRESSED_AT }
    const later = Date.parse(PRESSED_AT) + SEEN_UNDO_MS + 30_000
    // On its way to the server, then filed here: held.
    expect(cardFolds(under, pressHolds({ ack: press.ack }, pressUndoOf({ ack: press.ack }, readByPress, pressed, undefined, mine, NOW)))).toBe(false)
    expect(cardFolds(under, pressHolds(press, pressUndoOf(press, readByPress, pressed, undefined, mine, NOW)))).toBe(false)
    // After a reload: the server's record of this card's press holds it the same.
    expect(cardFolds(under, pressHolds(undefined, pressUndoOf(undefined, readByPress, pressed, undefined, mine, NOW)))).toBe(false)
    // Out of reach, with a reload or without: it folds, and stays folded.
    expect(cardFolds(under, pressHolds(press, pressUndoOf(press, readByPress, pressed, undefined, mine, later)))).toBe(true)
    expect(cardFolds(under, pressHolds(undefined, pressUndoOf(undefined, readByPress, pressed, undefined, mine, later)))).toBe(true)
    // A press elsewhere (no mark of this card) holds nothing.
    expect(cardFolds(under, pressHolds(undefined, pressUndoOf(undefined, readByPress, pressed, undefined, null, NOW)))).toBe(true)
  })

  it('the model\'s standing for a box read by his press finds that record', () => {
    const t = thread([{ id: 'tm-00000000ce17', at: at(60), text: 'Plan the strawberry bed.', answer: { at: at(59), text: 'Started.' } }], {
      reply: WORDS, replyAt: at(20), entriesRead: { description: at(20) }, ackUndo: [{ at: PRESSED_AT, boxes: ['description'] }],
    })
    const s = partStandingOf(t, EMPTY, NOW, { at: at(20), streaming: false }, closed(WORDS))
    expect(s.foot).toBe('read')
    expect(s.how).toBe('acknowledged')
    expect(pressUndoOf(undefined, s, t, undefined, mine, NOW)).toEqual({ at: PRESSED_AT, boxes: ['description'] })
  })
})
