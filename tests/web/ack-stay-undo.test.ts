/**
 * The Undo on a card or box greyed by his Acknowledge (web/src/components/org/ack-stay.ts pressFiled,
 * undoOf, undoStay; useAckStay.tsx filedPress): it names the press the server filed, and taking it
 * back makes live exactly what that press greyed. His choice, his words from a box and a press still
 * out get none. On a card held by his choice, his Acknowledge of another box keeps its own Undo, which
 * takes back that box only. Invented garden data.
 */
import { describe, expect, it } from 'vitest'
import { ACK_STAY_MS, DECISION_BOX, NO_STAYS, boxGreyed, boxPressMoved, cardGreyed, choseWordOf, headWordOf, localPress, pressFiled, pressGone, readBefore, stayAcked, stayBoxes, stayChose, stayFollowed, stayLastBox, boxPressAnswered, undoOf, undoStay, undoWaits } from '../../web/src/components/org/ack-stay'
import { settleStays } from '../../web/src/components/org/ack-stay-draw'
import { filedPress } from '../../web/src/components/org/useAckStay'
import { undoGone } from '../../web/src/components/org/thread-write-failure'
import { ApiError } from '../../web/src/api/api-error'
import { ACK_UNDO_MS } from '../../src/core/org/thread-ack-undo'
import type { OrgThread } from '../../web/src/api/org-threads'

const T0 = Date.parse('2026-12-09T09:00:00.000Z')
const iso = (min: number) => new Date(T0 + min * 60_000).toISOString()
const A = 'tm-0000a1'
const B = 'tm-0000b2'
const CARD = {
  id: 'th-pond00000001', title: 'Pond pump', state: 'answered', createdAt: iso(-30), updatedAt: iso(-5),
  messages: [
    { id: A, at: iso(-10), text: 'Is the pump on?', via: 'chat', answer: { text: 'It runs.', at: iso(-6) } },
    { id: B, at: iso(-9), text: 'And the filter?', via: 'chat', answer: { text: 'Clean.', at: iso(-5) } },
  ],
} as unknown as OrgThread
const ID = CARD.id

describe('what the Undo names', () => {
  it('nothing until the server filed the press', () => {
    const m = stayBoxes(NO_STAYS, CARD, [A], T0)
    expect(undoOf(m, ID, A)).toBeUndefined()
    expect(undoOf(pressFiled(m, ID, { at: iso(1), boxes: [A] }), ID, A)).toEqual({ at: iso(1), boxes: [A] })
  })

  it('on a box: the last press that named it; on the card: the press that greyed it whole', () => {
    let m = pressFiled(stayBoxes(NO_STAYS, CARD, [A], T0), ID, { at: iso(1), boxes: [A] })
    m = pressFiled(stayAcked(m, CARD, T0 + 1000), ID, { at: iso(2), boxes: [] })
    expect(undoOf(m, ID)).toEqual({ at: iso(2), boxes: [] })
    // A box of a card greyed whole has no Undo of its own (one grey, one key).
    expect(undoOf(m, ID, A)).toBeUndefined()
  })

  it('none for his choice, his words from a box, or a press on the last box still out', () => {
    const chose = pressFiled(stayChose(NO_STAYS, CARD, T0, 'Chose Yes', false), ID, { at: iso(1), boxes: [] })
    expect(undoOf(chose, ID)).toBeUndefined()
    const kept = pressFiled(stayChose(NO_STAYS, CARD, T0, 'Chose Yes', true), ID, { at: iso(1), boxes: [DECISION_BOX] })
    expect(undoOf(kept, ID, DECISION_BOX)).toBeUndefined()
    const said = pressFiled(stayFollowed(NO_STAYS, CARD, A, T0, false), ID, { at: iso(1), boxes: [A] })
    expect(undoOf(said, ID, A)).toBeUndefined()
    const out = pressFiled(stayLastBox(NO_STAYS, CARD, B, T0), ID, { at: iso(1), boxes: [B] })
    expect(undoOf(out, ID, B)).toBeUndefined()
  })

  it('the press as the server recorded it, only when it names the boxes sent', () => {
    const saved = { ...CARD, ackUndo: [{ at: iso(1), boxes: [A] }, { at: iso(2), boxes: [A, B] }] }
    expect(filedPress(saved, [B, A])).toEqual({ at: iso(2), boxes: [A, B] })
    expect(filedPress(saved, [A])).toBeUndefined()
    expect(filedPress(CARD, [])).toBeUndefined()
  })

  it('the server keeps a press longer than the stay shows it', () => {
    expect(ACK_UNDO_MS).toBeGreaterThan(ACK_STAY_MS)
  })
})

describe('taken back', () => {
  it('one box: live again, a box of an earlier press stays greyed', () => {
    let m = pressFiled(stayBoxes(NO_STAYS, CARD, [A], T0), ID, { at: iso(1), boxes: [A] })
    m = pressFiled(stayBoxes(m, CARD, [B], T0 + 1000), ID, { at: iso(2), boxes: [B] })
    const back = undoStay(m, ID, undoOf(m, ID, B)!)
    expect(boxGreyed(back, ID, B)).toBe(false)
    expect(boxGreyed(back, ID, A)).toBe(true)
    expect(undoOf(back, ID, B)).toBeUndefined()
  })

  it('n replies in one press: every box it named is live', () => {
    const m = pressFiled(stayBoxes(NO_STAYS, CARD, [A, B], T0), ID, { at: iso(1), boxes: [A, B] })
    const back = undoStay(m, ID, undoOf(m, ID, A)!)
    expect(back.stays.has(ID)).toBe(false)
  })

  it('the card: live again, out of the set, its time taken back', () => {
    const m = pressFiled(stayAcked(NO_STAYS, CARD, T0), ID, { at: iso(1), boxes: [] })
    const back = undoStay(m, ID, undoOf(m, ID)!)
    expect(cardGreyed(back, ID)).toBe(false)
    expect(back.stays.size).toBe(0)
  })

  it('the press on its last box that greyed the card: the card and that box live, the earlier box greyed', () => {
    let m = pressFiled(stayBoxes(NO_STAYS, CARD, [A], T0), ID, { at: iso(1), boxes: [A] })
    m = boxPressAnswered(stayLastBox(m, CARD, B, T0 + 1000), ID, true, T0 + 1500)
    m = pressFiled(m, ID, { at: iso(2), boxes: [B] })
    expect(cardGreyed(m, ID)).toBe(true)
    const back = undoStay(m, ID, undoOf(m, ID)!)
    expect(cardGreyed(back, ID)).toBe(false)
    expect(boxGreyed(back, ID, B)).toBe(false)
    expect(boxGreyed(back, ID, A)).toBe(true)
  })

  it('boxes drawn on their own: each names its own press on a card greyed whole, the first undone leaves the last greyed', () => {
    let m = pressFiled(stayBoxes(NO_STAYS, CARD, [A], T0), ID, { at: iso(1), boxes: [A] })
    m = boxPressAnswered(stayLastBox(m, CARD, B, T0 + 1000), ID, true, T0 + 1500)
    m = pressFiled(m, ID, { at: iso(2), boxes: [B] })
    expect(undoOf(m, ID, A, true)).toEqual({ at: iso(1), boxes: [A] })
    expect(undoOf(m, ID, B, true)).toEqual({ at: iso(2), boxes: [B] })
    const back = undoStay(m, ID, undoOf(m, ID, A, true)!)
    expect(cardGreyed(back, ID)).toBe(false)
    expect(boxGreyed(back, ID, A)).toBe(false)
    expect(boxGreyed(back, ID, B)).toBe(true)
    // The list read it closed, then open again by his Undo: that is no news, B stays greyed with its Undo.
    const closed = { ...CARD, closed: { how: 'acked', at: iso(2), by: 'user' }, ackedAt: iso(2) } as unknown as OrgThread
    const read = settleStays(undoStay(settleStays(m, [closed], new Set(), true), ID, { at: iso(1), boxes: [A] }), [CARD], new Set([ID]), true)
    expect(boxGreyed(read, ID, B)).toBe(true)
    expect(undoOf(read, ID, B, true)).toEqual({ at: iso(2), boxes: [B] })
    // The same when the list reads it open before the Undo's own answer comes; refused, the card is held no longer.
    const first = { at: iso(1), boxes: [A] }
    const out = settleStays(undoWaits(settleStays(m, [closed], new Set(), true), ID, first, true), [CARD], new Set([ID]), true)
    const after = undoWaits(undoStay(out, ID, first), ID, first, false)
    expect(boxGreyed(after, ID, B)).toBe(true)
    expect(boxGreyed(after, ID, A)).toBe(false)
    expect(after.stays.get(ID)?.undoing).toBeUndefined()
    expect(undoWaits(out, ID, first, false).stays.get(ID)?.undoing).toBeUndefined()
    // The card's own Acknowledge greyed both: either box takes it back.
    const card = pressFiled(stayAcked(NO_STAYS, CARD, T0), ID, { at: iso(3), boxes: [] })
    expect(undoOf(card, ID, A, true)).toEqual({ at: iso(3), boxes: [] })
  })
})

describe('refused as too late', () => {
  it('the grey stays, and no Undo key offers that press again', () => {
    const m = pressFiled(stayBoxes(NO_STAYS, CARD, [A], T0), ID, { at: iso(1), boxes: [A] })
    const gone = pressGone(m, ID, undoOf(m, ID, A)!)
    expect(boxGreyed(gone, ID, A)).toBe(true)
    expect(undoOf(gone, ID, A)).toBeUndefined()
    const card = pressFiled(stayAcked(NO_STAYS, CARD, T0), ID, { at: iso(2), boxes: [] })
    const cardGone = pressGone(card, ID, undoOf(card, ID)!)
    expect(cardGreyed(cardGone, ID)).toBe(true)
    expect(undoOf(cardGone, ID)).toBeUndefined()
  })

  it('only the server\'s undo_gone counts as too late', () => {
    expect(undoGone(new ApiError(409, 'gone', { error: 'Too late to undo.', code: 'undo_gone' }))).toBe(true)
    expect(undoGone(new ApiError(409, 'changed', { error: 'Changed.', code: 'thread_changed' }))).toBe(false)
    expect(undoGone(new Error('offline'))).toBe(false)
  })
})

describe('on a card held by his choice', () => {
  const WORD = 'Chose Yes'
  /** His choice with box B still waiting (only the decision box greys), then his Acknowledge of B, the server's read filed. */
  function choseThenAck(how: 'last' | 'moved') {
    let m = stayChose(NO_STAYS, CARD, T0, WORD, true)
    m = how === 'last'
      ? boxPressAnswered(stayLastBox(m, CARD, B, T0 + 1000), ID, true, T0 + 1500)
      : boxPressMoved(stayBoxes(m, CARD, [B], T0 + 1000), CARD, false, T0 + 1500)
    return pressFiled(m, ID, { at: iso(1), boxes: [B] })
  }

  for (const how of ['last', 'moved'] as const) {
    it(`his Acknowledge of another box (${how}) greys that box with its Undo, and the Undo takes back that box only`, () => {
      const m = choseThenAck(how)
      expect(cardGreyed(m, ID), 'never the card whole: its Undo would read as the choice\'s').toBe(false)
      expect(boxGreyed(m, ID, B)).toBe(true)
      expect(undoOf(m, ID), 'no Undo on the card').toBeUndefined()
      expect(undoOf(m, ID, DECISION_BOX), 'no Undo of the choice').toBeUndefined()
      expect(undoOf(m, ID, B)).toEqual({ at: iso(1), boxes: [B] })
      const back = undoStay(m, ID, undoOf(m, ID, B)!)
      expect(boxGreyed(back, ID, B), 'that box live again').toBe(false)
      expect(boxGreyed(back, ID, DECISION_BOX), 'the decision still greyed').toBe(true)
      expect(choseWordOf(back, ID, DECISION_BOX), 'and still says what he chose').toBe(WORD)
      expect(back.stays.get(ID)?.row, 'the card drawn as at his choice').toBe(CARD)
      expect(back.stays.get(ID)?.kept, 'in its place').toBe(true)
      expect(back.deadline, 'the choice\'s time stays').toBe(T0 + ACK_STAY_MS)
    })
  }
})

describe('a press the server took reading nothing (his choice read that box already)', () => {
  const WORD = 'Chose Yes'
  /** The boxes the card draws with their own Acknowledge, as at his choice: both answers. */
  const ACKS = [{ id: A, at: iso(-6) }, { id: B, at: iso(-5) }]
  /** His choice with both answers still drawn unread, then his Acknowledge of `box`, which the server read nothing of. */
  function choseThenNone(box: string, how: 'box' | 'last') {
    let m = stayChose(NO_STAYS, CARD, T0, WORD, true)
    m = how === 'last'
      ? boxPressAnswered(stayLastBox(m, CARD, box, T0 + 1000), ID, false, T0 + 1500)
      : stayBoxes(m, CARD, [box], T0 + 1000)
    return pressFiled(m, ID, localPress([box], T0 + 1500))
  }

  for (const how of ['box', 'last'] as const) {
    it(`its box (${how}) keeps an Undo, which needs no server and puts that box back as drawn before`, () => {
      const m = choseThenNone(A, how)
      expect(boxGreyed(m, ID, A)).toBe(true)
      const press = undoOf(m, ID, A)
      expect(press?.local, 'the page\'s own record of the press').toBe(true)
      expect(press?.boxes).toEqual([A])
      const back = undoStay(m, ID, press!)
      expect(boxGreyed(back, ID, A), 'that box waits again').toBe(false)
      expect(undoOf(back, ID, A), 'no second Undo').toBeUndefined()
      expect(choseWordOf(back, ID, DECISION_BOX), 'the decision still says what he chose').toBe(WORD)
      expect(back.stays.get(ID)?.row, 'the card drawn as at his choice').toBe(CARD)
    })
  }

  it('the header says Chose once both boxes are greyed, and the group\'s word again after the Undo of either', () => {
    let m = choseThenNone(A, 'box')
    expect(headWordOf(m, ID, ACKS), 'one box waits').toBeUndefined()
    m = pressFiled(stayBoxes(m, CARD, [B], T0 + 2000), ID, localPress([B], T0 + 2500))
    expect(headWordOf(m, ID, ACKS), 'none waits').toBe(WORD)
    for (const box of [A, B]) {
      const back = undoStay(m, ID, undoOf(m, ID, box)!)
      expect(headWordOf(back, ID, ACKS), `after the Undo of ${box}: the group's word`).toBeUndefined()
    }
  })

  it('his choice itself still gets no Undo', () => {
    const m = choseThenNone(A, 'box')
    expect(undoOf(m, ID, DECISION_BOX)).toBeUndefined()
    expect(undoOf(m, ID)).toBeUndefined()
  })
})

describe('two answers of one question, each acknowledged by its own press', () => {
  const ASK = { ...CARD, reply: 'Clean.', messages: [{ id: A, at: iso(-10), text: 'Is the pump on?', via: 'chat', req: 1, answer: { text: 'It runs.', at: iso(-6) }, replies: [
    { id: 'rp-1', name: 'A1', at: iso(-6), filedAt: iso(-6), kind: 'answer', text: 'It runs.', from: 'answer' }, { id: 'rp-2', name: 'A2', at: iso(-5), filedAt: iso(-5), kind: 'answer', text: 'Clean.', from: 'summary' }] },
    { id: B, at: iso(-3), text: 'Another matter', via: 'chat', req: 2 }] } as unknown as OrgThread
  const FIRST = { at: iso(1), boxes: ['#1 A1'] }
  // The last one is the Request's own key: it names the boxes that hold the answers too.
  const LAST = { at: iso(2), boxes: ['#1 A2', A, 'description'] }
  const both = () => {
    const one = pressFiled(stayBoxes(NO_STAYS, ASK, FIRST.boxes, T0), ID, FIRST)
    return pressFiled(boxPressAnswered(stayLastBox(one, ASK, LAST.boxes, T0 + 1000), ID, true, T0 + 2000), ID, LAST)
  }
  const greyed = (m: ReturnType<typeof both>) => ['#1 A1', '#1 A2', A, 'description', B].filter((b) => boxGreyed(m, ID, b))

  it('on the card greyed whole the first keeps its own Undo; the last one is the card\'s', () => {
    const m = both()
    expect(cardGreyed(m, ID)).toBe(true)
    expect(readBefore(m, ID, '#1 A1')).toBe(true)
    expect(readBefore(m, ID, '#1 A2')).toBe(false)
    expect(undoOf(m, ID)).toEqual(LAST)
  })

  it('the first taken back: that one alone is live, and no box says it is read; the last keeps its grey and its Undo', () => {
    const m = undoStay(both(), ID, FIRST)
    expect(cardGreyed(m, ID)).toBe(false)
    expect(greyed(m)).toEqual(['#1 A2'])
    expect(undoOf(m, ID, '#1 A2')).toEqual(LAST)
    expect(undoStay(m, ID, LAST).stays.has(ID)).toBe(false)
  })

  it('the last taken back: the first keeps its grey and its Undo', () => {
    const m = undoStay(both(), ID, LAST)
    expect(greyed(m)).toEqual(['#1 A1'])
    expect(undoOf(m, ID, '#1 A1')).toEqual(FIRST)
  })

  it('under a first post an agent wrote the newest words have a box of their own: one of the two taken back, the other stays', () => {
    const said = ['One bed has water.', 'Two have.', 'All three have.']
    const row = { ...CARD, reply: said[2], messages: [], opener: { at: iso(-10), by: 'agent', text: 'Water at noon', req: 1, replies: said.map((text, i) => (
      { id: `rp-${i}`, name: `A${i + 1}`, at: iso(i - 9), filedAt: iso(i - 9), kind: 'answer', text, from: i === 2 ? 'summary' : 'opener' })) } } as unknown as OrgThread
    const older = { at: iso(1), boxes: ['#1 A1', '#1 A2', 'opener'] }, newest = { at: iso(2), boxes: ['#1 A3', 'description'] }
    const m = pressFiled(boxPressAnswered(stayLastBox(pressFiled(stayBoxes(NO_STAYS, row, older.boxes, T0), ID, older), row, newest.boxes, T0 + 1000), ID, true, T0 + 2000), ID, newest)
    const left = (press: typeof older) => [...older.boxes, ...newest.boxes].filter((b) => boxGreyed(undoStay(m, ID, press), ID, b))
    expect(cardGreyed(m, ID)).toBe(true)
    expect(left(older)).toEqual(newest.boxes)
    expect(left(newest)).toEqual(older.boxes)
  })

  it('a box of another Request stays as he left it', () => {
    const m = undoStay(pressFiled(stayBoxes(both(), ASK, [B], T0 + 3000), ID, { at: iso(3), boxes: [B] }), ID, FIRST)
    expect(greyed(m)).toEqual(['#1 A2', B])
  })

  it('the next answer comes: what each press named by its answer stays greyed with its Undo, a box named by his message does not', () => {
    const later = { ...ASK, updatedAt: iso(5), replyAt: iso(5), reply: 'A new filter is in.', messages: [{ ...ASK.messages[0], answer: { text: 'A new filter is in.', at: iso(5) } }, ASK.messages[1]] } as unknown as OrgThread
    const m = settleStays(both(), [later], new Set([ID]), true)
    expect(cardGreyed(m, ID)).toBe(false)
    expect(greyed(m)).toEqual(['#1 A1', '#1 A2'])
    expect([undoOf(m, ID, '#1 A1'), undoOf(m, ID, '#1 A2')]).toEqual([FIRST, LAST])
    // Read again with nothing more on it, and once more with one: as it is.
    expect(settleStays(m, [later], new Set([ID]), true)).toBe(m)
    const last = { ...later, updatedAt: iso(9), replyAt: iso(9), messages: [{ ...later.messages[0], answer: { text: 'It hums.', at: iso(9) } }, later.messages[1]] } as unknown as OrgThread
    expect(greyed(settleStays(m, [last], new Set([ID]), true))).toEqual(['#1 A1', '#1 A2'])
    expect(greyed(undoStay(m, ID, FIRST))).toEqual(['#1 A2'])
  })
})
