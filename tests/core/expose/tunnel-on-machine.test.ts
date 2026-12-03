/**
 * This Walnut's tunnel is placed on a machine, never on another name of it (expose/placement.ts machineKeyOf).
 *
 * 2026-12-03: `clouddev` (the host network row, "New big clouddev") and `newdev` (a row found in
 * ~/.ssh/config) are one box and one daemon. The provider's always-on pattern matched only newdev's
 * hostname, so the tunnel was placed on newdev; the host server runs only under the machine's own
 * name (manager.ts `another-name`), so nothing ever carried it there and it stayed on this computer.
 * Every reader of the placement (GET /api/expose, the runtime's handover, each host server's
 * settings) must name the machine.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'
vi.mock('../../../src/constants.js', () => createMockConstants('expose-tunnel-on-machine'))
const cfg = vi.hoisted(() => ({ read: (): Promise<unknown> => Promise.resolve({ hosts: {} }) }))
vi.mock('../../../src/core/config-manager.js', () => ({ getConfig: () => cfg.read(), isFallbackConfig: () => false }))
import { HOST_PROFILES_DIR } from '../../../src/core/hosts/host-profile.js'
import { __setDaemonTwinsForTest, daemonTwinsReadyWithin, onDaemonTwinsChange, refreshDaemonTwins } from '../../../src/core/hosts/daemon-twins.js'
import { alwaysOnHosts, exposePlaces, exposePlacement } from '../../../src/core/expose/placement.js'
import { hostServerSettingsFrom, hostServerSettingsOf, withThisWalnutTunnel } from '../../../src/core/host-server/index.js'
import type { ExposeProviderDefinition } from '../../../src/core/expose/types.js'

const def: ExposeProviderDefinition = {
  id: 'acme-tunnel',
  title: 'Acme Tunnel',
  command: '~/.acme/bin/tunnel',
  args: ['http', '{port}', '--name', '{name}'],
  options: [{ key: 'name', label: 'Tunnel name', default: 'acme-demo', pattern: '[a-z0-9-]{1,40}' }],
  urlPattern: 'https://[a-z0-9.-]+\\.acme-tunnel\\.example',
  alwaysOnHostPattern: '^always-on-[a-z0-9-]+\\.',
}
const lookup = (id: string) => (id === def.id ? def : null)

const HOSTS = {
  // The machine's own row: joined the host network, named by the person, its hostname matches nothing.
  clouddev: { hostname: 'clouddev.walnut-net.invalid', label: 'New big clouddev', transport: 'net', endpoint: 'd'.repeat(64), enabled: true, discovered: false },
  // The same machine, found in ~/.ssh/config: only its hostname matches the provider's pattern.
  newdev: { hostname: 'always-on-box.example.test', user: 'dev', port: 22, enabled: true, discovered: true, connect: 'yes' },
}
const NET = { enabled: true }
const EXPOSE = { enabled: true, provider: def.id, options: { name: 'acme-demo' } }

function twins(rows: Record<string, unknown> = HOSTS, net: unknown = NET): void {
  __setDaemonTwinsForTest([{ aliases: ['clouddev', 'newdev'], rows: rows as never }], net as never)
}

afterEach(() => { __setDaemonTwinsForTest(null) })

describe('the tunnel goes to the machine, not to another name of it', () => {
  it('placed by the provider\'s pattern: the machine\'s own name, listed once', () => {
    twins()
    expect(alwaysOnHosts(def, HOSTS as never, NET)).toEqual(['clouddev'])
    expect(exposePlacement(undefined, def, HOSTS as never, NET)).toEqual({ where: 'host', hostKey: 'clouddev', label: 'New big clouddev', auto: true })
    expect(exposePlaces(undefined, def, HOSTS as never, NET).map((p) => [p.id, p.alwaysOn])).toEqual([['clouddev', true], ['here', false]])
  })

  it('picked under the other name: the machine', () => {
    twins()
    expect(exposePlacement('newdev', def, HOSTS as never, NET)).toMatchObject({ where: 'host', hostKey: 'clouddev', auto: false })
  })

  it('the machine\'s server carries it, the other name carries nothing', () => {
    twins()
    const config = { hosts: HOSTS as never, net: NET, expose: EXPOSE }
    const off = hostServerSettingsFrom(undefined)
    expect(withThisWalnutTunnel('clouddev', off, config, lookup)).toMatchObject({ enabled: true, carriesTunnel: true })
    expect(withThisWalnutTunnel('newdev', off, config, lookup).carriesTunnel).toBeUndefined()
    expect(hostServerSettingsOf('clouddev', config, lookup)).toMatchObject({ carriesTunnel: true })
  })

  it('with the provider not registered yet, only the machine keeps what it carries', () => {
    twins()
    const config = { hosts: HOSTS as never, net: NET, expose: EXPOSE }
    const off = hostServerSettingsFrom(undefined)
    expect(withThisWalnutTunnel('clouddev', off, config, () => null).keepAsConfigured).toBeTruthy()
    expect(withThisWalnutTunnel('newdev', off, config, () => null).keepAsConfigured).toBeUndefined()
    const picked = { ...config, expose: { ...EXPOSE, run_on: 'newdev' } }
    expect(withThisWalnutTunnel('clouddev', off, picked, () => null).keepAsConfigured).toBeTruthy()
    expect(withThisWalnutTunnel('newdev', off, picked, () => null).keepAsConfigured).toBeUndefined()
  })

  it('with the host network off, the SSH name is the one the machine goes by, and carries it', () => {
    const net = { enabled: false }
    twins(HOSTS, net)
    expect(exposePlacement(undefined, def, HOSTS as never, net)).toMatchObject({ where: 'host', hostKey: 'newdev' })
  })

  it('a pair found later never moves the tunnel to another machine', () => {
    const rows = {
      alpha: { hostname: 'always-on-alpha.example.test', label: 'Alpha' },
      zeta: { hostname: 'always-on-zeta.example.test', discovered: true, connect: 'yes' },
      aaa: { hostname: 'aaa.walnut-net.invalid', label: 'Zeta box', transport: 'net', endpoint: 'e'.repeat(64) },
    }
    __setDaemonTwinsForTest([{ aliases: ['aaa', 'zeta'], rows: rows as never }], NET)
    expect(alwaysOnHosts(def, rows as never, NET)).toEqual(['alpha', 'aaa'])
    expect(exposePlacement(undefined, def, rows as never, NET)).toMatchObject({ where: 'host', hostKey: 'alpha' })
  })

  it('two rows that are not one machine each stay themselves', () => {
    expect(exposePlacement(undefined, def, HOSTS as never, NET)).toMatchObject({ where: 'host', hostKey: 'newdev' })
    expect(exposePlacement('clouddev', def, HOSTS as never, NET)).toMatchObject({ where: 'host', hostKey: 'clouddev' })
  })
})

describe('a pair found or dropped places the tunnel again', () => {
  // Two host-network rows: their identities are their keys, so no `ssh -G` is needed.
  const A = 'a'.repeat(64), B = 'b'.repeat(64)
  const rows = {
    one: { hostname: 'one.walnut-net.invalid', transport: 'net', endpoint: A, enabled: true },
    two: { hostname: 'two.walnut-net.invalid', transport: 'net', endpoint: B, enabled: true },
  }
  const config = { hosts: rows, net: NET } as never
  async function pair(on: boolean): Promise<void> {
    await fs.rm(HOST_PROFILES_DIR, { recursive: true, force: true })
    await fs.mkdir(HOST_PROFILES_DIR, { recursive: true })
    if (!on) return
    for (const [self, selfId, other, otherId] of [['one', A, 'two', B], ['two', B, 'one', A]]) {
      await fs.writeFile(path.join(HOST_PROFILES_DIR, `${self}.json`), JSON.stringify({ host: self,
        sameDaemon: { [other]: { self: `net:${selfId}`, other: `net:${otherId}`, at: '2026-12-03T00:00:00.000Z' } } }))
    }
  }
  const seen = vi.fn()
  let off: () => void = () => {}
  beforeEach(async () => { seen.mockReset(); await pair(false); await refreshDaemonTwins(config); off = onDaemonTwinsChange(seen) })
  afterEach(() => off())
  afterAll(async () => { await fs.rm(HOST_PROFILES_DIR, { recursive: true, force: true }) })

  it('a reader waits for the first read at most its limit, and once it ran out, not again', async () => {
    __setDaemonTwinsForTest(null)
    vi.useFakeTimers()
    try {
      // A first read that does not end while the reader waits (config.yaml on a disk that hangs, say).
      let release: () => void = () => {}
      const hung = new Promise<unknown>((resolve) => { release = () => resolve({ hosts: {} }) })
      cfg.read = () => hung
      let done = false
      const wait = daemonTwinsReadyWithin(10_000).then(() => { done = true })
      await vi.advanceTimersByTimeAsync(9_000)
      expect(done).toBe(false)
      await vi.advanceTimersByTimeAsync(1_500)
      await wait
      expect(done).toBe(true)
      let again = false
      await daemonTwinsReadyWithin(10_000).then(() => { again = true })
      expect(again).toBe(true)
      release()
      await refreshDaemonTwins()
    } finally {
      vi.useRealTimers(); cfg.read = () => Promise.resolve({ hosts: {} }); __setDaemonTwinsForTest(null)
    }
  })

  it('tells its readers when the pairs change, and only then', async () => {
    await refreshDaemonTwins(config)
    expect(seen).not.toHaveBeenCalled()
    await pair(true)
    await refreshDaemonTwins(config)
    expect(seen).toHaveBeenCalledTimes(1)
    await refreshDaemonTwins(config)
    expect(seen).toHaveBeenCalledTimes(1)
    await pair(false)
    await refreshDaemonTwins(config)
    expect(seen).toHaveBeenCalledTimes(2)
  })
})
