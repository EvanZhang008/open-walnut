/**
 * One press that starts a session, sent again after its answer was lost (src/core/sessions/start-press.ts):
 * the phone names it in `x-walnut-op-id`, and the primary answers the first start, over real HTTP with the
 * real op-id middleware, launch route and applied-ops ledger.
 *   - sent straight here: answered, while the first still runs, and after a restart;
 *   - relayed by the cloud companion over its bridge, which passes no middleware here;
 *   - taken by the companion while this server was away;
 *   - the same id asking for something else is refused, and starts with no id start as before.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { AddressInfo } from 'node:net'
import type { Server } from 'node:http'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('start-press'))
vi.mock('../../../src/providers/daemon-connection.js', () => ({
  isDaemonConnected: () => false,
  getDaemonDisconnectedSince: () => null,
  clearDaemonFailureCache: () => {},
  getDaemonConnection: async () => ({ send: async () => ({ ok: true }) }),
  getDaemonConnectState: (host: string) => ({ host, connected: false, phase: 'idle', phaseElapsedMs: 0, connectElapsedMs: 0 }),
  cancelReconnectBackoff: () => false,
}))
vi.mock('../../../src/providers/claude-code-session.js', () => ({ sessionRunner: null }))
vi.mock('../../../src/core/ssh-config-scanner.js', () => ({ scanSshConfig: async () => new Map() }))
// The folders are made up.
vi.mock('../../../src/core/sessions/folder-gone.js', async (orig) => ({
  ...(await orig<typeof import('../../../src/core/sessions/folder-gone.js')>()),
  missingStartFolder: async () => null,
}))

import express from 'express'
import { CONFIG_FILE, WALNUT_HOME } from '../../../src/constants.js'
import { bus, EventNames } from '../../../src/core/event-bus.js'
import { LOCAL_HOST, _setLedgerFileForTesting, markOpsCutByStop, reserveOp } from '../../../src/core/offline-merge/ledger.js'
import { draftTaskMeta, handleLaunchRelayRequest } from '../../../src/core/sessions/mobile-launch.js'
import { addLaunchTask } from '../../../src/core/sessions/quick-start.js'
import { LAUNCH_ROUTE, pressAsked } from '../../../src/core/sessions/start-press.js'
import { _resetForTesting as resetTaskManager, listTasks } from '../../../src/core/task-manager.js'
import { errorHandler } from '../../../src/web/middleware/error-handler.js'
import { opIdMiddleware } from '../../../src/web/middleware/op-id.js'
import { sessionLaunchV1Router } from '../../../src/web/routes/session-launch-v1.js'

const LEDGER = path.join(WALNUT_HOME, 'ledger-test.sqlite')
const BEDS = { cwd: '/garden/beds', host: 'devbox', message: 'Water the beds', sessionIdOptional: true }

let server: Server
let base = ''
let starts = 0
let taskStarts = 0

interface Said { status: number; body: { sessionId?: string; taskId?: string; title?: string; error?: { code: string } } }

async function post(route: string, body: unknown, id?: string): Promise<Said> {
  const res = await fetch(`${base}/api/v1${route}`, {
    method: 'POST', headers: { 'content-type': 'application/json', ...(id ? { 'x-walnut-op-id': id } : {}) }, body: JSON.stringify(body),
  })
  return { status: res.status, body: await res.json() as Said['body'] }
}
const launch = (body: unknown, id?: string): Promise<Said> => post('/sessions', body, id)
const relay = (body: Record<string, unknown>, id?: string) =>
  handleLaunchRelayRequest('launch', { ...body, person: true, ...(id ? { press: { id, asked: pressAsked(LAUNCH_ROUTE, body) } } : {}) })

beforeEach(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  await fs.mkdir(path.dirname(CONFIG_FILE), { recursive: true })
  await fs.writeFile(CONFIG_FILE, 'hosts:\n  devbox:\n    hostname: devbox.example.com\n  newdev:\n    hostname: newdev.example.com\nexperimental:\n  companion_starts_sessions: true\n')
  _setLedgerFileForTesting(LEDGER)
  resetTaskManager()
  bus.clear()
  starts = 0
  taskStarts = 0
  bus.subscribe('session-runner', (e) => { if (e.name === EventNames.SESSION_START) starts++ })
  const app = express()
  app.use(express.json())
  app.use('/api', opIdMiddleware())
  app.post('/api/v1/tasks/:id/start', (req, res) => { taskStarts++; res.json({ taskId: req.params.id, sessionId: `s-${taskStarts}` }) })
  app.use('/api/v1', sessionLaunchV1Router)
  app.use(errorHandler)
  server = app.listen(0, '127.0.0.1')
  await new Promise<void>((r) => server.once('listening', () => r()))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})

afterEach(async () => {
  await new Promise<void>((r) => server.close(() => r()))
  bus.clear()
  _setLedgerFileForTesting(null)
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

const tasks = async (): Promise<number> => (await listTasks()).length

describe('a start sent straight to the primary', () => {
  it('the same press again is the first start: one task, one session, also after a restart', async () => {
    const first = await launch(BEDS, 'press-1')
    expect(first).toMatchObject({ status: 201, body: { title: 'Water the beds' } })
    expect(await launch(BEDS, 'press-1')).toEqual(first)
    // The file is opened anew, as the next server of this home does.
    _setLedgerFileForTesting(LEDGER)
    expect(await launch({ ...BEDS, message: BEDS.message }, 'press-1')).toEqual(first)
    expect([starts, await tasks()]).toEqual([1, 1])
  })

  it('pressed again while the first is still going on: the same start', async () => {
    const [a, b] = await Promise.all([launch(BEDS, 'press-2'), launch(BEDS, 'press-2')])
    expect(a.status).toBe(201)
    expect(b).toEqual(a)
    expect([starts, await tasks()]).toEqual([1, 1])
  })

  it('the same id asking for something else is refused, and starts nothing', async () => {
    const first = await launch(BEDS, 'press-3')
    for (const other of [{ ...BEDS, message: 'Trim the rows' }, { ...BEDS, cwd: '/garden/rows' }, { ...BEDS, host: 'newdev' }]) {
      expect(await launch(other, 'press-3')).toMatchObject({ status: 409, body: { error: { code: 'op_id_reused' } } })
    }
    // The order of its fields is not another ask.
    expect(await launch(Object.fromEntries(Object.entries(BEDS).reverse()), 'press-3')).toEqual(first)
    expect([starts, await tasks()]).toEqual([1, 1])
  })

  it('a start with no id starts each time, as an older app does', async () => {
    const [a, b] = [await launch(BEDS), await launch(BEDS)]
    expect([a.status, b.status]).toEqual([201, 201])
    expect(b.body.taskId).not.toBe(a.body.taskId)
    expect(starts).toBe(2)
  })

  it('a task\'s start is held to the same', async () => {
    const first = await post('/tasks/bed-1/start', { message: 'Water it' }, 'press-4')
    expect(await post('/tasks/bed-1/start', { message: 'Water it' }, 'press-4')).toEqual(first)
    expect(await post('/tasks/bed-1/start', { message: 'Dig it up' }, 'press-4')).toMatchObject({ status: 409, body: { error: { code: 'op_id_reused' } } })
    expect(taskStarts).toBe(1)
  })
})

describe('a start the cloud companion relays', () => {
  it('the same press again is the first start, also asked of the primary itself', async () => {
    const first = await relay(BEDS, 'press-5')
    expect(first).toMatchObject({ ok: true, result: { title: 'Water the beds' } })
    expect(await relay(BEDS, 'press-5')).toEqual(first)
    expect(await launch(BEDS, 'press-5')).toEqual({ status: 201, body: (first as { result: unknown }).result })
    expect([starts, await tasks()]).toEqual([1, 1])
  })

  it('one the primary answered itself is found by the relay, and two at once are one', async () => {
    const first = await launch(BEDS, 'press-6')
    expect(await relay(BEDS, 'press-6')).toEqual({ ok: true, result: first.body })
    const rows = { ...BEDS, message: 'Trim the rows' }
    const [a, b] = await Promise.all([relay(rows, 'press-7'), relay(rows, 'press-7')])
    expect(a.ok).toBe(true)
    expect(b).toEqual(a)
    expect(starts).toBe(2)
  })

  it('another ask under the same id is refused; a refused start may be pressed again', async () => {
    await relay(BEDS, 'press-8')
    expect(await relay({ ...BEDS, message: 'Trim the rows' }, 'press-8')).toMatchObject({ ok: false, errorKind: 'op_id_reused' })
    const gone = { ...BEDS, host: 'cloudbox' }
    expect(await relay(gone, 'press-9')).toMatchObject({ ok: false, errorKind: 'host_removed' })
    await (await import('../../../src/core/config-manager.js')).updateConfig({ hosts: { cloudbox: { hostname: 'cloudbox.example.com' } } } as never)
    expect(await relay(gone, 'press-9')).toMatchObject({ ok: true })
    expect(starts).toBe(2)
  })

  it('one that a restart cut is said so and not started again', async () => {
    reserveOp({ hostKey: LOCAL_HOST, home: WALNUT_HOME, opId: 'press-10', rev: 1 }, { route: LAUNCH_ROUTE })
    expect(markOpsCutByStop()).toMatchObject({ marked: 1 })
    expect(await relay(BEDS, 'press-10')).toMatchObject({ ok: false, errorKind: 'op_cut_by_restart' })
    expect(starts).toBe(0)
  })

  it('a companion that names no press relays as before', async () => {
    await relay(BEDS)
    await relay(BEDS)
    expect(starts).toBe(2)
  })
})

describe('a start the companion took while the primary was away', () => {
  const made = (message: string, id: string) => addLaunchTask({
    message, cwd: BEDS.cwd, host: BEDS.host, project: '', source: 'mobile-launch', taskMeta: draftTaskMeta({}), key: `press:${id}`,
  })

  it('pressed again here it is that task, never a second', async () => {
    const { task } = await made(BEDS.message, 'press-11')
    const again = await launch(BEDS, 'press-11')
    expect(again).toMatchObject({ status: 201, body: { taskId: task.id } })
    // Its answer is lost with this server's memory of it; the task's session says it all the same.
    _setLedgerFileForTesting(`${LEDGER}-2`)
    expect((await launch(BEDS, 'press-11')).body).toMatchObject({ taskId: task.id, sessionId: again.body.sessionId, title: task.title })
    expect([starts, await tasks()]).toEqual([1, 1])
  })

  it('another ask under its id is refused', async () => {
    await made(BEDS.message, 'press-12')
    expect(await launch({ ...BEDS, message: 'Trim the rows' }, 'press-12')).toMatchObject({ status: 409, body: { error: { code: 'op_id_reused' } } })
    expect([starts, await tasks()]).toEqual([0, 1])
  })
})
