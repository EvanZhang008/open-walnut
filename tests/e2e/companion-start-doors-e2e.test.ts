/**
 * Every way the person starts work on the companion's own machine while the primary is away
 * (src/core/leader/start-doors.ts, start-here.ts, primary-task.ts; the experiment `companion_starts_sessions`):
 *
 *   - the phone's New Session, the web draft, a queued start's Start now, a lead's start and the console's
 *     own channel: each starts there, or says plainly why not, and with the switch off each is as before;
 *   - a door that makes its task and starts it is one press: sent again (its answer lost, the companion
 *     restarted, the primary back between) it is the same task and the same session;
 *   - a start that machine refuses leaves no task behind;
 *   - a task the primary made itself starts there only while the primary said it takes that, the copy here is
 *     whole and no older than its last word, and nothing of the task runs or waits; else the true reason.
 *
 * Real: the server (cloud mode), its backup leader, the bridge, the routes, the stores and the task copy as the
 * primary sends it. The machine's process manager is a stand-in (helpers/own-machine-pm.ts); the real one:
 * tests/integration/leader-start-twins.test.ts.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { WebSocket } from 'ws'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('companion-start-doors', { CLOUD_MODE: true }))

const env = vi.hoisted(() => {
  const before = { caps: process.env.WALNUT_CAPABILITIES, takeover: process.env.WALNUT_LEADER_TAKEOVER_MS }
  process.env.WALNUT_CAPABILITIES = 'public-door,bridge-door,cloud-exec,backup-leader,lead-approvals'
  process.env.WALNUT_LEADER_TAKEOVER_MS = '500'
  return before
})

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { addTask, getTask, setProjectMetadata, taskStoreSnapshot, updateTask } from '../../src/core/task-manager.js'
import { createDevice } from '../../src/core/device-auth.js'
import { bridgeForHost, closeAllBridges } from '../../src/web/ws/bridge-registry.js'
import { getBackupLeader } from '../../src/core/leader/backup-leader.js'
import { _resetOwnStartedForTesting } from '../../src/core/leader/own-started.js'
import { madeWhileAway } from '../../src/core/leader/start-kept.js'
import { SESSIONS_KIND, sessionsFollower } from '../../src/core/replication/kinds/sessions.js'
import { launchAs } from '../../src/core/leader/start-doors.js'
import { oweStart, owedStarts } from '../../src/core/leader/starts-owed.js'
import { payOwedStarts } from '../../src/core/leader/starts-owed-pay.js'
import { LOCAL_HOST, lookupApplied, markOpsCutByStop, recordApplied } from '../../src/core/offline-merge/ledger.js'
import { taskIdForKey } from '../../src/core/task-create-idempotency.js'
import { startSessionId } from '../../src/replica/start-core.js'
import { appendForMac, companionJournalRecords } from '../../src/core/companion-journal.js'
import { syncTaskReplica } from '../../src/core/replication/task-replica.js'
import { setLeaderPresence } from '../../src/core/server-role.js'
import { LEADER_START_CAPABILITY, LEADER_START_PRIMARY_CAPABILITY } from '../../src/providers/leader-core.js'
import { hostPrivacyNow } from '../../src/core/replication/host-private.js'
import { listQueuedOps } from '../../src/core/task-queue.js'
import { newCallId } from '../../src/lib/op-call-id.js'
import { PROGRAM_CLIENT } from '../../src/lib/tool-answer-size.js'
import type { Task } from '../../src/core/types.js'
import { waitFor } from '../helpers/poll-wait.js'
import { BOX, createStandInPm, emptyBook, fillCopy, startsSwitch } from '../helpers/own-machine-pm.js'
import { deviceCall, fakeLedHost, macDrains, type FakeLedHost } from '../helpers/led-asks-host.js'

const FOLDER = '/home/user/dock'
const DRAINS = ['task-fields', 'task-create', 'task-move', 'start-asked', 'start-dropped']
const CAPS = [LEADER_START_CAPABILITY, LEADER_START_PRIMARY_CAPABILITY]
let port = 0, phone = '', bridge = ''
let box: FakeLedHost
const sockets = new Set<WebSocket>()
const tokens = new Map<string, string>()
const { pm, answer } = createStandInPm(() => ({}))
const world = () => ({ port, walnutId: 'walnut-doors', sockets, tokens, answer, callerOf: () => who })
/** The session on that machine whose call the next `asSession` is. */
let who = { sid: '', taskId: '', title: '' }
const asSession = (sid: string, name: string, args: Record<string, unknown>) => {
  who = { sid, taskId: '', title: '' }
  return box.call(name, args, { sid, frame: { threadWrites: [], payload: { name, args, callId: newCallId(), client: PROGRAM_CLIENT } } } as never) as Promise<Record<string, any>>
}

const user = (method: string, p: string, body?: unknown, headers?: Record<string, string>) => deviceCall(port, phone, method, p, body, headers)
/** The phone's New Session. */
const fromPhone = (more: Record<string, unknown> = {}, press = crypto.randomUUID()) =>
  user('POST', '/api/v1/sessions', { host: BOX, cwd: FOLDER, message: 'Count the ropes', project: 'Dock', ...more }, { 'x-walnut-op-id': press })
/** The web draft: its press is the session id it minted. */
const fromWeb = (more: Record<string, unknown> = {}, press = crypto.randomUUID()) =>
  user('POST', '/api/sessions/quick-start', { host: BOX, cwd: FOLDER, message: 'Count the ropes', project: 'Dock', sessionId: press, ...more })
/** A task the person recorded here, not started. */
const addedHere = async () => String((await user('POST', '/api/v1/tasks', { title: 'Coil the lines', project: 'Dock' })).body.task.id)
const allTasks = async () => (await taskStoreSnapshot()).length
const runsOf = (taskId: string) => [...pm.runs.values()].filter((r) => r.taskId === taskId)

async function link(caps: string[]): Promise<void> {
  box = await fakeLedHost(world(), BOX, ['leader-v1', 'send-dedupe-v1', ...caps])
  const leader = (await getBackupLeader())!
  const led = () => leader.leadFor(BOX)?.epoch === box.book.epoch
  for (let i = 0; i < 60 && !led(); i++) { await new Promise((r) => setTimeout(r, 200)); await leader.tick() }
  expect(led()).toBe(true)
}
async function unlink(): Promise<void> {
  for (const ws of sockets) ws.terminate()
  sockets.clear()
  await waitFor(() => !bridgeForHost(BOX).connected, 10_000, 'the link to end')
}

/** The primary's tasks as its copy round brings them, and its last word on them. */
let macRows: Task[] = []
let n = 0
async function primaryMade(over: Record<string, unknown> = {}): Promise<string> {
  const id = `mprimary${String(++n).padStart(4, '0')}-aaaa`
  macRows.push({
    id, title: `Tar the hull ${n}`, status: 'todo', phase: 'TODO', priority: 'none', project: 'Dock', source: 'local', session_ids: [],
    description: 'Two coats', note: '', summary: '', created_at: new Date().toISOString(), updated_at: new Date().toISOString(), ...over,
  } as unknown as Task)
  await copyRound()
  return id
}
async function copyRound(): Promise<void> {
  const r = await syncTaskReplica({
    view: async () => ({ tasks: macRows, registry: { projects: {
      Dock: { source: 'local' as const, order_index: 0, metadata: { default_host: BOX, default_cwd: FOLDER } }, Sails: { source: 'local' as const, order_index: 1, metadata: { default_host: 'devbox', default_cwd: '/home/user/sails' } },
      // It syncs to an outside service on the primary.
      Slipway: { source: 'harbourboard' as never, order_index: 2, metadata: { default_host: BOX, default_cwd: FOLDER } },
    }, task_groups: {}, custom_tiers: [] } }),
    post: async (payload) => {
      const res = await fetch(`http://127.0.0.1:${port}/bridge/replica`, { method: 'POST', headers: { authorization: `Bearer ${bridge}`, 'content-type': 'application/json' }, body: JSON.stringify(payload) })
      const reply = await res.json() as Record<string, unknown>
      return res.ok ? { ok: true, reply } : { ok: false, outcome: 'failed', status: res.status, error: String(reply.error) }
    },
  })
  expect(r.every((x) => x.action === 'synced' || x.action === 'unchanged'), JSON.stringify(r)).toBe(true)
}
const lastWord = async (tasksBehind?: string[] | 'many') => (await getBackupLeader())!.noteHeartbeat({ walnutId: 'walnut-doors', backup: true, ...(tasksBehind ? { tasksBehind } : {}) })
const press = (id: string, body: Record<string, unknown> = {}) => user('POST', `/api/v1/tasks/${id}/start`, body)

beforeAll(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  await fs.mkdir(WALNUT_HOME, { recursive: true })
  const server: Server = await startServer({ port: 0, dev: true })
  port = (server.address() as AddressInfo).port
  phone = (await createDevice('doors-phone')).token
  bridge = (await createDevice('bridge-local', { kind: 'machine' })).token
  await setProjectMetadata('Dock', { default_host: BOX, default_cwd: FOLDER })
  await startsSwitch(true)
  await fillCopy(SESSIONS_KIND as never, sessionsFollower() as never, [])
  await link(CAPS)
  await macDrains([...DRAINS, 'task-start-primary'])
}, 180_000)

afterAll(async () => {
  closeAllBridges()
  for (const ws of sockets) ws.terminate()
  await stopServer()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
  if (env.caps === undefined) delete process.env.WALNUT_CAPABILITIES
  else process.env.WALNUT_CAPABILITIES = env.caps
  if (env.takeover === undefined) delete process.env.WALNUT_LEADER_TAKEOVER_MS
  else process.env.WALNUT_LEADER_TAKEOVER_MS = env.takeover
}, 60_000)

beforeEach(() => { pm.reset(); setLeaderPresence(false, 'test') })

describe.each([
  ['the phone\'s New Session', fromPhone, 201, { voice: true }, 'A start by voice: only your Mac does this'],
  ['the web draft', fromWeb, 200, { engine: 'codex' }, 'Only a Claude Code session starts on the cloud companion\'s machine'],
] as const)('%s', (_name, start, okStatus, onlyThere, why) => {
  it('makes the task and starts it on this machine, as the person', async () => {
    const r = await start({ mode: 'plan' })
    expect(r, JSON.stringify(r)).toMatchObject({ status: okStatus })
    const { taskId, sessionId } = r.body
    expect(pm.asked).toMatchObject([{ sid: sessionId, taskId, cwd: FOLDER, mode: 'plan', person: true }])
    expect(pm.asked[0]!.firstMessage).toContain('Count the ropes')
    expect(pm.asked[0]!.primaryTask).toBeUndefined()
    // The task's create goes to the primary, and its session is in the list at once.
    expect(await madeWhileAway(taskId)).toBe(true)
    expect(await getTask(taskId)).toMatchObject({ project: 'Dock', cwd: FOLDER })
    expect((await user('GET', '/api/v1/sessions')).body.sessions.some((s: { id: string }) => s.id === sessionId)).toBe(true)
  })

  it('the same press sent again: one task, one session, whatever happened between', async () => {
    const id = crypto.randomUUID()
    const before = await allTasks()
    const first = await start({}, id)
    const again = await start({}, id)
    expect(again.body).toMatchObject({ taskId: first.body.taskId, sessionId: first.body.sessionId })
    _resetOwnStartedForTesting() // the companion restarted
    expect((await start({}, id)).body).toMatchObject({ taskId: first.body.taskId, sessionId: first.body.sessionId })
    setLeaderPresence(true, 'test') // the primary is back
    const back = await start({}, id)
    expect(back.body.taskId, JSON.stringify(back)).toBe(first.body.taskId)
    expect(await allTasks()).toBe(before + 1)
    expect(runsOf(first.body.taskId)).toHaveLength(1)
    // Another press with the same words is another task.
    setLeaderPresence(false, 'test')
    expect((await start()).body.taskId).not.toBe(first.body.taskId)
  })

  it('two sends of one press at once: one task, one session', async () => {
    const id = crypto.randomUUID()
    const [a, b] = await Promise.all([start({}, id), start({}, id)])
    expect([a.status, b.status], JSON.stringify([a, b])).toEqual([okStatus, okStatus])
    expect(a.body.taskId).toBe(b.body.taskId)
    expect(runsOf(a.body.taskId)).toHaveLength(1)
  })

  it('its answer lost: the press sent again finds the session, and starts none', async () => {
    const id = crypto.randomUUID()
    pm.start = 'lost'
    const lost = await start({}, id)
    expect(lost.status, JSON.stringify(lost)).toBe(504)
    const taskId = lost.body.taskId as string
    expect(taskId).toBeTruthy()
    pm.start = 'ok'
    await waitFor(() => !bridgeForHost(BOX).connected, 10_000, 'the link to end')
    await link(CAPS)
    const again = await start({}, id)
    expect(again.body, JSON.stringify(again)).toMatchObject({ taskId, sessionId: runsOf(taskId)[0]!.sid })
    expect(runsOf(taskId)).toHaveLength(1)
  }, 60_000)

  it('refused by that machine: why, and no task is left', async () => {
    for (const how of ['full', 'old_primary'] as const) {
      pm.start = how
      const before = await allTasks()
      const r = await start()
      expect(r.status, JSON.stringify(r)).toBe(503)
      const words = typeof r.body.error === 'string' ? r.body.error : r.body.error.message
      expect(words).toMatch(/Nothing was started\. Press Start again once your Mac is back\.$/)
      expect(await allTasks()).toBe(before)
      expect(pm.asked).toHaveLength(0)
    }
  })

  it('what only the primary does is said, and no task is left', async () => {
    const before = await allTasks()
    const r = await start({ message: '', engine: 'claude' })
    expect(JSON.stringify(r.body)).toMatch(/start with no first message|message/)
    expect(r.status).toBeGreaterThanOrEqual(400)
    const other = await start(onlyThere)
    expect(other.status, JSON.stringify(other)).toBe(503)
    expect(JSON.stringify(other.body)).toContain(why)
    expect(await allTasks()).toBe(before)
    expect([pm.asked.length, pm.checked.length]).toEqual([0, 0])
  })

  it('an older process manager there is asked to start nothing, not even to check', async () => {
    await unlink()
    await link([LEADER_START_CAPABILITY])
    const before = await allTasks()
    const r = await start()
    expect(JSON.stringify(r.body)).toContain('older Walnut')
    expect([pm.asked.length, pm.checked.length, await allTasks()]).toEqual([0, 0, before])
    await unlink()
    await link(CAPS)
  }, 60_000)

  it('with the switch off nothing of it is this door\'s', async () => {
    await startsSwitch(false)
    try {
      await start()
      expect([pm.asked.length, pm.checked.length]).toEqual([0, 0])
    } finally { await startsSwitch(true) }
  })
})

describe('a start a restart cut, asked again under its id', () => {
  const key = (opId: string) => ({ hostKey: LOCAL_HOST, home: WALNUT_HOME, opId, rev: 1 })
  /** The row the stop leaves of a write that still ran; `taskId` where it was a start made here, with the session its op id names. */
  const cutRow = (opId: string, route: string, taskId?: string) => recordApplied(key(opId), { outcome: 'cut', source: 'http', route, ...(taskId ? { taskId, startSid: startSessionId(opId, taskId) } : {}) })
  const startOf = (id: string, op: string) => user('POST', `/api/v1/tasks/${id}/start`, { message: 'Count the ropes' }, { 'x-walnut-op-id': op })

  it('the stop writes down which task each was starting', async () => {
    pm.start = 'slow'
    const ops = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()], id = await addedHere()
    const sent = [fromPhone({}, ops[0]), user('POST', '/api/sessions/quick-start', { host: BOX, cwd: FOLDER, message: 'Count the ropes', project: 'Dock', sessionId: 'draft-1' }, { 'x-walnut-op-id': ops[1]! }), startOf(id, ops[2]!)]
    await waitFor(() => pm.asked.length === 3, 20_000, 'the three starts to be under way')
    markOpsCutByStop()
    const made = [taskIdForKey(`press:${ops[0]}`), taskIdForKey('press:draft-1'), id]
    expect(ops.map((op) => lookupApplied(key(op))?.taskId)).toEqual(made)
    // The very session each makes, by the id its start goes by.
    expect(ops.map((op) => lookupApplied(key(op))?.startSid)).toEqual([startSessionId(ops[0]!, made[0]!), startSessionId('draft-1', made[1]!), startSessionId(ops[2]!, id)])
    await unlink()
    await Promise.all(sent)
    // All three are owed: paid here, never in the middle of the next test.
    pm.starting.clear(); pm.start = 'ok'
    await link(CAPS)
    await waitFor(async () => (await owedStarts()).length === 0, 30_000, 'the three to be made')
    expect(made.map((taskId) => runsOf(taskId).length)).toEqual([1, 1, 1])
  }, 60_000)

  it('cut before it made anything: made now, once, however often it is asked', async () => {
    const op = crypto.randomUUID(), taskId = taskIdForKey(`press:${op}`), before = await allTasks()
    cutRow(op, 'POST /api/v1/sessions', taskId)
    const both = await Promise.all([fromPhone({}, op), fromPhone({}, op)])
    for (const r of [...both, await fromPhone({}, op)]) expect(r, JSON.stringify(r)).toMatchObject({ status: 201, body: { taskId, sessionId: startSessionId(op, taskId) } })
    expect([runsOf(taskId).length, await allTasks()]).toEqual([1, before + 1])
  })

  it('cut after it started: its session, and nothing is started or sent', async () => {
    const id = await addedHere(), op = crypto.randomUUID()
    const sid = (await startOf(id, op)).body.sessionId
    cutRow(op, `POST /api/v1/tasks/${id}/start`, id)
    const asked = pm.asked.length
    expect(await startOf(id, op)).toMatchObject({ status: 200, body: { taskId: id, sessionId: sid, started: true, duplicate: true } })
    expect(pm.asked).toHaveLength(asked)
  })

  it('the task got another session meanwhile: that one is named, and nobody says that this start made it', async () => {
    const id = await addedHere(), op = crypto.randomUUID()
    const other = (await startOf(id, crypto.randomUUID())).body.sessionId
    cutRow(op, `POST /api/v1/tasks/${id}/start`, id)
    const r = await startOf(id, op)
    expect(r).toMatchObject({ status: 409, body: { error: { code: 'session_exists' }, existing_session_id: other } })
    expect(r.body.started).toBeUndefined()
  })

  it('with the primary now and no word of it yet: asked again in a moment, never started beside it', async () => {
    const id = await addedHere(), op = crypto.randomUUID()
    cutRow(op, `POST /api/v1/tasks/${id}/start`, id)
    await oweStart({ taskId: id, opId: op, body: {}, by: { person: true, unproven: false }, at: Date.now() })
    setLeaderPresence(true, 'test')
    expect(await startOf(id, op)).toMatchObject({ status: 503, body: { error: { code: 'start_not_known' } } })
    await emptyBook()
    expect(pm.asked).toHaveLength(0)
  })

  it('any other cut write is refused as before', async () => {
    const op = crypto.randomUUID(), id = await addedHere()
    cutRow(op, `POST /api/v1/tasks/${id}/start`)
    expect(await startOf(id, op)).toMatchObject({ status: 409, body: { error: { code: 'op_cut_by_restart' } } })
  })
})

describe('a project whose default engine is another than Claude Code', () => {
  beforeAll(async () => { await setProjectMetadata('Forge', { default_host: BOX, default_cwd: FOLDER, default_engine: 'codex' }) })

  it.each([['the phone', fromPhone], ['the web draft', fromWeb]] as const)('from %s: Claude Code runs, as online, and the answer says so', async (_name, start) => {
    const r = await start({ project: 'Forge' })
    expect(r.body, JSON.stringify(r)).toMatchObject({ fallback: { from: 'codex', to: 'claude', why: 'mac_away', host: BOX } })
    expect(pm.asked).toMatchObject([{ insteadOf: 'codex' }])
  })

  it('chosen for this start: refused in plain words, and no task is left', async () => {
    const before = await allTasks()
    for (const start of [fromPhone, fromWeb]) {
      const r = await start({ engine: 'codex' })
      expect(r.status, JSON.stringify(r)).toBe(503)
      expect(JSON.stringify(r.body)).toContain('Only a Claude Code session starts on the cloud companion\'s machine')
    }
    expect([pm.asked.length, await allTasks()]).toEqual([0, before])
  })

  it('with Claude Code the default, nothing of it is said', async () => {
    expect((await fromPhone()).body.fallback).toBeUndefined()
    expect(pm.asked[0]!.insteadOf).toBeUndefined()
  })
})

describe('a local task runs here like any other', () => {
  const stranger = crypto.randomUUID()
  beforeAll(copyRound)

  it.each([['the phone\'s New Session', fromPhone], ['the web draft', fromWeb]] as const)('%s in a project that syncs outside: every session here reads it, and the mark stays', async (_name, start) => {
    const { taskId, sessionId } = (await start({ project: 'Slipway' })).body
    expect(await asSession(sessionId, 'task_get', { id: taskId })).toMatchObject({ ok: true, result: { id: taskId } })
    const wrote = await asSession(sessionId, 'task_update', { id: taskId, description: 'Half of them' })
    expect(wrote, JSON.stringify(wrote)).toMatchObject({ ok: true })
    expect((await getTask(taskId)).description).toBe('Half of them')
    expect(await press(taskId)).toMatchObject({ status: 409, body: { existing_session_id: sessionId } })
    expect(await asSession(stranger, 'task_get', { id: taskId })).toMatchObject({ ok: true, result: { id: taskId } })
    // The pick goes to the primary with the task, and off every other host.
    expect((await getTask(taskId)).sync_hold).toMatchObject({ target: 'harbourboard', at_birth: true })
    expect((await listQueuedOps()).some((op) => op.type === 'create' && op.task.id === taskId && op.task.sync_hold?.state === 'chosen')).toBe(true)
    expect((await hostPrivacyNow()).forHost!(['devbox']).tasks.has(taskId)).toBe(true)
  })

  it.each(['the person', 'another session'] as const)('one the person made local here, and one the primary made, start for %s', async (by) => {
    await lastWord([])
    pm.modes = { [stranger]: 'default' }
    const made = await user('POST', '/api/v1/tasks', { title: 'Sand the keel', project: 'Dock', local: true, description: 'By hand' })
    const here = (made.body.task?.id ?? made.body.id) as string
    expect((await getTask(here)).sync_hold, JSON.stringify(made)).toMatchObject({ asked: 'private' })
    const there = await primaryMade({ sync_hold: { target: 'local', state: 'private', by: 'user', at: new Date().toISOString() } })
    for (const id of [here, there]) {
      const r = by === 'the person' ? await press(id) : await asSession(stranger, 'task_start', { id })
      expect(r, JSON.stringify(r)).toMatchObject(by === 'the person' ? { status: 200, body: { started: true } } : { ok: true })
      expect(runsOf(id)).toHaveLength(1)
      expect((await getTask(id)).sync_hold).toBeTruthy()
    }
  })
})

it('the phone is offered this machine and its projects\' folders while the primary is away', async () => {
  expect((await user('GET', '/api/v1/sessions/launch-options')).body).toMatchObject({ primaryOffline: true, hosts: [{ alias: BOX }], dirs: [{ cwd: FOLDER, host: BOX }] })
})

it('the console\'s own channel goes the same way', async () => {
  const r = await launchAs({ person: true, unproven: false }, { message: 'Oil the winch', cwd: FOLDER, host: BOX, project: 'Dock', needsPrimary: [], source: 'web-ui' })
  expect(r).toMatchObject({ kind: 'answer', status: 200, body: { started: true } })
  expect(pm.asked).toMatchObject([{ person: true, cwd: FOLDER }])
})

describe('a task the primary made itself', () => {
  beforeEach(async () => { macRows = []; await lastWord([]) })

  it('starts here, once, and the start says whose task it is', async () => {
    const id = await primaryMade()
    const r = await press(id)
    expect(r, JSON.stringify(r)).toMatchObject({ status: 200, body: { taskId: id, started: true } })
    expect(pm.asked).toMatchObject([{ taskId: id, cwd: FOLDER, person: true, primaryTask: true }])
    expect(pm.asked[0]!.firstMessage).toContain('Two coats')
    // Pressed again: what a person reads, and the session to open. An agent reads how to write to it.
    const again = await press(id)
    expect(again).toMatchObject({ status: 409, body: { existing_session_id: r.body.sessionId, error: { code: 'session_exists' } } })
    expect(again.body.error.message).toBe(`Task "Tar the hull ${n}" is already started or starting. Nothing more was started. Open it to read it or write to it.`)
    expect(JSON.stringify(await asSession(r.body.sessionId, 'task_start', { id }))).toContain('task_send')
    // And an update made there says how it runs.
    const updated = await asSession(r.body.sessionId, 'task_update', { id, priority: 'important' })
    expect(updated.result?.task?.execution?.state, JSON.stringify(updated)).toBe('running')
    expect(runsOf(id)).toHaveLength(1)
  })

  it('on the machine the person picks, or the task\'s own, before its project\'s', async () => {
    const picked = await primaryMade({ project: 'Sails' })
    expect((await press(picked)).body.error).toMatchObject({ why: 'task_runs_elsewhere' })
    expect((await press(picked, { host: BOX, cwd: '/home/user/loft' })).status).toBe(200)
    const own = await primaryMade({ project: 'Sails', cwd: '/home/user/slip', cwd_place: { host: BOX, machine: 'cloudbox' } })
    await press(own)
    const away = await primaryMade({ cwd: '/home/user/slip', cwd_place: { host: 'devbox', machine: 'devbox' } })
    expect((await press(away)).body.error).toMatchObject({ why: 'task_runs_elsewhere' })
    expect(pm.asked.map((a) => [a.taskId, a.cwd])).toEqual([[picked, '/home/user/loft'], [own, '/home/user/slip']])
  })

  it('a task with a session or a queued start, a lead, a done one, one with a workspace: the primary\'s, and why', async () => {
    const cases: Array<[Record<string, unknown>, string]> = [
      [{ exec_session_id: crypto.randomUUID() }, 'task_has_session'],
      [{ start_queue: { at: new Date().toISOString(), parent_id: 'x', caller_sid: '', params: {} } }, 'start_queued'],
      [{ last_start: { id: 'a', at: new Date().toISOString(), state: 'starting' } }, 'start_queued'],
      [{ org_role: 'lead' }, 'lead_needs_mac'],
      [{ phase: 'COMPLETE', status: 'done' }, 'task_done'],
    ]
    for (const [over, why] of cases) {
      const id = await primaryMade(over)
      const r = await press(id)
      expect(r, JSON.stringify([over, r])).toMatchObject({ status: 503, body: { error: { code: 'needs_leader', why } } })
      expect(r.body.error.message).toMatch(/Nothing was started\. Press Start again once your Mac is back\.$/)
      expect(companionJournalRecords().some((x) => x.kind === 'start-asked' && x.taskId === id)).toBe(false)
    }
    expect(pm.asked).toHaveLength(0)
  })

  it('a queued start\'s Start now, and a lead\'s start, answer as its Start does', async () => {
    const queued = await primaryMade({ start_queue: { at: new Date().toISOString(), parent_id: 'x', caller_sid: '', params: {} } })
    expect(await user('POST', `/api/v1/tasks/${queued}/start-queue/start`, {})).toMatchObject({ status: 503, body: { error: { why: 'start_queued' } } })
    const lead = await primaryMade({ org_role: 'lead' })
    expect(await user('POST', `/api/v1/org/nodes/${lead}/start`, {})).toMatchObject({ status: 503, body: { error: { why: 'lead_needs_mac' } } })
    expect((await user('POST', `/api/v1/org/nodes/${lead}/start`, { auto: true })).status).toBe(501)
    expect(pm.asked).toHaveLength(0)
  })

  it('the copy here is older than the primary\'s last word, or that is not known: the primary\'s', async () => {
    const id = await primaryMade()
    for (const word of [[id], 'many', undefined] as const) {
      await lastWord(word as string[] | 'many' | undefined)
      expect((await press(id)).body.error, String(word)).toMatchObject({ why: 'copy_behind' })
    }
    await lastWord(['another-task'])
    expect((await press(id)).status).toBe(200)
  })

  it('the copy here is behind, and the person typed words: kept, and made once it is not', async () => {
    const id = await primaryMade()
    await lastWord([id])
    const { body } = await press(id, { message: 'Mind the far bed' })
    expect(body.error).toMatchObject({ why: 'copy_behind', message: expect.stringMatching(/Nothing was started yet\. Your start is kept/) })
    expect(await owedStarts()).toMatchObject([{ taskId: id, body: { message: 'Mind the far bed' } }])
    expect(runsOf(id)).toEqual([])
    await lastWord([])
    await payOwedStarts()
    await waitFor(async () => runsOf(id).length === 1 && (await owedStarts()).length === 0, 30_000, 'it to be made')
  }, 60_000)

  it('given to another machine while the primary is away: never on this one too, and the words say where it went', async () => {
    const id = await primaryMade()
    await macDrains([...DRAINS, 'task-start-primary', 'start-given'])
    try {
      expect(appendForMac({ kind: 'start-given', taskId: id, host: 'devbox' }, { limit: true })).toMatchObject({ ok: true })
      const r = await press(id)
      expect(r, JSON.stringify(r)).toMatchObject({ status: 503, body: { error: { code: 'needs_leader', why: 'given_to_host', message: expect.stringContaining('given to devbox') } } })
      expect(pm.asked).toHaveLength(0)
      expect(runsOf(id)).toEqual([])
    } finally { await macDrains([...DRAINS, 'task-start-primary']) }
  })

  it('edited here since: still whole, and it starts with the edit', async () => {
    const id = await primaryMade()
    await updateTask(id, { note: 'Mind the rudder' }, { source: 'api' })
    expect((await press(id)).status).toBe(200)
  })

  it('an older primary, which never said it takes that: the primary\'s', async () => {
    const id = await primaryMade()
    await macDrains(DRAINS)
    try {
      expect((await press(id)).body.error).toMatchObject({ why: 'mac_too_old' })
      expect(pm.asked).toHaveLength(0)
    } finally { await macDrains([...DRAINS, 'task-start-primary']) }
  })

  it('from the web draft and the phone, on that task: the same start', async () => {
    const a = await primaryMade(), b = await primaryMade()
    expect((await fromWeb({ taskId: a })).body, 'web').toMatchObject({ taskId: a })
    expect((await fromPhone({ taskId: b })).body, 'phone').toMatchObject({ taskId: b })
    expect(pm.asked.map((x) => [x.taskId, x.primaryTask])).toEqual([[a, true], [b, true]])
  })

  it('with the switch off it is as before', async () => {
    const id = await primaryMade()
    await startsSwitch(false)
    try { expect(await press(id)).toMatchObject({ status: 503, body: { error: { code: 'needs_leader', message: expect.stringContaining('This task waits for your Mac, which starts it. Nothing was started.') } } }) } finally { await startsSwitch(true) }
    expect(pm.asked).toHaveLength(0)
  })
})

describe('a subtask a session started here makes', () => {
  const hold = (state: string) => ({ target: 'harbourboard', state, by: 'user', reason: 'Kept local', at: new Date().toISOString() })
  /** What the record of a subtask that session makes says of outside services. */
  const said = async (sid: string, title: string) => {
    const made = await asSession(sid, 'task_create', { title, description: 'Two rows of ferns', record_only: true })
    expect(made, JSON.stringify(made)).toMatchObject({ ok: true })
    const rec = () => companionJournalRecords().find((r) => r.kind === 'task-create' && (r as { taskId?: unknown }).taskId === made.result.id) as Record<string, unknown> | undefined
    await waitFor(() => !!rec(), 10_000, `the record of ${title}`)
    return ['notLocal', 'localOnly', 'asAbove'].filter((k) => rec()![k] !== undefined)
  }
  const startedOn = async (over: Record<string, unknown>) => {
    const id = await primaryMade({ project: 'Slipway', source: 'harbourboard', ...over })
    await press(id)
    return runsOf(id)[0]!.sid as string
  }
  it('is not local only when nothing above it is: its record says what this box knows', async () => {
    await lastWord([])
    expect(await said(await startedOn({}), 'Fern row')).toEqual(['notLocal'])
    const top = await primaryMade({ project: 'Slipway', sync_hold: hold('private') })
    expect(await said(await startedOn({ source: 'local', sync_hold: hold('chosen') }), 'Moss row')).toEqual(['localOnly'])
    expect(await said(await startedOn({ parent_task_id: top }), 'Ivy row')).toEqual(['localOnly'])
    expect(await said(await startedOn({ source: 'local', sync_hold: hold('checking') }), 'Reed row')).toEqual(['asAbove'])
    // A session this box knows nothing of: whose subtask it is, is not known here.
    expect(await said(crypto.randomUUID(), 'Lone row')).toEqual([])
  })
})

it('a local task made on the primary\'s copy stays out: addTask here is this box\'s own create', async () => {
  const { task } = await addTask({ title: 'Splice the line', project: 'Dock' })
  expect((await press(task.id)).body.error).toMatchObject({ why: 'copy_behind' })
})
