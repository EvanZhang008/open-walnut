/**
 * Every private mark keeps a task off outside services and nothing more: another task's agent reads it (thread_get),
 * writes on it (a reply on the card) and a program's live socket (web/ws/handler.ts) carries it, whatever the mark. What
 * a move or a merge does to a subtask's hold stays as it was: a subtask moved keeps what its kind of hold kept from
 * outside services, and one the model kept is judged on its own text.
 * Through the real routes, the Claude CLI faked. Made-up garden data.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import fs from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import { WebSocket } from 'ws'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-agents-kept-scope'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())
vi.mock('../../src/core/session-message-queue.js', async (orig) => ({
  ...(await orig() as object),
  sendMessageToSession: vi.fn(async () => ({ queued: true })),
}))

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { ensureProject, getTask, settleBackgroundPushes, updateTaskRaw } from '../../src/core/task-manager.js'
import { updateConfig } from '../../src/core/config-manager.js'
import { sessionRunner } from '../../src/providers/claude-code-session.js'
import { createSessionRecord, updateSessionRecord } from '../../src/core/session-tracker.js'
import { SessionHealthMonitor } from '../../src/core/session-health-monitor.js'
import { registry } from '../../src/core/integration-registry.js'
import { setPrivacyJudgeForTest } from '../../src/core/private-tasks/privacy-judge.js'
import { settleSyncGates } from '../../src/core/private-tasks/sync-gate.js'
import { tendHolds } from '../../src/core/private-tasks/hold-tending.js'
import { createSpySync, createMockPlugin } from '../core/plugin-test-utils.js'
import { LIVE_THREADS_FLAGS } from '../helpers/live-threads-flags.js'
import { executeOp } from '../../src/ops/index.js'
import { broadcastEvent } from '../../src/web/ws/handler.js'

type Any = any
const PROJECT = 'Allotment'
const PLUGIN = 'fake-tracker'
let base = ''
let n = 0
const T: Record<string, string> = {}
const SID: Record<string, string> = {}
const TH: Record<string, string> = {}
const AT = '2026-12-31T08:00:00.000Z'
const WORDS = 'Moss under the plum tree'

async function rest(sid: string | null, method: string, p: string, body?: unknown): Promise<{ status: number; body: Any }> {
  const res = await fetch(`${base}${p}`, { method, headers: { 'content-type': 'application/json', ...(sid ? { 'x-walnut-caller-sid': sid } : {}) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
  const text = await res.text()
  try { return { status: res.status, body: JSON.parse(text) } } catch { return { status: res.status, body: text } }
}
const op = async (k: string, name: string, args: Record<string, unknown>) => executeOp(name, args, { apiBase: base, origin: '__local__', callerMode: 'session', callerSid: SID[k]! }) as Promise<Any>

/** A task with a session of its own, its hold as given, and a card of its own with WORDS. */
async function task(k: string, title: string, hold: Record<string, unknown> | null, parent?: string): Promise<void> {
  // Local at its create (it syncs nowhere), its hold then put as the case needs.
  const g = await rest(null, 'POST', '/api/v1/tasks', { title, project: PROJECT, local: true, ...(parent ? { parent_task_id: T[parent] } : {}) })
  expect(g.status, JSON.stringify(g.body)).toBe(201)
  T[k] = g.body.task.id
  SID[k] = `7${String(++n).padStart(7, '0')}-aaaa-4bbb-8ccc-00000000000${n % 10}`
  await createSessionRecord(SID[k]!, T[k]!, PROJECT, WALNUT_HOME)
  await updateSessionRecord(SID[k]!, { process_status: 'idle' } as never)
  await updateTaskRaw(T[k]!, { threads_on: true, phase: 'IN_PROGRESS', session_id: SID[k], ...(parent ? { parent_task_id: T[parent] } : {}) } as never, { source: 'test' })
  ;(sessionRunner as Any).sessions.set(SID[k], { sessionId: SID[k], askSideQuestion: vi.fn(async () => ''), detach: () => {}, kill: () => {}, get active() { return false } })
  const made = await op(k, 'thread_create', { from: 'node', request: { title: `${title} card`, about: 'Asked in the garden.' }, title: `${title} card`, reply: WORDS, state: 'answered' })
  TH[k] = made.result?.thread?.id
  expect(TH[k], JSON.stringify(made)).toBeTruthy()
  await updateTaskRaw(T[k]!, { sync_hold: hold ? { target: PLUGIN, at: AT, ...hold } : undefined } as never, { source: 'test' })
}

/** What the outside task U reads of k's card, through each door: its read, a program's socket, its write. */
async function doors(k: string): Promise<{ read: boolean; socket: boolean; write: boolean }> {
  const read = JSON.stringify(await op('U', 'thread_get', { id: TH[k], task: T[k] })).includes(WORDS)
  const ws = new WebSocket(`${base.replace('http', 'ws')}/ws`, { headers: { 'x-walnut-caller-sid': SID.U! } })
  const got: string[] = []
  ws.on('message', (d) => { const f = JSON.parse(d.toString()); if (f.type === 'event' && f.name === 'test:card') got.push(JSON.stringify(f.data)) })
  await new Promise<void>((r, j) => { ws.once('open', () => r()); ws.once('error', j) })
  broadcastEvent('test:card', { taskId: T[k], thread: { id: TH[k], reply: WORDS } })
  await vi.waitFor(() => expect(got.length).toBe(1))
  ws.close()
  // A write on its card: its state.
  const write = (await op('U', 'thread_update', { id: TH[k], task: T[k], state: 'wip' })).ok === true
  return { read, socket: got[0]!.includes(WORDS), write }
}
/** A task other tasks read, to move others under: made where the project syncs, and found fit for it. */
async function openTask(title: string): Promise<string> {
  const made = await rest(null, 'POST', '/api/v1/tasks', { title, project: PROJECT })
  expect(made.status, JSON.stringify(made.body)).toBe(201)
  await settleSyncGates(); await settleBackgroundPushes()
  expect((await getTask(made.body.task.id)).sync_hold).toBeUndefined()
  return made.body.task.id as string
}
const OPEN = { read: true, socket: true, write: true }

beforeAll(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }); await fs.mkdir(WALNUT_HOME, { recursive: true })
  vi.spyOn(sessionRunner as Any, 'processNext').mockResolvedValue(undefined)
  vi.spyOn(SessionHealthMonitor.prototype, 'start').mockImplementation(() => {})
  await updateConfig({ experimental: { ...LIVE_THREADS_FLAGS } } as never)
  const server = await startServer({ port: 0, dev: true })
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  setPrivacyJudgeForTest(async () => ({ private: false, reason: 'garden work' }))
  const sync = createSpySync(); let r = 0
  sync.createTask.mockImplementation(async () => ({ [PLUGIN]: { id: `r-${++r}` } }))
  registry.register(PLUGIN, createMockPlugin({ id: PLUGIN, sync }))
  await ensureProject(PROJECT, PLUGIN)
  await task('U', 'Paint the shed', null)
  await task('B', 'Seed tray', { state: 'chosen', by: 'user', at_birth: true, reason: 'Kept local when it was created' })
  await task('J', 'Hedge row', { state: 'chosen', via: 'project', reason: 'Its project stopped syncing to Tracker' })
  await task('M', 'Plum tree', { state: 'private', by: 'model', reason: 'It did not pass the AI rule: work notes' })
  await task('MC', 'Plum stake', { state: 'private', by: 'model', from_parent: true, reason: 'Its parent task is kept local' }, 'M')
  await task('C', 'Plum mulch', { state: 'chosen', by: 'user', reason: 'Its parent task was made local' }, 'M')
  await task('W', 'Rose cuttings', { state: 'private', by: 'words', reason: 'The user said it is private' })
  await task('O', 'Old shed', { state: 'chosen', reason: 'Kept local' })
  await settleSyncGates(); await settleBackgroundPushes()
}, 240_000)

afterAll(async () => {
  setPrivacyJudgeForTest(null)
  registry.unregister(PLUGIN)
  await stopServer()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
}, 60_000)

describe('every mark is read by other tasks at every door; its moves stay as they were', () => {
  it('a task an agent makes with task_create local:true, where its project syncs and where nothing syncs: held', async () => {
    await ensureProject('Back garden', 'local')
    for (const project of [PROJECT, 'Back garden']) {
      const made = await op('U', 'task_create', { title: `Quince ${project}`, project, local: true, record_only: true })
      const id = made.result?.id ?? made.result?.task?.id
      expect(id, JSON.stringify(made)).toBeTruthy()
      const hold = (await getTask(id)).sync_hold
      expect(hold, project).toMatchObject({ state: 'chosen' })
      expect(hold?.at_birth, project).toBeUndefined()
      const k = `Q${project.length}`
      T[k] = id
      const { keptUpItsChain } = await import('../../src/core/private-tasks/agents-kept.js')
      expect(keptUpItsChain(await getTask(id), new Map()), project).toBe(true)
    }
  })

  it('kept local by its plain pick, or by its project\'s step: other tasks read it', async () => {
    expect(await doors('B')).toEqual(OPEN)
    expect(await doors('J')).toEqual(OPEN)
  })

  it('his words, a Local an older Walnut wrote: read by other tasks', async () => {
    for (const k of ['W', 'O']) expect(await doors(k), k).toEqual(OPEN)
  })

  it('the model\'s mark, a child that took it, and one whose parent is gone: read by other tasks', async () => {
    expect(await doors('M')).toEqual(OPEN)
    expect(await doors('MC')).toEqual(OPEN)
    await updateTaskRaw(T.MC!, { parent_task_id: 'mgone000-0000' } as never, { source: 'test' })
    expect(await doors('MC')).toEqual(OPEN)
    await updateTaskRaw(T.MC!, { parent_task_id: T.M } as never, { source: 'test' })
  })

  it('a hold that only followed its parent\'s choice: read by other tasks', async () => {
    expect(await doors('C')).toEqual(OPEN)
  })

  it('a subtask moved from under a parent he called private, by another task or by the person, or whose parent is merged away: that hold is its own, and other tasks read it', async () => {
    const LOCAL = 'Its parent task is kept local'
    await task('WC', 'Rose stake', { state: 'private', by: 'words', from_parent: true, reason: LOCAL }, 'W')
    await task('WP', 'Rose tie', { state: 'chosen', by: 'user', from_parent: true, reason: LOCAL }, 'W')
    await task('X', 'Quince hedge', { state: 'private', by: 'words', reason: 'The user said it is private' })
    await task('XC', 'Quince stake', { state: 'chosen', by: 'user', from_parent: true, reason: LOCAL }, 'X')
    T.Y = await openTask('Shed roof')
    for (const k of ['WC', 'WP', 'XC']) expect(await doors(k), k).toEqual(OPEN)
    // Another task moves one under an open task; the person moves one out from under any parent.
    expect((await rest(SID.U!, 'PATCH', `/api/v1/tasks/${T.WC}`, { parent_task_id: T.Y })).status).toBe(200)
    expect((await rest(null, 'PATCH', `/api/v1/tasks/${T.WP}`, { parent_task_id: '' })).status).toBe(200)
    // The person merges its private parent into an open task.
    const merged = await rest(null, 'POST', `/api/tasks/${T.Y}/merge`, { victim_ids: [T.X] })
    expect(merged.status, JSON.stringify(merged.body)).toBe(200)
    expect((await getTask(T.XC!)).parent_task_id).toBe(T.Y)
    expect((await getTask(T.WC!)).parent_task_id).toBe(T.Y)
    await settleSyncGates(); await settleBackgroundPushes()
    for (const [k, from] of [['WC', 'W'], ['WP', 'W'], ['XC', 'X']] as const) {
      const hold = (await getTask(T[k]!)).sync_hold!
      expect(hold, k).toMatchObject({ state: 'private', by: 'words', asked: 'unknown', reason: `Kept private as it was under task ${T[from]}, which it left at ${hold.at.slice(0, 16).replace('T', ' ')} UTC.` })
      expect(hold.from_parent ?? hold.follows_parent, k).toBeUndefined()
      expect(await doors(k), k).toEqual(OPEN)
    }
    // Put back, it does not follow its parent again.
    expect((await rest(SID.U!, 'PATCH', `/api/v1/tasks/${T.WC}`, { parent_task_id: T.W })).status).toBe(200)
    expect(await doors('WC')).toEqual(OPEN)
  })

  it('a subtask moved from under a parent the model kept: judged on its own text, and read by other tasks throughout', async () => {
    const LOCAL = 'Its parent task is kept local'
    await task('M2', 'Fig tree', { state: 'private', by: 'model', reason: 'It did not pass the AI rule: work notes' })
    await task('FC', 'Fig stake', { state: 'private', by: 'model', from_parent: true, reason: LOCAL }, 'M2')
    await task('FD', 'Fig tie', { state: 'private', by: 'model', from_parent: true, reason: LOCAL }, 'M2')
    const gate = await openTask('Gate post')
    let judge!: () => void
    const judging = new Promise<void>((r) => { judge = r })
    setPrivacyJudgeForTest(async (input) => { await judging; return { private: /Fig tie/.test(input.title), reason: 'garden work' } })
    try {
      for (const k of ['FC', 'FD']) expect((await rest(SID.U!, 'PATCH', `/api/v1/tasks/${T[k]}`, { parent_task_id: gate })).status, k).toBe(200)
      const pass = tendHolds()
      for (const k of ['FC', 'FD']) {
        const hold = (await getTask(T[k]!)).sync_hold
        expect(hold, `${k} ${JSON.stringify(hold)}`).toMatchObject({ state: 'checking' })
        expect(await doors(k), k).toEqual(OPEN)
      }
      judge()
      await pass
      await settleSyncGates(); await settleBackgroundPushes()
    } finally { setPrivacyJudgeForTest(async () => ({ private: false, reason: 'garden work' })) }
    // It passed: no hold, read. Found private: its own mark, read.
    expect((await getTask(T.FC!)).sync_hold).toBeUndefined()
    expect(await doors('FC')).toEqual(OPEN)
    expect((await getTask(T.FD!)).sync_hold).toMatchObject({ state: 'private', by: 'model' })
    expect(await doors('FD')).toEqual(OPEN)
  })
})
