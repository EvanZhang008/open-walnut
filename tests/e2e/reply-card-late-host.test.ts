/**
 * A host-run session's turn end the leader hears late is filed on its threads exactly once
 * (src/core/org/turn-end-late.ts, session-hooks/builtins.ts turnCompleteTriageHook's late branch).
 *
 * 2026-12-08, production, the shape replayed here: his message opened a new thread X, the turn's
 * reply worked on an open thread Y and ended with two card lines, a state line for Y and a merge of X
 * into Y. The leader's link to the host was down when the turn ended, so it heard the end as a late
 * fact (BusEvent.late) while the session's next turn already ran; the hook that files a turn's reply
 * never ran for a late fact, so the answer to his message went on no card and the merge never ran:
 * his card kept saying it had no answer while the chat showed the reply.
 *
 * A real server with only the CLI and the host faked: the host's facts are emitted as the leader's
 * channel says them (source 'host-channel', `late` for one read back long after it happened). Also:
 * two ends learned in one batch (each its own answer, oldest first), a leader restart between two late
 * ends, and the same end heard twice (its lines run once).
 *
 * A3, the second production shape: a turn answers one question in its first message (its line in
 * that message), a Stop check sends it on, it calls tools and ends on a message about another
 * thread while the link is down; the leader hears that end late. The turn's messages come from its
 * transcript (src/core/org/turn-lines-durable.ts), so the first message's line is written too; when
 * the transcript cannot be read, the session is told which turn's lines were not read.
 *
 * Review round 1 of Part A: the same end heard again after a restart (S3: the store writes nothing
 * twice); a late result never moves the task's phase back nor raises a notice (S8); his message in
 * another thread between a late end and its hearing is no sign he saw its answer (S4). The order of
 * two ends whose reads finish out of order (M1) is tests/e2e/reply-card-late-order.test.ts.
 * Invented garden data.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-reply-card-late-host'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())
vi.mock('../../src/providers/session-folder-prep.js', async (orig) => ({ ...(await orig<typeof import('../../src/providers/session-folder-prep.js')>()), prepareHostSessionFolder: async () => ({ ok: true }) }))

import { replyIsCardNow } from '../../src/core/org/reply-is-card-switch.js'
import { bus, EventNames } from '../../src/core/event-bus.js'
import { cardsWritten } from '../../src/core/sessions/status-thread-carded.js'
import { cardOf, cliTakes, filedUnderNow, flow, hostLineStarts, hostTurnEnds, mergesThread, nextRunnerTurn, runnerGen, say, setTag, startFlow, stopFlow, stopHookContinues, toolCall, transcriptMessage } from '../helpers/reply-card-flow.js'
import { removeProcessed, type QueuedMessage } from '../../src/core/session-message-queue.js'
import { noteHeldOnHost, noteHostReportsLines, resetHostHeldForTesting, startHostHeldLines } from '../../src/core/org/host-held-lines.js'
import { log } from '../../src/logging/index.js'
import { readThreads } from '../../src/core/org/threads-store.js'
import { resetHeldCards } from '../../src/core/org/reply-card.js'
import { resetTurnEnds, SAME_END_MS } from '../../src/core/sessions/turn-ends.js'
import { updateSessionRecord } from '../../src/core/session-tracker.js'
import { forgetHostJudged, noteHostJudged } from '../../src/core/sessions/judge-of.js'
import fs from 'node:fs/promises'
import path from 'node:path'
import { CLAUDE_HOME, WALNUT_HOME } from '../../src/constants.js'
import { encodeProjectPath } from '../../src/core/session-history.js'
import { getTask, updateTask } from '../../src/core/task-manager.js'
import { exchangesOf } from '../../src/core/org/thread-view.js'
import { settleVerdict } from '../../src/core/org/thread-settle.js'

const SID = '5e55104a-0000-4000-8000-0000000a7e02'
const HOST = 'shed-box'

/** The task log's rows of one message (a spy on the task log). */
let rows = (_msg: string) => 0

/** The leader hands the line to the host: kept in the ledger before it goes, then out of its own queue. */
async function handToHost(q: QueuedMessage[]): Promise<void> {
  await noteHeldOnHost(SID, q)
  await removeProcessed(SID, q.map((r) => r.id))
}

/**
 * He types in the chat (on thread `on`, or a new one); the line goes to the host. `thread`: the card
 * he typed on, else the thread holding his chat (the id the session's open keeps: opens).
 */
async function ask(text: string, on?: string): Promise<{ thread: string; q: QueuedMessage[] }> {
  forgetHostJudged(SID)
  await say(text, on)
  const q = await cliTakes()
  await handToHost(q)
  noteHostJudged(SID, HOST)
  return { thread: on ?? await filedUnderNow(q[0]!), q }
}

/** The host's CLI starts the line of `q`, and the session opens his message there as a card (thread_create from chat): its id. */
async function opens(q: QueuedMessage[]): Promise<string> {
  hostLineStarts(q)
  return cardOf(q[0]!)
}

/** The answer under his message `text` wherever it is now (a merge moves it), and the thread holding it. */
async function answerOf(text: string): Promise<{ thread?: string; answer?: string }> {
  for (const t of (await readThreads(flow.taskId)).threads) {
    const m = t.messages.find((x) => x.text === text)
    if (m && !t.closed) return { thread: t.id, ...(m.answer ? { answer: m.answer.text } : {}) }
  }
  return {}
}
const threadNow = async (id: string) => (await readThreads(flow.taskId)).threads.find((t) => t.id === id)

/** A host turn end said again exactly as it was (its words and its runner turn, and when it ended), read back late. */
function sayAgainLate(reply: string, gen: number, endedAt?: number): void {
  bus.emit(EventNames.SESSION_RESULT, { sessionId: SID, taskId: flow.taskId, turnGen: gen, result: reply, isError: false, totalCost: 0.01, costDelta: 0, duration: 1200 }, ['main-ai', 'session-runner'], { source: 'host-channel', late: true, ...(endedAt !== undefined ? { timestamp: endedAt } : {}) })
}

/** Every card write of the session is over, and `n` more turn ends wrote their lines. */
async function written(was: number, n = 1): Promise<void> {
  await vi.waitFor(() => { expect(rows('reply card lines applied')).toBeGreaterThanOrEqual(was + n) }, { timeout: 20_000, interval: 100 })
  expect(await cardsWritten(SID, 30_000)).toBe(true)
}

/**
 * Turn ends closer than SAME_END_MS are one end heard twice (sessions/turn-ends.ts), so a late end's
 * turn would have no start of its own: a real turn takes longer than that, and so does this one.
 */
const apart = () => new Promise((r) => setTimeout(r, SAME_END_MS + 200))

let stop: () => void = () => {}
const SWITCHES = { threads_kept_by_walnut: true, threads_one_matter: true, threads_reply_is_card: true }

beforeAll(async () => {
  await startFlow({ sid: SID, title: 'Garden helper', project: 'Garden' })
  await setTag(true, SWITCHES)
  await vi.waitFor(() => { expect(replyIsCardNow()).toBe(true) }, { timeout: 5000 })
  stop = startHostHeldLines()
  noteHostReportsLines(HOST, true)
  const info = vi.spyOn(log.task, 'info')
  rows = (msg) => info.mock.calls.filter((c) => c[0] === msg).length
}, 40_000)

afterAll(async () => { stop(); forgetHostJudged(SID); await stopFlow() })

const transcript = () => path.join(CLAUDE_HOME, 'projects', encodeProjectPath(WALNUT_HOME), `${SID}.jsonl`)

describe('a host turn end the leader hears late is filed once, on the threads it names', () => {
  let compost = ''

  it('the production shape: the reply to his message on a new thread, heard late while the next turn runs, files its answer and runs its state line on the thread his message was joined to', async () => {
    // Y: an open thread the session works on (a live turn end put it in working).
    const y = await ask('Can you sort out the compost bins?')
    compost = await opens(y.q)
    let was = rows('reply card lines applied')
    await hostTurnEnds(y.q, `Turning the compost now.\n\n<walnut-card thread="${compost}" state="working" latest="Turning the compost"/>`)
    await written(was)
    expect((await threadNow(compost))?.state).toBe('working')

    // His message M opens a new thread X; the host's CLI starts it.
    const m = await ask('How deep should the raised beds be?')
    const beds = await opens(m.q)
    expect(beds).not.toBe(compost)
    // The turn's first words reach the leader live, then its link drops; the turn ends on the host,
    // and its next turn starts there by itself. The leader hears the end late.
    bus.emit(EventNames.SESSION_TEXT_DELTA, { sessionId: SID, taskId: flow.taskId, delta: 'Checking the beds against the compost plan.', msgId: 'msg-first-words' }, ['main-ai'], { source: 'host-channel', urgency: 'urgent' })
    await updateSessionRecord(SID, { process_status: 'running' })
    await apart()
    // The session joins X into Y by the call during its turn (a card line's merge= merges nothing).
    await mergesThread(beds, compost)
    const reply = `The raised beds should be thirty centimetres deep, with the finished compost dug into the top layer.\n\n<walnut-card thread="${compost}" state="working" latest="Beds take the compost"/>`
    was = rows('reply card lines applied')
    await hostTurnEnds(m.q, reply, { late: true })
    await written(was)

    // His message moved into Y with its answer; X is merged; Y's line ran.
    await vi.waitFor(async () => { expect((await answerOf('How deep should the raised beds be?')).answer).toContain('thirty centimetres deep') }, { timeout: 15_000, interval: 200 })
    expect((await answerOf('How deep should the raised beds be?')).thread).toBe(compost)
    expect((await threadNow(beds))?.closed).toBeTruthy()
    expect(await threadNow(compost)).toMatchObject({ state: 'working', latest: 'Beds take the compost' })

    // The same end heard again (said once more as it was): read once, nothing written or told twice.
    const applied = rows('reply card lines applied')
    const refused = rows('reply card lines: refused')
    sayAgainLate(reply, runnerGen() - 1)
    await vi.waitFor(() => { expect(rows('reply card lines: a turn end heard again, read once')).toBe(1) }, { timeout: 15_000, interval: 100 })
    expect(await cardsWritten(SID, 30_000)).toBe(true)
    expect(rows('reply card lines applied')).toBe(applied)
    expect(rows('reply card lines: refused')).toBe(refused)
    await updateSessionRecord(SID, { process_status: 'idle' })
  }, 120_000)

  it('two ends learned in one batch: each answer goes under its own question, and the thread ends as the newer one left it', async () => {
    // His first question is a card before he types the second in its box: the CLI starts it, the session opens it.
    const one = await ask('Which tomatoes go by the wall?')
    const tom = await opens(one.q)
    const two = await ask('And which go in the greenhouse?', tom)
    const was = rows('reply card lines applied')
    const second = `Cherry tomatoes go in the greenhouse.\n\n<walnut-card thread="${tom}" state="answered" latest="Greenhouse: cherry"/>`
    // The batch: the first end, the second line's start and the second end, in one tick, all late.
    await hostTurnEnds(one.q, `Plum tomatoes go by the wall.\n\n<walnut-card thread="${tom}" state="working" latest="Wall: plum"/>`, {
      late: true,
      next: () => {
        hostLineStarts(two.q)
        bus.emit(EventNames.SESSION_RESULT, { sessionId: SID, taskId: flow.taskId, turnGen: runnerGen(), result: second, isError: false, totalCost: 0.01, costDelta: 0, duration: 1200 }, ['main-ai', 'session-runner'], { source: 'host-channel', late: true })
        nextRunnerTurn()
      },
    })
    await written(was, 2)
    await vi.waitFor(async () => { expect((await answerOf('And which go in the greenhouse?')).answer).toContain('Cherry tomatoes') }, { timeout: 15_000, interval: 200 })
    expect((await answerOf('Which tomatoes go by the wall?')).answer).toContain('Plum tomatoes')
    expect((await answerOf('Which tomatoes go by the wall?')).answer).not.toContain('Cherry')
    expect(await threadNow(tom)).toMatchObject({ state: 'answered', latest: 'Greenhouse: cherry' })
  }, 120_000)

  it('a leader restart between two late ends: each is filed once, the second as the newest', async () => {
    const one = await ask('When do the beans go in?')
    const bean = await opens(one.q)
    const two = await ask('And the peas?', bean)
    let was = rows('reply card lines applied')
    await hostTurnEnds(one.q, `The beans go in after the last frost.\n\n<walnut-card thread="${bean}" state="working" latest="Beans: after frost"/>`, { late: true, next: () => hostLineStarts(two.q) })
    await written(was)
    // The leader restarts: its memory of turn ends, card lines and host rows is gone (the store keeps the rows).
    resetHeldCards()
    resetTurnEnds()
    resetHostHeldForTesting()
    noteHostReportsLines(HOST, true)
    was = rows('reply card lines applied')
    const peas = `The peas go in next week, by the fence.\n\n<walnut-card thread="${bean}" state="answered" latest="Peas: next week"/>`
    const peasAt = await hostTurnEnds(two.q, peas, { late: true })
    const peasGen = runnerGen()
    await written(was)
    await vi.waitFor(async () => { expect((await answerOf('And the peas?')).answer).toContain('peas go in next week') }, { timeout: 15_000, interval: 200 })
    expect((await answerOf('When do the beans go in?')).answer).toContain('after the last frost')
    expect(await threadNow(bean)).toMatchObject({ state: 'answered', latest: 'Peas: next week' })

    // S3: the leader restarts again and hears the peas end once more (its words, its turn, when it
    // ended): nothing it remembers knows the end, so the store is what keeps it from being written twice.
    const before = JSON.stringify((await readThreads(flow.taskId)).threads)
    resetHeldCards()
    resetTurnEnds()
    resetHostHeldForTesting()
    noteHostReportsLines(HOST, true)
    const refused = rows('reply card lines: refused')
    was = rows('reply card lines applied')
    sayAgainLate(peas, peasGen, peasAt)
    await written(was)
    expect(JSON.stringify((await readThreads(flow.taskId)).threads)).toBe(before)
    expect(rows('reply card lines: refused')).toBe(refused)
    // And a third time: now the end is known by its messages, read once.
    const again = rows('reply card lines: a turn end heard again, read once')
    sayAgainLate(peas, peasGen, peasAt)
    await vi.waitFor(() => { expect(rows('reply card lines: a turn end heard again, read once')).toBe(again + 1) }, { timeout: 15_000, interval: 100 })
    expect(await cardsWritten(SID, 30_000)).toBe(true)
    expect(JSON.stringify((await readThreads(flow.taskId)).threads)).toBe(before)
  }, 120_000)
})

describe('A3: a late end reads its turn\'s messages from the transcript, or tells the session', () => {
  it('a line in the turn\'s first message (before a Stop check sent it on) is written when its end is heard late', async () => {
    // Two messages of his in one line: with request numbers on, the session opens each as its own card by its number.
    await setTag(true, { ...SWITCHES, threads_requests: true })
    const two = await ask('Where does the rain barrel go?')
    const three = await ask('And the bird bath?')
    hostLineStarts([...two.q, ...three.q])
    two.thread = await cardOf(two.q[0]!)
    three.thread = await cardOf(three.q[0]!)
    expect(three.thread).not.toBe(two.thread)
    // The link is down for the whole turn: its first message answers the barrel (in the transcript
    // only), the Stop check sends it on, tools run.
    await apart()
    await transcriptMessage(`The rain barrel goes under the shed downpipe.\n\n<walnut-card thread="${two.thread}" state="answered" latest="Barrel: shed downpipe"/>`)
    await stopHookContinues('A line is still owed for the bird bath.')
    await toolCall('ls garden/')
    // Its last message, about the bird bath; the end is heard late.
    const was = rows('reply card lines applied')
    await hostTurnEnds([], `Looking at where the bird bath can stand.\n\n<walnut-card thread="${three.thread}" state="working" latest="Bird bath: choosing a spot"/>`, { late: true })
    await written(was)
    await vi.waitFor(async () => { expect((await answerOf('Where does the rain barrel go?')).answer).toContain('under the shed downpipe') }, { timeout: 15_000, interval: 200 })
    expect(await threadNow(two.thread)).toMatchObject({ state: 'answered', latest: 'Barrel: shed downpipe' })
    expect(await threadNow(three.thread)).toMatchObject({ state: 'working', latest: 'Bird bath: choosing a spot' })
    await setTag(true, { ...SWITCHES, threads_requests: false })
  }, 120_000)

  it('a late end whose transcript cannot be read: its last message\'s lines are written and the session is told which turn was not read', async () => {
    const q = await ask('When do we mulch the roses?')
    q.thread = await opens(q.q)
    const was = rows('reply card lines applied')
    const told = rows('reply card lines: refused')
    // The transcript is not there to read (a host whose file cannot be reached).
    const file = transcript()
    await fs.rename(file, `${file}.away`)
    try {
      bus.emit(EventNames.SESSION_RESULT, { sessionId: SID, taskId: flow.taskId, turnGen: runnerGen(), result: `Mulch the roses in late spring.\n\n<walnut-card thread="${q.thread}" state="answered" latest="Roses: mulch in late spring"/>`, isError: false, totalCost: 0.01, costDelta: 0, duration: 1200 }, ['main-ai', 'session-runner'], { source: 'host-channel', late: true })
      nextRunnerTurn()
      await written(was)
    } finally { await fs.rename(`${file}.away`, file) }
    expect(await threadNow(q.thread)).toMatchObject({ state: 'answered', latest: 'Roses: mulch in late spring' })
    await vi.waitFor(() => { expect(rows('reply card lines: refused')).toBeGreaterThan(told) }, { timeout: 15_000, interval: 100 })
    const info = vi.mocked(log.task.info).mock.calls.filter((c) => c[0] === 'reply card lines: refused').at(-1)
    expect(JSON.stringify(info?.[1])).toContain('turnunread')
  }, 120_000)
})

describe('S8: a late result never moves the task\'s phase back, and never raises a notice', () => {
  it('a newer end is known: an older result heard late (an error, then words) leaves the phase and the session slot, and raises no error card', async () => {
    const webInfo = vi.spyOn(log.web, 'info')
    const sessionInfo = vi.spyOn(log.session, 'info')
    const q = await ask('Should the hedge be cut now?')
    q.thread = await opens(q.q)
    const was = rows('reply card lines applied')
    await hostTurnEnds(q.q, `Cut the hedge after the birds have nested.\n\n<walnut-card thread="${q.thread}" state="answered" latest="Hedge: after nesting"/>`)
    await written(was)
    // The next turn runs.
    await updateTask(flow.taskId, { phase: 'IN_PROGRESS' })
    const slot = (await getTask(flow.taskId)).session_id
    const lateOne = (isError: boolean, words: string) => bus.emit(EventNames.SESSION_RESULT, { sessionId: SID, taskId: flow.taskId, turnGen: runnerGen() - 1, result: words, isError, totalCost: 0.01, costDelta: 0, duration: 1200 }, ['main-ai', 'session-runner'], { source: 'host-channel', late: true, timestamp: Date.now() - 60_000 })
    const known = () => webInfo.mock.calls.filter((c) => c[0] === 'late session result: a newer turn end is known, the task is left as it stands').length
    lateOne(true, 'The garden tool stopped before it was done.')
    await vi.waitFor(() => { expect(known()).toBe(1) }, { timeout: 15_000, interval: 50 })
    await vi.waitFor(() => { expect(sessionInfo.mock.calls.some((c) => c[0] === 'session error card not raised: the result was heard late')).toBe(true) }, { timeout: 15_000, interval: 50 })
    lateOne(false, 'The hedge can wait.')
    await vi.waitFor(() => { expect(known()).toBe(2) }, { timeout: 15_000, interval: 50 })
    await new Promise((r) => setTimeout(r, 500))
    const task = await getTask(flow.taskId)
    expect(task.phase).toBe('IN_PROGRESS')
    expect(task.session_id).toBe(slot)
    webInfo.mockRestore()
    sessionInfo.mockRestore()
  }, 120_000)
})

describe('S4: his message elsewhere between a late end and its hearing is no sign he saw its answer', () => {
  it('ended, then he wrote in another thread, then the leader heard it: the answer is unseen and its thread does not settle', async () => {
    await apart()
    const q = await ask('How long does compost take to be ready?')
    q.thread = await opens(q.q)
    // The turn ends on the host now; the leader hears it only later.
    const endedAt = Date.now()
    await new Promise((r) => setTimeout(r, 3000))
    // He writes about something else in the meantime (past the time reading the answer would take): held as chat, its line not started.
    const other = await ask('Is the fence paint dry yet?')
    expect(other.thread).not.toBe(q.thread)
    await new Promise((r) => setTimeout(r, 3000))
    const was = rows('reply card lines applied')
    await hostTurnEnds(q.q, `About three months.\n\n<walnut-card thread="${q.thread}" state="answered" latest="Compost: three months"/>`, { late: true, endedAt })
    await written(was)
    const file = await readThreads(flow.taskId)
    const t = file.threads.find((x) => x.id === q.thread)!
    const m = t.messages.find((x) => x.text === 'How long does compost take to be ready?')!
    expect(m.answer?.text).toContain('About three months')
    expect(Date.parse(m.answer!.filedAt!)).toBeGreaterThan(Date.parse(file.threads.find((x) => x.id === other.thread)!.messages[0]!.at))
    expect(exchangesOf(t).at(-1)?.known).toBe(false)
    expect(settleVerdict(t, file, { now: Date.now() })).toEqual({ closes: false, why: 'not_seen_on_card' })
  }, 120_000)
})
