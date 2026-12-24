import { describe, expect, it } from 'vitest'
import type { OrgThread, OrgThreadMessage } from '../../web/src/api/org-threads'
import { NO_STAYS, type Stay } from '../../web/src/components/org/ack-stay'
import type { AckStaysStore } from '../../web/src/components/org/ack-stay-store'
import type { CardBox } from '../../web/src/components/org/thread-card-boxes-model'
import { decidedStands, placeDecided, type LastDrawn, type Placed } from '../../web/src/components/org/thread-decided'

/** A decision he answered stays where he answered it, whatever the thread says next (thread-decided.ts). */
type Box = CardBox<OrgThreadMessage>
const box = (key: string, kind = 'answer') => ({ key, kind, messages: [] }) as unknown as Box
const row = (over: Partial<OrgThread> = {}) => ({ id: 'th-1', state: 'needs', askId: 'ask-1', needsAt: '2026-01-01T00:00:00Z', ask: 'Which day?', messages: [], ...over }) as OrgThread
const stay = (over: Partial<Stay> = {}) => ({ row: row(), base: '', filed: false, done: false, whole: true, boxes: new Set(), said: true, word: 'Chose Sunday', sent: { text: 'Sunday', pictures: 0, pick: true }, ...over }) as unknown as Stay
const store = (): AckStaysStore => ({ get: () => NO_STAYS, subscribe: () => () => {} })
const keys = (p: Placed[]) => p.map((x) => (x.b.kind === 'decision' ? `${x.place}${x.decided ? (x.live ? ' held' : ' past') : ''}` : x.place))
/** The drawn card he pressed in: a thread has as many as it is drawn (the Time view's conversations). */
const CARD = 'card-1'
const PARTS = { question: 'Which day?' }, before: LastDrawn = { placed: [{ place: 'a', b: box('a') }, { place: 'decision', b: box('decision', 'decision') }], parts: PARTS }
const drawn = [box('a'), box('decision', 'decision')]

describe('placeDecided', () => {
  it('draws a card with no answer of his as the thread says it', () => {
    expect(keys(placeDecided(store(), CARD, row(), undefined, drawn, PARTS, null))).toEqual(['a', 'decision'])
  })
  it('keeps the decision in its place once the thread has no decision, and what came since under it', () => {
    const s = store()
    expect(keys(placeDecided(s, CARD, row(), stay(), drawn, PARTS, before))).toEqual(['a', 'decision held'])
    const past = placeDecided(s, CARD, row({ state: 'answered', askId: undefined, needsAt: undefined, ask: undefined }), stay({ said: undefined, whole: false } as Partial<Stay>), [box('new'), box('a'), box('b')], {}, before)
    expect(keys(past)).toEqual(['a', 'decision past', 'new', 'b'])
    expect(past[1]!.decided).toMatchObject({ parts: PARTS, word: 'Chose Sunday', pick: 'Sunday' })
    expect(decidedStands(s, CARD)).toBe(true)
  })
  it('draws a question asked since under the one he answered, each with a key of its own', () => {
    const s = store()
    placeDecided(s, CARD, row(), stay(), drawn, PARTS, before)
    const next = placeDecided(s, CARD, row({ askId: 'ask-2', ask: 'Which hour?', needsAt: '2026-01-02T00:00:00Z' }), stay({ said: undefined } as Partial<Stay>), drawn, { question: 'Which hour?' }, before)
    expect(keys(next)).toEqual(['a', 'decision past', 'decision:1'])
    expect(new Set(next.map((x) => x.b.key)).size).toBe(3)
  })
  it('gives the decision back when his send was refused, and the card back when the stay is over', () => {
    const s = store()
    placeDecided(s, CARD, row(), stay(), drawn, PARTS, before)
    expect(keys(placeDecided(s, CARD, row(), stay({ said: undefined } as Partial<Stay>), drawn, PARTS, before))).toEqual(['a', 'decision'])
    placeDecided(s, CARD, row(), stay(), drawn, PARTS, before)
    expect(keys(placeDecided(s, CARD, row({ state: 'answered' }), undefined, [box('a')], {}, before))).toEqual(['a'])
    expect(decidedStands(s, CARD)).toBe(false)
  })
  it('keeps his pick marked when an answer that does not need him takes what he sent off the stay', () => {
    const s = store(), asked = row()
    placeDecided(s, CARD, row(), stay({ row: asked }), drawn, PARTS, before)
    const on = placeDecided(s, CARD, row({ state: 'answered', askId: undefined, needsAt: undefined, ask: undefined }), stay({ row: asked, sent: undefined } as Partial<Stay>), [box('a'), box('new')], PARTS, before)
    expect(keys(on)).toEqual(['a', 'decision held', 'new'])
    expect(on[1]!.decided).toMatchObject({ word: 'Chose Sunday', pick: 'Sunday' })
  })
  it('keeps nothing for a press that answers no decision', () => {
    for (const press of [{ snoozed: true }, { folded: true }, { said: undefined }]) {
      const s = store()
      placeDecided(s, CARD, row(), stay(press as unknown as Partial<Stay>), drawn, PARTS, before)
      expect(decidedStands(s, CARD), JSON.stringify(press)).toBe(false)
    }
  })
})
describe('placeDecided, by drawn card and by press', () => {
  it('keeps the decision in the card he pressed in alone: another item of the same thread draws none of it', () => {
    const s = store(), answered = stay(), live = row({ state: 'answered', askId: undefined, ask: undefined, needsAt: undefined })
    const other = [box('b')], seen: LastDrawn = { placed: [{ place: 'b', b: other[0]! }], parts: {} }
    placeDecided(s, CARD, row(), answered, drawn, PARTS, before)
    expect(keys(placeDecided(s, 'card-2', row(), answered, other, {}, seen))).toEqual(['b'])
    expect(keys(placeDecided(s, 'card-2', live, stay({ said: undefined } as Partial<Stay>), other, {}, seen))).toEqual(['b'])
    expect(decidedStands(s, 'card-2')).toBe(false)
    expect(keys(placeDecided(s, CARD, live, stay({ said: undefined } as Partial<Stay>), [box('a')], {}, before))).toEqual(['a', 'decision past'])
  })
  it('stands as the card is at his second answer when the first was refused', () => {
    const s = store()
    placeDecided(s, CARD, row(), stay(), drawn, PARTS, before)
    // Refused, and a message came above the question before he answered it again.
    const back = placeDecided(s, CARD, row(), stay({ said: undefined } as Partial<Stay>), [box('a'), box('came'), box('decision', 'decision')], PARTS, before)
    expect(keys(back)).toEqual(['a', 'came', 'decision'])
    const again = stay({ row: row() })
    expect(keys(placeDecided(s, CARD, row(), again, [box('a'), box('came'), box('decision', 'decision')], PARTS, { placed: back, parts: PARTS }))).toEqual(['a', 'came', 'decision held'])
  })
  it('does not depend on the whole card being greyed', () => {
    const s = store(), alone = stay({ whole: false })
    expect(keys(placeDecided(s, CARD, row(), alone, drawn, PARTS, before))).toEqual(['a', 'decision held'])
    expect(keys(placeDecided(s, CARD, row({ state: 'answered', askId: undefined, ask: undefined, needsAt: undefined }), stay({ said: undefined, whole: false } as Partial<Stay>), [box('a'), box('new')], {}, before))).toEqual(['a', 'decision past', 'new'])
  })
})
