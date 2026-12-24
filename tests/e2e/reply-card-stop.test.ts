/**
 * A wrong or missing card line is sent back before the turn ends, and a thread a line spoke for is
 * not asked about again, on a real server with only the CLI faked (experiment threads_reply_tag;
 * src/core/org/reply-card-stop.ts, src/core/sessions/status-thread-carded.ts).
 *
 * The session's Stop hook calls `open_items {"hook":"stop","last_lines":...}` (the shape of the
 * reply's last lines, tests/providers/stop-hook-last-lines.test.ts runs the hook's own shell): this
 * test makes that call as the hook does and reads the block answer.
 *
 *   - off: the call answers exactly what it answers without the last lines, and writes nothing;
 *   - a message of his this turn read, no line for its thread: held once with the exact line, at
 *     most MAX_CARD_NUDGES times, never for a message still waiting in the session's queue;
 *   - a line that cannot be read: held with the reason;
 *   - nothing else is held: a line for a closed thread or none, a decision or a close the store refuses;
 *     the check writes nothing, and the turn's end writes the lines it read, or tells what was refused;
 *   - the status question after the turn lists only the threads no line spoke for.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { AddressInfo } from 'node:net'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'
import { refusedNotWritten } from '../helpers/refused-not-written.js'
import { recordTold } from '../helpers/session-told.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-reply-card-stop'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())
// This file plays the session's CLI itself (it takes the queued rows), so the server's runner takes
// no row here (tests/core/hand-played-cli-guard.test.ts).
vi.mock('../../src/core/session-message-queue.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/core/session-message-queue.js')>()
  return { ...real, markProcessing: (async () => []) as typeof real.markProcessing }
})

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { addTask, getTask, updateTaskRaw } from '../../src/core/task-manager.js'
import { createSessionRecord, getSessionByClaudeId, updateSessionRecord } from '../../src/core/session-tracker.js'
import { sessionRunner } from '../../src/providers/claude-code-session.js'
import { askStatus, settleStatusQuestion } from '../../src/core/sessions/status-question.js'
import { getQueue, markNextProcessing, removeProcessed, sendMessageToSession } from '../../src/core/session-message-queue.js'
import { prepareHintedSend } from '../../src/core/hints/hint-send.js'
import { threadsKeptNow } from '../../src/core/org/threads-kept.js'
import { replyTagNow } from '../../src/core/org/reply-card-switch.js'
import { readThreads, writeThreadsFor } from '../../src/core/org/threads-store.js'
import { applyReplyCards, holdCards, noteStopCheck, resetHeldCards } from '../../src/core/org/reply-card.js'
import { cardStopEnd, MAX_CARD_NUDGES, resetCardNudges } from '../../src/core/org/reply-card-stop.js'
import { resetCarded } from '../../src/core/sessions/status-thread-carded.js'
import { linesThatAsked, noteLineAsks, refusedRowsFor } from '../../src/core/sessions/status-thread-asked.js'
import { threadQuestionFor } from '../../src/core/sessions/status-thread-question.js'
import { cardTagLine, CARD_TAG_FORM, readCardTags } from '../../src/lib/card-tag.js'
import { executeOp } from '../../src/ops/executor.js'
import { LOCAL_ORIGIN } from '../../src/lib/caller-origin.js'
import type { OrgThread } from '../../src/core/org/threads-model.js'
import type { Task } from '../../src/core/types.js'
import { choiceOptions, withAfterPick } from '../helpers/choice-card.js'

/** What the cards here say under their question: the choices weighed, then what follows the pick. */
const PRICED = withAfterPick('Both were priced this week: the first costs less, the second lasts twice as long.')
import '../../src/ops/index.js'

const SID = '55555555-5555-6666-7777-000000000001'
let base = ''
let taskId = ''
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString()

const FENCE = 'th-feec0de1'
const SEEDS = 'th-feec0de2'
const SHED = 'th-feec0de3'
const GATE = 'th-feec0de4'

function fixture(): OrgThread[] {
  return [
    // His message of two minutes ago, read by this session and not answered yet: the turn that ends answers it.
    { id: FENCE, title: 'Orchard fence', titled: true, description: 'He asked how tall the orchard fence should be.', state: 'working', reply: 'Measuring the orchard.', replyAt: ago(20), createdAt: ago(40), updatedAt: ago(2), by: 'task:x',
      messages: [
        { id: 'tm-feec0de1', at: ago(40), text: 'How tall should the orchard fence be?', via: 'chat', sid: SID, answer: { text: 'I measure the orchard first.', at: ago(39) } },
        { id: 'tm-feec0de5', at: ago(2), text: 'And which wood?', via: 'chat', sid: SID },
      ] },
    // Each with its description, so a written line carries no label note (thread-label-check.ts).
    // Answered long ago, nothing of his since: no line is owed for it.
    { id: SEEDS, title: 'Spring seed order', titled: true, description: 'He asked to order the seeds for spring.', state: 'working', reply: 'Comparing two suppliers.', replyAt: ago(30), createdAt: ago(35), updatedAt: ago(30), by: 'task:x',
      messages: [{ id: 'tm-feec0de2', at: ago(35), text: 'Order the seeds for spring.', via: 'chat', sid: SID, answer: { text: 'On it: I compare two suppliers.', at: ago(30) } }] },
    { id: SHED, title: 'Shed colour', titled: true, state: 'answered', reply: 'Green.', replyAt: ago(50), createdAt: ago(60), updatedAt: ago(45), by: 'user', closed: { how: 'acked', at: ago(45), by: 'user' },
      messages: [{ id: 'tm-feec0de3', at: ago(60), text: 'What colour for the shed?', via: 'chat', sid: SID, answer: { text: 'Green.', at: ago(50) } }] },
    { id: GATE, title: 'Gate', titled: true, description: 'He asked which way the gate should swing.', state: 'working', reply: 'Drawing it.', replyAt: ago(25), createdAt: ago(28), updatedAt: ago(25), by: 'task:x',
      messages: [{ id: 'tm-feec0de4', at: ago(28), text: 'Which way should the gate swing?', via: 'chat', sid: SID, answer: { text: 'I draw both ways first.', at: ago(25) } }] },
  ] as OrgThread[]
}

async function setTag(on: boolean): Promise<void> {
  const put = await fetch(`${base}/api/config`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ experimental: { threads_kept_by_walnut: true, threads_reply_tag: on } }) })
  expect(put.status).toBe(200)
  await vi.waitFor(() => { expect(threadsKeptNow()).toBe(true); expect(replyTagNow()).toBe(on) }, { timeout: 5000 })
}

/** The Stop hook's call, with the shape of the reply's last lines (absent: a hook from before it sent them). */
async function stop(tail?: string): Promise<{ decision?: string; reason?: string }> {
  const r = await executeOp('open_items', { hook: 'stop', ...(tail === undefined ? {} : { last_lines: tail }) }, { apiBase: `${base}/api/v1`, callerSid: SID, origin: LOCAL_ORIGIN })
  expect(r.ok, JSON.stringify(r)).toBe(true)
  return (r as { result: { decision?: string; reason?: string } }).result
}
const threadOf = async (id: string) => (await readThreads(taskId)).threads.find((t) => t.id === id)!
const fresh = () => { resetCardNudges(); resetHeldCards(); resetCarded() }

function fakeSession(answer: (prompt: string) => string) {
  const fake = { sessionId: SID, askSideQuestion: vi.fn(async (prompt: string) => answer(prompt)), detach: () => {}, kill: () => {}, get active() { return false } }
  ;(sessionRunner as unknown as { sessions: Map<string, unknown> }).sessions.set(SID, fake)
  return fake
}

beforeAll(async () => {
  process.env.WALNUT_THREAD_JOIN_SECS = '0'
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  vi.spyOn(sessionRunner as unknown as { processNext(sessionId: string, mode?: string): Promise<void> }, 'processNext').mockResolvedValue(undefined)
  const server = await startServer({ port: 0, dev: true })
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  taskId = (await addTask({ title: 'Garden VP', project: 'Garden' })).task.id
  await updateTaskRaw(taskId, { phase: 'IN_PROGRESS', session_id: SID, org_role: 'lead' }, { source: 'test' })
  await createSessionRecord(SID, taskId, 'Garden', '/repo/garden', { title: 'Garden VP' })
  await updateSessionRecord(SID, { process_status: 'idle' })
  const dir = path.join(WALNUT_HOME, 'org', 'threads')
  await fs.mkdir(dir, { recursive: true })
  await fs.writeFile(path.join(dir, `${taskId}.json`), JSON.stringify({ version: 1, taskId, threads: fixture() }))
}, 30_000)

afterAll(async () => {
  delete process.env.WALNUT_THREAD_JOIN_SECS
  await settleStatusQuestion(SID, 10_000)
  ;(sessionRunner as unknown as { sessions: Map<string, unknown> }).sessions.delete(SID)
  await stopServer()
  vi.restoreAllMocks()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})


/** The one note that tells a decision line was not written, taken by the CLI as it would be. */
const told = recordTold()
afterAll(() => told.stop())
const taken = new Set<string>()
async function noteTaken(): Promise<string> {
  const notes = (await told.rowsTo(SID)).filter((m) => m.message.includes('outcome="card-line-late"') && !taken.has(m.id))
  expect(notes).toHaveLength(1)
  taken.add(notes[0]!.id)
  await removeProcessed(SID, (await markNextProcessing(SID)).map((r) => r.id))
  return notes[0]!.message
}

describe('the card lines at a turn\'s end', () => {
  /** The thread his queued message opens, mid-way: owed a line from then on. */
  let bench = ''

  it('off: the last lines change nothing in the answer, and a line in them writes nothing', async () => {
    await setTag(false)
    fresh()
    const before = JSON.stringify(await readThreads(taskId))
    const without = await stop()
    expect(await stop('x\n\nx')).toEqual(without)
    expect(await stop(`x\n<walnut-card thread="${FENCE}" state="needs" ask="Which wood?" summary="${PRICED}" options="Larch; Oak" kind="spending" why="oak is twice the budget"/>`)).toEqual(without)
    expect(JSON.stringify(without)).not.toContain('card line')
    expect(JSON.stringify(await readThreads(taskId))).toBe(before)
  })

  it('on: a reply with no line for the thread his message went to is held once, with the exact line', async () => {
    await setTag(true)
    fresh()
    const held = await stop('x\n\nx')
    expect(held.decision).toBe('block')
    // The line to write, and nothing else: whatever else the session adds is a chat message to him.
    expect(held.reason).toBe(`Walnut: your reply holds no card line for thread ${FENCE} "Orchard fence", where his message went: ${cardTagLine(FENCE)}, with its state (working, waiting, answered or done). ${cardStopEnd(1)}`)
    expect(cardStopEnd(1)).toBe('Write only this line now, and no other words about it: anything else you add is shown to him as chat.')
    // The threads with nothing of his unanswered are not asked for.
    expect(held.reason).not.toContain(SEEDS)
    expect(held.reason).not.toContain(GATE)
    expect(held.reason).not.toContain(SHED)
  })

  it(`the same missing line is named at most ${MAX_CARD_NUDGES} times: a session that cannot write it is let go`, async () => {
    fresh()
    for (let i = 0; i < MAX_CARD_NUDGES; i++) expect((await stop('x')).reason, `stop ${i + 1}`).toContain(cardTagLine(FENCE))
    expect(JSON.stringify(await stop('x'))).not.toContain('card line')
  })

  it('a hook that sends no last lines (an older one, another engine) is never held for a line', async () => {
    fresh()
    expect(JSON.stringify(await stop())).not.toContain('card line')
  })

  // Review 2026-11-25: after a restart nothing in memory said which messages a turn that ended had
  // read, and every one of the last six hours with no answer kept was owed a line.
  it('after a restart, a message the session\'s last turn already read owes no line: its stored report says when that turn ended', async () => {
    fresh()
    const ended = new Date().toISOString()
    await updateTaskRaw(taskId, { status_report: { state: 'working', now: 'Measuring the orchard.', at: ended, turn_ended_at: ended, session_id: SID, rule: 2 } }, { source: 'test' })
    try {
      expect(JSON.stringify(await stop('x\n\nx'))).not.toContain('card line')
      // Another session's report says nothing of this one's turns: as before, the message is owed.
      fresh()
      await updateTaskRaw(taskId, { status_report: { state: 'working', now: 'Measuring the orchard.', at: ended, turn_ended_at: ended, session_id: 'another-session', rule: 2 } }, { source: 'test' })
      expect((await stop('x\n\nx')).reason).toContain(cardTagLine(FENCE))
    } finally {
      await updateTaskRaw(taskId, { status_report: undefined } as never, { source: 'test' })
      fresh()
    }
  })

  it('a good line: no hold', async () => {
    fresh()
    expect(JSON.stringify(await stop(`x\n\n${cardTagLine(FENCE, 'working')}`))).not.toContain('card line')
    resetHeldCards()
  })

  it('a line that cannot be read comes back with the one reason and the form, and is not also called missing', async () => {
    fresh()
    const held = await stop(`x\n<walnut-card thread="${FENCE}" state="finished"/>`)
    expect(held.decision).toBe('block')
    expect(held.reason).toBe(`Walnut: a card line of your reply was not read: ${FENCE}: state is working, waiting, answered, done, needs, not "finished". Its form: ${CARD_TAG_FORM} ${cardStopEnd(1)}`)
    expect(held.reason).not.toContain('holds no card line')
  })

  it('a line for a closed thread, or one that is not the task\'s, holds no turn, alone or beside a line that is missing', async () => {
    fresh()
    // Nothing to write in its place: sent back alone, the session could only answer with chat text.
    const alone = await stop(`x\n${cardTagLine(FENCE, 'working')}\n${cardTagLine(SHED, 'done')}\n${cardTagLine('th-0000000000ff')}`)
    expect(JSON.stringify(alone)).not.toContain('card line')
    resetHeldCards()
    fresh()
    const held = await stop(`x\n${cardTagLine(SHED, 'done')}\n${cardTagLine('th-0000000000ff')}`)
    expect(held.decision).toBe('block')
    expect(held.reason).toContain(`your reply holds no card line for thread ${FENCE} `)
    expect(held.reason).not.toContain(SHED)
    expect(held.reason).not.toContain('th-0000000000ff')
    expect(held.reason?.endsWith(cardStopEnd(1))).toBe(true)
    resetHeldCards()
  })

  // 2026-11-26, real use: sessions with no thread id at hand wrote thread="none" or a placeholder,
  // and were held for a line they had no id to write.
  it('a line that names no thread at all holds no turn, alone or beside a line that is missing', async () => {
    fresh()
    const alone = await stop(`x\n${cardTagLine(FENCE, 'working')}\n<walnut-card thread="none" state="answered"/>\n<walnut-card thread="th-placeholder" state="done"/>`)
    expect(JSON.stringify(alone)).not.toContain('card line')
    resetHeldCards()
    fresh()
    const held = await stop('x\n<walnut-card thread="none" state="answered"/>')
    expect(held.decision).toBe('block')
    expect(held.reason).toContain(`your reply holds no card line for thread ${FENCE} `)
    expect(held.reason).not.toContain('named no thread')
    expect(held.reason).not.toContain('was not read')
    // Nothing was written from it.
    expect((await threadOf(FENCE)).state).toBe((fixture().find((t) => t.id === FENCE)!).state)
    resetHeldCards()
  })

  it('a message of his still waiting in the session\'s queue owes no line yet', async () => {
    fresh()
    const record = await getSessionByClaudeId(SID)
    const prepared = await prepareHintedSend(SID, record, 'Also: paint the bench.', { sentBy: 'person' })
    await sendMessageToSession(SID, 'Also: paint the bench.', { source: 'ui', taskId: record?.taskId, enqueueMessage: prepared.enqueueText, hinted: true })
    await prepared.commit()
    bench = /th-[0-9a-f]{6,32}/.exec(prepared.enqueueText)![0]
    expect((await getQueue(SID)).length).toBe(1)
    // The turn that ends never read it: only the fence is owed.
    const waiting = await stop('x')
    expect(waiting.reason).toContain(cardTagLine(FENCE))
    expect(waiting.reason).not.toContain(bench)
    // The CLI takes the line: the next turn's end owes it a line.
    const rows = await markNextProcessing(SID)
    await removeProcessed(SID, rows.map((r) => r.id))
    fresh()
    const read = await stop('x')
    expect(read.reason).toContain(cardTagLine(bench))
    expect(read.reason).toContain(cardTagLine(FENCE))
    expect(read.reason).toMatch(/^Walnut, on the card lines of your reply:\n- /)
    // Both lines given: nothing is held.
    fresh()
    expect(JSON.stringify(await stop(`x\n${cardTagLine(FENCE, 'working')}\n${cardTagLine(bench, 'working')}`))).not.toContain('card line')
    resetHeldCards()
  })

  it('a decision the store refuses holds no turn; the turn\'s end writes nothing of it and tells the store\'s own words', async () => {
    fresh()
    const before = await threadOf(GATE)
    // No kind: the store hands him only what is his (user-kind.ts), and says so in its own words.
    const line = `<walnut-card thread="${GATE}" state="needs" ask="Which way should the gate swing?" summary="${PRICED}" options="Inward; Outward"/>`
    const others = `${cardTagLine(FENCE, 'working')}\n${cardTagLine(bench, 'working')}`
    expect(JSON.stringify(await stop(`x\n${others}\n${line}`))).not.toContain('card line')
    const done = await applyReplyCards({ task: await getTask(taskId) as Task, sessionId: SID, reply: `Both ways work.\n\n${others}\n${line}` })
    expect(done.applied).not.toContain(GATE)
    const told = await noteTaken()
    expect(told).toContain(`the decision on ${GATE} was not put to him.`)
    expect(told).toContain('a question reaches the user only when it is theirs')
    // The store names thread_update's fields: the line's own names are given beside them.
    expect(told).toContain('In a card line user_kind is kind="..." and user_kind_why is why="...".')
    expect(await threadOf(GATE)).toEqual(before)
  })

  it('a good decision is written when the turn ends, and once: the same line at a later turn\'s end leaves it as it is', async () => {
    fresh()
    const line = `<walnut-card thread="${GATE}" state="needs" ask="Which way should the gate swing?" summary="${PRICED}" options="Inward; Outward" kind="irreversible" why="the hinges are welded on, so changing the swing later means a new gate"/>`
    const others = `${cardTagLine(FENCE, 'working')}\n${cardTagLine(bench, 'working')}`
    expect(JSON.stringify(await stop(`x\n${others}\n${line}`))).not.toContain('card line')
    expect((await threadOf(GATE)).state).not.toBe('needs')
    const task = await getTask(taskId) as Task
    const done = await applyReplyCards({ task, sessionId: SID, reply: `Both ways work.\n\n${others}\n${line}` })
    expect(refusedNotWritten(done.refused)).toEqual([])
    expect(done.applied).toContain(GATE)
    const asked = await threadOf(GATE)
    expect(asked).toMatchObject({ state: 'needs', ask: 'Which way should the gate swing?' })
    expect(asked.options?.map((o) => o.label)).toEqual(['Inward', 'Outward'])
    fresh()
    const again = await applyReplyCards({ task, sessionId: SID, reply: `Both ways work.\n\n${line}` })
    expect(refusedNotWritten(again.refused)).toEqual([])
    expect((await threadOf(GATE)).updatedAt).toBe(asked.updatedAt)
    // So the status question is not told that a decision went unwritten.
    expect(linesThatAsked(taskId).has(GATE)).toBe(false)
  })

  it('a line given before the hold still counts when the turn ends on other words', async () => {
    fresh()
    // The reply held the seeds line; it was sent back for the fence, and the turn then ended on the fence line alone.
    await stop(`x\n<walnut-card thread="${SEEDS}" state="waiting" summary="The supplier answers on Friday."/>`)
    const task = await getTask(taskId) as Task
    const done = await applyReplyCards({ task, sessionId: SID, reply: `<walnut-card thread="${FENCE}" state="answered" summary="Larch, two metres."/>` })
    expect(done.applied.sort()).toEqual([FENCE, SEEDS].sort())
    expect(await threadOf(SEEDS)).toMatchObject({ state: 'pending', reply: 'The supplier answers on Friday.' })
    expect(await threadOf(FENCE)).toMatchObject({ state: 'answered', reply: 'Larch, two metres.', by: `task:${taskId}` })
  })

  it('the status question after that turn asks only about the threads no line spoke for', async () => {
    await settleStatusQuestion(SID, 10_000)
    const fake = fakeSession(() => 'FOR_USER_STATE: working\nFOR_USER_NOW: Building the fence.')
    expect(await askStatus(taskId, SID, Date.now())).toBe(true)
    const q = fake.askSideQuestion.mock.calls[0][0] as string
    // The seeds thread's line was written from the reply: it is not listed.
    expect(q).not.toContain('"Spring seed order"')
    // The bench thread got no line this turn: it is still asked. (The fence thread, spoken for too,
    // is named only as a subject that untitled thread may belong to.)
    expect(q).toContain('t1 "Also: paint the bench." (working, he wrote in')
    expect(q).not.toMatch(/t1 "Orchard fence"/)
    // Switch off: every open thread is asked again.
    await settleStatusQuestion(SID, 10_000)
    await setTag(false)
    fake.askSideQuestion.mockClear()
    expect(await askStatus(taskId, SID, Date.now())).toBe(true)
    const all = fake.askSideQuestion.mock.calls[0][0] as string
    expect(all).toContain('"Orchard fence"')
    expect(all).toContain('"Spring seed order"')
  })

  it('the turn\'s end waits a moment for a check still running, and what a check holds after that is dropped', async () => {
    await settleStatusQuestion(SID, 10_000)
    await setTag(true)
    fresh()
    const task = await getTask(taskId) as Task
    const seeds = (summary: string) => readCardTags(`<walnut-card thread="${SEEDS}" state="working" summary="${summary}"/>`).cards
    // A check that outlived its three seconds ends a moment later, holding the line it read.
    const turn = {}
    let finish = () => {}
    noteStopCheck(SID, turn, new Promise<void>((r) => { finish = r }))
    setTimeout(() => { holdCards(SID, seeds('The first crate arrived.'), Date.now(), turn); finish() }, 150)
    const done = await applyReplyCards({ task, sessionId: SID, reply: 'The crate is in.' })
    expect(done.applied).toContain(SEEDS)
    expect((await threadOf(SEEDS)).reply).toBe('The first crate arrived.')
    // One that never ends in time: the turn's end goes on without it, and its late hold is not the next turn's.
    const late = {}
    let end = () => {}
    // It ends only after the turn's end returned: only the turn's own short wait can let it go on.
    noteStopCheck(SID, late, new Promise<void>((r) => { end = r }))
    expect((await applyReplyCards({ task, sessionId: SID, reply: 'Nothing new.' })).applied).toEqual([])
    holdCards(SID, seeds('A line from the turn before.'), Date.now(), late)
    end()
    expect((await applyReplyCards({ task, sessionId: SID, reply: 'Nothing new.' })).applied).toEqual([])
    expect((await threadOf(SEEDS)).reply).toBe('The first crate arrived.')
  })

  // Review 2026-11-25: a refusal left its mark for a day and nothing took it off, so with the
  // reminder on the thread was asked about at every turn.
  it('a decision refused once and written at the next turn leaves no mark; nor does a thread closed or gone since', async () => {
    fresh()
    const task = await getTask(taskId) as Task
    const bare = `<walnut-card thread="${SEEDS}" state="needs" ask="Which supplier for the spring seeds?" summary="${PRICED}" options="Larch Seeds; Oak Seeds"/>`
    const refused = await applyReplyCards({ task, sessionId: SID, reply: `Two suppliers carry them.\n\n${bare}` })
    expect(refused.refused.map((r) => r.thread)).toContain(SEEDS)
    expect(linesThatAsked(taskId).has(SEEDS)).toBe(true)
    // Its refusal is told at once, in one note with the store's reason (reply-card-told.ts), and on no row.
    expect(await noteTaken()).toContain(`the decision on ${SEEDS} was not put to him.`)
    expect(refusedRowsFor(taskId, SID).has(SEEDS)).toBe(false)
    const good = `<walnut-card thread="${SEEDS}" state="needs" ask="Which supplier for the spring seeds?" summary="${PRICED}" options="Larch Seeds; Oak Seeds" kind="spending" why="Oak Seeds costs twice the budget he set"/>`
    const done = await applyReplyCards({ task, sessionId: SID, reply: `Two suppliers carry them.\n\n${good}` })
    expect(refusedNotWritten(done.refused)).toEqual([])
    expect(await threadOf(SEEDS)).toMatchObject({ state: 'needs', ask: 'Which supplier for the spring seeds?' })
    expect(linesThatAsked(taskId).has(SEEDS)).toBe(false)
    // Written now: the refusal of the turn before is no news, and rides no more.
    expect(refusedRowsFor(taskId, SID).has(SEEDS)).toBe(false)

    // A mark on a thread closed since, or on one that is gone, is forgotten when the question reads the threads.
    const GONE = 'th-0dd0dd01'
    noteLineAsks(taskId, [FENCE, GONE], [])
    await writeThreadsFor(taskId, (cur) => ({ file: { ...cur, threads: cur.threads.map((t) => (t.id === FENCE ? { ...t, closed: { how: 'acked', at: new Date().toISOString(), by: 'user' } } : t)) }, out: undefined }))
    await threadQuestionFor(task)
    expect(linesThatAsked(taskId).has(FENCE)).toBe(false)
    expect(linesThatAsked(taskId).has(GONE)).toBe(false)
  })

  it('a line that says a decision still before him is over is written as it says (2026-12-21): no hold, no refusal', async () => {
    fresh()
    // His decision put to him before this turn, by no op of this session (a thread_update of its own would stand over the line).
    await writeThreadsFor(taskId, (cur) => ({ file: { ...cur, threads: cur.threads.map((t) => (t.id === GATE ? { ...t, state: 'needs' as const, ask: 'Which way should the gate swing?', options: choiceOptions('Inward', 'Outward'), reply_sid: undefined } : t)) }, out: undefined }))
    const line = `<walnut-card thread="${GATE}" state="answered" summary="He chose inward; the gate is hung and swings inward now."/>`
    const held = await stop(`The gate swings inward now.\n\n${line}`)
    expect(held.reason ?? '').not.toContain('waits on his decision')
    const end = await applyReplyCards({ task: await getTask(taskId) as Task, sessionId: SID, reply: `The gate swings inward now.\n\n${line}` })
    expect(end.refused.filter((r) => r.thread === GATE)).toEqual([])
    expect((await threadOf(GATE)).state).toBe('answered')
  })

  it('a close line the store refuses is told in the line\'s own words after the turn; one that quotes him closes when the turn ends', async () => {
    fresh()
    const record = await getSessionByClaudeId(SID)
    // A question of his nobody answered yet: nothing he reacted to, so only his own words close its thread.
    const asked = await prepareHintedSend(SID, record, 'Is the bench paint dry enough to sit on yet?', { sentBy: 'person' })
    await asked.commit()
    const paint = /th-[0-9a-f]{6,32}/.exec(asked.enqueueText)![0]
    const others = [FENCE, bench].filter((id) => id !== paint).map((id) => cardTagLine(id, 'working')).join('\n')
    const wrong = `<walnut-card thread="${paint}" state="done" words="please close the bench thread now"/>`
    expect(JSON.stringify(await stop(`x\n${others}\n${wrong}`))).not.toContain('card line')
    await applyReplyCards({ task: await getTask(taskId) as Task, sessionId: SID, reply: `Closed.\n\n${others}\n${wrong}` })
    const told = refusedRowsFor(taskId, SID).get(paint) ?? ''
    expect(told).toContain(`${paint} was not closed.`)
    expect(told).toContain('words="..." quoting him exactly')
    expect((await threadOf(paint)).closed).toBeUndefined()
    // He says it, in the chat; the line quotes him.
    fresh()
    const HIS = 'Never mind the paint, it is dry, close that one.'
    const said = await prepareHintedSend(SID, record, HIS, { sentBy: 'person' })
    await said.commit()
    const filed = /th-[0-9a-f]{6,32}/.exec(said.enqueueText)![0]
    const line = `<walnut-card thread="${paint}" state="done" words="${HIS}" summary="The paint is dry; closed as he asked."/>`
    expect((await threadOf(paint)).closed).toBeUndefined()
    const end = await applyReplyCards({ task: await getTask(taskId) as Task, sessionId: SID, reply: `Closed.\n\n${[paint, FENCE, bench].includes(filed) ? '' : `${cardTagLine(filed, 'working')}\n`}${line}` })
    // His own message's thread joins the one it closes, so its line has nothing left to write; the closing line itself is taken.
    expect(refusedNotWritten(end.refused).filter((r) => r.thread === paint)).toEqual([])
    const closed = await threadOf(paint)
    expect(closed.closed).toBeDefined()
    expect(closed.reply).toBe('The paint is dry; closed as he asked.')
    expect(closed.messages.some((m) => m.text === HIS)).toBe(true)
  })
})

// 2026-11-29: about a hundred turn ends in a day wrote card lines with no Stop check before them (the
// hook ran out of time on a long transcript), and nothing in the log said so; and the row of a turn's
// end named only the threads its lines changed, so a line that repeated a thread's state read as no line.
describe('the turn ends the log can count', () => {
  it('card lines with no check before the turn\'s end leave one row; the applied row names every thread its lines named', async () => {
    await setTag(true)
    fresh()
    const { log } = await import('../../src/logging/index.js')
    const info = vi.spyOn(log.task, 'info')
    const rows = (msg: string) => info.mock.calls.filter((c) => c[0] === msg).map((c) => c[1] as Record<string, unknown>)
    const GAP = 'reply card lines: no stop check this turn'
    const APPLIED = 'reply card lines applied'
    try {
      const task = await getTask(taskId) as Task
      // SEEDS waits on his decision: a working line says nothing new of it, so it changes nothing.
      const reply = `Still with him.\n\n${cardTagLine(SEEDS, 'working')}`
      // No check this turn (a hook the CLI cut off, an older hook): the gap is logged.
      const first = await applyReplyCards({ task, sessionId: SID, reply })
      expect(rows(GAP)).toEqual([{ taskId, sessionId: SID, lines: 1 }])
      expect(first.applied).not.toContain(SEEDS)
      expect(rows(APPLIED).at(-1)).toMatchObject({ named: [SEEDS], applied: first.applied })
      // The same turn with its check before the end: no gap row, the same names.
      info.mockClear()
      fresh()
      await stop(`x\n\n${cardTagLine(SEEDS, 'working')}`)
      await applyReplyCards({ task, sessionId: SID, reply })
      expect(rows(GAP)).toEqual([])
      expect(rows(APPLIED).at(-1)).toMatchObject({ named: [SEEDS] })
      // A reply with no card line is no gap.
      info.mockClear()
      fresh()
      await applyReplyCards({ task, sessionId: SID, reply: 'Nothing new.' })
      expect(rows(GAP)).toEqual([])
    } finally {
      info.mockRestore()
    }
  })
})
