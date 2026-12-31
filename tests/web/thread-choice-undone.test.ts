/**
 * His choice on a decision that came to nothing leaves nothing of itself on the card: the server refused it, or he took
 * it back before anything read it (web/src/components/org/ack-stay.ts refuseChoice; ack-stay-draw.ts settleStays,
 * src/core/org/thread-take-back.ts). What he pressed beside it stays greyed. Invented orchard data.
 */
import { describe, expect, it } from 'vitest'
import { DECISION_BOX, NO_STAYS, boxGreyed, cardGreyed, choseWordOf, placeOnly, refuseChoice, stayBoxes, stayChose, stayLastBox } from '../../web/src/components/org/ack-stay'
import { drawStays, settleStays } from '../../web/src/components/org/ack-stay-draw'
import { pickedOf, sentOf, withSent } from '../../web/src/components/org/stay-sent'
import type { OrgThread } from '../../web/src/api/org-threads'

const T0 = Date.parse('2026-12-24T09:00:00.000Z')
const iso = (min: number) => new Date(T0 + min * 60_000).toISOString()
const ID = 'th-0d0000000000', PRUNED = 'tm-0d0000000001', PICK = 'tm-0d0000000002'
const OPTIONS = [{ id: 'o-1', label: 'Net it' }, { id: 'o-2', label: 'Leave it' }]
const answered = { id: PRUNED, at: iso(-40), text: 'Is the row pruned?', via: 'chat', answer: { text: 'Pruned.', at: iso(-35) } }
const ASKS = { id: ID, title: 'Orchard row', state: 'needs', createdAt: iso(-60), updatedAt: iso(-10), needsAt: iso(-10), ask: 'Net the row now?', options: OPTIONS, messages: [answered] } as unknown as OrgThread
const pick = (id: string, min: number, withdrawn: boolean) => ({ id, at: iso(min), text: 'Net it', via: 'follow-up', chose: true, readsNothing: true, took: { ask: 'Net the row now?', needsAt: iso(-10) }, ...(withdrawn ? { delivery: { state: 'dropped', at: iso(min + 1), withdrawn: true } } : {}) })
/** The server's row once his pick is filed, and once he took it back: the decision as it was, his message there and withdrawn. */
const WENT = { ...ASKS, state: 'working', options: undefined, ask: undefined, updatedAt: iso(1), messages: [answered, pick(PICK, 1, false)] } as unknown as OrgThread
const BACK = { ...ASKS, updatedAt: iso(2), messages: [answered, pick(PICK, 1, true)] } as unknown as OrgThread
const chose = (m = NO_STAYS, owed = false, row = ASKS) => withSent(stayChose(m, row, T0, 'Chose Net it', owed, 'Net it'), ID, { text: 'Net it', pictures: 0, pick: true })
const settle = (m: ReturnType<typeof chose>, row: OrgThread, every = true) => settleStays(m, [row], new Set(row.state === 'needs' ? [ID] : []), every, new Set(), () => row.state === 'needs')

describe('a choice the server refused', () => {
  it('after he acknowledged another box meanwhile: that box stays greyed, and nothing of the choice stays', () => {
    for (const press of [(m: ReturnType<typeof chose>) => stayBoxes(m, ASKS, [PRUNED], T0 + 100), (m: ReturnType<typeof chose>) => stayLastBox(m, ASKS, PRUNED, T0 + 100)]) {
      const m = refuseChoice(press(chose(NO_STAYS, true)), ID, undefined, true)
      const s = m.stays.get(ID)!
      expect(boxGreyed(m, ID, PRUNED)).toBe(true)
      expect(boxGreyed(m, ID, DECISION_BOX)).toBe(false)
      expect([s.said, s.word, s.sent, s.kept, s.pressWords]).toEqual([undefined, undefined, undefined, undefined, undefined])
      expect([choseWordOf(m, ID, DECISION_BOX), sentOf(m, ID), pickedOf(m, ID)]).toEqual([undefined, undefined, undefined])
      // Drawn from the row as it is now, never as at the choice.
      const later = { ...ASKS, title: 'Orchard row, the long one' } as OrgThread
      expect(drawStays([later], m)![0]!.title).toBe('Orchard row, the long one')
    }
  })
})

describe('a choice he took back before anything read it', () => {
  it('the card is live again in its place, its decision asking as before', () => {
    const went = settle(chose(), WENT)
    expect(cardGreyed(went, ID), 'greyed while his pick is on its way').toBe(true)
    const back = settle(went, BACK)
    expect(cardGreyed(back, ID)).toBe(false)
    expect(boxGreyed(back, ID, DECISION_BOX)).toBe(false)
    expect(placeOnly(back.stays.get(ID)!), 'only its place is held').toBe(true)
    const drawn = drawStays([BACK], back)![0]!
    expect([drawn.state, drawn.options]).toEqual(['needs', OPTIONS])
    expect(settle(back, BACK), 'and the list is at rest').toBe(back)
  })
  it('to the question of its task the card only holds, which his message names and no message of the thread took: live again too', () => {
    const named = (row: OrgThread): OrgThread => ({ ...row, askId: 'ask-aaaaaa', messages: row.messages.map((m) => (m.id === PICK ? { ...m, took: undefined, onQuestion: { askId: 'ask-aaaaaa', named: true } } : m)) }) as OrgThread
    const went = settle(chose(NO_STAYS, false, named(ASKS)), named(WENT))
    expect(cardGreyed(went, ID)).toBe(true)
    const back = settle(went, named(BACK))
    expect(cardGreyed(back, ID)).toBe(false)
    expect(placeOnly(back.stays.get(ID)!)).toBe(true)
    // Answered in the box it stands in, as a question the card keeps open is: the words name that box alone.
    const boxed = (row: OrgThread): OrgThread => ({ ...row, askId: 'ask-aaaaaa', opener: { at: iso(0), replies: [{ name: 'A1', kind: 'ask', askId: 'ask-aaaaaa' }] }, messages: row.messages.map((m) => (m.id === PICK ? { ...m, took: undefined, re: 'opener', reReplies: ['A1'] } : m)) }) as unknown as OrgThread
    expect(cardGreyed(settle(settle(chose(NO_STAYS, false, boxed(ASKS)), boxed(WENT)), boxed(BACK)), ID)).toBe(false)
    // One to another question of the card says nothing of this one.
    expect(cardGreyed(settle(went, { ...named(BACK), askId: 'ask-bbbbbb' } as OrgThread), ID)).toBe(true)
  })
  it('with a box he greyed beside it: that box stays greyed, his withdrawn words no act of his after it', () => {
    const back = settle(settle(chose(stayBoxes(NO_STAYS, ASKS, [PRUNED], T0), true), WENT), BACK)
    expect(cardGreyed(back, ID)).toBe(false)
    expect([boxGreyed(back, ID, PRUNED), boxGreyed(back, ID, DECISION_BOX)]).toEqual([true, false])
    expect(sentOf(back, ID)).toBeUndefined()
    expect(settle(back, BACK)).toBe(back)
  })
  it('his second choice then greys as usual, before the server has filed it and after', () => {
    const second = chose(settle(settle(chose(), WENT), BACK), false, BACK)
    expect(cardGreyed(settle(second, BACK), ID), 'the message taken back is from before this press').toBe(true)
    const filed = { ...WENT, updatedAt: iso(3), messages: [answered, pick(PICK, 1, true), pick('tm-0d0000000003', 3, false)] } as unknown as OrgThread
    expect(cardGreyed(settle(second, filed), ID)).toBe(true)
  })
  it('on a list that holds no press the stay simply ends', () => {
    expect(settle(chose(), BACK, false).stays.size).toBe(0)
  })
  it.each(['letter', 'choice'] as const)('to the %s the card holds, which no message of the thread says: live again once its mark says it asks him again', (kind) => {
    const held = (row: OrgThread, mark: object): OrgThread => ({ ...row, messages: [answered], [kind]: { id: 'it-1', task: 'orchard', board: 'orchard', options: [], ...mark } }) as OrgThread
    const went = settle(chose(NO_STAYS, false, held(ASKS, {})), held({ ...WENT, state: 'answered' } as OrgThread, { done: true }))
    expect(cardGreyed(went, ID)).toBe(true)
    // A read from before the server filed his answer is none.
    expect(cardGreyed(settle(chose(NO_STAYS, false, held(ASKS, {})), held({ ...ASKS }, {})), ID)).toBe(true)
    const back = settle(went, held(BACK, { again: iso(2) }))
    expect(cardGreyed(back, ID)).toBe(false)
    expect(placeOnly(back.stays.get(ID)!)).toBe(true)
    // Answered again, it greys as any answer does, the mark of the last take-back on the card or not.
    expect(cardGreyed(settle(chose(NO_STAYS, false, held(BACK, { again: iso(2) })), held({ ...BACK }, { again: iso(2) })), ID)).toBe(true)
  })
  it('a decision asked anew with nothing withdrawn is no take-back', () => {
    const again = { ...BACK, messages: [answered, pick(PICK, 1, false)] } as unknown as OrgThread
    expect(placeOnly(settle(chose(), again).stays.get(ID)!), 'news, as before').toBe(false)
  })
})
