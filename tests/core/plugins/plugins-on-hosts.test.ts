/**
 * A machine's description names the plugins on it (src/core/plugins/plugins-on-hosts.ts): the
 * leader's lists every plugin whose backend it runs, saying which one needs what it lacks and where
 * that one belongs; a host's lists the plugins whose background jobs run there and those that
 * belong there by what they need; the machine that led before a switch is read from the switch's
 * own record.
 */
import { describe, it, expect, afterEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { formerLeaderHost, pluginLinesFor, type PluginOnHosts } from '../../../src/core/plugins/plugins-on-hosts.js'
import { placePlugin, type PlacementHost } from '../../../src/core/plugins/plugin-placement.js'

const hosts: PlacementHost[] = [
  { host: '__local__', local: true, tags: ['linux', 'cloud', 'always-on'] },
  { host: 'evans-mac', local: false, tags: ['macos', 'ios'] },
  { host: 'olddev', local: false, tags: ['linux'] },
]
const on = (id: string, name: string, requires: string[], jobsOn?: string): PluginOnHosts => ({
  id, name, ...(jobsOn ? { jobsOn } : {}), placement: placePlugin({ id, requires }, jobsOn, hosts, { formerLeader: 'evans-mac' }),
})
const plugins = [on('calendar', 'Calendar', ['macos']), on('mail', 'Mail', []), on('notes-import', 'Notes import', [], 'olddev')]

describe('the plugins in a machine\'s description', () => {
  it('the leader names every plugin it runs, and why one does not belong there', () => {
    const [line] = pluginLinesFor('__local__', plugins)
    expect(line).toBe('Plugins whose backend this server runs here: Calendar (It needs macos, which this machine lacks: it runs on evans-mac, where Walnut ran before the switch); '
      + 'Mail; Notes import (its background jobs run on olddev).')
  })
  it('never says the leader lacks a word it has or has not reported: a choice of another machine is no lack', () => {
    const macLeader: PlacementHost[] = [{ host: '__local__', local: true, tags: ['macos'] }, { host: 'family-mac', local: false, tags: ['macos'] }]
    const chosen: PluginOnHosts = { id: 'calendar', name: 'Calendar', jobsOn: 'family-mac', placement: placePlugin({ id: 'calendar', requires: ['macos'] }, 'family-mac', macLeader) }
    expect(pluginLinesFor('__local__', [chosen])).toEqual(['Plugins whose backend this server runs here: Calendar (its background jobs run on family-mac).'])
    const unread: PluginOnHosts = { id: 'calendar', name: 'Calendar', placement: placePlugin({ id: 'calendar', requires: ['macos'] }, undefined, [{ host: '__local__', local: true, tags: [], unknown: ['system'] }]) }
    expect(pluginLinesFor('__local__', [unread])[0]).not.toContain('lacks')
  })
  it('a host names the plugins whose jobs run there and those that belong there', () => {
    expect(pluginLinesFor('olddev', plugins)).toEqual(['Plugins whose background jobs run here: Notes import.'])
    expect(pluginLinesFor('evans-mac', plugins)).toEqual(['Plugins that belong on this machine by what they need (their backend still runs on the leader): Calendar.'])
    expect(pluginLinesFor('elsewhere', plugins)).toEqual([])
  })
})

describe('the machine that led before the switch', () => {
  const dirs: string[] = []
  afterEach(() => { for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true }) })
  it('is the newest finished machine-facts record\'s old machine; none without one', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'former-leader-'))
    dirs.push(home)
    expect(formerLeaderHost(home)).toBeNull()
    const dir = path.join(home, 'local', 'leader-switch')
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, 'machine-facts-s1.json'), JSON.stringify({ v: 1, oldMachine: 'old-one', done: true }))
    const past = new Date(Date.now() - 60_000)
    fs.utimesSync(path.join(dir, 'machine-facts-s1.json'), past, past)
    fs.writeFileSync(path.join(dir, 'machine-facts-s2.json'), JSON.stringify({ v: 1, oldMachine: 'evans-mac', done: true }))
    fs.writeFileSync(path.join(dir, 'machine-facts-s3.json'), JSON.stringify({ v: 1, oldMachine: 'unfinished' }))
    expect(formerLeaderHost(home)).toBe('evans-mac')
  })
})
