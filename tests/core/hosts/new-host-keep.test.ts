/**
 * A host added now keeps no copy of the notes and runs no Walnut of its own (which would copy the tasks,
 * conversations, inbox and search index) unless its row says so (src/core/hosts/new-host-keep.ts),
 * through every door that makes one: a settings write, the yes on a found host, a machine that joined
 * with a link, a row written by hand. A host that was there before, or one only renamed, keeps what it had.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-new-host-keep'))

import { CONFIG_FILE, WALNUT_HOME } from '../../../src/constants.js'
import { getConfig, updateConfig } from '../../../src/core/config-manager.js'
import { hostKeepFor } from '../../../src/core/host-replica.js'
import { newHostsKeepNoNotes, settleNewHosts, settleNewHostRows, unsaidKeepsNothing } from '../../../src/core/hosts/new-host-keep.js'
import { answerFoundHost } from '../../../src/core/hosts/found-hosts-store.js'
import { hostServerSettingsOf } from '../../../src/core/host-server/index.js'
import { netHostname, reconcileHosts } from '../../../src/core/net/net-rows.js'
import type { NetMember } from '../../../src/core/net/net-mac.js'
import type { Config } from '../../../src/core/types.js'

type Hosts = NonNullable<Config['hosts']>
const rows = async (): Promise<Hosts> => (await getConfig()).hosts ?? {}
const start = async (yaml: string) => { await fsp.mkdir(WALNUT_HOME, { recursive: true }); await fsp.writeFile(CONFIG_FILE, yaml) }

beforeEach(async () => { await fsp.rm(WALNUT_HOME, { recursive: true, force: true }) })

const ON = { new_hosts_keep_no_notes: true }
const SWITCH = 'experimental:\n  new_hosts_keep_no_notes: true\n'

describe('a new host keeps no copy of the notes (the experiment on)', () => {
  it('a settings write adds one: notes off, the rest of its copies as before; the hosts there before are untouched', async () => {
    await start('version: 1\n' + SWITCH + 'hosts:\n  oldbox:\n    hostname: old.example.test\n')
    await updateConfig({ hosts: { oldbox: { hostname: 'old.example.test' }, devbox: { hostname: 'dev.example.test' } } as Hosts })
    const config = await getConfig()
    expect(config.hosts!.devbox!.keep).toEqual({ notes: false })
    expect(config.hosts!.oldbox!.keep).toBeUndefined()
    expect(hostKeepFor(config, 'devbox')).toEqual({ notes: false, notesExclude: [], memory: true, skills: true, attachments: false })
    expect(hostKeepFor(config, 'oldbox').notes).toBe(true)
    // Turned on by hand: it stays on through the next save.
    await updateConfig({ hosts: { ...config.hosts, devbox: { hostname: 'dev.example.test', keep: { notes: true } } } as Hosts })
    expect(hostKeepFor(await getConfig(), 'devbox').notes).toBe(true)
  })

  it('with the experiment off, a new host keeps the notes as before', async () => {
    await fsp.mkdir(WALNUT_HOME, { recursive: true })
    await fsp.writeFile(CONFIG_FILE, 'version: 1\nhosts:\n  lab-mac:\n    hostname: 10.0.0.9\n    discovered: true\n    connect: ask\n    enabled: false\n')
    expect(await answerFoundHost('lab-mac', 'yes')).toMatchObject({ ok: true })
    await updateConfig({ hosts: { ...await rows(), devbox: { hostname: 'dev.example.test' } } as Hosts })
    const h = await rows()
    expect(h['lab-mac']!.keep).toBeUndefined()
    expect(h.devbox!.keep).toBeUndefined()
    expect(hostKeepFor(await getConfig(), 'devbox').notes).toBe(true)
  })

  it('a merged write that adds one does the same, and a row that says notes on is taken at its word', async () => {
    await start('version: 1\n' + SWITCH + '')
    await updateConfig({ hosts: { a: { hostname: 'a.example.test', keep: { memory: false } }, b: { hostname: 'b.example.test', keep: { notes: true } } } as Hosts }, { mergeEntries: true })
    const h = await rows()
    expect(h.a!.keep).toEqual({ memory: false, notes: false })
    expect(h.b!.keep).toEqual({ notes: true })
  })

  it('a renamed host, or a second alias of a machine that was there, is not new: it keeps what that machine keeps', () => {
    const was = { devbox: { hostname: 'dev.example.test', user: 'sam' } }
    const again = { workstation: { hostname: 'DEV.example.test', port: 22, label: 'Workstation' } }
    expect(newHostsKeepNoNotes(again, was, ON)).toBe(again)
    const both = { ...was, ...again }
    expect(newHostsKeepNoNotes(both, was, ON)).toBe(both)
    // Neither its copy nor its choice changes with the second name.
    expect(hostKeepFor({ hosts: both } as unknown as Config, 'devbox').notes).toBe(true)
    const off = { devbox: { ...was.devbox, keep: { notes: false, memory: false } } }
    expect(newHostsKeepNoNotes({ ...off, ...again }, off, ON)).toMatchObject({ workstation: { keep: { notes: false, memory: false } } })
    // Another user or port there is another host.
    expect(newHostsKeepNoNotes({ ...was, b: { hostname: 'dev.example.test', user: 'kim' }, c: { ...was.devbox, port: 2222 } }, was, ON))
      .toMatchObject({ b: { keep: { notes: false } }, c: { keep: { notes: false } } })
  })

  it('the yes on a host found in ~/.ssh/config: a newly connected machine', async () => {
    await start('version: 1\n' + SWITCH + 'hosts:\n  lab-mac:\n    hostname: 10.0.0.9\n    discovered: true\n    connect: ask\n    enabled: false\n  used-pc:\n    hostname: 10.0.0.10\n    discovered: true\n    connect: "yes"\n    enabled: true\n')
    expect(await answerFoundHost('lab-mac', 'yes')).toMatchObject({ ok: true })
    expect(await answerFoundHost('used-pc', 'yes')).toMatchObject({ ok: true })
    const h = await rows()
    expect(h['lab-mac']).toMatchObject({ connect: 'yes', enabled: true, keep: { notes: false }, server: { enabled: false } })
    expect(h['used-pc']!.keep).toBeUndefined()
  })
})

describe('a row that says nothing', () => {
  const runs = (c: Config, name: string) => hostServerSettingsOf(name, c, () => null)?.enabled
  const write = (yaml: string) => fsp.writeFile(CONFIG_FILE, yaml)

  it('written by hand after the experiment came on: keeps nothing at once, then the settle writes it; the hosts from before keep what they had', async () => {
    const old = 'version: 1\n' + SWITCH + 'hosts:\n  oldbox:\n    hostname: old.example.test\n'
    await start(old)
    expect(await settleNewHosts()).toBe(true)
    let config = await getConfig()
    expect(config.hosts_found?.kept_as_before).toEqual(['oldbox'])
    expect([hostKeepFor(config, 'oldbox').notes, runs(config, 'oldbox')]).toEqual([true, true])
    await write(await fsp.readFile(CONFIG_FILE, 'utf-8').then((t) => t.replace('hosts:\n', 'hosts:\n  handmade:\n    hostname: hand.example.test\n')))
    config = await getConfig()
    expect(config.hosts!.handmade!.keep).toBeUndefined()
    expect(hostKeepFor(config, 'handmade')).toEqual({ notes: false, notesExclude: [], memory: true, skills: true, attachments: false })
    expect(runs(config, 'handmade')).toBe(false)
    expect(await settleNewHosts()).toBe(true)
    config = await getConfig()
    expect(config.hosts!.handmade).toMatchObject({ keep: { notes: false }, server: { enabled: false } })
    expect([config.hosts!.oldbox!.keep, config.hosts!.oldbox!.server]).toEqual([undefined, undefined])
    // Settled: nothing more to write.
    expect(await settleNewHosts()).toBe(false)
  })

  it('a daemon that answers with no row at all is given nothing; this machine is no host', async () => {
    const c = { experimental: ON, hosts: {}, hosts_found: { kept_as_before: [] } } as unknown as Config
    expect(hostKeepFor(c, 'pod-gone')).toMatchObject({ notes: false, attachments: false })
    expect(hostKeepFor(c, '__local__').notes).toBe(true)
    expect(hostKeepFor(c, '__cloudbox__').notes).toBe(true)
    expect(hostKeepFor(c, 'companion', { companion: true }).notes).toBe(true)
  })

  it('a machine that joins with a link: no notes, no Walnut of its own', async () => {
    await start('version: 1\n' + SWITCH)
    await settleNewHosts()
    await reconcileHosts([{ id: 'ab'.repeat(32), name: 'newbox', role: 'host' } as NetMember])
    const config = await getConfig()
    expect(config.hosts!.newbox).toMatchObject({ hostname: netHostname('newbox'), keep: { notes: false }, server: { enabled: false } })
    expect([hostKeepFor(config, 'newbox').notes, runs(config, 'newbox')]).toEqual([false, false])
  })

  it('the person turns a new host on: both stay on through a save and a settle', async () => {
    await start('version: 1\n' + SWITCH)
    await settleNewHosts()
    await updateConfig({ hosts: { devbox: { hostname: 'dev.example.test', keep: { notes: true }, server: { enabled: true } } } as Hosts })
    await settleNewHosts()
    const config = await getConfig()
    expect([hostKeepFor(config, 'devbox').notes, runs(config, 'devbox')]).toEqual([true, true])
  })

  it('a host from before under a new name keeps what it had; a new one renamed still keeps nothing', async () => {
    await start('version: 1\n' + SWITCH + 'hosts:\n  oldbox:\n    hostname: old.example.test\n')
    await settleNewHosts()
    await updateConfig({ hosts: { workstation: { hostname: 'old.example.test' }, devbox: { hostname: 'dev.example.test' } } as Hosts })
    await settleNewHosts()
    let config = await getConfig()
    expect([hostKeepFor(config, 'workstation').notes, runs(config, 'workstation')]).toEqual([true, true])
    await updateConfig({ hosts: { workstation: config.hosts!.workstation, labbox: { hostname: 'dev.example.test' } } as Hosts })
    config = await getConfig()
    expect(config.hosts!.labbox).toMatchObject({ keep: { notes: false }, server: { enabled: false } })
  })

  it('the experiment off: the list goes, and a row that says nothing copies as before', async () => {
    const doc: Record<string, unknown> = { experimental: { new_hosts_keep_no_notes: false }, hosts_found: { asking_since: 'x', kept_as_before: ['a'] }, hosts: { b: { hostname: 'b' } } }
    expect(settleNewHostRows(doc, ['b'])).toBe(true)
    expect(doc).toMatchObject({ hosts_found: { asking_since: 'x' }, hosts: { b: { hostname: 'b' } } })
    expect(Object.keys(doc.hosts_found as object)).toEqual(['asking_since'])
    expect(settleNewHostRows(doc, ['b'])).toBe(false)
    expect(unsaidKeepsNothing(doc as unknown as Config, 'b')).toBe(false)
  })
})
