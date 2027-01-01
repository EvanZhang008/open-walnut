/**
 * A boxed card's one reply field (experiment threads_box_input; web/src/components/org/thread-card-field.tsx,
 * at the card's end since 2026-12-20, the task owner after review r1): which box a send from it files
 * under (the newest live box that takes words, never one behind Earlier; the open decision before any box),
 * what that send names, where his words wait (ONE key per card; words an earlier version left under a
 * box's or the decision's own key gathered into it once), how the card is drawn the moment the send went
 * (useOrgThreads.ts heardOn: the server's own rule), and the box's "Replied" grey under the one stay
 * timer (ack-stay.ts), also from the card's last unread box: never the card greyed whole, his new question
 * live, the card in its place until the timer. Invented baking data.
 */
import { NO_REPLY } from '../../src/core/org/box-ref'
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

import { decisionEntryOf } from '../../src/core/org/choice-reads'
import { BOX_INPUT, BOX_KINDS, boxRefOf, cardBoxesOf, replyBoxOf, type CardBox, type CardBoxes } from '../../web/src/components/org/thread-card-boxes-model'
import { filesUnderOf, lockOf, parsedLock, sendTargetOf, targetLineOf, type OpenDecision } from '../../web/src/components/org/card-field-target'
import { askReplyDraftKey, boxDraftKey, boxReplyDraftKey, cardDraftKey, cardTargetKey, decisionDraftKey, gatherCardDraft, goneWords, keepAsked, chatCardDraftKey, draftIn, endsIn, repliesIn, strayWords, typedInCard, unsentInto, wordsBackFrom } from '../../web/src/components/org/thread-box-draft'
import { boxReplyRef } from '../../web/src/components/org/box-reply-ref'
import { asBegun, asksOf, forgetBegun, noteAsks, noteBegun } from '../../web/src/components/org/words-begun'
import { heardOn } from '../../web/src/components/org/useOrgThreads'
import { ACK_STAY_MS, NO_STAYS, boxFollowed, boxGreyed, cardGreyed, stayAcked, stayBoxes, stayFollowed, type AckStays } from '../../web/src/components/org/ack-stay'
import { drawStays, releaseBoxes, releaseIds, settleStays } from '../../web/src/components/org/ack-stay-draw'
import { markDraftSent, readDraft, readDraftJson, writeDraft, writeDraftJson } from '../../web/src/utils/drafts'
import { KEPT_ATTACHMENTS_PREFIX } from '../../web/src/utils/kept-attachments-key'
import { setReadsNothingRead } from '../../src/core/org/reads-nothing'
import { cardView, exchangesOf, listedForHim } from '../../src/core/org/thread-view'
import { groupThreads } from '../../src/core/org/thread-groups'
import type { OrgThread } from '../../web/src/api/org-threads'
// Where the card's one field files a send no keystroke locked (thread-card-field.tsx calls sendTargetOf at his send).
const routed = (b: Pick<CardBoxes<any>, 'decision' | 'open'>): string => filesUnderOf(sendTargetOf(null, b.decision ? { id: 'own', ask: 'Which mulch?', question: 'Which mulch?' } : null, b))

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
  return cardBoxesOf({ exchanges: exchangesOf(t), entries: card.entries ?? [], waiting: card.asks ?? card.waiting, shared: new Set(), decision, pick: decisionEntryOf(card.entries ?? []), closed: !!t.closed })
}
const box = (kind: CardBox['kind'], extra: Partial<CardBox> = {}): CardBox => ({ key: `k-${kind}`, ackId: `k-${kind}`, kind, messages: [], at: iso(0), ack: null, ...extra })

describe('which box a send from the card\'s one field files under (2026-12-19: exactly one usable reply place per card)', () => {
  it('a card that waits on no decision: its newest live box, of any kind that takes words', () => {
    const b = boxesOf(BREAD)
    expect(b.open.map((x) => x.kind)).toEqual(['answer', 'answer'])
    expect(replyBoxOf(b)?.key).toBe('tm-aaaaaaaaaaa2')
    for (const k of BOX_KINDS.filter((x) => x !== 'decision')) {
      expect(replyBoxOf({ open: [box('answer', { key: 'k-older', at: iso(-1) }), box(k)] })?.key, k).toBe(`k-${k}`)
    }
  })
  it('none behind Earlier; on a card waiting on his decision the decision first, a box only once it is answered', () => {
    const read = { ...BREAD, messages: BREAD.messages.map((m) => ({ ...m, readAt: iso(0) })) } as OrgThread
    const b = boxesOf(read)
    expect(b.open).toEqual([])
    expect(b.earlier.length).toBe(2)
    expect(replyBoxOf(b)).toBeNull()
    // 2026-12-19, QA: a needs card drew an answer box's field and the decision's both; his reply files under the decision.
    for (const open of [[box('answer')], [box('waiting')], [box('update')], [box('answer'), box('waiting')]]) expect(routed({ decision: box('decision'), open })).toBe('decision')
    // In the stay after his choice (thread-card-field.tsx) his words follow up the newest box.
    expect(replyBoxOf({ open: [box('answer'), box('waiting', { key: 'k-newest' })] })?.key).toBe('k-newest')
    expect(typeof BOX_INPUT.decision).toBe('string')
  })
  it('with no decision a send files under the box replyBoxOf names, with no box under the card', () => {
    expect(routed({ decision: null, open: [box('answer'), box('waiting', { key: 'k-newest' })] })).toBe('k-newest')
    expect(routed({ decision: null, open: [] })).toBe('card')
  })
})

describe('what a send from the card\'s field names for its box', () => {
  it('its ack id, with its Acknowledge\'s time when it draws one; a waiting question\'s box names its message alone', () => {
    const [first] = boxesOf(BREAD).open
    expect(boxRefOf(first!)).toEqual({ re: 'tm-aaaaaaaaaaa1', at: iso(-10) })
    expect(boxRefOf(box('waiting', { ackId: 'tm-aaaaaaaaaaa9' }))).toEqual({ re: 'tm-aaaaaaaaaaa9' })
  })
  const said = (kind: string) => [{ id: 'tm-aaaaaaaaaaa1', req: 4, replies: [{ name: 'A3', kind }] }, { id: 'tm-aaaaaaaaaaa2', req: 4 }, { id: 'tm-aaaaaaaaaaa3', req: 5 }] as never
  it('a key that names one reply: the last message of its Request and that reply; a decision made there by no name, or it would be answered again', () => {
    expect(boxRefOf(box('answer', { ackId: '#4 A3' }), said('answer'))).toEqual({ re: 'tm-aaaaaaaaaaa2', replies: ['A3'] })
    expect(boxRefOf(box('answer', { ackId: '#4 A3' }), said('ask'))).toEqual({ re: 'tm-aaaaaaaaaaa2' })
    // Its key is the thread's newest words: still a box under his question, and what he types there is part of it.
    const his = { id: 'tm-aaaaaaaaaaa1', at: iso(-20), text: 'Is it on?' }, held = [{ ...his, req: 4, replies: [{ name: 'A3', kind: 'answer', at: iso(-10) }] }] as never
    const under = (more: object) => ({ ...box('answer', { ackId: 'description' }), messages: [his], ...more }) as never
    expect(boxRefOf(under({ ack: { id: 'description', at: iso(-10) } }), held)).toEqual({ re: his.id, replies: ['A3'] })
    expect(boxRefOf(under({ ack: null }), held)).toEqual({ re: his.id })
    // Words no reply records, or a thread from before numbers: by the summary, as they are read.
    expect(boxRefOf(under({ ack: { id: 'description', at: iso(-1) } }), held)).toEqual({ re: 'description', at: iso(-1) })
  })
  it('his Reply names the message it is typed under and the reply he saw there; under the first post, the first post', () => {
    const t = { id: 'th-aaaaaaaaaaa1', state: 'answered', opener: { text: 'x' }, messages: said('answer') } as unknown as OrgThread
    expect(boxReplyRef(t, box('answer', { ackId: '#4 A3' }))).toEqual({ re: 'tm-aaaaaaaaaaa2', replies: ['A3'] })
    expect(boxReplyRef(t, box('waiting', { ackId: 'tm-aaaaaaaaaaa3' }))).toEqual({ re: 'tm-aaaaaaaaaaa3' })
    expect(boxReplyRef(t, box('answer', { ackId: 'opener' }))).toEqual({ re: 'opener' })
    expect(boxReplyRef(t, box('decision', { ackId: 'tm-aaaaaaaaaaa3' }))).toEqual({ re: 'tm-aaaaaaaaaaa3' })
  })
  it('his Reply on one reply names that reply by its id, with its own time; none for a question he is asked, or words no reply says', () => {
    const his = { id: 'tm-aaaaaaaaaaa1', at: iso(-20), text: 'Is it on?' }, reply = { name: 'A3', id: 'rp-aaaaaaaaaa03', kind: 'answer', text: 'It is on.', at: iso(-12) }
    const on = (r: object) => ({ id: 'th-aaaaaaaaaaa1', state: 'answered', status5: { messages: { 'rp-aaaaaaaaaa03': 'read' }, boxes: {} }, messages: [{ ...his, req: 4, replies: [{ ...reply, ...r }] }] }) as unknown as OrgThread
    const its = (text: string, at = iso(-12)) => box('answer', { ackId: his.id, messages: [his], text, at, ack: { id: his.id, at: iso(-10) } } as never)
    expect(boxReplyRef(on({}), its('It is on.'))).toEqual({ re: his.id, at: iso(-12), reply: 'rp-aaaaaaaaaa03' })
    expect(boxReplyRef(on({ kind: 'ask' }), its('It is on.'))).toEqual({ re: his.id, at: iso(-10) })
    expect(boxReplyRef(on({}), its('It was off all week.', iso(-3)))).toEqual({ re: his.id, at: iso(-10) })
    // Two under one message: the one his Reply key stands under, the last drawn.
    const next = { name: 'A4', id: 'rp-aaaaaaaaaa04', kind: 'update', text: 'It is off again.', at: iso(-5) }
    const two = { ...on({}), messages: [{ ...his, req: 4, replies: [reply, next] }] } as unknown as OrgThread
    expect(boxReplyRef(two, { ...its('It is on.'), more: [{ text: next.text, at: next.at }] } as never)).toEqual({ re: his.id, at: next.at, reply: next.id })
    // The second came while he typed: his words are on the first, and the second stays his to read. Begun on another box: on none here.
    const both = (upTo: string | null) => ({ ...its('It is on.'), more: [{ text: next.text, at: next.at }], ack: null, upTo }) as never
    expect(boxReplyRef(two, both(reply.at))).toEqual({ re: his.id, at: reply.at, reply: reply.id })
    expect(boxReplyRef(two, both(null))).toEqual({ re: his.id, replies: [NO_REPLY] })
  })
})

describe('words wait under ONE key per card', () => {
  // The decision the card's thread records (card-field-target.ts decisionOf).
  const BAKE: OpenDecision = { id: 'own', ask: 'Bake on Saturday or Sunday?', question: 'Bake on Saturday or Sunday?' }
  it('the card\'s key is apart from every thread\'s, and from the keys an earlier version kept', () => {
    expect(new Set([cardDraftKey('th-1'), cardDraftKey('th-2'), boxDraftKey('th-1', 'tm-a'), decisionDraftKey('th-1', BAKE)]).size).toBe(4)
  })
  it('words an earlier version left under a box\'s own key come into the card\'s key once, never over its own words', () => {
    writeDraft(boxDraftKey('th-1', 'tm-b'), 'Rye or spelt for the next loaf?')
    gatherCardDraft('th-1', ['tm-a', 'tm-b'])
    expect(readDraft(cardDraftKey('th-1'))).toBe('Rye or spelt for the next loaf?')
    expect(readDraft(boxDraftKey('th-1', 'tm-b'))).toBe('')
    gatherCardDraft('th-1', ['tm-a', 'tm-b'])
    expect(readDraft(cardDraftKey('th-1'))).toBe('Rye or spelt for the next loaf?')
    // Each box in order; the others stay where they are (never joined), and so do the decision's.
    writeDraft(decisionDraftKey('th-2', BAKE), 'Wait for March')
    writeDraft(boxDraftKey('th-2', 'tm-a'), 'Older words')
    writeDraft(boxDraftKey('th-2', 'tm-b'), 'Newer words')
    gatherCardDraft('th-2', ['tm-a', 'tm-b'])
    expect(readDraft(cardDraftKey('th-2'))).toBe('Older words')
    expect(readDraft(boxDraftKey('th-2', 'tm-b'))).toBe('Newer words')
    expect(readDraft(decisionDraftKey('th-2', BAKE))).toBe('Wait for March')
    // The card's own words stay.
    writeDraft(cardDraftKey('th-3'), 'The card\'s own words')
    writeDraft(boxDraftKey('th-3', 'tm-a'), 'The box\'s words')
    gatherCardDraft('th-3', ['tm-a'])
    expect(readDraft(cardDraftKey('th-3'))).toBe('The card\'s own words')
    expect(readDraft(boxDraftKey('th-3', 'tm-a'))).toBe('The box\'s words')
  })
  it('words of a send still on its way are no draft to gather', () => {
    writeDraft(boxDraftKey('th-4', 'tm-b'), 'Is the oven hot yet?')
    markDraftSent(boxDraftKey('th-4', 'tm-b'), 'Is the oven hot yet?')
    gatherCardDraft('th-4', ['tm-b'])
    expect(readDraft(cardDraftKey('th-4'))).toBe('')
  })
  // Review r3 finding 3: gathered words had no lock, so on a card with an open decision a box's follow-up became its answer.
  it('gathered words are a reply; his answer to a question no longer asked is found under that question\'s key', () => {
    writeDraft(boxDraftKey('th-5', 'tm-a'), 'Does rye need a longer rest?')
    gatherCardDraft('th-5', ['tm-a'])
    expect(readDraft(cardDraftKey('th-5'))).toBe('Does rye need a longer rest?')
    expect(parsedLock(readDraftJson(cardTargetKey('th-5'))), 'a box\'s follow-up stays a reply').toEqual({ to: 'reply' })
    expect(sendTargetOf(parsedLock(readDraftJson(cardTargetKey('th-5'))), BAKE, { open: [box('answer')] }), 'never the open decision\'s answer').toMatchObject({ to: 'box', gone: false })
    // His answer stays under its question's key, whatever kind of field it is in; asked no more, it is found (thread-box-reply.tsx WordsAtEnd).
    const REST: OpenDecision = { id: 'own', ask: 'Rest it overnight?', question: 'Rest it overnight?' }, ASKED: OpenDecision = { id: 'ask:a-1', ask: 'Which tin?', question: 'Which tin?' }
    writeDraft(decisionDraftKey('th-6', BAKE), 'Sunday, after the market')
    expect([goneWords('th-6', [BAKE]), goneWords('th-6', [REST])]).toEqual([[], [decisionDraftKey('th-6', BAKE)]])
    writeDraft('draft:ask-reply:s-1:a-1', 'The long one')
    keepAsked('th-6', ASKED, 'draft:ask-reply:s-1:a-1')
    expect(goneWords('th-6', [BAKE, ASKED])).toEqual([])
    expect(goneWords('th-6', [BAKE])).toEqual(['draft:ask-reply:s-1:a-1'])
    writeDraft('draft:ask-reply:s-1:a-1', '')
    keepAsked('th-6', ASKED, 'draft:ask-reply:s-1:a-1')
    expect(goneWords('th-6', [])).toEqual([decisionDraftKey('th-6', BAKE)])
    // One an earlier version kept with no question named answers none.
    writeDraft('draft:thread-follow:th-6:decision', 'Or Monday')
    expect(goneWords('th-6', [BAKE])).toEqual(['draft:thread-follow:th-6:decision'])
    // Nothing gathered: no lock written.
    gatherCardDraft('th-7', ['tm-a'])
    expect(readDraft(cardTargetKey('th-7'))).toBe('')
  })
  // The decision's own answer is one field in every view: words he began for it at the card's end, or in its Reply, are in it (2026-12-26).
  it('words he began for the question elsewhere on its card go to its own field, whatever its kind; never words for something else, nor over its own', () => {
    for (const into of [decisionDraftKey('th-8', BAKE), 'draft:ask-reply:task-1:ask-1', 'draft:choice-reply:board-1:c-1']) {
      for (const [from, beside] of [[cardDraftKey('th-8'), cardTargetKey('th-8')], [boxReplyDraftKey('th-8', 'decision'), `${boxReplyDraftKey('th-8', 'decision')}:for`]] as const) {
        writeDraft(from, 'Sunday, after the market')
        writeDraftJson(beside, lockOf(BAKE))
        wordsBackFrom('th-8', { ...BAKE, id: 'ask:another' }, into, 'decision')
        expect(readDraft(into), 'begun for another question').toBe('')
        writeDraft(into, 'Its own')
        wordsBackFrom('th-8', BAKE, into, 'decision')
        expect([readDraft(into), readDraft(from)]).toEqual(['Its own', 'Sunday, after the market'])
        writeDraft(into, '')
        wordsBackFrom('th-8', BAKE, into, 'decision')
        expect(readDraft(into)).toBe('Sunday, after the market')
        for (const gone of [from, beside]) expect(readDraft(gone), 'in one place').toBe('')
        writeDraft(into, '')
      }
    }
    writeDraft(cardDraftKey('th-9'), 'Does rye need a longer rest?')
    writeDraftJson(cardTargetKey('th-9'), lockOf(null))
    wordsBackFrom('th-9', BAKE, decisionDraftKey('th-9', BAKE))
    expect(readDraft(cardDraftKey('th-9')), 'a follow-up stays the card\'s').toBe('Does rye need a longer rest?')
  })
})

describe('words moved to another field of their question', () => {
  const PICTURES = '[{"id":"pan"}]', files = (key: string) => localStorage.getItem(`${KEPT_ATTACHMENTS_PREFIX}${key}`)
  const TASKS: OpenDecision = { id: 'ask:bake', ask: 'Bake on Sunday?', question: 'Bake on Sunday?' }, OWN: OpenDecision = { ...TASKS, id: 'own', askId: 'bake' }
  it.each([['Sunday, ', 'words and a picture'], ['', 'a picture alone']])('take their picture along: "%s" (%s)', (text) => {
    const from = askReplyDraftKey('s-1', 'bake'), into = decisionDraftKey('th-5', OWN)
    if (text) writeDraft(from, text)
    localStorage.setItem(`${KEPT_ATTACHMENTS_PREFIX}${from}`, PICTURES)
    keepAsked('th-5', TASKS, from)
    wordsBackFrom('th-5', OWN, into)
    expect([readDraft(into), files(into)]).toEqual([text, PICTURES])
    expect([readDraft(from), files(from)]).toEqual(['', null])
  })
  it('are not taken out of a field he has on the page, and what two fields of one question hold is never hidden', () => {
    const from = askReplyDraftKey('s-1', 'bake'), into = decisionDraftKey('th-5', OWN), keep = () => keepAsked('th-5', TASKS, from)
    writeDraft(from, 'Mulch now'); keep()
    vi.stubGlobal('document', { querySelectorAll: () => [{ dataset: { draftKey: from } }] })
    try { wordsBackFrom('th-5', OWN, into) } finally { vi.unstubAllGlobals() }
    expect([readDraft(from), readDraft(into)]).toEqual(['Mulch now', ''])
    // An empty field takes them as it is drawn: none is stray yet.
    expect(strayWords('th-5', [OWN])).toEqual([])
    wordsBackFrom('th-5', OWN, into)
    expect(readDraft(into)).toBe('Mulch now')
    writeDraft(from, 'Mulch now, the long bed first'); keep()
    expect(strayWords('th-5', [OWN])).toEqual([from])
    noteAsks(into, 'bake')
    expect(strayWords('th-5', [TASKS]), 'where the other field is drawn').toEqual([into])
  })
  it('joined with words for another question, they name none', () => {
    const one = askReplyDraftKey('s-1', 'bake'), two = askReplyDraftKey('s-1', 'rest')
    for (const [key, id, text] of [[one, 'bake', 'Sunday'], [two, 'rest', 'Twelve hours']] as const) { writeDraft(key, text); noteAsks(key, id); keepAsked('th-5', { id: `ask:${id}`, ask: id, question: id }, key) }
    unsentInto('th-5', [], undefined)
    expect(readDraft(cardDraftKey('th-5')).split('\n').sort()).toEqual(['Sunday', 'Twelve hours'])
    expect(asksOf(cardDraftKey('th-5'))).toBeUndefined()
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

describe('a box his Follow up read greys with "Replied", under the one timer', () => {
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
  it('never greys the card whole: the box he typed in greys "Replied", as on a card with other unread boxes', () => {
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

describe('where words he has not sent are drawn: on the card that holds what he wrote on (messageOf)', () => {
  type T = OrgThread
  const msgs = (...ids: Array<[string, string?]>) => ids.map(([id, mergedFrom]) => ({ id, at: iso(0), text: id, ...(mergedFrom ? { mergedFrom } : {}) }))
  const kept = { id: 'th-b', was: ['th-a'], messages: msgs(['tm-b1'], ['tm-a1', 'th-a'], ['tm-a2', 'th-a'], ['tm-b2']) } as unknown as T
  const undone = { id: 'th-b', messages: msgs(['tm-b1'], ['tm-b2']) } as unknown as T
  const home = { id: 'th-a', messages: msgs(['tm-a1'], ['tm-a2']) } as unknown as T
  const one = (t: T, id: string) => ({ key: id, messages: t.messages.filter((m) => m.id === id) })
  const at = (t: T, id: string) => repliesIn(t, [one(t, id)])
  const all = () => Object.fromEntries(Array.from({ length: localStorage.length }, (_, i) => [localStorage.key(i), localStorage.getItem(localStorage.key(i)!)]))

  it('a Reply: under its message on the card that holds it, and on its own card again after the Undo; nothing is written', () => {
    const key = boxReplyDraftKey('th-a', 'tm-a1')
    writeDraft(key, 'Rye or wheat?')
    const before = all()
    expect([at(home, 'tm-a1'), at(kept, 'tm-a1'), at(kept, 'tm-b2'), at(undone, 'tm-b2')]).toEqual([[key], [key], [], []])
    expect(all()).toEqual(before)
  })
  it('a Reply to a message a box is not named by (two waiting questions, one box): in that box, for that message', () => {
    const key = boxReplyDraftKey('th-a', 'tm-a1'), box = { key: 'tm-b2', messages: kept.messages.filter((m) => ['tm-a1', 'tm-b2'].includes(m.id)) }
    writeDraft(key, 'Rye or wheat?')
    expect(repliesIn(kept, [box])).toEqual([key])
    expect(draftIn(kept, [box], key)).toEqual({ m: 'tm-a1', box })
  })
  it('words in the merged card\'s field: under the message he had before him, else that thread\'s newest; never on a card it was not merged into', () => {
    const key = cardDraftKey('th-a')
    writeDraft(key, 'Rye or wheat?')
    expect([at(kept, 'tm-a1'), at(kept, 'tm-a2')]).toEqual([[], [key]])
    noteBegun(key, 'Rye or wheat?', { key: 'tm-a1', ack: null })
    expect([at(kept, 'tm-a1'), at(kept, 'tm-a2'), at(undone, 'tm-b2')]).toEqual([[key], [], []])
    expect([typedInCard(kept), typedInCard(undone)]).toEqual([true, false])
  })
  it('a picture with no words counts; what stands beside a draft, and a chat card\'s own words, do not', () => {
    const key = boxReplyDraftKey('th-a', 'tm-a1')
    localStorage.setItem(`walnut.attachments:${key}`, '[{}]')
    writeDraft(chatCardDraftKey('th-a', 'row-1'), 'In the chat')
    writeDraftJson(`${key}:for`, lockOf(null))
    expect(['tm-b1', 'tm-a1', 'tm-a2', 'tm-b2'].map((m) => at(kept, m))).toEqual([[], [key], [], []])
  })
  it('two drafts for one message are both there, the box\'s own first', () => {
    const [mine, theirs] = [boxReplyDraftKey('th-b', 'tm-a1'), boxReplyDraftKey('th-a', 'tm-a1')]
    writeDraft(theirs, 'Rye or wheat?'); writeDraft(mine, 'Twelve hours.')
    expect(at(kept, 'tm-a1')).toEqual([mine, theirs])
  })
  it('a Reply in the box of one older reply (its key holds that reply\'s time) is under its message too; the records beside it are no draft', () => {
    const box = `tm-a1:${iso(1)}`, key = boxReplyDraftKey('th-a', box)
    writeDraft(key, 'Rye or wheat?')
    noteBegun(key, 'Rye or wheat?', { key: box, ack: null })
    writeDraftJson(`${key}:for`, lockOf(null))
    expect(['tm-b1', 'tm-a1', 'tm-a2', 'tm-b2'].map((m) => at(kept, m))).toEqual([[], [key], [], []])
  })
  it('a key that names one reply: a send begun before it came reads none, one begun with it before him reads it', () => {
    const key = cardDraftKey('th-a'), b = { key: 'tm-a1', ackId: '#1 A2', ack: { id: '#1 A2', at: iso(5) }, messages: [{ id: 'tm-a1', req: 1 }] } as unknown as Parameters<typeof boxRefOf>[0] & { key: string }
    noteBegun(key, 'Rye', { key: 'tm-a1', ack: { id: '#1 A1', at: iso(3) } })
    expect(boxRefOf(asBegun(key, b))).toEqual({ re: 'tm-a1' })
    forgetBegun(key)
    noteBegun(key, 'Rye', { key: 'tm-a1', ack: { id: '#1 A2', at: iso(5) } })
    expect(boxRefOf(asBegun(key, b))).toEqual({ re: 'tm-a1', replies: ['A2'] })
  })
  it('no message of his to be under (a thread its agent opened, or the one he began on split away since): at the card\'s end, whatever he wrote, never under another question and never kept unseen', () => {
    const opened = { id: 'th-b', was: ['th-a'], messages: [] } as unknown as T
    const post = { key: 'opener', messages: [] }
    const field = cardDraftKey('th-a'), reply = boxReplyDraftKey('th-a', 'opener'), picture = boxReplyDraftKey('th-a', 'description')
    writeDraft(field, 'Rye or wheat?'); writeDraft(reply, 'Rye.')
    noteBegun(field, 'Rye or wheat?', { key: 'opener', ack: null })
    localStorage.setItem(`walnut.attachments:${picture}`, '[{}]')
    expect(repliesIn(opened, [post])).toEqual([])
    expect(endsIn(opened, [post]).sort()).toEqual([field, reply, picture].sort())
    expect(typedInCard(opened)).toBe(true)
    // His own message comes later: they stay where they are.
    const wrote = { ...opened, messages: msgs(['tm-b9']) } as unknown as T
    expect([at(wrote, 'tm-b9'), endsIn(wrote, [one(wrote, 'tm-b9')]).length]).toEqual([[], 3])
    // Undone: on their own card again.
    expect(endsIn({ ...opened, was: undefined } as unknown as T, [post])).toEqual([])
    localStorage.clear()
    writeDraft(field, 'Rye or wheat?')
    noteBegun(field, 'Rye or wheat?', { key: 'tm-a9', ack: null })
    expect([at(kept, 'tm-a2'), endsIn(kept, kept.messages.map((m) => one(kept, m.id)))]).toEqual([[], [field]])
  })
  it('a send of words he began on another card reads only what he had before him there', () => {
    const key = cardDraftKey('th-a'), b = { key: 'tm-a1', ack: { id: 'tm-a1', at: iso(5) } }
    expect(asBegun(key, b, true).ack).toBeNull()
    noteBegun(key, 'Rye', { key: 'tm-a1', ack: { id: 'tm-a1', at: iso(3) } })
    expect(asBegun(key, b, true).ack).toEqual({ id: 'tm-a1', at: iso(3) })
    expect(asBegun(key, { ...b, key: 'tm-b1' }, true).ack).toBeNull()
  })
})
