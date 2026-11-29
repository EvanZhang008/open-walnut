/**
 * One machine under two names in Settings (two host aliases whose links reach one daemon process):
 * a service set move on one alias must keep the other alias from turning back on, at the shared daemon
 * it leaves, any leaving duty it turned off there (src/providers/daemon-leave.ts). 2026-11-29: the
 * shared daemon and the set's daemon took the companion's bridge from each other every ~1.5 s.
 *   - an alias whose link comes up on the shared daemon DURING the move joins the move's hold at its
 *     hello, so its connect pushes (bridge, triggers) wait for the release;
 *   - once the move is done, an alias still on the shared daemon sends each leaving duty there only in
 *     its off setting (the moved host's record names the machine: service-set-leader.ts movedAwayFrom).
 *
 * Real layer: real DaemonConnections over real WebSockets to MockDaemon, in the real pool, and the real
 * host set store in a temp file. Only the bridge setting's derivation (cloud remote, token) is mocked.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MockDaemon } from '../helpers/mock-daemon.js'
import { DaemonConnection, setPooledConnectionForTest } from '../../src/providers/daemon-connection.js'
import { hostServiceSets } from '../../src/providers/service-set-leader.js'
import { updateStoresSettled } from '../../src/providers/daemon-update-store.js'
import { pastSetHold } from '../../src/providers/service-set-hold.js'

vi.mock('../../src/integrations/cloud-bridge-config.js', () => ({
  getBridgeConfigForHost: vi.fn(async (alias: string) => ({ enabled: true, url: 'wss://cloud.example.invalid/bridge', token: 'fixture', hostAlias: alias })),
  revalidateBridgeToken: vi.fn(async () => false),
}))

const health = vi.hoisted(() => ({ raised: [] as Array<{ dedupKey?: string; title?: string; body?: string }>, recovered: [] as string[][] }))
vi.mock('../../src/core/notifications/health-items.js', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  raiseHealthItem: vi.fn(async (item: { dedupKey?: string; title?: string; body?: string }) => { health.raised.push(item) }),
  recoverHealthItems: vi.fn(async (keys: string[]) => { health.recovered.push(keys) }),
  hostLabel: vi.fn(async (h: string) => h),
}))

const TARGET = { hostname: '127.0.0.1', user: undefined, port: undefined }
const SET = '0123456789abcdef'
const HOME = '/home/u/.open-walnut'
type Inner = { holdForServiceSet(on: boolean): void; pushBridgeConfig(): void; _helloMachineId: string | null; bridgePushInFlight: boolean }
const inner = (c: DaemonConnection) => c as unknown as Inner

describe('a move\'s aliases on the daemon it leaves', () => {
  let daemon: MockDaemon
  let dir = ''
  let saved: string | undefined
  const conns: Array<[string, DaemonConnection]> = []
  const connect = async (host: string): Promise<DaemonConnection> => {
    const conn = new DaemonConnection(host, TARGET)
    conns.push([host, conn])
    setPooledConnectionForTest(host, conn)
    await conn.connectDirect(`ws://127.0.0.1:${daemon.port}`)
    return conn
  }
  /** What reached the daemon, as `cmd` with the params that matter here. */
  const reached = (cmd: string) => daemon.getCommandHistory().filter((c) => c.cmd === cmd).map((c) => c.payload)

  beforeEach(async () => {
    health.raised.length = 0
    health.recovered.length = 0
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'set-alias-'))
    saved = process.env.WALNUT_SERVICE_SET_FILE
    process.env.WALNUT_SERVICE_SET_FILE = path.join(dir, 'sets.json')
    daemon = new MockDaemon()
    daemon.enableTriggers()
    await daemon.start()
  })
  afterEach(async () => {
    vi.restoreAllMocks()
    for (const [host, conn] of conns.splice(0)) {
      try { conn.disconnect() } catch { /* best effort */ }
      setPooledConnectionForTest(host, null)
    }
    await daemon.stop()
    await updateStoresSettled()
    if (saved === undefined) delete process.env.WALNUT_SERVICE_SET_FILE
    else process.env.WALNUT_SERVICE_SET_FILE = saved
    fs.rmSync(dir, { recursive: true, force: true })
  })

  it('an alias whose link comes up during the move joins its hold at the hello: its bridge push waits for the release', async () => {
    const moving = await connect('clouddev')
    await vi.waitFor(() => expect(inner(moving).bridgePushInFlight).toBe(false), { timeout: 10_000 })
    inner(moving).holdForServiceSet(true)
    const before = reached('bridge.configure').length
    const alias = await connect('newdev')
    expect(alias.serviceSetHeld).toBe(true)
    // Its connect push is asked for, and waits.
    await new Promise((r) => setTimeout(r, 200))
    expect(reached('bridge.configure').length).toBe(before)
    inner(moving).holdForServiceSet(false)
    expect(alias.serviceSetHeld).toBe(false)
    await vi.waitFor(() => expect(reached('bridge.configure').length).toBeGreaterThan(before), { timeout: 10_000 })
  })

  it('once the move is done, an alias still on the shared daemon sends every leaving duty there off, and the move\'s own commands as they are', async () => {
    const alias = await connect('newdev')
    await vi.waitFor(() => expect(inner(alias).bridgePushInFlight).toBe(false), { timeout: 10_000 })
    // The hello of a daemon on machine m-1 that names no set: the shared daemon.
    inner(alias)._helloMachineId = 'm-1'
    // Before the move is kept as done, the alias pushes as usual.
    await alias.send('triggers.configure', { home: HOME, config: { version: 1, triggers: [{ id: 't1' }] } })
    expect((reached('triggers.configure').at(-1)!.config as { triggers: unknown[] }).triggers).toHaveLength(1)
    // The link's own place moved there is its own move: never a daemon it left (review round 2).
    // (A direct test link has no place of its own; the real alias is an SSH row.)
    vi.spyOn(DaemonConnection.prototype as unknown as { setLinkKind: 'ssh' | 'net' | null }, 'setLinkKind', 'get').mockReturnValue('ssh')
    await hostServiceSets.write('ssh:newdev', { at: Date.now(), set: SET, movedAt: Date.now(), machineId: 'm-1' })
    await updateStoresSettled()
    await alias.send('triggers.configure', { home: HOME, config: { version: 1, triggers: [{ id: 't1' }] } })
    expect((reached('triggers.configure').at(-1)!.config as { triggers: unknown[] }).triggers).toHaveLength(1)
    await hostServiceSets.write('ssh:newdev', null)
    expect(health.raised).toEqual([])
    await hostServiceSets.write('ssh:clouddev', { at: Date.now(), set: SET, movedAt: Date.now(), machineId: 'm-1' })
    await updateStoresSettled()
    const n = reached('bridge.configure').length
    inner(alias).pushBridgeConfig()
    await vi.waitFor(() => expect(reached('bridge.configure').length).toBe(n + 1), { timeout: 10_000 })
    expect(reached('bridge.configure').at(-1)).toMatchObject({ enabled: false })
    expect(reached('bridge.configure').at(-1)).not.toHaveProperty('token')
    // Walnut Health says which alias, which machine and why, once for the stretch.
    await vi.waitFor(() => expect(health.raised.filter((h) => h.dedupKey === 'service-set-left:newdev')).toHaveLength(1))
    expect(health.raised[0]!.body).toMatch(/newdev reaches the service another Walnut runs on machine m-1, which this Walnut left .*set 0123456789abcdef, moved through ssh:clouddev/)
    await alias.send('triggers.configure', { home: HOME, config: { version: 1, triggers: [{ id: 't1' }] } })
    expect(reached('triggers.configure').at(-1)).toMatchObject({ home: HOME, config: { version: 1, triggers: [] } })
    await alias.send('jobs.configure', { home: HOME, spec: { v: 1, home: HOME, walnutId: 'w1', jobs: [{ plugin: 'p', job: 'j' }] } })
    expect(reached('jobs.configure').at(-1)).toMatchObject({ home: HOME, spec: { v: 1, home: HOME, walnutId: 'w1', jobs: [] } })
    await alias.send('bridge.configure', { home: HOME, enabled: true, url: 'wss://x.invalid', token: 't', hostAlias: 'newdev' })
    expect(reached('bridge.configure').at(-1)).toMatchObject({ home: HOME, enabled: false })
    // A move of the alias itself turns the same duties off with its own commands: they pass as they are.
    await alias.send('server.configure', pastSetHold({ home: HOME, spec: null }))
    expect(reached('server.configure').at(-1)).toMatchObject({ home: HOME, spec: null })
    // A daemon on another machine, or the set's own daemon, is not one it left.
    inner(alias)._helloMachineId = 'm-2'
    await alias.send('triggers.configure', { home: HOME, config: { version: 1, triggers: [{ id: 't1' }] } })
    expect((reached('triggers.configure').at(-1)!.config as { triggers: unknown[] }).triggers).toHaveLength(1)
    expect(health.raised.filter((h) => h.dedupKey === 'service-set-left:newdev')).toHaveLength(1)
    // A push that goes as it is again clears the line.
    await vi.waitFor(() => expect(health.recovered).toContainEqual(['service-set-left:newdev']))
    inner(alias)._helloMachineId = 'm-1'
    ;(alias as unknown as { _helloServiceSet: string })._helloServiceSet = SET
    await alias.send('triggers.configure', { home: HOME, config: { version: 1, triggers: [{ id: 't2' }] } })
    expect((reached('triggers.configure').at(-1)!.config as { triggers: unknown[] }).triggers).toHaveLength(1)
  })
})
