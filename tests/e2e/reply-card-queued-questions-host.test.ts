/**
 * The same three questions as reply-card-queued-questions.test.ts, for a session a host runs and
 * judges: the leader hands each line to the host (its queue no longer holds them), the host's CLI
 * starts them one by one, and each turn end reaches the leader through its channel. Each answer goes
 * under the question its turn took (src/core/org/host-held-lines.ts, the leader's ledger of the rows
 * it handed, copied at each host turn end). A real server with only the CLI and the host faked: the
 * host's facts are emitted as the leader's channel says them (source 'host-channel'), the next line's
 * start in the same tick as the turn end before it, as one batch of the channel brings them.
 *
 * Also: a leader restart between the hand-over and the turns (the ledger is read back from
 * sessions.sqlite, so each answer still goes under its own question), and a turn end the leader has
 * no copy of (a settle it says itself after a restart: it cannot say which rows that turn took, so
 * every thread is fenced whole, nothing is filed, one log row with why). A turn end read back late
 * is copied like a live one (tests/e2e/reply-card-late-host.test.ts walks it).
 *
 * Through the leader's own hand (review M2 round 1): his lines go to the host by its deliver()
 * (host-judged-send.ts, a fake leader side records the send), the host writes each into its busy CLI
 * as it gets it (session:messages-delivered, never the line's start), a host service that does not
 * say its line rows, a line start that names no rows, and one turn's end said twice. Invented bakery data.
 */
import { describe, it, expect, beforeAll, afterAll, onTestFinished, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-reply-card-queued-questions-host'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())
// The host's folder is there (its own check runs on the host, which is faked here).
vi.mock('../../src/providers/session-folder-prep.js', async (orig) => ({ ...(await orig<typeof import('../../src/providers/session-folder-prep.js')>()), prepareHostSessionFolder: async () => ({ ok: true }) }))

import { bus, EventNames } from '../../src/core/event-bus.js'
import { cardsWritten, queueCardWrite } from '../../src/core/sessions/status-thread-carded.js'
import type { OrgThread } from '../../src/core/org/threads-model.js'
import { cardOf, cliTakes, flow, hostLineStarts, hostTurnEnds, opensHisChat, runnerGen, say, setTag, startFlow, stopFlow } from '../helpers/reply-card-flow.js'
import { removeProcessed, type QueuedMessage } from '../../src/core/session-message-queue.js'
import { fencedWholeForTesting, forgetHostSession, heldOnHost, noteHeldOnHost, noteHostReportsLines, resetHostHeldForTesting, startHostHeldLines } from '../../src/core/org/host-held-lines.js'
import { log } from '../../src/logging/index.js'
import { readThreads } from '../../src/core/org/threads-store.js'
import { resolveThreadAnswers, turnEndRead } from '../../src/core/org/thread-answers.js'
import { _setActiveLeaderSideForTesting } from '../../src/core/session-channel/leader-boot.js'
import type { LeaderSide } from '../../src/core/session-channel/leader-side.js'
import type { QueuedLine } from '../../src/core/session-channel/host-api.js'
import { forgetHostJudged, noteHostJudged } from '../../src/core/sessions/judge-of.js'

const SID = '5e55104a-0000-4000-8000-0000000f0306'
const HOST = 'oven-box'

async function thread(id: string): Promise<OrgThread> {
  const res = await fetch(`${flow.base}/api/v1/tasks/${flow.taskId}/threads`)
  expect(res.status).toBe(200)
  return ((await res.json()) as { threads: OrgThread[] }).threads.find((t) => t.id === id)!
}

const said = (id: string, a: string) => `${a}\n\n<walnut-card thread="${id}" state="answered" summary="${a.split('. ')[0]}"/>`

/** The leader hands the line to the host: kept in the ledger before it goes, then out of its own queue (takeLinesForHost). */
async function handToHost(rows: QueuedMessage[]): Promise<void> {
  await noteHeldOnHost(SID, rows)
  await removeProcessed(SID, rows.map((r) => r.id))
}

/**
 * He asks the first question in the chat and types the rest on its card; each line goes to the host as
 * he sends it. Asked in the chat, the first is a card before he types on it: the host's CLI starts its
 * line and the session opens it (thread_create from chat).
 */
async function ask(asks: string[], on?: string): Promise<{ id: string; held: QueuedMessage[][] }> {
  forgetHostJudged(SID)
  await say(asks[0]!, on)
  const first = await cliTakes()
  const held: QueuedMessage[][] = [first]
  await handToHost(first)
  if (!on) hostLineStarts(first)
  const id = on ?? await cardOf(first[0]!)
  for (const q of asks.slice(1)) {
    await say(q, id)
    const rows = await cliTakes()
    await handToHost(rows)
    held.push(rows)
  }
  noteHostJudged(SID, HOST)
  return { id, held }
}

/** Each turn ends on its own answer, the next line starting in the same batch; his messages with the answer each holds. */
async function answer(id: string, asks: string[], held: QueuedMessage[][], answers: string[]): Promise<Array<{ text: string; answer?: string }>> {
  const mine = async () => (await thread(id)).messages.filter((m) => asks.includes(m.text))
  hostLineStarts(held[0]!)
  for (let i = 0; i < asks.length; i++) {
    const next = held[i + 1]
    await hostTurnEnds(held[i]!, said(id, answers[i]!), next ? { next: () => hostLineStarts(next) } : {})
    await vi.waitFor(async () => { expect((await mine()).filter((m) => m.answer).length).toBeGreaterThanOrEqual(i + 1) }, { timeout: 15_000, interval: 200 })
  }
  return (await mine()).map((m) => ({ text: m.text, ...(m.answer ? { answer: m.answer.text } : {}) }))
}

/** What the leader sent its host (deliver's sendToHost), each body as sent. */
const sent: Array<Record<string, unknown>> = []

/** He types to the session its host runs; the leader's deliver() hands the line on. The row as the host got it. */
async function sayToHost(text: string, on?: string): Promise<QueuedMessage> {
  const before = sent.length
  await say(text, on)
  await vi.waitFor(() => { expect(sent.length).toBeGreaterThan(before) }, { timeout: 15_000, interval: 50 })
  const lines = sent.slice(before).flatMap((b) => (b.queued as QueuedLine[] | undefined) ?? [])
  expect(lines).toHaveLength(1)
  return { id: lines[0]!.id!, message: lines[0]!.message, enqueuedAt: new Date().toISOString() } as QueuedMessage
}

/** The host writes the line into its CLI, busy with the turn before it (the fact its channel says). */
const hostWrites = (row: QueuedMessage) => bus.emit(EventNames.SESSION_MESSAGES_DELIVERED, { sessionId: SID, taskId: flow.taskId, count: 1, messageIds: [row.id] }, ['main-ai'], { source: 'host-channel' })

/** How many turn ends' card lines were applied (the one log row each writes; a spy on the task log). */
let applied = () => 0

/** The turn end that follows `was` applied rows had its card lines written, and every card write of the session is over. */
async function carded(was: number): Promise<void> {
  await vi.waitFor(() => { expect(applied()).toBeGreaterThan(was) }, { timeout: 15_000, interval: 100 })
  expect(await cardsWritten(SID, 30_000)).toBe(true)
}

/**
 * The answers the turn ends filed, read from the store: the Threads page's own read (the route) also
 * pairs answers from the chat transcript (thread-answers.ts resolveThreadAnswers), at most every 15
 * seconds, which would make what these cases check depend on when the page was last read.
 */
const mineOf = async (id: string, asks: string[]) => ((await readThreads(flow.taskId)).threads.find((t) => t.id === id)?.messages ?? []).filter((m) => asks.includes(m.text))
const answersOf = async (id: string, asks: string[]) => (await mineOf(id, asks)).map((m) => m.answer?.text)
/** The answers a turn end's card part filed (ThreadAnswer.part), never the chat read's whole reply. */
const partsOf = async (id: string, asks: string[]) => (await mineOf(id, asks)).map((m) => (m.answer?.part ? m.answer.text : undefined))

let stop: () => void = () => {}

beforeAll(async () => {
  await startFlow({ sid: SID, title: 'Bakery helper', project: 'Bakery' })
  await setTag(true, { threads_kept_by_walnut: true, threads_one_matter: true, threads_reply_is_card: true })
  await vi.waitFor(() => { }, { timeout: 5000 })
  // The leader side's own start (session-channel/leader-boot.ts) and the host's report naming the capability.
  stop = startHostHeldLines()
  noteHostReportsLines(HOST, true)
}, 40_000)

afterAll(async () => { stop(); _setActiveLeaderSideForTesting(null); forgetHostJudged(SID); await stopFlow() })

describe('a host-run session: questions queued while a turn runs each get their own turn\'s answer', () => {
  let oven = ''

  it('three questions: q1 gets a1, q2 a2, q3 a3', async () => {
    const asks = ['How many loaves for Saturday?', 'And how many rolls?', 'And is the seeded mix in?']
    const answers = ['Forty loaves for Saturday.', 'Sixty rolls, in four trays.', 'The seeded mix came on Monday.']
    const { id, held } = await ask(asks)
    expect(await answer(id, asks, held, answers)).toEqual(asks.map((text, i) => ({ text, answer: answers[i] })))
    expect(fencedWholeForTesting()).toEqual({ no_copy: 0, unreadable: 0, no_host: 0, no_line_rows: 0 })
    oven = id
  }, 120_000)

  it('three typed in the chat, each line naming the message before: each is on the card with the end of its own turn', async () => {
    const asks = ['How long does the rye rise?', 'And the spelt?', 'Who feeds the starter?']
    let before = (await thread(oven)).messages.at(-1)!.req!
    forgetHostJudged(SID)
    const held: QueuedMessage[][] = []
    for (const q of asks) { await say(q); const rows = await cliTakes(); await handToHost(rows); held.push(rows) }
    noteHostJudged(SID, HOST)
    hostLineStarts(held[0]!)
    for (const [i, rows] of held.entries()) {
      const next = held[i + 1]
      await hostTurnEnds(rows, said(oven, `Answer number ${i + 1}.`).replace('/>', ` continues="#${before}"/>`), next ? { next: () => hostLineStarts(next) } : {})
      await vi.waitFor(async () => { expect((await mineOf(oven, asks)).map((m) => m.text)).toEqual(asks.slice(0, i + 1)) }, { timeout: 15_000, interval: 200 })
      before = Number(/his message \(#(\d+)\)/.exec(rows[0]!.message)![1])
    }
  }, 120_000)

  it('a leader restart after the hand-over: the ledger is read back, each answer still under its own question', async () => {
    const asks = ['Which tray for the rye?', 'And for the spelt?', 'How hot is the oven?']
    const answers = ['The rye goes on the top tray.', 'The spelt goes on the middle tray.', 'The oven runs at 230 degrees.']
    const { id, held } = await ask(asks, oven || undefined)
    // The leader's memory is gone, as after a restart; sessions.sqlite keeps the rows.
    resetHostHeldForTesting()
    noteHostReportsLines(HOST, true)
    expect(await answer(id, asks, held, answers)).toEqual(asks.map((text, i) => ({ text, answer: answers[i] })))
    expect(fencedWholeForTesting()).toEqual({ no_copy: 0, unreadable: 0, no_host: 0, no_line_rows: 0 })
  }, 120_000)

  it('a turn end the leader has no copy of (a settle it says itself, not the host\'s channel): every thread fenced whole, nothing filed, one log row', async () => {
    const asks = ['When does the oven warm up?', 'Who closes the shop?']
    const { id, held } = await ask(asks, oven || undefined)
    hostLineStarts(held[0]!)
    // A restart's re-announced settle (sessions/report-phase.ts askMissedReports), with the turn's words.
    bus.emit(EventNames.SESSION_TURN_SETTLED, { sessionId: SID, taskId: flow.taskId, source: 'restart', result: said(id, 'It warms up from five.') }, ['*'], { source: 'report-phase' })
    hostLineStarts(held[1]!)
    await vi.waitFor(() => { expect(fencedWholeForTesting().no_copy).toBe(1) }, { timeout: 15_000, interval: 200 })
    // Its card lines written (status-thread-carded.ts, what the status question waits for): no answer
    // is filed under either question (unsure is unseen).
    expect(await cardsWritten(SID, 30_000)).toBe(true)
    expect((await thread(id)).messages.filter((m) => asks.includes(m.text)).map((m) => m.answer?.text)).toEqual([undefined, undefined])
  }, 120_000)
})

describe('a host-run session through the leader\'s own hand: each line kept as the host\'s until the host says it started', () => {
  beforeAll(() => {
    const info = vi.spyOn(log.task, 'info')
    applied = () => info.mock.calls.filter((c) => c[0] === 'reply card lines applied').length
    _setActiveLeaderSideForTesting({ sendToHost: async (_host: string, body: Record<string, unknown>) => { sent.push(body); return { ok: true } } } as unknown as LeaderSide)
  })
  afterAll(() => { _setActiveLeaderSideForTesting(null); forgetHostJudged(SID); noteHostReportsLines(HOST, true) })

  it('three questions, each written into the busy CLI as the host gets it: q1 gets a1, q2 a2, q3 a3', async () => {
    noteHostJudged(SID, HOST)
    const asks = ['How many baguettes for Sunday?', 'And how many croissants?', 'And is the butter in?']
    const answers = ['Thirty baguettes for Sunday.', 'Eighty croissants, in five trays.', 'The butter came on Friday.']
    const rows = [await sayToHost(asks[0]!)]
    hostWrites(rows[0]!)
    hostLineStarts([rows[0]!])
    // The session read his line: it opens it as a card.
    const id = await cardOf(rows[0]!)
    for (const q of asks.slice(1)) { const r = await sayToHost(q, id); hostWrites(r); rows.push(r) }
    for (let i = 0; i < asks.length; i++) {
      const next = rows[i + 1]
      const was = applied()
      await hostTurnEnds([rows[i]!], said(id, answers[i]!), next ? { next: () => hostLineStarts([next]) } : {})
      await carded(was)
    }
    expect(await answersOf(id, asks)).toEqual(answers)
    expect(heldOnHost(SID, HOST).size).toBe(0)
  }, 120_000)

  it('a host service that does not say its line rows: a thread with a line still on the host is fenced whole, so no answer goes under a question its turn did not have', async () => {
    noteHostJudged(SID, HOST)
    noteHostReportsLines(HOST, false)
    onTestFinished(() => noteHostReportsLines(HOST, true))
    const whole = fencedWholeForTesting().no_line_rows
    const asks = ['How many pies for the fair?', 'And how many tarts?', 'And is the cream in?']
    const answers = ['Twelve pies for the fair.', 'Twenty tarts, on two trays.', 'The cream came this morning.']
    const rows = [await sayToHost(asks[0]!)]
    hostWrites(rows[0]!)
    hostLineStarts([rows[0]!])
    // The session read his line: it opens it as a card.
    const id = await cardOf(rows[0]!)
    for (const q of asks.slice(1)) { const r = await sayToHost(q, id); hostWrites(r); rows.push(r) }
    for (let i = 0; i < asks.length; i++) {
      const next = rows[i + 1]
      const was = applied()
      await hostTurnEnds([rows[i]!], said(id, answers[i]!), next ? { next: () => hostLineStarts([next]) } : {})
      await carded(was)
    }
    // Turns 1 and 2 ended with a line of the thread on the host: fenced whole, no part filed (unsure is unseen).
    expect(fencedWholeForTesting().no_line_rows).toBe(whole + 2)
    // The chat's own read may pair a question with the reply after it in the transcript; no answer is ever a turn's before its own.
    const got = await answersOf(id, asks)
    for (const [i, a] of got.entries()) if (a !== undefined) expect(answers.findIndex((x) => a.includes(x)), `${asks[i]} got ${a}`).toBeGreaterThanOrEqual(i)
    const parts = await partsOf(id, asks)
    expect(parts.slice(0, 2).every((a) => a === undefined || a.includes(answers[2]!)), JSON.stringify(parts)).toBe(true)
  }, 120_000)

  // Review M2 round 1, part 2: before, the Threads read between the turns filed a1 under q1 from the
  // chat, and turn 2's part (its read fenced: a line of the thread still on the host) took its place: q1 ended with a2.
  it('the Threads read between turn 1 and turn 2 files q1\'s own answer from the chat: no later turn\'s words replace it', async () => {
    noteHostJudged(SID, HOST)
    noteHostReportsLines(HOST, false)
    onTestFinished(() => noteHostReportsLines(HOST, true))
    const asks = ['How many loaves of rye?', 'And how many of spelt?', 'And is the flour in?']
    const answers = ['Eight loaves of rye.', 'Six of spelt, on one tray.', 'The flour came on Tuesday.']
    const rows = [await sayToHost(asks[0]!)]
    hostWrites(rows[0]!)
    hostLineStarts([rows[0]!])
    // The session read his line: it opens it as a card.
    const id = await cardOf(rows[0]!)
    for (const q of asks.slice(1)) { const r = await sayToHost(q, id); hostWrites(r); rows.push(r) }
    let was = applied()
    const ended = await hostTurnEnds([rows[0]!], said(id, answers[0]!), { next: () => hostLineStarts([rows[1]!]) })
    await carded(was)
    // Turn 1 ended with a line of the thread still on the host: its card lines are fenced whole, so
    // they file no answer under any of his questions.
    expect(await partsOf(id, asks)).toEqual([undefined, undefined, undefined])
    // The chat's own read after a turn's end (thread-answers.ts, 1.5 s after the result) pairs q1 with
    // the reply that follows it in the chat, as the Threads page's read does; it is done before what
    // follows is checked, so that never depends on which of the two reads ran first. q2 and q3 have no
    // reply in the chat yet.
    await vi.waitFor(() => { expect(turnEndRead(flow.taskId, ended)).toBe(true) }, { timeout: 15_000, interval: 100 })
    expect((await answersOf(id, asks)).slice(1)).toEqual([undefined, undefined])
    // He opens the Threads page: its read pairs q1 with the reply that follows it in the chat.
    await resolveThreadAnswers(flow.taskId, { endedAt: new Date().toISOString() })
    expect((await answersOf(id, asks))[0]).toContain(answers[0])
    was = applied()
    await hostTurnEnds([rows[1]!], said(id, answers[1]!), { next: () => hostLineStarts([rows[2]!]) })
    await carded(was)
    was = applied()
    await hostTurnEnds([rows[2]!], said(id, answers[2]!))
    await carded(was)
    const got = await answersOf(id, asks)
    expect(got[0]).toContain(answers[0])
    expect(got[0]).not.toContain(answers[1])
    for (const [i, a] of got.entries()) if (a !== undefined) expect(answers.findIndex((x) => a.includes(x)), `${asks[i]} got ${a}`).toBeGreaterThanOrEqual(i)
  }, 120_000)

  it('a line start that names no rows (a host that read none for it): its row stays the host\'s, so its message is not read as seen', async () => {
    noteHostJudged(SID, HOST)
    const asks = ['When do the scones go in?']
    // A card the session opened for his earlier question, its turn ended: he types this one in its box
    // (his chat held as chat names no thread a line could write).
    const first = await sayToHost('Are the ovens on for the scones?')
    hostLineStarts([first])
    const id = await cardOf(first)
    let was = applied()
    await hostTurnEnds([first], said(id, 'The ovens are on.'))
    await carded(was)
    const q1 = await sayToHost(asks[0]!, id)
    hostWrites(q1)
    bus.emit(EventNames.SESSION_USER_LINE, { sessionId: SID, taskId: flow.taskId, uuid: `line-${q1.id}` }, ['main-ai'], { source: 'host-channel', urgency: 'urgent' })
    was = applied()
    await hostTurnEnds([q1], said(id, 'The scones go in at seven.'))
    await carded(was)
    // No part of the turn's card goes under it (only the chat's own read may pair it, from the transcript).
    expect(await partsOf(id, asks)).toEqual([undefined])
    expect((heldOnHost(SID, HOST).get(id) ?? []).map((l) => l.id)).toEqual([q1.id])
    forgetHostSession(SID)
  }, 120_000)

  it('one turn\'s end said twice, the second after the next line started: the second files nothing, each answer under its own question', async () => {
    noteHostJudged(SID, HOST)
    const asks = ['How many muffins?', 'And how many buns?']
    const answers = ['Forty muffins.', 'Thirty buns, on one tray.']
    const q1 = await sayToHost(asks[0]!)
    hostWrites(q1)
    hostLineStarts([q1])
    const id = await cardOf(q1)
    const q2 = await sayToHost(asks[1]!, id)
    hostWrites(q2)
    const was = applied()
    await hostTurnEnds([q1], said(id, answers[0]!), { next: () => hostLineStarts([q2]) })
    await carded(was)
    // The same turn's end again (a settle its channel says after its result), after q2 started.
    bus.emit(EventNames.SESSION_TURN_SETTLED, { sessionId: SID, taskId: flow.taskId, source: 'followup-result', result: said(id, answers[0]!), turnGen: runnerGen() - 1 }, ['*'], { source: 'host-channel' })
    await vi.waitFor(async () => { expect((await answersOf(id, asks))[0]).toBe(answers[0]) }, { timeout: 15_000, interval: 100 })
    // His next turn's write runs after whatever the second end wrote (one chain per session).
    await hostTurnEnds([q2], said(id, answers[1]!))
    await vi.waitFor(async () => { expect((await answersOf(id, asks))[1]).toBeDefined() }, { timeout: 15_000, interval: 100 })
    expect(await answersOf(id, asks)).toEqual(answers)
  }, 120_000)

  // 2026-12-28: lines typed in the chat, on no card, the host's CLI took right after the turn ended (tests/e2e/chat-lines-after-turn-end.test.ts, for a session the leader runs).
  for (const before of [false, true]) it(`two chat lines taken right after the end: on no card of that turn, then filed by their own${before ? ', which ends before the first is filed' : ''}`, async () => {
    noteHostJudged(SID, HOST)
    const tag = before ? 'today' : 'tomorrow'
    const [q1, a1, a2] = [`How long does the sourdough rest ${tag}?`, `It rests ten hours ${tag}.`, `The rye flour arrives at noon ${tag}.`]
    const late = [`When does the rye flour come ${tag}?`, `And the spelt flour ${tag}?`]
    const standing = async (text: string) => {
      const t = (await readThreads(flow.taskId)).threads.find((x) => !x.closed && !x.mergedInto && x.messages.some((m) => m.text === text))
      return { card: t && !t.chatOnly ? t.id : undefined, answer: t?.messages.find((m) => m.text === text)?.answer?.text }
    }
    const first = await sayToHost(q1)
    hostWrites(first)
    hostLineStarts([first])
    const card = await opensHisChat(`Sourdough ${tag}`)
    const rows: QueuedMessage[] = []
    for (const q of late) { const row = await sayToHost(q); hostWrites(row); rows.push(row) }
    let go = () => {}
    const held = new Promise<void>((r) => { go = r })
    void queueCardWrite(SID, () => held)
    let was = applied()
    await hostTurnEnds([first], said(card, a1), { next: () => hostLineStarts(rows) })
    if (!before) {
      go()
      await carded(was)
      for (const q of late) expect(await standing(q), q).toEqual({ card: undefined, answer: undefined })
      was = applied()
    }
    const other = await opensHisChat(`Flour ${tag}`)
    await hostTurnEnds(rows, said(other, a2))
    go()
    await vi.waitFor(async () => expect((await standing(late[1]!)).answer).toBe(a2), { timeout: 15_000, interval: 100 })
    await carded(was)
    expect(await standing(q1)).toEqual({ card, answer: a1 })
    for (const q of late) expect((await standing(q)).card, q).toBe(other)
  }, 120_000)
})
