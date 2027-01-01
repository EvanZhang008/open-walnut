/**
 * A start on the companion's own machine whose answer never came is owed until it has one
 * (src/core/leader/starts-owed.ts, starts-owed-pay.ts; the experiment `companion_starts_sessions`):
 *
 *   - whatever door it came through, it is on the companion's disk before it goes out, and a companion that
 *     restarted pays it once under its own op id: one task, one session, its own words;
 *   - with the primary back first, the start is in the journal the primary reads, as the one who asked for it;
 *   - the task deleted or closed, or started again by the person, ends it; a session's start waits for it;
 *   - an answer ends it, unless this server is on its way down.
 *
 * Real: the server (cloud mode), its backup leader, the routes, the stores and the journal. The machine's process
 * manager is a stand-in (helpers/own-machine-pm.ts); on real processes, with a real restart:
 * tests/e2e/companion-starts-handover-e2e.test.ts.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { WebSocket } from 'ws'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('companion-starts-owed', { CLOUD_MODE: true }))

const env = vi.hoisted(() => {
  const before = { caps: process.env.WALNUT_CAPABILITIES, takeover: process.env.WALNUT_LEADER_TAKEOVER_MS }
  process.env.WALNUT_CAPABILITIES = 'public-door,bridge-door,cloud-exec,backup-leader,lead-approvals'
  process.env.WALNUT_LEADER_TAKEOVER_MS = '500'
  return before
})

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { deleteTask, getTask, setProjectMetadata, taskStoreSnapshot } from '../../src/core/task-manager.js'
import { createDevice } from '../../src/core/device-auth.js'
import { bus, EventNames } from '../../src/core/event-bus.js'
import { closeAllBridges } from '../../src/web/ws/bridge-registry.js'
import { getBackupLeader } from '../../src/core/leader/backup-leader.js'
import { _resetOwnStartedForTesting } from '../../src/core/leader/own-started.js'
import { _resetStartsOwedForTesting, endsDebt, owedStarts } from '../../src/core/leader/starts-owed.js'
import { _resetOwedPayingForTesting, payOwedStarts } from '../../src/core/leader/starts-owed-pay.js'
import { keepStartForMac } from '../../src/core/leader/start-kept.js'
import { SESSIONS_KIND, sessionsFollower } from '../../src/core/replication/kinds/sessions.js'
import { launchAs } from '../../src/core/leader/start-doors.js'
import { startSessionId } from '../../src/replica/start-core.js'
import { companionJournalRecords, drainCompanionJournal } from '../../src/core/companion-journal.js'
import { setLeaderPresence } from '../../src/core/server-role.js'
import { markServerStopping, resetServerStopping } from '../../src/core/server-stopping.js'
import { LEADER_START_CAPABILITY, LEADER_START_PRIMARY_CAPABILITY } from '../../src/providers/leader-core.js'
import { waitFor } from '../helpers/poll-wait.js'
import { BOX, createStandInPm, fillCopy, startsSwitch } from '../helpers/own-machine-pm.js'
import { deviceCall, fakeLedHost, macDrains, type FakeLedHost } from '../helpers/led-asks-host.js'

const FOLDER = '/home/user/garden'
const KINDS = ['task-fields', 'task-create', 'task-move', 'start-asked', 'start-dropped', 'task-start-primary', 'start-owed']
let port = 0, phone = ''
let box: FakeLedHost
const sockets = new Set<WebSocket>()
const { pm, answer } = createStandInPm(() => ({}))
const user = (method: string, p: string, body?: unknown, headers?: Record<string, string>) => deviceCall(port, phone, method, p, body, headers)
const runsOf = (taskId: string) => [...pm.runs.values()].filter((r) => r.taskId === taskId)
/** A task the person recorded here, not started. */
const bed = async (title = 'Weed the bean row') => String((await user('POST', '/api/v1/tasks', { title, project: 'Garden' })).body.task.id)
/** As a companion that just restarted: what it knows is what is on its disk. */
const restarted = () => { _resetStartsOwedForTesting(); _resetOwedPayingForTesting(); _resetOwnStartedForTesting() }

beforeAll(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  await fs.mkdir(WALNUT_HOME, { recursive: true })
  const server: Server = await startServer({ port: 0, dev: true })
  port = (server.address() as AddressInfo).port
  phone = (await createDevice('garden-phone')).token
  await setProjectMetadata('Garden', { default_host: BOX, default_cwd: FOLDER })
  await startsSwitch(true)
  await fillCopy(SESSIONS_KIND as never, sessionsFollower() as never, [])
  box = await fakeLedHost({ port, walnutId: 'walnut-owed', sockets, tokens: new Map(), answer, callerOf: () => ({ sid: '', taskId: '', title: '' }) } as never, BOX, ['leader-v1', 'send-dedupe-v1', LEADER_START_CAPABILITY, LEADER_START_PRIMARY_CAPABILITY])
  const leader = (await getBackupLeader())!
  await waitFor(async () => { await leader.tick(); return leader.leadFor(BOX)?.epoch === box.book.epoch }, 15_000, 'the companion to lead its machine')
  await macDrains(KINDS)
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

/** Each door, as the person uses it; the press id, and the task it starts. */
const DOORS: Array<[string, (op: string) => Promise<{ status: number; body: Record<string, any> }>]> = [
  ['the phone\'s New Session', (op) => user('POST', '/api/v1/sessions', { host: BOX, cwd: FOLDER, message: 'Count the beds', project: 'Garden' }, { 'x-walnut-op-id': op })],
  ['the web draft', (op) => user('POST', '/api/sessions/quick-start', { host: BOX, cwd: FOLDER, message: 'Count the beds', project: 'Garden', sessionId: op })],
  ['a task\'s Start', async (op) => user('POST', `/api/v1/tasks/${await bed()}/start`, { message: 'Count the beds' }, { 'x-walnut-op-id': op })],
  ['Start now', async (op) => user('POST', `/api/v1/tasks/${await bed('Count the beds')}/start-queue/start`, {}, { 'x-walnut-op-id': op })],
  ['the console\'s own channel', async (op) => {
    const r = await launchAs({ person: true, unproven: false }, { id: op, message: 'Count the beds', cwd: FOLDER, host: BOX, project: 'Garden', needsPrimary: [], source: 'web-ui' })
    return r as unknown as { status: number; body: Record<string, any> }
  }],
]

describe.each(DOORS)('%s, its start with no answer', (_name, press) => {
  /** The press whose start broke off there: the answer says it may have started, and it is owed. */
  async function cutOff(): Promise<{ op: string; taskId: string }> {
    pm.start = 'failed'
    const op = crypto.randomUUID()
    const r = await press(op)
    expect(r.status, JSON.stringify(r)).toBe(504)
    const [debt] = await owedStarts()
    expect(debt, 'it is owed').toMatchObject({ opId: op, by: { person: true } })
    expect(runsOf(debt!.taskId)).toHaveLength(0)
    restarted()
    return { op, taskId: debt!.taskId }
  }

  it('the companion restarted: paid once, under the same op id, with its words', async () => {
    const before = (await taskStoreSnapshot()).length
    const { op, taskId } = await cutOff()
    pm.start = 'ok'
    await waitFor(() => runsOf(taskId).length > 0, 20_000, 'the start to be made')
    await waitFor(async () => (await owedStarts()).length === 0, 10_000, 'nothing to be owed')
    expect(runsOf(taskId).map((r) => r.sid)).toEqual([startSessionId(op, taskId)])
    expect(pm.asked.at(-1)).toMatchObject({ taskId, person: true, cwd: FOLDER })
    expect(pm.asked.at(-1)!.firstMessage).toContain('Count the beds')
    expect((await taskStoreSnapshot()).length).toBe(before + 1)
    // The start itself asked again under its id is answered as started; another one hears that the task has its session.
    expect(await user('POST', `/api/v1/tasks/${taskId}/start`, { message: 'Count the beds' }, { 'x-walnut-op-id': op })).toMatchObject({ status: 200, body: { sessionId: startSessionId(op, taskId), started: true } })
    expect((await user('POST', `/api/v1/tasks/${taskId}/start`, {})).body).toMatchObject({ existing_session_id: startSessionId(op, taskId) })
  }, 60_000)

  it('the primary back first: it is in the journal the primary reads, as the person\'s, and nothing of it starts here', async () => {
    setLeaderPresence(true, 'test')
    setLeaderPresence(false, 'test')
    const { op, taskId } = await cutOff()
    setLeaderPresence(true, 'test')
    const read = await drainCompanionJournal(KINDS)
    expect(read.records.filter((r) => r.kind === 'start-asked' && r.taskId === taskId)).toMatchObject([{ opId: op, owed: true, person: true, args: { } }])
    expect(await owedStarts()).toEqual([])
    setLeaderPresence(false, 'test')
    pm.start = 'ok'
    await payOwedStarts()
    expect(runsOf(taskId)).toHaveLength(0)
    // Asked again meanwhile with the primary there: it is the primary's, and that is not known yet.
    setLeaderPresence(true, 'test')
    expect(await user('POST', `/api/v1/tasks/${taskId}/start`, { message: 'Count the beds' }, { 'x-walnut-op-id': op })).toMatchObject({ status: 503, body: { error: { code: 'start_not_known' } } })
  }, 60_000)
})

describe('what ends it', () => {
  async function owes(): Promise<string> {
    const id = await bed()
    pm.start = 'failed'
    expect((await user('POST', `/api/v1/tasks/${id}/start`, { message: 'Water the row' })).status).toBe(504)
    expect((await owedStarts()).map((s) => s.taskId)).toEqual([id])
    return id
  }
  const nothingOwed = () => waitFor(async () => (await owedStarts()).length === 0, 10_000, 'nothing to be owed')

  it('the task deleted', async () => {
    const id = await owes()
    const { task } = await deleteTask(id)
    bus.emit(EventNames.TASK_DELETED, { id, task }, ['web-ui'], { source: 'api' })
    await nothingOwed()
    pm.start = 'ok'
    await payOwedStarts()
    expect(runsOf(id)).toHaveLength(0)
  }, 30_000)

  it('the task closed', async () => {
    const id = await owes()
    expect((await user('PATCH', `/api/v1/tasks/${id}`, { phase: 'COMPLETE' })).status).toBeLessThan(300)
    await nothingOwed()
    pm.start = 'ok'
    await payOwedStarts()
    expect(runsOf(id)).toHaveLength(0)
  }, 30_000)

  it('the person\'s own start of it: that one runs, and never both', async () => {
    const id = await owes()
    restarted()
    pm.start = 'ok'
    const r = await user('POST', `/api/v1/tasks/${id}/start`, { message: 'Water it twice' })
    // The one that was owed may have been paid in the same moment: then it is the session he meets.
    expect([200, 409], JSON.stringify(r)).toContain(r.status)
    await nothingOwed()
    await payOwedStarts()
    expect(runsOf(id)).toHaveLength(1)
  }, 30_000)

  it('no start of anyone else: a session on another machine hears that it may have started, and nothing is kept', async () => {
    const id = await owes()
    const kept = await keepStartForMac({ ref: id, body: {}, callerSid: crypto.randomUUID(), callerHost: 'devbox' })
    expect(kept).toMatchObject({ already: { code: 'start_unconfirmed' } })
    expect(companionJournalRecords().some((r) => r.kind === 'start-asked' && r.taskId === id)).toBe(false)
    pm.start = 'ok'
    await waitFor(() => runsOf(id).length === 1, 20_000, 'the start to be made')
    await nothingOwed()
  }, 40_000)

  it('an answer, unless this server is on its way down', async () => {
    const id = await bed()
    expect((await user('POST', `/api/v1/tasks/${id}/start`, {})).status).toBe(200)
    expect(await owedStarts()).toEqual([])
    const full = await bed()
    pm.start = 'full'
    expect((await user('POST', `/api/v1/tasks/${full}/start`, {})).status).toBe(503)
    expect(await owedStarts()).toEqual([])
    expect((await getTask(full)).phase).toBe('TODO')
    markServerStopping()
    try { expect(endsDebt({ status: 503, mayHaveStarted: false })).toBe(false) } finally { resetServerStopping() }
    expect(endsDebt({ status: 503, mayHaveStarted: false })).toBe(true)
    expect(endsDebt({ status: 504, mayHaveStarted: true })).toBe(false)
  }, 30_000)
})
