/**
 * A new leader of a cross-machine switch holds the write permission before its commit is confirmed.
 * In that window it must not touch a host's companion credential: when its token cache lacks the
 * host, the mint answers "already exists", deletes and re-creates the device, and the companion
 * revokes the host's credential (4001). The host's bridge drops, and with it the witness the commit
 * reaches over that bridge (the witness relay): the commit can then never be confirmed.
 *
 * Against a fake companion on loopback (only the git remote read is pointed at it), with the real
 * commit rule (moved-home.ts switchCommitGate over a promoted.json in the test home) and a fake
 * permit view:
 *  - before the commit stands, a missing token (no cache, a deleted or damaged one) mints nothing:
 *    no POST, no DELETE reaches the companion; the host is recorded, and once the commit stands its bridge is pushed again and
 *    the mint (here the delete and re-create) runs then;
 *  - a revoke of a banned host's tokens deletes nothing before the commit and answers them failed
 *    (its ban read retries them), and deletes them after;
 *  - with no gate (the experiment off) and with a home no switch made, the mint is as it always was.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest'
import fs from 'node:fs/promises'
import http from 'node:http'
import path from 'node:path'
import type { AddressInfo } from 'node:net'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-bridge-commit-hold'))

const remote = vi.hoisted(() => ({ domain: '', token: 'leader-companion-token' }))
vi.mock('../../src/integrations/git-sync.js', async (orig) => {
  const creds = () => (remote.domain ? { domain: remote.domain, token: remote.token, secure: false } : null)
  return {
    ...(await orig<typeof import('../../src/integrations/git-sync.js')>()),
    getCloudRemoteCredentials: creds,
    getCloudRemoteCredentialsAsync: async () => creds(),
  }
})

// The bridge push a held mint asks for once the commit stands: here it runs the push's own mint.
// Each push's own mint is kept, and every test waits for its pushes (afterEach): one still running would mint in the next test.
const pushes = vi.hoisted(() => ({ hosts: [] as string[], running: [] as Promise<unknown>[] }))
vi.mock('../../src/providers/daemon-connection.js', () => ({
  pushBridgeConfigToHost: (host: string) => {
    pushes.hosts.push(host)
    pushes.running.push(import('../../src/integrations/cloud-bridge-config.js').then((m) => m.getBridgeConfigForHost(host)).catch(() => {}))
  },
}))

import { WALNUT_HOME } from '../../src/constants.js'
import {
  _setHeldMintRetryForTesting, getBridgeConfigForHost, machineTokensHeldForCommit, resetMachineTokenStateForTest, revokeBridgeTokens,
} from '../../src/integrations/cloud-bridge-config.js'
import { setOutwardDoorChecker, setSwitchCommitGate, switchCommitUnconfirmed } from '../../src/core/leader/switch/doors.js'
import { switchCommitGate, type PermitView } from '../../src/core/leader/switch/moved-home.js'
import { promotedFile, writePromoted } from '../../src/core/leader/switch/records.js'
import type { RuntimeState } from '../../src/core/leader/switch/runtime.js'
import { timersArmed } from '../helpers/wall-clock-cures.js'

type Seen = { method: string; url: string }
const box = { seen: [] as Seen[], minted: 0, exists: new Set<string>(), failCreates: 0 }
const companion = http.createServer((req, res) => {
  let raw = ''
  req.on('data', (c) => { raw += c })
  req.on('end', () => {
    const s: Seen = { method: req.method ?? '', url: req.url ?? '' }
    box.seen.push(s)
    const body = raw ? JSON.parse(raw) as { name?: string } : {}
    const send = (status: number, b: Record<string, unknown>) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(b))
    if (s.method === 'POST' && s.url === '/api/devices') {
      // A create that fails after the delete went through: the host has no credential until one lands.
      if (box.failCreates > 0 && body.name && !box.exists.has(body.name)) { box.failCreates--; return send(503, { error: 'busy' }) }
      if (body.name && box.exists.has(body.name)) return send(400, { error: `Device "${body.name}" already exists` })
      if (body.name) box.exists.add(body.name)
      return send(201, { name: body.name, token: `minted-${++box.minted}`, createdAt: 'now' })
    }
    if (s.method === 'DELETE') {
      box.exists.delete(decodeURIComponent(s.url.split('/').pop() ?? ''))
      return send(200, { ok: true })
    }
    send(404, {})
  })
})

const cacheFile = () => path.join(WALNUT_HOME, 'sync', 'bridge-tokens.json')
async function readCache(): Promise<Record<string, string>> {
  try { return JSON.parse(await fs.readFile(cacheFile(), 'utf-8')) as Record<string, string> } catch { return {} }
}
const writes = () => box.seen.filter((s) => s.method !== 'GET').map((s) => `${s.method} ${s.url}`)

/** Wait until `ok` holds (the commit watch looks again from every 250 ms). */
async function until(ok: () => boolean | Promise<boolean>, ms = 8_000): Promise<void> {
  const end = Date.now() + ms
  while (!(await ok())) {
    if (Date.now() > end) throw new Error('timed out')
    await new Promise((r) => setTimeout(r, 50))
  }
}

/** This machine's permit as the commit rule reads it: the record standing at the witnesses now. */
const permit = { state: 'leading' as RuntimeState, record: { number: 7, holder: 'machine-b' } as { number: number; holder?: string } | null }
const view = (): PermitView => ({ machine: 'machine-b', trial: false, status: () => ({ state: permit.state, record: permit.record }) })

/** The new leader B of switch sw-1 holds the permit (doors open); its own record not yet above handover 7. */
function newLeaderBeforeCommit(): void {
  writePromoted(WALNUT_HOME, { switchId: 'sw-1', state: 'promoted', to: 'machine-b', handover: 7, fromHomeOnHosts: '/old/home', at: new Date().toISOString() })
  permit.state = 'leading'
  permit.record = { number: 7, holder: 'machine-b' }
  setOutwardDoorChecker(() => { /* this machine holds the permission */ }, () => true)
  setSwitchCommitGate(switchCommitGate(WALNUT_HOME, view))
}
/** B's own record above the handover stands on a majority: the commit is confirmed. */
function commitStands(): void {
  permit.record = { number: 8, holder: 'machine-b' }
}

beforeAll(async () => {
  process.env.WALNUT_TEST_COMMIT_WAIT_MS = '2000'
  await new Promise<void>((r) => companion.listen(0, '127.0.0.1', () => r()))
  remote.domain = `127.0.0.1:${(companion.address() as AddressInfo).port}`
})
afterAll(async () => {
  delete process.env.WALNUT_TEST_COMMIT_WAIT_MS
  await new Promise<void>((r) => companion.close(() => r()))
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})
beforeEach(async () => {
  box.seen = []
  box.minted = 0
  // The host's credential exists at the companion; this leader's cache lost it (another cache, another path).
  box.exists = new Set(['bridge-machine-h'])
  box.failCreates = 0
  _setHeldMintRetryForTesting(null)
  pushes.hosts = []
  await fs.rm(cacheFile(), { force: true })
  await fs.rm(promotedFile(WALNUT_HOME), { force: true })
  resetMachineTokenStateForTest()
})
afterEach(async () => {
  await Promise.all(pushes.running)
  pushes.running = []
  setOutwardDoorChecker(null)
})

describe('a new leader before its switch\'s commit is confirmed', () => {
  it('mints nothing for a host its cache lacks (no delete, no re-create), and mints it once the commit stands', async () => {
    newLeaderBeforeCommit()
    expect(switchCommitUnconfirmed()).toMatch(/has not committed in this process yet/)
    await expect(getBridgeConfigForHost('machine-h')).rejects.toThrow('Bridge credential unavailable')
    // The periodic push and its backoff ask again: still nothing reaches the companion.
    await expect(getBridgeConfigForHost('machine-h')).rejects.toThrow('Bridge credential unavailable')
    expect(writes()).toEqual([])
    expect(box.exists.has('bridge-machine-h')).toBe(true)
    expect(machineTokensHeldForCommit()).toEqual(['machine-h'])
    expect(pushes.hosts).toEqual([])

    commitStands()
    // The token is kept, then the push goes (a dynamic import): wait for both.
    await until(async () => !!(await readCache())['bridge-machine-h'] && pushes.hosts.length > 0)
    expect(switchCommitUnconfirmed()).toBeNull()
    expect(pushes.hosts).toEqual(['machine-h'])
    expect(machineTokensHeldForCommit()).toEqual([])
    // The re-mint the switch held back, only now: POST, "already exists", DELETE, POST.
    expect(writes()).toEqual(['POST /api/devices', 'DELETE /api/devices/bridge-machine-h', 'POST /api/devices'])
    expect(await getBridgeConfigForHost('machine-h')).toMatchObject({ enabled: true, token: 'minted-1' })
  })

  it('the gate says once, before the first mint it lets go, that it is open (its line orders a later host\'s mint)', async () => {
    writePromoted(WALNUT_HOME, { switchId: 'sw-1', state: 'promoted', to: 'machine-b', handover: 7, fromHomeOnHosts: '/old/home', at: new Date().toISOString() })
    permit.state = 'leading'
    permit.record = { number: 8, holder: 'machine-b' }
    const said: string[] = []
    setOutwardDoorChecker(() => { /* holds it */ }, () => true)
    setSwitchCommitGate(switchCommitGate(WALNUT_HOME, view, (o) => { said.push(`${o.how} ${o.switchId} after ${writes().length} writes`) }))
    // A host pushed only after the commit stood: never held, minted at once under the open gate.
    await expect(getBridgeConfigForHost('machine-h')).resolves.toMatchObject({ enabled: true })
    await getBridgeConfigForHost('machine-h')
    expect(said).toEqual(['stood sw-1 after 0 writes'])
    expect(machineTokensHeldForCommit()).toEqual([])
  })

  it('the job marked the switch led before the gate looked again: open, and said so once', async () => {
    newLeaderBeforeCommit()
    const said: string[] = []
    setSwitchCommitGate(switchCommitGate(WALNUT_HOME, view, (o) => { said.push(`${o.how} ${o.switchId}`) }))
    expect(switchCommitUnconfirmed()).toMatch(/has not committed/)
    writePromoted(WALNUT_HOME, { switchId: 'sw-1', state: 'led', to: 'machine-b', handover: 7, fromHomeOnHosts: '/old/home', at: new Date().toISOString() })
    expect(switchCommitUnconfirmed()).toBeNull()
    expect(switchCommitUnconfirmed()).toBeNull()
    expect(said).toEqual(['led sw-1'])
  })

  it('an automatic takeover\'s promotion (no fromHomeOnHosts: it declares no move) holds the mint the same way', async () => {
    newLeaderBeforeCommit()
    writePromoted(WALNUT_HOME, { switchId: 'takeover-1', state: 'promoted', to: 'machine-b', handover: 7, at: new Date().toISOString() })
    expect(switchCommitUnconfirmed()).toMatch(/takeover-1 has not committed/)
    await expect(getBridgeConfigForHost('machine-h')).rejects.toThrow('Bridge credential unavailable')
    expect(writes()).toEqual([])
    commitStands()
    // The token is kept, then the push goes (a dynamic import): wait for both.
    await until(async () => !!(await readCache())['bridge-machine-h'] && pushes.hosts.length > 0)
    expect(writes()).toEqual(['POST /api/devices', 'DELETE /api/devices/bridge-machine-h', 'POST /api/devices'])
  })

  it('a re-mint after the commit whose create fails (the delete went through) is tried again within seconds', async () => {
    _setHeldMintRetryForTesting([200, 200])
    newLeaderBeforeCommit()
    await expect(getBridgeConfigForHost('machine-h')).rejects.toThrow('Bridge credential unavailable')
    box.failCreates = 1
    // The token is kept, then the push goes (a dynamic import): wait for both. The held mint's own
    // retry brings it (its 200 ms timer armed); the periodic push that would carry it otherwise is
    // minutes away, past this wait.
    const armed = await timersArmed(async () => {
      commitStands()
      await until(async () => !!(await readCache())['bridge-machine-h'] && pushes.hosts.length > 0)
    })
    expect(armed.outcome.status).toBe('fulfilled')
    expect(armed.delays).toContain(200)
    expect(writes()).toEqual(['POST /api/devices', 'DELETE /api/devices/bridge-machine-h', 'POST /api/devices', 'POST /api/devices'])
    expect(pushes.hosts).toEqual(['machine-h'])
  })

  it('a damaged token cache (deleted when read, its hosts minted again) waits for the commit the same way', async () => {
    await fs.mkdir(path.dirname(cacheFile()), { recursive: true })
    await fs.writeFile(cacheFile(), '{"bridge-machine-h": "cut sho')
    newLeaderBeforeCommit()
    await expect(getBridgeConfigForHost('machine-h')).rejects.toThrow('Bridge credential unavailable')
    expect(writes()).toEqual([])
    expect(machineTokensHeldForCommit()).toEqual(['machine-h'])
    commitStands()
    // The token is kept, then the push goes (a dynamic import): wait for both.
    await until(async () => !!(await readCache())['bridge-machine-h'] && pushes.hosts.length > 0)
    expect(writes()).toEqual(['POST /api/devices', 'DELETE /api/devices/bridge-machine-h', 'POST /api/devices'])
  })

  it('a host token in its cache is used as it is (no companion call)', async () => {
    await fs.mkdir(path.dirname(cacheFile()), { recursive: true })
    await fs.writeFile(cacheFile(), JSON.stringify({ 'bridge-machine-h': 'kept-token' }))
    newLeaderBeforeCommit()
    expect(await getBridgeConfigForHost('machine-h')).toMatchObject({ enabled: true, token: 'kept-token' })
    expect(writes()).toEqual([])
    expect(machineTokensHeldForCommit()).toEqual([])
  })

  it('deletes no banned host\'s token (answered failed, for the ban read to retry), and deletes it after', async () => {
    newLeaderBeforeCommit()
    expect(await revokeBridgeTokens(['machine-h'])).toEqual({ revoked: [], failed: ['machine-h'] })
    expect(writes()).toEqual([])
    commitStands()
    await until(() => switchCommitUnconfirmed() === null)
    expect(await revokeBridgeTokens(['machine-h'])).toEqual({ revoked: ['machine-h'], failed: [] })
    expect(writes()).toEqual(['DELETE /api/devices/bridge-machine-h'])
  })

  it('a permit that stops before the commit stands mints nothing afterwards', async () => {
    newLeaderBeforeCommit()
    await expect(getBridgeConfigForHost('machine-h')).rejects.toThrow('Bridge credential unavailable')
    permit.state = 'stopped'
    await new Promise((r) => setTimeout(r, 800))
    expect(pushes.hosts).toEqual([])
    expect(writes()).toEqual([])
  })
})

describe('without a switch to wait for, the mint is as it always was', () => {
  it('no gate (the experiment off): the lost cache is deleted and re-created at once', async () => {
    await expect(getBridgeConfigForHost('machine-h')).resolves.toMatchObject({ enabled: true, token: 'minted-1' })
    expect(writes()).toEqual(['POST /api/devices', 'DELETE /api/devices/bridge-machine-h', 'POST /api/devices'])
  })

  it('a leader whose home no switch made (no promoted.json): the same, with the permit held', async () => {
    setOutwardDoorChecker(() => { /* holds it */ }, () => true)
    setSwitchCommitGate(switchCommitGate(WALNUT_HOME, view))
    expect(switchCommitUnconfirmed()).toBeNull()
    await expect(getBridgeConfigForHost('machine-h')).resolves.toMatchObject({ enabled: true, token: 'minted-1' })
    expect(writes()).toEqual(['POST /api/devices', 'DELETE /api/devices/bridge-machine-h', 'POST /api/devices'])
  })

  it('a switch whose commit stood (promoted.json led): the same', async () => {
    writePromoted(WALNUT_HOME, { switchId: 'sw-1', state: 'led', to: 'machine-b', handover: 7, fromHomeOnHosts: '/old/home', at: new Date().toISOString() })
    permit.record = { number: 7, holder: 'machine-b' }
    setOutwardDoorChecker(() => { /* holds it */ }, () => true)
    setSwitchCommitGate(switchCommitGate(WALNUT_HOME, view))
    await expect(getBridgeConfigForHost('machine-h')).resolves.toMatchObject({ enabled: true })
    expect(writes()).toEqual(['POST /api/devices', 'DELETE /api/devices/bridge-machine-h', 'POST /api/devices'])
  })
})
