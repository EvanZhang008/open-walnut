/**
 * A host replica's plugin backends (capability plugin-backends): finding this machine's
 * handed-over home fails closed, a plugin's settings and credentials are read raw from it, and
 * the runner loads what its leader names, reports each plugin, and unloads when the list or the
 * home changes (src/replica/handed-over-plugin-read.ts, src/replica/plugin-backends.ts).
 * Fake homes and fake plugins only.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { writeConsoleFile } from '../../src/core/handed-over-console.js'
import { LEADER_SWITCH_MARKER_REL } from '../../src/lib/leader-home-gate.js'
import { handedOverHomeOf, readHandedOverPlugin } from '../../src/replica/handed-over-plugin-read.js'
import { startHostPluginBackends, type HostPluginBackendsDeps, type PluginLoadRequest } from '../../src/replica/plugin-backends.js'

let root = ''
let consoles = ''
let home = ''
const WALNUT = 'wmac01'

function writeMarker(body: unknown): void {
  const file = path.join(home, LEADER_SWITCH_MARKER_REL)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, typeof body === 'string' ? body : JSON.stringify(body))
}

function standingHome(): void {
  writeConsoleFile({ v: 1, walnutId: WALNUT, home, port: 3456, host: 'localhost', switchId: 'sw-1', to: 'newbox', device: 'console', token: 't'.repeat(40), at: '2026-11-29T00:00:00Z' }, consoles)
  writeMarker({ switchId: 'sw-1', to: 'newbox', state: 'handed-over', at: '2026-11-29T00:00:00Z' })
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'plugin-backends-'))
  consoles = path.join(root, 'console')
  home = path.join(root, 'old-home')
  fs.mkdirSync(home, { recursive: true })
})

afterEach(() => { fs.rmSync(root, { recursive: true, force: true }) })

describe('the handed-over home of this machine', () => {
  it('stands only when the console file names it and its own marker says it handed over in that switch', async () => {
    standingHome()
    expect(await handedOverHomeOf(WALNUT, consoles)).toEqual({ home })
  })

  it('fails closed: no console file, no marker, a torn marker, a switch under way, another switch', async () => {
    expect(await handedOverHomeOf(WALNUT, consoles)).toEqual({ why: 'this machine keeps no handed-over home of this Walnut' })
    standingHome()
    fs.rmSync(path.join(home, LEADER_SWITCH_MARKER_REL))
    expect(await handedOverHomeOf(WALNUT, consoles)).toMatchObject({ why: expect.stringContaining('carries no handed-over marker') })
    writeMarker('{"switchId": "sw-1", "sta')
    expect(await handedOverHomeOf(WALNUT, consoles)).toMatchObject({ why: expect.stringContaining('marker does not read') })
    writeMarker({ switchId: 'sw-1', to: 'newbox', state: 'switching', at: 'x' })
    expect(await handedOverHomeOf(WALNUT, consoles)).toMatchObject({ why: expect.stringContaining('has not committed') })
    writeMarker({ switchId: 'sw-2', to: 'newbox', state: 'handed-over', at: 'x' })
    expect(await handedOverHomeOf(WALNUT, consoles)).toMatchObject({ why: expect.stringContaining('another switch') })
    // An id that is not a Walnut id never reads a file.
    expect(await handedOverHomeOf('../etc', consoles)).toMatchObject({ why: expect.any(String) })
  })
})

describe('a plugin\'s settings and credentials, read raw from the home', () => {
  const none = { files: [], coreConfig: {} }

  it('its `plugins.<id>` without `enabled`, and its string credentials', async () => {
    fs.writeFileSync(path.join(home, 'config.yaml'), 'plugins:\n  acme:\n    enabled: true\n    base_url: https://tracker.example.test\n  other:\n    x: 1\n')
    fs.mkdirSync(path.join(home, 'secrets', 'plugins'), { recursive: true })
    fs.writeFileSync(path.join(home, 'secrets', 'plugins', 'acme.json'), JSON.stringify({ token: 'fake-token', n: 3 }))
    expect(await readHandedOverPlugin(home, 'acme')).toEqual({ config: { base_url: 'https://tracker.example.test' }, secrets: { token: 'fake-token' }, ...none })
    // No credentials file: none.
    expect(await readHandedOverPlugin(home, 'other')).toEqual({ config: { x: 1 }, secrets: {}, ...none })
  })

  it('the leader says whether it is on: turned off in the home still reads; with no settings, a credential there is enough', async () => {
    fs.writeFileSync(path.join(home, 'config.yaml'), 'plugins:\n  acme:\n    enabled: false\n    a: 1\n')
    expect(await readHandedOverPlugin(home, 'acme')).toEqual({ config: { a: 1 }, secrets: {}, ...none })
    // ms-todo has no settings entry here, only its sign-in cache: it ran here, so it reads.
    fs.mkdirSync(path.join(home, 'secrets'), { recursive: true })
    fs.writeFileSync(path.join(home, 'secrets', 'ms-todo-tokens.json'), '{"accessToken":"fake-access","expiresAt":"2026-11-29T00:00:00Z","msalCache":"{}"}')
    const r = await readHandedOverPlugin(home, 'ms-todo')
    expect(r).toMatchObject({ config: {}, secrets: {} })
    expect('files' in r && r.files.map((f) => f.rel)).toEqual(['secrets/ms-todo-tokens.json'])
    // Neither settings nor a credential: it never ran there.
    expect(await readHandedOverPlugin(home, 'zeta')).toEqual({ why: 'no settings for it in the handed-over home' })
  })

  it('says why it cannot be used: no config, a config or credentials that do not read, a bad id', async () => {
    expect(await readHandedOverPlugin(home, 'acme')).toEqual({ why: 'the handed-over home has no config.yaml' })
    fs.writeFileSync(path.join(home, 'config.yaml'), 'plugins: [unclosed')
    expect(await readHandedOverPlugin(home, 'acme')).toMatchObject({ why: expect.stringContaining('config.yaml does not read') })
    fs.writeFileSync(path.join(home, 'config.yaml'), 'plugins:\n  acme:\n    a: 1\n')
    fs.mkdirSync(path.join(home, 'secrets', 'plugins'), { recursive: true })
    fs.writeFileSync(path.join(home, 'secrets', 'plugins', 'acme.json'), '{torn')
    expect(await readHandedOverPlugin(home, 'acme')).toEqual({ why: 'its credentials in the handed-over home do not read' })
    expect(await readHandedOverPlugin(home, '../../etc')).toEqual({ why: 'it is not a plugin id' })
  })
})

describe('the runner', () => {
  let named: unknown
  let loads: PluginLoadRequest[]
  let unloads: number
  let active: string[]
  let seeds: Map<string, Record<string, string>>
  let wrote: Set<string>

  beforeEach(() => {
    named = undefined
    loads = []
    unloads = 0
    active = []
    seeds = new Map()
    wrote = new Set()
    fs.writeFileSync(path.join(home, 'config.yaml'), 'plugins:\n  calendar:\n    a: 1\n  jira:\n    base_url: https://tracker.example.test\n')
    fs.mkdirSync(path.join(home, 'secrets', 'plugins'), { recursive: true })
    fs.writeFileSync(path.join(home, 'secrets', 'plugins', 'jira.json'), JSON.stringify({ token: 'fake-token' }))
  })

  function runner(over: Partial<HostPluginBackendsDeps> = {}) {
    return startHostPluginBackends({
      walnutId: WALNUT,
      named: () => named,
      load: async (r) => { loads.push(r); active = [...r.only].filter((id) => id !== 'not-built-in') },
      unload: async () => { unloads++; active = [] },
      records: () => active.map((id) => ({ id, state: 'active' })),
      seed: (id, s) => { if (s) seeds.set(id, s); else seeds.delete(id) },
      wroteSecret: async (id) => wrote.has(id),
      findHome: (id) => handedOverHomeOf(id, consoles),
      log: () => {},
      tickMs: 3_600_000,
      ...over,
    })
  }

  it('reports nothing while nothing is named, and loads exactly the named plugins with the home\'s settings', async () => {
    standingHome()
    const r = runner()
    await r.look()
    expect(r.report()).toBeNull()
    expect(loads).toEqual([])
    named = ['jira', 'calendar', 'jira']
    await r.look()
    expect(loads).toHaveLength(1)
    expect([...loads[0]!.only].sort()).toEqual(['calendar', 'jira'])
    expect(loads[0]!.configs).toEqual({ calendar: { a: 1 }, jira: { base_url: 'https://tracker.example.test' } })
    expect(seeds.get('jira')).toEqual({ token: 'fake-token' })
    expect(r.report()).toEqual({ calendar: { state: 'live' }, jira: { state: 'live' } })
    // The same list and home: nothing loads again.
    await r.look()
    expect(loads).toHaveLength(1)
    // The plugin refreshed a credential here: the report says its handed-over copy is older now.
    wrote.add('jira')
    await r.look()
    expect(r.report()!.jira).toEqual({ state: 'live', wroteSecret: true })
    await r.stop()
    expect(unloads).toBe(1)
    expect(seeds.size).toBe(0)
  })

  it('a plugin the home holds nothing for, or that is not built in, is not loaded and the report says why', async () => {
    standingHome()
    fs.appendFileSync(path.join(home, 'config.yaml'), '  not-built-in:\n    a: 1\n')
    named = ['jira', 'zeta', 'not-built-in']
    const r = runner()
    await r.look()
    expect([...loads[0]!.only].sort()).toEqual(['jira', 'not-built-in'])
    expect(r.report()).toEqual({
      jira: { state: 'live' },
      zeta: { state: 'not-loaded', why: 'no settings for it in the handed-over home' },
      'not-built-in': { state: 'not-loaded', why: 'its code is neither a built-in plugin of this build nor in the handed-over home\'s plugins folder' },
    })
    await r.stop()
  })

  it('no home: nothing loads and every named plugin says why; a home that stops standing unloads everything', async () => {
    named = ['jira']
    const r = runner()
    await r.look()
    expect(loads).toEqual([])
    expect(r.report()).toEqual({ jira: { state: 'not-loaded', why: 'this machine keeps no handed-over home of this Walnut' } })
    standingHome()
    await r.look()
    expect(r.report()).toEqual({ jira: { state: 'live' } })
    // A switch back moves the home aside: its marker is gone.
    fs.rmSync(path.join(home, LEADER_SWITCH_MARKER_REL))
    await r.look()
    expect(unloads).toBe(1)
    expect(seeds.size).toBe(0)
    expect(r.report()!.jira).toMatchObject({ state: 'not-loaded' })
    await r.stop()
  })

  it('the leader stops naming a plugin: it goes, and the rest load again', async () => {
    standingHome()
    named = ['calendar', 'jira']
    const r = runner()
    await r.look()
    named = ['calendar']
    await r.look()
    expect(unloads).toBe(1)
    expect([...loads[1]!.only]).toEqual(['calendar'])
    expect(seeds.has('jira')).toBe(false)
    expect(r.report()).toEqual({ calendar: { state: 'live' } })
    named = []
    await r.look()
    expect(r.report()).toBeNull()
    await r.stop()
  })

  it('the same list by value, in any order or repeated, view after view, loads nothing again (eefc72b2: follower.status brings it every poll)', async () => {
    standingHome()
    const r = runner()
    for (const list of [['jira', 'calendar'], ['calendar', 'jira'], ['jira', 'calendar', 'jira'], [' jira', 'calendar'].map((x) => x.trim())]) {
      for (let i = 0; i < 5; i++) { named = list; await r.look() }
    }
    expect(loads).toHaveLength(1)
    expect(unloads).toBe(0)
    await r.stop()
  })

  it('a load that throws, or a plugin that fails to start, is reported and never thrown', async () => {
    standingHome()
    named = ['jira']
    const r = runner({ load: async () => { throw new Error('boom') } })
    await expect(r.look()).resolves.toBeUndefined()
    expect(r.report()).toEqual({ jira: { state: 'not-loaded', why: 'its backend did not load (boom)' } })
    await r.stop()
    const failed = runner({ records: () => [{ id: 'jira', state: 'failed', error: 'Activation failed: no route' }] })
    await failed.look()
    expect(failed.report()).toEqual({ jira: { state: 'not-loaded', why: 'Activation failed: no route' } })
    await failed.stop()
  })
})
