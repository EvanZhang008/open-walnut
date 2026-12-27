/**
 * "Mark unread" on a message of a card moves nothing (web/src/components/org/ack-stay-place.ts stayUnread): the card keeps its
 * place, drawn live, and what else his presses hold on it stays greyed with its Undo. Invented garden data.
 */
import { describe, expect, it } from 'vitest'
import type { OrgThread } from '../../web/src/api/org-threads'
import { ACK_STAY_MS, NO_STAYS, boxGreyed, cardGreyed, placeOnly, pressFiled, stayAcked, stayBoxes, stayChose, stayUnread, undoOf, type AckStays } from '../../web/src/components/org/ack-stay'

const NOW = Date.parse('2026-12-26T10:00:00.000Z'), ID = 'th-0000beans01'
const row = { id: ID, title: 'The beans', state: 'answered', createdAt: '2026-12-26T08:00:00.000Z', updatedAt: '2026-12-26T09:00:00.000Z', messages: [{ id: 'tm-1', at: '2026-12-26T08:00:00.000Z', text: 'How are the beans?', req: 1 }] } as unknown as OrgThread
const closed = { ...row, closed: { how: 'acked', at: '2026-12-26T09:30:00.000Z', by: 'human' } } as unknown as OrgThread
const asks = { ...row, state: 'needs', ask: 'Sow now?', askId: 'ask-1', options: [{ id: 'o1', label: 'Sow' }] } as unknown as OrgThread
const at = (m: AckStays) => m.stays.get(ID)!

describe('a message marked unread', () => {
  it('on a card no press of his holds: its place alone is held, an ended card too', () => {
    for (const t of [row, closed]) {
      const m = stayUnread(NO_STAYS, t, ['#1 A1'], NOW)
      expect(placeOnly(at(m))).toBe(true)
      expect(cardGreyed(m, ID)).toBe(false)
      expect(m.deadline).toBe(NOW + ACK_STAY_MS)
    }
  })

  it('one he acknowledged in this visit is greyed no more; the other he acknowledged keeps its grey and its Undo', () => {
    let m = stayBoxes(stayBoxes(NO_STAYS, row, ['#1 A1'], NOW), row, ['#1 A2'], NOW)
    m = pressFiled(pressFiled(m, ID, { at: '2026-12-26T10:00:01.000Z', boxes: ['#1 A1'] }), ID, { at: '2026-12-26T10:00:02.000Z', boxes: ['#1 A2'] })
    const next = stayUnread(m, row, ['#1 A1'], NOW)
    expect([boxGreyed(next, ID, '#1 A1'), boxGreyed(next, ID, '#1 A2')]).toEqual([false, true])
    expect(undoOf(next, ID, '#1 A2')?.boxes).toEqual(['#1 A2'])
  })

  it('on a card greyed whole: the grey ends, its place stays; a decision he answered on it is still answered', () => {
    const acked = stayUnread(stayAcked(NO_STAYS, row, NOW), row, ['#1 A1'], NOW)
    expect([cardGreyed(acked, ID), placeOnly(at(acked))]).toEqual([false, true])
    const chose = stayUnread(stayChose(NO_STAYS, asks, NOW, 'Chose Sow', false), row, ['#1 A1'], NOW)
    expect([cardGreyed(chose, ID), at(chose).decided]).toEqual([false, true])
  })
})
