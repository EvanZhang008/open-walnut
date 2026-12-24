/**
 * A write the Mac's own server answers while it stops is kept too (the companion's case:
 * stop-keeps-writes-cloud.test.ts). A task deleted by a request that ends only as the HTTP server
 * closes still takes its Board with it: no boot looks for a deleted task's Board.
 */
import fs from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'
import { answerOf, heldWrite } from '../helpers/held-write.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-stop-keeps-writes'))
let atHttpClose: (() => Promise<void>) | null = null
vi.mock('../../src/web/http-close.js', async (orig) => {
  const real = await orig<typeof import('../../src/web/http-close.js')>()
  return { ...real, closeHttpServer: (async (...a) => { await atHttpClose?.(); return real.closeHttpServer(...a) }) as typeof real.closeHttpServer }
})

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { _boardFilePath, setBoardHtml } from '../../src/core/boards/board-store.js'

beforeAll(async () => { await fs.mkdir(WALNUT_HOME, { recursive: true }) })
afterAll(async () => {
  atHttpClose = null
  await stopServer().catch(() => {})
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

it('a task deleted while the server stops takes its Board', async () => {
  const held = heldWrite()
  const server = await startServer({ port: 0, dev: true, beforeRoutes: held.beforeRoutes })
  const root = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const headers = { 'Content-Type': 'application/json' }
  const id = (await answerOf(`${root}/api/tasks`, { method: 'POST', headers, body: JSON.stringify({ title: 'Acme launch', project: 'Acme' }) })).body.task.id as string
  await setBoardHtml(id, '<p>Acme launch</p>', { by: 'agent' })
  await fs.stat(_boardFilePath(id))

  const running = answerOf(`${root}/api/tasks/${id}`, { method: 'DELETE', headers: { ...headers, 'x-test-hold': '1' } })
  await held.reached
  atHttpClose = async () => {
    atHttpClose = null
    held.release()
    await running
  }
  await stopServer({ reason: 'SIGTERM' })
  expect((await running).status).toBeLessThan(300)
  await vi.waitFor(() => expect(fs.stat(_boardFilePath(id))).rejects.toThrow(), { timeout: 10_000 })
}, 60_000)
