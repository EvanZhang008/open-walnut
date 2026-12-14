/**
 * His Undo on the old cards ends the grey at once (web/src/components/org/ack-stay-place.ts undoAtOnce); a
 * refusal puts the grey back (undoRefused) only while that card still waits on that Undo (review ov6 r1 M1):
 * a second press of his while the Undo is out, or another node shown, keeps what it has. A refusal that
 * comes after the list's timer ran out still greys the card for him to see, and an answer then lets it go
 * (ack-stay-draw.ts releaseAtTimer keeps a card whose Undo is out). Invented garden data.
 */
import { describe, expect, it } from 'vitest'

const { ACK_STAY_MS, NO_STAYS, cardGreyed, stayAcked, undoAnswered, undoAtOnce, undoRefused } = await import('../../web/src/components/org/ack-stay')
const { dropStay, releaseAtTimer, undoStillOut } = await import('../../web/src/components/org/ack-stay-draw')
type Thread = import('../../web/src/api/org-threads').OrgThread

const T0 = Date.parse('2026-12-14T09:00:00.000Z')
const row = (id: string, title: string) => ({ id, title, state: 'answered', createdAt: '2026-12-14T08:00:00.000Z', updatedAt: '2026-12-14T08:30:00.000Z', messages: [] }) as unknown as Thread
const BEANS = row('th-beans0000001', 'bean poles')
const SHED = row('th-shed00000001', 'shed roof')

/** The model he saw (BEANS acknowledged), and the one drawn once his Undo of it went out. */
function undoOut() {
  const was = stayAcked(NO_STAYS, BEANS, T0)
  const out = undoAtOnce(was, dropStay(was, BEANS.id), BEANS.id)
  expect(out.stays.get(BEANS.id)?.undoOut).toBe(true)
  expect(cardGreyed(out, BEANS.id), 'live at once').toBe(false)
  return { was, out }
}

describe('undoRefused: the grey back only while the card waits on that Undo', () => {
  it('refused while still out: greyed again in its place, its time kept', () => {
    const { was, out } = undoOut()
    const back = undoRefused(out, was, BEANS.id, T0 + 1_000)
    expect(cardGreyed(back, BEANS.id)).toBe(true)
    expect(back.deadline).toBe(was.deadline)
  })
  it('a second press of his while the Undo is out: the refusal leaves that press as it is', () => {
    const { was, out } = undoOut()
    const again = stayAcked(out, BEANS, T0 + 2_000)
    expect(undoRefused(again, was, BEANS.id, T0 + 3_000)).toBe(again)
  })
  it('another node shown meanwhile: the refusal writes nothing into its model', () => {
    const { was } = undoOut()
    const other = stayAcked(NO_STAYS, SHED, T0 + 2_000)
    expect(undoRefused(other, was, BEANS.id, T0 + 3_000)).toBe(other)
    // The same thread greyed there by a press of its own: kept as it is too.
    const same = stayAcked(NO_STAYS, BEANS, T0 + 2_000)
    expect(undoRefused(same, was, BEANS.id, T0 + 3_000)).toBe(same)
  })
  it('the timer ran out while it was out: the card is kept, a refusal greys it with time to see it, an answer lets it go', () => {
    const { was, out } = undoOut()
    const timer = releaseAtTimer(out, undoStillOut)
    expect(timer.ids, 'not told to leave').toEqual([])
    expect(timer.next.stays.get(BEANS.id)?.undoOut).toBe(true)
    const late = T0 + ACK_STAY_MS + 60_000
    const back = undoRefused(timer.next, was, BEANS.id, late)
    expect(cardGreyed(back, BEANS.id)).toBe(true)
    expect(back.deadline!, 'a time still to come').toBeGreaterThan(late)
    const taken = undoAnswered(timer.next, BEANS.id, late)
    expect(taken.stays.get(BEANS.id)?.undoOut).toBeUndefined()
    expect(taken.deadline, 'let go now').toBe(late)
  })
})
