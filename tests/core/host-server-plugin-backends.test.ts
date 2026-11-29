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
