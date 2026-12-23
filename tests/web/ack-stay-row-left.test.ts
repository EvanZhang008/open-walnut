/**
 * A card greyed by his press stays drawn when its row leaves the list (experiment threads_ack_stays;
 * web/src/components/org/ack-stay-draw.ts settleStays, drawStays). A lead's list holds no closed thread of
 * a task below (src/core/org/thread-view.ts listedAbove), so his press that closes such a card takes
 * its row out of the very next read; before, the stay was dropped with the row and the card vanished
 * at once. Now the card is drawn from the row held at his press, greyed, until the list's one timer.
 * Invented garden data.
 */
import { describe, expect, it } from 'vitest'
import { NO_STAYS, boxPressAnswered, cardGreyed, stayBoxes, stayAcked, stayLastBox } from '../../web/src/components/org/ack-stay'
import { drawStays, releaseIds, settleStays } from '../../web/src/components/org/ack-stay-draw'
import { listedAbove, listedForHim } from '../../src/core/org/thread-view'
import type { OrgThread } from '../../web/src/api/org-threads'

const T0 = Date.parse('2026-12-08T09:00:00.000Z')
const iso = (min: number) => new Date(T0 + min * 60_000).toISOString()
/** A result of a task below, listed above it on the lead's list while it is his to read. */
const BELOW = {
  id: 'th-hedge0000001', title: 'hedge trimming', state: 'answered', createdAt: iso(-30), updatedAt: iso(-5), owner: { task_id: 'task-hedge-0001', title: 'Trim the hedge' },
  messages: [{ id: 'tm-hedge000011', at: iso(-10), text: 'Is the hedge trimmed?', via: 'chat', answer: { text: 'Trimmed along the lane.', at: iso(-5) } }],
} as unknown as OrgThread
const MINE = { id: 'th-pond00000001', title: 'pond pump', state: 'answered', createdAt: iso(-30), updatedAt: iso(-6), messages: [] } as unknown as OrgThread
const closed = (t: OrgThread): OrgThread => ({ ...t, closed: { how: 'acked', at: iso(1), by: 'human' }, updatedAt: iso(1) } as unknown as OrgThread)
const listed = (rows: OrgThread[]) => new Set(listedForHim(rows, T0 + 60_000).map((t) => t.id))

describe('a card of a task below that his press closes', () => {
  it('the lead\'s list holds no closed thread of a task below (the cause)', () => {
    // Whatever else it holds: one carried above as a result for his thread here, closed, is not listed.
    expect(listedAbove({ ...closed(BELOW), carries: MINE.id } as never, undefined, T0)).toBe(false)
  })

  it('his Acknowledge of the card: the next read without its row keeps it greyed, drawn as at his press, until the timer', () => {
    const m = stayAcked(NO_STAYS, BELOW, T0)
    const live = [MINE]
    const after = settleStays(m, live, listed(live))
    expect(after, 'nothing changed: the row gone is no news').toBe(m)
    expect(cardGreyed(after, BELOW.id)).toBe(true)
    expect(drawStays(live, after)!.map((t) => t.id)).toEqual([MINE.id, BELOW.id])
    expect(drawStays(live, after)!.find((t) => t.id === BELOW.id)).toBe(BELOW)
    expect(releaseIds(after), 'it leaves with the timer').toEqual([BELOW.id])
  })

  it('his press on its last box: the server reads it and the row is gone; the card greys whole and stays', () => {
    let m = stayLastBox(NO_STAYS, BELOW, 'tm-hedge000011', T0, { 'tm-hedge000011': iso(-5) })
    // The read that lands before the server's answer already lacks the row: the press is still out.
    m = settleStays(m, [MINE], listed([MINE]))
    expect(drawStays([MINE], m)!.map((t) => t.id)).toEqual([MINE.id, BELOW.id])
    m = boxPressAnswered(m, BELOW.id, true, T0 + 300)
    m = settleStays(m, [MINE], listed([MINE]))
    expect(cardGreyed(m, BELOW.id)).toBe(true)
    expect(drawStays([MINE], m)!.find((t) => t.id === BELOW.id)).toBe(BELOW)
  })

  it('a card drawn live with only a greyed box leaves the set when its row is gone: nothing live is left to draw', () => {
    const two = { ...BELOW, messages: [...BELOW.messages, { id: 'tm-hedge000012', at: iso(-4), text: 'And the gate side?', via: 'chat', answer: { text: 'Next week.', at: iso(-3) } }] } as unknown as OrgThread
    const m = stayBoxes(NO_STAYS, two, ['tm-hedge000011'], T0)
    const after = settleStays(m, [MINE], listed([MINE]))
    expect(after.stays.has(BELOW.id)).toBe(false)
    expect(drawStays([MINE], after)!.map((t) => t.id)).toEqual([MINE.id])
  })

  it('a row still there keeps today\'s drawing: the greyed card in its own place', () => {
    const m = stayAcked(NO_STAYS, MINE, T0)
    const live = [closed(MINE), BELOW]
    expect(drawStays(live, m)!.map((t) => t.id)).toEqual([MINE.id, BELOW.id])
  })
})
