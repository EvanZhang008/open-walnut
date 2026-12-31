/**
 * Which private marks keep a task's threads from other agents (src/core/private-tasks/agents-kept.ts keptFromAgents),
 * asked by every door the same way: an agent's read (thread_get), its write (a reply on the card) and a program's live
 * socket (web/ws/handler.ts). Keeping a task off an outside service is not keeping it from other agents: a task kept
 * local by its create's plain pick or by its project's step is read by other tasks; one the model kept from a service
 * is kept until its own session says it holds nothing private (POST /tasks/:id/outside-only), while its words stay
 * as they were; one that took its parent's mark follows its parent's verdict; every other mark (his words, a person's
 * Local, a check under way) is kept, and only his own words release it. And the two routes that change it: only the
 * task's own session, only on the model's mark; the list of holds that follow a parent written whole or not at all,
 * only a choice nobody asked for under a parent the model kept. Private follows the task, not its place: a subtask
 * moved, or whose parent is merged away, by another task or by the person, keeps what his kind of hold kept, and one
 * the model kept is kept while it is judged on its own text.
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
import { broadcastEvent, programSendsSettled } from '../../src/web/ws/handler.js'
import { _forgetKeptIndexForTests } from '../../src/core/org/thread-kept-read.js'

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
  _forgetKeptIndexForTests()
  const read = JSON.stringify(await op('U', 'thread_get', { id: TH[k], task: T[k] })).includes(WORDS)
  const ws = new WebSocket(`${base.replace('http', 'ws')}/ws`, { headers: { 'x-walnut-caller-sid': SID.U! } })
  const got: string[] = []
  ws.on('message', (d) => { const f = JSON.parse(d.toString()); if (f.type === 'event' && f.name === 'test:card') got.push(JSON.stringify(f.data)) })
  await new Promise<void>((r, j) => { ws.once('open', () => r()); ws.once('error', j) })
  broadcastEvent('test:card', { taskId: T[k], thread: { id: TH[k], reply: WORDS } })
  await programSendsSettled()
  await vi.waitFor(() => expect(got.length).toBe(1))
  ws.close()
  // A write a kept task allows none of (thread-kept-write.ts): its card's state.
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
const KEPT = { read: false, socket: false, write: false }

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

describe('which marks keep a task\'s threads from other agents, at every door', () => {
  it('a task an agent makes with task_create local:true, where its project syncs and where nothing syncs: kept', async () => {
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
      const { keptFromAgents } = await import('../../src/core/private-tasks/agents-kept.js')
      expect(keptFromAgents(await getTask(id), new Map()), project).toBe(true)
    }
  })

  it('kept local by its plain pick, or by its project\'s step: other tasks read it', async () => {
    expect(await doors('B')).toEqual(OPEN)
    expect(await doors('J')).toEqual(OPEN)
  })

  it('his words, a Local an older Walnut wrote: kept, and its own session cannot release it', async () => {
    for (const k of ['W', 'O']) expect(await doors(k), k).toEqual(KEPT)
    const said = await rest(SID.W!, 'POST', `/api/v1/tasks/${T.W}/outside-only`, {})
    expect([said.status, said.body.error?.code]).toEqual([409, 'user_decision'])
    expect(said.body.error?.message).toMatch(/user's own words/)
  })

  it('the model\'s mark: kept, until its own session says it holds nothing private; another task may not say so; changed words keep it again', async () => {
    expect(await doors('M')).toEqual(KEPT)
    expect((await rest(SID.U!, 'POST', `/api/v1/tasks/${T.M}/outside-only`, {})).status).toBe(403)
    expect((await rest(null, 'POST', `/api/v1/tasks/${T.M}/outside-only`, {})).status).toBe(403)
    const said = await rest(SID.M!, 'POST', `/api/v1/tasks/${T.M}/outside-only`, {})
    expect(said.status, JSON.stringify(said.body)).toBe(200)
    const hold = (await getTask(T.M!)).sync_hold!
    // Its state, time and outside services stay; the reason he reads says who said it, when.
    expect(hold).toMatchObject({ state: 'private', by: 'model', at: AT, outside_only: { sid: SID.M } })
    expect(hold.reason).toMatch(/^It did not pass the AI rule: work notes Its own session said at .* UTC that it holds nothing private/)
    expect(await doors('M')).toEqual(OPEN)
    // A child that took its mark follows it.
    expect(await doors('MC')).toEqual(OPEN)
    // Its words changed: what it said no longer holds.
    await updateTaskRaw(T.M!, { description: 'The plum tree is moving.' } as never, { source: 'test' })
    expect(await doors('M')).toEqual(KEPT)
    expect(await doors('MC')).toEqual(KEPT)
    await updateTaskRaw(T.M!, { description: '' } as never, { source: 'test' })
  })

  it('a child that took its parent\'s mark follows it; a parent gone leaves its own mark, kept', async () => {
    await rest(SID.M!, 'POST', `/api/v1/tasks/${T.M}/outside-only`, {})
    expect(await doors('MC')).toEqual(OPEN)
    await updateTaskRaw(T.MC!, { parent_task_id: 'mgone000-0000' } as never, { source: 'test' })
    expect(await doors('MC')).toEqual(KEPT)
    await updateTaskRaw(T.MC!, { parent_task_id: T.M } as never, { source: 'test' })
  })

  it('holds that only followed their parent\'s choice: marked by a session as a whole list or not at all, then they follow it', async () => {
    expect(await doors('C')).toEqual(KEPT)
    const at = (k: string) => ({ id: T[k]!, at: AT })
    // One of the list is not a chosen hold under a parent: nothing is written.
    const wrong = await rest(SID.U!, 'POST', '/api/v1/private-tasks/follows-parent', [at('C'), at('W')])
    expect([wrong.status, wrong.body.error?.code]).toEqual([409, 'not_as_listed'])
    expect((await getTask(T.C!)).sync_hold?.follows_parent).toBeUndefined()
    // Its time is not the listed one: nothing either.
    expect((await rest(SID.U!, 'POST', '/api/v1/private-tasks/follows-parent', [{ id: T.C, at: '2026-12-30T00:00:00.000Z' }])).status).toBe(409)
    expect((await rest(null, 'POST', '/api/v1/private-tasks/follows-parent', [at('C')])).status).toBe(403)
    // A session Walnut does not know is no task's.
    expect((await rest('7fffffff-aaaa-4bbb-8ccc-000000000000', 'POST', '/api/v1/private-tasks/follows-parent', [at('C')])).status).toBe(403)
    const done = await rest(SID.U!, 'POST', '/api/v1/private-tasks/follows-parent', [at('C')])
    expect([done.status, done.body]).toEqual([200, { written: 1 }])
    // Its parent M said it holds nothing private: C, which follows it, is read too.
    expect(await doors('C')).toEqual(OPEN)
  })

  it('the list of holds that follow a parent takes only a choice nobody asked for, not his words, under a parent the model kept', async () => {
    await task('A1', 'Pear spur', { state: 'chosen', by: 'user', asked: 'private', reason: 'Kept private' }, 'U')
    await task('A2', 'Pear wall', { state: 'chosen', by: 'words', reason: 'The user said it is private' }, 'M')
    await task('A3', 'Pear ladder', { state: 'chosen', by: 'user', reason: 'Its parent task was made local' }, 'U')
    for (const k of ['A1', 'A2', 'A3']) {
      const r = await rest(SID.U!, 'POST', '/api/v1/private-tasks/follows-parent', [{ id: T[k]!, at: AT }])
      expect([r.status, r.body.error?.code, r.body.refused?.map((x: Any) => x.id)], k).toEqual([409, 'not_as_listed', [T[k]]])
      expect((await getTask(T[k]!)).sync_hold?.follows_parent, k).toBeUndefined()
      expect(await doors(k), k).toEqual(KEPT)
    }
  })

  it('a subtask moved from under a parent he called private, by another task or by the person, or whose parent is merged away: that hold is its own, kept', async () => {
    const LOCAL = 'Its parent task is kept local'
    await task('WC', 'Rose stake', { state: 'private', by: 'words', from_parent: true, reason: LOCAL }, 'W')
    await task('WP', 'Rose tie', { state: 'chosen', by: 'user', from_parent: true, reason: LOCAL }, 'W')
    await task('X', 'Quince hedge', { state: 'private', by: 'words', reason: 'The user said it is private' })
    await task('XC', 'Quince stake', { state: 'chosen', by: 'user', from_parent: true, reason: LOCAL }, 'X')
    T.Y = await openTask('Shed roof')
    for (const k of ['WC', 'WP', 'XC']) expect(await doors(k), k).toEqual(KEPT)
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
      expect(await doors(k), k).toEqual(KEPT)
    }
    // Its own session cannot lift what his words kept, and put back it does not follow its parent again.
    expect((await rest(SID.WC!, 'POST', `/api/v1/tasks/${T.WC}/outside-only`, {})).body.error?.code).toBe('user_decision')
    expect((await rest(SID.U!, 'PATCH', `/api/v1/tasks/${T.WC}`, { parent_task_id: T.W })).status).toBe(200)
    expect(await doors('WC')).toEqual(KEPT)
  })

  it('a subtask moved from under a parent the model kept: kept while it is judged on its own text, then as the model finds it', async () => {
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
        expect(await doors(k), k).toEqual(KEPT)
      }
      judge()
      await pass
      await settleSyncGates(); await settleBackgroundPushes()
    } finally { setPrivacyJudgeForTest(async () => ({ private: false, reason: 'garden work' })) }
    // It passed: no hold, read. Found private: its own mark, which its own session may lift.
    expect((await getTask(T.FC!)).sync_hold).toBeUndefined()
    expect(await doors('FC')).toEqual(OPEN)
    expect((await getTask(T.FD!)).sync_hold).toMatchObject({ state: 'private', by: 'model' })
    expect(await doors('FD')).toEqual(KEPT)
    expect((await rest(SID.FD!, 'POST', `/api/v1/tasks/${T.FD}/outside-only`, {})).status).toBe(200)
    expect(await doors('FD')).toEqual(OPEN)
  })
})
