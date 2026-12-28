/**
 * POST /api/v1/sessions/:id/voice/aside (src/web/routes/voice-v1.ts) on a real server: what it takes, that it
 * asks nothing while the experiment is off, and that a session with nothing to wait for answers by itself.
 * What is asked and noted: tests/core/sessions/voice-aside.test.ts.
 */
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import type { Server as HttpServer } from 'node:http'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-voice-aside-v1'))

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { createSessionRecord } from '../../src/core/session-tracker.js'

let server: HttpServer
let port = 0
const UUID = '3f0d2b51-8c1e-4b47-9d40-0f7b6a1c2d3e'
const call = async (method: string, path: string, body: unknown) => {
  const res = await fetch(`http://localhost:${port}${path}`, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  return { status: res.status, body: await res.json() }
}
const aside = (body: unknown) => call('POST', '/api/v1/sessions/aside-1/voice/aside', body)

beforeAll(async () => {
  process.env.WALNUT_DISABLE_SEARCH = '1'
  await fs.rm(WALNUT_HOME, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 })
  await fs.mkdir(WALNUT_HOME, { recursive: true })
  await createSessionRecord('aside-1', 'task-aside-1', 'test-project', '/tmp', { title: 'aside' })
  server = await startServer({ port: 0, dev: true })
  const addr = server.address()
  port = typeof addr === 'object' && addr ? addr.port : 0
}, 120_000)

afterAll(async () => {
  await stopServer()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }).catch(() => {})
})

it('takes the words and the uuid they were sent under', async () => {
  for (const body of [{}, { text: 'Hi' }, { text: ' ', userUuid: UUID }, { text: 'Hi', userUuid: '../x' }, { text: 'Hi', messageId: 7 }, { text: 'x'.repeat(4001), userUuid: UUID }]) {
    expect((await aside(body)).status, JSON.stringify(body)).toBe(400)
  }
})

it('has no words while the experiment is off, nor for a session that runs no step', async () => {
  expect(await aside({ text: 'Hi', userUuid: UUID })).toEqual({ status: 200, body: { words: null, why: 'off' } })
  expect((await call('PUT', '/api/config', { experimental: { voice_answer_beside: true } })).status).toBe(200)
  expect(await aside({ text: 'Hi', userUuid: UUID })).toEqual({ status: 200, body: { words: null, why: 'read' } })
  expect(await aside({ text: 'Hi', messageId: 'qm-phone-1' })).toEqual({ status: 200, body: { words: null, why: 'read' } })
})
