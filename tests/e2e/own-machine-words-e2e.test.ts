/**
 * A server names its own machine by its platform (src/core/own-machine.ts), through a real server:
 * GET /api/config says the platform (the console's words, web/src/utils/host-display-label.ts),
 * every /api answer past auth carries x-walnut-platform (an op shaped by its caller reads it:
 * src/ops/answer-platform.ts; a companion tells a Mac leader from an older one by it), and the task
 * move's own refusal says "this computer" on a server that is no Mac. A Mac's answers keep today's
 * words byte for byte and name darwin.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import type { Server } from 'node:http'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants())

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { updateTaskRaw } from '../../src/core/task-manager.js'
import { executeOp } from '../../src/ops/index.js'

let server: Server
let root = ''
const previousDisableSearch = process.env.WALNUT_DISABLE_SEARCH

beforeAll(async () => {
  process.env.WALNUT_DISABLE_SEARCH = '1'
  await fs.rm(WALNUT_HOME, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 })
  await fs.mkdir(WALNUT_HOME, { recursive: true })
  server = await startServer({ port: 0, dev: true })
  const addr = server.address()
  root = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`
})

afterEach(() => { vi.unstubAllEnvs() })

afterAll(async () => {
  await stopServer()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 })
  if (previousDisableSearch === undefined) delete process.env.WALNUT_DISABLE_SEARCH
  else process.env.WALNUT_DISABLE_SEARCH = previousDisableSearch
})

/** A task whose start waits for a slot on the server's own machine. */
async function queuedTask(): Promise<string> {
  const made = await executeOp('task_create', { title: 'Index the parser', record_only: true }, { apiBase: root, origin: '__local__' })
  expect(made.ok, made.ok ? '' : made.message).toBe(true)
  const id = String((made.result as { task?: { id: string }; id?: string }).task?.id ?? (made.result as { id: string }).id)
  await updateTaskRaw(id, { start_queue: { at: new Date().toISOString(), host: '__local__', reason: 'load past 6 per CPU' } as never })
  return id
}

async function execution(id: string): Promise<{ state?: string; waiting_for?: string }> {
  const got = await executeOp('task_get', { id }, { apiBase: root, origin: '__local__' })
  expect(got.ok, got.ok ? '' : got.message).toBe(true)
  return ((got.result as { task: { execution: { state?: string; waiting_for?: string } } }).task.execution)
}

describe('the server names its own machine by its platform', () => {
  it('on Linux: the config says so, every answer carries the header, and the words say "this computer"', async () => {
    vi.stubEnv('WALNUT_LEADER_PLATFORM', 'linux')
    const config = await fetch(`${root}/api/config`)
    expect(config.headers.get('x-walnut-platform')).toBe('linux')
    expect(((await config.json()) as { platform?: string }).platform).toBe('linux')

    const move = await fetch(`${root}/api/v1/tasks/t-none/move`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })
    expect(move.status).toBe(400)
    expect(move.headers.get('x-walnut-platform')).toBe('linux')
    expect(((await move.json()) as { error: string }).error).toBe('host names where the task goes (a host alias, or "local" for this computer)')

    // The op is shaped here, in the caller's process, from the answer's platform.
    const id = await queuedTask()
    expect(await execution(id)).toMatchObject({ state: 'queued', waiting_for: 'room on this computer (load past 6 per CPU)' })

    // Only an answer past auth carries it, never one to a call that needs no credential (a refusal
    // carries none either: tests/e2e/replica-leader-platform-e2e.test.ts, where a call needs a token).
    const instance = await fetch(`${root}/api/v1/instance`)
    expect(instance.status).toBe(200)
    expect(instance.headers.get('x-walnut-platform')).toBeNull()
  })

  it('on a Mac: the header names darwin, and today\'s words byte for byte', async () => {
    vi.stubEnv('WALNUT_LEADER_PLATFORM', 'darwin')
    const config = await fetch(`${root}/api/config`)
    // A Mac names its platform too, so a companion can tell it from an older leader that names none.
    expect(config.headers.get('x-walnut-platform')).toBe('darwin')
    expect(((await config.json()) as { platform?: string }).platform).toBe('darwin')

    const move = await fetch(`${root}/api/v1/tasks/t-none/move`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })
    expect(((await move.json()) as { error: string }).error).toBe('host names where the task goes (a host alias, or "local" for this Mac)')

    const id = await queuedTask()
    expect(await execution(id)).toMatchObject({ state: 'queued', waiting_for: 'room on this Mac (load past 6 per CPU)' })
  })
})
