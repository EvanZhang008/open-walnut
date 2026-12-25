/**
 * A press on one part of a card greys that part alone: the card greys whole only when no answer on it is left
 * unread (web/src/components/org/ack-stay.ts elseWaits, the question every press asks;
 * ack-stay-draw.ts settleStays). Before (2026-12-24), on a list that holds every press, words of his the stay did
 * not know as its own press (filed from his chat with the node, or twice) greyed the whole card "Replied" though
 * another answer on it was unread: its Acknowledge was gone and its head said nothing. Invented orchard data.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { NO_STAYS, boxGreyed, cardGreyed, stayBoxes, stayChose, stayFollowed } from '../../web/src/components/org/ack-stay'
import { hisActSince, settleStays } from '../../web/src/components/org/ack-stay-draw'
import { placeOf, placeOnly } from '../../web/src/components/org/ack-stay-place'
import { leftOnPress } from '../../web/src/components/org/thread-pressed'
import { setReadsNothingRead } from '../../src/core/org/thread-view'
import type { OrgThread } from '../../web/src/api/org-threads'

// Words typed on the card read nothing before them, as the page has it (reads-nothing-switch.ts).
beforeAll(() => setReadsNothingRead(() => true))
afterAll(() => setReadsNothingRead(() => false))

const T0 = Date.parse('2026-12-24T09:00:00.000Z')
const iso = (min: number) => new Date(T0 + min * 60_000).toISOString()
const PRUNED = 'tm-0a0000000001', WATERED = 'tm-0a0000000002'
/** Two answers he has not read, each a box with its own Acknowledge. */
const ROW = {
  id: 'th-0a0000000000', title: 'Orchard row 1', state: 'answered', createdAt: iso(-60), updatedAt: iso(-10),
  messages: [
    { id: PRUNED, at: iso(-40), text: 'Is the row pruned?', via: 'chat', answer: { text: 'Pruned, the cuttings are by the gate.', at: iso(-35) } },
    { id: WATERED, at: iso(-20), text: 'And is it watered?', via: 'chat', answer: { text: 'Watered, the butt is half empty.', at: iso(-15) } },
  ],
} as unknown as OrgThread
/** His words as the server files them from his chat with the node, or from one box: they read nothing before them. */
const his = (id: string, text: string, min: number) => ({ id, at: iso(min), text, via: 'chat', readsNothing: true })
/** The row once the server filed his words `more`, the answers in `read` read. */
const filed = (read: readonly string[], ...more: ReturnType<typeof his>[]): OrgThread =>
  ({ ...ROW, updatedAt: iso(1), messages: [...ROW.messages.map((m) => (read.includes(m.id) ? { ...m, readAt: iso(1) } : m)), ...more] }) as unknown as OrgThread
const LISTED = new Set([ROW.id])
/** A list that holds every press, the card in a group that is not his (the worst case: nothing but the unread part keeps it live). */
const settle = (m: ReturnType<typeof stayFollowed>, row: OrgThread, needs = false) => settleStays(m, [row], LISTED, true, new Set(), () => needs)

describe('what greys is the part he pressed', () => {
  it('his Reply from one answer greys that answer alone, also once his words are filed', () => {
    const m = stayFollowed(NO_STAYS, ROW, PRUNED, T0, false, 'Then mulch it')
    const after = settle(m, filed([PRUNED], his('tm-0a0000000003', 'Then mulch it', 1)))
    expect(cardGreyed(after, ROW.id)).toBe(false)
    expect(boxGreyed(after, ROW.id, PRUNED)).toBe(true)
    expect(boxGreyed(after, ROW.id, WATERED)).toBe(false)
  })

  it('more words of his the stay does not know, with another answer unread: the card does not grey whole, and they end nothing', () => {
    const m = stayFollowed(NO_STAYS, ROW, PRUNED, T0, false, 'Then mulch it')
    const row = filed([PRUNED], his('tm-0a0000000003', 'Then mulch it', 1), his('tm-0a0000000004', 'And net it against the birds', 2))
    expect(hisActSince(m.stays.get(ROW.id)!, row), 'his act since the press').toBe(true)
    expect(leftOnPress(row, [], T0).his).toBe(true)
    const after = settle(m, row)
    expect(cardGreyed(after, ROW.id), 'never the card whole').toBe(false)
    expect(boxGreyed(after, ROW.id, PRUNED), 'what he pressed stays greyed').toBe(true)
    expect(boxGreyed(after, ROW.id, WATERED), 'the unread answer stays live').toBe(false)
    expect(hisActSince(after.stays.get(ROW.id)!, row), 'those words are the stay\'s own now').toBe(false)
    expect(settle(after, row), 'and the list is at rest').toBe(after)
  })

  it('the same words with nothing left unread: the card greys whole, as before', () => {
    const m = stayFollowed(stayBoxes(NO_STAYS, ROW, [WATERED], T0), ROW, PRUNED, T0, true, 'Then mulch it')
    const row = filed([PRUNED, WATERED], his('tm-0a0000000003', 'Then mulch it', 1), his('tm-0a0000000004', 'And net it against the birds', 2))
    expect(leftOnPress(row, [], T0).his).toBe(false)
    expect(cardGreyed(settle(m, row), ROW.id)).toBe(true)
  })

  it('a card his own press greyed whole stays one stay at his words from elsewhere: greyed where it stands', () => {
    const m = stayChose(NO_STAYS, filed([PRUNED, WATERED]), T0, 'Replied', false, 'Then mulch it')
    const row = filed([PRUNED, WATERED], his('tm-0a0000000003', 'Then mulch it', 1), his('tm-0a0000000004', 'And net it against the birds', 2))
    expect(cardGreyed(settle(m, row), ROW.id)).toBe(true)
  })
})

describe('his press on a card whose place alone is held, news on it since', () => {
  it('greys what he pressed, and it stays greyed: the news he had before his press ends nothing', () => {
    // He answered a decision, its answer ended that grey (the place is kept), then more came: both are in front of him as he presses.
    const before = stayChose(NO_STAYS, ROW, T0, 'Replied', false, 'The near one')
    const place = { ...before, stays: new Map([[ROW.id, placeOf(ROW, before.stays.get(ROW.id)!)]]) }
    const more = { ...ROW, updatedAt: iso(5), messages: ROW.messages.map((m) => (m.id === WATERED ? { ...m, answer: { text: 'Watered again, the butt is full.', at: iso(5) } } : m)) } as unknown as OrgThread
    const held = settle(place, more, true)
    expect(placeOnly(held.stays.get(ROW.id)!)).toBe(true)
    const pressed = stayBoxes(held, more, [PRUNED], T0 + 6 * 60_000, false, { [PRUNED]: iso(-35) })
    const read = { ...more, updatedAt: iso(6), messages: more.messages.map((m) => (m.id === PRUNED ? { ...m, readAt: iso(6) } : m)) } as unknown as OrgThread
    const after = settle(pressed, read, true)
    expect(boxGreyed(after, ROW.id, PRUNED), 'with its Undo').toBe(true)
    expect(boxGreyed(after, ROW.id, WATERED), 'the other stays live').toBe(false)
  })
})
