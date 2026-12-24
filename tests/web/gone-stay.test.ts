/**
 * A card another's write takes out of the list stays greyed in its place on the list's one clock
 * (web/src/components/org/gone-stay.ts, threads_ack_stays): closed (2026-12-10, QA on the deployed build: it
 * said only "Closed", no reason, no Reopen, no destination, and left no line), merged, moved or snoozed
 * (2026-12-23, QA: those took the card at once and his press landed on the next one). Its words say who did
 * what and where it went, its state word is the one it has now, one key takes it back or goes there; it is
 * drawn as it stood before; it joins the list's running timer and never starts it again (review 1: closes
 * every few minutes kept his acknowledged cards for ever); only a card he could see stays; the row back open
 * is news that takes it out of the set. Invented garden data.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { ACK_STAY_MS, NO_STAYS, cardGreyed, stayAcked, stayChose } from '../../web/src/components/org/ack-stay'
import { drawStays, releaseIds, settleStays } from '../../web/src/components/org/ack-stay-draw'
import { goneBetween, goneGroup, goneKey, goneShort, goneState, goneWords, stayGone } from '../../web/src/components/org/gone-stay'
import { threadsForHim } from '../../src/core/org/thread-groups'
import { setDoneKindRead } from '../../src/core/org/thread-groups'
import { groupStayed, ringTitle, stayedWords } from '../../web/src/components/org/ThreadGroupHead'
import { REPLIED_WORD, RING_AFTER_ACK, RING_AFTER_GONE, RING_AFTER_PRESS } from '../../web/src/components/org/stay-words'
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

const merged = (t: OrgThread, by = 'task:seeds-1'): OrgThread => ({ ...t, messages: [], closed: { how: 'acked', at: iso(1), by }, mergedInto: { id: SHED.id, title: SHED.title, at: iso(1), by }, updatedAt: iso(1) } as unknown as OrgThread)
const moved = (t: OrgThread, by = 'task:seeds-1'): OrgThread => ({ ...t, messages: [], closed: { how: 'acked', at: iso(1), by }, movedTo: { task: 'seeds-1', title: 'Seed orders', at: iso(1), by, kind: 'hand' }, updatedAt: iso(1) } as unknown as OrgThread)
const snoozedBy = (t: OrgThread, by = 'task:seeds-1'): OrgThread => ({ ...t, snoozed: { at: iso(1), until: iso(600), by }, updatedAt: iso(1) } as unknown as OrgThread)

describe('which cards stay', () => {
  it.each([['merged', merged], ['moved', moved], ['snoozed', snoozedBy]] as const)('a card %s by another task, never one he did so himself', (_how, by) => {
    expect(goneBetween([BEANS, SHED], [by(BEANS), SHED], () => true, T0 + 90_000)).toEqual([[BEANS, by(BEANS)]])
    expect(goneBetween([BEANS, SHED], [by(BEANS, 'human'), SHED], () => true, T0 + 90_000)).toEqual([])
  })
  it('a card that waited on him and by another\'s write waits on him no more (the node works on): it left what he reads', () => {
    const at = T0 + 90_000
    const works = { ...BEANS, state: 'working', by: 'task:lead-1', updatedAt: iso(1) } as OrgThread
    expect(threadsForHim([BEANS], at), 'the fixture waits on him').toEqual([BEANS])
    expect(threadsForHim([works], at), 'and no more once the node works on').toEqual([])
    expect(goneBetween([BEANS, SHED], [works, SHED], () => true, at)).toEqual([[BEANS, works]])
    // Never by his own write, nor one he could not see, nor a read that changed nothing on it.
    expect(goneBetween([BEANS], [{ ...works, by: 'human' } as OrgThread], () => true, at)).toEqual([])
    expect(goneBetween([BEANS], [works], () => false, at)).toEqual([])
    expect(goneBetween([BEANS], [{ ...works, ackedAt: iso(1) } as OrgThread], () => true, at), 'his Acknowledge from elsewhere').toEqual([])
    expect(goneBetween([works], [{ ...works }], () => true, at)).toEqual([])
    // What it says, greyed in its place: where it went and who moved it; one word on a narrow row.
    expect(goneWords(works, W, at, BEANS)).toBe('Moved to Working by Garden lead')
    expect(goneShort(works, at, BEANS)).toBe('Moved')
    expect(goneKey(works, at), 'nothing to take back: the card offers Clear all itself (stay-label.tsx GoneLabel)').toBeNull()
    // With no row saying where it went (the row before stands for it), the plain words.
    expect(goneWords(BEANS, W, at, BEANS)).toBe('No longer in this list')
  })
  it('never a card still open in the list that still waits on him: its state changed, or it moved to a task below that he reads here', () => {
    const asks = { ...BEANS, state: 'needs', by: 'task:lead-1', updatedAt: iso(1) } as OrgThread
    expect(threadsForHim([asks], T0 + 90_000)).toEqual([asks])
    expect(goneBetween([BEANS], [asks], () => true, T0 + 90_000)).toEqual([])
    const below = { ...BEANS, owner: { task_id: 'seeds-1', title: 'Seed orders' } } as unknown as OrgThread
    expect(goneBetween([BEANS], [moved(BEANS), below], () => true, T0 + 90_000)).toEqual([])
  })
  it('a thread of a task below the list holds no more; the node\'s own gone from the store is not told of', () => {
    const below = { ...BEANS, owner: { task_id: 'seeds-1', title: 'Seed orders' } } as unknown as OrgThread
    expect(goneBetween([below, SHED], [SHED])).toEqual([[below, below]])
    expect(goneBetween([BEANS, SHED], [SHED])).toEqual([])
  })
  it('a card open in the last read and closed as finished by its node in this one', () => {
    const closed = nodeClosed(BEANS, 'The poles are up.')
    expect(goneBetween([BEANS, SHED], [closed, SHED])).toEqual([[BEANS, closed]])
  })
  it('none on the first read of a list, nor for his own close; a close with no reason stays too', () => {
    const closed = nodeClosed(BEANS, 'The poles are up.')
    expect(goneBetween(null, [closed])).toEqual([])
    const his = { ...BEANS, closed: { how: 'acked', at: iso(1), by: 'human' } } as OrgThread
    expect(goneBetween([BEANS], [his])).toEqual([])
    const plain = { ...BEANS, closed: { how: 'acked', at: iso(1), by: 'task:lead-1' } } as OrgThread
    expect(goneBetween([BEANS], [plain])).toEqual([[BEANS, plain]])
    expect(goneBetween([closed], [closed])).toEqual([])
  })
})

describe('the stay', () => {
  it('greys the card whole, drawn as it stood before the close, on the list timer', () => {
    const closed = nodeClosed(BEANS, 'The poles are up.')
    const m = stayGone(NO_STAYS, [[BEANS, closed]], T0)
    expect(cardGreyed(m, BEANS.id)).toBe(true)
    expect(m.deadline).toBe(T0 + ACK_STAY_MS)
    expect(drawStays([closed, SHED], m)).toEqual([BEANS, SHED])
    expect(m.stays.get(BEANS.id)!.gone).toBe(closed)
    expect(releaseIds(m)).toEqual([BEANS.id])
  })
  it('runs on the same clock as his Acknowledge: a close joins the running clock, a press starts it again, and they leave together', () => {
    const closed = nodeClosed(BEANS, 'The poles are up.')
    const a = stayAcked(NO_STAYS, SHED, T0)
    const b = stayGone(a, [[BEANS, closed]], T0 + 200_000)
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
      m = stayGone(m, [[t, nodeClosed(t, `Bed ${k} is dug.`)]], at)
      if (m.stays.has(SHED.id)) expect(m.deadline).toBeLessThanOrEqual(T0 + ACK_STAY_MS)
      expect(m.deadline! - at).toBeLessThanOrEqual(ACK_STAY_MS)
    }
    expect(m.stays.has(SHED.id)).toBe(false)
  })
  it('keeps a stay his own press made', () => {
    const a = stayAcked(NO_STAYS, BEANS, T0)
    expect(stayGone(a, [[BEANS, nodeClosed(BEANS, 'Up.')]], T0 + 1_000)).toBe(a)
  })
  it('greys again a card held for its place alone: closed again after a reopen, or his Reopen refused', () => {
    const closed = nodeClosed(BEANS, 'The poles are up.')
    let m = stayGone(NO_STAYS, [[BEANS, closed]], T0)
    const reopened = { ...BEANS, updatedAt: iso(2) } as OrgThread
    m = settleStays(m, [reopened, SHED], listed([reopened, SHED]), true)
    expect([m.stays.has(BEANS.id), cardGreyed(m, BEANS.id)], 'live, its place held').toEqual([true, false])
    const again = nodeClosed(reopened, 'They are up now.')
    m = settleStays(stayGone(m, goneBetween([reopened, SHED], [again, SHED], () => true, T0 + 200_000), T0 + 200_000), [again, SHED], listed([again, SHED]), true)
    expect([cardGreyed(m, BEANS.id), m.stays.get(BEANS.id)?.gone?.closed?.why]).toEqual([true, 'They are up now.'])
  })
  it('stays while the closed row reads the same, and goes when Reopen brings it back open', () => {
    const closed = nodeClosed(BEANS, 'The poles are up.')
    const m = stayGone(NO_STAYS, [[BEANS, closed]], T0)
    const still = settleStays(m, [closed, SHED], listed([closed, SHED]))
    expect(cardGreyed(still, BEANS.id)).toBe(true)
    const reopened = { ...BEANS, updatedAt: iso(2) } as OrgThread
    expect(cardGreyed(settleStays(still, [reopened, SHED], listed([reopened, SHED])), BEANS.id)).toBe(false)
  })
})

describe('only a card he could see stays', () => {
  it('a close of a snoozed card or of a card in a folded group adds no stay', () => {
    const snoozed = { ...BEANS, snoozed: { at: iso(-2), until: iso(60) } } as OrgThread
    expect(goneBetween([snoozed], [nodeClosed(snoozed, 'The poles are up.')], () => true, T0 + 60_000)).toEqual([])
    // The list says which cards it drew open for him (OrgThreads.tsx): SHED sits in a folded group.
    const drawnOpen = new Set([BEANS.id])
    const seen = (t: OrgThread) => drawnOpen.has(t.id)
    const closes = goneBetween([BEANS, SHED], [nodeClosed(BEANS, 'Up.'), nodeClosed(SHED, 'Roofed.')], seen, T0 + 60_000)
    expect(closes.map(([t]) => t.id)).toEqual([BEANS.id])
    const m = stayGone(NO_STAYS, closes, T0 + 60_000)
    expect(cardGreyed(m, SHED.id)).toBe(false)
    expect(stayGone(NO_STAYS, goneBetween([SHED], [nodeClosed(SHED, 'Roofed.')], seen, T0), T0)).toBe(NO_STAYS)
  })
})

describe('its words, its state and its key', () => {
  const now = T0 + 90_000
  const TASKS = { ...W, tasks: [{ id: 'seeds-1', title: 'Seed orders' }] }
  it('a close: who closed it, why and where it went: Done, or Closed when Done is not drawn or it has no reason', () => {
    const closed = nodeClosed(BEANS, 'The poles are up.')
    setDoneKindRead(() => ({ counts: true, group: true }))
    expect(goneGroup(closed)).toBe('finished')
    expect(goneWords(closed, W, now)).toBe('Closed by Garden lead: The poles are up. Moved to Done')
    expect(goneWords({ ...closed, closed: { how: 'acked', at: iso(1), by: 'task:lead-1' } } as OrgThread, W, now)).toBe('Closed by Garden lead. Moved to Closed')
    setDoneKindRead(() => ({ counts: true, group: false }))
    expect(goneGroup(closed)).toBe('done')
    expect(goneWords(nodeClosed(BEANS, 'The poles are up'), W, now)).toBe('Closed by Garden lead: The poles are up. Moved to Closed')
    expect(goneKey(closed, now)).toEqual({ word: 'Reopen', back: { reopen: true } })
  })
  it('a merge, a move and a snooze: who did it and where it is, with the key that goes there or takes it back', () => {
    expect(goneWords({ ...BEANS, closed: { how: 'acked', at: iso(1), by: 'task:seeds-1', reacted: true } } as OrgThread, TASKS, now), 'closed as a split left nothing on it').toBe('Split by Seed orders. Moved to Closed')
    expect(goneWords(merged(BEANS), TASKS, now)).toBe('Merged into \u201cshed roof\u201d by Seed orders')
    expect(goneKey(merged(BEANS), now)).toEqual({ word: 'Show', to: { id: SHED.id } })
    expect(goneWords(moved(BEANS), TASKS, now)).toBe('Moved to Seed orders')
    expect(goneWords(moved(BEANS, 'task:lead-1'), TASKS, now)).toBe('Moved to Seed orders by Garden lead')
    expect(goneKey(moved(BEANS), now)).toEqual({ word: 'Show', to: { id: BEANS.id, task: 'seeds-1' } })
    expect(goneWords(snoozedBy(BEANS), TASKS, now)).toMatch(/^Snoozed until .+ by Seed orders$/)
    expect(goneKey(snoozedBy(BEANS), now)).toEqual({ word: 'Unsnooze', back: { snooze: '' } })
  })
  it('the head says the state it has now, and nothing while no row says it', () => {
    expect(goneState(BEANS, merged(BEANS), now), 'it lives on elsewhere: its line says where').toBe('Merged')
    expect(goneState(BEANS, moved(BEANS), now)).toBe('Moved')
    expect(goneState(BEANS, BEANS, now)).toBe('')
    // The thread's one status, as the server serves it.
    const served = (t: OrgThread, thread: string) => ({ ...t, status5: { thread, messages: {} } }) as unknown as OrgThread
    expect(goneState(BEANS, served(snoozedBy(BEANS), 'wait'), now)).toBe('Wait')
    // None served: its group's word.
    setDoneKindRead(() => ({ counts: true, group: true }))
    expect(goneState(BEANS, nodeClosed(BEANS, 'Up.'), now)).toBe('Done')
    expect(goneState(BEANS, served(nodeClosed(BEANS, 'Up.'), 'read'), now), 'closed, whatever it left unread').toBe('Done')
    expect(goneState(BEANS, snoozedBy(BEANS), now)).toBe('Waiting')
    expect(goneWords(BEANS, W, now)).toBe('No longer in this list')
    expect(goneKey(BEANS, now)).toBeNull()
  })
  it('a snoozed card stays while it is snoozed, and is live again once Unsnooze is in', () => {
    const away = snoozedBy(BEANS)
    let m = stayGone(NO_STAYS, [[BEANS, away]], now)
    m = settleStays(m, [away, SHED], listed([away, SHED]), true)
    expect(cardGreyed(m, BEANS.id)).toBe(true)
    expect(drawStays([away, SHED], m)![0]!.snoozed).toBeUndefined()
    const back = { ...BEANS, updatedAt: iso(2) } as OrgThread
    expect(cardGreyed(settleStays(m, [back, SHED], listed([back, SHED]), true), BEANS.id)).toBe(false)
  })
})

describe('the group head', () => {
  it('says the closes apart from his own acknowledges', () => {
    expect(stayedWords(2, 0)).toBe('\u00b7 2 acknowledged')
    expect(stayedWords(0, 3)).toBe('\u00b7 3 closed')
    expect(stayedWords(2, 3)).toBe('\u00b7 2 acknowledged, 3 closed')
  })
  it('its ring times them from his last Acknowledge, or from the first one that left while no press of his is greyed', () => {
    expect(ringTitle(true)).toBe(`They leave together 5 minutes ${RING_AFTER_ACK}`)
    expect(ringTitle(false)).toBe(`They leave together 5 minutes ${RING_AFTER_GONE}`)
    expect(ringTitle(true, false), 'a press other than Acknowledge among them').toBe(`They leave together 5 minutes ${RING_AFTER_PRESS}`)
  })
  // QA 2026-12-10, review rz m2: a reply greys the card whole and is "handled" on the head, never "acknowledged".
  it('counts his Acknowledge as acknowledged and his reply as handled, a node\'s close apart', () => {
    const now = T0 + 60_000
    const gate = row('th-gate00000001', 'garden gate')
    let m = stayAcked(NO_STAYS, BEANS, now)
    m = stayChose(m, SHED, now, REPLIED_WORD, false, 'Use the slate.')
    m = stayGone(m, [[gate, nodeClosed(gate, 'Hung.')]], now)
    const cards = [BEANS, SHED, gate]
    expect(cards.every((t) => cardGreyed(m, t.id))).toBe(true)
    expect(groupStayed([BEANS], m)).toEqual({ acked: 1, closed: 0, snoozed: 0, moved: 0, other: 0 })
    expect(groupStayed([SHED], m)).toEqual({ acked: 0, closed: 0, snoozed: 0, moved: 0, other: 1 })
    expect(groupStayed(cards, m)).toEqual({ acked: 1, closed: 1, snoozed: 0, moved: 0, other: 1 })
    expect(stayedWords(1, 1, 1, 1)).toBe('\u00b7 1 acknowledged, 1 handled, 1 closed, 1 moved')
    expect(groupStayed([gate], stayGone(NO_STAYS, [[gate, merged(gate)]], now))).toEqual({ acked: 0, closed: 0, snoozed: 0, moved: 1, other: 0 })
    expect(groupStayed([gate], stayGone(NO_STAYS, [[gate, snoozedBy(gate)]], now))).toEqual({ acked: 0, closed: 0, snoozed: 1, moved: 0, other: 0 })
    expect(stayedWords(0, 0, 0, 1, 2)).toBe('\u00b7 2 snoozed, 1 moved')
  })
})
