/**
 * A card its node closed as finished stays greyed in its place on the list's one clock
 * (web/src/components/org/node-close-stay.ts, threads_ack_stays; 2026-12-10, QA on the deployed build:
 * the card stayed saying only "Closed", no reason, no Reopen, no destination, and left no line). Its words
 * say who closed it, why and where it went; it is drawn as it stood before the close; a close joins the
 * list's running timer and never starts it again (review 1: closes every few minutes kept his acknowledged
 * cards for ever), so the cards leave together; only a card he could see stays; Reopen's open row is news
 * that takes it out of the set. Invented garden data.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { ACK_STAY_MS, NO_STAYS, cardGreyed, stayAcked, stayChose } from '../../web/src/components/org/ack-stay'
import { drawStays, releaseIds, settleStays } from '../../web/src/components/org/ack-stay-draw'
import { nodeCloseGroup, nodeClosesBetween, nodeCloseWords, stayNodeClosed } from '../../web/src/components/org/node-close-stay'
import { setDoneKindRead } from '../../src/core/org/thread-groups'
import { groupStayed, ringTitle, stayedWords } from '../../web/src/components/org/ThreadGroupHead'
import { REPLIED_WORD, RING_AFTER_ACK, RING_AFTER_CLOSE, RING_AFTER_PRESS } from '../../web/src/components/org/stay-words'
import { listedForHim } from '../../src/core/org/thread-view'
import type { OrgThread } from '../../web/src/api/org-threads'

const T0 = Date.parse('2026-12-10T09:00:00.000Z')
const iso = (min: number) => new Date(T0 + min * 60_000).toISOString()
function row(id: string, title: string): OrgThread {
  return {
    id, title, state: 'answered', createdAt: iso(-30), updatedAt: iso(-5),
    messages: [{ id: `tm-${id.slice(3)}`, at: iso(-10), text: `How is the ${title}?`, via: 'chat', answer: { text: `The ${title} is done.`, at: iso(-5) } }],
  } as unknown as OrgThread
}
const nodeClosed = (t: OrgThread, why: string): OrgThread => ({ ...t, closed: { how: 'acked', at: iso(1), by: 'task:lead-1', why }, updatedAt: iso(1) } as OrgThread)
const listed = (rows: OrgThread[]) => new Set(listedForHim(rows, T0 + 60_000).map((t) => t.id))
const BEANS = row('th-beans0000001', 'bean poles')
const SHED = row('th-shed00000001', 'shed roof')
const W = { name: 'Garden lead', node: 'lead-1' }

afterEach(() => setDoneKindRead(() => ({ counts: false, group: false })))

describe('which closes stay', () => {
  it('a card open in the last read and closed as finished by its node in this one', () => {
    const closed = nodeClosed(BEANS, 'The poles are up.')
    expect(nodeClosesBetween([BEANS, SHED], [closed, SHED])).toEqual([[BEANS, closed]])
  })
  it('none on the first read of a list, nor for his own close, nor for a close with no reason', () => {
    const closed = nodeClosed(BEANS, 'The poles are up.')
    expect(nodeClosesBetween(null, [closed])).toEqual([])
    const his = { ...BEANS, closed: { how: 'acked', at: iso(1), by: 'human' } } as OrgThread
    expect(nodeClosesBetween([BEANS], [his])).toEqual([])
    const plain = { ...BEANS, closed: { how: 'acked', at: iso(1), by: 'task:lead-1' } } as OrgThread
    expect(nodeClosesBetween([BEANS], [plain])).toEqual([])
    expect(nodeClosesBetween([closed], [closed])).toEqual([])
  })
})

describe('the stay', () => {
  it('greys the card whole, drawn as it stood before the close, on the list timer', () => {
    const closed = nodeClosed(BEANS, 'The poles are up.')
    const m = stayNodeClosed(NO_STAYS, [[BEANS, closed]], T0)
    expect(cardGreyed(m, BEANS.id)).toBe(true)
    expect(m.deadline).toBe(T0 + ACK_STAY_MS)
    expect(drawStays([closed, SHED], m)).toEqual([BEANS, SHED])
    expect(m.stays.get(BEANS.id)!.closer).toBe(closed)
    expect(releaseIds(m)).toEqual([BEANS.id])
  })
  it('runs on the same clock as his Acknowledge: a close joins the running clock, a press starts it again, and they leave together', () => {
    const closed = nodeClosed(BEANS, 'The poles are up.')
    const a = stayAcked(NO_STAYS, SHED, T0)
    const b = stayNodeClosed(a, [[BEANS, closed]], T0 + 200_000)
    expect(b.deadline).toBe(T0 + ACK_STAY_MS)
    expect([...b.presses.values()]).toEqual([T0 + ACK_STAY_MS, T0 + ACK_STAY_MS])
    expect(releaseIds(b).sort()).toEqual([BEANS.id, SHED.id].sort())
    const c = stayAcked(b, row('th-gate00000001', 'garden gate'), T0 + 240_000)
    expect(c.deadline).toBe(T0 + 240_000 + ACK_STAY_MS)
    expect(releaseIds(c)).toHaveLength(3)
  })
  it('closes arriving every 4 minutes never keep his acknowledged card past its 300 s', () => {
    let m = stayAcked(NO_STAYS, SHED, T0)
    for (let k = 1; k <= 6; k++) {
      const at = T0 + k * 240_000
      // The list's timer releases every greyed card at its end (useAckStay.tsx armDeadline).
      if (m.deadline !== null && at >= m.deadline) m = NO_STAYS
      const t = row(`th-bed${String(k).padStart(9, '0')}`, `bed ${k}`)
      m = stayNodeClosed(m, [[t, nodeClosed(t, `Bed ${k} is dug.`)]], at)
      if (m.stays.has(SHED.id)) expect(m.deadline).toBeLessThanOrEqual(T0 + ACK_STAY_MS)
      expect(m.deadline! - at).toBeLessThanOrEqual(ACK_STAY_MS)
    }
    expect(m.stays.has(SHED.id)).toBe(false)
  })
  it('keeps a stay his own press made', () => {
    const a = stayAcked(NO_STAYS, BEANS, T0)
    expect(stayNodeClosed(a, [[BEANS, nodeClosed(BEANS, 'Up.')]], T0 + 1_000)).toBe(a)
  })
  it('stays while the closed row reads the same, and goes when Reopen brings it back open', () => {
    const closed = nodeClosed(BEANS, 'The poles are up.')
    const m = stayNodeClosed(NO_STAYS, [[BEANS, closed]], T0)
    const still = settleStays(m, [closed, SHED], listed([closed, SHED]))
    expect(cardGreyed(still, BEANS.id)).toBe(true)
    const reopened = { ...BEANS, updatedAt: iso(2) } as OrgThread
    expect(cardGreyed(settleStays(still, [reopened, SHED], listed([reopened, SHED])), BEANS.id)).toBe(false)
  })
})

describe('only a card he could see stays', () => {
  it('a close of a snoozed card or of a card in a folded group adds no stay', () => {
    const snoozed = { ...BEANS, snoozed: { at: iso(-2), until: iso(60) } } as OrgThread
    expect(nodeClosesBetween([snoozed], [nodeClosed(snoozed, 'The poles are up.')], () => true, T0 + 60_000)).toEqual([])
    // The list says which cards it drew open for him (OrgThreads.tsx): SHED sits in a folded group.
    const drawnOpen = new Set([BEANS.id])
    const seen = (t: OrgThread) => drawnOpen.has(t.id)
    const closes = nodeClosesBetween([BEANS, SHED], [nodeClosed(BEANS, 'Up.'), nodeClosed(SHED, 'Roofed.')], seen, T0 + 60_000)
    expect(closes.map(([t]) => t.id)).toEqual([BEANS.id])
    const m = stayNodeClosed(NO_STAYS, closes, T0 + 60_000)
    expect(cardGreyed(m, SHED.id)).toBe(false)
    expect(stayNodeClosed(NO_STAYS, nodeClosesBetween([SHED], [nodeClosed(SHED, 'Roofed.')], seen, T0), T0)).toBe(NO_STAYS)
  })
})

describe('its words', () => {
  it('say who closed it, why and where it went: Done, or Closed when Done is not drawn', () => {
    const closed = nodeClosed(BEANS, 'The poles are up.')
    setDoneKindRead(() => ({ counts: true, group: true }))
    expect(nodeCloseGroup()).toBe('finished')
    expect(nodeCloseWords(closed, W)).toBe('Closed by Garden lead: The poles are up. Moved to Done')
    setDoneKindRead(() => ({ counts: true, group: false }))
    expect(nodeCloseGroup()).toBe('done')
    expect(nodeCloseWords(nodeClosed(BEANS, 'The poles are up'), W)).toBe('Closed by Garden lead: The poles are up. Moved to Closed')
  })
})

describe('the group head', () => {
  it('says the closes apart from his own acknowledges', () => {
    expect(stayedWords(2, 0)).toBe('\u00b7 2 acknowledged')
    expect(stayedWords(0, 3)).toBe('\u00b7 3 closed')
    expect(stayedWords(2, 3)).toBe('\u00b7 2 acknowledged, 3 closed')
  })
  it('its ring times them from his last Acknowledge, or from the first close while no press of his is greyed', () => {
    expect(ringTitle(true)).toBe(`They leave together 5 minutes ${RING_AFTER_ACK}`)
    expect(ringTitle(false)).toBe(`They leave together 5 minutes ${RING_AFTER_CLOSE}`)
    expect(ringTitle(true, false), 'a press other than Acknowledge among them').toBe(`They leave together 5 minutes ${RING_AFTER_PRESS}`)
  })
  // QA 2026-12-10, review rz m2: a reply greys the card whole and is "handled" on the head, never "acknowledged".
  it('counts his Acknowledge as acknowledged and his reply as handled, a node\'s close apart', () => {
    const now = T0 + 60_000
    const gate = row('th-gate00000001', 'garden gate')
    let m = stayAcked(NO_STAYS, BEANS, now)
    m = stayChose(m, SHED, now, REPLIED_WORD, false, 'Use the slate.')
    m = stayNodeClosed(m, [[gate, nodeClosed(gate, 'Hung.')]], now)
    const cards = [BEANS, SHED, gate]
    expect(cards.every((t) => cardGreyed(m, t.id))).toBe(true)
    expect(groupStayed([BEANS], m)).toEqual({ acked: 1, closed: 0, other: 0 })
    expect(groupStayed([SHED], m)).toEqual({ acked: 0, closed: 0, other: 1 })
    expect(groupStayed(cards, m)).toEqual({ acked: 1, closed: 1, other: 1 })
    expect(stayedWords(1, 1, 1)).toBe('\u00b7 1 acknowledged, 1 handled, 1 closed')
  })
})
