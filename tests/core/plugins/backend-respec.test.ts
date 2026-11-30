/**
 * A host's spec names what the runner places there, also when what it places changes with no config
 * change (review of the Automatic commit, A1). After a switch the new leader has no facts for the
 * machine that led before until a background probe of that host writes them (hosts/fleet.ts
 * probeInBackground, after the host connected): the host's spec was built at connect, with no
 * Calendar; the runner's next read (every minute) places Calendar there by Automatic. Before the fix
 * nothing built that spec again, so the old Mac never ran Calendar and the Linux leader kept it. Now
 * the runner asks for a host's spec again whenever the set it places there changes.
 *
 * The real facts read (core/hosts/capability-reader.ts) on a temp home, the real placement read
 * (readPlacedBackends, which a host's spec takes too, host-server/index.ts), a fake host link. Fake
 * host names only.
 */
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('backend-respec-test'))

import { CONFIG_FILE, WALNUT_HOME } from '../../../src/constants.js'
import { createLeaderBackendRunner } from '../../../src/core/plugins/backend-runner.js'
import { readPlacedBackends, type AutomaticDeps } from '../../../src/core/plugins/backend-places.js'
import { recordProbedFacts } from '../../../src/core/hosts/host-profile.js'
import { getConfig } from '../../../src/core/config-manager.js'
import type { BackendHostView } from '../../../src/core/plugins/backend-placement.js'

const placeable = (id: string) => id === 'calendar'
const needs: AutomaticDeps = { needs: async () => [{ id: 'calendar', requires: ['macos'] }] }
const read = async () => readPlacedBackends(await getConfig(), { placeable, formerLeader: () => 'oldmac', deps: needs })

/** What the host's spec names, built as host-server/index.ts settingsOf builds it: the same read. */
async function specOf(host: string): Promise<string[]> {
  return [...await read()].filter(([, h]) => h === host).map(([id]) => id).sort()
}

function writeHome(): void {
  fs.mkdirSync(path.dirname(CONFIG_FILE), { recursive: true })
  fs.writeFileSync(CONFIG_FILE, ['version: 1', 'user:', '  name: Tester', 'experimental:', '  plugin_backend_on_host: true', 'hosts:', '  oldmac:', '    hostname: oldmac.example.test', ''].join('\n'))
  const facts = path.join(WALNUT_HOME, 'local', 'leader-switch', 'machine-facts-sw-1.json')
  fs.mkdirSync(path.dirname(facts), { recursive: true })
  fs.writeFileSync(facts, JSON.stringify({ done: true, oldMachine: 'm-old', oldHost: 'oldmac', at: '2026-11-29T00:00:00Z' }))
}

afterEach(() => { fs.rmSync(WALNUT_HOME, { recursive: true, force: true }) })

// Automatic places Calendar away from a leader that is no Mac: on a Mac it stays here.
describe.skipIf(process.platform === 'darwin')('the facts of the machine that led before arrive after it connected', () => {
  it('the runner asks for its spec again, the spec names Calendar, that machine runs it and the leader holds it', async () => {
    writeHome()
    const specs = new Map<string, string[]>()
    const views = new Map<string, BackendHostView>()
    const asked: string[] = []
    // The host connects: its spec is built now, before any probe of it.
    specs.set('oldmac', await specOf('oldmac'))
    expect(specs.get('oldmac')).toEqual([])
    const runner = createLeaderBackendRunner({
      placed: read,
      view: (h) => views.get(h),
      settle: async () => {},
      log: () => {},
      respec: async (host) => { asked.push(host); specs.set(host, await specOf(host)) },
    })
    await runner.look()
    expect(runner.heldOn('calendar')).toBeNull()

    // Seconds later the background probe writes its facts: a Mac.
    await recordProbedFacts('oldmac', { os: { platform: 'darwin', release: '25.0.0' }, arch: 'arm64', cpus: 8, memBytes: 16e9, home: '/Users/tester' }, 'm-old')
    // The runner's minute read places Calendar there and asks for that host's spec again.
    expect([...await read()]).toEqual([['calendar', 'oldmac']])
    await runner.look()
    await vi.waitFor(() => expect(specs.get('oldmac')).toEqual(['calendar']))
    expect(asked).toEqual(['oldmac'])
    // Until that machine says it runs it, the leader keeps it.
    expect(runner.heldOn('calendar')).toBeNull()

    // That machine runs what its spec names and says so: the leader holds Calendar for it.
    views.set('oldmac', { phase: 'running', program: 'replica', lastReportAt: Date.now(), server: { pluginBackends: Object.fromEntries(specs.get('oldmac')!.map((id) => [id, { state: 'live', loadedAt: '2026-11-29T00:00:01Z' }])) } })
    await runner.look()
    expect(runner.heldOn('calendar')).toBe('oldmac')

    // A look that changes nothing asks for nothing; the placement gone (the experiment off) asks once more.
    await runner.look()
    expect(asked).toEqual(['oldmac'])
    fs.writeFileSync(CONFIG_FILE, ['version: 1', 'user:', '  name: Tester', 'hosts:', '  oldmac:', '    hostname: oldmac.example.test', ''].join('\n'))
    await runner.look()
    await vi.waitFor(() => expect(specs.get('oldmac')).toEqual([]))
    expect(asked).toEqual(['oldmac', 'oldmac'])
  })

  it('a spec that could not be sent is asked for again at the next look, and only then', async () => {
    writeHome()
    await recordProbedFacts('oldmac', { os: { platform: 'darwin', release: '25.0.0' }, arch: 'arm64', cpus: 8, memBytes: 16e9, home: '/Users/tester' }, 'm-old')
    const asked: string[] = []
    let fail = true
    const warned: string[] = []
    const runner = createLeaderBackendRunner({
      placed: read, view: () => undefined, settle: async () => {},
      log: (level, msg) => { if (level === 'warn') warned.push(msg) },
      respec: async (host) => { asked.push(host); if (fail) throw new Error('the host link dropped') },
    })
    await runner.look()
    await vi.waitFor(() => expect(warned).toContain('plugin backend: the host\'s spec was not sent again; the next look tries again'))
    fail = false
    await runner.look()
    await vi.waitFor(() => expect(asked).toEqual(['oldmac', 'oldmac']))
    await runner.look()
    expect(asked).toEqual(['oldmac', 'oldmac'])
  })
})
