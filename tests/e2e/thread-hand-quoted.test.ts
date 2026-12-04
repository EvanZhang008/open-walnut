/**
 * Work handed on with his own words takes the thread those words are on, on a real server
 * (experiment threads_hand_quoted; src/core/org/thread-hand-quote.ts, thread-follow.ts
 * handOffThread). A lead passes his words to the task doing the work, quoting him first, and names
 * no thread: today that only lists the task in the plain case, the thread stays on the lead, and
 * the subject keeps two cards. With the switch on, each thread whose waiting words of his the text
 * quotes whole goes as if it had been named, through the named path.
 *
 *   Orchard VP - "Mend the orchard fence" (Threads on), "Oil the orchard gate" (no Threads),
 *                "Sweep the orchard shed" (Threads on)
 *   Walnut VP  - "Book the cider press" (another lead's team), "Label the cider bottles" (Threads on)
 *
 *   1. off: listed only, as today; on: the thread is on the task's Threads with the same id, gone
 *      from the VP's, the outcome says it was taken from his words, the handing message says which
 *      thread it is, and the VP's own card line for it this turn writes nothing and fails nothing;
 *      the same hand-off again moves nothing twice;
 *   2. a burst: both quoted threads go; one quoted and one not: only the quoted one, the other stays
 *      untouched; words that are not his whole message: today's guess;
 *   3. a task that keeps no Threads: the thread lists it and stays; a task of another lead's team:
 *      the thread goes to that lead;
 *   4. the same words handed to a second task: nothing more is taken and nothing is said;
 *   5. task_start with a message quoting him: the same as a send; a start whose create handed a
 *      thread on takes none;
 *   6. a thread waiting on his decision: it stays and lists the task, as a named one does.
 *
 * What's real: server, task store, threads store, the message and start routes, the turn-end card
 * write. Mocked: constants, the daemon (MockDaemon), the CLI.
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
import { addTask, getTask, updateTaskRaw } from '../../src/core/task-manager.js'
import { getSessionByClaudeId } from '../../src/core/session-tracker.js'
import { ensureMainTask, ensureProjectLead } from '../../src/core/org/org-store.js'
import { fileThreadMessage, readThreads, setThreadAnswers, threadTaskIds } from '../../src/core/org/threads-store.js'
import { handOffThread } from '../../src/core/org/thread-follow.js'
import { handOffLine, type HandOffResult } from '../../src/core/org/thread-handoff.js'
import { oneIdNow } from '../../src/core/org/thread-one-id.js'
import { replyTagNow } from '../../src/core/org/reply-card-switch.js'
import { threadsKeptNow } from '../../src/core/org/threads-kept.js'
import { applyReplyCards } from '../../src/core/org/reply-card.js'
import { cardTagLine } from '../../src/lib/card-tag.js'
import { bus, EventNames } from '../../src/core/event-bus.js'
import type { OrgThread } from '../../src/core/org/threads-model.js'
import type { Task } from '../../src/core/types.js'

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

async function startSessionFor(taskId: string, project: string): Promise<string> {
  const sid = (await sessionRunner.startSession({ taskId, cwd: WALNUT_HOME, message: 'Ready', project, preassignedSessionId: randomUUID() })).claudeSessionId
  await vi.waitFor(async () => {
    expect((await getSessionByClaudeId(sid))?.process_status).toMatch(/idle|stopped/)
  }, { timeout: 20_000 })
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

async function flags(quoted: boolean): Promise<void> {
  expect((await api('PUT', '/api/config', { experimental: { threads_one_id: true, threads_hand_quoted: quoted, threads_reply_tag: true, threads_kept_by_walnut: false } })).status).toBe(200)
  await vi.waitFor(() => { expect(oneIdNow()).toBe(true); expect(replyTagNow()).toBe(true) }, { timeout: 30_000, interval: 100 })
}

/** His message in the VP's chat, filed on its Threads as Walnut files what he types. */
async function hisWords(text: string, node: Node = vp): Promise<OrgThread> {
  return (await fileThreadMessage(node.taskId, { text, via: 'chat', sid: node.sid, at: new Date().toISOString() })).thread
}

/** The VP answered everything of his: nothing waits, so the next scenario starts clean. */
async function answerAll(): Promise<void> {
  const answers = new Map<string, { text: string; at: string }>()
  for (const t of (await readThreads(vp.taskId)).threads) for (const m of t.messages) if (!m.answer) answers.set(m.id, { text: 'The orchard team has it.', at: new Date(Date.now() - 1000).toISOString() })
  if (answers.size) await setThreadAnswers(vp.taskId, answers)
}

type Sent = { requestId?: string; thread_handoff?: HandOffResult }
/** A send from a node's session (each sender may send ten in a minute: the second lead sends the last one). */
const send = (to: string, text: string, extra: Record<string, unknown> = {}, from: Node = vp) =>
  api<Sent>('POST', '/messages', { to, title: 'His ask', text, ...extra }, from.sid)

async function copiesOf(id: string): Promise<{ open: string[]; closed: string[] }> {
  const out = { open: [] as string[], closed: [] as string[] }
  for (const node of await threadTaskIds()) {
    for (const t of (await readThreads(node)).threads) if (t.id === id) (t.closed ? out.closed : out.open).push(node)
  }
  return out
}

const onVp = async (id: string, node: Node = vp) => (await readThreads(node.taskId)).threads.find((t) => t.id === id)!

beforeAll(async () => {
  process.env.WALNUT_THREAD_FOLLOW = '0'
  await fs.mkdir(WALNUT_HOME, { recursive: true })
  daemon = await createMockDaemon()
  sessionRunner.setTestDaemonUrl(`ws://127.0.0.1:${daemon.port}`)
  daemon.setCliCommand(MOCK_CLI)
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
  vp = { taskId: vpTask.id, sid: await startSessionFor(vpTask.id, 'Orchard') }
  walnut = { taskId: walnutTask.id, sid: await startSessionFor(walnutTask.id, 'Walnut') }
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
  delete process.env.WALNUT_THREAD_FOLLOW
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
}, 60_000)

describe('a lead hands his words to a task of its team that keeps Threads, naming no thread', () => {
  it('switch off: the thread only lists the task, as today', async () => {
    await flags(false)
    const filed = await hisWords('Please paint the orchard gate green before spring.')
    const sent = await send(fence.taskId, 'He asked: "Please paint the orchard gate green before spring." It is yours.')
    expect(sent.status).toBe(202)
    expect(sent.json.thread_handoff).toEqual({ moved: [], linked: [{ id: filed.id, title: filed.title, guessed: { was: [] } }] })
    expect(await copiesOf(filed.id)).toEqual({ open: [vp.taskId], closed: [] })
    expect((await onVp(filed.id)).tasks).toEqual([fence.taskId])
    expect((queued.get(fence.sid) ?? []).find((m) => m.includes('paint the orchard gate green'))).not.toContain('This work is thread')
    await answerAll()
  }, 60_000)

  let filed: OrgThread
  let sent: { status: number; json: Sent }
  const TEXT = '> Please mend the north fence before the frost.\n\nHe wants this done this week; it is yours.'

  it('switch on: the thread is on the task\'s Threads with the same id, gone from the VP\'s, and the outcome says why', async () => {
    await flags(true)
    filed = await hisWords('Please mend the north fence before the frost.')
    sent = await send(fence.taskId, TEXT, { messageId: 'qm-handquote-fence-1' })
    expect(sent.status).toBe(202)
    expect(sent.json.thread_handoff).toEqual({ moved: [{ id: filed.id, title: filed.title, to: expect.objectContaining({ task: fence.taskId }), same_card: true, quoted: true }], linked: [] })
    expect(handOffLine(sent.json.thread_handoff)).toContain(`Thread ${filed.id} ${JSON.stringify(filed.title)} (taken from his words you quoted; you named no thread) is on`)
    expect(await copiesOf(filed.id)).toEqual({ open: [fence.taskId], closed: [vp.taskId] })
    expect((await readThreads(fence.taskId)).threads.find((t) => t.id === filed.id)?.movedFrom).toMatchObject({ task: vp.taskId, kind: 'hand' })
    // The handing message itself tells the task which thread it is, as a named hand-off does.
    await vi.waitFor(() => {
      expect((queued.get(fence.sid) ?? []).find((m) => m.includes('He wants this done this week'))).toContain(`This work is thread ${filed.id}`)
    }, { timeout: 30_000, interval: 250 })
  }, 60_000)

  it('the VP\'s own card line for it in the same turn writes nothing of the VP\'s, recreates nothing and fails nothing', async () => {
    const before = await readThreads(fence.taskId)
    // A lead's reply carries card lines once Walnut keeps its Threads (status-threads.ts asksThreads).
    expect((await api('PUT', '/api/config', { experimental: { threads_one_id: true, threads_hand_quoted: true, threads_reply_tag: true, threads_kept_by_walnut: true } })).status).toBe(200)
    await vi.waitFor(() => { expect(threadsKeptNow()).toBe(true) }, { timeout: 30_000, interval: 100 })
    const vpTask = (await getTask(vp.taskId)) as Task
    const out = await applyReplyCards({ task: vpTask, sessionId: vp.sid, reply: `I passed it to the fence task.\n\n${cardTagLine(filed.id, 'working')}` })
    expect(out.applied).not.toContain(filed.id)
    expect(out.refused.find((r) => r.thread === filed.id)?.reason).toContain('moved to')
    const left = await onVp(filed.id)
    expect(left.closed).toBeDefined()
    expect(left.movedTo).toMatchObject({ task: fence.taskId })
    expect(await copiesOf(filed.id)).toEqual({ open: [fence.taskId], closed: [vp.taskId] })
    expect((await readThreads(fence.taskId)).threads.find((t) => t.id === filed.id)?.state).toBe(before.threads.find((t) => t.id === filed.id)?.state)
    await flags(true)
    await vi.waitFor(() => { expect(threadsKeptNow()).toBe(false) }, { timeout: 30_000, interval: 100 })
  }, 60_000)

  it('the same send again, and the same hand-off read again: one move', async () => {
    // The retry is refused as a repeat before it hands anything on, or goes and finds the thread gone: no second move either way.
    const again = await send(fence.taskId, TEXT, { messageId: 'qm-handquote-fence-1' })
    expect([202, 429]).toContain(again.status)
    expect(again.json.thread_handoff?.moved ?? []).toEqual([])
    // A redelivery that reaches the hand-off itself (the route's call again, after the send went): nothing, and no refusal.
    expect(await handOffThread({ callerSid: vp.sid, target: fence.taskId, asks: true, told: [filed.id], text: TEXT })).toBeNull()
    expect(await copiesOf(filed.id)).toEqual({ open: [fence.taskId], closed: [vp.taskId] })
    expect((await readThreads(fence.taskId)).threads.filter((t) => t.id === filed.id)).toHaveLength(1)
    await answerAll()
  }, 60_000)
})

describe('a burst of his messages', () => {
  it('both threads quoted: both go', async () => {
    const a = await hisWords('Which apple trees need pruning this week?')
    const b = await hisWords('Is the orchard ladder back from the neighbour?')
    expect(a.id).not.toBe(b.id)
    const sent = await send(fence.taskId, 'He asked two things: "Which apple trees need pruning this week?" and "Is the orchard ladder back from the neighbour?"')
    expect(sent.json.thread_handoff?.moved.map((m) => m.id).sort()).toEqual([a.id, b.id].sort())
    for (const t of [a, b]) expect(await copiesOf(t.id)).toEqual({ open: [fence.taskId], closed: [vp.taskId] })
    await answerAll()
  }, 60_000)

  it('one quoted, one not: only the quoted one goes; the other is left as it was', async () => {
    const a = await hisWords('Who waters the young plum trees on Sunday?')
    const b = await hisWords('Order more netting for the cherry trees.')
    const sent = await send(fence.taskId, 'He asked: "Who waters the young plum trees on Sunday?" Please find out.')
    expect(sent.json.thread_handoff).toEqual({ moved: [expect.objectContaining({ id: a.id, quoted: true })], linked: [] })
    expect(await copiesOf(b.id)).toEqual({ open: [vp.taskId], closed: [] })
    expect((await onVp(b.id)).tasks ?? []).toEqual([])
    await answerAll()
  }, 60_000)

  it('words that are not his whole message take nothing: today\'s guess lists the task', async () => {
    const a = await hisWords('Cover the strawberry beds before the hail on Thursday.')
    const sent = await send(fence.taskId, 'He wants the strawberry beds covered. Please look into it.')
    expect(sent.json.thread_handoff).toEqual({ moved: [], linked: [{ id: a.id, title: a.title, guessed: { was: [] } }] })
    expect(await copiesOf(a.id)).toEqual({ open: [vp.taskId], closed: [] })
    await answerAll()
  }, 60_000)
})

describe('where the named path sends it', () => {
  it('a task that keeps no Threads: the thread lists it and stays on the VP', async () => {
    const a = await hisWords('Oil the hinges of the orchard gate, they squeak.')
    const sent = await send(gate.taskId, 'He wrote: "Oil the hinges of the orchard gate, they squeak." Yours.')
    expect(sent.json.thread_handoff).toEqual({ moved: [], linked: [{ id: a.id, title: a.title, stays: 'that task keeps no Threads', quoted: true }] })
    expect(await copiesOf(a.id)).toEqual({ open: [vp.taskId], closed: [] })
    expect((await onVp(a.id)).tasks).toEqual([gate.taskId])
    await answerAll()
  }, 60_000)

  it('a task in another lead\'s team: the thread goes to that lead', async () => {
    const a = await hisWords('Book the cider press for the second Saturday.')
    const sent = await send(press.taskId, 'He wrote: "Book the cider press for the second Saturday." Yours.')
    expect(sent.json.thread_handoff?.moved).toEqual([expect.objectContaining({ id: a.id, to: expect.objectContaining({ task: walnut.taskId }), quoted: true })])
    expect(sent.json.thread_handoff?.moved[0].same_card).toBeUndefined()
    expect(await copiesOf(a.id)).toEqual({ open: [walnut.taskId], closed: [vp.taskId] })
    await answerAll()
  }, 60_000)
})

describe('the same words handed to two tasks', () => {
  it('the first takes the thread; the second finds nothing and says nothing', async () => {
    const a = await hisWords('Sweep the leaves out of the orchard shed.')
    const first = await send(fence.taskId, 'He wrote: "Sweep the leaves out of the orchard shed." Start with the floor.')
    expect(first.json.thread_handoff?.moved.map((m) => m.id)).toEqual([a.id])
    const second = await send(shed.taskId, 'He wrote: "Sweep the leaves out of the orchard shed." Help with the shelves.')
    expect(second.status).toBe(202)
    expect(second.json.thread_handoff).toBeUndefined()
    expect(await copiesOf(a.id)).toEqual({ open: [fence.taskId], closed: [vp.taskId] })
    await answerAll()
  }, 60_000)
})

describe('a start hands work on too', () => {
  it('task_start with a message quoting him takes the thread, and the start message says which it is', async () => {
    const asked = await hisWords('The orchard gate latch sticks in the rain.')
    const made = await api<{ task: { id: string } }>('POST', '/tasks', { title: 'Fix the orchard gate latch', record_only: true }, vp.sid)
    expect(made.status).toBe(201)
    const latch = made.json.task.id
    await updateTaskRaw(latch, { threads_on: true, phase: 'IN_PROGRESS' } as never, { emitEvent: true })
    const spy = vi.spyOn(sessionRunner, 'startSession')
    try {
      const started = await api<Sent>('POST', `/tasks/${latch}/start`, { message: 'He wrote: "The orchard gate latch sticks in the rain." Fix it.', cwd: WALNUT_HOME }, vp.sid)
      expect(started.status, JSON.stringify(started.json)).toBeLessThan(300)
      expect(started.json.thread_handoff?.moved).toEqual([expect.objectContaining({ id: asked.id, to: expect.objectContaining({ task: latch }), same_card: true, quoted: true })])
      const first = spy.mock.calls.map((c) => (c[0] as { message?: string }).message ?? '').find((m) => m.includes('Fix it.'))
      expect(first).toContain(`This work is thread ${asked.id}`)
    } finally {
      spy.mockRestore()
    }
    expect(await copiesOf(asked.id)).toEqual({ open: [latch], closed: [vp.taskId] })
    await answerAll()
  }, 90_000)

  it('a start whose create already handed a thread on takes none by quote', async () => {
    const asked = await hisWords('Paint the orchard bench before the guests come.')
    const made = await api<{ task: { id: string } }>('POST', '/tasks', { title: 'Paint the orchard bench', record_only: true }, vp.sid)
    const bench = made.json.task.id
    await updateTaskRaw(bench, { threads_on: true, phase: 'IN_PROGRESS' } as never, { emitEvent: true })
    const started = await api<Sent>('POST', `/tasks/${bench}/start`, { message: 'He wrote: "Paint the orchard bench before the guests come."', cwd: WALNUT_HOME, thread_handed: true }, vp.sid)
    expect(started.status).toBeLessThan(300)
    expect(started.json.thread_handoff).toBeUndefined()
    expect(await copiesOf(asked.id)).toEqual({ open: [vp.taskId], closed: [] })
    await answerAll()
  }, 90_000)
})

describe('a thread waiting on his decision', () => {
  it('stays on the VP and lists the task, saying why, as a named one does', async () => {
    // On the Walnut VP, which hands it to a task of its own team that keeps Threads.
    const asked = await hisWords('Which bottle labels should we print for the cider?', walnut)
    expect((await api('PATCH', `/tasks/${walnut.taskId}/threads/${asked.id}`, {
      state: 'needs', ask: 'Print the paper labels or the cloth ones?', user_kind: 'spending', user_kind_why: 'The labels are bought with real money',
      reply: 'Both labels were priced this week: the cloth ones cost more and last through the cellar damp, the paper ones are cheaper. The cloth ones are my pick.',
      options: [{ id: 'paper', label: 'Paper labels' }, { id: 'cloth', label: 'Cloth labels' }],
    }, walnut.sid)).status).toBe(200)
    const sent = await send(bottles.taskId, 'He asked: "Which bottle labels should we print for the cider?" Compare the two for me.', {}, walnut)
    expect(sent.json.thread_handoff).toEqual({ moved: [], linked: [{ id: asked.id, title: expect.any(String), stays: expect.stringContaining('waits on the user'), quoted: true }] })
    expect(await copiesOf(asked.id)).toEqual({ open: [walnut.taskId], closed: [] })
    expect((await onVp(asked.id, walnut)).tasks).toEqual([bottles.taskId])
  }, 60_000)
})
