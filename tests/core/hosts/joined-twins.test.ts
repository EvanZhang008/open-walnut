/**
 * A machine found in ~/.ssh/config that has joined the host network is listed once, as the
 * joined machine. Listing both the ~/.ssh/config row (Not connected) and the joined row
 * (Connected) would show the same machine twice and make a working join look failed.
 *
 * Only the list leaves it out: the config keeps the row (its sessions, server and settings),
 * and a save from the editor writes it back as it was.
 *
 * Real: config.yaml in a temp Walnut home, getConfig, the GET /api/hosts/net route on a real
 * HTTP server. The data is invented: private and documentation addresses.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import express from 'express'
import yaml from 'js-yaml'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-joined-twins'))

import { CONFIG_FILE, WALNUT_HOME } from '../../../src/constants.js'
import { getConfig, _configRepairIdleForTest, _resetWriteLockForTest } from '../../../src/core/config-manager.js'
import { joinedTwins } from '../../../src/core/hosts/joined-twins.js'
import { hostsNetRouter } from '../../../src/web/routes/hosts-net.js'
import { noteWhere, whereOf } from '../../../src/core/net/net-where.js'
import { computeLaunchOptions } from '../../../src/core/sessions/mobile-launch.js'
import { recordDirectory } from '../../../src/core/frequent-dirs.js'

const MAC = 'a'.repeat(64)
const PC = 'b'.repeat(64)
const hosts = () => ({
  'shed-box': { hostname: '10.20.30.40', user: 'alice', discovered: true, enabled: true, shell_setup: 'source ~/.profile' },
  'Shed-Box-One': { hostname: 'Shed-Box-One.walnut-net.invalid', label: 'Shed-Box-One', transport: 'net', endpoint: MAC, enabled: true },
  'box-two': { hostname: 'box-two.walnut-net.invalid', label: 'box-two', transport: 'net', endpoint: PC, enabled: true },
  devbox: { hostname: 'dev.example.com', user: 'me', enabled: true },
})
// `addrs`: every address the Mac reached or kept for the machine; `self`: what the machine
// itself reported last time.
const net = () => ({
  enabled: true,
  where: {
    [MAC]: { addrs: ['10.20.30.40:62955', '192.168.1.10:5000', '203.0.113.69:62955'], self: ['[2001:db8::c54]:64142', '10.20.30.40:62955', '203.0.113.69:62955'] },
    [PC]: { addrs: ['203.0.113.69:59344', '172.18.0.9:53482'], self: ['203.0.113.69:59344', '172.18.0.9:53482'] },
  },
})

describe('joinedTwins', () => {
  it('a found row at a private address the joined machine reported is that machine', () => {
    expect(joinedTwins(hosts(), net())).toEqual([{ alias: 'shed-box', joined: 'Shed-Box-One' }])
  })

  it('an address only kept from an earlier network, a public IPv4, loopback or link-local names no machine', () => {
    // 192.168.1.10 is only in `addrs` (kept from an earlier network), not in `self`, so it does not match.
    const h = {
      ...hosts(), nas: { hostname: '192.168.1.10', discovered: true }, router: { hostname: '203.0.113.69', discovered: true },
      vm: { hostname: '127.0.0.1', discovered: true }, ll: { hostname: 'fe80::1', discovered: true },
    }
    const w = net()
    w.where[MAC].self.push('127.0.0.1:2222', '[fe80::1]:22')
    expect(joinedTwins(h, w).map((t) => t.alias)).toEqual(['shed-box'])
  })

  it('an address or a name two joined machines have names neither', () => {
    const w = net()
    w.where[PC].self.push('10.20.30.40:1')
    expect(joinedTwins(hosts(), w)).toEqual([])
    const h = { ...hosts(), box: { hostname: 'box.local', discovered: true }, 'box-a': { hostname: 'x.walnut-net.invalid', label: 'box', transport: 'net', endpoint: 'c'.repeat(64) }, 'box-b': { hostname: 'y.walnut-net.invalid', label: 'box', transport: 'net', endpoint: 'd'.repeat(64) } }
    expect(joinedTwins(h, net()).map((t) => t.alias)).toEqual(['shed-box'])
  })

  it("an IPv6 address and the machine's own name, bare or on the local network, match too", () => {
    const h = {
      ...hosts(), v6: { hostname: '2001:DB8::C54', discovered: true }, mdns: { hostname: 'Shed-Box-One.local', discovered: true },
      bare: { hostname: 'shed-box-one', discovered: true }, lan: { hostname: 'Shed-Box-One.home.arpa', discovered: true },
    }
    expect(joinedTwins(h, net()).map((t) => t.alias).sort()).toEqual(['bare', 'lan', 'mdns', 'shed-box', 'v6'])
  })

  it('a name under a domain is another machine, whatever its first label (a hidden host would be gone from every picker)', () => {
    const h = { ...hosts(), work: { hostname: 'shed-box-one.corp.example.com', discovered: true }, ts: { hostname: 'shed-box-one.example.net', discovered: true } }
    expect(joinedTwins(h, net()).map((t) => t.alias)).toEqual(['shed-box'])
  })

  it('a joined row that cannot be used hides nothing: disabled, or the host network turned off', () => {
    const h = hosts()
    expect(joinedTwins({ ...h, 'Shed-Box-One': { ...h['Shed-Box-One'], enabled: false } }, net())).toEqual([])
    expect(joinedTwins(h, { ...net(), enabled: false })).toEqual([])
    const { enabled: _on, ...never } = net()
    expect(joinedTwins(h, never)).toEqual([])
  })

  it('leaves a row the user added, and everything when no machine joined or none reported its addresses', () => {
    const h = hosts()
    expect(joinedTwins({ ...h, 'shed-box': { ...h['shed-box'], discovered: false } }, net())).toEqual([])
    expect(joinedTwins({ 'shed-box': h['shed-box'], devbox: h.devbox }, net())).toEqual([])
    expect(joinedTwins(h, undefined)).toEqual([])
    // An older Walnut kept only `addrs`: no `self`, no match by address.
    expect(joinedTwins(h, { where: { [MAC]: { addrs: ['10.20.30.40:62955'] } } })).toEqual([])
  })
})

describe('GET /api/hosts/net and the config', () => {
  let server: import('node:http').Server | null = null
  beforeEach(async () => {
    _resetWriteLockForTest()
    await fs.rm(WALNUT_HOME, { recursive: true, force: true })
    await fs.mkdir(WALNUT_HOME, { recursive: true })
    await fs.writeFile(CONFIG_FILE, yaml.dump({ version: 1, hosts: hosts(), net: net() }))
  })
  afterEach(async () => {
    await new Promise<void>((r) => (server ? server.close(() => r()) : r()))
    server = null
    await _configRepairIdleForTest()
    await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  })

  it("a machine's own addresses are replaced at each sighting, while the Mac's address book keeps the old ones", async () => {
    await noteWhere(MAC, { addrs: ['10.0.0.4:62955'], self: ['10.0.0.4:62955'] })
    const w = whereOf((await getConfig()).net)[MAC]
    expect(w.self).toEqual(['10.0.0.4:62955'])
    expect(w.addrs).toEqual(expect.arrayContaining(['10.0.0.4:62955', '10.20.30.40:62955']))
    // It left the earlier network: the found row at its old address is a machine of its own again.
    expect(joinedTwins((await getConfig()).hosts as Parameters<typeof joinedTwins>[0], (await getConfig()).net)).toEqual([])
    // A sighting that does not say (the Mac's own dial) keeps the last report.
    await noteWhere(MAC, { addrs: ['10.0.0.4:1'] })
    expect(whereOf((await getConfig()).net)[MAC].self).toEqual(['10.0.0.4:62955'])
  })

  it('the launchers list the machine once: the phone and the transfer list', async () => {
    const aliases = (await computeLaunchOptions()).hosts.map((h) => h.alias)
    expect(aliases).toContain('Shed-Box-One')
    expect(aliases).not.toContain('shed-box')
    expect(aliases).toContain('devbox')
  })

  it('a folder used on the found row before the join is offered on the joined machine, once', async () => {
    await recordDirectory('/Users/alice/code/app', 'shed-box')
    await recordDirectory('/Users/alice/code/app', 'Shed-Box-One')
    await recordDirectory('/Users/alice/notes', 'shed-box')
    const dirs = (await computeLaunchOptions()).dirs.map((d) => `${d.host}:${d.cwd}`).sort()
    expect(dirs).toEqual(['Shed-Box-One:/Users/alice/code/app', 'Shed-Box-One:/Users/alice/notes'])
  })

  it('names the found row as the joined machine, and the config keeps it with its settings', async () => {
    const app = express()
    app.use('/api/hosts/net', hostsNetRouter)
    server = app.listen(0, '127.0.0.1')
    await new Promise<void>((r) => server!.on('listening', () => r()))
    const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/hosts/net`)
    expect(res.status).toBe(200)
    expect((await res.json()).twins).toEqual({ 'shed-box': 'Shed-Box-One' })
    // Sessions, a server and the editor's save all read the row from the config: it stays.
    expect((await getConfig()).hosts?.['shed-box']).toMatchObject({ hostname: '10.20.30.40', shell_setup: 'source ~/.profile' })
  }, 20_000)
})
