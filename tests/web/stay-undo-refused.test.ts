/**
 * His Undo on the old cards ends the grey at once (web/src/components/org/ack-stay-place.ts undoAtOnce); a
 * refusal puts the grey back (undoRefused) only while that card still waits on that Undo (review ov6 r1 M1):
 * a second press of his while the Undo is out, or another node shown, keeps what it has. A refusal that
 * comes after its minute ran out still greys the card for him to see, and an answer then lets it go
 * (stay-minute.ts keeps a card whose Undo is out). Invented garden data.
 */
import { describe, expect, it } from 'vitest'

const { endOf } = await import('../../web/src/components/org/ack-stay-ends')
const { pastMinute } = await import('./stay-minute-run')
const stay = await import('../../web/src/components/org/ack-stay')
const gone = await import('../../web/src/components/org/gone-stay')
const { ACK_STAY_MS, NO_STAYS, cardGreyed, stayAcked, undoAnswered, undoAtOnce, undoRefused } = stay
const { dropStay } = await import('../../web/src/components/org/ack-stay-draw')
type Stays = import('../../web/src/components/org/ack-stay').AckStays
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
  it('its minute ran out while it was out: the card is kept, a refusal greys it with time to see it, an answer lets it go', () => {
    const { was, out } = undoOut()
    const past = pastMinute(out, false)
    expect(past.stays.get(BEANS.id)?.undoOut).toBe(true)
    const late = T0 + ACK_STAY_MS + 60_000
    const back = undoRefused(past, was, BEANS.id, late)
    expect(cardGreyed(back, BEANS.id)).toBe(true)
    expect(back.deadline!, 'a time still to come').toBeGreaterThan(late)
    const taken = undoAnswered(past, BEANS.id, late)
    expect(taken.stays.get(BEANS.id)?.undoOut).toBeUndefined()
    expect(endOf(taken, BEANS.id)!, 'let go now').toBeLessThanOrEqual(late)
  })
})

/**
 * Every press writer (each exported stay* function of ack-stay.ts, the ones it re-exports from
 * ack-stay-place.ts, and gone-stay.ts's) run on a card whose Undo is out (review ov6 r2 M1:
 * stayApproved's owed path kept `undoOut`, so a refused Undo put back the grey from before it over his
 * Approve). A press of his ends that wait, so the refusal leaves the press as it is; a writer that is
 * no press of his (its node closed the card) leaves the card waiting. A new stay* writer fails the
 * first case until it is in WRITERS.
 */
describe('every stay* writer on a card whose Undo is out', () => {
  const t = T0 + 2_000
  const press = (next: Stays) => ({ next, his: true })
  const WRITERS: Record<string, (m: Stays) => { next: Stays; his: boolean }[]> = {
    stayAcked: (m) => [press(stay.stayAcked(m, BEANS, t))],
    stayChose: (m) => [press(stay.stayChose(m, BEANS, t, 'Chose Clay pots', false)), press(stay.stayChose(m, BEANS, t, 'Chose Clay pots', true))],
    stayApproved: (m) => [press(stay.stayApproved(m, BEANS, t, 'ap-seed0001', 'Approved', false)), press(stay.stayApproved(m, BEANS, t, 'ap-seed0001', 'Approved', true))],
    stayBoxes: (m) => [press(stay.stayBoxes(m, BEANS, ['tm-beans001'], t)), press(stay.stayBoxes(m, BEANS, ['tm-beans001'], t, true))],
    stayLastBox: (m) => [press(stay.stayLastBox(m, BEANS, 'tm-beans001', t))],
    stayFollowed: (m) => [press(stay.stayFollowed(m, BEANS, 'tm-beans001', t, false)), press(stay.stayFollowed(m, BEANS, 'tm-beans001', t, true, 'Water them at dusk.'))],
    stayFollowedCard: (m) => [press(stay.stayFollowedCard(m, BEANS, t, 'Water them at dusk.'))],
    staySnoozed: (m) => [press(stay.staySnoozed(m, BEANS, t))],
    stayFolded: (m) => [press(stay.stayFolded(m, BEANS, t))],
    // One message put aside: a card a stay holds already is left as that stay has it, its Undo still out.
    stayAside: (m) => [{ next: stay.stayAside(m, BEANS, t), his: false }],
    stayUnread: (m) => [{ next: stay.stayUnread(m, BEANS, ['tm-other'], t), his: false }],
    stayGone: (m) => [{ next: gone.stayGone(m, [[BEANS, { ...BEANS, closed: { how: 'finished', at: '2026-12-14T09:00:02.000Z', by: 'node' } } as unknown as Thread]], t), his: false }],
  }
  it('WRITERS names every exported stay* writer', () => {
    const named = (mod: Record<string, unknown>) => Object.keys(mod).filter((k) => /^stay[A-Z]/.test(k) && typeof mod[k] === 'function')
    expect([...named(stay), ...named(gone)].sort()).toEqual(Object.keys(WRITERS).sort())
  })
  for (const [name, run] of Object.entries(WRITERS)) {
    it(`${name}: a press of his ends the wait on the Undo, so its refusal leaves the press; no press of his leaves the wait`, () => {
      const { was, out } = undoOut()
      for (const [i, { next, his }] of run(out).entries()) {
        if (!his) {
          expect(next.stays.get(BEANS.id)?.undoOut, `${name} #${i}: still waits on the Undo`).toBe(true)
          continue
        }
        expect(next.stays.get(BEANS.id)?.undoOut, `${name} #${i}: no longer waits on the Undo`).toBeUndefined()
        expect(undoRefused(next, was, BEANS.id, t + 1_000), `${name} #${i}: the refusal leaves his press`).toBe(next)
      }
    })
  }
})
