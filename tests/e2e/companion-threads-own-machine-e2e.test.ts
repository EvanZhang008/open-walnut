/**
 * The Threads of a task that runs on the cloud companion's own machine (`__cloudbox__`), read by a
 * session there while the Mac is away (src/core/leader/backup-gateway.ts BOX_THREAD_READS): the
 * companion answers from its copy, with what that machine still holds for the Mac shown over it,
 * and no other host reads them through it.
 *
 * Real: the server (cloud mode), its backup leader, the bridge door, the gateway, the op registry,
 * the thread routes and the copy's own store. Stand-ins: each machine's Walnut server (a bridge
 * socket sending `gateway-request` frames), the copy round (its rows are put as the Mac's round
 * puts them), and the copy of the Mac's settings. No session runs; the Mac is absent.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { WebSocket } from 'ws'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('companion-threads', { CLOUD_MODE: true }))

const env = vi.hoisted(() => {
  const before = { caps: process.env.WALNUT_CAPABILITIES, takeover: process.env.WALNUT_LEADER_TAKEOVER_MS }
  process.env.WALNUT_CAPABILITIES = 'public-door,bridge-door,cloud-exec,backup-leader'
  process.env.WALNUT_LEADER_TAKEOVER_MS = '500'
  return before
})
vi.mock('../../src/core/replication/kinds/config.js', async (orig) => ({
  ...(await orig<typeof import('../../src/core/replication/kinds/config.js')>()),
  readConfigCopy: async () => ({ experimental: { threads: true, task_threads: true } }),
}))

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { addTask, updateTaskRaw } from '../../src/core/task-manager.js'
import { closeAllBridges } from '../../src/web/ws/bridge-registry.js'
import { getBackupLeader } from '../../src/core/leader/backup-leader.js'
import { emptyThreads, openThread } from '../../src/core/org/threads-model.js'
import { threadParts, threadsRowKey, type ThreadsRow } from '../../src/core/replication/kinds/threads-wire.js'
import { threadsFollower } from '../../src/core/replication/kinds/threads-follower.js'
import { createDevice } from '../../src/core/device-auth.js'
import { sha12 } from '../../src/core/replication/kind.js'
import { deviceCall, fakeLedHost, type FakeLedHost } from '../helpers/led-asks-host.js'

const WALNUT = 'walnut-box-threads'
const BOX_SID = '11111111-2222-4333-8444-555555555701'
const FAR_SID = '11111111-2222-4333-8444-555555555702'
const THREAD = 'th-aaaaaaaaaaaa'
const NEW_THREAD = 'th-bbbbbbbbbbbb'
let port = 0
let mine = ''
let far = ''
let box: FakeLedHost
let other: FakeLedHost
const sockets = new Set<WebSocket>()
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const at = new Date(Date.now() - 60_000).toISOString()

/** The node's rows, put as a round of the Mac's puts them. */
async function putCopy(taskId: string): Promise<void> {
  const file = openThread(emptyThreads(taskId), { title: 'Plan the garden', text: 'Which beds come first?', from: 'node', state: 'working', id: THREAD }, `task:${taskId}`, at).file
  const parts = (await threadParts(taskId, file.threads[0]!))!
  const rows: ThreadsRow[] = [...parts.map((p) => p.row), { t: taskId, threads: [[THREAD, parts.map((p) => p.hash)]] }]
  const f = threadsFollower()
  await f.sync({ entries: rows.map((r) => ({ k: threadsRowKey(r), h: sha12(JSON.stringify(r)) })), asOf: Date.now() })
  expect(await f.put({ rows, last: true })).toMatchObject({ ok: true, stored: rows.length })
}

/** A frame of that machine with nothing held. */
const held0 = { frame: { threadWrites: [] as unknown[] } }
const held = (seq: number, op: string, args: Record<string, unknown>, more: Record<string, unknown> = {}) => ({ opId: `oc-box${seq}`, seq, at: Date.now(), op, args, forTask: mine, callerSid: BOX_SID, ...more })

beforeAll(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  await fs.mkdir(path.join(WALNUT_HOME, 'sessions'), { recursive: true })
  const server: Server = await startServer({ port: 0, dev: true })
  port = (server.address() as AddressInfo).port
  mine = (await addTask({ title: 'Garden lead', project: 'Acme' })).task.id
  far = (await addTask({ title: 'Docs lead', project: 'Acme' })).task.id
  for (const id of [mine, far]) await updateTaskRaw(id, { org_role: 'lead' } as never)
  const row = (id: string, host: string, taskId: string) => ({ id, host, task_id: taskId, task_title: 'Lead', process_status: 'running', started_at: at, last_active_at: at, message_count: 3, cwd: '/home/user/work' })
  await fs.writeFile(path.join(WALNUT_HOME, 'sessions', 'projection.json'), JSON.stringify({
    version: 1, exportedAt: new Date().toISOString(), sessions: [row(BOX_SID, '__cloudbox__', mine), row(FAR_SID, 'build-box', far)],
  }))
  const world = { port, walnutId: WALNUT, sockets, callerOf: (alias: string) => (alias === '__cloudbox__' ? { sid: BOX_SID, taskId: mine, title: 'Garden lead' } : { sid: FAR_SID, taskId: far, title: 'Docs lead' }) }
  box = await fakeLedHost(world, '__cloudbox__', ['leader-v1'])
  other = await fakeLedHost(world, 'build-box', ['leader-v1'])
  const leader = (await getBackupLeader())!
  for (let i = 0; i < 40 && !(leader.leadFor('__cloudbox__') && leader.leadFor('build-box')); i++) {
    await sleep(200)
    await leader.tick()
  }
  expect(leader.leadFor('__cloudbox__')).toBeTruthy()
  expect(leader.leadFor('build-box')).toBeTruthy()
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

describe('a session on the companion\'s own machine reads its Threads while the Mac is away', () => {
  it('with no copy yet it hears they need the Mac, never "no threads"', async () => {
    const r = await box.call('thread_list', {}, held0)
    expect(r.ok).toBe(false)
    expect(r.api).toMatchObject({ status: 503, code: 'needs_leader' })
  }, 60_000)

  it('its list and one thread come from the copy, said as a copy', async () => {
    await putCopy(mine)
    const list = await box.call('thread_list', {}, held0)
    expect(list.ok, JSON.stringify(list)).toBe(true)
    expect(JSON.stringify(list.result)).toContain('Plan the garden')
    const one = await box.call('thread_get', { id: THREAD }, held0)
    expect(one.ok, JSON.stringify(one)).toBe(true)
    expect(JSON.stringify(one.result)).toContain('Which beds come first?')
  }, 60_000)

  it('what it wrote since, held on that machine for the Mac, shows over the copy, and goes with the frame that no longer names it', async () => {
    const threadWrites = [
      held(1, 'thread_update', { id: THREAD, latest: 'The herb bed is first' }),
      held(2, 'thread_create', { title: 'Order the seeds', text: 'Two packs of basil', from: 'node', state: 'wip' }, { newThread: NEW_THREAD }),
    ]
    const list = await box.call('thread_list', {}, { frame: { threadWrites } })
    expect(list.ok, JSON.stringify(list)).toBe(true)
    expect(JSON.stringify(list.result)).toContain('The herb bed is first')
    expect(JSON.stringify(list.result)).toContain('Order the seeds')
    const made = await box.call('thread_get', { id: NEW_THREAD }, { frame: { threadWrites } })
    expect(made.ok, JSON.stringify(made)).toBe(true)
    const after = await box.call('thread_list', {}, held0)
    expect(JSON.stringify(after.result)).not.toContain('Order the seeds')
  }, 60_000)

  it('a write the Mac took shows until a round of the copy from after it, then the copy speaks', async () => {
    const taken = (ackLeaderAt: number) => ({ frame: { threadWrites: [{ ...held(3, 'thread_create', { title: 'Order the seeds', text: 'Two packs', from: 'node', state: 'wip' }, { newThread: NEW_THREAD }), ackLeaderAt }] } })
    const before = await box.call('thread_list', {}, taken(Date.now() + 60_000))
    expect(JSON.stringify(before.result)).toContain('Order the seeds')
    const after = await box.call('thread_list', {}, taken(1))
    expect(after.ok, JSON.stringify(after)).toBe(true)
    expect(JSON.stringify(after.result)).not.toContain('Order the seeds')
  }, 60_000)

  it('writes the frame had no room for are counted, never left out unsaid', async () => {
    const r = await box.call('thread_list', {}, { frame: { threadWrites: [], threadWritesCut: 4 } })
    expect(r.ok, JSON.stringify(r)).toBe(true)
    expect(r.result!.copy).toMatchObject({ pending_writes_cut: 4 })
  }, 60_000)

  it('a process manager that does not say what it holds is answered by nobody here', async () => {
    expect(await box.call('thread_list', {})).toMatchObject({ ok: false, code: 'hub_unreachable' })
  }, 60_000)

  it('a phone still hears the threads need the Mac', async () => {
    const phone = await createDevice('test-phone')
    const res = await deviceCall(port, phone.token, 'GET', `/api/v1/tasks/${mine}/threads`)
    expect(res.status).toBe(503)
    expect(JSON.stringify(res.body)).not.toContain('Plan the garden')
  }, 60_000)

  it('another host reads none of them here, whatever its frame says: the companion takes nothing of its call', async () => {
    for (const [name, args] of [['thread_list', { task: mine }], ['thread_get', { id: THREAD, task: mine }], ['thread_list', {}]] as const) {
      expect(await other.call(name, args, held0)).toMatchObject({ ok: false, code: 'hub_unreachable' })
    }
  }, 60_000)

  it('a write is not the companion\'s: it takes nothing, so that machine holds it for the Mac', async () => {
    expect(await box.call('thread_update', { id: THREAD, latest: 'x' })).toMatchObject({ ok: false, code: 'hub_unreachable' })
  }, 60_000)
})
