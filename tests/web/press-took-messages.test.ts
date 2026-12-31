/**
 * A message says "Acknowledged" only after the reader's own act on it. A card greyed whole by Snooze, ×
 * or another task's write marks none of its messages as read: only what was pressed directly is done with.
 * Otherwise an unread answer would say "Acknowledged" when another task moves its card away.
 */
import { describe, expect, it } from 'vitest'
import { DECISION_BOX, NO_STAYS, pressTook, stayAcked, stayBoxes, stayChose, stayFolded, staySnoozed, type AckStays } from '../../web/src/components/org/ack-stay'
import { stayGone } from '../../web/src/components/org/gone-stay'
import type { OrgThread } from '../../web/src/api/org-threads'

const t = { id: 'th-pond0000001', title: 'Pond net', state: 'answered', createdAt: '2026-12-23T08:00:00.000Z', updatedAt: '2026-12-23T08:30:00.000Z', messages: [] } as unknown as OrgThread
const now = Date.parse('2026-12-23T09:00:00.000Z')
const answer = { id: 'tm-net', at: '2026-12-23T08:20:00.000Z' }
const other = { id: 'tm-frost', at: '2026-12-23T08:25:00.000Z' }
const took = (m: AckStays) => { const is = pressTook(m.stays.get(t.id)!); return [is(answer), is(other), is({ id: DECISION_BOX, at: '' })] }

describe('what his presses on a greyed card are done with', () => {
  it('his Acknowledge of the card: each of its messages; his choice: the decision too', () => {
    expect(took(stayAcked(NO_STAYS, t, now))).toEqual([true, true, false])
    expect(took(stayChose(NO_STAYS, t, now, 'Chose Sunday', false))).toEqual([true, true, true])
  })
  const NONE_READ: Array<[string, (m: AckStays) => AckStays]> = [
    ['another task\'s write', (m) => stayGone(m, [[t, { ...t, updatedAt: '2026-12-23T08:59:00.000Z' }]], now)],
    ['his Snooze', (m) => staySnoozed(m, t, now)],
    ['his ×', (m) => stayFolded(m, t, now)],
  ]
  for (const [name, grey] of NONE_READ) {
    it(`${name} greys the card and reads no message of it`, () => { expect(took(grey(NO_STAYS))).toEqual([false, false, false]) })
  }
  it('a message he acknowledged before his Snooze stays done with, the one beside it does not', () => {
    const one = stayBoxes(NO_STAYS, t, [answer.id], now, false, { [answer.id]: answer.at })
    expect(took(one)).toEqual([true, false, false])
    expect(took(staySnoozed(one, t, now))).toEqual([true, false, false])
  })
})
