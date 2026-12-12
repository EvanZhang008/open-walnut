/**
 * A card that carries a result for his thread (a popped card's `carries`, its own Acknowledge:
 * web/src/components/org/thread-card-ack.ts poppedCardAck) keeps it while his press greys it in place
 * (web/src/components/org/ack-stay-draw.ts PLACE_FIELDS). The server files his Follow up or his
 * Acknowledge as no longer carrying one; drawn from that live row, the card dropped its Acknowledge and
 * its answer row wrapped Snooze onto a line of its own under his hand (2026-12-12, the new Threads
 * screen's old cards at 1440 px: +36 px). Invented garden data.
 */
import { describe, expect, it } from 'vitest'
import { NO_STAYS, stayAcked, stayChose } from '../../web/src/components/org/ack-stay'
import { drawStays } from '../../web/src/components/org/ack-stay-draw'
import { poppedCardAck } from '../../web/src/components/org/thread-card-ack'
import type { OrgThread } from '../../web/src/api/org-threads'

const T0 = Date.parse('2026-12-12T09:00:00.000Z')
const iso = (min: number) => new Date(T0 + min * 60_000).toISOString()

/** An answer of a task below that carries a result for his thread, read: the card's own Acknowledge. */
const CARRIES = {
  id: 'th-basil000001', title: 'Basil seedlings', state: 'answered', createdAt: iso(-60), updatedAt: iso(-4),
  owner: { task_id: 'tk-repot000001', title: 'Repot the seedlings' }, carries: 'th-basil000009',
  reply: 'The basil seedlings are in clay pots now.',
  messages: [{ id: 'tm-basil000001', at: iso(-60), text: 'Pot the basil seedlings?', via: 'chat', answer: { text: 'The basil seedlings are in clay pots now.', at: iso(-4) } }],
} as unknown as OrgThread

/** As the server files his press: the node's turn, no longer popped up here, carrying nothing. */
function filed(t: OrgThread, words?: string): OrgThread {
  const { owner: _o, carries: _c, ...rest } = t as OrgThread & { owner?: unknown; carries?: unknown }
  const messages = words ? [...t.messages, { id: 'tm-basil000002', at: iso(1), text: words, via: 'chat' }] : t.messages
  return { ...rest, state: 'waiting', updatedAt: iso(1), messages } as unknown as OrgThread
}

describe('a greyed card keeps the result it carries for the stay', () => {
  it('after his Follow up: drawn with its Acknowledge as at his press', () => {
    const m = stayChose(NO_STAYS, CARRIES, T0, 'Replied', false, 'Water them twice a week')
    const drawn = drawStays([filed(CARRIES, 'Water them twice a week')], m)![0]!
    expect(drawn.carries, 'the result it carried').toBe('th-basil000009')
    expect(poppedCardAck(drawn, 'read'), 'its Acknowledge keeps its room').toBe(true)
  })

  it('after his Acknowledge: the same', () => {
    const m = stayAcked(NO_STAYS, CARRIES, T0)
    const drawn = drawStays([filed(CARRIES)], m)![0]!
    expect(drawn.carries).toBe('th-basil000009')
  })
})
