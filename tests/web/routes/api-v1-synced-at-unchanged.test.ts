/**
 * GET /api/v1/tasks and /api/v1/sessions keep a fresh `syncedAt` while the projection file is left
 * alone: real startServer({ port: 0 }), a temp home.
 *
 * Both routes export the list inline and read it back. Since 2026-12-09 (89 GiB written to disk in
 * a day, the 1.4 MB task list 53 times in 10 minutes) an export of the same rows writes no file
 * (src/core/projection-cache.ts). The phone shows `syncedAt` as "Synced X ago": it must be the
 * time of this request's export, not of the file's last rewrite.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import fs from 'node:fs/promises'
import fsSync from 'node:fs'
import path from 'node:path'
import type { Server as HttpServer } from 'node:http'
import yaml from 'js-yaml'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-apiv1-synced-at-test'))

import { WALNUT_HOME, CONFIG_FILE } from '../../../src/constants.js'
import { startServer, stopServer } from '../../../src/web/server.js'
import { resetIndexBootstrap } from '../../../src/web/routes/notes-v2.js'
import { projectionCachePath } from '../../../src/core/projection-cache.js'

let server: HttpServer
let port: number
const apiUrl = (p: string) => `http://localhost:${port}${p}`

beforeAll(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  await fs.mkdir(path.dirname(CONFIG_FILE), { recursive: true })
  await fs.writeFile(CONFIG_FILE, yaml.dump({}), 'utf-8')
  server = await startServer({ port: 0, dev: true })
  const addr = server.address()
  if (!addr || typeof addr === 'string') throw new Error('no port')
  port = addr.port
}, 30_000)

afterAll(async () => {
  resetIndexBootstrap()
  await stopServer()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

/** A rewrite is a rename: a new inode. */
const inode = (which: 'tasks' | 'sessions') => fsSync.statSync(projectionCachePath(which)).ino
/** Until the clock reads past `ms`: a stamp taken after it is a later one. */
const clockPast = (ms: number) => vi.waitFor(() => { if (Date.now() <= ms) throw new Error('the same millisecond') }, { interval: 1 })

async function get(route: string): Promise<{ syncedAt: string; rows: unknown[] }> {
  const res = await fetch(apiUrl(route))
  expect(res.status).toBe(200)
  const body = await res.json() as { syncedAt: string; tasks?: unknown[]; sessions?: unknown[] }
  return { syncedAt: body.syncedAt, rows: body.tasks ?? body.sessions ?? [] }
}

describe('syncedAt while the list does not change', () => {
  it('GET /api/v1/tasks: a second read of the same list writes no file and still moves syncedAt; a new task writes', async () => {
    const tm = await import('../../../src/core/task-manager.js')
    await tm.ensureProject('General', 'local')
    await tm.addTask({ title: 'Buy milk', project: 'General', priority: 'none', description: '', status: 'todo' } as Parameters<typeof tm.addTask>[0])
    // The export a server makes shortly after its start has written the file (one still on its way
    // beside a read is left out too: projection-cache-unchanged.test.ts).
    await vi.waitFor(() => expect(fsSync.existsSync(projectionCachePath('tasks'))).toBe(true), { timeout: 20_000, interval: 100 })
    const first = await get('/api/v1/tasks')
    const file = inode('tasks')
    await clockPast(Date.parse(first.syncedAt))
    const second = await get('/api/v1/tasks')
    expect(second.rows).toEqual(first.rows)
    expect(inode('tasks')).toBe(file)
    expect(Date.parse(second.syncedAt)).toBeGreaterThan(Date.parse(first.syncedAt))

    await tm.addTask({ title: 'Ship v1', project: 'General', priority: 'none', description: '', status: 'todo' } as Parameters<typeof tm.addTask>[0])
    const third = await get('/api/v1/tasks')
    expect(third.rows.length).toBe(first.rows.length + 1)
    expect(inode('tasks')).not.toBe(file)
  }, 30_000)

  it('GET /api/v1/sessions: a second read of the same list writes no file and still moves syncedAt', async () => {
    const first = await get('/api/v1/sessions')
    const file = inode('sessions')
    await clockPast(Date.parse(first.syncedAt))
    const second = await get('/api/v1/sessions')
    expect(second.rows).toEqual(first.rows)
    expect(inode('sessions')).toBe(file)
    expect(Date.parse(second.syncedAt)).toBeGreaterThan(Date.parse(first.syncedAt))
  }, 30_000)
})
