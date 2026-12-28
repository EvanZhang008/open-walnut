/**
 * Compact on the Threads page, the pure rules of the drawing (experiment threads_compact;
 * web/src/components/org/thread-compact-model.ts), each as a table:
 *
 *   - which open boxes fold into the one combined box, and where it stands;
 *   - the counts after he read a part elsewhere, and fewer than two: the card as without a record;
 *   - a reply that came after the record is its own box after the combined one;
 *   - a record over only some of the unread replies (the ones he undid stay apart): each of those is
 *     its own box before the combined one;
 *   - the decision's box is never a part;
 *   - the keys' shape, with and without other boxes: never two keys with the same words;
 *   - a card waiting on his decision, of every kind, with and without a decision box: some key
 *     always reads the combined replies, and the card says `decides` once to both keys;
 *   - which reply inside the fold says "Acknowledged" while the card stays greyed;
 *   - the latch: a record Walnut wrote by itself is not drawn while he looks at the card;
 *   - what the card's menu offers, and what a run that combined nothing says.
 *
 * The boxes are the card's own (thread-card-boxes-model.ts boxesOfCard) and the record's parts the
 * server's own (thread-compact.ts compactDrawn), so the tables fail when either side moves. Invented
 * garden data.
 */
import fs from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { cardView, setChoiceReadsRead, setHoldingAckRead, setReadsNothingRead } from '../../src/core/org/thread-view'
import { compactDrawn, compactDrawnOf, partsOfBoxes, type CompactPartRef, type CompactThread, type ThreadCompact } from '../../src/core/org/thread-compact'
import { boxesInTimeOrder, boxesOfCard, type CardBox, type CardBoxes } from '../../web/src/components/org/thread-card-boxes-model'
import { ackAllNow, ackRepliesLabel } from '../../web/src/components/org/thread-card-ack'
import { NO_STAYS, stayAcked, stayBoxes, stayChose, staySnoozed, type AckStays } from '../../web/src/components/org/ack-stay'
import {
  COMPACT_ASKED_BEFORE_WORDS, COMPACT_ASKED_WORDS, COMPACT_CHANGED_WORDS, COMPACT_FAILED_WORDS, COMPACT_NO_SESSION_WORDS, COMPACT_NOTHING_WORDS, COMPACT_STOPPED_WORDS, COMPACT_WORDS, UNDO_COMPACT_WORDS,
  combinedLabel, compactFoldOf, earlierLabel, foldView, withoutShown, compactMenuOf, compactOwnKey, compactRunWords, latchNext, openWithFold, partAcked, partHead, partMessages, sameRecord,
} from '../../web/src/components/org/thread-compact-model'

const MOMENT = '2026-12-01T00:00:00.000Z'
const NOW = Date.parse('2026-12-14T12:00:00.000Z')
const at = (hhmm: string) => `2026-12-14T${hhmm}:00.000Z`
const NONE: ReadonlySet<string> = new Set()

beforeAll(() => { setReadsNothingRead(() => true); setChoiceReadsRead(() => true); setHoldingAckRead(() => MOMENT) })
afterAll(() => { setReadsNothingRead(() => false); setChoiceReadsRead(() => false); setHoldingAckRead(() => undefined) })

const Q = ['tm-0000000d0a01', 'tm-0000000d0a02', 'tm-0000000d0a03', 'tm-0000000d0a04']
const ASKED = ['Why does the heater trip at night?', 'Is it the thermostat?', 'Is it fixed now?', 'Where is the spare fuse?']
const SAID = [
  'It trips at about 3 am. I think the old thermostat is at fault.',
  'Correction: the thermostat is fine. The breaker trips when the heater and the pump start together.',
  'Fixed: the pump now starts 10 minutes after the heater. No trip last night.',
  'The spare fuse is in the shed drawer.',
]
const COMBINED = 'Fixed. The breaker tripped when the heater and the pump started together. The pump now starts 10 minutes after the heater.'

/** His message `i` with the node's answer to it, on the morning of the 14th. */
const msg = (i: number, extra: Record<string, unknown> = {}) => ({ id: Q[i]!, at: at(`0${3 + i}:00`), text: ASKED[i]!, via: 'chat', readsNothing: true, answer: { text: SAID[i]!, at: at(`0${3 + i}:05`), part: true }, ...extra })
const ref = (i: number): CompactPartRef => ({ id: Q[i]!, at: at(`0${3 + i}:05`) })
const record = (refs: CompactPartRef[], extra: Partial<ThreadCompact> = {}): ThreadCompact => ({ text: COMBINED, parts: refs, at: at('08:00'), by: 'agent', model: true, ...extra })

/** The greenhouse heater thread: his first `n` questions answered, none read; `read`: the ones he read since. */
function heater(n: number, extra: Record<string, unknown> = {}, read: number[] = []): CompactThread {
  return {
    id: 'th-00000000d0a1', title: 'Greenhouse heater trips at night', titled: true, state: 'answered', createdAt: at('03:00'), updatedAt: at('07:45'), by: 'task:lead',
    messages: Array.from({ length: n }, (_, i) => msg(i, read.includes(i) ? { readAt: at('07:50') } : {})), ...extra,
  } as unknown as CompactThread
}
type Boxes = CardBoxes
const boxesOf = (t: CompactThread, decision: boolean | 'after' = false): Boxes => boxesOfCard(t as never, cardView(t as never, NONE, { reply: true }), NONE, decision, NOW) as Boxes
/** The combined box as the card works it out (useThreadCompact.ts): the server's rule asked with the boxes the card drew. */
const drawnOf = (t: CompactThread, boxes: Boxes, on = true) => compactDrawnOf(partsOfBoxes(t, boxes.open), t.compact, on)
const foldOf = (t: CompactThread, on = true, boxes = boxesOf(t)) => compactFoldOf(boxes.open, drawnOf(t, boxes, on))
const keys = (bs: readonly CardBox[]) => bs.map((b) => b.key)

describe('which boxes fold into the combined one', () => {
  it('three unread replies and a record: one combined box in the place of the newest, the parts newest first', () => {
    const t = heater(3, { compact: record([ref(0), ref(1), ref(2)]) })
    const boxes = boxesOf(t)
    expect(keys(boxes.open)).toEqual([Q[0], Q[1], Q[2]])
    const fold = foldOf(t)!
    expect(fold.key).toBe(Q[2])
    expect(fold.text).toBe(COMBINED)
    expect(keys(fold.parts)).toEqual([Q[2], Q[1], Q[0]])
    expect(fold.parts.map((b) => b.text)).toEqual([SAID[2], SAID[1], SAID[0]])
    // What its Acknowledge reads: exactly the parts, as each box's own Acknowledge names it, oldest first.
    expect(fold.acks).toEqual([ref(0), ref(1), ref(2)])
    // His oldest question once above the combined words; a later part's own question is drawn with that part.
    expect(fold.lead.map((m) => m.id)).toEqual([Q[0]])
    expect(partMessages(fold, fold.parts[2]!)).toEqual([])
    expect(partMessages(fold, fold.parts[0]!).map((m) => m.id)).toEqual([Q[2]])
    // The card draws one box where it drew three.
    expect(keys(openWithFold(boxes.open, fold))).toEqual([Q[2]])
    expect(combinedLabel(fold.parts.length)).toBe('3 replies combined')
  })

  it('the experiment off, or no record: the card exactly as today', () => {
    const t = heater(3, { compact: record([ref(0), ref(1), ref(2)]) })
    expect(foldOf(t, false)).toBeNull()
    const boxes = boxesOf(t)
    expect(openWithFold(boxes.open, null)).toBe(boxes.open)
    expect(foldOf(heater(3))).toBeNull()
  })

  const read: Array<{ name: string; read: number[]; parts: string[] | null; open: string[]; earlier: string[] }> = [
    { name: 'none read: three parts', read: [], parts: [Q[2]!, Q[1]!, Q[0]!], open: [Q[2]!], earlier: [] },
    { name: 'the oldest read elsewhere: it leaves the fold for Earlier, two parts', read: [0], parts: [Q[2]!, Q[1]!], open: [Q[2]!], earlier: [Q[0]!] },
    { name: 'the middle one read: two parts', read: [1], parts: [Q[2]!, Q[0]!], open: [Q[2]!], earlier: [Q[1]!] },
    { name: 'two read: fewer than two parts left, the record is ignored', read: [0, 1], parts: null, open: [Q[2]!], earlier: [Q[0]!, Q[1]!] },
    // The combined words lead with what the newest reply says: once he read it, they stand for nothing drawn.
    { name: 'the NEWEST read elsewhere: the record is ignored, the two left are their own boxes', read: [2], parts: null, open: [Q[0]!, Q[1]!], earlier: [Q[2]!] },
  ]
  it.each(read)('a part he read since: $name', ({ read: r, parts, open, earlier }) => {
    const t = heater(3, { compact: record([ref(0), ref(1), ref(2)]) }, r)
    const boxes = boxesOf(t)
    const fold = foldOf(t, true, boxes)
    expect(fold ? keys(fold.parts) : null).toEqual(parts)
    expect(keys(boxes.earlier)).toEqual(earlier)
    expect(keys(openWithFold(boxes.open, fold))).toEqual(open)
    // With no combined box every open box is its own, as without a record, each with its own Acknowledge.
    if (!fold) {
      expect(openWithFold(boxes.open, fold)).toBe(boxes.open)
      expect(boxes.open.every((b) => !!b.ack)).toBe(true)
    } else {
      expect(combinedLabel(fold.parts.length)).toBe(`${parts!.length} replies combined`)
      // The box stands in the place of the newest reply whatever older part left: its key never changes, so an open fold stays open.
      expect(fold.key).toBe(Q[2])
    }
  })

  it('the card and the server agree on the record drawn: the boxes the card drew, or the thread alone', () => {
    for (const r of [[], [0], [1], [2], [0, 1]]) {
      const t = heater(3, { compact: record([ref(0), ref(1), ref(2)]) }, r)
      expect(drawnOf(t, boxesOf(t))?.parts ?? null, `read: ${r.join(',')}`).toEqual(compactDrawn(t, NONE, NOW, true)?.parts ?? null)
    }
  })

  it('a compact he undid is a memory with no words: never a combined box', () => {
    const t = heater(3, { compact: record([ref(0), ref(1), ref(2)], { text: '', undone: true }) })
    expect(foldOf(t)).toBeNull()
  })

  it('a reply that came after the record is its own box after the combined one', () => {
    const t = heater(4, { compact: record([ref(0), ref(1), ref(2)]) })
    const boxes = boxesOf(t)
    const fold = foldOf(t, true, boxes)!
    expect(keys(fold.parts)).toEqual([Q[2], Q[1], Q[0]])
    const drawn = openWithFold(boxes.open, fold)
    expect(keys(drawn)).toEqual([Q[2], Q[3]])
    expect(drawn[1]!.ack).toEqual(ref(3))
  })

  it('a record over only SOME of the unread replies (the older ones he undid stay apart): each older reply its own box before the combined one', () => {
    // He undid a compact of the first two; two more came and were combined without them.
    const t = heater(4, { compact: record([ref(2), ref(3)], { auto: true }) })
    const boxes = boxesOf(t)
    const fold = foldOf(t, true, boxes)!
    expect(keys(fold.parts)).toEqual([Q[3], Q[2]])
    expect(fold.key).toBe(Q[3])
    expect(fold.acks).toEqual([ref(2), ref(3)])
    // Drawn in time order: the two he wants separate, each with its own Acknowledge, then the combined box.
    const drawn = openWithFold(boxes.open, fold)
    expect(keys(drawn)).toEqual([Q[0], Q[1], Q[3]])
    expect(drawn.slice(0, 2).map((b) => b.ack)).toEqual([ref(0), ref(1)])
    expect(combinedLabel(fold.parts.length)).toBe('2 replies combined')
    // The card's own key reads all four; the combined box draws its own for its two.
    expect(compactOwnKey(fold.acks, [ref(0), ref(1), ref(2), ref(3)])).toEqual({ n: 2, acks: [ref(2), ref(3)] })
  })

  it('the NEWEST part written anew since the record (another time): the record is ignored, three boxes', () => {
    const t = heater(3, { compact: record([ref(0), ref(1), { id: Q[2]!, at: at('04:59') }]) })
    const boxes = boxesOf(t)
    expect(foldOf(t, true, boxes)).toBeNull()
    expect(keys(openWithFold(boxes.open, null))).toEqual([Q[0], Q[1], Q[2]])
  })

  it('an OLDER part written anew since the record is no part: a new reply of its own beside the combined box', () => {
    const t = heater(3, { compact: record([{ id: Q[0]!, at: at('02:59') }, ref(1), ref(2)]) })
    const boxes = boxesOf(t)
    const fold = foldOf(t, true, boxes)!
    expect(keys(fold.parts)).toEqual([Q[2], Q[1]])
    expect(keys(openWithFold(boxes.open, fold))).toEqual([Q[0], Q[2]])
  })

  it('an answer still being written and a box held as a part are never folded', () => {
    const t = heater(3, { compact: record([ref(0), ref(1), ref(2)]) })
    const boxes = boxesOf(t)
    // An older reply still written, or held as a part: out of the fold, the other two combined.
    const live = boxes.open.map((b, i) => (i === 0 ? { ...b, live: true as const } : b))
    expect(keys(foldOf(t, true, { ...boxes, open: live })!.parts)).toEqual([Q[2], Q[1]])
    const part = boxes.open.map((b, i) => (i === 0 ? { ...b, part: true as const } : b))
    expect(keys(foldOf(t, true, { ...boxes, open: part })!.parts)).toEqual([Q[2], Q[1]])
    // The newest reply still written: nothing stands for the combined words, no combined box.
    const newest = boxes.open.map((b, i) => (i === 2 ? { ...b, live: true as const } : b))
    expect(foldOf(t, true, { ...boxes, open: newest })).toBeNull()
    // Asked with a record whose newest part is none of the boxes drawn: none either.
    expect(compactFoldOf(newest, compactDrawn(t, NONE, NOW, true))).toBeNull()
    const none = boxes.open.map((b) => ({ ...b, ack: null }))
    expect(foldOf(t, true, { ...boxes, open: none })).toBeNull()
  })

  it('his Follow up read the newest reply alone (it stands greyed, the others do not): the card is drawn without the record', () => {
    const t = heater(3, { compact: record([ref(0), ref(1), ref(2)]) })
    const boxes = boxesOf(t)
    const drawn = drawnOf(t, boxes)
    // The list still draws the reply unread, greyed in place (the stay): the newest alone ends the combined box.
    expect(compactFoldOf(boxes.open, drawn, (a) => a.id === Q[2])).toBeNull()
    // Each reply is then a box of its own with its own Acknowledge: none is left without a key.
    expect(openWithFold(boxes.open, null).map((b) => b.ack)).toEqual([ref(0), ref(1), ref(2)])
    // His Acknowledge of the combined box greyed every part: the box stays, greyed.
    expect(keys(compactFoldOf(boxes.open, drawn, () => true)!.parts)).toEqual([Q[2], Q[1], Q[0]])
    // An older reply alone greyed (never by a key of the box): the box stays.
    expect(keys(compactFoldOf(boxes.open, drawn, (a) => a.id === Q[0])!.parts)).toEqual([Q[2], Q[1], Q[0]])
  })

  it('the decision box is outside: a card waiting on his decision folds only its replies', () => {
    const t = heater(2, { state: 'needs', needsAt: at('06:00'), reply: 'Saturday or Wednesday for the compost?', replyAt: at('06:00'), options: [{ id: 'o-sat', label: 'Saturday' }, { id: 'o-wed', label: 'Wednesday' }], compact: record([ref(0), ref(1)]) })
    const boxes = boxesOf(t, true)
    expect(boxes.decision?.kind).toBe('decision')
    const fold = foldOf(t, true, boxes)!
    expect(keys(fold.parts)).toEqual([Q[1], Q[0]])
    expect(fold.parts.some((b) => b.kind === 'decision')).toBe(false)
    // Drawn: the combined box and the decision's own box, each once.
    const drawn = boxesInTimeOrder({ decision: boxes.decision, open: openWithFold(boxes.open, fold) })
    expect(drawn.map((b) => b.kind).sort()).toEqual(['answer', 'decision'])
  })
})

describe('what the combined box says: combined only when the words are a model\'s', () => {
  /** The last `n` of four replies under a record; `model` as the server wrote it (undefined: an older record without the field). */
  const card = (n: number, model: boolean | undefined) => {
    const refs = Array.from({ length: n }, (_, i) => ref(4 - n + i))
    const t = heater(4, { compact: record(refs, { text: model ? COMBINED : SAID[3]!, model }) })
    return foldOf(t)!
  }
  it('the model\'s words: "3 replies combined", every reply in the fold, his oldest question above', () => {
    const fold = card(3, true)
    expect(fold.standIn).toBe(false)
    const view = foldView(fold)
    expect(view.label).toBe('3 replies combined')
    expect(view.words).toBe(COMBINED)
    expect(keys(view.parts.map((p) => p.box))).toEqual([Q[3], Q[2], Q[1]])
    expect(view.above.map((m) => m.id)).toEqual([Q[1]])
    expect(view.parts.map((p) => p.asked.map((m) => m.id))).toEqual([[Q[3]], [Q[2]], []])
  })
  it.each([false, undefined])('the newest reply standing in (model %s): "2 earlier replies", the fold without it, its own question above it', (model) => {
    const fold = card(3, model)
    expect(fold.standIn).toBe(true)
    const view = foldView(fold)
    expect(view.label).toBe('2 earlier replies')
    // The box is the newest reply as it is now.
    expect(view.words).toBe(SAID[3])
    expect(keys(view.parts.map((p) => p.box))).toEqual([Q[2], Q[1]])
    // Above the reply the box shows: the question it answers, and no other; each earlier reply keeps its own.
    expect(view.above.map((m) => m.id)).toEqual([Q[3]])
    expect(view.parts.map((p) => p.asked.map((m) => m.id))).toEqual([[Q[2]], [Q[1]]])
  })
  it('two replies, the newest standing in: "1 earlier reply"', () => {
    expect(foldView(card(2, false)).label).toBe('1 earlier reply')
    expect(earlierLabel(1)).toBe('1 earlier reply')
    expect(earlierLabel(5)).toBe('5 earlier replies')
  })
  /** Four replies, the last three under a fallback record; `said`: answers written anew (made-up words). */
  const shaped = (said: Record<number, string>) => {
    const t = heater(4, { compact: record([ref(1), ref(2), ref(3)], { text: SAID[3]!, model: false }) }) as unknown as { messages: Array<{ answer: { text: string } }> }
    for (const [i, text] of Object.entries(said)) t.messages[Number(i)]!.answer.text = text
    ;(t as unknown as { compact: { text: string } }).compact.text = t.messages[3]!.answer.text
    return foldOf(t as unknown as CompactThread)!
  }
  // 2026-12-18, the replay on his data: one reply filed whole under one of his messages and in part
  // under another, so a reply in the fold held the shown reply, then an older one: drawn twice.
  it('a reply in the fold that holds the shown reply and more: drawn without the shown words, counted once', () => {
    const fold = shaped({ 2: `${SAID[3]}\n\n${SAID[2]}` })
    const view = foldView(fold)
    expect(view.words).toBe(SAID[3])
    expect(view.label).toBe('2 earlier replies')
    expect(keys(view.parts.map((p) => p.box))).toEqual([Q[2], Q[1]])
    expect(view.parts.map((p) => p.text)).toEqual([SAID[2], SAID[1]])
  })
  it('a reply in the fold that is only the shown words: not in the fold, its question above them with the newest\'s', () => {
    const fold = shaped({ 2: SAID[3]! })
    const view = foldView(fold)
    expect(view.label).toBe('1 earlier reply')
    expect(keys(view.parts.map((p) => p.box))).toEqual([Q[1]])
    expect(view.above.map((m) => m.id)).toEqual([Q[2], Q[3]])
  })
  it('the shown reply holds an older one whole (the other way round): that one is not drawn again', () => {
    const fold = shaped({ 3: `${SAID[3]}\n\n${SAID[1]}` })
    const view = foldView(fold)
    expect(keys(view.parts.map((p) => p.box))).toEqual([Q[2]])
    expect(view.label).toBe('1 earlier reply')
  })
  it('an older reply with no words is no shown reply: it stays in the fold', () => {
    const view = foldView(shaped({ 2: '' }))
    expect(keys(view.parts.map((p) => p.box))).toEqual([Q[2], Q[1]])
  })
  it('every reply but the newest is only its words: no fold at all', () => {
    const view = foldView(shaped({ 1: SAID[3]!, 2: SAID[3]! }))
    expect(view.parts).toEqual([])
    expect(view.label).toBe('')
    expect(view.above.map((m) => m.id)).toEqual([Q[1], Q[2], Q[3]])
  })
  it('the model\'s words: every reply whole in the fold, even one that holds the newest reply', () => {
    const t = heater(4, { compact: record([ref(1), ref(2), ref(3)]) }) as unknown as { messages: Array<{ answer: { text: string } }> }
    t.messages[2]!.answer.text = `${SAID[3]}\n\n${SAID[2]}`
    const view = foldView(foldOf(t as unknown as CompactThread)!)
    expect(view.label).toBe('3 replies combined')
    expect(view.parts.map((p) => p.text)).toEqual([SAID[3], `${SAID[3]}\n\n${SAID[2]}`, SAID[1]])
  })
  const cut: Array<{ name: string; text: string; shown: string; out: string }> = [
    { name: 'the same words', text: 'One.\n\nTwo.', shown: 'One.\n\nTwo.', out: '' },
    { name: 'the same words, spaced and wrapped otherwise', text: 'One  is\nhere.', shown: 'One is here.', out: '' },
    { name: 'shown first, then more', text: 'Shown.\n\nOlder.', shown: 'Shown.', out: 'Older.' },
    { name: 'more, then shown', text: 'Older.\n\nShown.', shown: 'Shown.', out: 'Older.' },
    { name: 'shown in the middle, two paragraphs', text: 'A.\n\nS1.\n\nS2.\n\nB.', shown: 'S1.\n\nS2.', out: 'A.\n\nB.' },
    { name: 'only a sentence of a paragraph: its own words, kept', text: 'Shown. And more.', shown: 'Shown.', out: 'Shown. And more.' },
    { name: 'the text a run of the shown words (the other way round): nothing else said', text: 'Older.', shown: 'Newer.\n\nOlder.', out: '' },
    { name: 'the text not a run of the shown words: kept', text: 'Newer.\n\nOlder.', shown: 'Newer.\n\nX.\n\nOlder.', out: 'Newer.\n\nOlder.' },
    { name: 'an empty reply stays empty (never the shown words)', text: '', shown: 'Shown.', out: '' },
    { name: 'the next paragraph keeps its indent (code)', text: 'Shown.\n\n    const x = 1\n\n    const y = 2', shown: 'Shown.', out: '    const x = 1\n\n    const y = 2' },
    { name: 'a list keeps its lines as written', text: '- one\n  - two\n\nShown.', shown: 'Shown.', out: '- one\n  - two' },
    { name: 'Windows line ends', text: 'Shown.\r\n\r\nOlder.', shown: 'Shown.', out: 'Older.' },
    { name: 'paragraphs not in a run: kept', text: 'S1.\n\nX.\n\nS2.', shown: 'S1.\n\nS2.', out: 'S1.\n\nX.\n\nS2.' },
    { name: 'nothing shown: kept', text: 'Older.', shown: '', out: 'Older.' },
    { name: 'non-ASCII words', text: '\u4f60\u597d\u3002\n\n\u65e7\u7684\u3002', shown: '\u4f60\u597d\u3002', out: '\u65e7\u7684\u3002' },
  ]
  it.each(cut)('withoutShown: $name', ({ text, shown, out }) => expect(withoutShown(text, shown)).toBe(out))

  // The class (2026-12-18: a card showing one reply said "6 replies combined"): on every record, the
  // box shows each reply once, between its words and its fold, and the fold's number counts what it
  // opens. "combined" only on a model's words.
  const every = [2, 3, 4].flatMap((n) => [true, false, undefined].map((model) => ({ n, model })))
  it.each(every)('$n replies, model $model: each reply drawn once, the fold\'s number what it opens', ({ n, model }) => {
    const fold = card(n, model)
    const view = foldView(fold)
    // No paragraph of the shown words in the fold (the model's words show no reply).
    if (model !== true) for (const p of view.parts) expect(withoutShown(p.text, view.words)).toBe(p.text)
    const inWords = fold.parts.filter((p) => p.text === view.words).map((p) => p.key)
    const drawn = [...inWords, ...keys(view.parts.map((p) => p.box))]
    expect([...drawn].sort()).toEqual(keys(fold.parts).sort())
    expect(view.label.startsWith(`${view.parts.length} `)).toBe(true)
    expect(view.label.includes('combined')).toBe(model === true)
    // Each of his questions once: above the words or with its own part.
    const asked = [...view.above, ...view.parts.flatMap((p) => p.asked)].map((m) => m.id)
    expect(new Set(asked).size).toBe(asked.length)
    expect([...asked].sort()).toEqual(fold.parts.flatMap((p) => p.messages.map((m) => m.id)).sort())
  })
})

describe('the keys: one key reads exactly the drawn parts, never two with the same words', () => {
  const P = [ref(0), ref(1), ref(2)]
  const never = () => false
  const table: Array<{ name: string; cardReads: CompactPartRef[] | null; greyed?: (a: CompactPartRef) => boolean; own: number | null }> = [
    { name: 'the card\'s key reads exactly the parts: it is the one key', cardReads: [ref(2), ref(0), ref(1)], own: null },
    { name: 'the card draws no key of its own (a decision card, the card above a chat): the box\'s own', cardReads: null, own: 3 },
    { name: 'another box with its own Acknowledge: the card\'s key reads four, the box\'s own reads its three', cardReads: [...P, ref(3)], own: 3 },
    { name: 'that other box acknowledged since: the card\'s key reads the three, the box draws none', cardReads: P, greyed: (a) => a.id === Q[3], own: null },
    { name: 'its parts acknowledged, the card staying: nothing left for a key', cardReads: [ref(3)], greyed: (a) => a.id !== Q[3], own: null },
  ]
  it.each(table)('$name', ({ cardReads, greyed, own }) => {
    const key = compactOwnKey(P, cardReads, greyed ?? never)
    expect(key?.n ?? null).toBe(own)
    if (key) {
      expect(key.acks).toEqual(P)
      // Its words are never the card's key's words beside it.
      if (cardReads) expect(ackRepliesLabel(key.n)).not.toBe(ackRepliesLabel(cardReads.length))
    }
  })

  it('on the real boxes: three parts alone, the card\'s own key reads them and the box draws none', () => {
    const t = heater(3, { compact: record(P) })
    const boxes = boxesOf(t)
    const fold = foldOf(t, true, boxes)!
    const card = ackAllNow(t, boxes, {}, never)
    expect(card?.n).toBe(3)
    expect(card?.patch.ack_answers).toEqual(fold.acks)
    expect(compactOwnKey(fold.acks, card?.patch.ack_answers ?? null)).toBeNull()
  })

  it('on the real boxes: a later reply beside it, the card\'s key counts and reads all four, the box its three', () => {
    const t = heater(4, { compact: record(P) })
    const boxes = boxesOf(t)
    const fold = foldOf(t, true, boxes)!
    const card = ackAllNow(t, boxes, {}, never)
    expect(card?.n).toBe(4)
    expect(card?.patch.ack_answers).toEqual([ref(0), ref(1), ref(2), ref(3)])
    const own = compactOwnKey(fold.acks, card?.patch.ack_answers ?? null)
    expect(own).toEqual({ n: 3, acks: P })
    expect(ackRepliesLabel(own!.n)).toBe('Acknowledge 3 replies')
    expect(ackRepliesLabel(card!.n)).toBe('Acknowledge 4 replies')
  })

  it('on the real boxes: a decision card and the card above a chat draw no key of their own, so the box does', () => {
    const t = heater(2, { state: 'needs', needsAt: at('06:00'), reply: 'Saturday or Wednesday for the compost?', replyAt: at('06:00'), compact: record([ref(0), ref(1)]) })
    const boxes = boxesOf(t, true)
    const fold = foldOf(t, true, boxes)!
    expect(ackAllNow(t, boxes, { decides: true }, never)).toBeNull()
    expect(compactOwnKey(fold.acks, null)?.n).toBe(2)
    const plain = heater(3, { compact: record(P) })
    expect(ackAllNow(plain, boxesOf(plain), { compact: true }, never)).toBeNull()
  })
})

/**
 * A card that waits on his decision draws no "Acknowledge n replies" of its own (CardAckAll.tsx,
 * `decides`), with or without a decision box among its boxes: the card says so itself, and the
 * combined box reads that same word (review round 1: the box worked it out from the decision box, so
 * a card waiting on his decision with no such box drew no key at all for its replies). The kinds are
 * read from the source, so a new one is a row here the day it lands.
 */
describe('a card waiting on his decision: some key always reads the combined replies', () => {
  const ORG = path.resolve(__dirname, '../../web/src/components/org')
  const kinds = [...(/DECISION_KINDS = \[([^\]]+)\]/.exec(fs.readFileSync(path.join(ORG, 'thread-card-decision.tsx'), 'utf8'))?.[1] ?? '').matchAll(/'([a-z]+)'/g)].map((m) => m[1]!)
  const P = [ref(0), ref(1)]
  const never = () => false
  const sameSet = (a: readonly CompactPartRef[] | undefined, b: readonly CompactPartRef[]) => !!a && a.length === b.length && b.every((p) => a.some((q) => q.id === p.id && q.at === p.at))
  /** The two keys of a card as it draws them: its own (CardAckAll.tsx) and the combined box's (ThreadCompactBox.tsx), from the card's one `decides`. */
  const keysOf = (t: CompactThread, boxes: Boxes, decides: boolean) => {
    const card = ackAllNow(t, boxes, { decides }, never)
    return { card, own: compactOwnKey(compactFoldOf(boxes.open, compactDrawn(t, NONE, NOW, true))!.acks, card?.patch.ack_answers ?? null, never) }
  }

  it('reads the decision kinds from the source', () => {
    expect(kinds).toEqual(expect.arrayContaining(['held', 'behind', 'needs', 'letter', 'choice']))
  })

  const rows = kinds.flatMap((kind) => [{ kind, box: true }, { kind, box: false }])
  it.each(rows)('$kind, a decision box among its boxes: $box', ({ kind, box }) => {
    const t = heater(2, { state: 'needs', needsAt: at('06:00'), reply: 'Saturday or Wednesday for the compost?', replyAt: at('06:00'), compact: record(P) })
    // The card's boxes as it asks for them (OrgThreads.tsx: only `needs` folds the decision among the boxes).
    const whole = boxesOf(t, kind === 'needs' ? true : 'after')
    const decision = boxesOf(t, true).decision
    expect(decision?.kind).toBe('decision')
    const boxes: Boxes = { ...whole, decision: box ? decision : null }
    const { card, own } = keysOf(t, boxes, true)
    // The card's decision answers it: no key of its own, whatever its boxes are.
    expect(card).toBeNull()
    // So the combined box draws its own, reading exactly its replies.
    expect(own).toEqual({ n: 2, acks: P })
  })

  it('the same boxes on a card that does not wait on a decision: the card\'s own key reads them, the box draws none', () => {
    const t = heater(2, { compact: record(P) })
    const { card, own } = keysOf(t, boxesOf(t), false)
    expect(sameSet(card?.patch.ack_answers, P)).toBe(true)
    expect(own).toBeNull()
  })

  it('every card kind hands its one `decides` to its own key and to its boxes', () => {
    const code = (f: string) => fs.readFileSync(path.join(ORG, f), 'utf8')
    // The boxes never work it out themselves.
    const boxes = code('thread-card-boxes.tsx')
    expect(boxes).not.toMatch(/decides:\s*!!boxes\.decision/)
    expect(boxes).toMatch(/card=\{\{ boxes, compact: !!compact, decides, noKey: /)
    expect(boxes).toMatch(/^\s*decides: boolean;$/m)
    // The node's own card: one value, to both.
    const org = code('OrgThreads.tsx')
    expect(org).toMatch(/const decides = !!decisionKind;/)
    // With the keys at the bottom the card's own key reads them beside the decision, so its boxes hold to no decision.
    expect(org).toMatch(/const boxProps = \{[^\n]*\bdecides: decides && !below,/)
    expect(org).toMatch(/<CardAckAll\b[^\n]*decides=\{decides\}/)
    // The card of a task below: one value, to both.
    const popped = code('PoppedThreadCard.tsx')
    expect(popped).toMatch(/<ThreadCardBoxes\b[^\n]*decides=\{decides && !keysBelow\}/)
    expect(popped).toMatch(/<CardAckAll\b[^\n]*decides=\{decides\}/)
  })
})

describe('inside the fold: which reply says "Acknowledged" while the card stays greyed', () => {
  const t = heater(3, { compact: record([ref(0), ref(1), ref(2)]) }) as never as Parameters<typeof stayAcked>[1]
  const P = [ref(0), ref(1), ref(2)]
  const seenAt = Object.fromEntries(P.map((p) => [p.id, p.at]))
  const said = (m: AckStays) => P.map((p) => partAcked(m, t.id, p))

  it('nothing pressed: none', () => {
    expect(said(NO_STAYS)).toEqual([false, false, false])
  })
  it('his Acknowledge of the combined box (its replies greyed, the card live): every reply', () => {
    expect(said(stayBoxes(NO_STAYS, t, P.map((p) => p.id), NOW, false, seenAt))).toEqual([true, true, true])
  })
  it('the card greyed whole by his Acknowledge: every reply', () => {
    expect(said(stayAcked(NO_STAYS, t, NOW))).toEqual([true, true, true])
  })
  it('a reply filed anew since his press (another time) is not the one he acknowledged', () => {
    const m = stayBoxes(NO_STAYS, t, P.map((p) => p.id), NOW, false, seenAt)
    expect(partAcked(m, t.id, { id: Q[2]!, at: at('09:00') })).toBe(false)
  })
  it('his Follow up read the newest reply: it says its own word on the box, no reply says Acknowledged', () => {
    expect(said(stayBoxes(NO_STAYS, t, [Q[2]!], NOW, true, seenAt))).toEqual([false, false, false])
  })
  it('the card greyed whole by a choice, a snooze, or closed by its node: none (the card says that word)', () => {
    expect(said(stayChose(NO_STAYS, t, NOW, 'Chose Saturday', false))).toEqual([false, false, false])
    expect(said(staySnoozed(NO_STAYS, t, NOW))).toEqual([false, false, false])
    const closed: AckStays = { stays: new Map([[t.id, { row: t, base: '', filed: false, done: true, whole: true, boxes: new Set<string>(), gone: t }]]), deadline: NOW, presses: new Map() }
    expect(said(closed)).toEqual([false, false, false])
  })
})

describe('nothing changes under his eyes: the latch', () => {
  const asked = record([ref(0), ref(1)])
  const auto = record([ref(0), ref(1), ref(2)], { auto: true, at: at('08:30') })
  const inView = () => true
  const away = () => false

  it('the first drawing of a card (the list opened) draws what is stored, his own or Walnut\'s', () => {
    expect(latchNext(undefined, auto, inView)).toEqual({ shown: auto, held: null })
    expect(latchNext(undefined, asked, inView)).toEqual({ shown: asked, held: null })
    expect(latchNext(undefined, null, inView)).toEqual({ shown: null, held: null })
  })
  it('a record he asked for is drawn at once, in view or not', () => {
    expect(latchNext({ shown: null, held: null }, asked, inView)).toEqual({ shown: asked, held: null })
  })
  it('a record Walnut wrote by itself for a card in view is held: the card as it was', () => {
    expect(latchNext({ shown: null, held: null }, auto, inView)).toEqual({ shown: null, held: auto })
    // Over a record the card already drew: that one stays drawn meanwhile.
    expect(latchNext({ shown: asked, held: null }, auto, inView)).toEqual({ shown: asked, held: auto })
  })
  it('it is drawn once the card has left his view', () => {
    const held = latchNext({ shown: null, held: null }, auto, inView)
    expect(latchNext(held, auto, inView)).toBe(held)
    expect(latchNext(held, auto, away)).toEqual({ shown: auto, held: null })
  })
  it('a record Walnut wrote for a card out of view is drawn at once', () => {
    expect(latchNext({ shown: null, held: null }, auto, away)).toEqual({ shown: auto, held: null })
  })
  it('a record taken off (Undo), or the experiment turned off, is gone at once, a held one too', () => {
    expect(latchNext({ shown: asked, held: null }, null, inView)).toEqual({ shown: null, held: null })
    expect(latchNext({ shown: null, held: auto }, null, inView)).toEqual({ shown: null, held: null })
  })
  it('the same record read again changes nothing, and never asks whether the card is in view', () => {
    const was = { shown: asked, held: null }
    const again = { ...asked, parts: [...asked.parts] }
    expect(latchNext(was, again, () => { throw new Error('not asked') })).toBe(was)
    expect(sameRecord(asked, again)).toBe(true)
    expect(sameRecord(asked, { ...asked, text: 'Other words.' })).toBe(false)
    expect(sameRecord(asked, null)).toBe(false)
    expect(sameRecord(null, null)).toBe(true)
  })
})

describe('the card\'s menu and its words', () => {
  const menu: Array<{ name: string; x: Parameters<typeof compactMenuOf>[0]; out: { compact: boolean; undo: boolean } }> = [
    { name: 'two unread replies, no record: Compact replies', x: { on: true, closed: false, refusal: null, drawn: false }, out: { compact: true, undo: false } },
    { name: 'a record drawn that covers them all: Undo compact alone', x: { on: true, closed: false, refusal: 'compacted', drawn: true }, out: { compact: false, undo: true } },
    { name: 'a record drawn and a new reply beside it: both', x: { on: true, closed: false, refusal: null, drawn: true }, out: { compact: true, undo: true } },
    { name: 'one unread reply: neither', x: { on: true, closed: false, refusal: 'few', drawn: false }, out: { compact: false, undo: false } },
    { name: 'the experiment off: neither', x: { on: false, closed: false, refusal: null, drawn: true }, out: { compact: false, undo: false } },
    { name: 'a closed card: neither', x: { on: true, closed: true, refusal: 'closed', drawn: false }, out: { compact: false, undo: false } },
  ]
  it.each(menu)('$name', ({ x, out }) => { expect(compactMenuOf(x)).toEqual(out) })

  it('the words: plain, no ids, the count in the fold', () => {
    expect(COMPACT_WORDS).toBe('Compact replies')
    expect(UNDO_COMPACT_WORDS).toBe('Undo compact')
    expect(combinedLabel(2)).toBe('2 replies combined')
    // Never the card's own task again (thread-box-head.ts): its head says where the card came from.
    expect(partHead('07:40', true)).toBe('07:40 · newest')
    expect(partHead('03:20', false)).toBe('03:20')
  })

  /** Whom his press asked: its agent, nobody, or an agent that could not be reached. */
  const none = { agents: 0, cards: 0, unreached: [], sent: [], failed: [], at: '2026-12-14T09:00:00.000Z' }
  const agent = { task: 'task-garden', title: 'Garden lead', session: 'session-garden', cards: 1 }
  const at = (over: object) => ({ compacted: [], skipped: [], asked: { ...none, ...over } }) as unknown as Parameters<typeof compactRunWords>[0]
  const runs: Array<{ name: string; run: Parameters<typeof compactRunWords>[0]; says: { words: string; said?: true } | null }> = [
    { name: 'combined: nothing to say', run: { compacted: [{ thread: 'th-00000000d0a1' }], skipped: [] } as never, says: null },
    { name: 'its agent was asked: the replies stay until it writes', run: at({ sent: [agent] }), says: { words: COMPACT_ASKED_WORDS, said: true } },
    { name: 'asked within the hour already', run: at({ askedBefore: 1, already: true }), says: { words: COMPACT_ASKED_BEFORE_WORDS, said: true } },
    { name: 'asked, the delivery not confirmed', run: at({ unsure: [agent], already: true }), says: { words: COMPACT_ASKED_BEFORE_WORDS, said: true } },
    { name: 'the message did not go', run: at({ failed: [{ task: 't', title: 'Garden lead', error: 'x' }] }), says: { words: COMPACT_FAILED_WORDS } },
    { name: 'its task has no session', run: at({ unreached: [{ ...agent, why: 'no_session' }] }), says: { words: COMPACT_NO_SESSION_WORDS } },
    { name: 'its session is stopped', run: at({ unreached: [{ ...agent, why: 'stopped' }] }), says: { words: COMPACT_STOPPED_WORDS } },
    { name: 'the replies changed meanwhile', run: { compacted: [], skipped: [{ why: 'changed' }] } as never, says: { words: COMPACT_CHANGED_WORDS } },
    { name: 'too few left', run: { compacted: [], skipped: [{ why: 'few' }] } as never, says: { words: COMPACT_NOTHING_WORDS } },
    { name: 'a card its agent is not asked about', run: at({}), says: { words: COMPACT_NOTHING_WORDS } },
  ]
  it.each(runs)('his press on one thread: $name', ({ run, says }) => { expect(compactRunWords(run)).toEqual(says) })
})
