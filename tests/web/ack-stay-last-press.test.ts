/**
 * One press of his holds the keys on a screen: his last one of those still greyed (web/src/components/org/ack-stay.ts
 * lastPress; stay-label.tsx useLastHere). Four messages acknowledged one after another drew four groups of "Clear all greyed",
 * "Undo" and "Acknowledged" (2026-12-25). Invented garden data.
 */
import { describe, expect, it } from 'vitest'
import { NO_STAYS, endsAt, lastPress, pressNaming, readBy, refusePress, stayAcked, stayBoxes, type AckStays } from '../../web/src/components/org/ack-stay'
import { clearPast, putBack } from '../../web/src/components/org/ack-stay-draw'
import { endOf, freshMinutes } from '../../web/src/components/org/ack-stay-ends'
import { undoRefused } from '../../web/src/components/org/ack-stay-place'
import type { OrgThread } from '../../web/src/api/org-threads'

const T0 = Date.parse('2026-12-25T09:00:00.000Z')
const thread = (id: string) => ({ id, title: id, state: 'answered', createdAt: new Date(T0 - 60_000).toISOString(), updatedAt: new Date(T0).toISOString(), messages: [] }) as unknown as OrgThread
const BENCHES = thread('th-benches00001'), POND = thread('th-pond000000001')

describe('his last press', () => {
  it('none before any press', () => {
    expect(lastPress(NO_STAYS)).toBeNull()
  })

  it('is the newest of several on one card, with every message it named', () => {
    let m = stayBoxes(NO_STAYS, BENCHES, ['#1 A1'], T0)
    m = stayBoxes(m, BENCHES, ['#1 A2'], T0 + 1000)
    expect(lastPress(m)).toEqual({ id: BENCHES.id, boxes: ['#1 A2'] })
    m = stayBoxes(m, BENCHES, ['#2 A1', '#2 A2'], T0 + 2000)
    expect(lastPress(m)).toEqual({ id: BENCHES.id, boxes: ['#2 A1', '#2 A2'] })
  })

  it('is on whichever card he pressed last, and on the one before once that press is taken back', () => {
    const one = stayBoxes(NO_STAYS, BENCHES, ['#1 A1'], T0)
    const two = stayAcked(one, POND, T0 + 1000)
    expect(lastPress(two)?.id).toBe(POND.id)
    expect(lastPress(refusePress(two, POND.id))).toEqual({ id: BENCHES.id, boxes: ['#1 A1'] })
  })

  it('each message knows its own press, whatever he pressed since (by conversation each has its own keys), and the last one it read', () => {
    let m = stayBoxes(NO_STAYS, BENCHES, ['#1 A1'], T0)
    m = stayBoxes(m, BENCHES, ['#2 A1', '#2 A2', 'tm-0000a1'], T0 + 1000)
    m = stayBoxes(m, POND, ['#1 A1'], T0 + 2000)
    expect(['#1 A1', '#2 A2', '#3 A1'].map((b) => readBy(pressNaming(m, BENCHES.id, b)))).toEqual([1, 2, 0])
    expect(['#1 A1', '#2 A1', '#3 A1'].map((b) => endsAt(m, BENCHES.id, b))).toEqual(['#1 A1', '#2 A2', undefined])
  })

  // A minute given anew is no press: the keys stood on the card he pressed last and went to another one, under his eyes.
  describe('stays the last one when a card gets a whole minute he pressed nothing for', () => {
    const LID = thread('th-lid0000000001')
    const three = () => stayAcked(stayBoxes(stayAcked(NO_STAYS, POND, T0), BENCHES, ['#1 A1'], T0 + 1000), LID, T0 + 2000)
    /** The Hide all of `m` with the cards `staying` kept, as stay-clear-all.ts keeps what went. */
    const hidden = (m: AckStays, staying: string[]) => { const next = clearPast(m, new Set(staying)).next; return { next, went: { ...m, stays: new Map([...m.stays].filter(([id]) => !next.stays.has(id))) } } }

    it('the Undo of a Hide all that kept the card he pressed last', () => {
      const { next, went } = hidden(three(), [LID.id])
      const back = putBack(next, went, T0 + 30_000)
      expect(back.stays.size).toBe(3)
      expect(lastPress(back)?.id).toBe(LID.id)
      expect(endOf(back, POND.id), 'each brought back has its whole minute').toBe(T0 + 90_000)
      expect(endOf(back, LID.id), 'the one that stayed keeps its own').toBe(T0 + 62_000)
    })
    it('the Undo of a Hide all that took every card: the order he pressed them in', () => {
      const { next, went } = hidden(three(), [])
      expect(lastPress(putBack(next, went, T0 + 30_000))?.id).toBe(LID.id)
      const again = hidden(stayAcked(three(), POND, T0 + 3000), [])
      expect(lastPress(putBack(again.next, again.went, T0 + 30_000))?.id, 'pressed again, it is the last').toBe(POND.id)
    })
    it('a press he made since the Hide all is the last one', () => {
      const { next, went } = hidden(three(), [LID.id])
      expect(lastPress(putBack(stayAcked(next, thread('th-shed00000001'), T0 + 20_000), went, T0 + 30_000))?.id).toBe('th-shed00000001')
      const { next: left, went: gone } = hidden(stayAcked(three(), BENCHES, T0 + 3000), [LID.id])
      expect(lastPress(putBack(stayAcked(left, LID, T0 + 20_000), gone, T0 + 30_000))?.id, 'on a card that stayed too').toBe(LID.id)
    })
    it('a card greyed anew where it stood, after news', () => {
      const m = three()
      expect(lastPress(freshMinutes(m, [POND.id], T0 + 30_000))?.id).toBe(LID.id)
      expect(lastPress(freshMinutes(m, [BENCHES.id], T0 + 30_000))?.id).toBe(LID.id)
      expect(endOf(freshMinutes(m, [BENCHES.id], T0 + 30_000), BENCHES.id)).toBe(T0 + 90_000)
    })
    it('an Undo of an earlier press, refused by the server', () => {
      const was = three(), s = was.stays.get(POND.id)!
      const out = { ...was, stays: new Map(was.stays).set(POND.id, { ...s, whole: false, undoOut: true as const }) }
      for (const now of [T0 + 5000, T0 + 61_000]) expect(lastPress(undoRefused(out, was, POND.id, now))?.id).toBe(LID.id)
    })
  })
})
