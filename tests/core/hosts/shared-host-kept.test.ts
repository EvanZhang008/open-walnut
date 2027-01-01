/**
 * A mark of `shared_hosts` holds for its machine, not for the row it was written under (core/hosts/kept-names.ts):
 * the row is deleted or renamed, here or by hand, and the machine's other names stay shared, through a restart and
 * on the companion, which knows only what the primary tells it. The settings are a real file each time.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import yaml from 'js-yaml'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-shared-host-kept', { CLOUD_MODE: false }))
/** Which names the machine ids of the host profiles say are one machine: both rows must be there for it. */
const ids = vi.hoisted(() => ({ names: [] as string[] }))
vi.mock('../../../src/core/hosts/same-daemon-record.js', async (real) => ({
  ...(await real<object>()),
  sameMachineAliases: async (config: { hosts?: object }) => {
    const here = ids.names.filter((n) => Object.hasOwn(config.hosts ?? {}, n))
    return new Map(here.length > 1 ? here.map((n) => [n, here.filter((o) => o !== n)]) : [])
  },
}))

import { CONFIG_FILE, WALNUT_HOME } from '../../../src/constants.js'
import { announceConfigWritten, updateConfig } from '../../../src/core/config-manager.js'
import { __setDaemonTwinsForTest, refreshDaemonTwins } from '../../../src/core/hosts/daemon-twins.js'
import { hostIsShared, sharedHostsNow, sharedIn } from '../../../src/core/hosts/shared-host.js'
import { reconcileHosts } from '../../../src/core/net/net-rows.js'
import { CONFIG_KIND } from '../../../src/core/replication/kinds/config.js'
import type { Config } from '../../../src/core/types.js'

type Rows = Record<string, Record<string, unknown>>
const at = (hostname: string): Record<string, unknown> => ({ hostname })
const own = (name: string): Record<string, unknown> => at(`${name}.example.test`)
function byHand(hosts: Rows, shared_hosts?: unknown): void {
  fs.mkdirSync(path.dirname(CONFIG_FILE), { recursive: true })
  fs.writeFileSync(CONFIG_FILE, yaml.dump({ version: 1, hosts, ...(shared_hosts === undefined ? {} : { shared_hosts }) }))
  announceConfigWritten()
}
const stored = (): Partial<Config> => yaml.load(fs.readFileSync(CONFIG_FILE, 'utf8')) as Partial<Config>
/** What a start knows: the files, and the pairs read from them again. */
async function restart(): Promise<void> {
  __setDaemonTwinsForTest(null)
  await refreshDaemonTwins()
}
/** devbox, marked, and newdev prove one machine; cloudbox is another. */
async function provenOne(): Promise<void> {
  byHand({ devbox: own('devbox'), newdev: own('newdev'), cloudbox: own('cloudbox') }, { devbox: true })
  ids.names = ['devbox', 'newdev']
  await refreshDaemonTwins()
  expect(await hostIsShared('newdev')).toBe(true)
  expect(await hostIsShared('cloudbox')).toBe(false)
}
/** The companion's settings are the copy's rows: whether it counts `host` as shared. */
async function onCompanion(host: string): Promise<boolean> {
  const copy = Object.fromEntries((await CONFIG_KIND.rows()).map((r) => [r.key, r.value])) as Config
  return sharedIn(copy, host) !== null
}

beforeEach(() => {
  ids.names = []
  __setDaemonTwinsForTest([])
  fs.rmSync(WALNUT_HOME, { recursive: true, force: true })
  announceConfigWritten()
})

describe('the row a mark names is gone', () => {
  it('deleted by hand: the other name stays shared, after a restart and on the companion too', async () => {
    await provenOne()
    byHand({ newdev: own('newdev'), cloudbox: own('cloudbox') }, { devbox: true })
    await refreshDaemonTwins()
    for (const when of ['at once', 'after a restart']) {
      expect(await hostIsShared('newdev'), when).toBe(true)
      expect(await hostIsShared('cloudbox'), when).toBe(false)
      expect(await onCompanion('newdev'), `${when}, on the companion`).toBe(true)
      expect(await onCompanion('cloudbox'), `${when}, on the companion`).toBe(false)
      await restart()
    }
  })

  it('proven one machine before the mark came: it counts for both, also when the pair no longer stands', async () => {
    byHand({ devbox: own('devbox'), newdev: own('newdev') })
    ids.names = ['devbox', 'newdev']
    await refreshDaemonTwins()
    expect(await hostIsShared('newdev')).toBe(false)
    ids.names = []
    byHand({ newdev: own('newdev') }, { devbox: true })
    await restart()
    expect(await hostIsShared('newdev')).toBe(true)
  })

  it('renamed by hand with the same address, and moved to another address later', async () => {
    byHand({ devbox: at('one.example.test'), cloudbox: own('cloudbox') }, { devbox: true })
    expect(await hostIsShared('devbox')).toBe(true)
    byHand({ newdev: at('One.example.test'), cloudbox: own('cloudbox') }, { devbox: true })
    expect(await hostIsShared('newdev')).toBe(true)
    expect(await onCompanion('newdev')).toBe(true)
    byHand({ newdev: at('two.example.test'), cloudbox: own('cloudbox') }, { devbox: true })
    await restart()
    expect(await hostIsShared('newdev')).toBe(true)
    expect(await hostIsShared('cloudbox')).toBe(false)
  })

  it('deleted on the settings page: the mark goes to the other name in the file', async () => {
    await provenOne()
    await updateConfig({ hosts: { newdev: own('newdev'), cloudbox: own('cloudbox') } as never })
    expect(stored().shared_hosts).toEqual({ newdev: true })
    expect(await hostIsShared('newdev')).toBe(true)
  })

  it('deleted with no other name: the mark waits for the machine to come back', async () => {
    byHand({ devbox: own('devbox'), cloudbox: own('cloudbox') }, { devbox: true })
    await updateConfig({ hosts: { cloudbox: own('cloudbox') } as never })
    expect(stored().shared_hosts).toEqual({ devbox: true })
    await updateConfig({ hosts: { cloudbox: own('cloudbox'), devbox: own('devbox') } as never })
    expect(await hostIsShared('devbox')).toBe(true)
  })

  it('renamed on the settings page, its address with it: the new name and the other one stay shared', async () => {
    await provenOne()
    // As the page saves a rename: the new name is marked, then the rows are written.
    await updateConfig({ shared_hosts: { garden: true } })
    await updateConfig({ hosts: { garden: own('garden'), newdev: own('newdev'), cloudbox: own('cloudbox') } as never })
    expect(stored().shared_hosts).toEqual({ garden: true, newdev: true })
    for (const name of ['garden', 'newdev']) expect(await hostIsShared(name), name).toBe(true)
  })

  it('a machine of the host network taken out by Remove', async () => {
    const net = { hostname: 'devbox.walnut-net.invalid', transport: 'net', endpoint: 'e1' }
    byHand({ devbox: net, newdev: own('newdev') }, { devbox: true })
    ids.names = ['devbox', 'newdev']
    await refreshDaemonTwins()
    expect((await reconcileHosts([], { drop: 'e1' })).removed).toEqual(['devbox'])
    expect(stored().shared_hosts).toEqual({ newdev: true })
  })
})

describe('the switch of a machine turned off', () => {
  it('takes off every mark that reaches it, under whichever name it was written, and what was kept of it', async () => {
    await provenOne()
    byHand({ newdev: own('newdev'), cloudbox: own('cloudbox') }, { devbox: true, cloudbox: true })
    await refreshDaemonTwins()
    await updateConfig({ shared_hosts: { newdev: undefined } as never })
    expect(stored().shared_hosts).toEqual({ cloudbox: true })
    expect(await hostIsShared('newdev')).toBe(false)
    await updateConfig({ shared_hosts: { devbox: true } })
    expect(await hostIsShared('newdev'), 'its names are told apart again').toBe(false)
    expect(await hostIsShared('cloudbox')).toBe(true)
  })
})

describe('a mark is the row that has it, and one press takes one machine off', () => {
  const NAMES = ['devbox', 'newdev', 'cloudbox', 'shed']
  /** Who counts as shared: the primary, the page and the companion say the same of every row there is. */
  async function shared(): Promise<string[]> {
    const rows = NAMES.filter((n) => Object.hasOwn(stored().hosts ?? {}, n))
    const out: string[] = []
    const page = await sharedHostsNow() ?? {}
    for (const name of rows) {
      const here = await hostIsShared(name)
      expect({ name, page: page[name] === true, companion: await onCompanion(name) }).toEqual({ name, page: here, companion: here })
      if (here) out.push(name)
    }
    return out
  }
  const off = (name: string): Promise<void> => updateConfig({ shared_hosts: { [name]: undefined } as never })
  /** Every machine shown as marked: one press takes it off, and nobody else changes. */
  async function pressEach(): Promise<void> {
    const before = fs.readFileSync(CONFIG_FILE, 'utf8')
    const profiles = path.join(WALNUT_HOME, '..', `${path.basename(WALNUT_HOME)}-before`)
    await shared()
    fs.rmSync(profiles, { recursive: true, force: true })
    fs.cpSync(WALNUT_HOME, profiles, { recursive: true })
    const all = await shared()
    expect(all.length).toBeGreaterThan(0)
    for (const name of all) {
      await off(name)
      expect(await shared(), `${name} switched off`).toEqual(all.filter((n) => n !== name))
      await restart()
      expect(await shared(), `${name} switched off, after a restart`).toEqual(all.filter((n) => n !== name))
      fs.rmSync(WALNUT_HOME, { recursive: true, force: true })
      fs.cpSync(profiles, WALNUT_HOME, { recursive: true })
      fs.writeFileSync(CONFIG_FILE, before)
      announceConfigWritten()
    }
    fs.rmSync(profiles, { recursive: true, force: true })
  }

  it('the marked machine moved and another has its old address: only the marked one counts, and a press on the other changes nothing', async () => {
    byHand({ devbox: at('ten.example.test') }, { devbox: true })
    expect(await shared()).toEqual(['devbox'])
    byHand({ devbox: at('eleven.example.test') }, { devbox: true })
    expect(await shared()).toEqual(['devbox'])
    byHand({ devbox: at('eleven.example.test'), newdev: at('ten.example.test') }, { devbox: true })
    expect(await shared()).toEqual(['devbox'])
    await off('newdev')
    expect(stored().shared_hosts).toEqual({ devbox: true })
    expect(await shared()).toEqual(['devbox'])
    await pressEach()
  })

  it('a name once proven one machine with it, another machine since', async () => {
    byHand({ devbox: own('devbox'), newdev: own('newdev') })
    ids.names = ['devbox', 'newdev']
    await refreshDaemonTwins()
    ids.names = []
    byHand({ devbox: own('devbox'), newdev: at('fresh.example.test') }, { devbox: true })
    await refreshDaemonTwins()
    expect(await shared()).toEqual(['devbox'])
    await updateConfig({ shared_hosts: { newdev: true } })
    expect(await shared()).toEqual(['devbox', 'newdev'])
    await pressEach()
  })

  it('two machines behind one address, by port', async () => {
    const rows = { devbox: { hostname: 'gate.example.test', port: 2201 }, newdev: { hostname: 'gate.example.test', port: 2202 } }
    byHand(rows, { devbox: true })
    expect(await shared()).toEqual(['devbox'])
    byHand(rows, { devbox: true, newdev: true })
    await pressEach()
    byHand(rows, { 'gate.example.test': true })
    expect(await shared(), 'marked by the address').toEqual(['devbox', 'newdev'])
    await pressEach()
  })

  it('the marked row is gone and two machines may be it: each is taken off alone', async () => {
    await provenOne()
    byHand({ devbox: at('ten.example.test'), newdev: own('newdev'), cloudbox: own('cloudbox') }, { devbox: true })
    await refreshDaemonTwins()
    expect(await shared()).toEqual(['devbox', 'newdev'])
    ids.names = []
    byHand({ newdev: own('newdev'), cloudbox: at('ten.example.test'), shed: own('shed') }, { devbox: true })
    await refreshDaemonTwins()
    expect(await shared()).toEqual(['newdev', 'cloudbox'])
    await pressEach()
    await off('newdev')
    expect(stored().shared_hosts).toEqual({ cloudbox: true })
    byHand({ newdev: own('newdev') }, { cloudbox: true })
    await refreshDaemonTwins()
    expect(await shared(), 'what was kept no longer leads to it').toEqual([])
  })

  it('the gone row comes back: the mark is its own again', async () => {
    await provenOne()
    ids.names = []
    byHand({ newdev: own('newdev') }, { devbox: true })
    await refreshDaemonTwins()
    expect(await shared()).toEqual(['newdev'])
    byHand({ newdev: own('newdev'), devbox: own('devbox') }, { devbox: true })
    await refreshDaemonTwins()
    expect(await shared()).toEqual(['devbox'])
  })
})

describe('the setting as it counts', () => {
  it('names each machine by its rows, and a mark that names none as it was written', async () => {
    byHand({ devbox: own('devbox'), newdev: own('newdev') })
    expect(await sharedHostsNow()).toBeUndefined()
    byHand({ devbox: own('devbox'), newdev: own('newdev') }, { 'devbox.example.test': true })
    expect(await sharedHostsNow(), 'written by its address').toEqual({ devbox: true })
    byHand({ devbox: own('devbox'), newdev: own('newdev') }, { devbx: true, 'gardener@devbox.example.test': true, __cloudbox__: true })
    expect(await sharedHostsNow()).toEqual({ devbx: true, 'gardener@devbox.example.test': true, __cloudbox__: true })
    byHand({ devbox: own('devbox'), newdev: own('newdev') }, {})
    expect(await sharedHostsNow()).toEqual({})
  })
})
