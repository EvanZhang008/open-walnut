/**
 * A plugin backend that signs in on this machine alone (capability plugin-backends, the experiment
 * plugin_backend_on_host): any machine but the one that led before. No handed-over home is read and
 * nothing is seeded, so the plugin finds only this server's own credentials, which start empty; its
 * settings are the leader's, without a credential key; the report says it signs in here, and says
 * what the last apply named, so the leader can tell a stop (src/replica/plugin-backends.ts).
 * Fake plugins and a fake data dir only.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { startHostPluginBackends, type HostPluginBackendsDeps, type PluginLoadRequest } from '../../src/replica/plugin-backends.js'

const LOADED = expect.any(String)
let root = ''
let own: unknown
let named: unknown
let settings: unknown
let loads: PluginLoadRequest[]
let active: string[]
let seeds: string[]

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'plugin-backends-own-'))
  own = undefined; named = undefined; settings = undefined; loads = []; active = []; seeds = []
})
afterEach(() => { fs.rmSync(root, { recursive: true, force: true }) })

function runner(over: Partial<HostPluginBackendsDeps> = {}) {
  return startHostPluginBackends({
    walnutId: 'wmac01',
    named: () => named,
    ownNamed: () => own,
    settings: () => settings,
    credentialKeys: (id) => (id === 'jira' ? ['auth.token'] : []),
    load: async (r) => { loads.push(r); active = [...r.only] },
    unload: async () => { active = [] },
    records: () => active.map((id) => ({ id, state: 'active' })),
    seed: (id, s) => { if (s) seeds.push(id) },
    wroteSecret: async () => { throw new Error('a plugin that signs in here has no older copy to compare with') },
    findHome: async () => { throw new Error('no handed-over home is read for a plugin that signs in here') },
    builtin: async (id) => id !== 'acme-relay',
    ownHome: () => root,
    log: () => {},
    tickMs: 3_600_000,
    ...over,
  })
}

describe('a plugin that signs in on this machine alone', () => {
  it('loads with the leader\'s settings only, reads no home, seeds nothing, and reports that it signs in here', async () => {
    settings = { calendar: { enabled: true, shown: ['work'] } }
    const r = runner()
    own = ['calendar']
    await r.look()
    expect(loads).toHaveLength(1)
    expect([...loads[0]!.only]).toEqual(['calendar'])
    expect(loads[0]!.configs).toEqual({ calendar: { shown: ['work'] } })
    expect(seeds).toEqual([])
    expect(r.report()).toEqual({ calendar: { state: 'live', own: true, loadedAt: LOADED } })
    expect(r.runs('calendar')).toBe(true)
    expect(r.applied()).toEqual(['calendar'])
    // Nothing named, or the leader sends none (an older one): the same list loads nothing again.
    await r.look()
    expect(loads).toHaveLength(1)
    await r.stop()
  })

  it('a credential key in the settings is never taken from the leader\'s copy, and a settings change reaches it live', async () => {
    settings = { jira: { base_url: 'https://tracker.example.test', auth: { type: 'pat', token: 'never-from-the-leader' } } }
    const applied: Array<[string, Record<string, unknown>]> = []
    const r = runner({ applySettings: (id, c) => { applied.push([id, c]) } })
    own = ['jira']
    await r.look()
    expect(loads[0]!.configs.jira).toEqual({ base_url: 'https://tracker.example.test', auth: { type: 'pat' } })
    settings = { jira: { base_url: 'https://tracker.example.test', project: 'ACME' } }
    await r.look()
    expect(applied).toEqual([['jira', { base_url: 'https://tracker.example.test', project: 'ACME' }]])
    expect(loads).toHaveLength(1)
    await r.stop()
  })

  // Review 2026-11-30, finding 12: the leader's row asks for "Sign in on H" only until a sign-in was made there.
  it('reports signedIn once the plugin wrote a credential of its own here, never wroteSecret (no older copy exists)', async () => {
    let wrote = false
    settings = { calendar: { enabled: true } }
    const r = runner({ wroteSecret: async () => wrote })
    own = ['calendar']
    await r.look()
    expect(r.report()).toEqual({ calendar: { state: 'live', own: true, loadedAt: LOADED } })
    wrote = true
    await r.look()
    expect(r.report()).toEqual({ calendar: { state: 'live', own: true, signedIn: true, loadedAt: LOADED } })
    await r.stop()
  })

  it('a plugin the person installed runs from this server\'s own plugins folder, or says its code is not here', async () => {
    const r = runner()
    own = ['acme-relay']
    await r.look()
    expect(loads).toEqual([])
    // Blocked: it will not load by itself, so the leader runs it itself after that machine confirms it stopped.
    expect(r.report()).toEqual({ 'acme-relay': { state: 'not-loaded', why: 'its code is not installed on this machine', blocked: true, own: true } })
    fs.mkdirSync(path.join(root, 'plugins', 'acme-relay'), { recursive: true })
    fs.writeFileSync(path.join(root, 'plugins', 'acme-relay', 'manifest.json'), '{}')
    // A change of the list loads again: the same one with the code there does not, so name it differently first.
    own = []
    await r.look()
    own = ['acme-relay']
    await r.look()
    expect(loads).toHaveLength(1)
    expect([...loads[0]!.dirs!]).toEqual([['acme-relay', path.join(root, 'plugins', 'acme-relay')]])
    expect(r.report()!['acme-relay']).toEqual({ state: 'live', own: true, loadedAt: LOADED })
    await r.stop()
  })

  it('the applied list is what the last apply named, empty once the plugin is dropped, and null before the first apply', async () => {
    const r = runner()
    expect(r.applied()).toBeNull()
    own = ['calendar']
    await r.look()
    expect(r.applied()).toEqual(['calendar'])
    own = []
    await r.look()
    expect(r.applied()).toEqual([])
    expect(r.report()).toBeNull()
    expect(active).toEqual([])
    await r.stop()
  })

  it('a plugin named in both lists signs in on this machine alone: its home is never read for it', async () => {
    const findHome = vi.fn(async () => ({ why: 'this machine keeps no handed-over home of this Walnut' }))
    const r = runner({ findHome })
    named = ['calendar']
    own = ['calendar', 'mail']
    await r.look()
    // Neither is a home plugin now: the home is not looked for at all, and both run with their own sign-in.
    expect(findHome).not.toHaveBeenCalled()
    expect(r.report()).toEqual({
      calendar: { state: 'live', own: true, loadedAt: LOADED },
      mail: { state: 'live', own: true, loadedAt: LOADED },
    })
    expect(r.applied()).toEqual(['calendar', 'mail'])
    await r.stop()
  })
})
