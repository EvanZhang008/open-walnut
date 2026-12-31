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
import { checksHostOf } from '../../../src/core/pods/checks.js'
import { newHostUnsaid, newHostsKeepNoNotes, settleNewHosts, settleNewHostRows } from '../../../src/core/hosts/new-host-keep.js'
import { answerFoundHost } from '../../../src/core/hosts/found-hosts-store.js'
import { __setDaemonTwinsForTest } from '../../../src/core/hosts/daemon-twins.js'
import { hostServerSettingsOf } from '../../../src/core/host-server/index.js'
import { netHostname, reconcileHosts } from '../../../src/core/net/net-rows.js'
import { adoptionRoute } from '../../../src/core/net/net-adopt.js'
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
    expect(h['lab-mac']).toMatchObject({ connect: 'yes', enabled: true, keep: { notes: false } })
    expect(h['used-pc']!.keep).toBeUndefined()
  })
})

describe('a row that says nothing', () => {
  const runs = (c: Config, name: string) => hostServerSettingsOf(name, c, () => null)?.enabled
  /** [the notes go there, a Walnut that copies the rest runs there] */
  const gets = (c: Config, name: string) => [hostKeepFor(c, name).notes, runs(c, name)]
  const OLD = 'version: 1\n' + SWITCH + 'hosts:\n  oldbox:\n    hostname: old.example.test\n'
  const edit = async (from: string, to: string) => fsp.writeFile(CONFIG_FILE, (await fsp.readFile(CONFIG_FILE, 'utf-8')).replace(from, to))
  const settled = async (yaml: string) => { await start(yaml); await settleNewHosts() }

  it('written by hand after the experiment came on: gets nothing at once, then the settle writes the notes choice; the host from before keeps what it had', async () => {
    await settled(OLD)
    let config = await getConfig()
    expect(config.hosts_found?.kept_as_before).toEqual([{ hostname: 'old.example.test' }])
    expect(gets(config, 'oldbox')).toEqual([true, true])
    await edit('hosts:\n', 'hosts:\n  handmade:\n    hostname: hand.example.test\n')
    config = await getConfig()
    expect(config.hosts!.handmade!.keep).toBeUndefined()
    expect(hostKeepFor(config, 'handmade')).toEqual({ notes: false, notesExclude: [], memory: true, skills: true, attachments: false })
    expect(gets(config, 'handmade')).toEqual([false, false])
    expect(await settleNewHosts()).toBe(true)
    config = await getConfig()
    expect(config.hosts!.handmade!.keep).toEqual({ notes: false })
    // The Walnut switch stays the person's own word: read as off, never written.
    expect([config.hosts!.handmade!.server, config.hosts!.oldbox!.keep, config.hosts!.oldbox!.server]).toEqual([undefined, undefined, undefined])
    expect(gets(config, 'oldbox')).toEqual([true, true])
    // Settled: nothing more to write.
    expect(await settleNewHosts()).toBe(false)
  })

  it('notes written as no, or left empty, are off on a new machine', () => {
    const c = { experimental: ON, hosts_found: { kept_as_before: [] }, hosts: { a: { hostname: 'a', keep: { notes: 'no' } }, b: { hostname: 'b', keep: { notes: null } } } } as unknown as Config
    expect([hostKeepFor(c, 'a').notes, hostKeepFor(c, 'b').notes]).toEqual([false, false])
  })

  it('a daemon that answers with no row at all is given nothing; this machine and the companion are no hosts', () => {
    const c = { experimental: ON, hosts: {}, hosts_found: { kept_as_before: [] } } as unknown as Config
    expect(hostKeepFor(c, 'pod-gone')).toMatchObject({ notes: false, attachments: false })
    expect(hostKeepFor(c, '__local__').notes).toBe(true)
    expect(hostKeepFor(c, '__cloudbox__').notes).toBe(true)
    expect(hostKeepFor(c, 'companion', { companion: true }).notes).toBe(true)
  })

  it('a machine that joins with a link: no notes, no Walnut of its own', async () => {
    await settled('version: 1\n' + SWITCH)
    await reconcileHosts([{ id: 'ab'.repeat(32), name: 'newbox', role: 'host' } as NetMember])
    const config = await getConfig()
    expect(config.hosts!.newbox).toMatchObject({ hostname: netHostname('newbox'), keep: { notes: false } })
    expect(gets(config, 'newbox')).toEqual([false, false])
  })

  it('the machine of the pods\' trigger checks is marked as it joins and gets nothing of the user\'s, and no machine that was there is made one', async () => {
    await start('version: 1\npods:\n  checks_host: checks-box\n')
    await reconcileHosts([{ id: 'cd'.repeat(32), name: 'checks-box', role: 'host' } as NetMember])
    const config = await getConfig()
    expect(config.hosts!['checks-box']).toMatchObject({ pod: { backend: 'checks', controller: true }, server: { enabled: false }, keep: { notes: false, memory: false, attachments: false } })
    expect(checksHostOf(config)).toBe('checks-box')
    await start('version: 1\npods:\n  checks_host: devbox\nhosts:\n  devbox:\n    hostname: dev.example.test\n')
    expect(checksHostOf(await getConfig())).toBeUndefined()
  })

  it('another machine under a known name is new: the name of a removed host, a row pointed elsewhere, a found host that never had its yes', async () => {
    await settled(OLD)
    await edit('old.example.test', 'replacement.example.test')
    expect(gets(await getConfig(), 'oldbox')).toEqual([false, false])
    const doc: Record<string, unknown> = { experimental: ON }
    settleNewHostRows(doc, { gpu: { hostname: 'gpu.example.test', discovered: true, connect: 'ask' }, used: { hostname: 'used.example.test', discovered: true, connect: 'yes', connect_by: 'walnut' } })
    expect(doc.hosts_found).toEqual({ kept_as_before: [{ hostname: 'used.example.test' }] })
  })

  it('the person turns a new host on: both stay on through a save, a settle and a rename', async () => {
    await settled('version: 1\n' + SWITCH)
    await updateConfig({ hosts: { devbox: { hostname: 'dev.example.test', keep: { notes: true }, server: { enabled: true } } } as Hosts })
    await settleNewHosts()
    expect(gets(await getConfig(), 'devbox')).toEqual([true, true])
    await updateConfig({ hosts: { lab: { hostname: 'dev.example.test', keep: { notes: true } } } as Hosts })
    await settleNewHosts()
    expect(gets(await getConfig(), 'lab')).toEqual([true, true])
    // A second name by hand, first by the alphabet, does not stand against it.
    await edit('hosts:\n', 'hosts:\n  abox:\n    hostname: dev.example.test\n')
    const config = await getConfig()
    expect([gets(config, 'abox'), gets(config, 'lab')]).toEqual([[true, true], [true, true]])
  })

  it('a host from before keeps what it had under a new name or a second one, in Settings or by hand; a new one renamed still gets nothing', async () => {
    await settled(OLD)
    await updateConfig({ hosts: { workstation: { hostname: 'old.example.test' }, devbox: { hostname: 'dev.example.test' } } as Hosts })
    await settleNewHosts()
    expect(gets(await getConfig(), 'workstation')).toEqual([true, true])
    await updateConfig({ hosts: { workstation: { hostname: 'old.example.test' }, labbox: { hostname: 'dev.example.test' } } as Hosts })
    expect(gets(await getConfig(), 'labbox')).toEqual([false, false])
    await edit('workstation:', 'renamed:')
    await edit('hosts:\n', 'hosts:\n  abox:\n    hostname: old.example.test\n')
    await settleNewHosts()
    const config = await getConfig()
    expect([gets(config, 'renamed'), gets(config, 'abox')]).toEqual([[true, true], [true, true]])
  })

  it('a host from before that also joins with a link keeps its Walnut under the joined name', () => {
    const hosts = { box: { hostname: 'dev.example.test', discovered: true, connect: 'yes' }, joined: { hostname: 'joined.walnut-net.invalid', transport: 'net', endpoint: 'ee', label: 'Joined', enabled: true } }
    __setDaemonTwinsForTest([{ aliases: ['box', 'joined'], rows: hosts }])
    try {
      const c = { experimental: ON, hosts, hosts_found: { kept_as_before: [{ hostname: 'dev.example.test' }] } } as unknown as Config
      expect([runs(c, 'joined'), runs(c, 'box')]).toEqual([true, true])
    } finally { __setDaemonTwinsForTest(null) }
  })

  it('a second name that says off, one nobody chose included, never stands against a host from before', () => {
    const hosts = { box: { hostname: 'dev.example.test', label: 'Box' }, joined: { hostname: 'joined.walnut-net.invalid', transport: 'net', endpoint: 'ee', keep: { notes: false }, server: { enabled: false } } }
    __setDaemonTwinsForTest([{ aliases: ['box', 'joined'], rows: hosts }])
    try {
      const doc: Record<string, unknown> = { experimental: ON, hosts, hosts_found: { kept_as_before: [{ hostname: 'dev.example.test' }] } }
      expect(gets(doc as unknown as Config, 'box')).toEqual([true, true])
      // Nor is that off written on its own row.
      expect(settleNewHostRows(doc, hosts)).toBe(false)
    } finally { __setDaemonTwinsForTest(null) }
  })

  it('a found host from before whose address ~/.ssh/config moved is judged by the address in use', () => {
    const stored = { lab: { hostname: '10.0.0.9', discovered: true, connect: 'yes' } }
    const read = { lab: { ...stored.lab, hostname: '10.0.0.10' } }
    const doc: Record<string, unknown> = { experimental: ON, hosts: stored }
    expect(settleNewHostRows(doc, read)).toBe(true)
    expect(settleNewHostRows(doc, read)).toBe(false)
    expect(doc.hosts).toBe(stored)
  })

  it('a host from before that Walnut moves to the host network itself is still that host', async () => {
    const endpoint = 'cd'.repeat(32)
    await settled('version: 1\n' + SWITCH + `hosts:\n  oldbox:\n    hostname: old.example.test\n  oldbox-net:\n    hostname: ${netHostname('oldbox-net')}\n    transport: net\n    endpoint: ${endpoint}\n`)
    // Only the ssh row was there before: the joined one goes from the list.
    await updateConfig({ hosts_found: { kept_as_before: [{ hostname: 'old.example.test' }] } } as Partial<Config>)
    await reconcileHosts([{ id: endpoint, name: 'oldbox', role: 'host' } as NetMember], { adopt: [{ host: 'oldbox', joined: 'oldbox-net', endpoint, hostname: 'old.example.test', route: adoptionRoute({ hostname: 'old.example.test' }) }] })
    await settleNewHosts()
    const config = await getConfig()
    expect(config.hosts!.oldbox).toMatchObject({ transport: 'net', endpoint })
    expect(gets(config, 'oldbox')).toEqual([true, true])
  })

  it('the tunnel never lands on a new machine by itself, so it never turns Walnut on there; one the person turned on, or picked, carries it', () => {
    const def = { id: 'acme', title: 'Acme', alwaysOnHostPattern: '^always-on-' } as never
    const at = (row: object, run_on?: string) => {
      const c = { experimental: ON, hosts_found: { kept_as_before: [] }, expose: { enabled: true, provider: 'acme', ...(run_on ? { run_on } : {}) }, hosts: { fresh: { hostname: 'always-on-fresh.example.test', ...row } } } as unknown as Config
      return hostServerSettingsOf('fresh', c, () => def)?.enabled
    }
    expect([at({}), at({ server: { enabled: true } }), at({}, 'fresh')]).toEqual([false, true, true])
    const before = { experimental: ON, hosts_found: { kept_as_before: [{ hostname: 'always-on-fresh.example.test' }] }, expose: { enabled: true, provider: 'acme' }, hosts: { fresh: { hostname: 'always-on-fresh.example.test' } } } as unknown as Config
    expect(hostServerSettingsOf('fresh', before, () => def)).toMatchObject({ enabled: true, carriesTunnel: true })
  })

  it('the experiment off: the list goes, and a row that says nothing copies as before', () => {
    const doc: Record<string, unknown> = { experimental: { new_hosts_keep_no_notes: false }, hosts_found: { asking_since: 'x', kept_as_before: [{ hostname: 'a' }] }, hosts: { b: { hostname: 'b' } } }
    expect(settleNewHostRows(doc, {})).toBe(true)
    expect(doc).toEqual({ experimental: { new_hosts_keep_no_notes: false }, hosts_found: { asking_since: 'x' }, hosts: { b: { hostname: 'b' } } })
    expect(settleNewHostRows(doc, {})).toBe(false)
    expect(newHostUnsaid(doc as unknown as Config, 'b', 'notes')).toBeUndefined()
  })
})
