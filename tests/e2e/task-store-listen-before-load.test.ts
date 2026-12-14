/**
 * A host replica's real start listens while its task store's load is in flight, and a request for
 * the tasks that comes during the load answers once it is in, with the whole store (server.ts
 * startTaskStoreLoad, task-manager.ts the boot load).
 *
 * 2026-12-13, a host replica's start on its 8,866 copied tasks: the load took 6.4 s on the worker
 * and listening waited for it (the one-tree boot step read every task, then the prewarm before
 * listen). Measured on copies of 8,853 tasks, cold, five starts each: first line to listening 764 ms
 * (median) before the load moved to the worker, 1,030 ms after, 404 ms with the load not waited for.
 *
 * The worker's read is held at a gate here, so the order is driven without a sleep. It is a hold of
 * the real read (it calls it), not a stand-in: the read cannot be held from outside the process
 * without stopping the server's own reads of the file too.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createMockConstants } from '../helpers/mock-constants.js'

const TOKEN = crypto.randomBytes(16).toString('hex')
const env = vi.hoisted(() => {
  const keys = ['WALNUT_HOST_SERVER', 'WALNUT_ROLE', 'WALNUT_PLACEMENT', 'WALNUT_WALNUT_ID', 'WALNUT_FOLLOWER_TOKEN', 'WALNUT_LEADER_HOME', 'WALNUT_HOST_LABEL', 'WALNUT_HOST_DAEMON_DIR', 'WALNUT_NO_AUTO_UPDATE'] as const
  const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]))
  return { keys, saved }
})
vi.mock('../../src/constants.js', () => createMockConstants('walnut-listen-before-load'))
const gate = vi.hoisted(() => {
  let open!: () => void
  const opened = new Promise<void>((resolve) => { open = resolve })
  return { open, opened, reads: 0 }
})
vi.mock('../../src/core/task-store-load.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/core/task-store-load.js')>()
  return {
    ...actual,
    readTaskRowsOffThread: async (...args: Parameters<typeof actual.readTaskRowsOffThread>) => {
      gate.reads += 1
      await gate.opened
      return actual.readTaskRowsOffThread(...args)
    },
  }
})

import { WALNUT_HOME } from '../../src/constants.js'

const TASKS = 120
const events: string[] = []

beforeAll(async () => {
  Object.assign(process.env, {
    WALNUT_HOST_SERVER: '1', WALNUT_ROLE: 'replica', WALNUT_PLACEMENT: 'host', WALNUT_WALNUT_ID: '0f1e2d3c4b5a69788796a5b4c3d2e1f0',
    WALNUT_FOLLOWER_TOKEN: 'follower-token-listen', WALNUT_LEADER_HOME: '/Users/marina/.open-walnut', WALNUT_HOST_LABEL: 'marina-box',
    WALNUT_HOST_DAEMON_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'listen-before-load-hostd-')), WALNUT_NO_AUTO_UPDATE: '1',
  })
  const { _resetServerRoleForTesting } = await import('../../src/core/server-role.js')
  _resetServerRoleForTesting()
  // The dir a host replica made, a phone it pairs with, and the copy of the leader's tasks.
  fs.mkdirSync(path.join(WALNUT_HOME, 'replica'), { recursive: true })
  fs.writeFileSync(path.join(WALNUT_HOME, '.walnut-replica'), 'host replica dir\n', { mode: 0o600 })
  fs.writeFileSync(path.join(WALNUT_HOME, 'replica', 'devices.json'), JSON.stringify({ v: 1, at: new Date().toISOString(), devices: [{ id: 'd0a1b2c3d4e5f6a7b', name: 'marina-phone', tokenHash: crypto.createHash('sha256').update(TOKEN, 'utf-8').digest('hex') }] }), { mode: 0o600 })
  const tm = await import('../../src/core/task-manager.js')
  const taskDb = await import('../../src/core/task-db.js')
  const at = '2026-12-13T19:36:27.000Z'
  const rows = Array.from({ length: TASKS }, (_, i) => ({
    id: `task-acme-${i}`, title: `Acme task ${i}`, status: 'todo', phase: 'TODO', priority: 'none', project: 'Acme', source: 'local',
    session_ids: [], description: '', summary: '', note: `note ${i}`, created_at: at, updated_at: at,
  })) as never[]
  await taskDb.withCopyApply(() => tm.applyTaskReplica({ rows, order: rows.map((r: { id: string }) => r.id) }))
  // A restart: a new connection, an empty cache; the copy stays in the file.
  taskDb.closeDb()
  tm._resetForTesting()
  const { log } = await import('../../src/logging/index.js')
  const info = log.web.info.bind(log.web)
  vi.spyOn(log.web, 'info').mockImplementation((msg: string, data?: unknown) => { if (String(msg).startsWith('server listening')) events.push('listening'); return info(msg, data as never) })
  const taskInfo = log.task.info.bind(log.task)
  vi.spyOn(log.task, 'info').mockImplementation((msg: string, data?: unknown) => { if (msg === 'task store loaded off the loop thread') events.push('loaded'); return taskInfo(msg, data as never) })
}, 120_000)

afterAll(async () => {
  gate.open()
  const { stopServer } = await import('../../src/web/server.js')
  await stopServer().catch(() => {})
  for (const k of env.keys) { if (env.saved[k] === undefined) delete process.env[k]; else process.env[k] = env.saved[k] }
}, 60_000)

describe('a host replica\'s real start, its task store\'s load held at the worker', () => {
  it('listens while the load runs; a first request for the tasks answers after it, with every task', async () => {
    const { startServer } = await import('../../src/web/server.js')
    const tm = await import('../../src/core/task-manager.js')

    // Listening must not wait for the load: the gate stays shut until the server listens.
    const started = startServer({ port: 0, dev: true })
    let waiting: ReturnType<typeof setTimeout> | undefined
    const first = await Promise.race([started.then(() => 'listening'), new Promise((resolve) => { waiting = setTimeout(() => resolve('still waiting after 60 s'), 60_000) })])
    clearTimeout(waiting)
    expect(first).toBe('listening')
    const server = await started
    // The request for the tasks reached the server. This listener runs after the app's, which has
    // already routed it under /api (its url then reads /tasks): the url it came with is originalUrl.
    const requested = new Promise<void>((resolve) => server.on('request', (req: { url?: string; originalUrl?: string }) => { if ((req.originalUrl ?? req.url)?.startsWith('/api/tasks')) { events.push('requested'); resolve() } }))
    expect(gate.reads).toBe(1)
    expect(tm._storeStatsForTesting()).toMatchObject({ offThreadLoads: 0, inPlaceLoads: 0 })

    const port = (server.address() as { port: number }).port
    const answer = fetch(`http://127.0.0.1:${port}/api/tasks`, { headers: { authorization: `Bearer ${TOKEN}`, connection: 'close' } })
      .then(async (r) => { events.push('answered'); return { status: r.status, body: await r.json() as { tasks?: unknown[] } | unknown[] } })
    // The request is in, and its route has had turns to answer: it has not, it waits on the load.
    await requested
    for (let i = 0; i < 20; i++) await new Promise<void>((resolve) => setImmediate(resolve))
    expect(events).toEqual(['listening', 'requested'])
    gate.open()
    const { status, body } = await answer

    expect(status).toBe(200)
    const tasks = Array.isArray(body) ? body : body.tasks ?? []
    expect(tasks).toHaveLength(TASKS)
    expect(events).toEqual(['listening', 'requested', 'loaded', 'answered'])
    expect(tm._storeStatsForTesting()).toMatchObject({ offThreadLoads: 1, inPlaceLoads: 0 })
  }, 180_000)
})
