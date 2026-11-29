/**
 * The console's removal and re-pair of a companion device while a leader switch's commit to this
 * machine is not confirmed (doors.ts cutsLinks, devices.ts bridgeCredentialHeld): a `bridge-*` name
 * is a host's machine credential, and deleting it cuts that host's bridge, so it waits; the answer
 * is 503 `switch_commit_pending` with a plain sentence, marked handled (no incident card), and
 * neither this Mac's row nor the cloud's is touched. A phone's name never waits.
 *
 * A real startServer and a fake companion on loopback; only the git remote read is pointed at it.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import type { Server as HttpServer } from 'node:http'
import { createMockConstants } from '../../helpers/mock-constants.js'
import { isolateFromRealSsh, type SshIsolation } from '../../helpers/isolate-ssh.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-devices-switch-commit-hold'))

const remote = vi.hoisted(() => ({ domain: '', token: 'mac-token-1' }))
vi.mock('../../../src/integrations/git-sync.js', async (orig) => ({
  ...(await orig<typeof import('../../../src/integrations/git-sync.js')>()),
  getCloudRemoteCredentials: () => (remote.domain ? { domain: remote.domain, token: remote.token, secure: false } : null),
  getCloudRemoteCredentialsAsync: async () => (remote.domain ? { domain: remote.domain, token: remote.token, secure: false } : null),
}))

import { startServer, stopServer } from '../../../src/web/server.js'
import { SWITCH_COMMIT_PENDING, SWITCH_COMMIT_PENDING_MESSAGE, setOutwardDoorChecker, setSwitchCommitGate } from '../../../src/core/leader/switch/doors.js'
import { HANDLED_FAILURE_HEADER } from '../../../src/web/middleware/handled-failure.js'

const box = { seen: [] as string[] }
const companion = http.createServer((req, res) => {
  box.seen.push(`${req.method} ${req.url}`)
  if (req.method === 'DELETE') { res.writeHead(200, { 'content-type': 'application/json' }).end('{"ok":true}'); return }
  if (req.method === 'POST') { res.writeHead(201, { 'content-type': 'application/json' }).end(JSON.stringify({ name: 'x', token: 'minted', createdAt: 'now' })); return }
  res.writeHead(200, { 'content-type': 'application/json' }).end('{"devices":[]}')
})

let server: HttpServer
let port = 0
let sshIsolation: SshIsolation | null = null

beforeAll(async () => {
  sshIsolation = isolateFromRealSsh()
  await new Promise<void>((r) => companion.listen(0, '127.0.0.1', () => r()))
  remote.domain = `127.0.0.1:${(companion.address() as AddressInfo).port}`
  server = await startServer({ port: 0, dev: true })
  port = (server.address() as AddressInfo).port
}, 60_000)

afterAll(async () => {
  await stopServer()
  await new Promise<void>((r) => companion.close(() => r()))
  sshIsolation?.restore()
})

let held = true
beforeEach(() => {
  box.seen = []
  held = true
  // This server holds the permission; the switch's commit to it has not stood yet.
  setOutwardDoorChecker(() => { /* holds it */ }, () => true)
  setSwitchCommitGate({ unconfirmed: () => (held ? 'switch sw-1 has not committed in this process yet' : null), confirmed: () => new Promise(() => {}) })
})
afterEach(() => { setOutwardDoorChecker(null) })

const call = async (method: string, p: string, body?: unknown) => {
  const r = await fetch(`http://localhost:${port}${p}`, { method, headers: { 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) })
  return { status: r.status, handled: r.headers.get(HANDLED_FAILURE_HEADER), body: await r.json().catch(() => null) as Record<string, unknown> | null }
}

describe('a companion device change before the switch\'s commit is confirmed', () => {
  it('a host\'s credential (bridge-*) is not removed: 503 switch_commit_pending, handled, before either record goes', async () => {
    for (const p of ['/api/devices/bridge-machine-h?target=cloud', '/api/devices/bridge-machine-h']) {
      const r = await call('DELETE', p)
      expect(r.status).toBe(503)
      expect(r.body).toEqual({ error: SWITCH_COMMIT_PENDING_MESSAGE, code: SWITCH_COMMIT_PENDING })
      expect(r.handled).toBe('1')
    }
    expect(box.seen).toEqual([])
  })

  it('nor re-paired', async () => {
    const r = await call('POST', '/api/devices', { name: 'bridge-machine-h', target: 'cloud', replace: true })
    expect(r.status).toBe(503)
    expect(r.body).toMatchObject({ code: SWITCH_COMMIT_PENDING })
    expect(box.seen.filter((s) => !s.startsWith('GET'))).toEqual([])
  })

  it('a phone never waits', async () => {
    const r = await call('DELETE', '/api/devices/my-phone?target=cloud')
    expect(r.status).toBe(200)
    expect(box.seen).toContain('DELETE /api/devices/my-phone')
  })

  it('once the commit stands, the host\'s credential goes', async () => {
    held = false
    const r = await call('DELETE', '/api/devices/bridge-machine-h?target=cloud')
    expect(r.status).toBe(200)
    expect(box.seen).toContain('DELETE /api/devices/bridge-machine-h')
  })
})
