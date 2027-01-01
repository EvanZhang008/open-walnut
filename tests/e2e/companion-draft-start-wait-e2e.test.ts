/**
 * A draft that starts an existing task while the cloud companion's machine may have started it
 * (src/core/offline-merge/companion-start-wait.ts) is kept as the task page keeps its own start:
 * in the start queue, where Start now runs it with the message as the draft built it. The web's
 * draft and the phone's New Session both; an app that needs a session id at once is told to try again.
 *
 * The real server, start queue and runner over the mock CLI; only the wait's own verdict is set here
 * (its rules: tests/core/offline-merge/companion-start-wait.test.ts).
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import type { Server as HttpServer } from 'node:http'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-draft-start-wait'))
const w = vi.hoisted(() => ({ step: 'go' as 'go' | 'wait', asked: 0 }))
vi.mock('../../src/core/offline-merge/companion-start-wait.js', async (orig) => ({
  ...(await orig<typeof import('../../src/core/offline-merge/companion-start-wait.js')>()),
  companionStartWait: async () => { w.asked++; return w.step },
}))

import { WALNUT_HOME } from '../../src/constants.js'
import { sessionRunner } from '../../src/providers/claude-code-session.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { createMockDaemon, type MockDaemon } from '../helpers/mock-daemon.js'
import { REFERENCE_CARDS_OPEN } from '../../src/core/sessions/reference-cards.js'
import type { Task } from '../../src/core/types.js'

const MOCK_CLI = path.resolve(import.meta.dirname, '../providers/mock-claude.mjs')
let server: HttpServer
let base: string
let daemon: MockDaemon
let cwd: string

async function call<T>(method: string, p: string, body?: Record<string, unknown>): Promise<{ status: number; json: T }> {
  const res = await fetch(`${base}${p}`, { method, headers: { 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) })
  return { status: res.status, json: await res.json().catch(() => ({})) as T }
}
const newTask = async (title: string): Promise<string> => {
  const made = await call<{ task?: { id: string }; id?: string }>('POST', '/api/tasks', { title, source: 'local', project: 'Slipway' })
  expect(made.status).toBe(201)
  return made.json.task?.id ?? made.json.id!
}
const taskOf = async (id: string): Promise<Task> => (await call<{ task: Task }>('GET', `/api/tasks/${id}`)).json.task
const startsOf = (words: string) => daemon.getCommandHistoryFor('start').filter((c) => String(c.payload.message).includes(words))
type Answer = { taskId?: string; task?: Task; sessionId?: string; queued?: { reason: string }; error?: string | { message?: string } }

beforeAll(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'walnut-draft-wait-'))
  daemon = await createMockDaemon()
  sessionRunner.setCliCommand(MOCK_CLI)
  sessionRunner.setTestDaemonUrl(`ws://127.0.0.1:${daemon.port}`)
  server = await startServer({ port: 0, dev: true })
  const addr = server.address()
  base = `http://localhost:${typeof addr === 'object' && addr ? addr.port : 0}`
})
beforeEach(() => { w.step = 'go'; w.asked = 0 })
afterAll(async () => {
  sessionRunner.setTestDaemonUrl(undefined)
  await stopServer()
  await daemon.stop()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
  await fs.rm(cwd, { recursive: true, force: true }).catch(() => {})
})

describe('a draft\'s start of a task the companion\'s machine may have started', () => {
  it('the web\'s draft: kept in the queue with no session, then Start now sends the message as it was built', async () => {
    const seen = await newTask('Paint the bollards')
    const id = await newTask('Coil the mooring lines')
    const words = `coil them after <task-ref id="${seen}" label="Paint the bollards"/> please`
    w.step = 'wait'
    const kept = await call<Answer>('POST', '/api/sessions/quick-start', { cwd, message: words, taskId: id, mode: 'plan' })
    expect(kept.status, JSON.stringify(kept.json.error)).toBe(200)
    expect(w.asked).toBe(1)
    expect(kept.json.sessionId).toBeUndefined()
    expect(kept.json.queued?.reason).toContain('may have started it')
    const waiting = await taskOf(id)
    expect(waiting.start_queue).toMatchObject({ wait_for_companion: true, params: { message: words, cwd, host: '__local__', mode: 'plan', noWorkspace: true } })
    expect(waiting.session_id ?? waiting.exec_session_id).toBeUndefined()
    expect(startsOf('coil them after')).toHaveLength(0)

    // The same press again is the same wait; other words are not dropped unsaid.
    expect((await call<Answer>('POST', '/api/sessions/quick-start', { cwd, message: words, taskId: id, mode: 'plan' })).json.queued).toBeTruthy()
    const other = await call<Answer>('POST', '/api/sessions/quick-start', { cwd, message: 'coil the other ones', taskId: id })
    expect(other.status).toBe(409)
    expect(JSON.stringify(other.json.error)).toContain('already waits to start with other words')

    const now = await call('POST', `/api/v1/tasks/${id}/start-queue/start`)
    expect(now.status, JSON.stringify(now.json)).toBeLessThan(300)
    await vi.waitFor(() => expect(startsOf('coil them after')).toHaveLength(1), { timeout: 15_000 })
    const wire = String(startsOf('coil them after')[0]!.payload.message)
    // The card the draft built is there once, and nothing Walnut wrote around the words was escaped.
    expect(wire.startsWith(words)).toBe(true)
    expect(wire.split(REFERENCE_CARDS_OPEN)).toHaveLength(2)
    expect((await taskOf(id)).start_queue).toBeFalsy()
  }, 60_000)

  it('the phone\'s New Session on a task: kept when the app takes an answer with no session id, refused otherwise', async () => {
    const id = await newTask('Oil the winch')
    w.step = 'wait'
    const refused = await call<Answer>('POST', '/api/v1/sessions', { cwd, message: 'oil it', taskId: id })
    expect(refused.status).toBe(503)
    expect((await taskOf(id)).start_queue).toBeFalsy()
    const kept = await call<Answer>('POST', '/api/v1/sessions', { cwd, message: 'oil it', taskId: id, sessionIdOptional: true })
    expect(kept.status, JSON.stringify(kept.json.error)).toBe(201)
    expect(kept.json).toMatchObject({ taskId: id, title: 'Oil the winch' })
    expect(kept.json.sessionId).toBeUndefined()
    expect((await taskOf(id)).start_queue).toMatchObject({ wait_for_companion: true, params: { message: 'oil it' } })
    expect(startsOf('oil it')).toHaveLength(0)
  }, 60_000)

  it('with nothing to wait for it starts at once, as ever', async () => {
    const id = await newTask('Sweep the pier')
    const res = await call<Answer>('POST', '/api/sessions/quick-start', { cwd, message: 'sweep it now', taskId: id })
    expect(res.status).toBe(200)
    expect(res.json.sessionId).toBeTruthy()
    expect(res.json.queued).toBeUndefined()
    await vi.waitFor(() => expect(startsOf('sweep it now')).toHaveLength(1), { timeout: 15_000 })
  }, 60_000)
})
