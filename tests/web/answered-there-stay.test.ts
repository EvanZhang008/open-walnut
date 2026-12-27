/**
 * He picks on one card and another card that asks the same ends with it (web/src/components/org/answered-there-stay.ts): the other
 * is held as his pick on it would hold it, so nothing in his sight moves (2026-12-27: it was drawn anew, or left the list, and what
 * stood under it moved). With words he has not read on it, only its decision greys. Asked again, it is his at once.
 * Invented garden data.
 */
import { describe, expect, it } from 'vitest'
import { DECISION_BOX, NO_STAYS, answersDecision, stayChose, type AckStays } from '../../web/src/components/org/ack-stay'
import { settleStays } from '../../web/src/components/org/ack-stay-draw'
import { answeredThereBetween, anyUntold, asSeenTill, picksFollowed, stayThere } from '../../web/src/components/org/answered-there-stay'
import { repickHeld } from '../../src/core/org/thread-repick'
import type { OrgThread } from '../../web/src/api/org-threads'

const T0 = Date.parse('2026-12-27T09:00:00.000Z')
const iso = (min: number) => new Date(T0 + min * 60_000).toISOString()
const NEWS = 'The beds were measured this morning.', ASK = 'Which bed takes the bulbs?', BEDS = ['South bed', 'North bed']

/** The other card as it asks him; `news`: with an update of the agent's he has not read over the question. */
function asking(news = false, more: Partial<OrgThread> = {}): OrgThread {
  const ask = { id: 'rp-0000000000b2', name: 'A2', at: iso(-20), filedAt: iso(-20), kind: 'ask', from: 'ask', text: 'Both are free.', ask: ASK, askId: 'ask-b', options: BEDS, placed: true, n: 2 }
  const update = { id: 'rp-0000000000b1', name: 'A1', at: iso(-60), filedAt: iso(-60), kind: 'update', from: 'opener', text: NEWS, n: 1, ...(news ? {} : { acted: { at: iso(-30), how: 'ack' } }) }
  return {
    id: 'th-0000000000b0', title: 'The bulbs by the gate', titled: true, state: 'needs', ask: ASK, askId: 'ask-b', needsAt: iso(-20), options: BEDS.map((label, i) => ({ id: `bed-${i + 1}`, label })), reply: 'Both are free.', replyAt: iso(-20), createdAt: iso(-60), updatedAt: iso(-20), messages: [],
    opener: { text: NEWS, at: iso(-60), from: 'node', by: 'task:garden', req: 1, round: 'A', replies: [update, ask] }, ...more,
  } as unknown as OrgThread
}
/** The same card as the server serves it once he picked the south bed on another: his pick on its question, and no newer time. */
function ended(t: OrgThread): OrgThread {
  const { options: _o, ...rest } = t, opener = t.opener as unknown as { replies: Array<{ kind: string }> }
  return { ...rest, state: 'working', opener: { ...opener, replies: opener.replies.map((r) => (r.kind === 'ask' ? { ...r, acted: { at: iso(0), how: 'choice', pick: { id: 'bed-1', label: 'South bed' }, there: { thread: 'th-0000000000a0' } }, voidWhy: 'You answered this on "The bulbs": South bed.' } : r)) } } as unknown as OrgThread
}
const settled = (m: AckStays, row: OrgThread) => settleStays(m, [row], new Set(row.state === 'needs' ? [row.id] : []), true)

describe('a decision he answered on another card', () => {
  it('stays where it stood, greyed whole, his pick on it, as his own press there would leave it', () => {
    const was = asking(), now = ended(was), cards = answeredThereBetween([was], [now])
    expect(cards.map((c) => c.row)).toEqual([was])
    const m = settled(stayThere(NO_STAYS, cards, T0), now), s = m.stays.get(was.id)!, his = stayChose(NO_STAYS, was, T0, 'Chose South bed', false).stays.get(was.id)!
    expect(answersDecision(s)).toBe(true)
    expect(s).toMatchObject({ row: was, whole: true, word: his.word, sent: { text: 'South bed', pick: true } })
  })

  it('says the pick that stands once he changes it on the card he picked on, and offers no change of its own', () => {
    const was = asking(), now = ended(was), m = stayThere(NO_STAYS, answeredThereBetween([was], [now]), T0)
    expect(picksFollowed(m, [now])).toBe(m)
    const other = JSON.parse(JSON.stringify(now).replace('"pick":{"id":"bed-1","label":"South bed"}', '"pick":{"id":"bed-2","label":"North bed"}')) as OrgThread
    expect(picksFollowed(m, [other]).stays.get(was.id)).toMatchObject({ word: 'Chose North bed', sent: { text: 'North bed', pick: true } })
    expect(repickHeld(now as never, { askId: 'ask-b' })).toBeNull()
  })

  it('leaves the list its last press: the card he pressed keeps the Clear all key', () => {
    const was = asking(), pressed = stayChose(NO_STAYS, { ...asking(), id: 'th-0000000000a0' }, T0, 'Chose South bed', false)
    const m = stayThere(pressed, answeredThereBetween([was], [ended(was)]), T0 + 1000)
    expect([...m.stays.keys()]).toEqual(['th-0000000000a0', was.id])
    expect([m.presses, m.deadline]).toEqual([pressed.presses, pressed.deadline])
  })

  it('is drawn as he saw it till its parts hear of its stay', () => {
    const was = asking(), now = ended(was), m = stayThere(NO_STAYS, answeredThereBetween([was], [now]), T0)
    expect(asSeenTill([now], m, NO_STAYS, [was])).toEqual([was])
    expect(anyUntold(m, NO_STAYS)).toBe(true)
    expect(asSeenTill([now], m, m, [now])).toEqual([now])
  })

  it('with words he has not read on it, its decision alone greys, and they stay his to read', () => {
    const was = asking(true), now = ended(was)
    const s = stayThere(NO_STAYS, answeredThereBetween([was], [now]), T0).stays.get(was.id)!
    expect(s.whole).toBe(false)
    expect([...s.boxes]).toEqual([DECISION_BOX])
    expect(answersDecision(s)).toBe(true)
  })

  it('is his again at once when he took that answer back and it asks him again', () => {
    const was = asking(), m = settled(stayThere(NO_STAYS, answeredThereBetween([was], [ended(was)]), T0), ended(was))
    expect(answersDecision(m.stays.get(was.id))).toBe(true)
    expect(answersDecision(settled(m, asking()).stays.get(was.id))).toBe(false)
  })

  it('takes no card that asks on, none he answered there himself, and none a press of his holds', () => {
    const was = asking(), now = ended(was)
    expect(answeredThereBetween([was], [asking()])).toEqual([])
    expect(answeredThereBetween(null, [now])).toEqual([])
    expect(answeredThereBetween([now], [{ ...now }])).toEqual([])
    const mine = JSON.parse(JSON.stringify(now).replace(/"there":\{[^}]*\}/, '"by":"human"')) as OrgThread
    expect(answeredThereBetween([was], [mine])).toEqual([])
    const held = stayChose(NO_STAYS, was, T0, 'Chose North bed', false)
    expect(stayThere(held, answeredThereBetween([was], [now]), T0)).toBe(held)
  })
})
