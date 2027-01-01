/**
 * The phone reads a session of another machine through the companion while the Mac sleeps with its
 * bridge still up: the machine the session runs on answers, and the Mac is not waited for.
 *
 * Before this, every opening of such a chat waited the relay's whole 10 s on the Mac first, for a page
 * the session's own machine gave in milliseconds (leader/mac-heard.ts readUnlessMacSleeps).
 *
 * Real: startServer with CLOUD_MODE forced, real bridge frames through attachBridge, device auth. The
 * test plays the Mac's and the other host's process manager. Mocked: constants.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import { EventEmitter } from 'node:events'
import type { Server as HttpServer } from 'node:http'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-mac-asleep-reads', { CLOUD_MODE: true }))

import { WALNUT_HOME } from '../../../src/constants.js'
import { startServer, stopServer } from '../../../src/web/server.js'
import { attachBridge, closeAllBridges } from '../../../src/web/ws/bridge-registry.js'
import { _resetBridgeReadHistoryForTesting } from '../../../src/web/ws/bridge-read-history.js'
import { createDevice, _resetDeviceAuthForTesting } from '../../../src/core/device-auth.js'
import { _resetMacHeardForTesting } from '../../../src/core/leader/mac-heard.js'
import { _resetLaunchSeedsForTesting, seedLaunchedSession } from '../../../src/core/sessions/launch-seed.js'

const SID = 'sess-beds-on-devbox-0001'
const MAC_SID = 'sess-beds-on-the-mac-0001'
/** Under the relay's 10 s, with room for a busy test host; the first read learns that the Mac sleeps. */
const LEARNS_WITHIN_MS = 8_000
const AT_ONCE_MS = 1_500

let server: HttpServer
let base: string
let token: string

interface Frame { id: number; cmd: string; action?: string; sid?: string }
class FakeHost extends EventEmitter {
  got: Frame[] = []
  constructor(readonly answer: (f: Frame) => Record<string, unknown> | null) { super() }
  send(payload: string): void {
    const f = JSON.parse(payload) as Frame
    this.got.push(f)
    const reply = this.answer(f)
    if (reply) setTimeout(() => this.inbound({ id: f.id, ...reply }), 0)
  }
  close(): void { this.emit('close') }
  inbound(frame: Record<string, unknown>): void { this.emit('message', Buffer.from(JSON.stringify(frame))) }
}
function link(hostAlias: string, answer: FakeHost['answer']): FakeHost {
  const ws = new FakeHost(answer)
  attachBridge(ws as never, `bridge-${hostAlias}`)
  ws.inbound({ ev: 'hello', hostAlias, version: 'test', instanceId: `i-${hostAlias}`, sids: [] })
  return ws
}
const page = (text: string) => ({ version: 1, sessionId: SID, exportedAt: '2026-01-02T00:00:00.000Z', truncated: false, messages: [{ role: 'assistant', text, timestamp: '2026-01-01T00:00:01.000Z' }] })
const line = (text: string) => JSON.stringify({ type: 'assistant', timestamp: '2026-01-01T00:00:01Z', message: { content: [{ type: 'text', text }] } }) + '\n'
/** The other machine: it gives the session's page from its own file. */
const devbox = () => link('devbox', (f) => f.cmd === 'read-history' ? { ok: true, main: line('bed 7 is weeded') } : { ok: true })

async function timed(path: string): Promise<{ status: number; body: any; ms: number }> {
  const at = Date.now()
  const res = await fetch(`${base}${path}`, { headers: { Authorization: `Bearer ${token}` } })
  const text = await res.text()
  return { status: res.status, body: text ? JSON.parse(text) : {}, ms: Date.now() - at }
}
const transcript = (sid: string) => timed(`/api/v1/sessions/${sid}/transcript?fresh=1&rich=1`)

beforeAll(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  await fs.mkdir(WALNUT_HOME, { recursive: true })
  _resetDeviceAuthForTesting()
  server = await startServer({ port: 0, dev: true })
  const addr = server.address()
  base = `http://localhost:${typeof addr === 'object' && addr ? addr.port : 0}`
  token = (await createDevice('mac-asleep-test-phone')).token
}, 60_000)
afterAll(async () => {
  closeAllBridges()
  await stopServer()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})
beforeEach(() => {
  closeAllBridges()
  _resetBridgeReadHistoryForTesting()
  _resetMacHeardForTesting(300)
  seedLaunchedSession(SID, { host: 'devbox' })
  seedLaunchedSession(MAC_SID, { host: '__local__' })
})
afterEach(() => { _resetMacHeardForTesting(); _resetLaunchSeedsForTesting() })

describe('a read of a session while the Mac sleeps with its bridge up', () => {
  it('is its own machine\'s: once the Mac is known to sleep, at once and with the Mac not asked', async () => {
    const mac = link('__local__', () => null)
    devbox()
    const first = await transcript(SID)
    expect(first.status, JSON.stringify(first.body)).toBe(200)
    expect(first.body.messages.map((m: { text: string }) => m.text)).toEqual(['bed 7 is weeded'])
    expect(first.ms).toBeLessThan(LEARNS_WITHIN_MS)

    const asked = mac.got.length
    _resetBridgeReadHistoryForTesting()
    const again = await transcript(SID)
    expect(again.body.messages.map((m: { text: string }) => m.text)).toEqual(['bed 7 is weeded'])
    expect(again.ms).toBeLessThan(AT_ONCE_MS)
    // What only the Mac holds says so as soon, never after the relay's 30 s.
    for (const what of ['settings', 'history', 'cost', 'queue', 'plan', 'changes']) {
      const r = await timed(`/api/v1/sessions/${SID}/${what}`)
      expect(r.status, `${what}: ${JSON.stringify(r.body)}`).toBe(503)
      expect(r.body.error, what).toMatchObject({ code: 'bridge_offline' })
      expect(r.ms, what).toBeLessThan(AT_ONCE_MS)
    }
    expect(mac.got.slice(asked).filter((f) => f.cmd === 'session.control')).toEqual([])
  }, 60_000)

  it('of the Mac\'s own does not wait for it either', async () => {
    const mac = link('__local__', () => null)
    await transcript(MAC_SID)
    const asked = mac.got.length
    _resetBridgeReadHistoryForTesting()
    const again = await transcript(MAC_SID)
    expect(again.ms).toBeLessThan(AT_ONCE_MS)
    expect(mac.got.slice(asked)).toEqual([])
  }, 60_000)

  it('is the Mac\'s again with the first byte heard from it', async () => {
    let awake = false
    const mac = link('__local__', (f) => !awake ? null : f.action === 'transcript' ? { ok: true, result: page('the page the Mac built') } : { ok: true })
    devbox()
    await transcript(SID)
    awake = true
    mac.inbound({ ev: 'noop' })
    _resetBridgeReadHistoryForTesting()
    expect((await transcript(SID)).body.messages.map((m: { text: string }) => m.text)).toEqual(['the page the Mac built'])
  }, 60_000)

  it('a Mac that answers is asked first as ever, with no ping before', async () => {
    const mac = link('__local__', (f) => f.action === 'transcript' ? { ok: true, result: page('the page the Mac built') } : { ok: true })
    devbox()
    const r = await transcript(SID)
    expect(r.body.messages.map((m: { text: string }) => m.text)).toEqual(['the page the Mac built'])
    expect(mac.got.filter((f) => f.cmd === 'ping')).toEqual([])
  }, 30_000)
})
