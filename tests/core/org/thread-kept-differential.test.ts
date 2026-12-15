/**
 * The readings kept per thread object across reads (thread-kept.ts: thread-view.ts exchangesOf,
 * thread-answer-replaced.ts answerReplacedInRequests) give what a fresh reading gives, read after
 * read, whatever changes between reads.
 *
 * 2026-12-14, Main's Threads read on his data: 253 of 257 exchangesOf asks a read worked the thread
 * out again (unreadReplies handed it a new object each time) and 860 asks a read judged the same
 * corrected answers again, about 40 ms of a 120 ms read, on threads that had not changed; and the
 * summary's host (thread-view.ts cardHost, the route's `reply_of`) was worked out for every thread
 * on every read, 5 ms more.
 *
 *   1. A seeded random run: threads replaced by new objects (a message, an answer or holding words, his read, his
 *      Acknowledge, a close, a join waiting on its check), every switch handed in to the files these
 *      readings read flipped, the clock moved; every read compared with the same read worked out fresh.
 *   2. Each input the kept reading depends on: a change of it works the reading out again; a change
 *      of anything else does not; a thread not handed out read only (a write's copy) is never kept.
 *
 * What's real: thread-view.ts, thread-answer-replaced.ts, thread-answer-facts.ts, reads-nothing.ts.
 * Nothing is mocked; the threads are made-up garden work (tests/helpers/said-replaced-shapes.ts).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { cardHost, cardHostsWorkedOut, exchangesOf, exchangesWorkedOut, inViewMemo, newViewMemo, unreadReplies, JOIN_CHECK_MS, type ViewThread } from '../../../src/core/org/thread-view'
import { answerReplacedInRequests, answerReplacedWorked, setAnswerReplacedRead } from '../../../src/core/org/thread-answer-replaced'
import { setActMarkRead, setHeldReadRecorded, setHoldingAckRead } from '../../../src/core/org/thread-answer-facts'
import { setChoiceReadsRead, setReadsNothingRead } from '../../../src/core/org/reads-nothing'
import { switchesMoved } from '../../../src/core/switch-epoch'
import { markThreadsReadOnly } from '../../../src/core/org/thread-kept'
import { corrected, get, revert, saidAgain, twoForOne, twoForOneTwice } from '../../helpers/said-replaced-shapes'
import type { OrgThread } from '../../../src/core/org/threads-model'

const sw = { card: true, said: true, holding: undefined as string | undefined, heldRead: undefined as string | undefined, actMark: false, choice: false }
beforeAll(() => {
  setReadsNothingRead(() => sw.card)
  setAnswerReplacedRead(() => sw.said)
  setHoldingAckRead(() => sw.holding)
  setHeldReadRecorded(() => sw.heldRead)
  setActMarkRead(() => sw.actMark)
  setChoiceReadsRead(() => sw.choice)
})
afterAll(() => {
  setReadsNothingRead(() => false)
  setAnswerReplacedRead(() => false)
  setHoldingAckRead(() => undefined)
  setHeldReadRecorded(() => undefined)
  setActMarkRead(() => false)
  setChoiceReadsRead(() => false)
})

const T0 = Date.parse('2026-12-08T08:00:00.000Z')
const at = (sec: number) => new Date(T0 + sec * 1000).toISOString()

/** A small seeded generator (mulberry32). */
function rng(seed: number) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const SHAPES = [corrected, saidAgain, revert, twoForOne, twoForOneTwice].map((f) => get(f()))

/** What a list read asks of a thread: its exchanges, its unread replies, each answer's correction, its summary's host. */
function reading(t: OrgThread, now: number) {
  return {
    host: cardHost(t as unknown as ViewThread, now) ?? null,
    exchanges: exchangesOf(t as unknown as ViewThread),
    unread: unreadReplies(t as unknown as ViewThread, {}, now),
    onCard: unreadReplies(t as unknown as ViewThread, { onCard: true }, now),
    replaced: t.messages.map((m) => answerReplacedInRequests(t, m)),
  }
}

/**
 * One read of every thread (a memo per read, as the route has): kept, the threads as the store hands
 * them out (read only, thread-kept.ts); fresh, a copy of each, which nothing kept was made of.
 */
function readAll(threads: readonly OrgThread[], now: number, kept: boolean) {
  if (kept) markThreadsReadOnly(threads)
  const read = kept ? threads : threads.map((t) => ({ ...t }))
  return inViewMemo(newViewMemo(), () => read.map((t) => reading(t, now)))
}

/** A changed copy of `t`, as a store write makes one (a new object; the old one never changes). */
function changed(t: OrgThread, r: () => number, sec: number): OrgThread {
  const pick = Math.floor(r() * 7)
  const msgs = t.messages
  const last = msgs[msgs.length - 1]
  switch (pick) {
    case 0: return { ...t, messages: [...msgs, { id: `tm-x${sec}`, at: at(sec), text: `More about the beds ${sec}`, via: r() < 0.5 ? 'follow-up' : 'chat' } as OrgThread['messages'][number]] }
    case 1: return last ? { ...t, messages: [...msgs.slice(0, -1), { ...last, answer: { text: `Done with the beds at ${sec}`, at: at(sec), part: true, ...(r() < 0.4 ? { interim: true } : {}) } } as OrgThread['messages'][number]] } : t
    case 2: return last ? { ...t, messages: [...msgs.slice(0, -1), { ...last, readAt: at(sec) } as OrgThread['messages'][number]] } : t
    case 3: return { ...t, ackedAt: at(sec) } as OrgThread
    case 4: return { ...t, reactedAt: at(sec) } as OrgThread
    case 5: return { ...t, messages: [...msgs, { id: `tm-j${sec}`, at: at(sec), text: `Joined words ${sec}`, via: 'chat', joined: 'recent' } as OrgThread['messages'][number]] }
    default: return r() < 0.3 ? { ...t, closed: { how: 'ack', at: at(sec), by: 'human' } } as OrgThread : { ...t, closed: undefined } as OrgThread
  }
}

describe('readings kept per thread object', () => {
  for (const seed of [1, 2, 3]) {
    it(`seed ${seed}: every read is the fresh read`, () => {
      const r = rng(seed)
      let threads: OrgThread[] = [...SHAPES]
      let sec = 100
      let now = T0 + sec * 1000
      let hosts = 0
      for (let step = 0; step < 200; step++) {
        const what = r()
        if (what < 0.35) {
          const i = Math.floor(r() * threads.length)
          threads = threads.map((t, k) => (k === i ? changed(t, r, sec) : t))
        } else if (what < 0.42) sw.card = !sw.card
        else if (what < 0.49) sw.said = !sw.said
        else if (what < 0.56) sw.holding = sw.holding ? undefined : at(sec - Math.floor(r() * 200))
        else if (what < 0.6) sw.heldRead = sw.heldRead ? undefined : at(sec - Math.floor(r() * 200))
        else if (what < 0.63) sw.actMark = !sw.actMark
        else if (what < 0.66) sw.choice = !sw.choice
        else if (what < 0.75) now += Math.floor(r() * 2 * JOIN_CHECK_MS)
        sec += 7
        now = Math.max(now, T0 + sec * 1000)
        const kept = readAll(threads, now, true)
        expect(kept, `step ${step}`).toEqual(readAll(threads, now, false))
        hosts += kept.filter((x) => x.host).length
      }
      expect(hosts, 'reads that found a summary\'s host').toBeGreaterThan(0)
      Object.assign(sw, { card: true, said: true, holding: undefined, heldRead: undefined, actMark: false, choice: false })
    })
  }

  it('a read of unchanged threads works nothing out again; each input of the reading does', () => {
    let threads = SHAPES.map((t) => ({ ...t }))
    const now = T0 + 3600_000
    const work = () => exchangesWorkedOut() + answerReplacedWorked() + cardHostsWorkedOut()
    readAll(threads, now, true)
    const again = (label: string, expectWork: boolean, change?: () => void) => {
      change?.()
      const w = work()
      const kept = readAll(threads, now, true)
      const did = work() - w
      expect(kept, label).toEqual(readAll(threads, now, false))
      if (expectWork) expect(did, `${label}: worked out again`).toBeGreaterThan(0)
      else expect(did, `${label}: kept`).toBe(0)
    }
    again('nothing changed', false)
    again('threads_reply_is_card turned off', true, () => { sw.card = false })
    again('threads_reply_is_card back on', true, () => { sw.card = true })
    again('threads_holding_ack came in force', true, () => { sw.holding = at(0) })
    again('threads_holding_ack went out of force', true, () => { sw.holding = undefined })
    // threads_reply_said off reads every answer as current with no work; back on, the kept verdicts hold.
    again('the held-read moment recorded', true, () => { sw.heldRead = at(5) })
    again('the held-read moment taken off', true, () => { sw.heldRead = undefined })
    again('threads_settle_seen_own turned on', true, () => { sw.actMark = true })
    // threads_choice_reads_box is read by choiceLeftUnread, not by these readings: they hold.
    again('threads_choice_reads_box turned on', false, () => { sw.choice = true })
    again('an experiment\'s cached value changed (the switch epoch)', true, () => { switchesMoved() })
    again('threads_reply_said off', true, () => { sw.said = false })
    again('nothing changed after', false)
    sw.said = true
    readAll(threads, now, true)
    again('a thread replaced by a new object (a new list, as a store write gives)', true, () => { threads = [{ ...threads[0]! }, ...threads.slice(1)] })
    again('one thread replaced, the others kept', false)
    // A write's copy of a thread (never handed out read only) is read again every time: what a write
    // changes in place is never read from a kept reading.
    const copy = { ...threads[1]! }
    const w = work()
    for (let i = 0; i < 3; i++) inViewMemo(newViewMemo(), () => reading(copy, now))
    expect(work() - w, 'a write\'s copy, read three times').toBeGreaterThanOrEqual(3)
  })

  it('the summary\'s host follows the card across a join\'s check: kept before, worked out again after', () => {
    // His first message, answered; then one joined in recently (its check pending), answered by the words the summary holds.
    const t = {
      id: 'th-host-join', title: 'Barrel order', state: 'answered', createdAt: at(0), updatedAt: at(20),
      reply: 'Six oak barrels are ordered.', replyAt: at(20), by: 'task:node-a',
      messages: [
        { id: 'tm-hj-1', at: at(2), text: 'Is the cellar clear?', via: 'chat', answer: { text: 'The cellar is clear.', at: at(4), part: true } },
        { id: 'tm-hj-2', at: at(10), text: 'And the barrels?', via: 'chat', joined: 'recent', answer: { text: 'Six oak barrels are ordered.', at: at(20), part: true } },
      ],
    } as unknown as OrgThread
    const before = T0 + 3600_000
    const after = T0 + 10_000 + JOIN_CHECK_MS + 3600_000
    const hostAt = (now: number) => readAll([t], now, true)[0]!.host as { messages: Array<{ id: string }> } | null
    for (const now of [before, before, after, after]) expect(readAll([t], now, true), `at ${now - T0} ms`).toEqual(readAll([t], now, false))
    // While the join waits its check the card leaves it out, and no answer it shows is the summary; after, the joined one is.
    expect(hostAt(before)).toBeNull()
    expect(hostAt(after)?.messages.map((m) => m.id)).toEqual(['tm-hj-2'])
  })

  it('a thread whose card drops a join waiting on its check is one copy per read', () => {
    const base = get(corrected())
    const t = { ...base, messages: [...base.messages, { id: 'tm-join', at: at(100), text: 'A word on the barrel', via: 'chat', joined: 'recent' } as OrgThread['messages'][number]] }
    const now = T0 + 200_000
    const w = exchangesWorkedOut()
    inViewMemo(newViewMemo(), () => { for (let i = 0; i < 20; i++) unreadReplies(t as unknown as ViewThread, {}, now) })
    expect(exchangesWorkedOut() - w, '20 asks in one read of a card that drops a message').toBe(1)
  })
})
