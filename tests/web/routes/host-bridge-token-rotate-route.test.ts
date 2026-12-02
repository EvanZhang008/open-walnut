/**
 * POST /api/v1/hosts/:host/bridge-token/rotate (op host_bridge_token_rotate) on a real server
 * (startServer), against a companion faked as a small HTTP server here (its devices routes only):
 *
 *   - a rotation deletes only `bridge-<host>` at the companion, mints a new one, caches it, and the
 *     host's link (a real DaemonConnection to MockDaemon) is pushed the new token at once; another
 *     name's cached token is untouched, the host is not banned, and `by` is recorded;
 *   - a mint asked for while the rotation runs waits for it and gets the new token (one create);
 *   - refusals with nothing deleted: an unknown host, this Mac's own name, a revoked host, no write
 *     permission, a companion that refuses the delete;
 *   - the companion unreachable (a closed port): 503 at once, the old token kept;
 *   - the companion hanging: the route answers `running` within its deadline, never hangs, and a
 *     call meanwhile joins that rotation;
 *   - a mint refused right after the delete: `revoked_only`, and the link's next bridge push mints
 *     again by itself (the push retry), so the host gets a token once the companion answers.
 * Only the companion's address is mocked (the `cloud` git remote).
 */
import fs from 'node:fs/promises'
import http from 'node:http'
import net from 'node:net'
import path from 'node:path'
import type { Server as HttpServer } from 'node:http'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'
import { isolateFromRealSsh, type SshIsolation } from '../../helpers/isolate-ssh.js'
import { MockDaemon } from '../../helpers/mock-daemon.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-bridge-token-rotate-route'))

const cloud = vi.hoisted(() => ({ domain: '' }))
vi.mock('../../../src/integrations/git-sync.js', async (orig) => ({
  ...(await orig<typeof import('../../../src/integrations/git-sync.js')>()),
  getCloudRemoteCredentialsAsync: async () => (cloud.domain ? { domain: cloud.domain, token: 'pair-token', secure: false } : null),
}))

import { WALNUT_HOME } from '../../../src/constants.js'
import { startServer, stopServer } from '../../../src/web/server.js'
import { DaemonConnection, setPooledConnectionForTest } from '../../../src/providers/daemon-connection.js'
import { _setBridgeRetryDelaysForTesting } from '../../../src/providers/bridge-push-retry.js'
import { getBridgeConfigForHost, resetMachineTokenStateForTest, revokeBridgeTokens, rotateBridgeToken } from '../../../src/integrations/cloud-bridge-config.js'
import { hostRevokedNow, setRevokedHosts } from '../../../src/core/session-channel/revoked-hosts.js'
import { setOutwardDoorChecker } from '../../../src/core/leader/switch/doors.js'
import { _resetRotationsForTesting, _setRotateAnswerMsForTesting } from '../../../src/core/hosts/host-bridge-token.js'

const HOST = 'devbox'
const CACHE = () => path.join(WALNUT_HOME, 'sync', 'bridge-tokens.json')
const readCache = async () => JSON.parse(await fs.readFile(CACHE(), 'utf-8')) as Record<string, string>

/** The fake companion: what it was asked, and how it answers each kind of request. */
const box = {
  asked: [] as string[],
  onDelete: (_name: string): number => 200,
  onCreate: (_name: string): { status: number; body: unknown } | 'hang' => ({ status: 201, body: { token: `new-${++box.minted}` } }),
  minted: 0,
  hold: null as Promise<void> | null,
  /** Holds only the deletes (a slow companion delete while other requests go through). */
  holdDelete: null as Promise<void> | null,
}

let companion: http.Server
let companionPort = 0
let server: HttpServer
let port = 0
let ssh: SshIsolation | null = null
let daemon: MockDaemon
let conn: DaemonConnection

const rotate = (host = HOST, headers: Record<string, string> = {}) =>
  fetch(`http://127.0.0.1:${port}/api/v1/hosts/${host}/bridge-token/rotate`, { method: 'POST', headers })
/** The companion's device requests, without the owner adoption a mint offers once per start (adoptOnce). */
const devices = () => box.asked.filter((a) => /^(DELETE|POST) \/api\/devices/.test(a) && !a.endsWith('/adopt'))
const configuresWith = () => daemon.getCommandHistoryFor('bridge.configure').map((c) => c.payload.token)

beforeAll(async () => {
  companion = http.createServer((req, res) => {
    let body = ''
    req.on('data', (c) => { body += c })
    req.on('end', async () => {
      box.asked.push(`${req.method} ${req.url}${req.method === 'POST' && req.url === '/api/devices' ? ` ${(JSON.parse(body || '{}') as { name?: string }).name}` : ''}`)
      if (box.hold) await box.hold
      if (box.holdDelete && req.method === 'DELETE') await box.holdDelete
      if (req.method === 'DELETE' && req.url?.startsWith('/api/devices/')) {
        res.writeHead(box.onDelete(decodeURIComponent(req.url.slice('/api/devices/'.length))), { 'content-type': 'application/json' })
        res.end('{}')
        return
      }
      if (req.method === 'POST' && req.url === '/api/devices') {
        const out = box.onCreate((JSON.parse(body) as { name: string }).name)
        if (out === 'hang') return
        res.writeHead(out.status, { 'content-type': 'application/json' })
        res.end(JSON.stringify(out.body))
        return
      }
      res.writeHead(404).end()
    })
  })
  await new Promise<void>((r) => companion.listen(0, '127.0.0.1', () => r()))
  companionPort = (companion.address() as net.AddressInfo).port

  await fs.mkdir(WALNUT_HOME, { recursive: true })
  await fs.writeFile(path.join(WALNUT_HOME, 'config.yaml'),
    `version: 1\nuser:\n  name: Tester\nhosts:\n  ${HOST}:\n    hostname: devbox.invalid\n    enabled: false\n  otherbox:\n    hostname: otherbox.invalid\n    enabled: false\n  local:\n    hostname: local.invalid\n    enabled: false\n`)
  ssh = isolateFromRealSsh()
  server = await startServer({ port: 0, dev: true })
  port = (server.address() as net.AddressInfo).port
  daemon = new MockDaemon()
  await daemon.start()
  daemon.setBridgeConnected(true)
}, 60_000)

afterAll(async () => {
  try { conn?.disconnect() } catch { /* gone */ }
  setPooledConnectionForTest(HOST, null)
  await daemon?.stop()
  await stopServer()
  await new Promise<void>((r) => companion.close(() => r()))
  ssh?.restore()
  _setBridgeRetryDelaysForTesting(null)
})

beforeEach(async () => {
  cloud.domain = `127.0.0.1:${companionPort}`
  box.asked = []
  box.onDelete = () => 200
  box.onCreate = () => ({ status: 201, body: { token: `new-${++box.minted}` } })
  box.hold = null
  box.holdDelete = null
  resetMachineTokenStateForTest()
  _resetRotationsForTesting()
  _setRotateAnswerMsForTesting(null)
  setRevokedHosts([])
  // Until the host's real link is up: a link that is down and last pushed the bridge under the host's own name.
  if (!conn?.connected) {
    const down = new DaemonConnection(HOST, { hostname: '127.0.0.1', user: undefined, port: undefined })
    ;(down as unknown as { lastBridgeName: string }).lastBridgeName = HOST
    setPooledConnectionForTest(HOST, down)
  }
  await fs.mkdir(path.dirname(CACHE()), { recursive: true })
  await fs.writeFile(CACHE(), JSON.stringify({ 'bridge-local': 'local-proof', 'bridge-devbox': 'old-devbox', 'bridge-otherbox': 'other-kept' }), { mode: 0o600 })
})

afterEach(() => {
  setOutwardDoorChecker(null)
  setRevokedHosts([])
})

/** The host's link: a real DaemonConnection to MockDaemon, in the pool under the host's name. */
async function linkHost(): Promise<void> {
  if (conn?.connected) return
  conn = new DaemonConnection(HOST, { hostname: '127.0.0.1', user: undefined, port: undefined })
  setPooledConnectionForTest(HOST, conn)
  await conn.connectDirect(`ws://127.0.0.1:${daemon.port}`)
  // The connect push carries the cached (old) token.
  await vi.waitFor(() => expect(configuresWith()).toContain('old-devbox'), { timeout: 10_000 })
}

describe('host_bridge_token_rotate', () => {
  // First, before any link to the host is up: no bridge push of the link can mint in the background.
  it('refuses with nothing deleted: an unknown host, this Mac\'s own name, a revoked host, no write permission, a refused delete', async () => {
    const cases: Array<[string, () => void, number, string]> = [
      ['nosuchhost', () => {}, 404, 'unknown_host'],
      ['local', () => {}, 409, 'own_credential'],
      ['__local__', () => {}, 409, 'own_credential'],
      [HOST, () => setRevokedHosts([HOST]), 409, 'host_revoked'],
      [HOST, () => setOutwardDoorChecker(() => { const e = new Error('not the holder'); e.name = 'PermitNotHeld'; throw e }, () => false), 503, 'not_permitted'],
      [HOST, () => { box.onDelete = () => 409 }, 409, 'companion_refused'],
    ]
    for (const [host, arrange, status, code] of cases) {
      arrange()
      const res = await rotate(host)
      const body = await res.json() as Record<string, unknown>
      expect(res.status, `${host} ${code}: ${JSON.stringify(body)}`).toBe(status)
      expect(body.code).toBe(code)
      setRevokedHosts([])
      setOutwardDoorChecker(null)
      box.onDelete = () => 200
      _resetRotationsForTesting()
    }
    expect(devices(), JSON.stringify(box.asked)).toEqual(['DELETE /api/devices/bridge-devbox'])
    expect((await readCache())['bridge-devbox']).toBe('old-devbox')
  }, 30_000)

  it('a token cache that does not read: refused before the delete, the companion asked nothing', async () => {
    // A folder in the file's place: EISDIR, a failure to read that is not a damaged file (which would read as empty).
    await fs.rm(CACHE(), { force: true })
    await fs.mkdir(CACHE())
    try {
      const res = await rotate()
      const body = await res.json() as Record<string, unknown>
      expect(res.status, JSON.stringify(body)).toBe(503)
      expect(body.code).toBe('token_cache_unreadable')
      expect(devices()).toEqual([])
    } finally {
      await fs.rm(CACHE(), { recursive: true, force: true })
    }
  }, 30_000)

  it('another name minted while the rotation\'s delete is out keeps its token: the cache is read fresh before each write', async () => {
    let release!: () => void
    box.holdDelete = new Promise<void>((r) => { release = r })
    const rotating = rotate()
    await vi.waitFor(() => expect(devices()).toEqual(['DELETE /api/devices/bridge-devbox']))
    const fresh = await getBridgeConfigForHost('freshbox')
    expect(fresh.token).toMatch(/^new-\d+$/)
    expect((await readCache())['bridge-freshbox']).toBe(fresh.token)
    release()
    expect((await rotating).status).toBe(200)
    const cache = await readCache()
    expect(cache['bridge-freshbox']).toBe(fresh.token)
    expect(cache['bridge-devbox']).toMatch(/^new-\d+$/)
    expect(cache['bridge-devbox']).not.toBe(fresh.token)
    expect(cache['bridge-otherbox']).toBe('other-kept')
    expect(cache['bridge-local']).toBe('local-proof')
  }, 30_000)

  it('a host whose link is down rotates the name its daemon last dialed under, and one Walnut cannot tell is refused with nothing changed', async () => {
    // Never linked, no record of a twin: refused, nothing asked of the companion.
    const unknown = await rotate('otherbox')
    expect(unknown.status).toBe(409)
    expect((await unknown.json() as { code?: string }).code).toBe('bridge_name_unknown')
    expect(devices()).toEqual([])
    // A link that is down now and last pushed the bridge under devbox (a twin of one daemon): devbox's token is the one.
    const down = new DaemonConnection('otherbox', { hostname: '127.0.0.1', user: undefined, port: undefined })
    ;(down as unknown as { lastBridgeName: string }).lastBridgeName = HOST
    setPooledConnectionForTest('otherbox', down)
    try {
      const res = await rotate('otherbox')
      const body = await res.json() as Record<string, unknown>
      expect(res.status, JSON.stringify(body)).toBe(200)
      expect(body).toMatchObject({ host: 'otherbox', bridgeAlias: HOST, deviceName: 'bridge-devbox', phase: 'rotated' })
      expect(devices()).toEqual(['DELETE /api/devices/bridge-devbox', 'POST /api/devices bridge-devbox'])
      expect((await readCache())['bridge-otherbox']).toBe('other-kept')
    } finally { setPooledConnectionForTest('otherbox', null) }
  }, 30_000)

  it('bridge-local is never deleted, whatever alias names it (a host called local in the config)', async () => {
    const res = await rotate('local')
    expect(res.status).toBe(409)
    expect((await res.json() as { code?: string }).code).toBe('own_credential')
    expect(await rotateBridgeToken('local')).toMatchObject({ outcome: 'refused', code: 'own_credential', deviceName: 'bridge-local' })
    expect(await revokeBridgeTokens(['local', '__local__', HOST])).toEqual({ revoked: [HOST], failed: [] })
    expect(devices()).toEqual(['DELETE /api/devices/bridge-devbox'])
    expect((await readCache())['bridge-local']).toBe('local-proof')
  }, 30_000)

  it('a mint asked for while the rotation runs waits for it and gets the new token, with one create', async () => {
    let release!: () => void
    box.hold = new Promise<void>((r) => { release = r })
    const rotating = rotate()
    await vi.waitFor(() => expect(devices()).toEqual(['DELETE /api/devices/bridge-devbox']))
    const minted = getBridgeConfigForHost(HOST)
    release()
    const [res, cfg] = await Promise.all([rotating, minted])
    expect(res.status).toBe(200)
    expect(cfg.token).toBe((await readCache())['bridge-devbox'])
    expect(cfg.token).not.toBe('old-devbox')
    expect(devices().filter((a) => a === 'POST /api/devices bridge-devbox')).toHaveLength(1)
  }, 30_000)

  it('rotates only that host\'s token, pushes the new one to its link at once, bans nothing and records by', async () => {
    await linkHost()
    const before = configuresWith().length
    const res = await rotate(HOST, { 'x-walnut-caller-sid': 'session-of-another-task' })
    const body = await res.json() as Record<string, unknown>
    expect(res.status, JSON.stringify(body)).toBe(200)
    expect(body).toMatchObject({ host: HOST, deviceName: 'bridge-devbox', phase: 'rotated', links: [HOST] })
    expect(typeof body.by).toBe('string')
    expect(body.by).not.toBe('human')
    expect(JSON.stringify(body)).not.toContain('new-')
    // One delete and one create, of this name only.
    expect(devices()).toEqual(['DELETE /api/devices/bridge-devbox', 'POST /api/devices bridge-devbox'])
    const cache = await readCache()
    expect(cache['bridge-devbox']).toMatch(/^new-\d+$/)
    expect(cache['bridge-otherbox']).toBe('other-kept')
    expect(cache['bridge-local']).toBe('local-proof')
    // The link got the new token now, not at its next tick.
    await vi.waitFor(() => expect(configuresWith().slice(before)).toContain(cache['bridge-devbox']), { timeout: 10_000 })
    expect(hostRevokedNow(HOST)).toBe(false)
    // A second call within a minute answers that rotation instead of rotating again.
    const again = await (await rotate()).json() as Record<string, unknown>
    expect(again).toMatchObject({ phase: 'rotated', repeated: true })
    expect(devices(), JSON.stringify(box.asked)).toHaveLength(2)
  }, 30_000)

  it('the companion unreachable: 503 at once, the old token kept', async () => {
    const closed = net.createServer()
    await new Promise<void>((r) => closed.listen(0, '127.0.0.1', () => r()))
    const dead = (closed.address() as net.AddressInfo).port
    await new Promise<void>((r) => closed.close(() => r()))
    cloud.domain = `127.0.0.1:${dead}`
    const res = await rotate()
    const body = await res.json() as Record<string, unknown>
    // The refusal itself answered: a rotation still out at the deadline answers 200 running instead.
    expect(res.status, JSON.stringify(body)).toBe(503)
    expect(body.code).toBe('companion_unreachable')
    expect((await readCache())['bridge-devbox']).toBe('old-devbox')
  }, 30_000)

  it('the companion hanging: answers running within its deadline, and a call meanwhile joins that rotation', async () => {
    _setRotateAnswerMsForTesting(1_500)
    const sockets = new Set<net.Socket>()
    // Counts the deletes it is asked for, never the sockets: the host's own bridge pushes (their mint
    // retries) dial this companion too, and how many of them land here depends on the machine's pace.
    let deletes = 0
    const blackhole = net.createServer((s) => {
      sockets.add(s)
      let head = ''
      s.on('data', (b) => {
        if (head.includes('\r\n')) return
        head += b.toString('latin1')
        if (/^DELETE \/api\/devices\/bridge-devbox /.test(head)) deletes++
      })
    })
    await new Promise<void>((r) => blackhole.listen(0, '127.0.0.1', () => r()))
    cloud.domain = `127.0.0.1:${(blackhole.address() as net.AddressInfo).port}`
    try {
      const res = await rotate()
      const body = await res.json() as Record<string, unknown>
      // Only the answer deadline says running: the companion never answers.
      expect(res.status, JSON.stringify(body)).toBe(200)
      expect(body).toMatchObject({ host: HOST, phase: 'running' })
      await (await rotate()).json()
      // The second call joined: the hanging companion was asked one delete.
      await vi.waitFor(() => expect(deletes).toBeGreaterThan(0))
      expect(deletes).toBe(1)
    } finally {
      for (const s of sockets) s.destroy()
      await new Promise<void>((r) => blackhole.close(() => r()))
    }
    // The delete failed (the socket closed): the rotation ends refused, nothing changed.
    await vi.waitFor(async () => expect((await rotate()).status).toBe(503), { timeout: 15_000 })
    expect((await readCache())['bridge-devbox']).toBe('old-devbox')
  }, 40_000)

  it('a mint refused right after the delete: revoked_only, and the link\'s own push retry mints once the companion answers', async () => {
    _setBridgeRetryDelaysForTesting([200, 400, 800])
    await linkHost()
    box.onCreate = () => ({ status: 500, body: { error: 'down for a moment' } })
    const res = await rotate()
    const body = await res.json() as Record<string, unknown>
    expect(res.status, JSON.stringify(body)).toBe(200)
    expect(body).toMatchObject({ phase: 'revoked_only', links: [HOST] })
    expect((await readCache())['bridge-devbox']).toBeUndefined()
    // The companion answers again: the push retry mints, and the link gets the token.
    box.onCreate = () => ({ status: 201, body: { token: 'after-retry' } })
    await vi.waitFor(() => expect(configuresWith()).toContain('after-retry'), { timeout: 10_000 })
    expect((await readCache())['bridge-devbox']).toBe('after-retry')
  }, 30_000)
})

describe('the host_bridge_token_rotate op', () => {
  it('binds the route and waits past its 15 s answer', async () => {
    const { listOps } = await import('../../../src/ops/index.js')
    const op = (listOps() as Array<{ name: string; bind?: { method: string; path: string }; timeoutMs?: number }>).find((o) => o.name === 'host_bridge_token_rotate')!
    expect(op.bind).toEqual({ method: 'POST', path: '/hosts/:host/bridge-token/rotate' })
    expect(op.timeoutMs).toBeGreaterThan(15_000)
  })
})
