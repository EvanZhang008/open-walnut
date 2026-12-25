/**
 * A card in Waiting whose box he reads stays in Waiting, greyed, for the stay (experiment
 * threads_ack_stays; web/src/components/org/ack-stay.ts boxPressMoved, drawStays, PLACE_FIELDS;
 * useAckStay.tsx). The page reads his press as one box of a card that stays for him, but the server
 * files his read as a new Acknowledge (`ackedAt` now, the node's earlier placement no longer since
 * it), so the live row reads Known: drawn from it, the card would leave Waiting at once. Now the card
 * greys whole, drawn from the row held at his press; a card with an answer still unread on it stays
 * live with its place fields, the Acknowledge's own among them, as they stood. Invented garden data.
 */
import { describe, expect, it } from 'vitest'
import { NO_STAYS, boxPressAnswered, boxPressMoved, cardGreyed, stayBoxes, stayLastBox } from '../../web/src/components/org/ack-stay'
import { leftOnPress } from '../../web/src/components/org/thread-pressed'
import { PLACE_FIELDS, drawStays, settleStays } from '../../web/src/components/org/ack-stay-draw'
import { cardMoves } from '../../web/src/components/org/thread-left'
import { threadGroupOf } from '../../src/core/org/thread-groups'
import { listedForHim } from '../../src/core/org/thread-view'
import type { OrgThread } from '../../web/src/api/org-threads'

const T0 = Date.parse('2026-12-08T09:00:00.000Z')
const iso = (min: number) => new Date(T0 + min * 60_000).toISOString()
/** Acknowledged once, then placed in Waiting by the node; since then a new update (the box he reads). */
const WAITING = {
  id: 'th-trellis00001', title: 'rose trellis', state: 'pending', createdAt: iso(-60), updatedAt: iso(-2),
  ackedAt: iso(-30), ackPlaced: { to: 'waiting', by: 'node', at: iso(-29), why: 'Waits on the timber delivery.' },
  reply: 'The timber comes on Friday.', replyAt: iso(-2),
  messages: [{ id: 'tm-trellis0011', at: iso(-50), text: 'When is the trellis up?', via: 'chat', answer: { text: 'Once the timber comes.', at: iso(-40) }, readAt: iso(-35) }],
} as unknown as OrgThread
/** The server's row after his read: a new Acknowledge, the placement now older than it, and the update he read marked so. */
const READ = { ...WAITING, ackedAt: iso(1), updatedAt: iso(1), entriesRead: { description: iso(-2) } } as unknown as OrgThread
/** The same with an answer of the node's still unread on it. */
const owedOf = (t: OrgThread): OrgThread => ({ ...t, messages: [...t.messages, { id: 'tm-trellis0012', at: iso(-20), text: 'Which colour?', via: 'chat', answer: { text: 'Green, to match the gate.', at: iso(-10) } }] } as unknown as OrgThread)
const NOW = T0 + 2 * 60_000
const listedOf = (rows: OrgThread[]) => new Set(listedForHim(rows as never[], NOW).map((t) => (t as { id: string }).id))
const groupOf = (rows: OrgThread[], id: string): string => threadGroupOf(rows.find((t) => t.id === id)! as never, listedOf(rows).has(id), NOW)

describe('a card in Waiting whose box he reads', () => {
  it('stands in Waiting before, and the server\'s row after his read reads Known: the card moves (the cause)', () => {
    expect(groupOf([WAITING], WAITING.id)).toBe('waiting')
    expect(groupOf([READ], READ.id)).toBe('known')
    expect(groupOf([owedOf(READ)], WAITING.id)).toBe('known')
    expect(cardMoves(WAITING, READ, [WAITING], NOW)).toBe(true)
  })

  it('read as one box of a card that stays, nothing owed: greyed whole, drawn in Waiting from its live row until the timer (D1, 2026-12-11)', () => {
    let m = stayBoxes(NO_STAYS, WAITING, ['description'], T0, false, { description: iso(-2) })
    expect(groupOf(drawStays([READ], m)!, WAITING.id), 'drawn live, the card would leave Waiting').toBe('known')
    m = boxPressMoved(m, WAITING, leftOnPress(READ, []).his, T0 + 300)
    m = settleStays(m, [READ], listedOf([READ]))
    expect(cardGreyed(m, WAITING.id)).toBe(true)
    // The live row, greyed (never the picture at his press), in the place the row at his press had.
    const drawn = drawStays([READ], m)![0]!
    expect(drawn).not.toBe(WAITING)
    expect(drawn.updatedAt, 'the live row').toBe(READ.updatedAt)
    expect(drawn.state).toBe(WAITING.state)
    expect(groupOf(drawStays([READ], m)!, WAITING.id)).toBe('waiting')
  })

  it('read with an answer still unread on it: kept live in Waiting, its place as at his press', () => {
    const before = owedOf(WAITING)
    const after = owedOf(READ)
    let m = stayBoxes(NO_STAYS, before, ['description'], T0, false, { description: iso(-2) })
    m = boxPressMoved(m, before, leftOnPress(after, []).his, T0 + 300)
    m = settleStays(m, [after], listedOf([after]))
    expect(m.stays.has(before.id), 'the stay is kept').toBe(true)
    expect(cardGreyed(m, before.id), 'not greyed whole: something is still his to read').toBe(false)
    expect(groupOf(drawStays([after], m)!, before.id)).toBe('waiting')
  })

  it('the place a kept card keeps holds the Acknowledge\'s own fields', () => {
    expect(PLACE_FIELDS).toEqual(expect.arrayContaining(['state', 'snoozed', 'ackedAt', 'ackPlaced']))
  })
})

describe('the server\'s row after a read that closes the card', () => {
  it('owes no unread answer: the close is filed as his Acknowledge, its answers carry no read mark, and the card greys whole', () => {
    const one = { ...WAITING, state: 'answered', messages: [{ ...WAITING.messages[0], readAt: undefined }] } as unknown as OrgThread
    const closedRow = { ...one, closed: { how: 'acked', at: iso(1), by: 'human' } } as unknown as OrgThread
    expect(leftOnPress(one, []).his, 'open: its answer is unread').toBe(true)
    expect(leftOnPress(closedRow, []).his, 'closed by his press: nothing is left').toBe(false)
    let m = stayLastBox(NO_STAYS, one, 'tm-trellis0011', T0, { 'tm-trellis0011': iso(-40) })
    m = boxPressAnswered(m, one.id, true, T0 + 300)
    expect(cardGreyed(m, one.id)).toBe(true)
    expect(drawStays([closedRow], m)![0]).toBe(one)
  })
})
