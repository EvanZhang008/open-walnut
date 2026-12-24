/**
 * A write a companion answers while it stops is kept, on a real CLOUD_MODE server with the Mac away.
 * 2026-12-24: for about a second after SIGTERM it answered 201 to new tasks that no queue held, for the
 * stop had dropped the subscriber that hands them on (`task-outbox`) before its HTTP server closed.
 * Pinned: a write sent before the stop and one sent during it, both answered only as the HTTP server
 * closes, have their op on disk.
 */
import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'
import { answerOf, heldWrite } from '../helpers/held-write.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-stop-keeps-writes-cloud', { CLOUD_MODE: true }))
let atHttpClose: (() => Promise<void>) | null = null
vi.mock('../../src/web/http-close.js', async (orig) => {
  const real = await orig<typeof import('../../src/web/http-close.js')>()
  return { ...real, closeHttpServer: (async (...a) => { await atHttpClose?.(); return real.closeHttpServer(...a) }) as typeof real.closeHttpServer }
})

import { TASK_QUEUE_DIR, WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { _resetDeviceAuthForTesting } from '../../src/core/device-auth.js'

const token = crypto.randomBytes(16).toString('hex')

beforeAll(async () => {
  await fs.mkdir(WALNUT_HOME, { recursive: true })
  await fs.writeFile(path.join(WALNUT_HOME, 'auth.json'), JSON.stringify({ devices: [
    { name: 'my-phone', id: 'd00000000000000c3', tokenHash: crypto.createHash('sha256').update(token).digest('hex'), createdAt: new Date().toISOString() },
  ] }), { mode: 0o600 })
  _resetDeviceAuthForTesting()
})
afterAll(async () => {
  atHttpClose = null
  await stopServer().catch(() => {})
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

it('every write answered during the stop is on disk for the Mac', async () => {
  const held = heldWrite()
  const server = await startServer({ port: 0, dev: true, beforeRoutes: held.beforeRoutes })
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1/tasks`
  const post = (title: string, headers: Record<string, string> = {}) => answerOf(url, {
    method: 'POST', body: JSON.stringify({ title, project: 'Acme' }),
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', ...headers },
  })
  const before = post('Acme, asked before the stop', { 'x-test-hold': '1' })
  await held.reached
  let during: Awaited<typeof before> | null = null
  atHttpClose = async () => {
    atHttpClose = null
    during = await post('Acme, asked during the stop')
    held.release()
    await before
  }
  await stopServer({ reason: 'SIGTERM' })

  const answers = [await before, during!]
  expect(answers.map((a) => a.status)).toEqual([201, 201])
  // The files themselves: listQueuedOps leaves out an op still on its way, whose file is there too.
  const names = (await fs.readdir(TASK_QUEUE_DIR)).filter((n) => n.endsWith('.json'))
  const onDisk = await Promise.all(names.map(async (n) => (JSON.parse(await fs.readFile(path.join(TASK_QUEUE_DIR, n), 'utf8')) as { task: { id: string } }).task.id))
  expect(onDisk.sort()).toEqual(answers.map((a) => a.body.task.id as string).sort())
}, 60_000)
