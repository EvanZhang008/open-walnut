/**
 * One reply is one thing on a card: drawn once, read once, and a card he read whole leaves for good
 * (2026-12-05, the user on his phone, of a lead's card in For your information after he acknowledged everything:
 * "it has no action left, why does it still ask me? I acknowledged it many times"; of another: "why is
 * this duplicated? the same thing in two places"). With the reply as the card, one reply is stored
 * twice: as the answer under his messages and as the thread's summary.
 *
 *   1. drawn once: a summary whose words are an answer there (any exchange, not only the newest:
 *      answers are not filed in the order of his messages) names that answer (summaryHost), never an
 *      entry of its own;
 *   2. read once: when he read that answer he read the summary;
 *   3. nothing left means it leaves: a press that leaves nothing for him on an answered card closes it,
 *      also when it names only what he read already (a client that still drew it);
 *   4. no news, no return: a line that only repeats a state never lists the card again, nor moves it;
 *   5. holding words the node followed with its result, and then said answered after he read that
 *      result, are history (never kept owed); before that, review round 3's M3 holds;
 *   6. a check at the status-line door on a card he read whole (card full) reads nothing.
 * The invariant, over generated shapes: a card listed for him (not waiting on his decision, not an
 * overdue reminder) has something he can acknowledge, and after he acknowledged all of it, it is not
 * listed again. Invented orchard data; the reported shape pinned with invented words.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { cardView, changedForHimAt, choiceLeftUnread, exchangesOf, hasThreadNews, heldOpen, listedForHim, setChoiceReadsRead, summaryUnread, threadOverdue, type ViewMessage, type ViewThread } from '../../../src/core/org/thread-view.js'
import { descriptionOf, drawnSummary, replyKeyOf, summaryHost } from '../../../src/core/org/thread-reply-view.js'
import { ackAnswersOn, ackClosesCard, ackLeavesOwed, type AckSeen } from '../../../src/core/org/thread-answer-ack.js'
import { unreadReplyOf } from '../../../src/core/org/thread-answer-facts.js'
import { putsInSight } from '../../../src/core/org/card-full.js'
import { setReplyIsCard } from '../../../src/core/org/reply-is-card-switch.js'
import { setReplyTag } from '../../../src/core/org/reply-card-switch.js'
import { setOneMatter } from '../../../src/core/org/one-matter-switch.js'
import type { OrgThread } from '../../../src/core/org/threads-model.js'

// threads_reply_is_card in force: it, and the card lines and one matter it needs.
const inForce = (on: boolean) => { setReplyIsCard(on); setReplyTag(on); setOneMatter(on) }
beforeEach(() => inForce(true))
afterEach(() => inForce(false))

type M = ViewMessage
type T = ViewThread<M> & { id: string; state: string; closed?: unknown; lineState?: string; updatedAt: string; createdAt?: string }
const PAGE = 'The planting page is up on the shed door. It lists every bed of the season with who looks after it.'
const HOW = 'Longer words about how the page was made, which pens and which board. '.repeat(12).trim()
const HOLD = 'Still looking: I will come back with the planting page shortly, once the beds are counted.'

/** The reported shape (invented words): two messages held, two answered by the summary's words, one answered earlier. */
function reported(lineState: string): T {
  return {
    id: 'th-aaaaaaaaaaaa', state: 'answered', createdAt: '2026-12-04T23:31:07.953Z', updatedAt: lineState,
    reply: PAGE, replyAt: '2026-12-05T00:01:42.879Z', lineReplyAt: '2026-12-05T00:01:42.879Z', replyIs: 'reply', lineState,
    messages: [
      { id: 'tm-111111111111', at: '2026-12-04T23:31:07.953Z', text: 'make the planting page', via: 'chat', readAt: '2026-12-04T23:31:25.874Z', answer: { text: HOLD, at: '2026-12-04T23:31:25.874Z', part: true, interim: true } },
      { id: 'tm-222222222222', at: '2026-12-04T23:31:10.792Z', text: 'for this season', via: 'chat', readAt: '2026-12-04T23:31:25.874Z', answer: { text: HOLD, at: '2026-12-04T23:31:25.874Z', part: true, interim: true } },
      { id: 'tm-333333333333', at: '2026-12-04T23:31:55.782Z', text: 'and list every bed with who looks after it please', via: 'chat', answer: { text: PAGE, at: '2026-12-05T00:01:42.855Z', part: true } },
      { id: 'tm-444444444444', at: '2026-12-04T23:31:57.506Z', text: 'thanks', via: 'chat', answer: { text: PAGE, at: '2026-12-05T00:01:42.855Z', part: true } },
      { id: 'tm-555555555555', at: '2026-12-04T23:34:13.856Z', text: 'how did you make it, with what and where is it', via: 'chat', answer: { text: HOW, at: '2026-12-04T23:46:47.725Z', part: true } },
    ],
  } as T
}
const NOW = Date.parse('2026-12-05T20:50:00.000Z')
const listed = (t: T, now = NOW) => listedForHim([t], now).length > 0
const apply = (t: T, a: ReturnType<typeof ackAnswersOn<M>>, at: string): T => {
  if (!a.ok) return t
  if (ackClosesCard(t, a)) return { ...t, messages: a.messages, closed: { how: 'acked', at, by: 'human' } }
  if (ackLeavesOwed(t, a)) { const { lineState: _l, ...rest } = t; return { ...rest, messages: a.messages, ...(a.entriesRead ? { entriesRead: a.entriesRead } : {}), state: 'working', updatedAt: at } as T }
  return { ...t, messages: a.messages, ...(a.entriesRead ? { entriesRead: a.entriesRead } : {}) }
}

describe('the reported card: acknowledged everything, and it stayed in For your information', () => {
  it('the summary is the answer of the second exchange: drawn once, read once', () => {
    const t = reported('2026-12-05T20:35:10.000Z')
    const card = cardView(t, new Set(), { reply: true })
    expect(card.entries?.map((e) => e.kind)).toEqual(['exchange', 'exchange'])
    expect(card.summary.exchange?.messages[0]?.id).toBe('tm-333333333333')
    expect(summaryHost(t, exchangesOf(t))?.messages[0]?.id).toBe('tm-333333333333')
    expect(summaryUnread(t)).toBe(true)
    // He reads that answer: the summary is read with it.
    const one = ackAnswersOn(t, [{ id: 'tm-444444444444', at: '2026-12-05T00:01:42.855Z' }], '2026-12-05T20:36:55.553Z')
    expect(summaryUnread(apply(t, one, '2026-12-05T20:36:55.553Z'))).toBe(false)
  })

  it('his presses, then the node\'s line saying answered again: never listed again, and a press after it closes the card', () => {
    let t = reported('2026-12-05T20:35:10.000Z')
    t = apply(t, ackAnswersOn(t, [{ id: 'tm-333333333333', at: '2026-12-05T00:01:42.855Z' }], '2026-12-05T20:36:55.553Z'), '2026-12-05T20:36:55.553Z')
    const second = ackAnswersOn(t, [{ id: 'tm-555555555555', at: '2026-12-04T23:46:47.725Z' }], '2026-12-05T20:36:57.261Z')
    // The answer came after the question on holding words: nobody waits (thread-status5.ts unansweredOf), so this press is the last and closes the card.
    expect(second.ok && second.last).toBe(true)
    expect(ackClosesCard(t, second)).toBe(true)
    // As cards of before were left: put back to work by that press.
    t = { ...apply(t, second, '2026-12-05T20:36:57.261Z'), state: 'working', closed: undefined }
    // Back at work: listed only as the reminder of the held question (its overdue line), with nothing to acknowledge.
    expect(cardView(t, new Set(), { reply: true }).entries).toEqual([])
    expect(threadOverdue(t, NOW)?.holding).toBe(true)
    // The node's status line says answered again, with no new words: its result stands, the holding words are history.
    t = { ...t, state: 'answered', lineState: '2026-12-05T20:38:33.526Z', updatedAt: '2026-12-05T20:38:33.526Z' }
    expect(heldOpen(t, t.messages[0]!)).toBe(false)
    expect(cardView(t, new Set(), { reply: true }).waiting).toEqual([])
    expect(hasThreadNews(t)).toBe(false)
    expect(listed(t)).toBe(false)
    // A press of what he read already (a client that still drew it) closes it as his Acknowledge.
    const stale = ackAnswersOn(t, [{ id: 'tm-444444444444', at: '2026-12-05T00:01:42.855Z' }], '2026-12-05T20:36:59.471Z')
    expect(stale.ok && stale.last).toBe(true)
    expect(ackClosesCard(t, stale)).toBe(true)
    const desc = ackAnswersOn(t, [{ id: 'description', at: '2026-12-05T00:01:42.879Z' }], '2026-12-05T20:37:10.000Z')
    expect(desc.ok && ackClosesCard(t, desc)).toBe(true)
  })

  it('a press of what he read already never closes a card at work, nor one with something left', () => {
    const t = reported('2026-12-05T20:35:10.000Z')
    const working = { ...t, state: 'working', messages: t.messages.map((m) => ({ ...m, readAt: '2026-12-05T20:36:59.471Z' })) } as T
    expect(ackAnswersOn(working, [{ id: 'tm-444444444444', at: '2026-12-05T00:01:42.855Z' }], '2026-12-05T20:40:00.000Z')).toMatchObject({ ok: false, code: 'already_read' })
    const left = { ...t, messages: t.messages.map((m, i) => (i === 2 || i === 3 ? { ...m, readAt: '2026-12-05T20:36:59.471Z' } : m)) } as T
    expect(ackAnswersOn(left, [{ id: 'tm-444444444444', at: '2026-12-05T00:01:42.855Z' }], '2026-12-05T20:40:00.000Z')).toMatchObject({ ok: false, code: 'already_read' })
  })
})

describe('a summary that is an answer plus the earlier note a write carried into it is that answer', () => {
  const NOTE = 'The old plan had the beds in two rows along the fence.'
  const carried = (read?: string): T => ({
    id: 'th-cccccccccccc', state: 'answered', updatedAt: '2026-12-05T10:05:00.000Z', replyIs: 'reply',
    reply: `${PAGE}\n\n**Earlier on this card:** ${NOTE}`, replyAt: '2026-12-05T10:05:00.000Z', lineReplyAt: '2026-12-05T10:05:00.000Z',
    messages: [{ id: 'tm-c1', at: '2026-12-05T10:00:00.000Z', text: 'where is the planting page?', via: 'chat', ...(read ? { readAt: read } : {}), answer: { text: PAGE, at: '2026-12-05T10:06:00.000Z', part: true } }],
  } as T)
  it('every compare reads the summary without the note: drawn once, the note riding on that answer\'s entry', () => {
    const t = carried()
    expect(summaryHost(t, exchangesOf(t))?.messages[0]?.id).toBe('tm-c1')
    const entries = cardView(t, new Set(), { reply: true }).entries ?? []
    expect(entries.map((e) => e.kind)).toEqual(['exchange'])
    // The note is the only copy of the earlier result: it is not lost, it goes with the entry he acknowledges.
    expect(entries[0]!.earlier).toBe(NOTE)
    // The answer written a moment after the summary is still that summary: the card's summary keeps its note (it read as the bare answer and dropped it).
    const card = cardView(t, new Set(), { reply: true })
    expect(card.summary.exchange?.messages[0]?.id).toBe('tm-c1')
    expect(card.summary.text).toContain(NOTE)
  })
  it('a client is sent the summary without the note, the note in its own field; a whole kept beside stays beside; a note alone is sent as stored', () => {
    const t = { ...carried(), replyWhole: `${PAGE} ${HOW}` } as T & { replyWhole: string; replyKey?: string }
    t.replyKey = replyKeyOf(t.reply)
    const d = drawnSummary(t)
    expect(d.reply).toBe(PAGE)
    expect(d.replyEarlier).toBe(NOTE)
    expect(d.replyKey).toBe(replyKeyOf(PAGE))
    expect(descriptionOf(d)).toBe(`${PAGE} ${HOW}`)
    // The same card read from what the client got: drawn once, the note still on it.
    const plain = drawnSummary(carried())
    expect(summaryHost(plain, exchangesOf(plain))?.messages[0]?.id).toBe('tm-c1')
    expect(cardView(plain, new Set(), { reply: true }).entries?.[0]?.earlier).toBe(NOTE)
    // The card without the reply option draws the note inside the summary, as stored, from either form.
    expect(cardView(plain, new Set()).summary.text).toBe(carried().reply)
    expect(cardView(carried(), new Set()).summary.text).toBe(carried().reply)
    // A whole written beside another reply is not sent as if beside this one.
    expect(drawnSummary({ ...t, replyKey: 'ffffffff' })).not.toHaveProperty('replyWhole')
    // Nothing above the head: no summary words to send apart from it, so as stored.
    const alone = { ...carried(), reply: `**Earlier on this card:** ${NOTE}` }
    expect(drawnSummary(alone)).toBe(alone)
    expect(drawnSummary({ ...carried(), reply: PAGE })).toMatchObject({ reply: PAGE })
  })

  it('read once: when he read that answer, the summary with its note is read and the card leaves', () => {
    const t = carried('2026-12-05T10:07:00.000Z')
    expect(summaryUnread(t)).toBe(false)
    expect(cardView(t, new Set(), { reply: true }).entries).toEqual([])
    expect(listed(t)).toBe(false)
  })
})

describe('holding words stay owed until the node, after he read its result, says it is answered (M3 kept)', () => {
  const held = (over: Partial<T> = {}): T => ({
    id: 'th-bbbbbbbbbbbb', state: 'answered', updatedAt: '2026-12-03T09:10:00.000Z',
    messages: [
      { id: 'tm-b1', at: '2026-12-03T09:01:00.000Z', text: 'how tall should the fence be?', via: 'chat', answer: { text: 'Looking into the fence height.', at: '2026-12-03T09:02:00.000Z', part: true, interim: true } },
      { id: 'tm-b2', at: '2026-12-03T09:05:00.000Z', text: 'what colour should the gate be?', via: 'chat', answer: { text: 'Paint the gate green.', at: '2026-12-03T09:10:00.000Z', part: true } },
    ],
    ...over,
  } as T)
  it('a later answer to another question replaces nothing by itself', () => {
    expect(heldOpen(held(), held().messages[0]!)).toBe(true)
    expect(heldOpen(held({ lineState: '2026-12-03T09:10:00.000Z' }), held().messages[0]!)).toBe(true)
  })
  it('he read the answer of his follow-up of the same request, and the node\'s line said answered after: history', () => {
    // His second message came within two minutes of the first: one request (thread-answer-facts.ts SAME_REQUEST_MS).
    const t = held({ lineState: '2026-12-03T10:00:00.000Z', messages: held().messages.map((m, i) => (i === 1 ? { ...m, at: '2026-12-03T09:02:30.000Z', readAt: '2026-12-03T09:30:00.000Z' } : m)) })
    expect(heldOpen(t, t.messages[0]!)).toBe(false)
    // While the node is at work it never is.
    expect(heldOpen({ ...t, state: 'working' }, t.messages[0]!)).toBe(true)
    // Another question minutes later is no result of it (review round 1 of 2026-12-06, M3).
    const other = held({ lineState: '2026-12-03T10:00:00.000Z', messages: held().messages.map((m, i) => (i === 1 ? { ...m, readAt: '2026-12-03T09:30:00.000Z' } : m)) })
    expect(heldOpen(other, other.messages[0]!)).toBe(true)
  })
})

describe('no news, no return; and no check on a card he read whole', () => {
  it('a line that only repeats a state neither lists the card nor moves its place', () => {
    const t = reported('2026-12-05T20:35:10.000Z')
    const read = { ...t, messages: t.messages.map((m) => ({ ...m, readAt: '2026-12-05T20:36:59.471Z' })) } as T
    const again = { ...read, lineState: '2026-12-05T20:42:35.000Z', updatedAt: '2026-12-05T20:42:35.000Z' }
    expect(listed(again)).toBe(false)
    expect(changedForHimAt(again)).toBe(changedForHimAt(read))
  })
  it('card full reads a card a line put in his sight only while it holds something unread for him', () => {
    const t = reported('2026-12-05T20:35:10.000Z')
    const read = { ...t, messages: t.messages.map((m) => ({ ...m, readAt: '2026-12-05T20:36:59.471Z' })) } as unknown as OrgThread
    const before = { ...read, state: 'working' } as OrgThread
    expect(putsInSight(before, read)).toBe(false)
    expect(putsInSight(before, { ...read, reply: 'New words about the beds.', replyAt: '2026-12-05T20:45:00.000Z' } as OrgThread)).toBe(true)
  })
})

// --- The invariant over generated shapes ---

/** A small seeded generator (mulberry32): the same shapes every run. */
function rng(seed: number): () => number {
  let a = seed >>> 0
  return () => { a = (a + 0x6d2b79f5) >>> 0; let x = a; x = Math.imul(x ^ (x >>> 15), x | 1); x ^= x + Math.imul(x ^ (x >>> 7), x | 61); return ((x ^ (x >>> 14)) >>> 0) / 4294967296 }
}
const WORDS = ['The beds are dug.', 'The hose reaches the far row now.', 'Twelve posts are set.', 'Looking at the soil first.', 'The shed roof is sound.']

function shape(r: () => number, n: number): T {
  const t0 = Date.parse('2026-12-04T10:00:00.000Z')
  const iso = (min: number) => new Date(t0 + min * 60_000).toISOString()
  const pick = <X,>(xs: readonly X[]): X => xs[Math.floor(r() * xs.length)]!
  const count = 1 + Math.floor(r() * 4)
  const messages: M[] = []
  let prev: M['answer'] | undefined
  for (let i = 0; i < count; i++) {
    const at = iso(i * 5)
    const kind = pick(['none', 'real', 'real', 'hold', 'same'] as const)
    // Answers come at shuffled times: not in the order of his messages.
    const answerAt = iso(30 + Math.floor(r() * 60))
    const answer = kind === 'none' ? undefined : kind === 'same' && prev ? prev : { text: kind === 'hold' ? `${pick(WORDS)} Still on it.` : `${pick(WORDS)} (${i})`, at: answerAt, part: true, ...(kind === 'hold' ? { interim: true } : {}) }
    if (answer) prev = answer
    const read = r() < 0.4 && answer ? { readAt: iso(120 + Math.floor(r() * 30)) } : {}
    messages.push({ id: `tm-${n}-${i}`, at, text: i % 3 === 2 ? 'thanks' : `question ${i}`, via: 'chat', ...(answer ? { answer } : {}), ...read } as M)
  }
  const answers = messages.map((m) => m.answer).filter((a): a is NonNullable<M['answer']> => !!a)
  const summary = pick(['none', 'same', 'part', 'other'] as const)
  const host = answers.length ? pick(answers) : undefined
  const reply = summary === 'none' ? undefined : summary === 'same' && host ? host.text : summary === 'part' && host ? host.text.slice(0, Math.max(4, Math.floor(host.text.length / 2))) : 'A summary in words of its own.'
  const state = pick(['answered', 'answered', 'pending', 'needs', 'working'] as const)
  return {
    id: `th-${n}`, state, updatedAt: iso(100), createdAt: iso(0), messages,
    ...(reply ? { reply, replyAt: iso(40 + Math.floor(r() * 80)), replyIs: pick(['reply', undefined]) } : {}),
    ...(r() < 0.5 ? { lineState: iso(100 + Math.floor(r() * 80)) } : {}),
  } as T
}

/** What a card lets him acknowledge: each entry, and holding words with words for him he has not read. */
function everything(t: T): AckSeen[] {
  const card = cardView(t, new Set(), { reply: true })
  const seen: AckSeen[] = (card.entries ?? []).flatMap((e): AckSeen[] => [e.kind === 'exchange' ? { id: e.ackId!, at: e.at } : { id: e.kind, at: e.at }, ...(e.previous ? [{ id: 'description', at: e.previous.at }] : [])])
  for (const x of card.waiting) if (unreadReplyOf(x)) seen.push({ id: x.messages[x.messages.length - 1]!.id, at: x.answer!.at })
  return seen
}

describe('the invariant, over generated shapes (answers in and out of order, summary same, part or other, holding words, read marks, line states)', () => {
  const r = rng(20261205)
  const cases = Array.from({ length: 600 }, (_, n) => shape(r, n))
  const now = Date.parse('2026-12-04T13:05:00.000Z')
  it('the summary is never drawn beside the answer it is', () => {
    for (const t of cases) {
      const entries = cardView(t, new Set(), { reply: true }).entries ?? []
      if (summaryHost(t, exchangesOf(t), new Set(), true)) expect(entries.filter((e) => e.kind === 'description'), t.id).toEqual([])
    }
  })
  it('listed for him (no decision, no overdue reminder) means something to acknowledge; after all of it, never listed again', () => {
    let judged = 0
    for (const t of cases) {
      if (!listed(t, now) || t.state === 'needs' || t.state === 'working') continue
      judged++
      const seen = everything(t)
      expect(seen.length, `${t.id}: listed with nothing to acknowledge`).toBeGreaterThan(0)
      const a = ackAnswersOn(t, seen, '2026-12-04T13:00:00.000Z')
      expect(a.ok, t.id).toBe(true)
      const after = apply(t, a, '2026-12-04T13:00:00.000Z')
      // Listed again only as the reminder of a question of his still on holding words (M3: back at work, owed).
      const owed = after.state === 'working' && after.messages.some((m) => heldOpen(after, m))
      if (!owed) expect(listed(after, now), `${t.id}: listed again after he acknowledged everything`).toBe(false)
      else expect(cardView(after, new Set(), { reply: true }).entries ?? [], t.id).toEqual([])
    }
    expect(judged).toBeGreaterThan(50)
  })
  it('with threads_choice_reads_box: a card listed for a box his choice left unread has it to acknowledge; after all of it, never listed again', () => {
    setChoiceReadsRead(() => true)
    try {
      let judged = 0
      for (const base of cases) {
        // His choice on the decision the card asked, after everything on it: the node works on it now.
        const t = { ...base, state: 'pending', messages: [...base.messages, { id: `tm-${base.id}-c`, at: '2026-12-04T12:59:00.000Z', text: 'the far row', via: 'follow-up', chose: true, notLive: true, readsNothing: true } as M] } as T
        if (!choiceLeftUnread(t)) continue
        judged++
        expect(listed(t, now), `${t.id}: a box his choice left unread, not listed`).toBe(true)
        const seen = everything(t)
        expect(seen.length, `${t.id}: listed with nothing to acknowledge`).toBeGreaterThan(0)
        const a = ackAnswersOn(t, seen, '2026-12-04T13:00:00.000Z')
        expect(a.ok, t.id).toBe(true)
        const after = apply(t, a, '2026-12-04T13:00:00.000Z')
        expect(choiceLeftUnread(after), `${t.id}: a box left after he acknowledged everything`).toBe(false)
        if (after.state === 'pending') expect(listed(after, now), `${t.id}: listed again after he acknowledged everything`).toBe(false)
      }
      expect(judged).toBeGreaterThan(50)
    } finally {
      setChoiceReadsRead(() => false)
    }
  })
})
