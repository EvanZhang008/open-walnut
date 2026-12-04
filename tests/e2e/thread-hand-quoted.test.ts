/**
 * Work handed on with his own words takes the thread those words are on, on a real server
 * (experiment threads_hand_quoted; src/core/org/thread-hand-quote.ts, thread-hand-quote-settle.ts,
 * thread-handoff-run.ts handOffThread). A lead passes his words to the task doing the work, quoting him,
 * and names no thread. The send lists the task on each thread it quotes him from; at the lead's turn
 * end, once its reply's card lines are written, a thread the turn left to the one task quoted to goes
 * on as if named. Nothing moves before the lead's own reply is read.
 *
 *   Orchard VP - "Mend the orchard fence" (Threads on), "Oil the orchard gate" (no Threads),
 *                "Sweep the orchard shed" (Threads on)
 *   Walnut VP  - "Book the cider press" (another lead's team), "Label the cider bottles" (Threads on)
 *
 *   1. off: today's guess, and the turn end changes nothing; on with "each question" off: the same;
 *   2. the production order: his burst opens two threads, the lead quotes both to one task, its reply
 *      gives holding lines: both are on the task after the turn end, gone from the lead; a second turn
 *      end moves nothing more;
 *   2b. the same order when its reply merges one of the two into the other: the kept thread carries
 *      both marks and goes; nothing of the subject is left open on the lead;
 *   3. the lead answers him itself and quotes him to a helper: its answer stands on its card, the helper
 *      is listed; the same words to two tasks: both listed, the card stays; a needs line in the same
 *      turn: it stays; no card line for it: it waits for the turn's answered check and moves only on its verdict, else stays
 *      listed (tests/e2e/thread-hand-quoted-plain.test.ts runs the answered check itself);
 *   4. a task that keeps no Threads: listed, stays; a task of another lead's team: the follow pass
 *      leaves it while it is marked, and the turn end sends it to that lead, or keeps the lead's answer;
 *   5. a restart between the send and the turn end: the follow pass drops the mark and moves
 *      nothing (no answered check judged it); a mark past its longest life is dropped too;
 *   6. task_start quoting him: the same; a thread waiting on his decision stays.
 *
 * What's real: server, task store, threads store, the message and start routes, the turn-end path
 * (the session result event, the hooks, the card write), the thread follow rule (its loop runs, and
 * the cross-team cases run a pass between the send and the turn end, as its 5 s debounce does). Mocked: constants, the daemon (MockDaemon),
 * the CLI; the leads' own sessions take no queued row (the test plays their turns).
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import type { Server } from 'node:http'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-thread-hand-quoted'))

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { sessionRunner } from '../../src/providers/claude-code-session.js'
import { createMockDaemon, type MockDaemon } from '../helpers/mock-daemon.js'
import { addTask, updateTaskRaw } from '../../src/core/task-manager.js'
import { createSessionRecord, getSessionByClaudeId, updateSessionRecord } from '../../src/core/session-tracker.js'
import { ensureMainTask, ensureProjectLead } from '../../src/core/org/org-store.js'
import { fileThreadMessage, readThreads, setThreadAnswers, threadTaskIds } from '../../src/core/org/threads-store.js'
import { runThreadFollowPass } from '../../src/core/org/thread-follow.js'
import { handOffLine, type HandOffResult } from '../../src/core/org/thread-handoff.js'
import { oneIdNow } from '../../src/core/org/thread-one-id.js'
import { eachQuestionNow } from '../../src/core/org/thread-question.js'
import { handQuotedOn } from '../../src/core/org/thread-hand-quote.js'
import { replyTagNow } from '../../src/core/org/reply-card-switch.js'
import { threadsKeptNow } from '../../src/core/org/threads-kept.js'
import { QUOTE_MARK_MAX_MS, QUOTE_SETTLE_AFTER_MS } from '../../src/core/org/thread-hand-quote-settle.js'
import { cardsWritten } from '../../src/core/sessions/status-thread-carded.js'
import { cardTagLine } from '../../src/lib/card-tag.js'
import { bus, EventNames } from '../../src/core/event-bus.js'
import type { OrgThread } from '../../src/core/org/threads-model.js'

let server: Server
let daemon: MockDaemon
let port: number
const MOCK_CLI = path.resolve(import.meta.dirname, '../providers/mock-claude.mjs')

type Node = { taskId: string; sid: string }
let vp: Node
let walnut: Node
let fence: Node
let gate: Node
let shed: Node
let press: Node
let bottles: Node
const queued = new Map<string, string[]>()
const LEADS = new Set<string>()

async function startSessionFor(taskId: string, project: string): Promise<string> {
  const sid = (await sessionRunner.startSession({ taskId, cwd: WALNUT_HOME, message: 'Ready', project, preassignedSessionId: randomUUID() })).claudeSessionId
  await vi.waitFor(async () => {
    expect((await getSessionByClaudeId(sid))?.process_status).toMatch(/idle|stopped/)
  }, { timeout: 20_000 })
  return sid
}

/** A lead's session the test plays itself: no CLI takes its rows, its turns end when the test says so. */
async function leadSession(taskId: string, project: string): Promise<string> {
  const sid = randomUUID()
  await createSessionRecord(sid, taskId, project, WALNUT_HOME)
  await updateSessionRecord(sid, { process_status: 'stopped' })
  LEADS.add(sid)
  return sid
}

async function api<T = Record<string, unknown>>(method: string, p: string, body?: unknown, callerSid?: string): Promise<{ status: number; json: T }> {
  const res = await fetch(`http://127.0.0.1:${port}${p.startsWith('/api/') ? '' : '/api/v1'}${p}`, {
    method,
    headers: { 'content-type': 'application/json', ...(callerSid ? { 'x-walnut-caller-sid': callerSid } : {}) },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  })
  return { status: res.status, json: await res.json().catch(() => ({})) as T }
}

/** `each`: threads_each_question, which the experiment needs (its answered check keeps a plain-words answer). */
async function flags(quoted: boolean, each = true): Promise<void> {
  expect((await api('PUT', '/api/config', { experimental: { threads_one_id: true, threads_hand_quoted: quoted, threads_each_question: each, threads_reply_tag: true, threads_kept_by_walnut: true } })).status).toBe(200)
  await vi.waitFor(() => { expect(oneIdNow()).toBe(true); expect(replyTagNow()).toBe(true); expect(threadsKeptNow()).toBe(true); expect(eachQuestionNow()).toBe(each) }, { timeout: 30_000, interval: 100 })
}

/** His message in a lead's chat, filed on its Threads as Walnut files what he types. */
async function hisWords(text: string, node: Node = vp): Promise<OrgThread> {
  return (await fileThreadMessage(node.taskId, { text, via: 'chat', sid: node.sid, at: new Date().toISOString() })).thread
}

/** The lead answered everything of his: nothing waits, so the next scenario starts clean. */
async function answerAll(node: Node = vp): Promise<void> {
  const answers = new Map<string, { text: string; at: string }>()
  for (const t of (await readThreads(node.taskId)).threads) for (const m of t.messages) if (!m.answer) answers.set(m.id, { text: 'The orchard team has it.', at: new Date(Date.now() - 1000).toISOString() })
  if (answers.size) await setThreadAnswers(node.taskId, answers)
}

type Sent = { requestId?: string; thread_handoff?: HandOffResult }
/** A send from a lead's session (each sender may send ten in a minute: the second lead sends some). */
const send = (to: string, text: string, from: Node = vp) =>
  api<Sent>('POST', '/messages', { to, title: 'His ask', text }, from.sid)

/** The lead's turn ends with this reply, as the runner says it: the hooks write its lines, then settle. */
function turnEnds(node: Node, reply: string): void {
  bus.emit(EventNames.SESSION_RESULT, { sessionId: node.sid, taskId: node.taskId, result: reply, isError: false }, ['main-ai', 'session-runner'], { source: 'session-runner' })
}

async function copiesOf(id: string): Promise<{ open: string[]; closed: string[] }> {
  const out = { open: [] as string[], closed: [] as string[] }
  for (const node of await threadTaskIds()) {
    for (const t of (await readThreads(node)).threads) if (t.id === id) (t.closed ? out.closed : out.open).push(node)
  }
  return out
}

const on = async (id: string, node: Node = vp) => (await readThreads(node.taskId)).threads.find((t) => t.id === id)!
/** The turn end took the thread's quoted hand-off marks off: it was settled, whichever way. */
const settled = async (id: string, node: Node = vp) => { await vi.waitFor(async () => { expect((await on(id, node)).handQuoted).toBeUndefined() }, { timeout: 30_000, interval: 200 }) }
const working = (id: string) => `<walnut-card thread="${id}" state="working" summary="The task is on it."/>`

beforeAll(async () => {
  await fs.mkdir(WALNUT_HOME, { recursive: true })
  daemon = await createMockDaemon()
  sessionRunner.setTestDaemonUrl(`ws://127.0.0.1:${daemon.port}`)
  daemon.setCliCommand(MOCK_CLI)
  // The leads' sessions are played by the test: a row queued for one (a status question) waits there.
  const real = sessionRunner.processNext.bind(sessionRunner)
  vi.spyOn(sessionRunner as unknown as { processNext(sessionId: string, mode?: string): Promise<void> }, 'processNext')
    .mockImplementation(async (sid: string, mode?: string) => (LEADS.has(sid) ? undefined : (real as (s: string, m?: string) => Promise<void>)(sid, mode)))
  server = await startServer({ port: 0, dev: true })
  port = (server.address() as { port: number }).port
  await ensureMainTask()
  const vpTask = await ensureProjectLead('Orchard')
  const walnutTask = await ensureProjectLead('Walnut')
  const child = async (title: string, threadsOn: boolean, project = 'Orchard', parent: string | undefined = vpTask.id) => {
    const id = (await addTask({ title, project, ...(parent ? { parent_task_id: parent } : {}) })).task.id
    await updateTaskRaw(id, { ...(threadsOn ? { threads_on: true } : {}), phase: 'IN_PROGRESS' } as never, { emitEvent: true })
    return id
  }
  const fenceId = await child('Mend the orchard fence', true)
  const gateId = await child('Oil the orchard gate', false)
  const shedId = await child('Sweep the orchard shed', true)
  const pressId = await child('Book the cider press', false, 'Walnut', undefined)
  const bottlesId = await child('Label the cider bottles', true, 'Walnut', walnutTask.id)
  vp = { taskId: vpTask.id, sid: await leadSession(vpTask.id, 'Orchard') }
  walnut = { taskId: walnutTask.id, sid: await leadSession(walnutTask.id, 'Walnut') }
  fence = { taskId: fenceId, sid: await startSessionFor(fenceId, 'Orchard') }
  gate = { taskId: gateId, sid: await startSessionFor(gateId, 'Orchard') }
  shed = { taskId: shedId, sid: await startSessionFor(shedId, 'Orchard') }
  press = { taskId: pressId, sid: await startSessionFor(pressId, 'Walnut') }
  bottles = { taskId: bottlesId, sid: await startSessionFor(bottlesId, 'Walnut') }
  bus.subscribe('test-thread-hand-quoted', (event) => {
    const d = event.data as { sessionId: string; message?: string }
    queued.set(d.sessionId, [...(queued.get(d.sessionId) ?? []), d.message ?? ''])
  }, { global: true, interest: [EventNames.SESSION_MESSAGE_QUEUED] })
}, 180_000)

afterAll(async () => {
  bus.unsubscribe('test-thread-hand-quoted')
  sessionRunner.setTestDaemonUrl(undefined)
  await stopServer()
  await daemon?.stop()
  vi.restoreAllMocks()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
}, 60_000)

describe('switch off', () => {
  it('the send guesses as today, and the turn end changes nothing', async () => {
    await flags(false)
    const filed = await hisWords('Please paint the orchard gate green before spring.')
    const sent = await send(fence.taskId, 'He asked: "Please paint the orchard gate green before spring." It is yours.')
    expect(sent.status).toBe(202)
    expect(sent.json.thread_handoff).toEqual({ moved: [], linked: [{ id: filed.id, title: filed.title, guessed: { was: [] } }] })
    expect((await on(filed.id)).handQuoted).toBeUndefined()
    expect((queued.get(fence.sid) ?? []).find((m) => m.includes('paint the orchard gate green'))).not.toContain('This work is')
    turnEnds(vp, `Passed to the fence task.\n\n${working(filed.id)}`)
    await vi.waitFor(async () => { expect((await on(filed.id)).state).toBe('working') }, { timeout: 30_000, interval: 200 })
    expect(await copiesOf(filed.id)).toEqual({ open: [vp.taskId], closed: [] })
    await answerAll()
  }, 60_000)

  it('on, with "each question" off: exactly as the switch off (no answered check could keep a plain answer)', async () => {
    await flags(true, false)
    expect(await handQuotedOn()).toBe(false)
    const filed = await hisWords('Please wax the cider barrels before the frost.', walnut)
    const sent = await send(bottles.taskId, 'He asked: "Please wax the cider barrels before the frost." It is yours.', walnut)
    expect(sent.status).toBe(202)
    expect(sent.json.thread_handoff).toEqual({ moved: [], linked: [{ id: filed.id, title: filed.title, guessed: { was: [] } }] })
    expect((await on(filed.id, walnut)).handQuoted).toBeUndefined()
    expect((queued.get(bottles.sid) ?? []).find((m) => m.includes('wax the cider barrels'))).not.toContain('This work is')
    turnEnds(walnut, `Passed to the bottles task.\n\n${working(filed.id)}`)
    await vi.waitFor(async () => { expect((await on(filed.id, walnut)).state).toBe('working') }, { timeout: 30_000, interval: 200 })
    expect(await copiesOf(filed.id)).toEqual({ open: [walnut.taskId], closed: [] })
    await answerAll(walnut)
  }, 60_000)
})

describe('the production order: a burst of two threads quoted to one task', () => {
  it('the send lists the task on both and moves nothing; the turn end with holding lines moves both', async () => {
    await flags(true)
    const a = await hisWords('Which apple trees need pruning this week?')
    const b = await hisWords('Is the orchard ladder back from the neighbour?')
    expect(a.id).not.toBe(b.id)
    const sent = await send(fence.taskId, 'He asked two things: "Which apple trees need pruning this week?" and "Is the orchard ladder back from the neighbour?"')
    expect(sent.status).toBe(202)
    expect(sent.json.thread_handoff?.moved).toEqual([])
    expect(sent.json.thread_handoff?.linked.map((l) => [l.id, l.quoted]).sort()).toEqual([[a.id, true], [b.id, true]].sort())
    expect(handOffLine(sent.json.thread_handoff)).toContain('When your turn ends it goes with the work as if you had named it')
    for (const t of [a, b]) {
      expect(await copiesOf(t.id)).toEqual({ open: [vp.taskId], closed: [] })
      expect((await on(t.id)).tasks).toEqual([fence.taskId])
      expect((await on(t.id)).handQuoted?.map((m) => m.task)).toEqual([fence.taskId])
    }
    // The handing message says what holds either way: the thread lists the task, and may come to it.
    await vi.waitFor(() => {
      const handing = (queued.get(fence.sid) ?? []).find((m) => m.includes('He asked two things'))
      expect(handing).toContain(`This work is the user's thread ${a.id}`)
      expect(handing).toContain('If it comes to your Threads, Walnut tells you')
    }, { timeout: 30_000, interval: 250 })
    turnEnds(vp, `I passed both to the fence task.\n\n${working(a.id)}\n${working(b.id)}`)
    for (const t of [a, b]) {
      await vi.waitFor(async () => { expect(await copiesOf(t.id)).toEqual({ open: [fence.taskId], closed: [vp.taskId] }) }, { timeout: 30_000, interval: 200 })
      expect((await readThreads(fence.taskId)).threads.find((x) => x.id === t.id)?.movedFrom).toMatchObject({ task: vp.taskId, kind: 'hand' })
      expect((await readThreads(fence.taskId)).threads.find((x) => x.id === t.id)?.handQuoted).toBeUndefined()
    }
    // A second turn end of the lead moves nothing more.
    turnEnds(vp, 'Nothing new.')
    for (const t of [a, b]) expect(await copiesOf(t.id)).toEqual({ open: [fence.taskId], closed: [vp.taskId] })
    await answerAll()
  }, 90_000)
})

describe('the production order with its merge: the reply folds the burst into one thread', () => {
  it('both quoted to one task, the reply merges one into the other with a holding line: one thread is on the task after the turn end, none on the lead', async () => {
    const older = await hisWords('Count the windfall apples under the old tree today.')
    const newer = await hisWords('And sort the windfall apples by size for the press.')
    expect(older.id).not.toBe(newer.id)
    const sent = await send(fence.taskId, 'He wrote: "Count the windfall apples under the old tree today." and "And sort the windfall apples by size for the press." Yours.')
    expect(sent.json.thread_handoff?.linked.map((l) => l.id).sort()).toEqual([older.id, newer.id].sort())
    await runThreadFollowPass()
    turnEnds(vp, `Both are one job; the fence task counts and sorts them.\n\n<walnut-card thread="${newer.id}" merge="${older.id}"/>\n${working(older.id)}`)
    await vi.waitFor(async () => { expect(await copiesOf(older.id)).toEqual({ open: [fence.taskId], closed: [vp.taskId] }) }, { timeout: 30_000, interval: 200 })
    // The merged-away thread is a closed record on the lead pointing at the kept one.
    expect((await on(newer.id)).closed).toBeDefined()
    expect((await on(newer.id)).mergedInto?.id).toBe(older.id)
    const kept = (await readThreads(fence.taskId)).threads.find((t) => t.id === older.id)!
    expect(kept.messages.map((m) => m.text)).toEqual(['Count the windfall apples under the old tree today.', 'And sort the windfall apples by size for the press.'])
    expect(kept.handQuoted).toBeUndefined()
    await answerAll()
  }, 90_000)

  it('only the newer quoted, merged into the older one: the kept thread takes its mark and goes', async () => {
    const older = await hisWords('Count the cider bottles in the cellar today.', walnut)
    const newer = await hisWords('And label the cider bottles by pressing date.', walnut)
    const sent = await send(bottles.taskId, 'He wrote: "And label the cider bottles by pressing date." Yours.', walnut)
    expect(sent.json.thread_handoff?.linked.map((l) => l.id)).toEqual([newer.id])
    turnEnds(walnut, `Both are one job; the bottles task counts and labels them.\n\n<walnut-card thread="${newer.id}" merge="${older.id}"/>\n${working(older.id)}`)
    await vi.waitFor(async () => { expect(await copiesOf(older.id)).toEqual({ open: [bottles.taskId], closed: [walnut.taskId] }) }, { timeout: 30_000, interval: 200 })
    expect((await on(newer.id, walnut)).mergedInto?.id).toBe(older.id)
    await answerAll(walnut)
  }, 90_000)
})

describe('what the lead\'s own turn says wins', () => {
  it('the lead answers him itself and quotes him to a helper: its answer stands on its card, the helper is listed', async () => {
    const a = await hisWords('Why did the fence post rot? Also have the shed task store the spare posts.')
    const sent = await send(shed.taskId, 'Your part is only storing the spare posts. He wrote: "Why did the fence post rot? Also have the shed task store the spare posts."')
    expect(sent.json.thread_handoff?.linked).toEqual([{ id: a.id, title: a.title, quoted: true }])
    turnEnds(vp, `The post rotted because it stood in wet clay without gravel under it.\n\n<walnut-card thread="${a.id}" state="answered" summary="The post rotted in wet clay with no gravel under it; the shed task stores the spare posts."/>`)
    await settled(a.id)
    const t = await on(a.id)
    expect(t.state).toBe('answered')
    expect(t.tasks).toEqual([shed.taskId])
    expect(await copiesOf(a.id)).toEqual({ open: [vp.taskId], closed: [] })
    await answerAll()
  }, 60_000)

  it('the same words sent to two tasks: both are listed and the card stays with the lead', async () => {
    const a = await hisWords('Mend the fence and also tidy the shed before Sunday.')
    expect((await send(shed.taskId, 'Your part: the shed only. He wrote: "Mend the fence and also tidy the shed before Sunday."')).json.thread_handoff?.linked.map((l) => l.id)).toEqual([a.id])
    expect((await send(fence.taskId, 'The main work. He wrote: "Mend the fence and also tidy the shed before Sunday."')).json.thread_handoff?.linked.map((l) => l.id)).toEqual([a.id])
    turnEnds(vp, `Both tasks have it.\n\n${working(a.id)}`)
    await settled(a.id)
    expect([...((await on(a.id)).tasks ?? [])].sort()).toEqual([fence.taskId, shed.taskId].sort())
    expect(await copiesOf(a.id)).toEqual({ open: [vp.taskId], closed: [] })
    await answerAll()
  }, 60_000)

  it('a needs line in the same turn: it stays, asking him', async () => {
    const a = await hisWords('Should we buy new netting for the cherry trees?')
    await send(fence.taskId, 'Price the netting. He asked: "Should we buy new netting for the cherry trees?"')
    turnEnds(vp, `Two nettings fit.\n\n<walnut-card thread="${a.id}" state="needs" title="Cherry netting" ask="Fine netting or coarse netting?" summary="The fine netting keeps small birds out and costs more; the coarse one lasts longer." options="Fine netting; Coarse netting" kind="spending" why="The netting is bought with real money"/>`)
    await settled(a.id)
    expect((await on(a.id)).state).toBe('needs')
    expect(await copiesOf(a.id)).toEqual({ open: [vp.taskId], closed: [] })
    await answerAll()
  }, 60_000)

  it('no card line for it in the turn: the turn end leaves it marked; with no answered check for that turn, the follow pass drops the mark once old enough, and it stays listed (no verdict, no move)', async () => {
    const other = await hisWords('Water the young pear trees on Monday.')
    const a = await hisWords('Stake the young plum trees by the gate.')
    await send(fence.taskId, 'He wrote: "Stake the young plum trees by the gate." Yours.')
    turnEnds(vp, `Handed the plum trees to the fence task; I water the pears myself.\n\n${working(other.id)}`)
    // The turn end wrote its one line, then settled what it could: a thread no line spoke for waits.
    await vi.waitFor(async () => { expect((await on(other.id)).state).toBe('working') }, { timeout: 30_000, interval: 200 })
    expect(await cardsWritten(vp.sid)).toBe(true)
    expect(await copiesOf(a.id)).toEqual({ open: [vp.taskId], closed: [] })
    expect((await on(a.id)).handQuoted?.map((m) => m.task)).toEqual([fence.taskId])
    // The leads' status questions are never answered here, so no answered check runs: nothing judged it.
    await runThreadFollowPass()
    expect(await copiesOf(a.id)).toEqual({ open: [vp.taskId], closed: [] })
    await runThreadFollowPass({ now: Date.now() + QUOTE_SETTLE_AFTER_MS + 1000 })
    expect(await copiesOf(a.id)).toEqual({ open: [vp.taskId], closed: [] })
    expect((await on(a.id)).handQuoted).toBeUndefined()
    expect((await on(a.id)).tasks).toEqual([fence.taskId])
    // The lead decided nothing there: nothing pins it (review 2026-12-04, M1).
    expect((await on(a.id)).quoteKept).toBeUndefined()
    await answerAll()
  }, 60_000)
})

describe('where the named path sends it at the turn end', () => {
  it('a task that keeps no Threads: listed, and it stays', async () => {
    const a = await hisWords('Oil the hinges of the orchard gate, they squeak.')
    const sent = await send(gate.taskId, 'He wrote: "Oil the hinges of the orchard gate, they squeak." Yours.')
    expect(sent.json.thread_handoff?.linked).toEqual([{ id: a.id, title: a.title, quoted: true }])
    // No line for a task that keeps no Threads: it never comes to its Threads.
    expect((queued.get(gate.sid) ?? []).find((m) => m.includes('they squeak'))).not.toContain('This work is')
    turnEnds(vp, `With the gate task.\n\n${working(a.id)}`)
    await settled(a.id)
    expect(await copiesOf(a.id)).toEqual({ open: [vp.taskId], closed: [] })
    expect((await on(a.id)).tasks).toEqual([gate.taskId])
    await answerAll()
  }, 60_000)

  it('a task in another lead\'s team: it goes to that lead', async () => {
    const a = await hisWords('Book the cider press for the second Saturday.')
    await send(press.taskId, 'He wrote: "Book the cider press for the second Saturday." Yours.')
    // The follow pass that runs seconds after the send leaves the marked thread to the turn end.
    await runThreadFollowPass()
    expect(await copiesOf(a.id)).toEqual({ open: [vp.taskId], closed: [] })
    expect((await on(a.id)).handQuoted?.map((m) => m.task)).toEqual([press.taskId])
    turnEnds(vp, `With the press task.\n\n${working(a.id)}`)
    await vi.waitFor(async () => { expect(await copiesOf(a.id)).toEqual({ open: [walnut.taskId], closed: [vp.taskId] }) }, { timeout: 30_000, interval: 200 })
    await answerAll()
  }, 60_000)

  it('a task in another lead\'s team, and the lead answers him itself: the pass before the turn end moves nothing, and its answer stands', async () => {
    // The Walnut VP quotes him to the Orchard VP's shed task (each lead may send ten in a minute).
    const a = await hisWords('Why is the cider press booked twice? Also have the shed task clear room for the second press.', walnut)
    const sent = await send(shed.taskId, 'Your part: clear the room only. He wrote: "Why is the cider press booked twice? Also have the shed task clear room for the second press."', walnut)
    expect(sent.status).toBe(202)
    expect(sent.json.thread_handoff?.linked).toEqual([{ id: a.id, title: a.title, quoted: true }])
    await runThreadFollowPass()
    expect(await copiesOf(a.id)).toEqual({ open: [walnut.taskId], closed: [] })
    turnEnds(walnut, `It was booked twice because both orchards asked for the same Saturday.\n\n<walnut-card thread="${a.id}" state="answered" summary="Both orchards asked for the same Saturday; the shed task clears room for the second press."/>`)
    await settled(a.id, walnut)
    const t = await on(a.id, walnut)
    expect(t.state).toBe('answered')
    expect(t.tasks).toEqual([shed.taskId])
    expect(await copiesOf(a.id)).toEqual({ open: [walnut.taskId], closed: [] })
    // The settle kept it on the lead that answered him: the follow rule leaves it there (review 2026-12-04, C3),
    // though its one listed task works in the Orchard VP's team.
    await vi.waitFor(async () => { expect((await on(a.id, walnut)).quoteKept).toBeDefined() }, { timeout: 30_000, interval: 200 })
    await runThreadFollowPass()
    expect(await copiesOf(a.id)).toEqual({ open: [walnut.taskId], closed: [] })
    expect((await on(a.id, walnut)).state).toBe('answered')
    // Something new hands it on: the lead names it for the shed task, and it goes to that task's lead, the keep gone.
    const named = await api<Sent>('POST', '/messages', { to: shed.taskId, title: 'The press', text: 'The press booking is yours now.', thread: a.id }, walnut.sid)
    expect(named.status).toBe(202)
    await vi.waitFor(async () => { expect(await copiesOf(a.id)).toEqual({ open: [vp.taskId], closed: [walnut.taskId] }) }, { timeout: 30_000, interval: 200 })
    expect((await on(a.id, vp)).quoteKept).toBeUndefined()
    await answerAll(vp)
  }, 60_000)
})

describe('a restart between the send and the turn end', () => {
  it('the mark is on the thread itself; the follow pass drops it once the sender is in no turn, moving nothing (no check is on record)', async () => {
    const a = await hisWords('Which bottle labels should we print for the cider?', walnut)
    await send(bottles.taskId, 'He asked: "Which bottle labels should we print for the cider?" Compare them.', walnut)
    // Kept in the thread's own record: a restart reads it back.
    expect((await on(a.id, walnut)).handQuoted).toEqual([expect.objectContaining({ task: bottles.taskId, sid: walnut.sid })])
    // Too young for the pass: the turn-end hook may still come.
    await runThreadFollowPass()
    expect(await copiesOf(a.id)).toEqual({ open: [walnut.taskId], closed: [] })
    await runThreadFollowPass({ now: Date.now() + QUOTE_SETTLE_AFTER_MS + 1000 })
    expect(await copiesOf(a.id)).toEqual({ open: [walnut.taskId], closed: [] })
    expect((await on(a.id, walnut)).handQuoted).toBeUndefined()
    expect((await on(a.id, walnut)).tasks).toEqual([bottles.taskId])
    // The turn end that comes after all settles nothing.
    turnEnds(walnut, 'Done.')
    expect(await copiesOf(a.id)).toEqual({ open: [walnut.taskId], closed: [] })
    // No status answer was stored for that turn, so nothing judged it and nothing pins it (review
    // 2026-12-04, M1): a later named hand-off takes it, as on main.
    expect((await on(a.id, walnut)).quoteKept).toBeUndefined()
    expect((await api<Sent>('POST', '/messages', { to: bottles.taskId, title: 'Labels', text: 'The label pick is yours.', thread: a.id }, walnut.sid)).status).toBe(202)
    await vi.waitFor(async () => { expect(await copiesOf(a.id)).toEqual({ open: [bottles.taskId], closed: [walnut.taskId] }) }, { timeout: 30_000, interval: 200 })
    await answerAll(bottles)
    await answerAll(walnut)
  }, 60_000)
})

describe('a mark has a longest life', () => {
  it('past it the mark is dropped and the thread stays listed; nothing moves by it', async () => {
    const a = await hisWords('Which cider bottles still need corks?', walnut)
    await send(bottles.taskId, 'He asked: "Which cider bottles still need corks?" Count them.', walnut)
    expect((await on(a.id, walnut)).handQuoted?.map((m) => m.task)).toEqual([bottles.taskId])
    await runThreadFollowPass({ now: Date.now() + QUOTE_MARK_MAX_MS + 1000 })
    expect((await on(a.id, walnut)).handQuoted).toBeUndefined()
    expect(await copiesOf(a.id)).toEqual({ open: [walnut.taskId], closed: [] })
    expect((await on(a.id, walnut)).tasks).toEqual([bottles.taskId])
    await answerAll(walnut)
  }, 60_000)
})

describe('a start, and a thread waiting on his decision', () => {
  it('task_start with a message quoting him lists the task, and the turn end hands it on', async () => {
    const asked = await hisWords('The orchard gate latch sticks in the rain.')
    const made = await api<{ task: { id: string } }>('POST', '/tasks', { title: 'Fix the orchard gate latch', record_only: true }, vp.sid)
    expect(made.status).toBe(201)
    const latch = made.json.task.id
    await updateTaskRaw(latch, { threads_on: true, phase: 'IN_PROGRESS' } as never, { emitEvent: true })
    const spy = vi.spyOn(sessionRunner, 'startSession')
    try {
      const started = await api<Sent>('POST', `/tasks/${latch}/start`, { message: 'He wrote: "The orchard gate latch sticks in the rain." Fix it.', cwd: WALNUT_HOME }, vp.sid)
      expect(started.status, JSON.stringify(started.json)).toBeLessThan(300)
      expect(started.json.thread_handoff?.linked).toEqual([{ id: asked.id, title: asked.title, quoted: true }])
      const first = spy.mock.calls.map((c) => (c[0] as { message?: string }).message ?? '').find((m) => m.includes('Fix it.'))
      expect(first).toContain(`This work is the user's thread ${asked.id}`)
    } finally {
      spy.mockRestore()
    }
    turnEnds(vp, `Started the latch task.\n\n${working(asked.id)}`)
    await vi.waitFor(async () => { expect(await copiesOf(asked.id)).toEqual({ open: [latch], closed: [vp.taskId] }) }, { timeout: 30_000, interval: 200 })
    await answerAll()
  }, 90_000)

  it('a start that asks for nothing (expect_reply false) quoting him: no line, no listing, the same condition before and after the send', async () => {
    const asked = await hisWords('Sharpen the orchard shears before Friday.')
    const made = await api<{ task: { id: string } }>('POST', '/tasks', { title: 'Sharpen the orchard shears', record_only: true }, vp.sid)
    const shears = made.json.task.id
    await updateTaskRaw(shears, { threads_on: true, phase: 'IN_PROGRESS' } as never, { emitEvent: true })
    const spy = vi.spyOn(sessionRunner, 'startSession')
    try {
      const started = await api<Sent>('POST', `/tasks/${shears}/start`, { message: 'He wrote: "Sharpen the orchard shears before Friday." FYI.', cwd: WALNUT_HOME, expect_reply: false }, vp.sid)
      expect(started.status, JSON.stringify(started.json)).toBeLessThan(300)
      expect(started.json.thread_handoff).toBeUndefined()
      const first = spy.mock.calls.map((c) => (c[0] as { message?: string }).message ?? '').find((m) => m.includes('FYI.'))
      expect(first).not.toContain('This work is')
    } finally {
      spy.mockRestore()
    }
    expect((await on(asked.id)).tasks ?? []).toEqual([])
    expect((await on(asked.id)).handQuoted).toBeUndefined()
    await answerAll()
  }, 90_000)

  it('a thread waiting on his decision stays and lists the task', async () => {
    const asked = await hisWords('Which cider apples should we press first?', walnut)
    expect((await api('PATCH', `/tasks/${walnut.taskId}/threads/${asked.id}`, {
      state: 'needs', ask: 'Press the sweet apples or the sharp ones first?', user_kind: 'spending', user_kind_why: 'The pressing day is paid by the hour',
      reply: 'Both apples are ripe: the sweet ones make more juice, the sharp ones keep longer. The sweet ones are my pick.',
      options: [{ id: 'sweet', label: 'Sweet apples' }, { id: 'sharp', label: 'Sharp apples' }],
    }, walnut.sid)).status).toBe(200)
    const sent = await send(bottles.taskId, 'He asked: "Which cider apples should we press first?" Compare the two.', walnut)
    expect(sent.json.thread_handoff?.linked).toEqual([{ id: asked.id, title: expect.any(String), quoted: true }])
    turnEnds(walnut, 'The decision is his.')
    // No line for it: the pass settles it (no answered check runs here), and it stays.
    await runThreadFollowPass({ now: Date.now() + QUOTE_SETTLE_AFTER_MS + 1000 })
    await settled(asked.id, walnut)
    expect(await copiesOf(asked.id)).toEqual({ open: [walnut.taskId], closed: [] })
    expect((await on(asked.id, walnut)).tasks).toEqual([bottles.taskId])
  }, 60_000)
})
