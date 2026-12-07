/**
 * Each live box of a boxed card has its own Follow up field (experiment threads_box_input;
 * web/src/components/org/thread-card-boxes.tsx BoxField): which boxes draw one (live ones of a card
 * that waits on no decision, never one behind Earlier), what a send from one names, where its words
 * wait (one draft per box; the card's one field's words move into its newest box once), how the card
 * is drawn the moment the send went (useOrgThreads.ts heardOn: the server's own rule), and the greyed
 * box's "Followed up" under the one stay timer (ack-stay.ts). Invented baking data.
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

import { BOX_INPUT, BOX_KINDS, boxQuestionName, boxRefOf, cardBoxesOf, inputBoxes, type CardBox } from '../../web/src/components/org/thread-card-boxes-model'
import { boxDraftKey, cardDraftKey, carryCardDraft } from '../../web/src/components/org/thread-box-draft'
import { heardOn } from '../../web/src/components/org/useOrgThreads'
import { NO_STAYS, boxFollowed, boxGreyed, cardGreyed, settleStays, stayAcked, stayBoxes } from '../../web/src/components/org/ack-stay'
import { markDraftSent, readDraft, writeDraft } from '../../web/src/utils/drafts'
import { setReadsNothingRead } from '../../src/core/org/reads-nothing'
import { cardView, exchangesOf, listedForHim } from '../../src/core/org/thread-view'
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

describe('which boxes draw their own field', () => {
  it('every live box of a card that waits on no decision: its answers, its waiting questions, the node\'s own boxes', () => {
    const b = boxesOf(BREAD)
    expect(b.open.map((x) => x.kind)).toEqual(['answer', 'answer'])
    expect(inputBoxes(b).map((x) => x.key)).toEqual(['tm-aaaaaaaaaaa1', 'tm-aaaaaaaaaaa2'])
    const all = BOX_KINDS.filter((k) => k !== 'decision').map((k) => box(k))
    expect(inputBoxes({ decision: null, open: all }).map((x) => x.kind)).toEqual(['answer', 'holding', 'waiting', 'update', 'opener'])
  })
  it('none behind Earlier, and none on a card waiting on his decision (it keeps its own answer field)', () => {
    const read = { ...BREAD, messages: BREAD.messages.map((m) => ({ ...m, readAt: iso(0) })) } as OrgThread
    const b = boxesOf(read)
    expect(b.open).toEqual([])
    expect(b.earlier.length).toBe(2)
    expect(inputBoxes(b)).toEqual([])
    expect(inputBoxes({ decision: box('decision'), open: [box('answer')] })).toEqual([])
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
  it('words of a send from the card\'s field still on its way are no draft to carry', () => {
    writeDraft(cardDraftKey('th-3'), 'Is the oven hot yet?')
    markDraftSent(cardDraftKey('th-3'), 'Is the oven hot yet?')
    carryCardDraft('th-3', 'tm-b')
    expect(readDraft(boxDraftKey('th-3', 'tm-b'))).toBe('')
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
  it('a card greyed whole by its last box\'s Follow up stays greyed when his own words arrive: they are no news to him', () => {
    const m = stayAcked(NO_STAYS, BREAD, T0)
    const live = heardOn(BREAD, undefined, 'And the lid?', iso(1), { re: 'tm-aaaaaaaaaaa1', seen: { id: 'tm-aaaaaaaaaaa1', at: iso(-10) } })
    const filed = { ...live, messages: live.messages.map((x) => (x.id.startsWith('local-') ? { ...x, id: 'tm-aaaaaaaaaaa3', at: iso(1.1) } : x)) } as OrgThread
    expect(cardGreyed(settleStays(m, [filed], new Set([BREAD.id])), BREAD.id)).toBe(true)
    // The node's answer to it is news: the grey ends.
    const told = { ...filed, messages: filed.messages.map((x) => (x.id === 'tm-aaaaaaaaaaa3' ? { ...x, answer: { text: 'Yes, a loaf tin works.', at: iso(3) } } : x)) } as OrgThread
    expect(cardGreyed(settleStays(m, [told], new Set([BREAD.id])), BREAD.id)).toBe(false)
  })
})
