/**
 * His answer to an approval drawn on a card, and news on a card he pressed, on a list that holds every
 * press (the new Threads screen's old cards; web/src/components/org/ack-stay.ts stayApproved, settleStays
 * `every`, drawStays). Review 2026-12-10: M1, an Approve greyed the whole card although its decision
 * still waited on him; L6, the asking session's words after his Approve took the card out of its section
 * mid-stay. Pure. Invented garden data.
 */
import { describe, expect, it } from 'vitest'
import { NO_STAYS, approvalBox, approvalNews, approvalsGreyed, boxGreyed, cardGreyed, choseWordOf, stayAcked, stayApproved } from '../../web/src/components/org/ack-stay'
import { drawStays, releaseIds, settleStays } from '../../web/src/components/org/ack-stay-draw'
import { listedForHim } from '../../src/core/org/thread-view'
import type { OrgThread } from '../../web/src/api/org-threads'

const T0 = Date.parse('2026-12-10T09:00:00.000Z')
const iso = (min: number) => new Date(T0 + min * 60_000).toISOString()
const TRELLIS = 'ap-trellis0001'
const BEANS = {
  id: 'th-bean0000001', title: 'bean canes', state: 'working', createdAt: iso(-30), updatedAt: iso(-6), messages: [],
} as unknown as OrgThread
const listed = (rows: OrgThread[]) => new Set(listedForHim(rows, T0 + 60_000).map((t) => t.id))
/** The session that asked writes the thread's summary after his answer: news for him. */
const wrote = (t: OrgThread): OrgThread => ({ ...t, reply: 'Trellis is up, tying the beans now.', replyAt: iso(2), by: 'node-garden', updatedAt: iso(2) } as unknown as OrgThread)

describe('his answer to an approval on a card', () => {
  it('nothing else on the card is his: the card greys whole, saying what he answered', () => {
    const m = stayApproved(NO_STAYS, BEANS, T0, TRELLIS, 'Approved', false)
    expect(cardGreyed(m, BEANS.id)).toBe(true)
    expect(choseWordOf(m, BEANS.id)).toBe('Approved')
    expect(approvalsGreyed(m, BEANS.id)).toEqual([])
  })
  it('something else on it is still his: only that approval greys, the card drawn live in its place', () => {
    const m = stayApproved(NO_STAYS, BEANS, T0, TRELLIS, 'Denied', true)
    expect(cardGreyed(m, BEANS.id)).toBe(false)
    expect(boxGreyed(m, BEANS.id, approvalBox(TRELLIS))).toBe(true)
    expect(approvalsGreyed(m, BEANS.id)).toEqual([TRELLIS])
    expect(m.stays.get(BEANS.id)?.answered?.get(TRELLIS)).toBe('Denied')
    // Live: the row as the list holds it, its place fields as at his press.
    expect(drawStays([{ ...BEANS, state: 'pending' } as unknown as OrgThread], m)![0]!.state).toBe('working')
    // A question asked since is drawn asking: held at his press's state it stood nowhere on the card.
    expect(drawStays([{ ...BEANS, state: 'needs', needsAt: iso(1) } as unknown as OrgThread], m)![0]!.state).toBe('needs')
    // No news on the thread is news on the approval's box (the approvals store holds its news).
    expect(boxGreyed(settleStays(m, [BEANS], listed([BEANS])), BEANS.id, approvalBox(TRELLIS))).toBe(true)
    expect(releaseIds(m)).toEqual([BEANS.id])
  })
  it('on a card he greyed whole already, the card stays so', () => {
    const whole = stayApproved(NO_STAYS, BEANS, T0, TRELLIS, 'Approved', false)
    const m = stayApproved(whole, BEANS, T0 + 1_000, 'ap-twine000001', 'Approved', true)
    expect(cardGreyed(m, BEANS.id)).toBe(true)
    expect(m.deadline).toBeGreaterThan(whole.deadline!)
  })
})

describe('news on a card he pressed', () => {
  it('on a list that holds every press, it ends the grey and keeps the place till his next input', () => {
    const m = stayApproved(NO_STAYS, BEANS, T0, TRELLIS, 'Approved', false)
    const after = settleStays(m, [wrote(BEANS)], listed([wrote(BEANS)]), true)
    expect(cardGreyed(after, BEANS.id), 'its grey ends').toBe(false)
    expect(after.stays.has(BEANS.id), 'its place is held').toBe(true)
    expect(after.deadline).toBe(m.deadline)
    // Drawn live, the news on it; settled again, nothing changes; Clear all lets it go with the rest (the end of its minute does not: stay-minute.ts).
    expect(drawStays([wrote(BEANS)], after)![0]).toEqual(wrote(BEANS))
    expect(settleStays(after, [wrote(BEANS)], listed([wrote(BEANS)]), true)).toBe(after)
    expect(releaseIds(after)).toEqual([BEANS.id])
  })
  it('on any other list, it ends the stay as before', () => {
    const m = stayApproved(NO_STAYS, BEANS, T0, TRELLIS, 'Approved', false)
    expect(settleStays(m, [wrote(BEANS)], listed([wrote(BEANS)]))).toBe(NO_STAYS)
  })
})

describe('an approval that comes on a card greyed whole (review M-C)', () => {
  it('ends its grey, whatever greyed it, and keeps its place till his next input', () => {
    for (const m of [stayApproved(NO_STAYS, BEANS, T0, TRELLIS, 'Approved', false), stayAcked(NO_STAYS, BEANS, T0)]) {
      const after = approvalNews(m, BEANS)
      expect(cardGreyed(after, BEANS.id), 'its grey ends').toBe(false)
      expect(after.stays.has(BEANS.id), 'its place is held').toBe(true)
      expect(after.deadline).toBe(m.deadline)
      expect(drawStays([BEANS], after)![0]).toEqual(BEANS)
      expect(releaseIds(after)).toEqual([BEANS.id])
    }
  })
  it('changes nothing on a card drawn live (only an approval of it greyed)', () => {
    const m = stayApproved(NO_STAYS, BEANS, T0, TRELLIS, 'Denied', true)
    expect(approvalNews(m, BEANS)).toBe(m)
    expect(approvalNews(NO_STAYS, BEANS)).toBe(NO_STAYS)
  })
})
