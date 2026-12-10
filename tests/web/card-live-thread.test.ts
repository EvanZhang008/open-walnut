/**
 * The live reply is the stored entry (threads_card_stream; web/src/components/org/card-live-thread.ts):
 * the card without boxes draws the thread with the answer being written filed as the store files it,
 * so the rows it draws, their messages, its Acknowledge rows and its head line are the stored card's.
 * Each case is a 2026-12-10 live slot review finding that moved the card at the hand-over (M1 to M6):
 * the rows of the live card are compared with the rows of the stored one.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { BARE_HOLD_MAX, cardView, setReadsNothingRead, type ViewMessage, type ViewThread } from '../../src/core/org/thread-view'
import { cardDrawn, boxesAckAll, holdAckDrawn } from '../../web/src/components/org/thread-card-ack'
import { entryAcks } from '../../web/src/components/org/thread-card-actions'
import { isLiveText, liveThreadOf } from '../../web/src/components/org/card-live-thread'
import { openCardLatest } from '../../web/src/components/org/thread-reply-card-model'
import { boxesOfCard } from '../../web/src/components/org/thread-card-boxes-model'

const NOW = Date.parse('2026-12-10T12:00:00.000Z')
const at = (minAgo: number) => new Date(NOW - minAgo * 60_000).toISOString()
type M = ViewMessage
type T = ViewThread<M> & { state: string; closed?: unknown; replyIs?: string; latest?: string; latest_at?: string; replyAt?: string }
const LIVE_AT = at(0)
const msg = (id: string, minAgo: number, text: string, answer?: { text: string; minAgo: number; interim?: boolean }, extra: Partial<M> = {}): M => ({
  id, at: at(minAgo), text, readsNothing: true,
  ...(answer ? { answer: { text: answer.text, at: at(answer.minAgo), part: true, ...(answer.interim ? { interim: true } : {}) } } : {}),
  ...extra,
} as M)
const GATES = { replyCard: true, asked: false, held: false, known: false }

/** What the card without boxes draws of a thread: its rows (entries and holding rows) and their Acknowledge rows. */
function rows(t: T) {
  const card = cardView(t as never, new Set(), { reply: true })
  const { entries, holding } = cardDrawn(card, GATES)
  const ackEach = entryAcks(t as never, { entries: entries.length, holding: holding.length, needs: false })
  const desc = card.summary.whole ? card.summary : null
  return {
    entries: entries.map((e) => [e.kind, e.exchange?.messages.map((m) => m.id) ?? [], !!e.previous, !!e.earlier]),
    holding: holding.map((h) => h.messages.map((m) => m.id)),
    // Each holding row's own Acknowledge (thread-reply-entries.tsx), whose row the hand-over must not add.
    holdAcks: holding.map((h) => holdAckDrawn(t, h, ackEach)),
    ackEach,
    latest: openCardLatest(t, desc)?.text ?? null,
  }
}
const live = (t: T, end?: { state?: string; latest?: string }, sid?: string, bare = true) => liveThreadOf(t as never, { writing: !end, at: LIVE_AT, bare, ...(end ? { line: end } : {}) }, sid)
const SHORT = 'All twelve posts are in, set in gravel.'
const LONG = `${SHORT} The north row leans a little and wants a second tamp; the gate posts are plumb and the concrete has set hard.`
/** The thread as the store holds it after the turn (threads-model.ts updateThread with the card line's part). */
const filed = (t: T, ids: string[], o: { state?: string; latest?: string; held?: boolean; text?: string } = {}): T => {
  const text = o.text ?? SHORT
  const answer = { text, at: LIVE_AT, part: true, ...(o.held ? { interim: true } : {}) }
  const next = { ...t, state: o.state ?? 'answered', messages: t.messages.map((m) => (ids.includes(m.id) ? { ...m, answer } : m)) } as T
  if (!o.held) Object.assign(next, { reply: text, replyIs: 'reply', replyAt: LIVE_AT })
  delete next.latest; delete next.latest_at
  if (o.latest) Object.assign(next, { latest: o.latest, latest_at: LIVE_AT })
  return next
}

beforeAll(() => setReadsNothingRead(() => true))
afterAll(() => setReadsNothingRead(() => false))

describe('the live card draws the stored card\'s rows', () => {
  it('M1: his question on holding words, then the answer: the holding row becomes the entry while written, as the store makes it', () => {
    const t: T = { id: 'th-0a1b2c3d4e01', title: 'Posts', state: 'working', messages: [msg('tm-0000000000m1', 10, 'Are the posts in?', { text: 'Asking the yard now.', minAgo: 9, interim: true })] } as never
    expect(rows(t).holding).toEqual([['tm-0000000000m1']])
    const l = rows(live(t).t as T)
    expect(l).toEqual(rows(filed(t, ['tm-0000000000m1'])))
    expect(l.holding).toEqual([])
    expect(l.entries.map((e) => e[0])).toEqual(['exchange'])
  })

  it('M6a: a node\'s own update with no message waiting is the update entry, its head drawn from the first words', () => {
    const t: T = { id: 'th-0a1b2c3d4e02', title: 'Posts', state: 'answered', messages: [msg('tm-0000000000m2', 30, 'Is the gate primed?', { text: 'Yes.', minAgo: 29 }, { readAt: at(28) })] } as never
    const l = rows(live(t).t as T)
    expect(l).toEqual(rows(filed(t, [])))
    expect(l.entries.map((e) => e[0])).toEqual(['description'])
  })

  it('M6b: two messages of his answered by one reply are one entry with both', () => {
    const t: T = { id: 'th-0a1b2c3d4e03', title: 'Posts', state: 'working', messages: [msg('tm-0000000000m3', 6, 'Check the north posts'), msg('tm-0000000000m4', 5, 'also the gate')] } as never
    const l = rows(live(t).t as T)
    expect(l).toEqual(rows(filed(t, ['tm-0000000000m3', 'tm-0000000000m4'])))
    expect(l.entries).toEqual([['exchange', ['tm-0000000000m3', 'tm-0000000000m4'], false, false]])
  })

  it('M4: an end line that leaves the work going, or asks him, draws what the stored card draws from the moment it comes', () => {
    const t: T = { id: 'th-0a1b2c3d4e04', title: 'Posts', state: 'working', messages: [msg('tm-0000000000m5', 6, 'Are the posts in?')] } as never
    expect(rows(live(t, { state: 'working' }).t as T)).toEqual(rows(filed(t, ['tm-0000000000m5'], { state: 'working', held: true })))
    expect(rows(live(t, { state: 'answered' }).t as T)).toEqual(rows(filed(t, ['tm-0000000000m5'])))
    // A card at work gives each row its own key; answered with one entry, the card's key reads it.
    expect(rows(live(t, { state: 'working' }).t as T).ackEach).toBe(true)
    expect(rows(live(t, { state: 'answered' }).t as T).ackEach).toBe(false)
  })

  it('an end line that leaves the work going over words longer than bare holding words: the holding row\'s own Acknowledge is there before the write (2026-12-10: +40 px at the hand-over)', () => {
    const t: T = { id: 'th-0a1b2c3d4e08', title: 'Posts', state: 'working', messages: [msg('tm-0000000000n1', 6, 'Are the posts in?')] } as never
    expect(LONG.length).toBeGreaterThan(BARE_HOLD_MAX)
    const long = rows(filed(t, ['tm-0000000000n1'], { state: 'working', held: true, text: LONG }))
    expect(long.holdAcks).toEqual([true])
    expect(rows(live(t, { state: 'working' }, undefined, false).t as T)).toEqual(long)
    // Short holding words have none, stored or live.
    expect(rows(live(t, { state: 'working' }).t as T)).toEqual(rows(filed(t, ['tm-0000000000n1'], { state: 'working', held: true })))
    expect(rows(live(t, { state: 'working' }).t as T).holdAcks).toEqual([false])
  })

  it('M3: the head\'s latest line: kept while written when shown, never a stale one, and the end line\'s own once it comes', () => {
    const base = { id: 'th-0a1b2c3d4e05', title: 'Posts', state: 'answered', reply: 'The yard has posts.', replyIs: 'reply', messages: [msg('tm-0000000000m6', 6, 'Are the posts in?')] }
    // Fresh: shown, and kept while written.
    const fresh = { ...base, replyAt: at(20), latest: 'Posts ordered', latest_at: at(20) } as never as T
    expect(rows(fresh).latest).toBe('Posts ordered')
    expect(live(fresh)).toMatchObject({ latestRoom: false })
    expect(rows(live(fresh).t as T).latest).toBe('Posts ordered')
    // Stale (older than its description): not shown before, and not shown because a reply began (M3c); its room is kept.
    const stale = { ...base, replyAt: at(10), latest: 'Old news', latest_at: at(20) } as never as T
    expect(rows(stale).latest).toBeNull()
    expect(rows(live(stale).t as T).latest).toBeNull()
    expect(live(stale).latestRoom).toBe(true)
    // The end line: its latest is the stored one; the same words again still show (M3b, thread-latest-write.ts applyLatest).
    expect(rows(live(fresh, { state: 'answered', latest: 'Posts ordered' }).t as T).latest).toBe(rows(filed(fresh, ['tm-0000000000m6'], { latest: 'Posts ordered' })).latest)
    expect(rows(live(fresh, { state: 'answered', latest: 'Posts ordered' }).t as T).latest).toBe('Posts ordered')
    // No latest on the line (M3a): the line goes when the end line comes, as the store drops it.
    expect(rows(live(fresh, { state: 'answered' }).t as T).latest).toBeNull()
  })

  it('M2: a box that already carries the card\'s only Acknowledge: the answer written into it brings no second one', () => {
    const t: T = { id: 'th-0a1b2c3d4e06', title: 'Posts', state: 'working', messages: [msg('tm-0000000000m7', 10, 'Are the posts in?', { text: 'Asking the yard now.', minAgo: 9, interim: true })] } as never
    const bx = (x: T) => boxesOfCard(x as never, cardView(x as never, new Set(), { reply: true }), new Set(), false, NOW)
    const l = bx(live(t).t as T)
    expect(boxesAckAll(t, l)).toBeNull()
    expect(boxesAckAll(t, bx(filed(t, ['tm-0000000000m7'])))).toBeNull()
    expect(l.open.filter((b) => b.ack).length).toBe(bx(filed(t, ['tm-0000000000m7'])).open.filter((b) => b.ack).length)
    expect(isLiveText(l.open[0]!.text)).toBe(true)
  })
})

describe('the live answer\'s time', () => {
  it('is never before what the thread holds, so its row is the newest whatever the page\'s clock', () => {
    const t: T = { id: 'th-0a1b2c3d4e07', title: 'Posts', state: 'answered', messages: [msg('tm-0000000000m8', 30, 'Gates?', { text: 'Two gates.', minAgo: 29 }), msg('tm-0000000000m9', 2, 'Posts?')] } as never
    // A page whose clock is an hour behind the server's.
    const behind = liveThreadOf(t as never, { writing: true, at: at(60) }).t as T
    const box = boxesOfCard(behind as never, cardView(behind as never, new Set(), { reply: true }), new Set(), false, NOW).open
    expect(box.map((b) => [b.key, isLiveText(b.text)])).toEqual([['tm-0000000000m8', false], ['tm-0000000000m9', true]])
    expect(rows(behind).entries.map((e) => e[1])).toEqual([['tm-0000000000m8'], ['tm-0000000000m9']])
  })
})
