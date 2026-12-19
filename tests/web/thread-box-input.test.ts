/**
 * Each live box of a boxed card has its own Follow up field (experiment threads_box_input;
 * web/src/components/org/thread-card-boxes.tsx BoxField): which boxes draw one (live ones of a card
 * that waits on no decision, never one behind Earlier), what a send from one names, where its words
 * wait (one draft per box; the card's one field's words move into its newest box once), how the card
 * is drawn the moment the send went (useOrgThreads.ts heardOn: the server's own rule), and the greyed
 * box's "Followed up" under the one stay timer (ack-stay.ts), also from the card's last unread box:
 * never the card greyed whole, his new question live, the card in its place until the timer. Invented
 * baking data.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.hoisted(() => {
  class StorageShim {
    #m = new Map<string, string>()
    getItem(k: string) { return this.#m.has(k) ? this.#m.get(k)! : null }
    setItem(k: string, v: string) { this.#m.set(k, String(v)) }
    removeItem(k: string) { this.#m.delete(k) }
    clear() { this.#m.clear() }
    key(i: number) { return [...this.#m.keys()][i] ?? null }
    get length() { return this.#m.size }
  }
  const g = globalThis as unknown as Record<string, unknown>
  Object.defineProperty(g, 'Storage', { value: StorageShim, configurable: true, writable: true })
  Object.defineProperty(g, 'localStorage', { value: new StorageShim(), configurable: true, writable: true })
})

import { BOX_INPUT, BOX_KINDS, boxQuestionName, boxRefOf, cardBoxesOf, cardDraftBox, inputBoxes, type CardBox } from '../../web/src/components/org/thread-card-boxes-model'
import { boxDraftKey, cardDraftKey, carryCardDraft, carryCardDraftToDecision, decisionDraftKey, moveBoxDraftToCard } from '../../web/src/components/org/thread-box-draft'
import { heardOn } from '../../web/src/components/org/useOrgThreads'
import { ACK_STAY_MS, NO_STAYS, boxFollowed, boxGreyed, cardGreyed, stayAcked, stayBoxes, stayFollowed, type AckStays } from '../../web/src/components/org/ack-stay'
import { drawStays, releaseBoxes, releaseIds, settleStays } from '../../web/src/components/org/ack-stay-draw'
import { markDraftSent, readDraft, writeDraft } from '../../web/src/utils/drafts'
import { setReadsNothingRead } from '../../src/core/org/reads-nothing'
import { cardView, exchangesOf, listedForHim } from '../../src/core/org/thread-view'
import { groupThreads } from '../../src/core/org/thread-groups'
import type { OrgThread } from '../../web/src/api/org-threads'

const T0 = Date.parse('2026-12-07T09:00:00.000Z')
const iso = (min: number) => new Date(T0 + min * 60_000).toISOString()

beforeEach(() => { setReadsNothingRead(() => true); localStorage.clear() })
afterEach(() => setReadsNothingRead(() => false))

/** Two questions, each answered, both unread: a card of two boxes. */
const BREAD: OrgThread = {
  id: 'th-bread0000001', title: 'Sourdough', state: 'answered', createdAt: iso(-30), updatedAt: iso(-2),
  messages: [
    { id: 'tm-aaaaaaaaaaa1', at: iso(-20), text: 'How long should the dough rest?', via: 'chat', readsNothing: true, answer: { text: 'Twelve hours in the fridge, then an hour on the counter.', at: iso(-10), part: true } },
    { id: 'tm-aaaaaaaaaaa2', at: iso(-19.9), text: 'And how hot should the oven be?', via: 'chat', readsNothing: true, answer: { text: 'Two hundred and fifty degrees, with the lid on for the first twenty minutes.', at: iso(-5), part: true } },
  ],
} as unknown as OrgThread

const boxesOf = (t: OrgThread, decision = false) => {
  const card = cardView(t, new Set(), { reply: true })
  return cardBoxesOf({ exchanges: exchangesOf(t), entries: card.entries ?? [], waiting: card.asks ?? card.waiting, shared: new Set(), decision, closed: !!t.closed })
}
const box = (kind: CardBox['kind'], extra: Partial<CardBox> = {}): CardBox => ({ key: `k-${kind}`, ackId: `k-${kind}`, kind, messages: [], at: iso(0), ack: null, ...extra })

describe('which box draws the card\'s one field (2026-12-19: exactly one usable reply place per card)', () => {
  it('a card that waits on no decision: its newest live box, of any kind that takes one', () => {
    const b = boxesOf(BREAD)
    expect(b.open.map((x) => x.kind)).toEqual(['answer', 'answer'])
    expect(inputBoxes(b).map((x) => x.key)).toEqual(['tm-aaaaaaaaaaa2'])
    for (const k of BOX_KINDS.filter((x) => x !== 'decision')) {
      expect(inputBoxes({ decision: null, open: [box('answer', { key: 'k-older', at: iso(-1) }), box(k)] }).map((x) => x.key), k).toEqual([`k-${k}`])
    }
  })
  it('none behind Earlier; on a card waiting on his decision no box draws one: the decision\'s own field is the card\'s one', () => {
    const read = { ...BREAD, messages: BREAD.messages.map((m) => ({ ...m, readAt: iso(0) })) } as OrgThread
    const b = boxesOf(read)
    expect(b.open).toEqual([])
    expect(b.earlier.length).toBe(2)
    expect(inputBoxes(b)).toEqual([])
    // 2026-12-19, QA: a needs card drew an answer box's field and the decision's both; his reply in the decision's answers or asks about it.
    for (const open of [[box('answer')], [box('waiting')], [box('update')], [box('answer'), box('waiting')]]) expect(inputBoxes({ decision: box('decision'), open })).toEqual([])
    expect(typeof BOX_INPUT.decision).toBe('string')
  })
})

describe('what a send from a box names', () => {
  it('its ack id, with its Acknowledge\'s time when it draws one; a waiting question\'s box names its message alone', () => {
    const [first] = boxesOf(BREAD).open
    expect(boxRefOf(first!)).toEqual({ re: 'tm-aaaaaaaaaaa1', at: iso(-10) })
    expect(boxRefOf(box('waiting', { ackId: 'tm-aaaaaaaaaaa9' }))).toEqual({ re: 'tm-aaaaaaaaaaa9' })
  })
  it('its accessible name is the question it follows, in its first words', () => {
    const [first] = boxesOf(BREAD).open
    expect(boxQuestionName(first!)).toBe('How long should the dough rest?')
    expect(boxQuestionName(box('update', { text: 'The starter is fed and ready for the weekend bake on Saturday.' }))).toBe('The starter is fed and ready for the\u2026')
  })
})

describe('words wait per box', () => {
  it('one draft per thread and box, apart from the card\'s one field', () => {
    expect(new Set([cardDraftKey('th-1'), boxDraftKey('th-1', 'tm-a'), boxDraftKey('th-1', 'tm-b'), boxDraftKey('th-2', 'tm-a')]).size).toBe(4)
  })
  it('the card\'s one field\'s words move into its newest box once, never over the box\'s own words', () => {
    writeDraft(cardDraftKey('th-1'), 'Rye or spelt for the next loaf?')
    carryCardDraft('th-1', 'tm-b')
    expect(readDraft(boxDraftKey('th-1', 'tm-b'))).toBe('Rye or spelt for the next loaf?')
    expect(readDraft(cardDraftKey('th-1'))).toBe('')
    carryCardDraft('th-1', 'tm-b')
    expect(readDraft(boxDraftKey('th-1', 'tm-b'))).toBe('Rye or spelt for the next loaf?')
    writeDraft(cardDraftKey('th-2'), 'Older words')
    writeDraft(boxDraftKey('th-2', 'tm-b'), 'Own words')
    carryCardDraft('th-2', 'tm-b')
    expect(readDraft(boxDraftKey('th-2', 'tm-b'))).toBe('Own words')
    expect(readDraft(cardDraftKey('th-2'))).toBe('Older words')
  })
  it('the decision\'s own field keeps its words under a key of its own, never a box\'s; the card\'s older words go into it once (review C3)', () => {
    expect(new Set([decisionDraftKey('th-4'), cardDraftKey('th-4'), boxDraftKey('th-4', 'tm-b'), boxDraftKey('th-4', 'decision')]).size).toBe(4)
    writeDraft(decisionDraftKey('th-4'), 'Spread it this week, but only the left bin')
    // A follow-up box drawn later (a remount) takes nothing of the decision's words.
    carryCardDraft('th-4', 'tm-b')
    expect(readDraft(boxDraftKey('th-4', 'tm-b'))).toBe('')
    expect(readDraft(decisionDraftKey('th-4'))).toBe('Spread it this week, but only the left bin')
    // Words typed in the card's one field before this change go into the decision's field, once, never over its own.
    writeDraft(cardDraftKey('th-5'), 'Wait for March')
    carryCardDraftToDecision('th-5')
    expect(readDraft(decisionDraftKey('th-5'))).toBe('Wait for March')
    expect(readDraft(cardDraftKey('th-5'))).toBe('')
    writeDraft(cardDraftKey('th-4'), 'Older words')
    carryCardDraftToDecision('th-4')
    expect(readDraft(decisionDraftKey('th-4'))).toBe('Spread it this week, but only the left bin')
  })
  it('the card\'s one field\'s words go into the decision\'s own field on a decision card, else into the newest box with a field (review C3)', () => {
    expect(cardDraftBox({ decision: box('decision'), open: [box('answer'), box('waiting')] })).toBe('k-decision')
    expect(cardDraftBox({ decision: null, open: [box('answer'), box('waiting', { key: 'k-newest' })] })).toBe('k-newest')
    expect(cardDraftBox({ decision: null, open: [] })).toBeNull()
  })
  it('words of a send from the card\'s field still on its way are no draft to carry', () => {
    writeDraft(cardDraftKey('th-3'), 'Is the oven hot yet?')
    markDraftSent(cardDraftKey('th-3'), 'Is the oven hot yet?')
    carryCardDraft('th-3', 'tm-b')
    expect(readDraft(boxDraftKey('th-3', 'tm-b'))).toBe('')
  })
  it('and back (review finding 4): a box\'s field gone while its card stays hands its words to the card\'s one field once, never over the card\'s own words, never a send on its way', () => {
    writeDraft(boxDraftKey('th-6', 'tm-a'), 'Does the starter need feeding tonight?')
    moveBoxDraftToCard('th-6', 'tm-a')
    expect(readDraft(cardDraftKey('th-6'))).toBe('Does the starter need feeding tonight?')
    expect(readDraft(boxDraftKey('th-6', 'tm-a'))).toBe('')
    moveBoxDraftToCard('th-6', 'tm-a')
    expect(readDraft(cardDraftKey('th-6'))).toBe('Does the starter need feeding tonight?')
    // Then into the newest box that remains, as the card's words always go.
    carryCardDraft('th-6', 'tm-c')
    expect(readDraft(boxDraftKey('th-6', 'tm-c'))).toBe('Does the starter need feeding tonight?')
    writeDraft(cardDraftKey('th-7'), 'The card\'s own words')
    writeDraft(boxDraftKey('th-7', 'tm-a'), 'The box\'s words')
    moveBoxDraftToCard('th-7', 'tm-a')
    expect(readDraft(cardDraftKey('th-7'))).toBe('The card\'s own words')
    expect(readDraft(boxDraftKey('th-7', 'tm-a'))).toBe('The box\'s words')
    writeDraft(boxDraftKey('th-8', 'tm-a'), 'Is the proofing basket floured?')
    markDraftSent(boxDraftKey('th-8', 'tm-a'), 'Is the proofing basket floured?')
    moveBoxDraftToCard('th-8', 'tm-a')
    expect(readDraft(cardDraftKey('th-8'))).toBe('')
  })
})

describe('the card the moment his box\'s send went (heardOn with the box)', () => {
  it('that box read, the other box still his to read, the card answered and listed, his words a new waiting box last', () => {
    const [first] = boxesOf(BREAD).open
    const t = heardOn(BREAD, undefined, 'Can I bake it in a loaf tin?', iso(1), { re: first!.ackId, seen: first!.ack })
    expect(t.state).toBe('answered')
    expect(t.messages[0]!.readAt).toBe(iso(1))
    expect(t.messages[1]!.readAt).toBeUndefined()
    const b = boxesOf(t)
    expect(b.open.map((x) => [x.kind, x.messages[0]?.text])).toEqual([['answer', 'And how hot should the oven be?'], ['waiting', 'Can I bake it in a loaf tin?']])
    expect(listedForHim([t], T0 + 60_000).map((x) => x.id)).toEqual([BREAD.id])
  })
  it('from the last unread box: the node\'s turn (working)', () => {
    const [, second] = boxesOf(BREAD).open
    const once = heardOn(BREAD, undefined, 'Thanks', iso(1), { re: 'tm-aaaaaaaaaaa1', seen: { id: 'tm-aaaaaaaaaaa1', at: iso(-10) } })
    const t = heardOn(once, undefined, 'And the lid?', iso(2), { re: second!.ackId, seen: second!.ack })
    expect(t.state).toBe('working')
  })
  it('without a box, as before: his words read the whole card and it is the node\'s turn', () => {
    expect(heardOn(BREAD, undefined, 'Thanks', iso(1)).state).toBe('working')
  })
})

describe('a box his Follow up read greys with "Followed up", under the one timer', () => {
  it('greyed in place, followed; another press of an Acknowledge on the card is an Acknowledge', () => {
    let m = stayBoxes(NO_STAYS, BREAD, ['tm-aaaaaaaaaaa1'], T0, true)
    expect(boxGreyed(m, BREAD.id, 'tm-aaaaaaaaaaa1')).toBe(true)
    expect(boxFollowed(m, BREAD.id, 'tm-aaaaaaaaaaa1')).toBe(true)
    m = stayBoxes(m, BREAD, ['tm-aaaaaaaaaaa2'], T0 + 1000)
    expect(boxFollowed(m, BREAD.id, 'tm-aaaaaaaaaaa2')).toBe(false)
    expect(boxFollowed(m, BREAD.id, 'tm-aaaaaaaaaaa1')).toBe(true)
  })
  it('the Acknowledge button on the last box still greys the card whole (today\'s rule)', () => {
    const m = stayAcked(NO_STAYS, BREAD, T0)
    expect(cardGreyed(m, BREAD.id)).toBe(true)
    expect(boxFollowed(m, BREAD.id, 'tm-aaaaaaaaaaa1')).toBe(false)
  })
})

// 2026-12-07, found by the phone port: a Follow up from a card's LAST unread box greyed the whole card
// "Acknowledged" and froze it for the stay; his question and the focus did not show.
describe('his words from the card\'s last unread box', () => {
  // Box 1 read by its Acknowledge earlier; box 2, the last unread one, is where he types.
  const ONE: OrgThread = { ...BREAD, messages: BREAD.messages.map((x, i) => (i === 0 ? { ...x, readAt: iso(-1) } : x)) } as OrgThread
  const ROLLS: OrgThread = { ...BREAD, id: 'th-rolls000001', title: 'Rolls' } as OrgThread
  const LAST = { re: 'tm-aaaaaaaaaaa2', seen: { id: 'tm-aaaaaaaaaaa2', at: iso(-5) } }
  const NOW = T0 + 60_000
  const placeOf = (rows: OrgThread[]) => Object.entries(groupThreads(rows, NOW)).find(([, ts]) => ts.some((t) => t.id === BREAD.id))?.[0]
  // As the page draws it the moment the send went (heardOn), then as the server filed it.
  const sent = heardOn(ONE, undefined, 'And with steam?', iso(1), LAST)
  const filed = { ...sent, messages: sent.messages.map((x) => (x.id.startsWith('local-') ? { ...x, id: 'tm-aaaaaaaaaaa3', at: iso(1.1), inBox: true, notLive: true } : x)) } as OrgThread
  // His Follow up hands the stay the words it sends (useAckStay heard): the message they file is the press itself.
  const kept = (): AckStays => stayFollowed(NO_STAYS, ONE, 'tm-aaaaaaaaaaa2', T0, true, 'And with steam?')
  const drawnOf = (m: AckStays, live: OrgThread) => drawStays([live], m)![0]!
  const settled = (live: OrgThread) => settleStays(kept(), [live], new Set(listedForHim([live], NOW).map((t) => t.id)))

  it('the server makes it the node\'s turn: the card would move to another group at once', () => {
    expect(sent.state).toBe('working')
    expect(placeOf([ONE])).toBe('read')
    expect(placeOf([filed])).not.toBe('read')
  })
  it('never greys the card whole: the box he typed in greys "Followed up", as on a card with other unread boxes', () => {
    const m = kept()
    expect(cardGreyed(m, BREAD.id)).toBe(false)
    expect(boxGreyed(m, BREAD.id, 'tm-aaaaaaaaaaa2')).toBe(true)
    expect(boxFollowed(m, BREAD.id, 'tm-aaaaaaaaaaa2')).toBe(true)
    // The same press on a card with another unread box: the same grey, the card not held in place.
    const other = stayFollowed(NO_STAYS, BREAD, 'tm-aaaaaaaaaaa2', T0, false)
    expect(boxFollowed(other, BREAD.id, 'tm-aaaaaaaaaaa2')).toBe(true)
    expect(other.stays.get(BREAD.id)!.kept).toBeUndefined()
  })
  it('his new question is drawn at once as the card\'s last box, live, and the card keeps its group', () => {
    // Main's rule (review C2); the task owner's decision 2026-12-13 took back the 2026-12-10 hold of his words.
    for (const live of [sent, filed]) {
      const m = settled(live)
      expect(m.stays.get(BREAD.id)?.kept, 'still kept').toBe(true)
      const t = drawnOf(m, live)
      expect(boxesOf(t).open.map((x) => [x.kind, x.messages[0]?.text])).toEqual([['answer', 'And how hot should the oven be?'], ['waiting', 'And with steam?']])
      expect(t.state).toBe('answered')
      expect(placeOf([t])).toBe('read')
      expect(listedForHim([t], NOW).map((x) => x.id)).toEqual([BREAD.id])
    }
  })
  it('a send held while a host is away (the server has not filed it yet): the card stays as it is, no news', () => {
    // Drawn as sent first (out of his view: the node's turn), then the server's read without his words.
    const first = settled(sent)
    expect(first.stays.get(BREAD.id)?.filed).toBe(true)
    const m = settleStays(first, [ONE], new Set(listedForHim([ONE], NOW).map((t) => t.id)))
    expect(m.stays.get(BREAD.id)?.kept).toBe(true)
    expect(boxFollowed(m, BREAD.id, 'tm-aaaaaaaaaaa2')).toBe(true)
  })
  it('holding words on his new question show live in its box; the card keeps its group', () => {
    const holding = { ...filed, messages: filed.messages.map((x) => (x.id === 'tm-aaaaaaaaaaa3' ? { ...x, answer: { text: 'Checking the oven manual.', at: iso(2), interim: true } } : x)) } as OrgThread
    const m = settled(holding)
    expect(m.stays.get(BREAD.id)?.kept).toBe(true)
    const t = drawnOf(m, holding)
    expect(t.messages.at(-1)!.answer?.text).toBe('Checking the oven manual.')
    expect(placeOf([t])).toBe('read')
  })
  it('the node\'s answer to it makes the card his to read again: the stay ends, the card drawn as the list holds it', () => {
    const told = { ...filed, state: 'answered', messages: filed.messages.map((x) => (x.id === 'tm-aaaaaaaaaaa3' ? { ...x, answer: { text: 'Yes, a tray of water on the bottom shelf.', at: iso(3) } } : x)) } as OrgThread
    const m = settled(told)
    expect(m).toBe(NO_STAYS)
    expect(drawnOf(m, told)).toBe(told)
  })
  it('at the one timer\'s end it leaves its place with the rest, then is drawn where its state puts it', () => {
    const m = stayAcked(kept(), ROLLS, T0 + 1_000)
    expect(m.deadline).toBe(T0 + 1_000 + ACK_STAY_MS)
    expect(releaseIds(m)).toEqual([BREAD.id, ROLLS.id])
    expect(releaseBoxes(m)).toEqual([[BREAD.id, 'tm-aaaaaaaaaaa2']])
    expect(placeOf([drawnOf(NO_STAYS, filed)])).toBe(placeOf([filed]))
  })
  it('a later Acknowledge of the card (its button) greys it whole as before', () => {
    expect(cardGreyed(stayAcked(kept(), drawnOf(kept(), filed), T0 + 1_000), BREAD.id)).toBe(true)
  })
})
