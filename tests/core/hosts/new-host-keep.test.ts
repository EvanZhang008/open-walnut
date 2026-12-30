/**
 * A host added now keeps no copy of the notes unless its row says so (src/core/hosts/new-host-keep.ts),
 * through every door that makes one: a settings write, the yes on a found host, a machine that joined
 * with a link. A host that was there before, or one only renamed, keeps what it had.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-new-host-keep'))

import { CONFIG_FILE, WALNUT_HOME } from '../../../src/constants.js'
import { getConfig, updateConfig } from '../../../src/core/config-manager.js'
import { hostKeepFor } from '../../../src/core/host-replica.js'
import { newHostsKeepNoNotes } from '../../../src/core/hosts/new-host-keep.js'
import { answerFoundHost } from '../../../src/core/hosts/found-hosts-store.js'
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
