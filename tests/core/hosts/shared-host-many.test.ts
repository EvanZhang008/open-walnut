/**
 * Whether a machine is shared is asked for every host and before each thing copied to one. With a hundred hosts
 * it compares thousands of pairs of names, and each read of a name's links walks every link there is: the links
 * are read once a name and turn, never once a pair (revoked-hosts.ts sameMachineReader).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import yaml from 'js-yaml'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-shared-host-many', { CLOUD_MODE: false }))

import { CONFIG_FILE } from '../../../src/constants.js'
import { announceConfigWritten, getConfig } from '../../../src/core/config-manager.js'
import { __setDaemonTwinsForTest, daemonTwinsOfNow } from '../../../src/core/hosts/daemon-twins.js'
import { hostIsShared, sharedHostsMark, sharedHostsShown } from '../../../src/core/hosts/shared-host.js'
import { liveSameDaemonHosts, setPooledConnectionForTest, type DaemonConnection } from '../../../src/providers/daemon-connection.js'
import { hostAliasesNow, revokedAs, sameMachine, sameMachineReader, setRevokedHostResolver, setRevokedHosts } from '../../../src/core/session-channel/revoked-hosts.js'

const HOSTS = 120
const names = Array.from({ length: HOSTS }, (_, i) => `box-${i}`)
let reads = 0
let aliases: Record<string, string[]> = {}
let machines: Record<string, string> = {}

beforeEach(() => {
  fs.mkdirSync(path.dirname(CONFIG_FILE), { recursive: true })
  fs.writeFileSync(CONFIG_FILE, yaml.dump({ version: 1, hosts: Object.fromEntries(names.map((n) => [n, { hostname: `${n}.example.test` }])), shared_hosts: { 'box-3': true } }))
  announceConfigWritten()
  __setDaemonTwinsForTest([])
  aliases = { 'box-3': ['box-7'], 'box-7': ['box-3'] }
  machines = { 'box-7': 'm-one', 'box-9': 'm-one' }
  setRevokedHosts([])
  setRevokedHostResolver({ machineOf: (h) => machines[h] ?? null, aliasesOf: (h) => { reads++; return aliases[h] ?? [] } })
  reads = 0
})
afterEach(() => { setRevokedHostResolver(null); setRevokedHosts([]) })

describe('a hundred hosts', () => {
  it('are judged with their links read a few times each, not once a pair', async () => {
    expect(await hostIsShared('box-50')).toBe(false)
    expect(reads, 'one host asked').toBeLessThan(HOSTS * 6)
    reads = 0
    expect(Object.keys((await sharedHostsShown(await getConfig()))!)).toEqual(['box-3', 'box-7', 'box-9'])
    expect(reads, 'the setting as it counts').toBeLessThan(HOSTS * 6)
    reads = 0
    const mark = JSON.parse(await sharedHostsMark()) as Array<[string, boolean]>
    expect(mark.filter(([, shared]) => shared).map(([n]) => n)).toEqual(['box-3', 'box-7', 'box-9'])
    expect(reads, 'every host in one text').toBeLessThan(HOSTS * 6)
  })

  it('a link that comes up counts at the next question', async () => {
    expect(await hostIsShared('box-50')).toBe(false)
    aliases['box-50'] = ['box-3']
    expect(await hostIsShared('box-50')).toBe(true)
  })
})

describe('sameMachineReader', () => {
  it('says what sameMachine says of every pair, bans included', () => {
    machines['box-20'] = 'm-two'
    aliases['box-21'] = ['box-20', 'box-22']
    setRevokedHosts([{ hostKey: 'box-30', keys: ['box-31'], machineId: 'm-two' }])
    const some = [...names.slice(0, 40), '', '__local__', 'no-row']
    const reader = sameMachineReader()
    // The definition, with every link and ban read anew for each pair.
    const facts = (k: string) => {
      const all = [k, ...hostAliasesNow(k).aliases]
      return { all, ids: all.map((n) => hostAliasesNow(n).machine).filter(Boolean) }
    }
    const defined = (a: string, b: string): boolean => {
      if (a === b) return true
      if (!a || !b) return false
      const ban = revokedAs(a)
      if (ban && ban === revokedAs(b)) return true
      const [x, y] = [facts(a), facts(b)]
      return x.all.some((n) => y.all.includes(n)) || x.ids.some((m) => y.ids.includes(m))
    }
    let one = 0
    for (const a of some) for (const b of some) {
      const is = defined(a, b)
      expect(reader(a, b), `${a} ${b}`).toBe(is)
      expect(sameMachine(a, b), `${a} ${b}`).toBe(is)
      if (a !== b && is) one++
    }
    expect(one).toBeGreaterThan(8)
    expect(reader('box-30', 'box-31'), 'named together by a ban').toBe(true)
    expect(reader('box-20', 'box-30'), 'the machine a ban names').toBe(true)
    expect(reader('box-20', 'box-33')).toBe(false)
  })

  it('reads the links again once the turn was let go', async () => {
    const same = sameMachineReader()
    expect(same('box-50', 'box-51')).toBe(false)
    aliases['box-50'] = ['box-51']
    await Promise.resolve()
    expect(same('box-50', 'box-51')).toBe(true)
  })
})

describe('daemonTwinsOfNow', () => {
  it("names the other aliases of a host's daemon while their rows connect where they did", () => {
    const rows = (over: Record<string, string> = {}) => Object.fromEntries(['one', 'two', 'three', 'four'].map((n) => [n, { hostname: `${over[n] ?? n}.example.test` }]))
    // `one` and `two` were read together when `two` was elsewhere; `one` and `three` hold.
    __setDaemonTwinsForTest([{ aliases: ['one', 'two'], rows: rows({ two: 'old' }) }, { aliases: ['one', 'three'], rows: rows() }])
    expect(daemonTwinsOfNow('one')).toEqual(['three'])
    expect(daemonTwinsOfNow('three')).toEqual(['one'])
    for (const alone of ['two', 'four', 'none']) expect(daemonTwinsOfNow(alone), alone).toEqual([])
  })
})

describe('liveSameDaemonHosts', () => {
  it("reads a host by the link that is up, its own before a direct one", () => {
    const link = (host: string, connected: boolean, liveInstanceId: string | null) => ({ host, connected, liveInstanceId }) as unknown as DaemonConnection
    const pool: Record<string, DaemonConnection> = {
      'box-1': link('box-1', false, null), 'direct:a': link('box-1', false, 'old'), 'direct:b': link('box-1', true, 'live-b'),
      'box-2': link('box-2', true, 'live-b'), 'direct:c': link('box-2', true, 'live-c'), 'box-4': link('box-4', true, 'live-c'), 'direct:d': link('box-5', false, 'live-c'),
    }
    for (const [key, conn] of Object.entries(pool)) setPooledConnectionForTest(key, conn)
    try {
      expect(liveSameDaemonHosts('box-1')).toEqual(['box-2'])
      expect(liveSameDaemonHosts('box-2')).toEqual(['box-1'])
      expect(liveSameDaemonHosts('box-5'), 'no link up: the one there is').toEqual(['box-2', 'box-4'])
      expect(liveSameDaemonHosts('box-6')).toEqual([])
    } finally { for (const key of Object.keys(pool)) setPooledConnectionForTest(key, null) }
  })
})
