/**
 * On the user's own Walnut a test run only reads, whatever the route, unless its label says it means
 * that Walnut (src/core/test-run.ts testRunsHeldOff). 2026-12-27: two batches of test calls reached it in
 * a day, 1,324 clips to the speech engine and 49 thread_create calls of a practice session.
 * WALNUT_TEST_RUN_GUARD=1 makes this throwaway server refuse as that one does.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { Server as HttpServer } from 'node:http'
import fs from 'node:fs/promises'
import { WebSocket } from 'ws'
import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { executeOp } from '../../src/ops/index.js'
import { LOCAL_ORIGIN } from '../../src/lib/caller-origin.js'
import { TEST_RUN_HEADER, withTestRun } from '../../src/core/test-run.js'
import { listTasks } from '../../src/core/task-manager.js'

let server: HttpServer
let base: string

beforeAll(async () => {
  vi.stubEnv('WALNUT_TEST_RUN_GUARD', '1')
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  await fs.mkdir(WALNUT_HOME, { recursive: true })
  server = await startServer({ port: 0, dev: true })
  const addr = server.address()
  base = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`
}, 120_000)

afterAll(async () => {
  await stopServer()
  vi.unstubAllEnvs()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
})

const send = (method: string, path: string, label?: string, body: unknown = {}) => fetch(`${base}${path}`, {
  method,
  headers: { 'content-type': 'application/json', ...(label ? { [TEST_RUN_HEADER]: label } : {}) },
  ...(method === 'GET' ? {} : { body: JSON.stringify(body) }),
})
const titles = async () => (await listTasks({})).map((t) => t.title)

describe('a test run on the user\'s own Walnut', () => {
  it('reads', async () => {
    expect((await send('GET', '/api/tasks', 'garden-check')).status).toBe(200)
    expect((await send('GET', '/api/v1/tasks', 'garden-check')).status).toBe(200)
  })

  it.each([
    ['POST', '/api/files/exists', { paths: ['/tmp'] }], ['POST', '/api/files/list-many', { paths: ['/tmp'] }],
    ['POST', '/api/browser-logs', { lines: [] }], ['PUT', '/api/ui-prefs', { prefs: {} }],
  ])('%s %s changes nothing of the user\'s: a look needs it', async (method, path, body) => {
    expect((await send(method, path, 'garden-check', body)).status).not.toBe(409)
  })

  it.each([
    ['POST', '/api/tasks'], ['POST', '/api/v1/tasks'], ['PUT', '/api/config'], ['DELETE', '/api/tasks/nope'],
    ['POST', '/api/v1/stt/draft'], ['POST', '/api/v1/tasks/made-up-1/threads/open'], ['POST', '/api/a-route-of-tomorrow'],
    ['POST', '/api/plugin-runtime/garden/ops/task_create'], ['POST', '/api/files/exists/more'], ['POST', '/api/page-visits'],
  ])('is refused %s %s before the route runs', async (method, path) => {
    const r = await send(method, path, 'garden-check', { title: 'Seed order' })
    expect(r.status).toBe(409)
    const body = await r.json() as { code?: string; error: string | { code: string; message: string } }
    const { code, message } = typeof body.error === 'string' ? { code: body.code, message: body.error } : body.error
    expect(code).toBe('test_run')
    expect(message).toContain('production:<label>')
    expect(await titles()).not.toContain('Seed order')
  })

  it('writes when its label says it means this Walnut, and what it makes is a test object', async () => {
    const r = await send('POST', '/api/tasks', 'production:garden-check', { title: 'Seed order, on purpose' })
    expect(r.ok).toBe(true)
    expect((await listTasks({})).find((t) => t.title === 'Seed order, on purpose')?.plugin_only).toBe('@test-run')
    // The word alone names no run.
    expect((await send('POST', '/api/tasks', 'production:', { title: 'Seed order' })).status).toBe(409)
  })

  it('anyone else writes as before', async () => {
    expect((await send('POST', '/api/tasks', undefined, { title: 'Water the beds' })).ok).toBe(true)
    expect(await titles()).toContain('Water the beds')
  })

  it('an op is held to the same: a write is refused, a read passes though its request is a POST', async () => {
    const op = (name: string, args: Record<string, unknown>) => withTestRun('garden-check', () =>
      executeOp(name, args, { apiBase: `${base}/api/v1`, origin: LOCAL_ORIGIN, callerSid: 'sess-garden-0001', forAgent: 'cli' }))
    expect(await op('task_create', { title: 'Seed order', record_only: true })).toMatchObject({ ok: false, status: 409, code: 'test_run' })
    const [first] = await listTasks({})
    expect(await op('task_start_check', { id: first!.id })).not.toMatchObject({ code: 'test_run' })
    expect((await op('task_list', {})).ok).toBe(true)
  })

  it('the page\'s socket is held to the same', async () => {
    const call = async (method: string, testRun?: string): Promise<{ ok: boolean; error?: string }> => {
      const ws = new WebSocket(`${base.replace('http', 'ws')}/ws`)
      await new Promise<void>((r, j) => { ws.once('open', () => r()); ws.once('error', j) })
      try {
        return await new Promise((resolve) => {
          ws.on('message', (d) => {
            const f = JSON.parse(String(d)) as { type: string; id?: string; ok: boolean; error?: string }
            if (f.type === 'res' && f.id === 'one') resolve(f)
          })
          ws.send(JSON.stringify({ type: 'req', id: 'one', method, payload: { sessionId: 'made-up', message: 'hello' }, ...(testRun ? { testRun } : {}) }))
        })
      } finally { ws.close() }
    }
    for (const method of ['session:send', 'terminal:open', 'a:method-of-tomorrow']) {
      expect((await call(method, 'garden-check')).error, method).toContain('this is the user\'s own Walnut')
    }
    expect((await call('session:get-queue', 'garden-check')).error ?? '').not.toContain('test run')
    expect((await call('session:send')).error ?? '').not.toContain('test run')
  })
})
