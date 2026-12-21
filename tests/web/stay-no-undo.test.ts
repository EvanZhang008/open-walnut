/**
 * Which greyed card or box says in words that its press cannot be undone (2026-12-12 UI review r2,
 * blocker 2: "Choice and Follow up have no Undo by design: make the no-undo exception explicit"), pure
 * cases on invented garden data: his choice, his words and his answer to an approval have none; his
 * Snooze, his x and his Acknowledge have their Undo, so they never say so.
 */
import { describe, expect, it } from 'vitest'
import { DECISION_BOX, NO_STAYS, approvalBox, pressFinal, stayAcked, stayApproved, stayChose, stayFolded, stayFollowed, staySnoozed } from '../../web/src/components/org/ack-stay'

const AT = '2026-12-12T08:00:00.000Z'
const t = { id: 'th-leek', title: 'The leek bed', state: 'needs', createdAt: AT, updatedAt: AT, ask: 'Earth up the leeks?',
  messages: [{ id: 'tm-leek1', at: AT, text: 'Earth up the leeks?', via: 'chat' }] } as never

describe('pressFinal: a press no Undo takes back', () => {
  it('his choice or his words on a decision greying the card whole', () => {
    expect(pressFinal(stayChose(NO_STAYS, t, 1_000, 'Chose Yes', false), 'th-leek')).toBe(true)
    expect(pressFinal(stayChose(NO_STAYS, t, 1_000, 'Replied', false), 'th-leek')).toBe(true)
  })
  it('his answer to an approval: the card whole, or the approval box alone', () => {
    expect(pressFinal(stayApproved(NO_STAYS, t, 1_000, 'ap-1', 'Approved', false), 'th-leek')).toBe(true)
    const box = stayApproved(NO_STAYS, t, 1_000, 'ap-1', 'Approved', true)
    expect(pressFinal(box, 'th-leek', approvalBox('ap-1'))).toBe(true)
    expect(pressFinal(box, 'th-leek', approvalBox('ap-2')), 'another approval he did not answer').toBe(false)
    expect(pressFinal(box, 'th-leek'), 'the card is not greyed whole').toBe(false)
  })
  it('his choice greying only the decision box, and his Follow up from a box', () => {
    expect(pressFinal(stayChose(NO_STAYS, t, 1_000, 'Chose Yes', true), 'th-leek', DECISION_BOX)).toBe(true)
    expect(pressFinal(stayFollowed(NO_STAYS, t, 'tm-leek1', 1_000, false), 'th-leek', 'tm-leek1')).toBe(true)
  })
  it('never for a press with an Undo: Snooze, his x, Acknowledge', () => {
    expect(pressFinal(staySnoozed(NO_STAYS, t, 1_000, ''), 'th-leek')).toBe(false)
    expect(pressFinal(stayFolded(NO_STAYS, t, 1_000), 'th-leek')).toBe(false)
    expect(pressFinal(stayAcked(NO_STAYS, t, 1_000), 'th-leek')).toBe(false)
  })
  it('never for a card with no stay', () => {
    expect(pressFinal(NO_STAYS, 'th-leek')).toBe(false)
  })
})
