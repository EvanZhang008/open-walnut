/**
 * A host replica's spec when the leader places plugin backends there (experiment
 * plugin_backend_on_host; host-server/manager.ts specOf, replica-run.ts withPluginBackends): with
 * nothing placed it is the bytes it was before, and with plugins placed the capability is merged
 * into WALNUT_CAPABILITIES (never overwriting host-local-calls) and the sorted id list rides the
 * live settings, the same bytes for the same choice at every configure. Fake host only.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHostServerManager, type HostServerSettings, type ManagerDeps } from '../../src/core/host-server/manager.js'
import { withCapability, withPluginBackends } from '../../src/core/host-server/replica-run.js'
import type { HostFileSource } from '../../src/core/host-server/host-file.js'
import { fakeHost, type FakeHost } from './../helpers/host-server-fake-host.js'

let dir = ''
let settings: HostServerSettings

function files(): HostFileSource {
  return {
    buildId: async () => ({ id: '0.6.7-abc1234', version: '0.6.7', commit: 'abc1234' }),
    file: async (target) => ({ id: '0.6.7-abc1234', version: '0.6.7', commit: 'abc1234', target, gz: Buffer.alloc(16), sha256: 'c'.repeat(64), gzSha256: 'd'.repeat(64) }),
  }
}

function deps(): ManagerDeps {
  return {
    settingsOf: async () => settings,
    label: async () => 'Old Mac',
    walnutId: async () => 'wmac01',
    home: '/Users/me/.open-walnut',
    holdTunnelPort: async () => 5555,
    releaseTunnelPort: async () => {},
    hostFile: files(),
    stateFile: path.join(dir, 'host-servers.json'),
    now: Date.now,
    installPollMs: 1,
    pollMs: 60_000,
    servingSince: 0,
  }
}

function replicaHost(o: { gateway?: boolean; replica?: boolean } = {}): FakeHost {
  const host = fakeHost({ followerPort: () => 1 })
  if (o.replica !== false) host.caps.add('replica-host-v1')
  if (o.gateway !== false) host.caps.add('follower-gateway-v1')
  return host
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hs-plugin-backends-'))
  settings = { enabled: true, expose: { enabled: false, provider: null, options: {} } }
})

afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }) })

describe('the replica spec and placed plugin backends', () => {
  it('with nothing placed (the experiment off, or no choice) the spec is byte for byte what it was', async () => {
    const m = createHostServerManager(deps())
    const host = replicaHost()
    await m.connected(host)
    const before = JSON.stringify(host.specs[0])
    expect(host.specs[0]!.env.WALNUT_CAPABILITIES).toBe('host-local-calls')
    expect('pluginBackends' in host.specs[0]!.settings).toBe(false)
    // An empty list is no placement.
    settings = { ...settings, pluginBackends: [] }
    await m.reconcile('devbox')
    expect(host.specs).toHaveLength(2)
    expect(JSON.stringify(host.specs[1])).toBe(before)
  })

  it('placed plugins: the capability merged beside host-local-calls in the env, the ids in the live settings, the fallback untouched', async () => {
    settings = { ...settings, pluginBackends: ['calendar', 'jira'] }
    const m = createHostServerManager(deps())
    const host = replicaHost()
    await m.connected(host)
    const spec = host.specs[0]!
    expect(spec.args).toEqual(['web', '--replica'])
    expect(spec.env.WALNUT_CAPABILITIES).toBe('host-local-calls,plugin-backends')
    expect(spec.settings.pluginBackends).toEqual(['calendar', 'jira'])
    // The daemon's fallback is the plain host server: it loads no plugin.
    expect(spec.fallback.env.WALNUT_CAPABILITIES).toBeUndefined()
    // The same choice is the same bytes at every configure: no needless restart of the replica.
    await m.reconcile('devbox')
    expect(JSON.stringify(host.specs[1])).toBe(JSON.stringify(spec))
  })

  it('the replica restarts once when the first plugin is placed and once when the last goes, never when the list changes (eefc72b2)', async () => {
    // What a change restarts: the fields host-server-core.ts runKey compares (the settings are not one).
    const runKey = (sp: (typeof host.specs)[number]) => JSON.stringify([sp.walnutId, sp.command, sp.args, sp.cwd, sp.env, sp.log, sp.port, sp.fallback ?? null])
    expect(fs.readFileSync(path.join(__dirname, '../../src/providers/host-server-core.ts'), 'utf8'))
      .toContain('return JSON.stringify([s.walnutId, s.command, s.args, s.cwd, s.env, s.log, s.port, s.fallback ?? null])')
    const m = createHostServerManager(deps())
    const host = replicaHost()
    await m.connected(host)
    for (const list of [['jira'], ['calendar', 'jira'], ['calendar'], []]) {
      settings = { ...settings, pluginBackends: list }
      await m.reconcile('devbox')
    }
    const keys = host.specs.map(runKey)
    // none -> jira: one restart; jira -> calendar,jira -> calendar: live; calendar -> none: one restart.
    expect([keys[0] === keys[1], keys[1] === keys[2], keys[2] === keys[3], keys[3] === keys[4]]).toEqual([false, true, true, false])
    expect(keys[4]).toBe(keys[0])
    expect(host.specs.map((sp) => sp.settings.pluginBackends ?? null)).toEqual([null, ['jira'], ['calendar', 'jira'], ['calendar'], null])
  })

  it('a host whose daemon cannot hand calls over gets the capability alone; a plain host server gets nothing', async () => {
    settings = { ...settings, pluginBackends: ['jira'] }
    const m = createHostServerManager(deps())
    const host = replicaHost({ gateway: false })
    await m.connected(host)
    expect(host.specs[0]!.env.WALNUT_CAPABILITIES).toBe('plugin-backends')
    const plain = createHostServerManager({ ...deps(), stateFile: path.join(dir, 'plain.json') })
    const old = replicaHost({ replica: false })
    await plain.connected(old)
    expect(old.specs[0]!.args).toEqual(['host-server'])
    expect(old.specs[0]!.env.WALNUT_CAPABILITIES).toBeUndefined()
    expect('pluginBackends' in old.specs[0]!.settings).toBe(false)
  })

  it('own placements (a machine that never led): a separate list, the capability merged, absent when empty, restart only at first and last', async () => {
    const m = createHostServerManager(deps())
    const host = replicaHost()
    await m.connected(host)
    const runKey = (sp: (typeof host.specs)[number]) => JSON.stringify([sp.walnutId, sp.command, sp.args, sp.cwd, sp.env, sp.log, sp.port, sp.fallback ?? null])
    for (const own of [['calendar'], ['calendar', 'mail'], []]) {
      settings = { ...settings, pluginBackendsOwn: own }
      await m.reconcile('devbox')
    }
    expect(host.specs.map((sp) => sp.settings.pluginBackendsOwn ?? null)).toEqual([null, ['calendar'], ['calendar', 'mail'], null])
    // Own only: the home list is absent, and the capability is there.
    expect('pluginBackends' in host.specs[1]!.settings).toBe(false)
    expect(host.specs[1]!.env.WALNUT_CAPABILITIES).toBe('host-local-calls,plugin-backends')
    const keys = host.specs.map(runKey)
    expect([keys[0] === keys[1], keys[1] === keys[2], keys[2] === keys[3]]).toEqual([false, true, false])
    // Empty again: the bytes of before any placement.
    expect(JSON.stringify(host.specs[3])).toBe(JSON.stringify(host.specs[0]))
  })

  it('both lists ride one spec; a host whose daemon cannot hand calls over names neither', async () => {
    settings = { ...settings, pluginBackends: ['calendar'], pluginBackendsOwn: ['mail'] }
    const m = createHostServerManager(deps())
    const host = replicaHost()
    await m.connected(host)
    expect(host.specs[0]!.settings.pluginBackends).toEqual(['calendar'])
    expect(host.specs[0]!.settings.pluginBackendsOwn).toEqual(['mail'])
    const plain = createHostServerManager({ ...deps(), stateFile: path.join(dir, 'plain-own.json') })
    const old = replicaHost({ replica: false })
    await plain.connected(old)
    expect('pluginBackendsOwn' in old.specs[0]!.settings).toBe(false)
    expect('pluginBackends' in old.specs[0]!.settings).toBe(false)
  })

  // What a handover counts a drop as delivered by (plugins/backend-handover-gate.ts delivered): only a configure the daemon
  // answered, never a reconcile that resolved without one (a host not connected waits for its connect).
  it('what the daemon took: both lists after a configure it answered, unchanged by a reconcile while the host is away', async () => {
    let clock = 1_000
    settings = { ...settings, pluginBackends: ['calendar'], pluginBackendsOwn: ['mail'] }
    // Reading the settings takes a moment: the spec's content is as of when the read began.
    const m = createHostServerManager({ ...deps(), now: () => clock, settingsOf: async () => { const at = settings; clock += 1; return at } })
    expect(m.backendsTaken('devbox')).toBeNull()
    const host = replicaHost()
    await m.connected(host)
    expect(m.backendsTaken('devbox')).toEqual({ at: 1_001, asOf: 1_000, named: ['calendar', 'mail'] })
    // Away: the reconcile resolves, nothing reaches the host, and the record still names what the daemon holds.
    host.connected = false
    m.disconnected('devbox')
    settings = { ...settings, pluginBackends: [], pluginBackendsOwn: [] }
    clock = 2_000
    await m.reconcile('devbox', { soft: true })
    expect(m.backendsTaken('devbox')).toEqual({ at: 1_001, asOf: 1_000, named: ['calendar', 'mail'] })
    // Back: its configure carries the spec with neither.
    host.connected = true
    clock = 3_000
    await m.connected(host)
    expect(m.backendsTaken('devbox')).toEqual({ at: 3_001, asOf: 3_000, named: [] })
    // Turned off: the daemon answers the stop, and holds no spec at all.
    settings = { ...settings, pluginBackends: ['calendar'], enabled: false }
    clock = 4_000
    await m.reconcile('devbox')
    expect(m.backendsTaken('devbox')).toMatchObject({ named: [] })
    expect(m.backendsTaken('devbox')!.at).toBeGreaterThanOrEqual(4_000)
  })

  // Each list is named by what the program is, not by whether the merge happened to return a new object:
  // a replica names both whenever it has them, any other program names none, and neither list is ever dropped by the other.
  it('a list is named whenever the program is the replica and has it, whatever the other list holds; any other program names none', async () => {
    for (const lists of [{ pluginBackends: ['calendar'] }, { pluginBackendsOwn: ['mail'] }, { pluginBackends: ['calendar'], pluginBackendsOwn: ['mail'] }]) {
      settings = { ...settings, pluginBackends: undefined, pluginBackendsOwn: undefined, ...lists }
      const m = createHostServerManager({ ...deps(), stateFile: path.join(dir, `lists-${Object.keys(lists).join('-')}.json`) })
      const host = replicaHost()
      await m.connected(host)
      expect(host.specs[0]!.settings.pluginBackends).toEqual((lists as { pluginBackends?: string[] }).pluginBackends)
      expect(host.specs[0]!.settings.pluginBackendsOwn).toEqual((lists as { pluginBackendsOwn?: string[] }).pluginBackendsOwn)
    }
  })

  it('the leader asks for the installed plugins a machine holds only of a replica, and a spec without the ask is the bytes it was', async () => {
    settings = { ...settings, reportInstalledPlugins: true }
    const m = createHostServerManager(deps())
    const host = replicaHost()
    await m.connected(host)
    expect(host.specs[0]!.settings.reportInstalledPlugins).toBe(true)
    // No list named: it is a live setting, and the program (its env, its restart key) is untouched.
    expect('pluginBackends' in host.specs[0]!.settings).toBe(false)
    expect(host.specs[0]!.env.WALNUT_CAPABILITIES).toBe('host-local-calls')
    // A plain host server never runs a plugin: it is not asked.
    const plain = createHostServerManager({ ...deps(), stateFile: path.join(dir, 'plain-ask.json') })
    const old = replicaHost({ replica: false })
    await plain.connected(old)
    expect('reportInstalledPlugins' in old.specs[0]!.settings).toBe(false)
    // Withdrawn with the experiment: the setting is gone again, restarting nothing.
    settings = { ...settings, reportInstalledPlugins: undefined }
    await m.reconcile('devbox')
    expect('reportInstalledPlugins' in host.specs[host.specs.length - 1]!.settings).toBe(false)
  })

  it('plugins whose handover never overlaps ride the live settings too (a leader with no leader switch names every placed plugin), and only where plugins are placed', async () => {
    const m = createHostServerManager(deps())
    const host = replicaHost()
    settings = { ...settings, pluginBackends: ['calendar', 'mail'], pluginBackendsLeased: ['calendar', 'mail'] }
    await m.connected(host)
    expect(host.specs[0]!.settings).toMatchObject({ pluginBackends: ['calendar', 'mail'], pluginBackendsLeased: ['calendar', 'mail'] })
    // A leader under the permit names none: the field is absent, the spec is the bytes it was.
    const { pluginBackendsLeased: _drop, ...rest } = settings
    settings = rest
    await m.reconcile('devbox')
    expect('pluginBackendsLeased' in host.specs[host.specs.length - 1]!.settings).toBe(false)
  })

  it('the merge keeps every name, sorts and deduplicates, and leaves a program with nothing placed as the same object', () => {
    expect(withCapability({ A: '1', WALNUT_CAPABILITIES: 'host-local-calls' }, 'plugin-backends')).toEqual({ A: '1', WALNUT_CAPABILITIES: 'host-local-calls,plugin-backends' })
    expect(withCapability({ WALNUT_CAPABILITIES: 'plugin-backends, host-local-calls' }, 'plugin-backends').WALNUT_CAPABILITIES).toBe('host-local-calls,plugin-backends')
    expect(withCapability({}, 'plugin-backends').WALNUT_CAPABILITIES).toBe('plugin-backends')
    const p = { args: ['web', '--replica'], env: { X: '1' } }
    expect(withPluginBackends(p, [])).toBe(p)
    const plainProgram = { args: ['host-server'], env: { X: '1' } }
    expect(withPluginBackends(plainProgram, ['jira'])).toBe(plainProgram)
    expect(withPluginBackends(p, ['jira']).env).toEqual({ X: '1', WALNUT_CAPABILITIES: 'plugin-backends' })
    expect(p.env).toEqual({ X: '1' })
  })
})
