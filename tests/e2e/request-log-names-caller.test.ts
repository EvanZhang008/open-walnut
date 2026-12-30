/**
 * On a real server, every request-log line names its caller (src/web/middleware/caller-log-fields.ts):
 * an op's self-calls say the program and the op (a session's CLI, a hook, the MCP server), the CLI's
 * data commands say `cli` and the task, the console says `web`, and a request that names nothing is
 * `unnamed` with its agent string, and is still answered.
 *
 * Why (2026-12-21): after a wake about 6,300 requests read every task's history in six minutes on the
 * Mac, and no line could say which process sent them.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import type { Server as HttpServer } from 'node:http'
import fs from 'node:fs/promises'
import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { executeOp } from '../../src/ops/index.js'
import { LOCAL_ORIGIN } from '../../src/lib/caller-origin.js'
import { log } from '../../src/logging/index.js'
import { setProcessCaller } from '../../src/lib/caller-name.js'

let server: HttpServer
let base: string

beforeAll(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  await fs.mkdir(WALNUT_HOME, { recursive: true })
  server = await startServer({ port: 0, dev: true })
  const addr = server.address()
  base = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`
}, 120_000)

afterAll(async () => {
  await stopServer()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
})

afterEach(() => {
  vi.restoreAllMocks()
  setProcessCaller('server')
})

/** The request-log lines of `fn`'s requests to `pathStart`, by their meta. */
async function linesOf(pathStart: string, fn: () => Promise<unknown>): Promise<Array<Record<string, unknown>>> {
  const info = vi.spyOn(log.web, 'info')
  const warn = vi.spyOn(log.web, 'warn')
  await fn()
  // The line is written when the response ends; give the finish event its turn.
  await new Promise((r) => setTimeout(r, 50))
  return [...info.mock.calls, ...warn.mock.calls]
    .filter(([m]) => new RegExp(`^[A-Z]+ ${pathStart.replace(/[/?]/g, '\\$&')}`).test(String(m)))
    .map(([, meta]) => (meta ?? {}) as Record<string, unknown>)
}

describe('the request log names who asked', () => {
  it("a session's CLI op call: cli, the op, the session", async () => {
    const lines = await linesOf('/api/tasks', () => executeOp('task_list', {}, { apiBase: `${base}/api/v1`, origin: LOCAL_ORIGIN, callerSid: 'sess-caller-0001', forAgent: 'cli' }))
    expect(lines.length).toBeGreaterThan(0)
    for (const l of lines) expect(l).toMatchObject({ caller: 'cli', op: 'task_list', sid: 'sess-caller-0001' })
  })

  it('a script that says only its task: task-script and the task', async () => {
    const TASK = 'ab0031cd-1111-5111-a111-000000000031'
    const said = await linesOf('/api/v1/tasks', () => fetch(`${base}/api/v1/tasks?limit=1`, { headers: { 'x-walnut-caller-task': TASK } }))
    const byAgent = await linesOf('/api/v1/tasks', () => fetch(`${base}/api/v1/tasks?limit=1`, { headers: { 'user-agent': `walnut-task/${TASK} (count)` } }))
    for (const lines of [said, byAgent]) {
      expect(lines.length).toBeGreaterThan(0)
      for (const l of lines) expect(l).toMatchObject({ caller: 'task-script', task: TASK })
    }
  })

  it("a hook's op call names the hook", async () => {
    const lines = await linesOf('/api/', () => executeOp('agent_memory_read', { hook: 'startup' }, { apiBase: `${base}/api/v1`, origin: LOCAL_ORIGIN, callerSid: 'sess-caller-0002', forAgent: 'cli' }))
    expect(lines.length).toBeGreaterThan(0)
    for (const l of lines) expect(l).toMatchObject({ caller: 'hook:startup', op: 'agent_memory_read' })
  })

  it("an op this server runs itself: server", async () => {
    const lines = await linesOf('/api/tasks', () => executeOp('task_list', {}, { apiBase: `${base}/api/v1`, origin: LOCAL_ORIGIN }))
    expect(lines.length).toBeGreaterThan(0)
    for (const l of lines) expect(l).toMatchObject({ caller: 'server', op: 'task_list' })
  })

  it("the CLI's data commands: cli and its session's task", async () => {
    setProcessCaller('cli', { task: 'mcallert-0001' })
    const prev = process.env.OPEN_WALNUT_API_URL
    process.env.OPEN_WALNUT_API_URL = base
    try {
      const { apiGet } = await import('../../src/utils/api-client.js')
      const lines = await linesOf('/api/tasks', () => apiGet('/api/tasks?limit=1'))
      expect(lines).toHaveLength(1)
      expect(lines[0]).toMatchObject({ caller: 'cli', task: 'mcallert-0001' })
    } finally {
      if (prev === undefined) delete process.env.OPEN_WALNUT_API_URL
      else process.env.OPEN_WALNUT_API_URL = prev
    }
  })

  it('the console says web; a request naming nothing is unnamed with its agent string, and is answered', async () => {
    const web = await linesOf('/api/config', () => fetch(`${base}/api/config`, { headers: { 'x-walnut-client': 'web', 'sec-fetch-site': 'same-origin' } }))
    expect(web).toHaveLength(1)
    expect(web[0]).toMatchObject({ caller: 'web' })
    let status = 0
    const bare = await linesOf('/api/config', async () => { status = (await fetch(`${base}/api/config`, { headers: { 'user-agent': 'curl/8.7.1' } })).status })
    expect(status).toBe(200)
    expect(bare).toHaveLength(1)
    expect(bare[0]).toMatchObject({ caller: 'unnamed', ua: 'curl/8.7.1', from: expect.stringContaining('127.0.0.1') })
  })
})
