/**
 * The model of an acknowledged card that stays in its list (web/src/components/org/ack-stay.ts,
 * experiment threads_ack_stays) and the plan of their leaving together (close-motion.ts releasePlan):
 * the first Acknowledge starts the list's one timer, each further one starts it again, its end lets
 * every greyed card go at once, a card with news leaves the set while the others keep their timer.
 * Invented garden data.
 */
import { describe, expect, it } from 'vitest'
import { ACK_STAY_MS, NO_STAYS, drawStays, dropStay, releaseIds, settleStays, stayAcked, stayedIn } from '../../web/src/components/org/ack-stay'
import { COVER_OPACITY, OUT_MS, glideMs, releasePlan } from '../../web/src/components/org/close-motion'
import { listedForHim } from '../../src/core/org/thread-view'
import type { OrgThread } from '../../web/src/api/org-threads'

const T0 = Date.parse('2026-12-06T09:00:00.000Z')
const iso = (min: number) => new Date(T0 + min * 60_000).toISOString()
function row(id: string, title: string): OrgThread {
  return {
    id, title, state: 'answered', createdAt: iso(-30), updatedAt: iso(-5),
    messages: [{ id: `tm-${id.slice(3)}`, at: iso(-10), text: `How is the ${title}?`, via: 'chat', answer: { text: `The ${title} is fine.`, at: iso(-5) } }],
  } as unknown as OrgThread
}
const acked = (t: OrgThread): OrgThread => ({ ...t, closed: { how: 'acked', at: iso(1), by: 'human' }, updatedAt: iso(1) })
const listed = (rows: OrgThread[]) => new Set(listedForHim(rows, T0 + 60_000).map((t) => t.id))
const BEANS = row('th-beans0000001', 'bean poles')
const SHED = row('th-shed00000001', 'shed roof')
const GATE = row('th-gate00000001', 'garden gate')

describe('the timer', () => {
  it('is three minutes', () => {
    expect(ACK_STAY_MS).toBe(180_000)
  })
  it('starts at the first Acknowledge', () => {
    const m = stayAcked(NO_STAYS, BEANS, T0)
    expect(m.deadline).toBe(T0 + ACK_STAY_MS)
    expect(releaseIds(m)).toEqual([BEANS.id])
  })
  it('starts again at each further Acknowledge, for every greyed card of the list', () => {
    const m = stayAcked(stayAcked(NO_STAYS, BEANS, T0), SHED, T0 + 2_000)
    expect(m.deadline).toBe(T0 + 2_000 + ACK_STAY_MS)
    expect(releaseIds(m)).toEqual([BEANS.id, SHED.id])
  })
  it('keeps the row as it stood at the first click', () => {
    const m = stayAcked(stayAcked(NO_STAYS, BEANS, T0), acked(BEANS), T0 + 1_000)
    expect(m.stays.get(BEANS.id)!.row).toBe(BEANS)
  })
  it('lets every greyed card go at once when it runs out', () => {
    const m = stayAcked(stayAcked(stayAcked(NO_STAYS, BEANS, T0), SHED, T0 + 1), GATE, T0 + 2)
    expect(releaseIds(m)).toEqual([BEANS.id, SHED.id, GATE.id])
  })
})

describe('what the list draws', () => {
  it('each greyed card from its row at his click, in its place; the rows themselves with none', () => {
    const live = [acked(BEANS), SHED]
    expect(drawStays(live, NO_STAYS)).toBe(live)
    const m = stayAcked(NO_STAYS, BEANS, T0)
    expect(drawStays(live, m)).toEqual([BEANS, SHED])
    expect(drawStays(null, m)).toBeNull()
  })
  it('counts the greyed cards of a group', () => {
    const m = stayAcked(NO_STAYS, BEANS, T0)
    expect(stayedIn([BEANS, SHED, GATE], m)).toBe(1)
    expect(stayedIn([SHED], m)).toBe(0)
  })
})

describe('news on a greyed card', () => {
  const two = stayAcked(stayAcked(NO_STAYS, BEANS, T0), SHED, T0 + 1_000)
  it('his Acknowledge filed is no news: the same model, marked filed once', () => {
    const live = [acked(BEANS), acked(SHED), GATE]
    expect(listed(live).has(BEANS.id)).toBe(false)
    const filed = settleStays(two, live, listed(live))
    expect(releaseIds(filed)).toEqual([BEANS.id, SHED.id])
    expect(filed.stays.get(BEANS.id)!.filed).toBe(true)
    expect(settleStays(filed, live, listed(live))).toBe(filed)
  })
  it('a read still as at his click (its write not drawn yet) changes nothing', () => {
    const live = [BEANS, SHED]
    expect(listed(live).has(BEANS.id)).toBe(true)
    expect(settleStays(two, live, listed(live))).toBe(two)
  })
  it('a new answer takes that card out of the set; the others keep their timer', () => {
    const news: OrgThread = { ...acked(BEANS), messages: [...BEANS.messages, { id: 'tm-beans0000002', at: iso(2), text: 'And the twine?', via: 'chat', answer: { text: 'Tied twice.', at: iso(2) } }] } as OrgThread
    const live = [news, acked(SHED)]
    const after = settleStays(two, live, listed(live))
    expect(releaseIds(after)).toEqual([SHED.id])
    expect(after.deadline).toBe(two.deadline)
  })
  it('a message of his from elsewhere is news too', () => {
    const his: OrgThread = { ...acked(SHED), messages: [...SHED.messages, { id: 'tm-shed00000002', at: iso(2), text: 'Use the green sheets.', via: 'chat' }] } as OrgThread
    const live = [acked(BEANS), his]
    expect(releaseIds(settleStays(two, live, listed(live)))).toEqual([BEANS.id])
  })
  it('reopened after his Acknowledge was filed is news, whether or not it is back for him', () => {
    const filedLive = [acked(BEANS), acked(SHED)]
    const filed = settleStays(two, filedLive, listed(filedLive))
    expect(filed.stays.get(SHED.id)!.done).toBe(true)
    const quiet = { ...SHED, state: 'working' } as OrgThread
    const reopened = [acked(BEANS), quiet]
    expect(listed(reopened).has(SHED.id)).toBe(false)
    expect(releaseIds(settleStays(filed, reopened, listed(reopened)))).toEqual([BEANS.id])
  })
  it('back for him after his Acknowledge was filed is news', () => {
    const filedLive = [acked(BEANS), acked(SHED)]
    const filed = settleStays(two, filedLive, listed(filedLive))
    const reopened = [BEANS, acked(SHED)]
    expect(releaseIds(settleStays(filed, reopened, listed(reopened)))).toEqual([SHED.id])
  })
  it('a thread gone from the list leaves the set; the last one out ends the timer', () => {
    const one = stayAcked(NO_STAYS, BEANS, T0)
    expect(settleStays(one, [SHED], listed([SHED]))).toBe(NO_STAYS)
  })
  it('news takes its card out; the others keep their timer', () => {
    const after = dropStay(two, BEANS.id)
    expect(releaseIds(after)).toEqual([SHED.id])
    expect(after.deadline).toBe(two.deadline)
    expect(dropStay(after, SHED.id)).toBe(NO_STAYS)
    expect(dropStay(after, GATE.id)).toBe(after)
    // News on the last one pressed does not shorten the others' time either.
    expect(dropStay(two, SHED.id).deadline).toBe(two.deadline)
  })
  it('a refused write on the last press puts back the timer\'s end that stood before it', () => {
    expect(two.deadline).toBe(T0 + 1_000 + ACK_STAY_MS)
    const after = dropStay(two, SHED.id, true)
    expect(releaseIds(after)).toEqual([BEANS.id])
    expect(after.deadline, 'the other card leaves when it would have without that press').toBe(T0 + ACK_STAY_MS)
  })
  it('a refused write on an earlier press keeps the end a later press set', () => {
    const after = dropStay(two, BEANS.id, true)
    expect(releaseIds(after)).toEqual([SHED.id])
    expect(after.deadline).toBe(T0 + 1_000 + ACK_STAY_MS)
    // Three presses, the middle one refused, then the last: back to the first press's end.
    const three = stayAcked(two, GATE, T0 + 2_000)
    const middle = dropStay(three, SHED.id, true)
    expect(middle.deadline).toBe(T0 + 2_000 + ACK_STAY_MS)
    expect(dropStay(middle, GATE.id, true).deadline).toBe(T0 + ACK_STAY_MS)
    // The only card refused: nothing greyed, no timer.
    expect(dropStay(stayAcked(NO_STAYS, BEANS, T0), BEANS.id, true)).toBe(NO_STAYS)
  })
})

describe('their leaving together (releasePlan)', () => {
  it('grey already: no grey box, no hold, one fade, then the glide of a close', () => {
    const plan = releasePlan(237, 'full')!
    expect(plan).toEqual({ grey: false, holdMs: 0, fadeAtMs: 0, fadeMs: OUT_MS, coverMs: OUT_MS * (1 - COVER_OPACITY), glideMs: glideMs(237), totalMs: OUT_MS * (1 - COVER_OPACITY) + glideMs(237) })
  })
  it('goes at once with Reduce Motion and with motion off', () => {
    expect(releasePlan(237, 'reduced')).toBeNull()
    expect(releasePlan(237, 'off')).toBeNull()
  })
})
