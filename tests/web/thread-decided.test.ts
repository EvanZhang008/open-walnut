import { describe, expect, it } from 'vitest'
import type { OrgThread, OrgThreadMessage } from '../../web/src/api/org-threads'
import { NO_STAYS, type Stay } from '../../web/src/components/org/ack-stay'
import type { AckStaysStore } from '../../web/src/components/org/ack-stay-store'
import type { CardBox } from '../../web/src/components/org/thread-card-boxes-model'
import { askedAgain, besidePictures, decidedStands, placeDecided, type LastDrawn, type Placed } from '../../web/src/components/org/thread-decided'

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
  it('says the question he wrote back on is asked again once it is, by its id, in the same words or other ones, and not before', () => {
    const wrote = [{ id: 'm1', text: 'Is Sunday dry?', at: '2026-01-01T01:00:00Z', answers: { ask_id: 'ask-1' } }] as unknown as OrgThreadMessage[], held = (at: string) => ({ id: 'ask-1', ask: 'Which day?', was: 'pending', at }) as OrgThread['heldAsk']
    for (const ask of ['Which day?', 'Which day is it, then?']) {
      // A card that only holds the question has no time of its own for it.
      const asks = (messages: OrgThreadMessage[], at: string) => [askedAgain(row({ ask, messages, needsAt: at }), row()), askedAgain(row({ ask, messages, needsAt: undefined, heldAsk: held(at) }), row({ needsAt: undefined, heldAsk: held('2026-01-01T00:00:00Z') }))]
      expect(asks(wrote, '2026-01-01T02:00:00Z'), ask).toEqual([true, true])
      expect(asks(wrote, '2026-01-01T00:00:00Z'), `${ask}: as it was`).toEqual([false, false])
      expect(asks([], '2026-01-01T02:00:00Z'), `${ask}: nothing of his on it`).toEqual([false, false])
    }
    expect(askedAgain(row({ askId: 'ask-2', messages: wrote, needsAt: '2026-01-01T02:00:00Z' }), row()), 'another question').toBe(false)
  })
  it('gives the decision back when his send was refused, and the card back when the stay is over', () => {
    const s = store()
    placeDecided(s, CARD, row(), stay(), drawn, PARTS, before)
    expect(keys(placeDecided(s, CARD, row(), stay({ said: undefined } as Partial<Stay>), drawn, PARTS, before))).toEqual(['a', 'decision'])
    placeDecided(s, CARD, row(), stay(), drawn, PARTS, before)
    expect(keys(placeDecided(s, CARD, row({ state: 'answered' }), undefined, [box('a')], {}, before))).toEqual(['a'])
    expect(decidedStands(s, CARD)).toBe(false)
  })
  it('gives the decision back for good once he took his answer back, asked at a new moment', () => {
    const opener = { at: '2026-01-01T00:00:00Z', replies: [{ name: 'A1', kind: 'ask', askId: 'ask-1' }] } as unknown as OrgThread['opener']
    for (const mark of [{ took: 'ask-1' }, { onQuestion: { askId: 'ask-1' } }, { re: 'opener', reReplies: ['A1'] }]) {
      const s = store(), his = (withdrawn: boolean) => ({ id: 'm1', author: 'user', text: 'Sunday', at: '2026-01-01T01:00:00Z', ...mark, ...(withdrawn ? { delivery: { withdrawn: true } } : {}) }) as unknown as OrgThreadMessage
      placeDecided(s, CARD, row(), stay(), drawn, PARTS, before)
      expect(keys(placeDecided(s, CARD, row({ state: 'answered', askId: undefined, needsAt: undefined, ask: undefined, messages: [his(false)] }), stay({ said: undefined } as Partial<Stay>), [box('a')], {}, before))).toEqual(['a', 'decision past'])
      const again = row({ opener, needsAt: '2026-01-01T02:00:00Z', messages: [his(true)] })
      expect(keys(placeDecided(s, CARD, again, stay({ said: undefined } as Partial<Stay>), drawn, PARTS, before))).toEqual(['a', 'decision'])
      expect(keys(placeDecided(s, CARD, again, stay({ row: again }), drawn, PARTS, before))).toEqual(['a', 'decision held'])
    }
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

describe('the words of the decision he answered are said once, in its picture', () => {
  // A letter's words and its choices are one box while it waits; answered in words of his own, the letter is a box of the thread's again.
  const WORDS = '**Which day?** Sunday is dry, Monday is not.', said = { ...box('decision', 'decision'), text: WORDS } as Box
  const words = (key: string, over: Partial<Box> = {}) => ({ ...box(key, 'opener'), text: WORDS, ...over }) as Box
  const asked: LastDrawn = { placed: [{ place: 'a', b: box('a') }, { place: 'decision', b: said }], parts: {} }
  const after = (drawn: Box[], was: LastDrawn = asked) => {
    const s = store()
    placeDecided(s, CARD, row(), stay(), [box('a'), said], {}, was)
    return placeDecided(s, CARD, row({ state: 'working', askId: undefined, needsAt: undefined, ask: undefined }), stay({ said: undefined, whole: false } as Partial<Stay>), drawn, {}, was)
  }
  it('no second box comes beside it, drawn or behind it', () => {
    const now = after([box('a'), words('opener')])
    expect(keys(now)).toEqual(['a', 'decision past'])
    expect(besidePictures(now, [words('opener')], row())).toEqual([])
  })
  it('one that stood there at his press, one that says more and one said since stand', () => {
    const beside: LastDrawn = { ...asked, earlier: [words('opener')] }
    expect(besidePictures(after([box('a')], beside), [words('opener')], row()), 'it moves nothing he sees').toHaveLength(1)
    expect(keys(after([box('a'), words('opener', { at: '2026-01-02T00:00:00Z' })]))).toEqual(['a', 'decision past', 'opener'])
    // Not read, and in the box he pressed in all the same: the next drawing of the card has it with its Acknowledge.
    expect(keys(after([box('a'), words('opener', { ack: { id: 'opener', at: 'x' } })]))).toEqual(['a', 'decision past'])
    expect(keys(after([box('a'), words('opener', { text: `${WORDS} It rained since.` })]))).toEqual(['a', 'decision past', 'opener'])
  })
  it('his message it was asked under keeps its bare look: the question said there too would push the picture down', () => {
    const TEXT = '**Which day?** Sunday is dry.', his = (text?: string) => ({ ...box('tm-1'), messages: [{ id: 'tm-1', text: 'When do we dig?' }], ...(text ? { text, decided: 'Which day?' } : {}) }) as unknown as Box
    const asks = { messages: [{ id: 'tm-1', text: 'When do we dig?', replies: [{ name: 'A1', kind: 'ask', ask: 'Which day?', text: TEXT }] }] } as unknown as Partial<OrgThread>
    const was: LastDrawn = { placed: [{ place: 'tm-1', b: his() }, { place: 'decision', b: box('decision', 'decision') }], parts: {} }
    const now = (text: string) => {
      const s = store()
      placeDecided(s, CARD, row(asks), stay({ row: row(asks) }), [his(), box('decision', 'decision')], {}, was)
      return placeDecided(s, CARD, row({ state: 'working', askId: undefined, needsAt: undefined, ask: undefined }), stay({ row: row(asks), said: undefined } as Partial<Stay>), [his(text)], {}, was)
    }
    expect(now(TEXT).map((x) => [x.place, x.b.text ?? null, x.b.decided ?? null])).toEqual([['tm-1', null, null], ['decision', null, null]])
    // Read before, it is among the read ones behind.
    const s = store(), behind: LastDrawn = { placed: [was.placed[1]!], earlier: [his()], parts: {} }
    placeDecided(s, CARD, row(asks), stay({ row: row(asks) }), [box('decision', 'decision')], {}, behind)
    const past = placeDecided(s, CARD, row({ state: 'working', askId: undefined, needsAt: undefined, ask: undefined }), stay({ row: row(asks), said: undefined } as Partial<Stay>), [], {}, behind)
    expect(besidePictures(past, [his(TEXT)], row()).map((b) => b.text ?? null)).toEqual([null])
    expect(now('It rained, so nobody dug.')[0]!.b.text, 'other words of the node show').toBe('It rained, so nobody dug.')
  })
  it('with no decision he answered on the card every box stands', () => {
    expect(besidePictures([{ place: 'a', b: box('a') }], [words('opener')], row())).toHaveLength(1)
  })
})
