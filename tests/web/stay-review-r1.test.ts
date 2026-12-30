/**
 * The old-card stay after review r1 (2026-12-10), pure cases on invented garden data:
 * M1 news on a card greyed by his x keeps it open till the stay ends; M2 his question after an
 * Approve, or a second question after a box Follow up, is one more press on the stay (it ended it before
 * 2026-12-23, and still does with no Clear all key); M3 a message a merge brought in
 * is no act of his; M4 a card whose place alone is held is drawn as it is now once its node closed it;
 * m1 a snooze news ended says where the card went; m2 a press his Undo took back holds only its place, its
 * move a plain line; UI 1 a copy keeps the stay's end its card had.
 */
import { describe, expect, it } from 'vitest'
import { NO_STAYS, foldHeld, placeAfterUndo, placeOnly, stayApproved, stayFolded, stayFollowed, staySnoozed, type AckStays } from '../../web/src/components/org/ack-stay'
import { drawStays, dropStay, settleStays, stayHold } from '../../web/src/components/org/ack-stay-draw'
import { wentOf } from '../../web/src/components/org/thread-went'

const AT = '2026-12-10T08:00:00.000Z'
const row = (over: Record<string, unknown> = {}) => ({ id: 'th-leek', title: 'The leek bed', state: 'answered', createdAt: AT, updatedAt: AT,
  messages: [{ id: 'tm-leek1', at: AT, text: 'Are the leeks earthed up?', via: 'chat', answer: { text: 'Earthed up to the first leaf.', at: '2026-12-10T08:30:00.000Z' } }], ...over }) as never
const listed = new Set(['th-leek'])
const t = row()
const msgs = (t as { messages: unknown[] }).messages
const ask = (id: string, text: string, over: Record<string, unknown> = {}) => ({ id, at: '2026-12-10T09:05:00.000Z', text, via: 'chat', ...over })
const nodeNews = row({ messages: [{ ...msgs[0] as object, answer: { text: 'Earthed up, and the bed weeded.', at: '2026-12-10T09:10:00.000Z' } }] })

describe('M1: news on a card greyed by his x', () => {
  it('ends the grey only: the card stays open (foldHeld) till the stay ends, then folds', () => {
    const m = stayFolded(NO_STAYS, t, 1_000)
    expect(foldHeld(m, 'th-leek')).toBe(true)
    const after = settleStays(m, [nodeNews], listed, true)
    const s = after.stays.get('th-leek')!
    expect(placeOnly(s), 'its place held, drawn live').toBe(true)
    expect(foldHeld(after, 'th-leek'), 'still open: nothing below moves').toBe(true)
    expect(foldHeld(dropStay(after, 'th-leek'), 'th-leek'), 'the stay ended: it folds').toBe(false)
  })
  it('a Snooze keeps its mark through news; an Undo keeps neither', () => {
    const m = staySnoozed(NO_STAYS, t, 1_000, '')
    const after = settleStays(m, [nodeNews], listed, true)
    expect(after.stays.get('th-leek')?.snoozed).toEqual({ was: '' })
    const undone = placeAfterUndo(stayFolded(NO_STAYS, t, 1_000), NO_STAYS, 'th-leek')
    expect(foldHeld(undone, 'th-leek'), 'his Undo opened it for good').toBe(false)
    expect(undone.stays.get('th-leek')?.snoozed).toBeUndefined()
  })
})

/**
 * His own act on a held card. With his Clear all key it is one more press on the same stay: greyed whole where
 * it stands, the row now read (2026-12-23: one stay till his Clear all). With none (`needs` null) nothing would
 * let such a grey go, so the stay ends at once.
 */
function greysOrEnds(m: AckStays, live: ReturnType<typeof row>[]) {
  const held = settleStays(m, live, listed, true).stays.get('th-leek')
  expect(held, 'greyed where it stands till his Hide all').toBeDefined()
  expect(placeOnly(held!), 'greyed, not live in a kept place').toBe(false)
  expect(held!.row, 'his act is on the card').toBe(live[0])
  expect(settleStays(m, live, listed, true, new Set(), null).stays.has('th-leek'), 'no Hide all key: his act ends it').toBe(false)
}

describe('M2: his own act after a press that filed no words of his', () => {
  it('his question from the chat after an Approve with nothing else owed ends the stay at once', () => {
    const m = stayApproved(NO_STAYS, t, 1_000, 'ap-hoe', 'Approved', false)
    expect(m.stays.get('th-leek')?.whole).toBe(true)
    const live = [row({ messages: [...msgs, ask('tm-leek2', 'And the onions?')], state: 'working' })]
    greysOrEnds(m, live)
  })
  it('a box Follow up: its own words end nothing, a second question of his ends the stay', () => {
    const m = stayFollowed(NO_STAYS, t, 'tm-leek1', 1_000, true, 'Water them too?')
    // The server files the Follow up with a mark on the answer it was typed under: that mark reads it, never how late his words came.
    const read = { ...msgs[0] as object, readAt: '2026-12-10T09:05:00.000Z' }
    const own = [row({ messages: [read, ask('tm-leek2', 'Water them too?', { re: 'tm-leek1' })], state: 'working' })]
    expect(settleStays(m, own, listed, true).stays.has('th-leek'), 'his Follow up is the press').toBe(true)
    const again = [row({ messages: [read, ask('tm-leek2', 'Water them too?', { re: 'tm-leek1' }), ask('tm-leek3', 'And the onions?')], state: 'working' })]
    greysOrEnds(m, again)
  })
})

describe('M3: a message a merge or a split brought in', () => {
  it('his question posted through the API (via import) is still his act', () => {
    const live = [row({ messages: [...msgs, ask('tm-leek2', 'And the onions?', { via: 'import' })] })]
    greysOrEnds(staySnoozed(NO_STAYS, t, 1_000, ''), live)
  })
  it('is no act of his: the stay holds, its grey ends as news', () => {
    const m = staySnoozed(NO_STAYS, t, 1_000, '')
    for (const brought of [ask('tm-leek2', 'Thin the carrots?', { mergedFrom: 'th-carrot' }), ask('tm-leek2', 'Thin the carrots?', { via: 'split' })]) {
      const live = [row({ messages: [...msgs, brought] })]
      const s = settleStays(m, live, listed, true).stays.get('th-leek')
      expect(s, `${JSON.stringify(brought)}: the card stays in place`).toBeDefined()
    }
  })
})

describe('M4: a card whose place alone is held, closed by its node', () => {
  const held = (m: AckStays) => settleStays(m, [nodeNews], listed, true)
  it('is drawn as it is now, closed, never open with live keys', () => {
    const m = held(staySnoozed(NO_STAYS, t, 1_000, ''))
    const closed = row({ closed: { at: '2026-12-10T09:20:00.000Z', by: 'node' } })
    expect((drawStays([closed], m)![0] as { closed?: unknown }).closed, 'never drawn open with live keys').toBeTruthy()
  })
  it('his Undo of his own close still draws the open row while the list reads it closed', () => {
    const undone = placeAfterUndo(stayApproved(NO_STAYS, t, 1_000, 'ap-hoe', 'Approved', false), NO_STAYS, 'th-leek')
    const closed = row({ closed: { at: '2026-12-10T09:20:00.000Z', by: 'him' } })
    expect((drawStays([closed], undone)![0] as { closed?: unknown }).closed).toBeUndefined()
  })
})

describe('m1, m2: what the stay\'s end says', () => {
  const groupsAt = (g: string) => new Map([['th-leek', g]]) as never
  it('a snooze news ended reads where the card went, never "Snoozed until"', () => {
    const snoozed = row({ snoozed: { until: '2026-12-10T20:00:00.000Z', at: '2026-12-10T08:40:00.000Z' }, messages: [{ ...msgs[0] as object, answer: { text: 'Earthed up.', at: '2026-12-10T09:10:00.000Z' } }] })
    const went = wentOf(snoozed, 'waiting', groupsAt('needs'), () => {}, Date.parse('2026-12-10T09:15:00.000Z'))
    expect(went?.word).toBe('Moved to')
  })
  // Since main b46159a8a1 his own stay's end leaves no line (thread-moves.ts releasedBetween), so no word
  // of his press is told after it; a press his Undo took back holds only the place, and its move keeps
  // the plain line.
  it('a press his Undo took back holds only the place: its move keeps a plain "Moved to" line', () => {
    const m = staySnoozed(NO_STAYS, t, 1_000, '')
    expect(stayHold(m, 'th-leek'), 'his Snooze holds the card').toBe('his')
    const undone = placeAfterUndo(m, dropStay(m, 'th-leek'), 'th-leek')
    expect(stayHold(undone, 'th-leek'), 'after his Undo only the place is held').toBe('held')
    expect(wentOf(t, 'waiting', groupsAt('needs'), () => {}, Date.parse('2026-12-10T09:15:00.000Z'))?.word).toBe('Moved to')
  })
})
