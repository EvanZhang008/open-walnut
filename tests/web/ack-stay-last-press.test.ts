/**
 * One press of his holds the keys on a screen: his last one of those still greyed (web/src/components/org/ack-stay.ts
 * lastPress; stay-label.tsx useLastHere). Four messages acknowledged one after another drew four groups of "Clear all greyed",
 * "Undo" and "Acknowledged" (2026-12-25). Invented garden data.
 */
import { describe, expect, it } from 'vitest'
import { NO_STAYS, endsAt, lastPress, pressNaming, readBy, refusePress, stayAcked, stayBoxes } from '../../web/src/components/org/ack-stay'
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
})
