/**
 * The leader's issue of a host's door credential (src/core/session-channel/leader-issue.ts), against
 * the host's real credential route over a stream: with the switch off, or no door configured,
 * nothing is asked or sent; on, a host with no credential is issued one (then one standby batch),
 * a host that holds it is left alone, and a changed door list rotates it (the old token still good
 * for its grace); a doors push reaches every known host on its daemon link but the ones skipped.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-leader-issue'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { _resetDeviceAuthForTesting } from '../../../src/core/device-auth.js'
import { allowHostDoor, doorKeysOf, hostCredentialOf, mintHostCredential, revokeHostDoor } from '../../../src/core/session-channel/host-credentials.js'
import { hostRevokedNow, setRevokedHosts } from '../../../src/core/session-channel/revoked-hosts.js'
import { allowHostDoorNow, configuredHostKeys, issueOnce, revokeHostDoorNow, revokeHostsGone, setRevokeStandbySync, startCredentialIssuer, watchRevokedHosts, type IssuerDeps } from '../../../src/core/session-channel/leader-issue.js'
import { answerCredentialRoute, answerDoorsRoute, readHostCredential } from '../../../src/core/session-channel/host-credential-file.js'
import { setMachineIdHomeForTest } from '../../../src/core/machine-id.js'
import { setOutwardDoorChecker, setSwitchCommitGate } from '../../../src/core/leader/switch/doors.js'

const MACHINE = 'c3'.repeat(16)
const WALNUT = 'feedface'.repeat(4)
const DOOR = 'ws://127.0.0.1:3456/host-door'

let home = ''
let server: http.Server
let port = 0
let posts: Array<Record<string, unknown>> = []

beforeEach(async () => {
  _resetDeviceAuthForTesting()
  await fsp.rm(path.join(WALNUT_HOME, 'auth.json'), { force: true })
  await fsp.rm(path.join(WALNUT_HOME, 'auth.json.bak'), { force: true })
  home = await fsp.mkdtemp(path.join(os.tmpdir(), 'leader-issue-host-'))
  setMachineIdHomeForTest(home)
  posts = []
  // The host's route, as host-routes.ts serves it (its credential seam under `home`).
  server = http.createServer((req, res) => {
    const parts: Buffer[] = []
    req.on('data', (c: Buffer) => parts.push(c))
    req.on('end', async () => {
      const body = JSON.parse(Buffer.concat(parts).toString() || '{}')
      posts.push(body)
      const answer = req.url === '/host-api/doors' ? answerDoorsRoute : answerCredentialRoute
      const r = await answer(body, { walnutId: WALNUT, machineId: async () => MACHINE })
      res.writeHead(r.status, { 'content-type': 'application/json' })
      res.end(JSON.stringify(r.body))
    })
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
  port = (server.address() as net.AddressInfo).port
})
afterEach(async () => {
  setOutwardDoorChecker(null)
  await new Promise<void>((r) => server.close(() => r()))
  setMachineIdHomeForTest(null)
  await fsp.rm(home, { recursive: true, force: true })
})

function deps(o: { flag?: boolean; doors?: unknown; synced?: { n: number }; configured?: Set<string>; logs?: string[] } = {}): IssuerDeps {
  return {
    walnutId: async () => WALNUT,
    flagOn: async () => o.flag ?? true,
    doorUrls: async () => o.doors ?? [DOOR],
    machineIdOf: () => MACHINE,
    openStream: async () => net.connect(port, '127.0.0.1'),
    standing: () => ({ permitNumber: 0, epoch: 4 }),
    syncStandby: async () => { if (o.synced) o.synced.n++; return null },
    configured: (k) => (o.configured ?? new Set(['devbox', 'twin'])).has(k),
    log: (_l, msg) => { o.logs?.push(msg) },
  }
}

describe('issuing a host its door credential', () => {
  it('with the switch off, or no door configured, nothing is asked or sent', async () => {
    for (const d of [deps({ flag: false }), deps({ doors: [] }), deps({ doors: ['ws://203.0.113.4/host-door'] })]) {
      const issuer = startCredentialIssuer(d)
      issuer.noteHost('devbox', { connected: true, dials: true })
      expect(await issuer.idle('devbox')).toBe('skipped')
      issuer.stop()
    }
    // Nor for a host that does not name the door capability, or is not connected.
    const issuer = startCredentialIssuer(deps())
    issuer.noteHost('devbox', { connected: true, dials: false })
    issuer.noteHost('devbox', { connected: false, dials: true })
    expect(await issuer.idle('devbox')).toBeNull()
    expect(posts).toEqual([])
    expect(await hostCredentialOf(MACHINE)).toBeNull()
  })

  it('issues a host with none, then one standby batch; a host that holds it is left alone; new doors rotate it', async () => {
    const synced = { n: 0 }
    expect(await issueOnce(deps({ synced }), 'devbox', MACHINE, [DOOR])).toBe('issued')
    expect(synced.n).toBe(1)
    const held = await readHostCredential(WALNUT)
    expect(held).toMatchObject({ machineId: MACHINE, doors: [DOOR], permit: { permitNumber: 0, epoch: 4 } })
    expect((await hostCredentialOf(MACHINE))!.verifyKey).toBe(held!.verifyKey)
    expect(JSON.stringify(posts)).not.toContain('token')
    expect(posts.map((p) => (p.check ? 'check' : 'write'))).toEqual(['check', 'write'])

    expect(await issueOnce(deps({ synced }), 'devbox', MACHINE, [DOOR])).toBe('held')
    expect(synced.n).toBe(1)

    const doors = [DOOR, 'wss://leader.example.test/host-door']
    expect(await issueOnce(deps({ synced }), 'devbox', MACHINE, doors)).toBe('issued')
    const now = await readHostCredential(WALNUT)
    expect(now!.doors).toEqual(doors)
    expect(now!.verifyKey).not.toBe(held!.verifyKey)
    // The old key still opens the door, for its grace.
    expect(doorKeysOf((await hostCredentialOf(MACHINE))!).map((k) => [k.which, k.verifyKey])).toEqual([['current', now!.verifyKey], ['previous', held!.verifyKey]])
  })

  it('with the write permission\'s system on, a refusal at the door mints and sends nothing', async () => {
    setOutwardDoorChecker((kind) => { if (kind === 'host-credential') throw new Error('this machine does not hold the write permission') })
    await expect(issueOnce(deps(), 'devbox', MACHINE, [DOOR])).rejects.toThrow(/write permission/)
    expect(await hostCredentialOf(MACHINE)).toBeNull()
    expect(posts.filter((p) => !p.check)).toEqual([])
  })

  it('before a leader switch\'s commit is confirmed it mints and sends nothing; once it is, the host is issued', async () => {
    // The new leader holds the permit, but its commit has not stood (doors.ts SwitchCommitGate): a rotation would
    // kill the key the host dials this leader's door with.
    setOutwardDoorChecker(() => { /* holds it */ }, () => true)
    let held = true
    let confirm: (ok: boolean) => void = () => {}
    setSwitchCommitGate({ unconfirmed: () => (held ? 'switch sw-1 has not committed in this process yet' : null), confirmed: () => new Promise<boolean>((r) => { confirm = r }) })
    const logs: string[] = []
    const issuer = startCredentialIssuer(deps({ logs }))
    issuer.noteHost('devbox', { connected: true, dials: true })
    expect(await issuer.idle('devbox')).toBe('failed')
    expect(posts.map((p) => (p.check ? 'check' : 'write'))).toEqual(['check'])
    expect(await hostCredentialOf(MACHINE)).toBeNull()
    expect(logs).toContain('host door: the host\'s credential waits for the leader switch\'s commit to be confirmed')
    held = false
    confirm(true)
    for (let i = 0; i < 100 && posts.length < 3; i++) await new Promise((r) => setTimeout(r, 20))
    await issuer.idle('devbox')
    expect(posts.map((p) => (p.check ? 'check' : 'write'))).toEqual(['check', 'check', 'write'])
    expect(await hostCredentialOf(MACHINE)).not.toBeNull()
    issuer.stop()
  })

  it('a doors push tells every known host on its daemon link its new list, but the ones skipped', async () => {
    const issuer = startCredentialIssuer(deps())
    issuer.noteHost('devbox', { connected: true, dials: true })
    expect(await issuer.idle('devbox')).toBe('issued')
    const doors = [DOOR, 'wss://leader.example.test/host-door']
    expect(await issuer.pushDoors(doors, new Set(['devbox']))).toEqual({ told: [], failed: [] })
    expect((await readHostCredential(WALNUT))!.doors).toEqual([DOOR])
    expect(await issuer.pushDoors(doors)).toEqual({ told: ['devbox'], failed: [] })
    expect((await readHostCredential(WALNUT))!.doors).toEqual(doors)
    expect(posts.at(-1)).toMatchObject({ walnutId: WALNUT, machineId: MACHINE, doors, permitNumber: 0, epoch: 4 })
    // A host gone from its link is not told.
    issuer.noteHost('devbox', { connected: false, dials: true })
    expect(await issuer.pushDoors([DOOR])).toEqual({ told: [], failed: [] })
    issuer.stop()
  })

  it('a revoked host is issued nothing while its link stands, until it is allowed; then a fresh key at once', async () => {
    setRevokeStandbySync(async () => null)
    try {
      expect(await issueOnce(deps(), 'devbox', MACHINE, [DOOR])).toBe('issued')
      const first = await readHostCredential(WALNUT)
      expect(await revokeHostDoorNow('devbox', 'human')).toMatchObject({ revoked: true })
      posts = []
      expect(await issueOnce(deps(), 'devbox', MACHINE, [DOOR])).toBe('refused')
      // Nothing asked, nothing sent: the host keeps the key the door no longer takes.
      expect(posts).toEqual([])
      expect(await allowHostDoorNow('devbox', 'task:t-1')).toMatchObject({ allowed: true })
      expect(await issueOnce(deps(), 'devbox', MACHINE, [DOOR])).toBe('issued')
      const now = await readHostCredential(WALNUT)
      expect(now!.verifyKey).not.toBe(first!.verifyKey)
      expect((await hostCredentialOf(MACHINE))!.verifyKey).toBe(now!.verifyKey)
      // A rotation grace never brings the revoked key back.
      expect(doorKeysOf((await hostCredentialOf(MACHINE))!).map((k) => k.which)).toEqual(['current'])
    } finally { setRevokeStandbySync(null) }
  })

  it('a ban written outside this process\'s acts (no revokeHostDoorNow here) holds within the recheck, and so does its allow (R2-N2)', async () => {
    expect(await issueOnce(deps(), 'devbox', MACHINE, [DOOR])).toBe('issued')
    setRevokedHosts([])
    const changes: string[][] = []
    const watch = await watchRevokedHosts((c) => changes.push(c), 20, () => {})
    try {
      expect(hostRevokedNow('devbox')).toBe(false)
      // The records alone, as another process (a CLI, a standby that took over) would write them.
      await revokeHostDoor('devbox', { by: 'human', machineId: MACHINE })
      await vi.waitFor(() => expect(hostRevokedNow('devbox')).toBe(true), { timeout: 2000, interval: 10 })
      // A recheck with nothing changed still judges the links again while the ban stands (N2).
      const before = changes.length
      await watch.recheck()
      expect(changes.slice(before)).toContainEqual([])
      await allowHostDoor('devbox', { by: 'human' })
      await vi.waitFor(() => expect(hostRevokedNow('devbox')).toBe(false), { timeout: 2000, interval: 10 })
      // Each change once; while a ban stands every tick also calls with none changed, so an alias
      // learned since is cut (N2 of the C7 review: leader-boot.ts noteRevoked on each).
      expect(changes.filter((c) => c.length > 0)).toEqual([['devbox'], ['devbox']])
    } finally { watch.stop(); setRevokedHosts([]) }
  })

  it('issues only to a host in the config', async () => {
    expect(await issueOnce(deps({ configured: new Set() }), 'devbox', MACHINE, [DOOR])).toBe('skipped')
    expect(posts).toEqual([])
    expect(await hostCredentialOf(MACHINE)).toBeNull()
  })

  it('two host keys reporting one machine id: the credential stays with the first, the second is refused and logged', async () => {
    const logs: string[] = []
    expect(await issueOnce(deps({ logs }), 'devbox', MACHINE, [DOOR])).toBe('issued')
    const first = await hostCredentialOf(MACHINE)
    const before = posts.length
    expect(await issueOnce(deps({ logs }), 'twin', MACHINE, [DOOR])).toBe('refused')
    expect(logs.some((l) => /two hosts report one machine id/.test(l))).toBe(true)
    // Nothing asked of or sent to the second, nothing rotated: no fight between the two.
    expect(posts.length).toBe(before)
    expect(await hostCredentialOf(MACHINE)).toEqual(first)
    expect(await issueOnce(deps({ logs }), 'devbox', MACHINE, [DOOR])).toBe('held')
    expect(await hostCredentialOf(MACHINE)).toEqual(first)
  })

  it('counts as configured only a host that is on and, when found in ~/.ssh/config, has the person\'s yes', () => {
    const keys = configuredHostKeys({
      devbox: { enabled: true },
      plain: {},
      off: { enabled: false },
      'found-asked': { discovered: true, connect: 'ask' },
      'found-not-now': { discovered: true, connect: 'not_now', enabled: false },
      'found-undecided': { discovered: true },
      'found-walnut-yes': { discovered: true, connect: 'yes', connect_by: 'walnut' },
      'found-person-yes': { discovered: true, connect: 'yes' },
      gone: null,
    } as never)
    expect([...keys].sort()).toEqual(['devbox', 'found-person-yes', 'plain'])
  })

  // The machine that led before a switch into this home gets in only through a row (the switch writes one).
  it('lets the machine that led before in only through a row; the switch\'s key for it only while its row under another name is configured', () => {
    const hosts = { devbox: { enabled: true } }
    // The switch's record alone: nothing more.
    expect([...configuredHostKeys(hosts as never, { hostKey: 'mac', rowKey: 'mac' })]).toEqual(['devbox'])
    expect([...configuredHostKeys(hosts as never, null)]).toEqual(['devbox'])
    // Its row (the door row the switch wrote): in as any host; turned off or waiting for the yes: out.
    expect([...configuredHostKeys({ ...hosts, mac: { transport: 'door' } } as never, { hostKey: 'mac', rowKey: 'mac' })].sort()).toEqual(['devbox', 'mac'])
    expect([...configuredHostKeys({ ...hosts, mac: { enabled: false } } as never, { hostKey: 'mac', rowKey: 'mac' })]).toEqual(['devbox'])
    expect([...configuredHostKeys({ ...hosts, mac: { discovered: true } } as never, { hostKey: 'mac', rowKey: 'mac' })]).toEqual(['devbox'])
    // Its row found under another name (by its network id): the credential's key comes with that row,
    // so revokeHostsGone keeps what the switch issued; the row turned off or removed takes both out.
    expect([...configuredHostKeys({ ...hosts, 'mac-net': { transport: 'net' } } as never, { hostKey: 'mac', rowKey: 'mac-net' })].sort()).toEqual(['devbox', 'mac', 'mac-net'])
    expect([...configuredHostKeys({ ...hosts, 'mac-net': { transport: 'net', enabled: false } } as never, { hostKey: 'mac', rowKey: 'mac-net' })]).toEqual(['devbox'])
    expect([...configuredHostKeys(hosts as never, { hostKey: 'mac', rowKey: 'mac-net' })]).toEqual(['devbox'])
  })

  it('a credential the switch issued under its key for the old machine is kept while that machine\'s row under another name stands, and revoked once it goes', async () => {
    setRevokeStandbySync(async () => null)
    try {
      await mintHostCredential({ machineId: 'old-mac-machine', walnutId: WALNUT, hostKey: 'mac' })
      const former = { hostKey: 'mac', rowKey: 'mac-net' }
      expect(await revokeHostsGone(configuredHostKeys({ 'mac-net': { transport: 'net' } } as never, former))).toEqual([])
      expect(await hostCredentialOf('old-mac-machine')).toMatchObject({ hostKey: 'mac' })
      expect(await revokeHostsGone(configuredHostKeys({} as never, former))).toEqual(['old-mac-machine'])
    } finally { setRevokeStandbySync(null) }
  })
})
