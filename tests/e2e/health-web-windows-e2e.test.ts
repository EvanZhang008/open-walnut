/**
 * A web window's socket names the bundle it runs (`/ws?bundle=<id>`, web/src/api/ws.ts), and the
 * server counts the person's windows by it (webWindowBundles); /api/health's build names the web
 * app's commit (build.webCommit). A dev server serves no web app, so the count against the bundle
 * served (webWindows) is checked in tests/web/routes/health-web-build.test.ts.
 * 2026-12-06: a lead read /api/health's build.commit after a web-only deploy and judged it not live.
 *
 * What's real: Express server, WebSocket upgrade and handler. Mocked: constants (temp dir).
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import fs from 'node:fs/promises'
import type { Server as HttpServer } from 'node:http'
import { WebSocket } from 'ws'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-health-web-windows'))

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { webWindowBundles, webWindowList } from '../../src/web/ws/handler.js'

let server: HttpServer
let port: number
const open: WebSocket[] = []

function connect(query: string): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const s = new WebSocket(`ws://localhost:${port}/ws${query}`)
    s.once('open', () => { open.push(s); resolve(s) })
    s.once('error', reject)
  })
}
async function until(cond: () => boolean, ms = 5_000): Promise<void> {
  const end = Date.now() + ms
  while (!cond()) {
    if (Date.now() > end) throw new Error('timed out')
    await new Promise((r) => setTimeout(r, 20))
  }
}

beforeAll(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  server = await startServer({ port: 0, dev: true })
  const addr = server.address()
  port = typeof addr === 'object' && addr ? addr.port : 0
})
afterAll(async () => {
  for (const s of open) s.close()
  await stopServer()
})

describe('the web windows by bundle', () => {
  it("counts a person's windows by the bundle each names; a test browser, a bad id or none is not counted", async () => {
    await connect('?bundle=-BsTX2oP')
    await connect('?bundle=-BsTX2oP&lean=x')
    await connect('?bundle=Old1abcd')
    await connect('?bundle=Old1abcd&automated=webdriver')
    await connect('?bundle=no%20spaces')
    await connect('')
    await until(() => (webWindowBundles().get('Old1abcd') ?? 0) >= 1 && (webWindowBundles().get('-BsTX2oP') ?? 0) >= 2)
    expect(Object.fromEntries(webWindowBundles())).toEqual({ '-BsTX2oP': 2, Old1abcd: 1 })
    open.splice(0, 1)[0]!.close()
    await until(() => webWindowBundles().get('-BsTX2oP') === 1)
  })

  it('each window says whether it is hidden and how long it has been behind; which app it is comes with its socket', async () => {
    const mine = () => webWindowList().find((w) => w.bundle === 'Behind12')
    const s = await connect('?bundle=Behind12&client=mac')
    await until(() => !!mine())
    // A page older than the report: nothing is made up for it.
    expect(mine()).toEqual({ bundle: 'Behind12', client: 'mac-app', hidden: null, behindMs: null, selfMoveOff: null })
    s.send(JSON.stringify({ type: 'req', id: 'w1', method: 'window-state', payload: { hidden: true, behindMs: 60_000, selfMoveOff: true } }))
    await until(() => mine()?.hidden === true)
    expect(mine()!.behindMs).toBeGreaterThanOrEqual(60_000)
    expect(mine()!.behindMs).toBeLessThan(120_000)
    expect(mine()!.selfMoveOff).toBe(true)
    // Back on screen and on the build served; an age that is no age is none.
    s.send(JSON.stringify({ type: 'req', id: 'w2', method: 'window-state', payload: { hidden: false, behindMs: -5, selfMoveOff: false } }))
    await until(() => mine()?.hidden === false)
    expect(mine()).toEqual({ bundle: 'Behind12', client: 'mac-app', hidden: false, behindMs: null, selfMoveOff: false })
  })

  it('/api/health names the web app served (build.webCommit) beside the server build', async () => {
    const res = await fetch(`http://localhost:${port}/api/health`)
    const body = await res.json() as { build: { commit: string | null; webCommit: string | null } }
    expect(res.status).toBe(200)
    expect(body.build).toHaveProperty('webCommit')
    expect(body.build.webCommit).toBe(body.build.commit)
  })
})
