/**
 * Guard: in a list every greyed card has an end, after every sequence of what can happen to it (web/src/components/org/ack-stay-ends.ts,
 * ack-stay-draw.ts settleStays). News that needs him ungreys a card and leaves its place alone; the end of that place is spent by the
 * clock (withoutEnds); once it needs him no more it greys again where it stands. With no end of its own it would then stand greyed for
 * good, and with what was left of the first one it would leave two seconds after it greyed: each greyed anew gets a whole minute.
 * Every step is followed by a read, as in the list. Invented garden data.
 */
import { describe, expect, it } from 'vitest'
import { ACK_STAY_MS, NO_STAYS, placeOnly, refusePress, stayAcked, stayChose, stayFollowedCard, type AckStays } from '../../web/src/components/org/ack-stay'
import { asideRefused, clearPast, letPlacesGo, putBack, settleStays } from '../../web/src/components/org/ack-stay-draw'
import { endOf, overAt, withoutEnds } from '../../web/src/components/org/ack-stay-ends'
import { stayAside } from '../../web/src/components/org/ack-stay-place'
import { listedForHim } from '../../src/core/org/thread-view'
import type { OrgThread } from '../../web/src/api/org-threads'

const T0 = Date.parse('2026-12-23T09:00:00.000Z')
const iso = (ms: number) => new Date(T0 + ms).toISOString()
const ID = 'th-pots00000001', OTHER = 'th-shed00000001'
const ASKS = { id: ID, title: 'basil pots', state: 'needs', createdAt: iso(-3_600_000), updatedAt: iso(-600_000), needsAt: iso(-600_000), reply: 'One big pot or three small ones?', ask: 'Which pots?', messages: [] } as unknown as OrgThread
const SHED = { id: OTHER, title: 'shed door', state: 'answered', createdAt: iso(-3_600_000), updatedAt: iso(-600_000), reply: 'The hinge is on.', messages: [] } as unknown as OrgThread

interface World { m: AckStays; row: OrgThread; needs: boolean; now: number; n: number; went: AckStays; was: AckStays }
const said = (w: World, answered: boolean): OrgThread => {
  const at = iso(w.now - T0), m = { id: `tm-pots0000${String(w.n).padStart(4, '0')}`, at, text: `Which soil, ${w.n}?`, via: 'follow-up', ...(answered ? { answer: { text: `Sandy, ${w.n}.`, at } } : {}) }
  return { ...w.row, state: answered ? 'answered' : 'working', updatedAt: at, messages: [...w.row.messages, m] } as unknown as OrgThread
}
const STEPS: Record<string, (w: World) => Partial<World>> = {
  acknowledge: (w) => ({ m: stayAcked(w.m, w.row, w.now), needs: false }),
  choose: (w) => ({ m: stayChose(w.m, w.row, w.now, 'Replied', false), needs: false }),
  followUp: (w) => ({ m: stayFollowedCard(w.m, w.row, w.now, 'And the sill?') }),
  other: (w) => ({ m: stayAcked(w.m, SHED, w.now) }),
  refused: (w) => ({ m: refusePress(w.m, ID) }),
  aside: (w) => ({ m: stayAside(w.m, w.row, w.now), was: w.m }),
  asideRefused: (w) => ({ m: asideRefused(w.m, ID, w.was.stays.get(ID)) }),
  news: (w) => ({ row: said(w, true), needs: true }),
  quiet: () => ({ needs: false }),
  hisWords: (w) => ({ row: said(w, false), needs: false }),
  input: (w) => ({ m: letPlacesGo(w.m, new Set([ID])).next }),
  hideAll: (w) => ({ m: clearPast(w.m, new Set()).next, went: w.m }),
  undoHide: (w) => ({ m: putBack(w.m, w.went, w.now) }),
  // What the clock does as the minute of every card is over (stay-minute.ts): the greyed go, a place alone keeps its place without its end.
  minute: (w) => {
    const now = w.now + ACK_STAY_MS + 1, over = overAt(w.m, now), places = over.filter(([, s]) => placeOnly(s)).map(([id]) => id)
    const gone = new Set(over.map(([id]) => id).filter((id) => !places.includes(id)))
    return { m: withoutEnds(clearPast(w.m, new Set([...w.m.stays.keys()].filter((id) => !gone.has(id)))).next, places), now }
  },
}
const START: World = { m: NO_STAYS, row: ASKS, needs: true, now: T0, n: 0, went: NO_STAYS, was: NO_STAYS }
const greyed = (m: AckStays): string[] => [...m.stays].filter(([, s]) => s.whole || s.boxes.size > 0).map(([id]) => id)
function step(w: World, name: string): World {
  const next = { ...w, ...STEPS[name]!(w), n: w.n + 1 }
  const rows = [next.row, SHED]
  return { ...next, now: next.now + 2_000, m: settleStays(next.m, rows, new Set(listedForHim(rows, next.now).map((t) => t.id)), true, undefined, (t) => t.id === ID && next.needs, next.now) }
}

describe('every greyed card has its end', () => {
  it('after every sequence of five steps', () => {
    const bad: string[] = []
    let seen = 0
    const go = (w: World, path: string[]) => {
      for (const id of greyed(w.m)) if (endOf(w.m, id) === null) bad.push(`${path.join(' > ')}: ${id} has no end`)
      if (path.length === 5) return
      for (const name of Object.keys(STEPS)) {
        const next = step(w, name)
        const was = w.m.stays.get(ID)
        if (was && placeOnly(was) && name === 'quiet' && greyed(next.m).includes(ID)) { seen++; if (endOf(next.m, ID) !== w.now + ACK_STAY_MS) bad.push(`${[...path, name].join(' > ')}: greyed again with ${(endOf(next.m, ID) ?? NaN) - w.now} ms`) }
        go(next, [...path, name])
      }
    }
    go(START, [])
    expect(bad.slice(0, 5)).toEqual([])
    expect(seen, 'the case is reached').toBeGreaterThan(0)
  })
  it('one greyed again at 58 s, or after its place spent the end, has a whole minute', () => {
    const run = (...names: string[]) => names.reduce(step, START)
    const early = { ...run('acknowledge', 'news'), now: T0 + 58_000 }
    expect(endOf(step(early, 'quiet').m, ID)).toBe(T0 + 58_000 + ACK_STAY_MS)
    const spent = run('acknowledge', 'news', 'minute')
    expect(placeOnly(spent.m.stays.get(ID)!)).toBe(true)
    expect(endOf(spent.m, ID), 'its place has no end left').toBeNull()
    expect(endOf(step(spent, 'quiet').m, ID)).toBe(spent.now + ACK_STAY_MS)
  })
})
