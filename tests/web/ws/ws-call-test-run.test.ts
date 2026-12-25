/**
 * A socket call that says it belongs to a test run runs in that test run's scope, whatever its
 * method (src/web/ws/handler.ts callTestRun). 2026-12-25 review: the label was read by three
 * handlers, so a test window's edit or delete of a queued message, and a replica's own answer to
 * a send, were still the person's. The web client puts the window's label on every call the same way.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { createServer, type Server as HttpServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { WebSocket } from 'ws'
import { attachWss, closeWss, registerMethod, setRpcAnswer } from '../../../src/web/ws/handler.js'
import { ambientStandIn } from '../../../src/core/sessions/stand-in-client.js'
import { rpcCallerIsPerson } from '../../../src/web/ws/rpc-caller.js'
import { withCallTestRun } from '../../../web/src/api/test-run.js'

let server: HttpServer
let port = 0
/** Reads the scope once the call that left it behind has answered. */
let afterwards: () => string | undefined = () => undefined

const seen = () => ({ label: ambientStandIn()?.label ?? null, person: rpcCallerIsPerson() })

beforeAll(async () => {
  server = createServer()
  attachWss(server)
  registerMethod('test:stand-in-probe', async () => {
    await Promise.resolve()
    const { AsyncResource } = await import('node:async_hooks')
    afterwards = AsyncResource.bind(() => ambientStandIn()?.label)
    return seen()
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => { port = (server.address() as AddressInfo).port; r() }))
})
afterAll(async () => {
  setRpcAnswer(null)
  delete process.env.WALNUT_TEST_RUN_MARK
  closeWss()
  await new Promise<void>((r, j) => server.close((e) => (e ? j(e) : r())))
})
beforeEach(() => { process.env.WALNUT_TEST_RUN_MARK = '1'; setRpcAnswer(null) })

async function call(payload: unknown): Promise<unknown> {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`)
  await new Promise<void>((r, j) => { ws.once('open', () => r()); ws.once('error', j) })
  try {
    return await new Promise((resolve) => {
      ws.on('message', (d) => { const f = JSON.parse(String(d)) as { type: string; id?: string; payload?: unknown }; if (f.type === 'res' && f.id === 'probe') resolve(f.payload) })
      ws.send(JSON.stringify({ type: 'req', id: 'probe', method: 'test:stand-in-probe', payload }))
    })
  } finally { ws.close() }
}

describe('the test run a socket call names', () => {
  it('scopes a method that knows nothing of it, only while the call is open', async () => {
    expect(await call({ testRun: 'garden-check' })).toEqual({ label: 'test run garden-check', person: false })
    expect(afterwards()).toBeUndefined()
    expect(await call({})).toEqual({ label: null, person: true })
    expect(await call(undefined)).toEqual({ label: null, person: true })
  })

  it('scopes a replica\'s own answer too', async () => {
    setRpcAnswer((method) => (method === 'test:stand-in-probe' ? Promise.resolve(seen()) : null))
    expect(await call({ testRun: 'garden-check' })).toEqual({ label: 'test run garden-check', person: false })
    expect(await call({})).toEqual({ label: null, person: true })
  })

  it('is ignored on a throwaway server', async () => {
    process.env.WALNUT_TEST_RUN_MARK = '0'
    expect(await call({ testRun: 'garden-check' })).toEqual({ label: null, person: true })
  })

  it('the web client labels every call in one place', () => {
    expect(withCallTestRun({ a: 1 }, 'garden-check')).toEqual({ a: 1, testRun: 'garden-check' })
    expect(withCallTestRun({ a: 1 }, null)).toEqual({ a: 1 })
    const root = path.resolve(import.meta.dirname, '../../..')
    const holding: string[] = []
    for (const f of fs.readdirSync(path.join(root, 'web/src'), { recursive: true }) as string[]) {
      if (/\.tsx?$/.test(f) && /\bwithCallTestRun\(/.test(fs.readFileSync(path.join(root, 'web/src', f), 'utf8'))) holding.push(f)
    }
    expect(holding.sort()).toEqual(['api/test-run.ts', 'api/ws.ts'])
  })
})
