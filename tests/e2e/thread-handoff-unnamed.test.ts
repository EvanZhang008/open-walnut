/**
 * Which tasks his card names, on a real server (src/core/org/thread-handoff-run.ts handOne, sayAwaiting).
 * 2026-12-28, the user, of a card listing 12 tasks, most of other work: "is it even right?". A send
 * with no thread named put its task on the one card he was waiting on, whatever the work was for.
 *
 *   1. a send or start with no thread named lists its task nowhere, in any team; its answer names the
 *      threads his waiting messages are on, with the call that lists it; that call lists it;
 *   2. a note that asks for no reply, a send made once he was answered, and a start whose create handed
 *      a thread on name none;
 *   3. an Org node is never listed: the answer names the call that tells it the thread;
 *   4. a named hand-off lists its task, and shows its sender every task the card names now; the same
 *      send again shows nothing; a full card takes the new one, and says which gave way.
 *
 * What's real: server, task store, threads store, the message and start routes, the request
 * store. Mocked: constants, the daemon (MockDaemon), the CLI.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { untilSessionSettled } from '../helpers/session-settled.js'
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
import { ensureMainTask, ensureProjectLead } from '../../src/core/org/org-store.js'
import { setThreadAnswers } from '../../src/core/org/threads-store.js'
import { AWAITING_NAMED_MAX } from '../../src/core/org/thread-handoff.js'
import { handOffLine, type HandOffResult } from '../../src/core/org/thread-handoff-line.js'
import { THREAD_TASKS_MAX, type OrgThread } from '../../src/core/org/threads-model.js'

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
  await untilSessionSettled(sid)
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

type Noted = { card_note?: string }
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

  it('the thread his waiting message is on is named to the lead, lists nothing by itself, and lists the task by the call it names', async () => {
    own = (await addTask({ title: 'Prune the apple trees', project: 'Marina' })).task.id
    await startSessionFor(own, 'Marina')
    filed = await fileHisWords(marina.taskId, 'which apple trees need pruning this week?')
    expect(filed.tasks ?? []).toEqual([])
    const sent = await send(marina, own)
    expect(sent.status).toBe(202)
    expect(sent.json.requestId).toMatch(/^rq-/)
    expect(sent.json.thread_handoff).toEqual({ moved: [], linked: [], unnamed: { task: own, threads: [{ id: filed.id, title: filed.title }] } })
    expect((await threadOf(marina.taskId, filed.id)).tasks ?? []).toEqual([])
    expect(handOffLine(sent.json.thread_handoff)).toContain(`thread_update {"id":"${filed.id}","add_tasks":["${own}"]}`)
    expect((await api('PATCH', `/tasks/${marina.taskId}/threads/${filed.id}`, { add_tasks: [own] }, marina.sid)).status).toBe(200)
    expect((await threadOf(marina.taskId, filed.id)).tasks).toEqual([own])
  }, 60_000)

  it('a task the card names already is not brought up again', async () => {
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

describe('no team\'s task goes on his card by itself', () => {
  it('a task in another lead\'s team: named to the lead, listed nowhere', async () => {
    const theirs = (await addTask({ title: 'Walnut looks at the press', project: 'Walnut' })).task.id
    await startSessionFor(theirs, 'Walnut')
    const filed = await fileHisWords(marina.taskId, 'is the cider press booked for saturday?')
    const sent = await send(marina, theirs)
    expect(sent.status).toBe(202)
    expect(sent.json.thread_handoff).toEqual({ moved: [], linked: [], unnamed: { task: theirs, threads: [{ id: filed.id, title: filed.title }] } })
    const now = await threadOf(marina.taskId, filed.id)
    expect(now.tasks ?? []).toEqual([])
    expect(now.closed).toBeUndefined()
    expect(now.movedTo).toBeUndefined()
    await answered(marina.taskId, filed)
  }, 60_000)

  it('Main hands his ask to a VP: the VP is never listed on the thread, and the answer says to name the thread to it', async () => {
    const filed = await fileHisWords(main.taskId, 'ask the walnut team when the harvest starts')
    const sent = await send(main, walnut.taskId)
    expect(sent.status).toBe(202)
    expect(sent.json.requestId).toMatch(/^rq-/)
    expect(sent.json.thread_handoff).toEqual({ moved: [], linked: [], unnamed: { task: walnut.taskId, node: true, threads: [{ id: filed.id, title: filed.title }] } })
    expect(handOffLine(sent.json.thread_handoff)).toContain(`name it in your next message to that node ("thread":"${filed.id}")`)
    const now = await threadOf(main.taskId, filed.id)
    expect(now.tasks ?? []).toEqual([])
    expect(now.movedTo).toBeUndefined()
    await answered(main.taskId, filed)
  }, 60_000)
})

describe('a start hands work on too', () => {
  it('a start with no thread named names the waiting one; one whose create handed a thread on names none', async () => {
    const filed = await fileHisWords(marina.taskId, 'who mends the orchard fence?')
    const made = await api<{ task: { id: string } }>('POST', '/tasks', { title: 'Mend the orchard fence', record_only: true }, marina.sid)
    expect(made.status).toBe(201)
    const fence = made.json.task.id
    const started = await api<Sent>('POST', `/tasks/${fence}/start`, { message: 'He asked: mend the fence.', cwd: WALNUT_HOME }, marina.sid)
    expect(started.status).toBe(202)
    expect(started.json.thread_handoff).toEqual({ moved: [], linked: [], unnamed: { task: fence, threads: [{ id: filed.id, title: filed.title }] } })

    // task_create naming `thread`: its create hands that thread on, and its start says so.
    const second = await api<{ task: { id: string } }>('POST', '/tasks', { title: 'Paint the orchard fence', record_only: true }, marina.sid)
    const paint = second.json.task.id
    const quiet = await api<Sent>('POST', `/tasks/${paint}/start`, { message: 'He asked: paint it too.', cwd: WALNUT_HOME, thread_handed: true }, marina.sid)
    expect(quiet.status).toBe(202)
    expect(quiet.json.thread_handoff).toBeUndefined()
    expect((await threadOf(marina.taskId, filed.id)).tasks ?? []).toEqual([])
    await answered(marina.taskId, filed)
  }, 90_000)
})

describe('several threads waiting', () => {
  it('none is listed, and the last ones he wrote in are named with how many more wait', async () => {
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
    for (const t of [asked[2], asked[3]]) await answered(marina.taskId, t)
  }, 90_000)
})

describe('a hand-off that names its thread', () => {
  it('lists its task, and shows the sender every task the card names now, once', async () => {
    const [saw, prune] = await Promise.all(['Buy a pruning saw', 'Prune row one'].map(async (title) => (await addTask({ title, project: 'Marina' })).task.id))
    for (const id of [saw, prune]) await startSessionFor(id, 'Marina')
    const filed = await fileHisWords(marina.taskId, 'who prunes the first row?')
    // The first one stands alone: nothing to look over.
    expect((await send(marina, saw, { thread: filed.id })).json.thread_handoff).toEqual({ moved: [], linked: [expect.not.objectContaining({ list: expect.anything() })] })
    const second = await send(marina, prune, { thread: filed.id })
    expect(second.json.thread_handoff?.linked[0]?.list).toEqual({ tasks: [{ id: saw, title: 'Buy a pruning saw' }, { id: prune, title: 'Prune row one' }] })
    expect((await send(marina, prune, { thread: filed.id })).json.thread_handoff?.linked[0]?.list).toBeUndefined()
    // The lead takes off the one that does other work.
    const card = `/tasks/${marina.taskId}/threads/${filed.id}`
    expect((await api<Noted>('PATCH', card, { drop_tasks: [saw] }, marina.sid)).json.card_note).toBeUndefined()
    expect((await threadOf(marina.taskId, filed.id)).tasks).toEqual([prune])
    await answered(marina.taskId, filed)
  }, 90_000)

  it('a full card takes the task just given the work, by a send or by thread_update, and says which gave way', async () => {
    const [prune, haul] = await Promise.all(['Prune row nine', 'Haul the logs'].map(async (title) => (await addTask({ title, project: 'Marina' })).task.id))
    await startSessionFor(haul, 'Marina')
    const filed = await fileHisWords(main.taskId, 'who hauls the logs away?')
    const card = `/tasks/${main.taskId}/threads/${filed.id}`
    // Full: the task just given the work is on the card all the same.
    const others: string[] = []
    for (let i = 1; i < THREAD_TASKS_MAX; i++) others.push((await addTask({ title: `Walk row ${i}`, project: 'Marina' })).task.id)
    expect((await api<Noted>('PATCH', card, { tasks: [prune, ...others] }, main.sid)).json.card_note, 'it gave the whole list itself').toBeUndefined()
    const full = await send(main, haul, { thread: filed.id })
    expect(full.json.thread_handoff, JSON.stringify(full)).toEqual({ moved: [], linked: [expect.objectContaining({ id: filed.id })] })
    expect((await threadOf(main.taskId, filed.id)).tasks).toEqual([...others, haul])
    expect(full.json.thread_handoff?.linked[0]?.list?.gone).toEqual([{ id: prune, title: 'Prune row nine' }])
    expect(handOffLine(full.json.thread_handoff)).toContain(`${prune} "Prune row nine" gave way`)
    // thread_update says the same: the call a send with no thread names is one more way onto the card.
    const added = await api<Noted>('PATCH', card, { add_tasks: [prune] }, main.sid)
    expect((await threadOf(main.taskId, filed.id)).tasks).toEqual([...others.slice(1), haul, prune])
    expect(added.json.card_note).toContain(`names ${THREAD_TASKS_MAX} tasks to him`)
    expect(added.json.card_note).toContain(`${others[0]} "Walk row 1" gave way`)
    // Another write of the card brings the list up no more.
    expect((await api<Noted>('PATCH', card, { latest: 'Row one is being pruned' }, main.sid)).json.card_note ?? '').not.toContain('tasks to him')
    await answered(main.taskId, filed)
  }, 90_000)
})
