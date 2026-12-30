/**
 * The old-card stay after review r2 (2026-12-12), pure cases on invented garden data:
 * m1 a choice the server filed uses up one press of his, never more, so his question beside it ends the
 * stay; m2 a card whose place alone is held keeps its row off the list till its minute is over (main's
 * 262cd5dfa1 rule), an approval on a card its node closed is drawn as it is; m3 the fold openers his × left go with
 * the fold's stay; UI medium: a decision greyed whole keeps its question as the server drops it.
 */
import { describe, expect, it } from 'vitest'
import { NO_STAYS, approvalRow, keepHeldFolds, placeAfterUndo, stayChose, stayFolded, staySnoozed, type AckStays, type Stay } from '../../web/src/components/org/ack-stay'
import { drawStays, dropStay, hisActSince, settleStays } from '../../web/src/components/org/ack-stay-draw'
import { pastMinute } from './stay-minute-run'

const AT = '2026-12-12T08:00:00.000Z'
const row = (over: Record<string, unknown> = {}) => ({ id: 'th-kale', title: 'The kale row', state: 'answered', createdAt: AT, updatedAt: AT,
  messages: [{ id: 'tm-kale1', at: AT, text: 'Net the kale?', via: 'chat', answer: { text: 'Netted on Monday.', at: '2026-12-12T08:30:00.000Z' } }], ...over }) as never
const t = row()
const msgs = (t as { messages: unknown[] }).messages
const listed = new Set(['th-kale'])
const nodeNews = row({ messages: [{ ...msgs[0] as object, answer: { text: 'Netted, and the slugs picked off.', at: '2026-12-12T09:10:00.000Z' } }] })
const closedByNode = row({ closed: { how: 'acked', at: '2026-12-12T09:20:00.000Z', by: 'node' } })

describe('m1: a filed choice uses up one press, never more', () => {
  const stay = (sent: string[]): Stay => ({ row: t, base: '', filed: false, done: false, whole: true, boxes: new Set(), pressWords: sent })
  const choseA = { id: 'tm-kale2', at: '2026-12-12T09:00:00.000Z', text: 'Option A', via: 'follow-up', chose: true }
  const question = { id: 'tm-kale3', at: '2026-12-12T09:01:00.000Z', text: 'And the cabbages?', via: 'chat' }
  it('his question beside a choice the server filed in the option\'s own words ends the stay', () => {
    const now = row({ messages: [...msgs, choseA, question] })
    expect(hisActSince(stay(['']), now), 'a press with no words: one message is the press, the other his act').toBe(true)
    expect(hisActSince(stay(['Plant option A']), now)).toBe(true)
  })
  it('the choice alone is the press, whatever words it filed under', () => {
    expect(hisActSince(stay(['']), row({ messages: [...msgs, choseA] }))).toBe(false)
    expect(hisActSince(stay(['Option A']), row({ messages: [...msgs, choseA] }))).toBe(false)
  })
  it('a choice filed from another surface, with no press of his here, is his act', () => {
    expect(hisActSince(stay([]), row({ messages: [...msgs, choseA] }))).toBe(true)
  })
})

describe('m2: a place-only stay whose row left the list is held as last read till its minute is over (main\'s 262cd5dfa1)', () => {
  const placeOnly = (): AckStays => settleStays(staySnoozed(NO_STAYS, t, 1_000, ''), [nodeNews], listed, true)
  // main's 262cd5dfa1 (2026-12-12 review 2 finding 1, tests/web/ack-stay-place-held.test.ts case B) rules a
  // thread of the node itself whose row leaves the list: drawn as last read till its minute is over, gone
  // at it (at once once that is over). This branch's r2 m2 rule (gone at once) gives way to it.
  it('its node closed it and the list dropped it: held as last read for its minute, then gone', () => {
    const m = placeOnly()
    expect(m.stays.get('th-kale')?.place, 'news held its place').toBe(true)
    const after = settleStays(m, [], new Set(), true)
    expect(after.stays.has('th-kale'), 'held for its minute').toBe(true)
    const past = pastMinute(after)
    expect(settleStays(past, [], new Set(), true).stays.has('th-kale'), 'gone at its end').toBe(false)
  })
  it('his own press filed it off his view: its place keeps the row it was held with when the list drops it', () => {
    // His Snooze filed it (not listed for him any more), then news: the list then drops the row.
    const filed = settleStays(staySnoozed(NO_STAYS, t, 1_000, ''), [t], new Set(), true)
    expect(filed.stays.get('th-kale')?.filed).toBe(true)
    const m = settleStays(filed, [nodeNews], new Set(), true)
    expect(m.stays.get('th-kale')?.ownClose).toBe(true)
    expect(drawStays([], m)!.map((x) => (x as { id: string }).id)).toEqual(['th-kale'])
  })
  it('after his Undo took effect (read open again), a later drop is its node\'s: held till its minute is over, gone at it', () => {
    const m = staySnoozed(NO_STAYS, t, 1_000, '')
    const undone = placeAfterUndo(m, dropStay(m, 'th-kale'), 'th-kale')
    const open = settleStays(undone, [t], listed, true)
    expect(open.stays.get('th-kale')?.ownClose, 'read open: his own close is over').toBeUndefined()
    // A later drop is its node's: no longer his own close, the place goes at the end of its minute (main's rule, above).
    const dropped = settleStays(open, [], new Set(), true)
    expect(dropped.stays.get('th-kale')?.ownClose, 'the drop is not his').toBeUndefined()
    expect(dropped.stays.has('th-kale'), 'held for its minute').toBe(true)
    expect(settleStays(pastMinute(dropped), [], new Set(), true).stays.has('th-kale'), 'gone at its end').toBe(false)
  })
  it('an approval on a card its node closed is drawn as the list holds it; one his press closed, as at his press', () => {
    const whole = staySnoozed(NO_STAYS, t, 1_000, '').stays.get('th-kale')
    expect(approvalRow(closedByNode, whole)).toEqual({ row: closedByNode, own: false })
    expect(approvalRow(undefined, whole), 'dropped by its node: nothing drawn from the stay').toBeNull()
    const his = { ...whole!, filed: true }
    expect(approvalRow(closedByNode, his)).toEqual({ row: t, own: true })
    expect(approvalRow(t, his)).toEqual({ row: t, own: false })
  })
})

describe('m3: the openers his × left', () => {
  it('are kept only for the cards his fold still holds', () => {
    const folded = stayFolded(NO_STAYS, t, 1_000)
    const opens = new Map([['th-kale', () => {}], ['th-gone', () => {}]])
    keepHeldFolds(opens, folded)
    expect([...opens.keys()]).toEqual(['th-kale'])
    keepHeldFolds(opens, NO_STAYS)
    expect(opens.size, 'the stay ended: its opener goes').toBe(0)
  })
})

describe('UI medium: a decision his choice greyed whole', () => {
  it('keeps its question as its heading, though the server dropped the ask as he chose', () => {
    const asked = row({ state: 'needs', needsAt: AT, ask: 'Kale: nets or fleece?', options: [{ id: 'o-1', label: 'Nets' }, { id: 'o-2', label: 'Fleece' }] })
    const m = stayChose(NO_STAYS, asked, 1_000, 'Chose Nets', false, 'Nets')
    const live = row({ state: 'working', messages: [...msgs, { id: 'tm-kale2', at: '2026-12-12T09:00:00.000Z', text: 'Nets', via: 'follow-up', chose: true }] })
    const drawn = drawStays([live], m)![0] as unknown as { ask?: string; options?: unknown[] }
    expect(drawn.ask).toBe('Kale: nets or fleece?')
    expect(drawn.options).toHaveLength(2)
  })
})
