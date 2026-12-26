/**
 * One rule for every thread card with threads_keys_below (2026-12-23, the user, of a card he had
 * acknowledged: "if already acked, why still show?"): a card with nothing for him to read or decide is
 * one line, whatever it holds and wherever the list draws it. Walks every status the server can serve, so
 * a new one has to say here whether it asks something of him. And the other way round, in every group and
 * under every word (2026-12-24, the user, of a Working card that read "Need you to read" as one line: "why is
 * there this one that auto collapses in the middle"): what he has to read or decide starts open.
 */
import { describe, expect, it } from 'vitest'
import { THREAD_STATUSES5 } from '../../src/core/org/thread-status5'
import { THREAD_GROUPS } from '../../src/core/org/thread-groups'
import { NO_STAYS, readHeld, stayAcked, stayChose } from '../../web/src/components/org/ack-stay'
import type { OrgThread } from '../../web/src/api/org-threads'
import { cardStartsFolded } from '../../web/src/components/org/thread-fold-default'
import { REQUEST_STATUSES } from '../../src/core/org/thread-requests'

const FOR_HIM: Record<string, boolean> = { decide: true, read: true, wip: false, wait: false, done: false }
/** The words of a thread whose status the server does not serve: read from its Requests. */
const BY_REQUESTS: Record<string, boolean> = { needs: true, fyi: true, working: false, done: false }
const read = { group: 'read', label: 'Done' } as never

describe('a card with nothing for him is one line', () => {
  it('names every status', () => { expect(Object.keys(FOR_HIM).sort()).toEqual([...THREAD_STATUSES5].sort()) })
  for (const s of THREAD_STATUSES5) {
    it(`${s}: ${FOR_HIM[s] ? 'open' : 'folded'}, in Pending triage too`, () => {
      for (const place of [{}, { triage: true }]) expect(cardStartsFolded(read, place, false, s)).toBe(!FOR_HIM[s])
      expect(cardStartsFolded(read, { approval: true }, false, s), 'an approval waits on it').toBe(false)
      expect(cardStartsFolded(read, { stay: true }, true, s), 'his press holds it').toBe(false)
    })
    it(`${s}: the same in every group, whatever its work's word`, () => {
      for (const group of THREAD_GROUPS) for (const stands of [undefined, 'working', 'waiting'] as const) {
        expect(cardStartsFolded({ group, label: group, dot: '', ...(stands ? { stands } : {}) }, {}, false, s), `${group} ${stands ?? ''}`).toBe(!FOR_HIM[s])
      }
    })
  }
  it('with no status served, a card that needs him by its Requests starts open all the same', () => {
    expect(Object.keys(BY_REQUESTS).sort()).toEqual([...REQUEST_STATUSES].sort())
    for (const s of REQUEST_STATUSES) for (const group of THREAD_GROUPS) expect(cardStartsFolded({ group, label: group, dot: '' }, {}, false, s), `${s} in ${group}`).toBe(!BY_REQUESTS[s])
  })
  it('his Acknowledge folds it in its stay; a decision he answered stays with his choice', () => {
    const t = { id: 'th-pond0000001', title: 'Pond net', state: 'answered', createdAt: '2026-12-23T08:00:00.000Z', updatedAt: '2026-12-23T08:30:00.000Z', messages: [] } as unknown as OrgThread
    const now = Date.parse('2026-12-23T09:00:00.000Z')
    expect(readHeld(NO_STAYS, t.id)).toBe(false)
    expect(readHeld(stayAcked(NO_STAYS, t, now), t.id)).toBe(true)
    expect(readHeld(stayChose(NO_STAYS, t, now, 'Chose Sunday', false), t.id)).toBe(false)
  })
})
