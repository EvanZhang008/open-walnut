/**
 * One reply is one thing, review rounds 1 and 2 of 2026-12-06: nothing he never read turns read, or folds away.
 *
 *  - M1: an update of the node's own words that no answer holds is read only by him (its own
 *    Acknowledge, a whole-card press or his reaction after it), never by reading a later answer; the
 *    store keeps it as the earlier note while it is unread (reply-earlier.ts).
 *  - M2 (round 2): the earlier note a write carried into the summary has no read state of its own: it
 *    is read exactly when that summary is, through every door (the pure ack, the store's writer, the
 *    PATCH route in tests/e2e/thread-summary-one-thing.test.ts), and a write of the same words keeps
 *    it and the summary's time (F7).
 *  - M3: holding words are history only by a result of the same request (thread-answer-facts.ts
 *    holdReplaced, two minutes: a known trade, see F1 below); a pending or needs line never replaces them.
 *  - M4: a stale press never closes a card that holds a question of his with no answer.
 *  - M5: the summary is an answer only of an answer written within a minute of it (summaryHost).
 *  - F1: a label the node quoted in its own words is no note when the thread keeps another beside it.
 * Invented data only.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { cardView, exchangesOf, hasThreadNews, heldOpen, holdReplaced, listedForHim, summaryUnread, threadOverdue, type ViewMessage, type ViewThread } from '../../../src/core/org/thread-view.js'
import { carriedNote, drawnSummary, flat, replyKeyOf, summaryHost } from '../../../src/core/org/thread-reply-view.js'
import { ackAnswersOn, ackClosesCard, ackLeavesOwed, ackSeenOf, parseAckAnswers } from '../../../src/core/org/thread-answer-ack.js'
import { replyEarlierOf } from '../../../src/core/org/reply-earlier.js'
import { emptyThreads, fileMessage, normalizeThreads, setAnswers, updateThread } from '../../../src/core/org/threads-model.js'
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

describe('M2: the earlier note a write carried is read exactly when its summary is, through the store too', () => {
  const at = (h: number, m = 0) => new Date(Date.UTC(2026, 11, 5, h, m)).toISOString()
  const BY = 'task:lead-1' as const
  const FROST = 'Frost tonight: covered the seedlings and moved the pots in.'
  const P2 = 'The fleece is on the beds now and pegged down along both edges.'
  const th = (f: { threads: OrgThread[] }) => f.threads[0]! as unknown as T & OrgThread
  const holds = (t: OrgThread, words: string) => flat(`${t.reply ?? ''} ${t.replyEarlier ?? ''}`).includes(flat(words))
  // His question answered and read; the node's own update (a turn he did not start), unread; a part replaces it unread.
  const start = () => {
    let f = fileMessage(emptyThreads('lead-1'), { text: 'how are the seedlings?', via: 'chat', at: at(9) }).file
    const id = f.threads[0]!.id
    f = setAnswers(f, new Map([[f.threads[0]!.messages[0]!.id, { text: 'The seedlings are up.', at: at(9, 1) }]])).file
    f = updateThread(f, id, { title: 'Seedlings', state: 'answered', reply: 'The seedlings are up.' }, BY, at(9, 1)).file
    f = updateThread(f, id, { known: 'all' }, 'human', at(9, 2)).file
    f = updateThread(f, id, { state: 'answered', reply: FROST }, BY, at(10)).file
    f = updateThread(f, id, { state: 'answered', reply: P2, reply_is: 'reply' }, BY, at(11), undefined, { line: true }).file
    return { f, id }
  }
  it('the store keeps the replaced update as the note; the summary unread, the card listed for it as on main', () => {
    const { f } = start()
    const t = th(f)
    expect(holds(t, FROST)).toBe(true)
    expect(summaryUnread(t)).toBe(true)
    expect(hasThreadNews(t)).toBe(true)
    expect(cardView(t, new Set(), { reply: true }).entries?.map((e) => e.kind)).toEqual(['description'])
  })
  it('his press on the summary\'s box, as the store takes it (the parser, ackSeenOf, the writer): both read, and the card with nothing else closes', () => {
    const { f, id } = start()
    const t = th(f)
    const item = parseAckAnswers([{ id: 'description', at: t.replyAt }])!
    const seen = ackSeenOf({ ack_answers: item })!
    const a = ackAnswersOn(t, seen, at(11, 30))
    expect(ackClosesCard(t, a)).toBe(true)
    const after = th(updateThread(f, id, { ack_answers: item }, 'human', at(11, 30)).file)
    expect(summaryUnread(after)).toBe(false)
    expect(hasThreadNews(after)).toBe(false)
    expect(listed(after)).toBe(false)
    // The note has no item of its own: the parser refuses one.
    expect(parseAckAnswers([{ id: 'earlier', at: t.replyAt }])).toBeNull()
    // Any other key once written is dropped on the next read (an older build of this change).
    const [back] = restart({ ...after, entriesRead: { description: t.replyAt, earlier: t.replyAt, earlierLeft: t.replyAt } })
    expect(back!.entriesRead).toEqual({ description: t.replyAt })
  })
  it('F7: the same words written again by a thread_update over the summary that carries the note keep the note and the summary\'s time', () => {
    const { f, id } = start()
    const t = th(f)
    const again = th(updateThread(f, id, { state: 'answered', reply: P2 }, BY, at(12)).file)
    expect(holds(again, FROST)).toBe(true)
    expect(again.replyAt).toBe(t.replyAt)
    expect(again.reply).toBe(t.reply)
    // He read it: the same words again leave it read, the card unlisted.
    const read = updateThread(f, id, { ack_answers: [{ id: 'description', at: t.replyAt! }] }, 'human', at(11, 30)).file
    const reopened = updateThread({ ...read, threads: read.threads.map((x) => ({ ...x, closed: undefined })) }, id, { state: 'answered', reply: P2 }, BY, at(12)).file
    expect(summaryUnread(th(reopened))).toBe(false)
    expect(th(reopened).replyAt).toBe(t.replyAt)
    // A part with the same words too.
    expect(th(updateThread(f, id, { state: 'answered', reply: P2, reply_is: 'reply' }, BY, at(12), undefined, { line: true }).file).replyAt).toBe(t.replyAt)
    // New words do replace it.
    expect(th(updateThread(f, id, { state: 'answered', reply: 'The fleece came off this morning.' }, BY, at(12)).file).replyAt).toBe(at(12))
    expect(carriedNote(again).head).toBe(P2)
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
  it('a known trade of the two minutes: two different asks 90 s apart read as one request (he types fast); 3 minutes apart, A stays held', () => {
    // Kept on purpose (review round 2 of 2026-12-06, F1): on his data the only held messages with
    // another message within two minutes are one request; a rule by meaning would replace this.
    expect(heldOpen(t0('answered', '2026-12-05T09:01:30.000Z'), t0('answered', '2026-12-05T09:01:30.000Z').messages[0]!)).toBe(false)
    expect(heldOpen(t0('answered', '2026-12-05T09:03:00.000Z'), t0('answered', '2026-12-05T09:03:00.000Z').messages[0]!)).toBe(true)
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
