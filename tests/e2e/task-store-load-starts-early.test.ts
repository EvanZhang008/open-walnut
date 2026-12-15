/**
 * A host replica's real start begins its task store's load at the first step that reads the store,
 * and the load is in while a later step of the start is still running: the tasks are ready in the
 * load's own time, whatever the rest of the start takes (server.ts, before the one-tree step).
 *
 * 2026-12-14 to 15, clouddev's host replica, after its listen stopped waiting for the load: the
 * load was first started at the step before listen, so its read began behind the session daemon's
 * start, 3.9 to 8.7 s after the start's first line (0.1 to 0.4 s before), and the tasks were in
 * 15.7 to 22.2 s after it (6.4 to 10.9 s before).
 *
 * A later step of the start is held at a gate here (the one-tree step, the first after the load
 * begins), so the order is driven without a sleep; the load itself is the real one.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createMockConstants } from '../helpers/mock-constants.js'

const env = vi.hoisted(() => {
  const keys = ['WALNUT_HOST_SERVER', 'WALNUT_ROLE', 'WALNUT_PLACEMENT', 'WALNUT_WALNUT_ID', 'WALNUT_FOLLOWER_TOKEN', 'WALNUT_LEADER_HOME', 'WALNUT_HOST_LABEL', 'WALNUT_HOST_DAEMON_DIR', 'WALNUT_NO_AUTO_UPDATE'] as const
  const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]))
  return { keys, saved }
})
vi.mock('../../src/constants.js', () => createMockConstants('walnut-task-load-starts-early'))
const tree = vi.hoisted(() => {
  let open!: () => void
  const opened = new Promise<void>((resolve) => { open = resolve })
  return { open, opened, reached: false }
})
vi.mock('../../src/core/artifacts/unify/boot.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/core/artifacts/unify/boot.js')>()
  return {
    ...actual,
    startUnifiedTree: async (...args: Parameters<typeof actual.startUnifiedTree>) => {
      tree.reached = true
      await tree.opened
      return actual.startUnifiedTree(...args)
    },
  }
})

import { WALNUT_HOME } from '../../src/constants.js'

const TASKS = 120
const events: string[] = []

beforeAll(async () => {
  Object.assign(process.env, {
    WALNUT_HOST_SERVER: '1', WALNUT_ROLE: 'replica', WALNUT_PLACEMENT: 'host', WALNUT_WALNUT_ID: '0f1e2d3c4b5a69788796a5b4c3d2e1f0',
    WALNUT_FOLLOWER_TOKEN: 'follower-token-early', WALNUT_LEADER_HOME: '/Users/marina/.open-walnut', WALNUT_HOST_LABEL: 'marina-box',
    WALNUT_HOST_DAEMON_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'task-load-early-hostd-')), WALNUT_NO_AUTO_UPDATE: '1',
  })
  const { _resetServerRoleForTesting } = await import('../../src/core/server-role.js')
  _resetServerRoleForTesting()
  // The dir a host replica made and the copy of the leader's tasks.
  fs.mkdirSync(path.join(WALNUT_HOME, 'replica'), { recursive: true })
  fs.writeFileSync(path.join(WALNUT_HOME, '.walnut-replica'), 'host replica dir\n', { mode: 0o600 })
  const tm = await import('../../src/core/task-manager.js')
  const taskDb = await import('../../src/core/task-db.js')
  const at = '2026-12-15T05:30:00.000Z'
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
  tree.open()
  const { stopServer } = await import('../../src/web/server.js')
  await stopServer().catch(() => {})
  for (const k of env.keys) { if (env.saved[k] === undefined) delete process.env[k]; else process.env[k] = env.saved[k] }
}, 60_000)

describe('a host replica\'s real start, a step after its task store\'s first reader held', () => {
  it('has the whole store in while that step still runs, then listens', async () => {
    const { startServer } = await import('../../src/web/server.js')
    const tm = await import('../../src/core/task-manager.js')

    const started = startServer({ port: 0, dev: true })
    started.catch(() => {})
    // The load is in while the one-tree step waits at its gate: it waits for no later step.
    let waiting: ReturnType<typeof setTimeout> | undefined
    const first = await Promise.race([
      vi.waitFor(() => expect(events).toContain('loaded'), { timeout: 60_000, interval: 20 }).then(() => 'loaded'),
      new Promise((resolve) => { waiting = setTimeout(() => resolve('not loaded after 60 s with a later step held'), 60_000) }),
    ])
    clearTimeout(waiting)
    expect(first).toBe('loaded')
    expect(tree.reached, 'the start was held at the one-tree step').toBe(true)
    expect(tm._storeStatsForTesting()).toMatchObject({ offThreadLoads: 1, inPlaceLoads: 0 })

    tree.open()
    await started
    expect(events).toEqual(['loaded', 'listening'])
    expect(await tm.listTasks()).toHaveLength(TASKS)
    expect(tm._storeStatsForTesting()).toMatchObject({ offThreadLoads: 1, inPlaceLoads: 0 })
  }, 180_000)
})
