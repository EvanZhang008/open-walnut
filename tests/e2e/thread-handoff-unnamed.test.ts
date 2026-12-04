/**
 * Work handed on with no thread named still puts the task on his card, on a real server
 * (src/core/org/thread-handoff-run.ts linkAwaiting, thread-handoff.ts awaitingThreads). 2026-11-23, real
 * use: a card said his words had gone to a team and he asked where the link was. Naming `thread`
 * on the send was a rule in the prompt only, and 22 of 58 sends a node made while answering him
 * named none.
 *
 *   1. a lead sends work to a task of its own team while his message waits for its answer, with
 *      no thread named: the thread that message is on lists the task, and the answer says so
 *      with the call that takes it off; the same send again lists nothing twice;
 *   2. a note that asks for no reply, and a send made once he was answered, link nothing;
 *   3. a task in another lead's team is not listed by itself (the thread would go there with it):
 *      the answer names the thread and the call, and the thread stays;
 *   4. Main's thread lists a task of a team below (its threads never move by themselves), but
 *      never a VP: a node never completes, so the thread would never end; the answer names the
 *      call that hands the thread to that VP;
 *   5. a start with no thread named lists the task too; a start whose create handed a thread on
 *      (task_create naming `thread`) guesses none;
 *   6. with two or more threads waiting none is listed (each would list the other's task): the
 *      last ones he wrote in are named, with how many more wait; once one waits, it lists the task.
 *
 * What's real: server, task store, threads store, the message and start routes, the request
 * store. Mocked: constants, the daemon (MockDaemon), the CLI.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import type { Server } from 'node:http'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-thread-handoff-unnamed'))

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { sessionRunner } from '../../src/providers/claude-code-session.js'
import { createMockDaemon, type MockDaemon } from '../helpers/mock-daemon.js'
import { addTask } from '../../src/core/task-manager.js'
import { getSessionByClaudeId } from '../../src/core/session-tracker.js'
import { ensureMainTask, ensureProjectLead } from '../../src/core/org/org-store.js'
import { setThreadAnswers } from '../../src/core/org/threads-store.js'
import { AWAITING_NAMED_MAX, handOffLine, type HandOffResult } from '../../src/core/org/thread-handoff.js'
import type { OrgThread } from '../../src/core/org/threads-model.js'

let server: Server
let daemon: MockDaemon
let port: number
const MOCK_CLI = path.resolve(import.meta.dirname, '../providers/mock-claude.mjs')

type Node = { taskId: string; sid: string }
let main: Node
let marina: Node
let walnut: Node

async function startSessionFor(taskId: string, project: string): Promise<string> {
  const sid = (await sessionRunner.startSession({ taskId, cwd: WALNUT_HOME, message: 'Ready', project, preassignedSessionId: randomUUID() })).claudeSessionId
  await vi.waitFor(async () => {
    expect((await getSessionByClaudeId(sid))?.process_status).toMatch(/idle|stopped/)
  }, { timeout: 20_000 })
  return sid
}

async function api<T = Record<string, unknown>>(method: string, p: string, body?: unknown, callerSid?: string): Promise<{ status: number; json: T }> {
  const res = await fetch(`http://127.0.0.1:${port}/api/v1${p}`, {
    method,
    headers: { 'content-type': 'application/json', ...(callerSid ? { 'x-walnut-caller-sid': callerSid } : {}) },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  })
  return { status: res.status, json: await res.json().catch(() => ({})) as T }
}

async function threadOf(taskId: string, id: string): Promise<OrgThread> {
  const r = await api<{ threads: OrgThread[] }>('GET', `/tasks/${taskId}/threads`)
  expect(r.status).toBe(200)
  return r.json.threads.find((t) => t.id === id)!
}

/** One of his messages filed on a node's Threads, as Walnut files what he types. */
async function fileHisWords(taskId: string, text: string, thread?: string): Promise<OrgThread> {
  const r = await api<{ thread: OrgThread }>('POST', `/tasks/${taskId}/threads`, { text, ...(thread ? { thread } : {}) })
  expect(r.status).toBeLessThan(300)
  return r.json.thread
}

/** The node answered him: nothing of his waits on that thread any more. */
async function answered(taskId: string, thread: OrgThread): Promise<void> {
  const now = await threadOf(taskId, thread.id)
  await setThreadAnswers(taskId, new Map(now.messages.filter((m) => !m.answer).map((m) => [m.id, { text: 'The orchard team has it.', at: new Date().toISOString() }])))
}

type Sent = { requestId?: string; thread_handoff?: HandOffResult }
let sends = 0
/** Each send says something else: the same words to one task twice in a row are refused as a repeat. */
const send = (from: Node, to: string, extra: Record<string, unknown> = {}) => {
  sends += 1
  return api<Sent>('POST', '/messages', { to, title: `His ask, part ${sends}`, text: `He asked for this: please look into part ${sends} of the orchard list.`, ...extra }, from.sid)
}

beforeAll(async () => {
  await fs.mkdir(WALNUT_HOME, { recursive: true })
  daemon = await createMockDaemon()
  sessionRunner.setTestDaemonUrl(`ws://127.0.0.1:${daemon.port}`)
  daemon.setCliCommand(MOCK_CLI)
  server = await startServer({ port: 0, dev: true })
  port = (server.address() as { port: number }).port
  const mainTask = await ensureMainTask()
  const marinaLead = await ensureProjectLead('Marina')
  const walnutLead = await ensureProjectLead('Walnut')
  main = { taskId: mainTask.id, sid: await startSessionFor(mainTask.id, '') }
  marina = { taskId: marinaLead.id, sid: await startSessionFor(marinaLead.id, 'Marina') }
  walnut = { taskId: walnutLead.id, sid: await startSessionFor(walnutLead.id, 'Walnut') }
}, 120_000)

afterAll(async () => {
  sessionRunner.setTestDaemonUrl(undefined)
  await stopServer()
  await daemon?.stop()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
}, 60_000)

describe('a lead hands his ask to its own team and names no thread', () => {
  let own = ''
  let filed: OrgThread

  it('the thread his waiting message is on lists the task, and the answer says so', async () => {
    own = (await addTask({ title: 'Prune the apple trees', project: 'Marina' })).task.id
    await startSessionFor(own, 'Marina')
    filed = await fileHisWords(marina.taskId, 'which apple trees need pruning this week?')
    expect(filed.tasks ?? []).toEqual([])
    const sent = await send(marina, own)
    expect(sent.status).toBe(202)
    expect(sent.json.requestId).toMatch(/^rq-/)
    expect(sent.json.thread_handoff).toEqual({ moved: [], linked: [{ id: filed.id, title: filed.title, guessed: { was: [] } }] })
    expect((await threadOf(marina.taskId, filed.id)).tasks).toEqual([own])
    const line = handOffLine(sent.json.thread_handoff)
    expect(line).toContain(`Thread ${filed.id}`)
    expect(line).toContain(`thread_update {"id":"${filed.id}","tasks":[]}`)
  }, 60_000)

  it('the same task again is listed once, and nothing more is said', async () => {
    const sent = await send(marina, own)
    expect(sent.status).toBe(202)
    expect(sent.json.thread_handoff).toBeUndefined()
    expect((await threadOf(marina.taskId, filed.id)).tasks).toEqual([own])
  }, 60_000)

  it('a note that asks for no reply links nothing', async () => {
    const other = (await addTask({ title: 'Sharpen the shears', project: 'Marina' })).task.id
    await startSessionFor(other, 'Marina')
    const sent = await send(marina, other, { expect_reply: false })
    expect(sent.status).toBe(202)
    expect(sent.json.requestId).toBeUndefined()
    expect(sent.json.thread_handoff).toBeUndefined()
    expect((await threadOf(marina.taskId, filed.id)).tasks).toEqual([own])
    // Once he is answered, a later send is about nothing of his that waits.
    await answered(marina.taskId, filed)
    const later = await send(marina, other)
    expect(later.json.requestId).toMatch(/^rq-/)
    expect(later.json.thread_handoff).toBeUndefined()
    expect((await threadOf(marina.taskId, filed.id)).tasks).toEqual([own])
  }, 60_000)
})

describe('a guess never moves his card', () => {
  it('a task in another lead\'s team is not listed by itself: the answer names the thread and the call, and the thread stays', async () => {
    const theirs = (await addTask({ title: 'Walnut looks at the press', project: 'Walnut' })).task.id
    await startSessionFor(theirs, 'Walnut')
    const filed = await fileHisWords(marina.taskId, 'is the cider press booked for saturday?')
    const sent = await send(marina, theirs)
    expect(sent.status).toBe(202)
    expect(sent.json.thread_handoff).toEqual({ moved: [], linked: [], unnamed: { task: theirs, threads: [{ id: filed.id, title: filed.title }] } })
    expect(handOffLine(sent.json.thread_handoff)).toContain(`thread_update {"id":"${filed.id}","add_tasks":["${theirs}"]}`)
    const now = await threadOf(marina.taskId, filed.id)
    expect(now.tasks ?? []).toEqual([])
    expect(now.closed).toBeUndefined()
    expect(now.movedTo).toBeUndefined()
    await answered(marina.taskId, filed)
  }, 60_000)

  it('Main\'s thread lists a task of a team below, and stays with Main', async () => {
    const work = (await addTask({ title: 'Walnut counts the crates', project: 'Walnut' })).task.id
    await startSessionFor(work, 'Walnut')
    const filed = await fileHisWords(main.taskId, 'how many crates do we have for the harvest?')
    const sent = await send(main, work)
    expect(sent.json.thread_handoff).toEqual({ moved: [], linked: [{ id: filed.id, title: filed.title, guessed: { was: [] } }] })
    const now = await threadOf(main.taskId, filed.id)
    expect(now.tasks).toEqual([work])
    expect(now.movedTo).toBeUndefined()
    await answered(main.taskId, filed)
  }, 60_000)

  it('Main hands his ask to a VP: the VP is never listed on the thread, and the answer names the call that hands the thread over', async () => {
    const filed = await fileHisWords(main.taskId, 'ask the walnut team when the harvest starts')
    const sent = await send(main, walnut.taskId)
    expect(sent.status).toBe(202)
    expect(sent.json.requestId).toMatch(/^rq-/)
    expect(sent.json.thread_handoff).toEqual({ moved: [], linked: [], unnamed: { task: walnut.taskId, node: true, threads: [{ id: filed.id, title: filed.title }] } })
    expect(handOffLine(sent.json.thread_handoff)).toContain(`thread_move {"id":"${filed.id}","to":"${walnut.taskId}"}`)
    const now = await threadOf(main.taskId, filed.id)
    expect(now.tasks ?? []).toEqual([])
    expect(now.movedTo).toBeUndefined()
    await answered(main.taskId, filed)
  }, 60_000)
})

describe('a start hands work on too', () => {
  it('a start with no thread named lists the task; one whose create handed a thread on guesses none', async () => {
    const filed = await fileHisWords(marina.taskId, 'who mends the orchard fence?')
    const made = await api<{ task: { id: string } }>('POST', '/tasks', { title: 'Mend the orchard fence', record_only: true }, marina.sid)
    expect(made.status).toBe(201)
    const fence = made.json.task.id
    const started = await api<Sent>('POST', `/tasks/${fence}/start`, { message: 'He asked: mend the fence.', cwd: WALNUT_HOME }, marina.sid)
    expect(started.status).toBe(202)
    expect(started.json.thread_handoff?.linked).toEqual([{ id: filed.id, title: filed.title, guessed: { was: [] } }])
    expect((await threadOf(marina.taskId, filed.id)).tasks).toEqual([fence])

    // task_create naming `thread`: its create hands that thread on, and its start says so.
    const second = await api<{ task: { id: string } }>('POST', '/tasks', { title: 'Paint the orchard fence', record_only: true }, marina.sid)
    const paint = second.json.task.id
    const quiet = await api<Sent>('POST', `/tasks/${paint}/start`, { message: 'He asked: paint it too.', cwd: WALNUT_HOME, thread_handed: true }, marina.sid)
    expect(quiet.status).toBe(202)
    expect(quiet.json.thread_handoff).toBeUndefined()
    expect((await threadOf(marina.taskId, filed.id)).tasks).toEqual([fence])
    await answered(marina.taskId, filed)
  }, 90_000)
})

describe('several threads waiting', () => {
  it('none is listed, and the last ones he wrote in are named with how many more wait; once one waits, it lists the task', async () => {
    const own = (await addTask({ title: 'Walk the orchard rows', project: 'Marina' })).task.id
    await startSessionFor(own, 'Marina')
    const asked: OrgThread[] = []
    for (const text of ['is row one mulched?', 'does row two need netting?', 'when is row three picked?', 'who waters row four?']) {
      asked.push(await fileHisWords(marina.taskId, text))
    }
    expect(new Set(asked.map((t) => t.id)).size).toBe(AWAITING_NAMED_MAX + 1)
    const sent = await send(marina, own)
    expect(sent.status).toBe(202)
    const newest = [...asked].reverse().slice(0, AWAITING_NAMED_MAX)
    expect(sent.json.thread_handoff).toEqual({ moved: [], linked: [], unnamed: { task: own, threads: newest.map((t) => ({ id: t.id, title: t.title })), more: 1 } })
    for (const t of asked) expect((await threadOf(marina.taskId, t.id)).tasks ?? []).toEqual([])
    // The node answers all four (one reply answers what he sent before it spoke); he then writes again in two of them: with two waiting, still none is listed.
    for (const t of asked) await answered(marina.taskId, t)
    expect((await fileHisWords(marina.taskId, 'and the windfalls in row three?', asked[2].id)).id).toBe(asked[2].id)
    expect((await fileHisWords(marina.taskId, 'and on the weekend?', asked[3].id)).id).toBe(asked[3].id)
    const two = await send(marina, own)
    expect(two.json.thread_handoff).toEqual({ moved: [], linked: [], unnamed: { task: own, threads: [asked[3], asked[2]].map((t) => ({ id: t.id, title: t.title })) } })
    expect((await threadOf(marina.taskId, asked[3].id)).tasks ?? []).toEqual([])
    // Row three is answered: one thread waits, and it lists the task.
    await answered(marina.taskId, asked[2])
    expect((await fileHisWords(marina.taskId, 'and who brings the hose?', asked[3].id)).id).toBe(asked[3].id)
    const one = await send(marina, own)
    expect(one.json.thread_handoff?.linked.map((l) => l.id)).toEqual([asked[3].id])
    expect((await threadOf(marina.taskId, asked[3].id)).tasks).toEqual([own])
    expect((await threadOf(marina.taskId, asked[2].id)).tasks ?? []).toEqual([])
  }, 90_000)
})
