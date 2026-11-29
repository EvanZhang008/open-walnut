/**
 * A host replica loads a placed built-in plugin's backend through the real loader, with the
 * settings and credentials of a fake handed-over home (capability plugin-backends), and the home
 * stays byte for byte as it was: every file's bytes, mode and modification time are the same
 * after the load, after the plugin's credential write, and after the unload. What the plugin
 * writes lands in this server's own data dir (src/replica/plugin-backends.ts,
 * integration-loader.ts loadPluginsFrom, plugin-storage.ts seedPluginSecrets).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import yaml from 'js-yaml'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('plugin-backends-load-test'))

import { WALNUT_HOME, CONFIG_FILE, TASKS_FILE } from '../../src/constants.js'
import { IntegrationRegistry } from '../../src/core/integration-registry.js'
import { disposeLoadedPlugins, getPluginLifecycleRecords, isBuiltinPluginId, loadPluginsFrom } from '../../src/core/integration-loader.js'
import { PluginSecretStore, pluginWroteSecret, seedPluginCredentials, seedPluginSecrets } from '../../src/core/plugins/plugin-storage.js'
import { writeConsoleFile } from '../../src/core/handed-over-console.js'
import { LEADER_SWITCH_MARKER_REL } from '../../src/lib/leader-home-gate.js'
import { handedOverHomeOf } from '../../src/replica/handed-over-plugin-read.js'
import { startHostPluginBackends } from '../../src/replica/plugin-backends.js'

/** A live report says when the plugin was loaded there (the leader forwards its tools again after a new load). */
const LOADED = expect.any(String)
let root = ''
let home = ''
let consoles = ''

/** Every file and folder under `dir`: its bytes, mode and modification time. */
function snapshot(dir: string): Record<string, string> {
  const out: Record<string, string> = {}
  const walk = (at: string) => {
    for (const name of fs.readdirSync(at).sort()) {
      const p = path.join(at, name)
      const st = fs.lstatSync(p)
      const rel = path.relative(dir, p)
      if (st.isDirectory()) { out[`${rel}/`] = `${st.mode}:${st.mtimeMs}`; walk(p) }
      else out[rel] = `${st.mode}:${st.mtimeMs}:${fs.readFileSync(p).toString('base64')}`
    }
  }
  walk(dir)
  return out
}

beforeEach(() => {
  fs.rmSync(WALNUT_HOME, { recursive: true, force: true })
  fs.mkdirSync(path.dirname(TASKS_FILE), { recursive: true })
  fs.writeFileSync(TASKS_FILE, JSON.stringify({ version: 1, tasks: [] }))
  // This server's own config names no plugin: the load must take the handed-over home's settings.
  fs.writeFileSync(CONFIG_FILE, yaml.dump({ version: 1, user: { name: 'test' }, defaults: { priority: 'none' }, plugins: {} }))
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'plugin-backends-home-'))
  home = path.join(root, 'handed-over')
  consoles = path.join(root, 'console')
  fs.mkdirSync(path.join(home, 'secrets', 'plugins'), { recursive: true })
  fs.writeFileSync(path.join(home, 'config.yaml'), yaml.dump({ version: 1, plugins: { jira: { enabled: true, base_url: 'https://tracker.example.test', project_key: 'ACME' } } }))
  fs.writeFileSync(path.join(home, 'secrets', 'plugins', 'jira.json'), JSON.stringify({ token: 'fake-token' }), { mode: 0o600 })
  fs.mkdirSync(path.join(home, 'plugin-data', 'jira'), { recursive: true })
  fs.writeFileSync(path.join(home, 'plugin-data', 'jira', 'state.json'), '{"cursor":1}')
  const marker = path.join(home, LEADER_SWITCH_MARKER_REL)
  fs.mkdirSync(path.dirname(marker), { recursive: true })
  fs.writeFileSync(marker, JSON.stringify({ switchId: 'sw-1', to: 'newbox', state: 'handed-over', at: '2026-11-29T00:00:00Z' }))
  writeConsoleFile({ v: 1, walnutId: 'wmac01', home, port: 3456, host: 'localhost', switchId: 'sw-1', to: 'newbox', device: 'console', token: 't'.repeat(40), at: '2026-11-29T00:00:00Z' }, consoles)
})

afterEach(() => {
  seedPluginSecrets('jira', null)
  fs.rmSync(root, { recursive: true, force: true })
  fs.rmSync(WALNUT_HOME, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 })
})

describe('a placed built-in plugin on the machine that led before', () => {
  it('loads from the handed-over home and leaves it byte for byte as it was; its own writes land in this server\'s data dir', async () => {
    const before = snapshot(home)
    const registry = new IntegrationRegistry()
    const backends = startHostPluginBackends({
      walnutId: 'wmac01',
      named: () => ['jira'],
      load: (request) => loadPluginsFrom(registry, request),
      unload: () => disposeLoadedPlugins(registry),
      records: () => getPluginLifecycleRecords(registry),
      seed: (id, credentials) => seedPluginCredentials(id, credentials),
      wroteSecret: (id) => pluginWroteSecret(id),
      findHome: (id) => handedOverHomeOf(id, consoles),
      dataDir: (id) => path.join(WALNUT_HOME, 'plugin-data', id),
      log: () => {},
      tickMs: 3_600_000,
    })
    try {
      await backends.look()
      // Its own state came along by plain reads, into this server's own data dir.
      expect(fs.readFileSync(path.join(WALNUT_HOME, 'plugin-data', 'jira', 'state.json'), 'utf8')).toBe('{"cursor":1}')
      // Only the named plugin loaded, with the home's settings (never this server's own config).
      expect(getPluginLifecycleRecords(registry).map((r) => r.id)).toEqual(['jira'])
      expect(backends.report()).toEqual({ jira: { state: 'live', loadedAt: LOADED } })
      expect(registry.get('jira')?.config).toMatchObject({ base_url: 'https://tracker.example.test', project_key: 'ACME' })
      // Its credentials come from memory; a refreshed one is written here, never into the home.
      const store = new PluginSecretStore('jira')
      expect(await store.get('token')).toBe('fake-token')
      await store.set('token', 'refreshed-token')
      expect(await store.get('token')).toBe('refreshed-token')
      expect(JSON.parse(fs.readFileSync(path.join(WALNUT_HOME, 'secrets', 'plugins', 'jira.json'), 'utf8'))).toEqual({ token: 'refreshed-token' })
      await backends.look()
      expect(backends.report()).toEqual({ jira: { state: 'live', wroteSecret: true, loadedAt: LOADED } })
      expect(snapshot(home)).toEqual(before)
    } finally {
      await backends.stop()
    }
    expect(registry.get('jira')).toBeUndefined()
    expect(snapshot(home)).toEqual(before)
  })

  it('its state is carried once: the state it wrote here since is never replaced by the older one', async () => {
    const { carryPluginData } = await import('../../src/replica/handed-over-plugin-read.js')
    const before = snapshot(home)
    const to = path.join(WALNUT_HOME, 'plugin-data', 'jira')
    expect(await carryPluginData(home, 'jira', to)).toEqual({ carried: 1, bytes: 12 })
    fs.writeFileSync(path.join(to, 'state.json'), '{"cursor":2}')
    expect(await carryPluginData(home, 'jira', to)).toEqual({ skipped: 'this machine has its own state of it already' })
    expect(fs.readFileSync(path.join(to, 'state.json'), 'utf8')).toBe('{"cursor":2}')
    // A link in the home is never followed, and nothing is written under it.
    fs.rmSync(to, { recursive: true })
    const outside = path.join(root, 'outside.txt')
    fs.writeFileSync(outside, 'not the plugin\'s')
    const linkAt = path.join(home, 'plugin-data', 'jira', 'link')
    fs.symlinkSync(outside, linkAt)
    const withLink = snapshot(home)
    expect(await carryPluginData(home, 'jira', to)).toEqual({ carried: 1, bytes: 12 })
    expect(fs.existsSync(path.join(to, 'link'))).toBe(false)
    expect(snapshot(home)).toEqual(withLink)
    expect(before['plugin-data/jira/state.json']).toBe(withLink['plugin-data/jira/state.json'])
  })

  it('an external plugin with no jobs loads its code in place from the handed-over home, and the home stays byte for byte as it was', async () => {
    // Its code and settings are only in the handed-over home: never in this server's own plugins folder.
    const code = path.join(home, 'plugins', 'acme-notes')
    fs.mkdirSync(path.join(code, 'dist'), { recursive: true })
    fs.writeFileSync(path.join(code, 'manifest.json'), JSON.stringify({ id: 'acme-notes', name: 'Acme Notes', apiVersion: 1, engines: { walnut: '>=0.0.0' }, server: 'dist/server.mjs' }))
    fs.writeFileSync(path.join(code, 'dist', 'server.mjs'), [
      'export async function activate(walnut) {',
      "  const token = await walnut.secrets.get('token')",
      '  const settings = await walnut.config.get()',
      "  await walnut.storage.writeJson('seen.json', { token: token ?? null, folder: settings.folder ?? null })",
      '}',
    ].join('\n'))
    const doc = yaml.load(fs.readFileSync(path.join(home, 'config.yaml'), 'utf8')) as { plugins: Record<string, unknown> }
    doc.plugins['acme-notes'] = { enabled: true, folder: 'Reading' }
    fs.writeFileSync(path.join(home, 'config.yaml'), yaml.dump(doc))
    fs.writeFileSync(path.join(home, 'secrets', 'plugins', 'acme-notes.json'), JSON.stringify({ token: 'fake-notes-token' }), { mode: 0o600 })
    expect(await isBuiltinPluginId('acme-notes')).toBe(false)
    const before = snapshot(home)
    const registry = new IntegrationRegistry()
    const backends = startHostPluginBackends({
      walnutId: 'wmac01',
      named: () => ['acme-notes'],
      load: (request) => loadPluginsFrom(registry, request),
      unload: () => disposeLoadedPlugins(registry),
      records: () => getPluginLifecycleRecords(registry),
      seed: (id, credentials) => seedPluginCredentials(id, credentials),
      wroteSecret: (id) => pluginWroteSecret(id),
      findHome: (id) => handedOverHomeOf(id, consoles),
      dataDir: (id) => path.join(WALNUT_HOME, 'plugin-data', id),
      builtin: isBuiltinPluginId,
      log: () => {},
      tickMs: 3_600_000,
    })
    try {
      await backends.look()
      expect(backends.report()).toEqual({ 'acme-notes': { state: 'live', loadedAt: LOADED } })
      expect(getPluginLifecycleRecords(registry).map((r) => r.id)).toEqual(['acme-notes'])
      // It ran with the home's settings and credentials; what it wrote is in this server's data dir.
      expect(JSON.parse(fs.readFileSync(path.join(WALNUT_HOME, 'plugin-data', 'acme-notes', 'seen.json'), 'utf8'))).toEqual({ token: 'fake-notes-token', folder: 'Reading' })
      expect(snapshot(home)).toEqual(before)
    } finally {
      await backends.stop()
      seedPluginSecrets('acme-notes', null)
    }
    expect(registry.get('acme-notes')).toBeUndefined()
    expect(snapshot(home)).toEqual(before)
  })

  it('a seeded credential the plugin deletes stays gone, by name only, in this server\'s own store', async () => {
    seedPluginSecrets('jira', { token: 'fake-token', other: 'kept' })
    const store = new PluginSecretStore('jira')
    expect(await store.keys()).toEqual(['other', 'token'])
    await store.delete('token')
    expect(await store.get('token')).toBeUndefined()
    expect(await store.keys()).toEqual(['other'])
    const removed = fs.readFileSync(path.join(WALNUT_HOME, 'secrets', 'plugins', 'jira.removed.json'), 'utf8')
    expect(JSON.parse(removed)).toEqual(['token'])
    expect(removed).not.toContain('fake-token')
    expect(await pluginWroteSecret('jira')).toBe(true)
    // Without a seed the store is what it always was.
    seedPluginSecrets('jira', null)
    expect(await store.keys()).toEqual([])
  })
})
