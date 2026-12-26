/**
 * His Acknowledge never closes a card while a question of his there has no answer at all
 * (threads_reply_is_card; 2026-12-06, found by the phone port): answers are read from the chat after
 * the state moved, so a card can read answered with his newest question still unanswered. The press
 * that reads the card's last unread box reads what he named and leaves the card owed, as one on
 * holding words (thread-answer-ack.ts owesHim, ackLeavesOwed): back to working in the same write, on
 * every way his press reaches the card (one answer, "Acknowledge all", the card's own Acknowledge, a
 * node entry's box, the web's prediction). A plain reaction of his ("thanks") asks no answer and holds
 * nothing. The store runs on a temp home. Invented garden data.
 */
import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-ack-owed-unanswered'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import * as store from '../../../src/core/org/threads-store.js'
import { ackAnswerOn, ackAnswersOn, ackClosesCard, ackLeavesOwed, ackPatchNow, cardCloseNow, cardSeenOf, owedCardAck, owesHim } from '../../../src/core/org/thread-answer-ack.js'
import { settleKnown } from '../../../src/core/org/thread-ack.js'
import { pointInTime } from '../../../src/core/time-words.js'
import { KNOWN_CLOSE_MS } from '../../../src/core/org/thread-known.js'
import { cardView, hasUnseenAnswer, listedForHim, threadOverdue, type ViewThread } from '../../../src/core/org/thread-view.js'
import { threadsDueRecheck } from '../../../src/core/org/thread-recheck.js'
import { threadGroupOf } from '../../../src/core/org/thread-groups.js'
import { hisWordOpen } from '../../../src/core/org/thread-ended.js'
import { setReplyIsCard } from '../../../src/core/org/reply-is-card-switch.js'
import { setReplyTag } from '../../../src/core/org/reply-card-switch.js'
import { setOneMatter } from '../../../src/core/org/one-matter-switch.js'

const NODE = 'node-ack-owed-unanswered'
const T0 = Date.now() - 60 * 60_000
const at = (min: number) => new Date(T0 + min * 60_000).toISOString()
const ID = 'th-000000f00001'
const CEDAR = 'Cedar: it lasts twenty years in wet ground and needs no paint.'
/** q1 answered (his to read), then q2 typed in the chat with no answer yet; the node called the card answered. */
const card = (q2 = 'And how far apart should the posts stand?') => ({
  id: ID, title: 'Fence posts', titled: true, createdAt: at(0), updatedAt: at(6), state: 'answered', reply: CEDAR, replyAt: at(3), lineReplyAt: at(3), replyIs: 'reply',
  messages: [
    { id: 'tm-f00001', at: at(1), text: 'Which wood for the posts?', via: 'chat', answer: { text: CEDAR, at: at(3), part: true } },
    { id: 'tm-f00002', at: at(5), text: q2, via: 'chat', readsNothing: true },
  ],
})
const SEEN = [{ id: 'tm-f00001', at: at(3) }]
const view = (t: object) => cardView(t as ViewThread, new Set(), { reply: true })
const inForce = (on: boolean) => { setReplyIsCard(on); setReplyTag(on); setOneMatter(on) }
async function seed(threads: object[]): Promise<void> {
  const dir = path.join(WALNUT_HOME, 'org', 'threads')
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, `${NODE}.json`), JSON.stringify({ version: 1, taskId: NODE, threads }))
}

beforeEach(async () => {
  inForce(true)
  closeThreadsDb()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
})
afterEach(() => inForce(false))
afterAll(async () => {
  _resetThreadsBackendForTesting(undefined)
  closeThreadsDb()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe('the rule (pure)', () => {
  it('the card draws q1 to read and owes him q2', () => {
    const v = view(card())
    expect(v.entries!.map((e) => e.ackId)).toEqual(['tm-f00001'])
    expect(v.asks!.flatMap((x) => x.messages.map((m) => m.id))).toEqual(['tm-f00002'])
    expect(owesHim(card() as never)).toBe(true)
    expect(listedForHim([card()]).length).toBe(1)
  })

  it('his Acknowledge of q1 reads it and leaves the card owed, never closed', () => {
    const t = card()
    const one = ackAnswerOn(t, 'tm-f00001', at(10))
    expect(one.ok && one.last).toBe(false)
    const acked = ackAnswersOn(t, SEEN, at(10))
    expect(acked).toMatchObject({ ok: true, last: false, owed: true })
    expect(ackClosesCard(t, acked)).toBe(false)
    expect(ackLeavesOwed(t, acked)).toBe(true)
  })

  it("the card's own Acknowledge reads the answers it draws and keeps the card", () => {
    expect(owedCardAck(card())).toEqual(SEEN)
  })

  it('a plain reaction of his asks no answer: the press closes the card as before', () => {
    const t = card('thanks')
    expect(owesHim(t as never)).toBe(false)
    const acked = ackAnswersOn(t, SEEN, at(10))
    expect(acked).toMatchObject({ ok: true, last: true })
    expect(ackClosesCard(t, acked)).toBe(true)
    expect(owedCardAck(t)).toBeNull()
  })

  it('the description named alone (a boxed card\'s box) leaves it owed too', () => {
    // The summary written apart from the answer (a stored description): its own box.
    const t = { ...card(), reply: 'Cedar posts, untreated.', replyAt: at(4), messages: [{ ...card().messages[0]!, readAt: at(4) }, card().messages[1]!] }
    const d = view(t).entries!.find((e) => e.kind === 'description')!
    const acked = ackAnswersOn(t, [{ id: 'description', at: d.at }], at(10))
    expect(acked).toMatchObject({ ok: true, last: false, owed: true })
    expect(ackClosesCard(t, acked)).toBe(false)
    expect(ackLeavesOwed(t, acked)).toBe(true)
  })
})

describe('every order of events: his questions wait by their own times (answeredUpTo), never by their place in the store or when an answer was filed', () => {
  const Q1 = { id: 'tm-f00001', at: at(1), text: 'Which wood for the posts?', via: 'chat', answer: { text: CEDAR, at: at(3), part: true } }
  const his = (id: string, min: number, text: string) => ({ id, at: at(min), text, via: 'chat', readsNothing: true })
  // The turn's end files its answer under Q1; its line writes no summary while a newer question of his
  // was not read (reply-card.ts seenUpTo), so no summary stands after the queued one.
  const on = (...later: object[]) => { const { reply: _r, replyAt: _a, lineReplyAt: _l, ...t } = card(); return { ...t, messages: [Q1, ...later] } }
  const owed = (t: object) => view(t).asks!.flatMap((x) => x.messages.map((m) => m.id))
  const press = (t: ReturnType<typeof on>) => { const a = ackAnswersOn(t, SEEN, at(10)); return { closes: ackClosesCard(t, a), owed: ackLeavesOwed(t, a) } }

  it('sent after the answer was filed: owed', () => {
    const t = on(his('tm-f00002', 5, 'And how far apart?'))
    expect(owed(t)).toEqual(['tm-f00002'])
    expect(press(t)).toEqual({ closes: false, owed: true })
    expect(hisWordOpen(t as never)).toBe(true)
  })

  it('sent while the turn ran, queued behind it, the answer to the first filed after it: owed', () => {
    const t = on(his('tm-f00002', 2, 'And how far apart?'))
    expect(owed(t)).toEqual(['tm-f00002'])
    expect(press(t)).toEqual({ closes: false, owed: true })
    expect(hisWordOpen(t as never)).toBe(true)
  })

  it('two queued: both owed, one press keeps the card', () => {
    const t = on(his('tm-f00002', 2, 'And how far apart?'), his('tm-f00003', 2.5, 'And how deep in the ground?'))
    expect(owed(t)).toEqual(['tm-f00002', 'tm-f00003'])
    expect(press(t)).toEqual({ closes: false, owed: true })
  })

  it('a queued plain remark asks nothing: the press closes the card', () => {
    const t = on(his('tm-f00002', 2, 'thanks'))
    expect(owed(t)).toEqual([])
    expect(press(t)).toEqual({ closes: true, owed: false })
    expect(hisWordOpen(t as never)).toBe(false)
  })

  it('a summary the node wrote after his question still answers it, as before (a turn end writes none it did not read)', () => {
    const t = { ...on(his('tm-f00002', 2, 'And how far apart?')), reply: 'Cedar posts, untreated, two metres apart.', replyAt: at(4) }
    expect(owed(t)).toEqual([])
  })

  it('an older message of his that no answer was ever found for, before the answered one, is history', () => {
    const t = { ...card(), messages: [his('tm-f00000', 0, 'Is the old fence coming down?'), { ...Q1, at: at(1.5) }] }
    expect(owed(t)).toEqual([])
    expect(press(t as never)).toEqual({ closes: true, owed: false })
  })

  it('an older message of his filed later (thread_file with a past time), after the answered one in the store: history for the card and the sweep alike', () => {
    const t = on(his('tm-f00003', 0.5, 'Should the gate swing in?'))
    expect(t.messages.map((m) => m.id)).toEqual(['tm-f00001', 'tm-f00003'])
    expect(owed(t)).toEqual([])
    expect(owesHim(t as never)).toBe(false)
    expect(hisWordOpen(t as never)).toBe(false)
    expect(press(t)).toEqual({ closes: true, owed: false })
  })
})

describe('the thread write', () => {
  it('ack_answers of q1: read, the card stays open, back to working, out of For your information', async () => {
    await seed([card()])
    const t = await store.patchThread(NODE, ID, { ack_answers: SEEN }, 'human')
    expect(t.closed).toBeUndefined()
    expect(t.state).toBe('working')
    expect(t.messages[0]!.readAt).toBeTruthy()
    // Nothing left for him to press: not listed for him, and in Working, never For your information.
    expect(listedForHim([t]).length).toBe(0)
    expect(threadGroupOf(t, false)).toBe('working')
    // The boxed card still draws his question as one that waits for its answer.
    expect(view(t).asks!.flatMap((x) => x.messages.map((m) => m.id))).toEqual(['tm-f00002'])
  })

  it("the card's own Acknowledge (close: acked): the same write", async () => {
    await seed([card()])
    const t = await store.patchThread(NODE, ID, { close: 'acked' }, 'human')
    expect(t.closed).toBeUndefined()
    expect(t.state).toBe('working')
    expect(t.messages[0]!.readAt).toBeTruthy()
  })

  it('a plain reaction holds nothing: the same press closes it', async () => {
    await seed([card('thanks')])
    const t = await store.patchThread(NODE, ID, { ack_answers: SEEN }, 'human')
    expect(t.closed?.how).toBe('acked')
  })
})

describe('decided again under the write lock (threads-store.ts patchThread, ackPatchNow)', () => {
  const plan = (closes: boolean) => ({ seen: SEEN, fields: { ack_answers: SEEN }, closes })
  const answeredQ2 = () => { const t = card(); return { ...t, messages: [t.messages[0]!, { ...t.messages[1]!, answer: { text: 'Two metres apart.', at: at(8), part: true } }] } }

  it('owed when read, its answer filed before the write: read only, the card stays answered for his next press', () => {
    const r = ackPatchNow(answeredQ2(), new Set(), { ack_answers: SEEN }, plan(false), at(10), true)
    expect(r).toEqual({ patch: { ack_answers: SEEN }, closes: false })
  })

  it('owed when read and still owed: back to working', () => {
    expect(ackPatchNow(card(), new Set(), { ack_answers: SEEN }, plan(false), at(10), true).patch).toEqual({ ack_answers: SEEN, state: 'working' })
    // threads_reply_is_card not in force: read only, as before.
    expect(ackPatchNow(card(), new Set(), { ack_answers: SEEN }, plan(false), at(10), false).patch).toEqual({ ack_answers: SEEN })
  })

  it("the card's close when read, a question of his filed before the write: no close, read, back to working", () => {
    const before = { ...card(), messages: [card().messages[0]!] }
    expect(ackPatchNow(before, new Set(), { close: 'acked' }, plan(true), at(10), true)).toEqual({ patch: { close: 'acked' }, closes: true })
    expect(ackPatchNow(card(), new Set(), { close: 'acked' }, plan(true), at(10), true)).toEqual({ patch: { ack_answers: SEEN, state: 'working' }, closes: false })
  })

  it("his card-wide close (close: acked alone), a question of his filed between the read and the write: no close, what he pressed on read, back to working (cardCloseNow)", () => {
    const before = { ...card(), messages: [card().messages[0]!] }
    const seen = cardSeenOf(view(before))
    expect(seen.length).toBeGreaterThan(0)
    // Owes him nothing at the write either: the close goes on.
    expect(cardCloseNow(before, new Set(), { close: 'acked' }, seen, at(10))).toEqual({ patch: { close: 'acked' }, closes: true })
    // His question came in between: read what he pressed on, keep the card, back to working.
    const r = cardCloseNow(card(), new Set(), { close: 'acked' }, seen, at(10))
    expect(r.closes).toBe(false)
    expect(r.patch).toEqual({ ack_answers: seen, state: 'working' })
    // Nothing drawn when he pressed: no close, and the card goes to working, owed.
    expect(cardCloseNow(card(), new Set(), { close: 'acked' }, [], at(10))).toEqual({ patch: { state: 'working' }, closes: false })
  })
})

describe("Walnut's own settle of an acknowledged card (thread-ack.ts settleKnown)", () => {
  // A card in Acknowledged that owes him: his card-wide Acknowledge with threads_reply_is_card off puts one there.
  const known = () => ({ ...card(), state: 'pending', ackedAt: at(6), updatedAt: at(6) })
  const late = () => Date.parse(at(6)) + KNOWN_CLOSE_MS + 60_000

  it('with threads_reply_is_card in force it is never closed: placed at work, the node owes the answer', async () => {
    await seed([known()])
    const t = (await store.readThreads(NODE)).threads[0]!
    await settleKnown([{ node: NODE, threads: [t], all: [t] }], new Map(), late())
    const after = (await store.readThreads(NODE)).threads[0]!
    expect(after.closed).toBeUndefined()
    expect(after.ackPlaced).toMatchObject({ to: 'working', by: 'walnut' })
    // At work for real: its state is working, so it leaves Acknowledged and the reply clock times it.
    expect(after.state).toBe('working')
  })

  it('one set aside says who set the time and until when: "you" only for a time he pressed himself', async () => {
    const until = new Date(late() + 3 * 3600_000).toISOString()
    const answered = { ...known(), ackedResult: false, messages: [{ ...card().messages[0]!, readAt: at(4) }], known: { through: 'tm-f00001', by: 'human', at: at(6) } }
    const why = async (over: object) => {
      await seed([{ ...answered, ...over }])
      const t = (await store.readThreads(NODE)).threads[0]!
      await settleKnown([{ node: NODE, threads: [t], all: [t] }], new Map(), late())
      return (await store.readThreads(NODE)).threads[0]!.ackPlaced?.why
    }
    const when = pointInTime(until, { dated: true })
    expect(await why({ snoozed: { until, at: at(7), by: 'human' } })).toBe(`nothing on it is open; you snoozed it until ${when}`)
    expect(await why({ snoozed: { until, at: at(7), by: `task:${NODE}` } })).toBe(`nothing on it is open; the agent snoozed it until ${when}`)
    expect(await why({ snoozed: { until, at: at(7), by: `task:${NODE}`, byDefault: 1 } })).toBe(`nothing on it is open; the agent left it waiting and gave no time, so it waits until ${when}`)
    expect(await why({ watched: { at: at(7), by: 'human' } })).toBe('nothing on it is open; you watch it')
    expect(await why({ watched: { at: at(7), by: `task:${NODE}` } })).toBe('nothing on it is open; the agent watches it')
  })

  it('placed at work, two days later the reply clock has it and the reminder names it; once the node answers he reads it, and the node closes it after his reaction', async () => {
    const t0 = card()
    await seed([{ ...known(), messages: [{ ...t0.messages[0]!, readAt: at(4) }, t0.messages[1]!] }])
    const t = (await store.readThreads(NODE)).threads[0]!
    await settleKnown([{ node: NODE, threads: [t], all: [t] }], new Map(), late())
    const placed = (await store.readThreads(NODE)).threads[0]!
    const twoDays = Date.now() + 2 * 24 * 3600_000
    expect(threadOverdue(placed, twoDays)).toMatchObject({ why: 'reply', unanswered: true })
    expect(threadsDueRecheck([placed], twoDays).map((d) => d.thread.id)).toEqual([ID])
    // A node close is still refused while his question has no answer (refuseOwedKnownClose).
    await expect(store.patchThread(NODE, ID, { close: 'acked' }, 'agent')).rejects.toMatchObject({ code: 'no_answer' })
    // The node answers his question: the card is his to read, the answer unread.
    const answered = { ...placed, state: 'answered', updatedAt: at(20), messages: [placed.messages[0]!, { ...placed.messages[1]!, answer: { text: 'Two metres apart.', at: at(20), part: true } }] }
    await seed([answered])
    const now = Date.parse(at(21))
    expect(listedForHim([answered as never], now).length).toBe(1)
    expect(hasUnseenAnswer(answered as never)).toBe(true)
    // He reacts on it; the node may close it.
    await seed([{ ...answered, messages: [...answered.messages, { id: 'tm-f00003', at: at(22), text: 'thanks', via: 'chat' }] }])
    expect((await store.patchThread(NODE, ID, { close: 'acked' }, 'agent')).closed?.how).toBe('acked')
  })

  it("the review's card (his question queued while the turn ran, before the answer to the one before): placed at work, on the reply clock two days later, the reminder names it", async () => {
    const t0 = card()
    const { reply: _r, replyAt: _a, lineReplyAt: _l, ...bare } = known()
    await seed([{ ...bare, messages: [{ ...t0.messages[0]!, readAt: at(4) }, { ...t0.messages[1]!, at: at(2) }] }])
    const t = (await store.readThreads(NODE)).threads[0]!
    await settleKnown([{ node: NODE, threads: [t], all: [t] }], new Map(), late())
    const placed = (await store.readThreads(NODE)).threads[0]!
    expect(placed.state).toBe('working')
    const twoDays = Date.now() + 2 * 24 * 3600_000
    expect(threadOverdue(placed, twoDays)).toMatchObject({ why: 'reply' })
    const due = threadsDueRecheck([placed], twoDays)
    expect(due.map((d) => d.thread.id)).toEqual([ID])
    // The note ages it from when he asked the question left open, not from the answer filed after it.
    expect(due[0]!.overdue).toMatchObject({ unanswered: true, hisAt: at(2) })
  })

  it('placed at work, the node is never told nothing is open, and no pass is due in the past (four passes)', async () => {
    await seed([known()])
    const t0 = late()
    const passes = [t0, t0 + 60_000, t0 + 60_000 + KNOWN_CLOSE_MS + 60_000, t0 + 60_000 + KNOWN_CLOSE_MS + 120_000]
    const rs = []
    for (const now of passes) {
      const t = (await store.readThreads(NODE)).threads[0]!
      const r = await settleKnown([{ node: NODE, threads: [t], all: [t] }], new Map(), now)
      if (r.nextAt !== undefined) expect(r.nextAt).toBeGreaterThan(now)
      rs.push(r)
    }
    expect(rs.map((r) => r.placed)).toEqual([1, 0, 0, 0])
    expect(rs.map((r) => r.told)).toEqual([0, 0, 0, 0])
    const after = (await store.readThreads(NODE)).threads[0]!
    expect(after.closed).toBeUndefined()
    expect(after.ackDone).toBeUndefined()
  })

  it('one an older pass already told: not closed and not timed, so no pass runs for it every 30 s', async () => {
    const told = { ...known(), ackPlaced: { to: 'working', by: 'walnut', at: at(7) }, ackDone: at(8) }
    await seed([told])
    const t = (await store.readThreads(NODE)).threads[0]!
    const r = await settleKnown([{ node: NODE, threads: [t], all: [t] }], new Map(), Date.parse(at(8)) + KNOWN_CLOSE_MS + 60_000)
    expect(r).toEqual({ placed: 0, told: 0, shown: 0, closed: 0 })
    expect((await store.readThreads(NODE)).threads[0]!.closed).toBeUndefined()
  })

  it("a node's close of it is refused while it owes him (threads-model.ts refuseOwedKnownClose); off, it closes as before", async () => {
    await seed([{ ...known(), ackPlaced: { to: 'working', by: 'walnut', at: at(7) }, ackDone: at(8) }])
    await expect(store.patchThread(NODE, ID, { close: 'acked' }, 'agent')).rejects.toMatchObject({ code: 'no_answer', status: 409 })
    expect((await store.readThreads(NODE)).threads[0]!.closed).toBeUndefined()
    inForce(false)
    expect((await store.patchThread(NODE, ID, { close: 'acked' }, 'agent')).closed?.how).toBe('acked')
  })

  it('off: closed as before', async () => {
    inForce(false)
    await seed([known()])
    const t = (await store.readThreads(NODE)).threads[0]!
    await settleKnown([{ node: NODE, threads: [t], all: [t] }], new Map(), late())
    expect((await store.readThreads(NODE)).threads[0]!.closed).toBeTruthy()
  })
})
