/**
 * One reply is one thing, review round 1 of 2026-12-06: nothing he never read turns read, or folds away.
 *
 *  - M1: an update of the node's own words that no answer holds is read only by him (its own
 *    Acknowledge, a whole-card press or his reaction after it), never by reading a later answer; the
 *    store keeps it as the earlier note while it is unread (reply-earlier.ts).
 *  - M2: the earlier note a write carried into the summary is read on its own when a boxed card drew it
 *    apart (`apart`, entriesRead.earlierLeft), by its own Acknowledge (entriesRead.earlier) or the whole
 *    card; an older client that drew it inside the summary reads it with the summary.
 *  - M3: holding words are history only by a result of the same request (thread-answer-facts.ts
 *    holdReplaced); a pending or needs line never replaces them.
 *  - M4: a stale press never closes a card that holds a question of his with no answer.
 *  - M5: the summary is an answer only of an answer written within a minute of it (summaryHost).
 *  - F1: a label the node quoted in its own words is no note when the thread keeps another beside it.
 * Invented data only.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { cardView, earlierNoteUnread, exchangesOf, hasThreadNews, heldOpen, holdReplaced, listedForHim, summaryUnread, threadOverdue, type ViewMessage, type ViewThread } from '../../../src/core/org/thread-view.js'
import { drawnSummary, replyKeyOf, summaryHost } from '../../../src/core/org/thread-reply-view.js'
import { ackAnswersOn, ackClosesCard, ackLeavesOwed, heldCardAck } from '../../../src/core/org/thread-answer-ack.js'
import { replyEarlierOf } from '../../../src/core/org/reply-earlier.js'
import { normalizeThreads } from '../../../src/core/org/threads-model.js'
import { setReplyIsCard } from '../../../src/core/org/reply-is-card-switch.js'
import { setReplyTag } from '../../../src/core/org/reply-card-switch.js'
import { setOneMatter } from '../../../src/core/org/one-matter-switch.js'
import type { OrgThread } from '../../../src/core/org/threads-model.js'

const inForce = (on: boolean) => { setReplyIsCard(on); setReplyTag(on); setOneMatter(on) }
beforeEach(() => inForce(true))
afterEach(() => inForce(false))

type M = ViewMessage
type T = ViewThread<M> & { id: string; state: string; closed?: unknown; lineState?: string; updatedAt: string; ask?: string; needsAt?: string }
const NOW = Date.parse('2026-12-05T20:50:00.000Z')
/** The thread as the store reads it back after a restart: written as JSON, read through the normalizer. */
const restart = (t: object): T[] => normalizeThreads(JSON.parse(JSON.stringify({ version: 1, taskId: 'task-x', threads: [t] })), 'task-x').threads as unknown as T[]
const listed = (t: T) => listedForHim([t], NOW).length > 0
const apply = (t: T, a: ReturnType<typeof ackAnswersOn<M>>, at: string): T => {
  if (!a.ok) return t
  if (ackClosesCard(t, a)) return { ...t, messages: a.messages, closed: { how: 'acked', at, by: 'human' } }
  const base = { ...t, messages: a.messages, ...(a.entriesRead ? { entriesRead: a.entriesRead } : {}) }
  if (ackLeavesOwed(t, a)) { const { lineState: _l, ...rest } = base; return { ...rest, state: 'working', updatedAt: at } as T }
  return base
}

describe('M1: an update of the node\'s own that no answer holds stays unread until he reads it', () => {
  const FROST = 'Frost tonight: covered the seedlings and moved the pots in.'
  const own = (read?: string): T => ({
    id: 'th-m1aaaaaaaaa', state: 'answered', updatedAt: '2026-12-05T12:00:00.000Z',
    reply: FROST, replyAt: '2026-12-05T10:00:00.000Z',
    messages: [{ id: 'tm-m1a', at: '2026-12-05T09:00:00.000Z', text: 'what about the roses?', via: 'chat', ...(read ? { readAt: read } : {}), answer: { text: 'The roses are pruned.', at: '2026-12-05T11:00:00.000Z', part: true } }],
  } as T)
  it('reading a later answer leaves it unread, listed, its own entry on the card', () => {
    const t = own('2026-12-05T11:30:00.000Z')
    expect(summaryUnread(t)).toBe(true)
    expect(listed(t)).toBe(true)
    expect(cardView(t, new Set(), { reply: true }).entries?.map((e) => [e.kind, e.at])).toEqual([['description', '2026-12-05T10:00:00.000Z']])
    // His press of that answer, on a card that still drew it, reads the answer only.
    const u = own()
    const after = apply(u, ackAnswersOn(u, [{ id: 'tm-m1a', at: '2026-12-05T11:00:00.000Z' }], '2026-12-05T11:30:00.000Z'), '2026-12-05T11:30:00.000Z')
    expect(summaryUnread(after)).toBe(true)
    expect(after.closed).toBeUndefined()
  })
  it('read by its own Acknowledge, a whole-card press after it, or his reaction after it', () => {
    const t = own('2026-12-05T11:30:00.000Z')
    const a = ackAnswersOn(t, [{ id: 'description', at: '2026-12-05T10:00:00.000Z' }], '2026-12-05T12:30:00.000Z')
    // Its own Acknowledge: read, and nothing else is left, so the card closes as his Acknowledge.
    expect(a.ok && a.last).toBe(true)
    expect(ackClosesCard(t, a)).toBe(true)
    expect(summaryUnread({ ...t, ...(a.ok ? { entriesRead: a.entriesRead } : {}) })).toBe(false)
    expect(summaryUnread({ ...t, known: { by: 'human', at: '2026-12-05T12:30:00.000Z', through: 'tm-m1a' } } as T)).toBe(false)
    expect(summaryUnread({ ...t, reactedAt: '2026-12-05T12:30:00.000Z' } as T)).toBe(false)
  })
  it('the store keeps it as the earlier note when a part replaces it unread', () => {
    expect(replyEarlierOf(own('2026-12-05T11:30:00.000Z') as unknown as OrgThread, 'The fleece is on the beds now.')).toBe(FROST)
    expect(replyEarlierOf({ ...own('2026-12-05T11:30:00.000Z'), reactedAt: '2026-12-05T12:30:00.000Z' } as unknown as OrgThread, 'The fleece is on the beds now.')).toBeUndefined()
  })
})

describe('M2: the earlier note a write carried is read on its own when his card drew it apart', () => {
  const PAGE = 'The planting page is up on the shed door.'
  const NOTE = 'The old plan had the beds in two rows along the fence.'
  const carried = (over: Partial<T> = {}): T => ({
    id: 'th-m2aaaaaaaaa', state: 'answered', updatedAt: '2026-12-05T10:05:00.000Z', replyIs: 'reply',
    reply: `${PAGE}\n\n**Earlier on this card:** ${NOTE}`, replyAt: '2026-12-05T10:05:00.000Z', lineReplyAt: '2026-12-05T10:05:00.000Z',
    messages: [{ id: 'tm-m2a', at: '2026-12-05T10:00:00.000Z', text: 'where is the planting page?', via: 'chat', answer: { text: PAGE, at: '2026-12-05T10:05:20.000Z', part: true } }],
    ...over,
  } as T)
  it('a press drawn apart reads the answer and leaves the note unread and listed; its own Acknowledge reads it', () => {
    const t = carried()
    expect(earlierNoteUnread(t)).toBe(NOTE)
    const a = ackAnswersOn(t, [{ id: 'tm-m2a', at: '2026-12-05T10:05:20.000Z', apart: true }], '2026-12-05T11:00:00.000Z')
    expect(a.ok && a.last).toBe(false)
    expect(ackClosesCard(t, a)).toBe(false)
    const after = apply(t, a, '2026-12-05T11:00:00.000Z')
    expect(summaryUnread(after)).toBe(false)
    expect(earlierNoteUnread(after)).toBe(NOTE)
    expect(hasThreadNews(after)).toBe(true)
    expect(listed(after)).toBe(true)
    const own = ackAnswersOn(after, [{ id: 'earlier', at: '2026-12-05T10:05:00.000Z' }], '2026-12-05T11:01:00.000Z')
    expect(own.ok && own.last).toBe(true)
    const done = apply(after, own, '2026-12-05T11:01:00.000Z')
    expect(done.closed).toBeTruthy()
    expect(earlierNoteUnread({ ...after, entriesRead: { ...after.entriesRead, earlier: '2026-12-05T10:05:00.000Z' } })).toBeUndefined()
    // A stale earlier item (the summary changed since) is refused as changed.
    expect(ackAnswersOn(after, [{ id: 'earlier', at: '2026-12-05T09:00:00.000Z' }], '2026-12-05T11:01:00.000Z')).toMatchObject({ ok: false, code: 'thread_changed' })
  })
  it('an older client\'s press (no apart: it drew the note inside the summary) reads the note with the summary', () => {
    const t = carried()
    const a = ackAnswersOn(t, [{ id: 'tm-m2a', at: '2026-12-05T10:05:20.000Z' }], '2026-12-05T11:00:00.000Z')
    expect(ackClosesCard(t, a)).toBe(true)
    expect(earlierNoteUnread(apply(t, a, '2026-12-05T11:00:00.000Z'))).toBeUndefined()
  })
  it('his Acknowledge of the whole card reads it: the human known mark after the summary, and the held card\'s press names it', () => {
    const left = { ...carried(), entriesRead: { earlierLeft: '2026-12-05T10:05:00.000Z' }, messages: carried().messages.map((m) => ({ ...m, readAt: '2026-12-05T11:00:00.000Z' })) } as T
    expect(earlierNoteUnread(left)).toBe(NOTE)
    expect(earlierNoteUnread({ ...left, known: { by: 'human', at: '2026-12-05T11:10:00.000Z', through: 'tm-m2a' } } as T)).toBeUndefined()
    // An agent's known mark never reads it.
    expect(earlierNoteUnread({ ...left, known: { by: 'agent', at: '2026-12-05T11:10:00.000Z', through: 'tm-m2a' } } as T)).toBe(NOTE)
    const held = { ...left, messages: [{ id: 'tm-m2h', at: '2026-12-05T10:30:00.000Z', text: 'and the seeds?', via: 'chat', answer: { text: 'Looking for the seeds, back soon.', at: '2026-12-05T10:31:00.000Z', part: true, interim: true } }, ...left.messages] } as T
    expect(heldCardAck(held)).toContainEqual({ id: 'earlier', at: '2026-12-05T10:05:00.000Z' })
  })
  it('the read marks survive a restart (the store\'s normalizer keeps both keys)', () => {
    const t = { ...carried(), title: 'Beds', status: 'open', createdAt: '2026-12-05T10:00:00.000Z', entriesRead: { earlierLeft: '2026-12-05T10:05:00.000Z', earlier: '2026-12-05T10:05:00.000Z', bogus: 'x' } }
    const [back] = restart(t)
    expect(back!.entriesRead).toEqual({ earlierLeft: '2026-12-05T10:05:00.000Z', earlier: '2026-12-05T10:05:00.000Z' })
  })
})

describe('M3: holding words are history only by a result of the same request, and only on answered', () => {
  // He asked A (held), then B minutes later (answered); he read B; the node's line moved the state.
  const t0 = (X: string, bAt: string): T => ({
    id: 'th-m3aaaaaaaaa', state: X, updatedAt: '2026-12-05T12:00:00.000Z', lineState: '2026-12-05T12:00:00.000Z',
    reply: 'The gate is green.', replyAt: '2026-12-05T10:00:00.000Z', lineReplyAt: '2026-12-05T10:00:00.000Z', replyIs: 'reply',
    ...(X === 'needs' ? { ask: 'Oak or larch?', needsAt: '2026-12-05T12:00:00.000Z' } : {}),
    messages: [
      { id: 'tm-m3a', at: '2026-12-05T09:00:00.000Z', text: 'how tall should the fence be?', via: 'chat', answer: { text: 'Measuring the fence, back soon.', at: '2026-12-05T09:01:00.000Z', part: true, interim: true } },
      { id: 'tm-m3b', at: bAt, text: 'what colour should the gate be?', via: 'chat', readAt: '2026-12-05T11:00:00.000Z', answer: { text: 'The gate is green.', at: '2026-12-05T10:00:00.000Z', part: true } },
    ],
  } as T)
  for (const X of ['answered', 'pending', 'needs']) {
    it(`another question's answer and a line moving to ${X}: question A stays held and overdue`, () => {
      const t = t0(X, '2026-12-05T09:30:00.000Z')
      expect(holdReplaced(t, t.messages[0]!)).toBe(false)
      expect(heldOpen(t, t.messages[0]!)).toBe(true)
      expect(cardView(t, new Set(), { reply: true }).waiting.map((x) => x.messages[0]!.id)).toEqual(['tm-m3a'])
      if (X !== 'needs') expect(threadOverdue(t, NOW)?.holding).toBe(true)
    })
  }
  it('a result of the same request (his follow-up within two minutes), read, and a line saying answered after: history', () => {
    const t = t0('answered', '2026-12-05T09:01:30.000Z')
    expect(holdReplaced(t, t.messages[0]!)).toBe(true)
    expect(heldOpen(t, t.messages[0]!)).toBe(false)
    // Never on pending or needs, nor before he read the result.
    expect(holdReplaced(t0('pending', '2026-12-05T09:01:30.000Z'), t.messages[0]!)).toBe(false)
    expect(holdReplaced(t0('needs', '2026-12-05T09:01:30.000Z'), t.messages[0]!)).toBe(false)
    const unread = { ...t, messages: t.messages.map((m) => ({ ...m, readAt: undefined })) } as T
    expect(holdReplaced(unread, t.messages[0]!)).toBe(false)
  })
  it('after a restart (a JSON round trip through the normalizer) the same', () => {
    for (const [X, bAt, want] of [['answered', '2026-12-05T09:30:00.000Z', true], ['answered', '2026-12-05T09:01:30.000Z', false], ['pending', '2026-12-05T09:01:30.000Z', true]] as const) {
      const t = t0(X, bAt)
      const [back] = restart({ ...t, createdAt: t.messages[0]!.at, title: 'Fence', status: 'open' })
      expect(heldOpen(back!, back!.messages[0]!), `${X} ${bAt}`).toBe(want)
    }
  })
  it('a merge that brings another thread\'s held question in: held, whatever this thread\'s result is', () => {
    const t = t0('answered', '2026-12-05T09:01:30.000Z')
    const moved = { id: 'tm-m3c', at: '2026-12-05T08:00:00.000Z', text: 'when does the timber come?', via: 'chat', answer: { text: 'Asking the yard, back soon.', at: '2026-12-05T08:01:00.000Z', part: true, interim: true } } as M
    const merged = { ...t, messages: [moved, ...t.messages] } as T
    expect(heldOpen(merged, moved)).toBe(true)
    expect(heldOpen(merged, merged.messages[1]!)).toBe(false)
  })
})

describe('M4: a stale press never closes a card holding a question of his with no answer', () => {
  const t = (withC: boolean): T => ({
    id: 'th-m4aaaaaaaaa', state: 'answered', updatedAt: '2026-12-05T12:00:00.000Z', replyIs: 'reply',
    reply: 'The gate is green.', replyAt: '2026-12-05T10:00:00.000Z', lineReplyAt: '2026-12-05T10:00:00.000Z',
    messages: [
      { id: 'tm-m4b', at: '2026-12-05T09:30:00.000Z', text: 'what colour should the gate be?', via: 'chat', readAt: '2026-12-05T10:30:00.000Z', answer: { text: 'The gate is green.', at: '2026-12-05T10:00:00.000Z', part: true } },
      ...(withC ? [{ id: 'tm-m4c', at: '2026-12-05T11:00:00.000Z', text: 'and how tall is the fence?', via: 'card' }] : []),
    ],
  } as T)
  it('refused with question C open; closes without it', () => {
    const stale = [{ id: 'tm-m4b', at: '2026-12-05T10:00:00.000Z' }]
    const a = ackAnswersOn(t(true), stale, '2026-12-05T12:30:00.000Z')
    expect(a.ok).toBe(false)
    expect(ackClosesCard(t(true), a)).toBe(false)
    expect(ackAnswersOn(t(true), [{ id: 'description', at: '2026-12-05T10:00:00.000Z' }], '2026-12-05T12:30:00.000Z').ok).toBe(false)
    const b = ackAnswersOn(t(false), stale, '2026-12-05T12:30:00.000Z')
    expect(ackClosesCard(t(false), b)).toBe(true)
  })
})

describe('M5: the summary is an answer only of an answer written about when it was', () => {
  it('an older answer he read with the same words, or that holds them, never reads a newer summary', () => {
    const p2: T = {
      id: 'th-m5aaaaaaaaa', state: 'answered', updatedAt: '2026-12-05T12:00:00.000Z', replyIs: 'reply',
      reply: 'Done.', replyAt: '2026-12-05T12:00:00.000Z', lineReplyAt: '2026-12-05T12:00:00.000Z',
      messages: [
        { id: 'tm-m5a', at: '2026-12-05T09:00:00.000Z', text: 'water the beds', via: 'chat', readAt: '2026-12-05T10:00:00.000Z', answer: { text: 'Watered all six beds. Done.', at: '2026-12-05T09:30:00.000Z', part: true } },
        { id: 'tm-m5b', at: '2026-12-05T11:00:00.000Z', text: 'now lock the shed', via: 'chat' },
      ],
    } as T
    expect(summaryHost(p2, exchangesOf(p2), new Set(), true)).toBeUndefined()
    expect(summaryUnread(p2)).toBe(true)
    expect(listed(p2)).toBe(true)
    const p2b = { ...p2, replyIs: undefined, reply: 'Yes.', messages: [{ ...p2.messages[0]!, answer: { text: 'Yes.', at: '2026-12-05T09:30:00.000Z', part: true } }, p2.messages[1]!] } as T
    expect(summaryUnread(p2b)).toBe(true)
    expect(listed(p2b)).toBe(true)
    // The same answer written with the summary (a part, the same second) is its host.
    const same = { ...p2b, messages: [{ ...p2b.messages[0]!, readAt: '2026-12-05T12:30:00.000Z', answer: { text: 'Yes.', at: '2026-12-05T12:00:20.000Z', part: true } }] } as T
    expect(summaryHost(same, exchangesOf(same), new Set(), true)?.messages[0]?.id).toBe('tm-m5a')
    expect(summaryUnread(same)).toBe(false)
  })
})

describe('F1: a label the node quoted in its own words is no note when the thread keeps another beside it', () => {
  it('drawnSummary keeps the whole summary as its words', () => {
    const quoted = 'Here is how the card reads:\n\n**Earlier on this card:** that label marks a kept result.\n\nAnd then more words of mine after it.'
    const t = { reply: quoted, replyEarlier: 'The first plan put the beds along the fence.', replyKey: replyKeyOf(quoted) }
    const d = drawnSummary(t)
    expect(d.reply).toBe(quoted)
    expect(d.replyEarlier).toBe('The first plan put the beds along the fence.')
    // The note the writers carried (the kept note is the inline one) is still split off.
    const note = 'The first plan put the beds along the fence.'
    const carried = `The beds are by the shed.\n\n**Earlier on this card:** ${note}`
    expect(drawnSummary({ reply: carried, replyEarlier: note, replyKey: replyKeyOf(carried) }).reply).toBe('The beds are by the shed.')
  })
})
