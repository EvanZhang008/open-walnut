/**
 * The leader's side of one runner (experiment plugin_backend_on_host): a plugin whose backend runs
 * on another machine is discovered here with the reason and not run, through the real loader, and
 * runs here again once it does not; neither step writes config.yaml, so the person's own on/off
 * switch stays theirs (integration-loader.ts settlePluginBackend, plugins/backend-elsewhere.ts).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import yaml from 'js-yaml'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('plugin-backend-settle-test'))

import { WALNUT_HOME, CONFIG_FILE, TASKS_FILE } from '../../../src/constants.js'
import { IntegrationRegistry } from '../../../src/core/integration-registry.js'
import { disposeLoadedPlugins, loadPlugins, pluginBackendHandoverStrict, pluginBackendPlaceable, pluginBackendPlacementRefusal, pluginPlacementGroup, settlePluginBackend } from '../../../src/core/integration-loader.js'
import { credentialsNotSentWords, setPluginBackendAnswers } from '../../../src/core/plugins/backend-elsewhere.js'

const AWAY = 'Its backend runs on oldmac, the machine that led before the switch.'
let away = new Set<string>()
const registries: IntegrationRegistry[] = []

beforeEach(() => {
  fs.rmSync(WALNUT_HOME, { recursive: true, force: true })
  fs.mkdirSync(path.dirname(TASKS_FILE), { recursive: true })
  fs.writeFileSync(TASKS_FILE, JSON.stringify({ version: 1, tasks: [] }))
  fs.writeFileSync(CONFIG_FILE, yaml.dump({ version: 1, user: { name: 'test' }, defaults: { priority: 'none' }, plugins: { jira: { base_url: 'https://tracker.example.test' } } }))
  away = new Set()
  setPluginBackendAnswers({ elsewhere: (id) => (away.has(id) ? AWAY : null), heldOn: (id) => (away.has(id) ? 'oldmac' : null) })
})

afterEach(async () => {
  setPluginBackendAnswers(null)
  for (const r of registries.splice(0)) await disposeLoadedPlugins(r)
  fs.rmSync(WALNUT_HOME, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 })
})

async function loaded(): Promise<IntegrationRegistry> {
  const registry = new IntegrationRegistry()
  registries.push(registry)
  await loadPlugins(registry)
  return registry
}

describe('a plugin backend held here while another machine runs it', () => {
  it('runs here until told otherwise, is held with the reason, and runs here again, never writing config.yaml', async () => {
    const config = fs.readFileSync(CONFIG_FILE)
    const registry = await loaded()
    expect(pluginBackendPlaceable(registry, 'jira')).toBe(true)
    expect(pluginBackendPlaceable(registry, 'no-such-plugin')).toBe(false)
    expect(registry.get('jira')).toBeDefined()
    away.add('jira')
    const held = await settlePluginBackend(registry, 'jira')
    expect(held).toMatchObject({ id: 'jira', state: 'disabled', reason: AWAY, heldElsewhere: true })
    expect(registry.get('jira')).toBeUndefined()
    // Asked again with nothing changed: nothing happens.
    expect(await settlePluginBackend(registry, 'jira')).toMatchObject({ state: 'disabled', reason: AWAY })
    away.delete('jira')
    const back = await settlePluginBackend(registry, 'jira')
    expect(back).toMatchObject({ id: 'jira', state: 'active' })
    expect(back).not.toHaveProperty('heldElsewhere')
    expect(registry.get('jira')).toBeDefined()
    expect(fs.readFileSync(CONFIG_FILE).equals(config)).toBe(true)
  })

  it('held already, in other words now (the boot hold became the host\'s report): the record says them, nothing loads', async () => {
    let why = 'Placed on oldmac, the machine that led before the switch: it waits for that machine to say whether it runs it there.'
    setPluginBackendAnswers({ elsewhere: (id) => (id === 'jira' ? why : null), heldOn: () => null })
    const registry = await loaded()
    expect(await settlePluginBackend(registry, 'jira')).toMatchObject({ state: 'disabled', reason: why })
    why = AWAY
    const changes: unknown[] = []
    const { bus } = await import('../../../src/core/event-bus.js')
    bus.subscribe('test-reword', (e) => { if (e.name === 'plugin:runtime-changed') changes.push(e.data) }, { global: true })
    try {
      expect(await settlePluginBackend(registry, 'jira')).toMatchObject({ state: 'disabled', reason: AWAY })
      expect(registry.get('jira')).toBeUndefined()
      // The same words again: nothing happens.
      expect(await settlePluginBackend(registry, 'jira')).toMatchObject({ state: 'disabled', reason: AWAY })
    } finally { bus.unsubscribe('test-reword') }
    expect(changes).toHaveLength(1)
  })

  it('a load while it runs elsewhere discovers it held; `local` is never held', async () => {
    away = new Set(['jira', 'local'])
    const registry = await loaded()
    expect(registry.get('jira')).toBeUndefined()
    expect(registry.get('local')).toBeDefined()
    expect(await settlePluginBackend(registry, 'local')).toMatchObject({ id: 'local', state: 'active' })
  })

  it('a plugin the person turned off stays off when its backend comes back here', async () => {
    fs.writeFileSync(CONFIG_FILE, yaml.dump({ version: 1, plugins: { jira: { enabled: false, base_url: 'https://tracker.example.test' } } }))
    const registry = await loaded()
    away.add('jira')
    // Off by the person: never "held elsewhere", so every view reads it Off.
    const off = await settlePluginBackend(registry, 'jira')
    expect(off).toMatchObject({ state: 'disabled' })
    expect(off).not.toHaveProperty('heldElsewhere')
    away.delete('jira')
    expect(await settlePluginBackend(registry, 'jira')).toMatchObject({ state: 'disabled' })
    expect(registry.get('jira')).toBeUndefined()
  })

  // Review round 2, N5: an installed plugin's word about where it keeps its credentials is all it
  // would rest on, and on Bun the guards there cannot stop each way its code could write the home.
  it('an installed plugin is refused on the machine that led before, in plain words, and placeable on any other; one with jobs keeps run_on for its jobs', async () => {
    const external = (id: string, extra: Record<string, unknown> = {}) => {
      const dir = path.join(WALNUT_HOME, 'plugins', id)
      fs.mkdirSync(path.join(dir, 'dist'), { recursive: true })
      fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({ id, name: id, apiVersion: 1, engines: { walnut: '>=0.0.0' }, server: 'dist/server.mjs', ...extra }))
      fs.writeFileSync(path.join(dir, 'dist', 'server.mjs'), 'export function activate() {}\nexport const jobs = { poll: async () => {} }\n')
    }
    external('acme-plain')
    // What an older build of this branch took as its word: it says nothing now.
    external('acme-said', { credentials: 'secrets' })
    external('acme-jobs', { jobs: { poll: { every: '5m' } } })
    const registry = await loaded()
    for (const id of ['acme-plain', 'acme-said']) {
      expect(pluginBackendPlaceable(registry, id)).toBe(false)
      expect(pluginBackendPlacementRefusal(registry, id)).toBe('it is a plugin you installed: its code could write into the home that machine kept when Walnut moved, which holds every credential Walnut had there, so it keeps running here. It can run on a machine that never led Walnut')
      // A machine that never led Walnut holds no such home: there it signs in on its own, and never overlaps (pluginBackendHandoverStrict).
      expect(pluginBackendPlaceable(registry, id, 'own')).toBe(true)
      expect(pluginBackendHandoverStrict(registry, id, false)).toBe(true)
    }
    // Under the leader switch's permit a built-in plugin's handover may overlap (the leader's own sends are counted under the same op id)...
    expect(pluginBackendHandoverStrict(registry, 'jira', false)).toBe(false)
    // ...on a leader that counts with the solo ledger it never does: every built-in plugin, the leader's own doors being uncounted there.
    for (const id of ['jira', 'calendar', 'mail']) expect(pluginBackendHandoverStrict(registry, id, true)).toBe(true)
    expect(pluginBackendHandoverStrict(registry, 'no-such-plugin', true)).toBe(false)
    // This test server has no permit: the answer the runner and the spec read is the solo one, and the placement it feeds agrees.
    expect(pluginBackendHandoverStrict(registry, 'jira')).toBe(true)
    // The runner's wiring asks the default (solo or not by this server), and an installed plugin's own-sign-in refusal asks installed-only.
    const places = fs.readFileSync(path.resolve(__dirname, '../../../src/core/plugins/backend-places.ts'), 'utf8')
    expect(places).toMatch(/strict: \(id\) => pluginBackendHandoverStrict\(registry, id\),/)
    expect(places).toMatch(/ownRefusedOn: \(id, host\) => keepers\.includes\(host\) && pluginBackendHandoverStrict\(registry, id, false\),/)
    // Jira keeps its token in its settings, which stay on the leader: it cannot sign in on another machine.
    expect(pluginBackendPlacementRefusal(registry, 'jira', 'own')).toMatch(/keeps its sign-in \(auth\.token\) in its settings/)
    expect(pluginBackendPlaceable(registry, 'jira', 'own')).toBe(false)
    expect(pluginBackendPlaceable(registry, 'calendar', 'own')).toBe(true)
    // A plugin and the one it depends on move together.
    expect(pluginPlacementGroup(registry, 'mail-imap')).toEqual(['mail', 'mail-imap'])
    expect(pluginPlacementGroup(registry, 'mail')).toEqual(['mail', 'mail-imap'])
    expect(pluginPlacementGroup(registry, 'calendar')).toEqual(['calendar'])
    // Its "Runs on" is about its jobs, as before: nothing to refuse.
    expect(pluginBackendPlaceable(registry, 'acme-jobs')).toBe(false)
    expect(pluginBackendPlacementRefusal(registry, 'acme-jobs')).toBeNull()
    expect(pluginBackendPlaceable(registry, 'jira')).toBe(true)
    // Only the rehearsal's stand-in, with the switch's test knobs on, is placed.
    process.env.WALNUT_PLUGIN_BACKEND_TEST_INSTALLED = 'acme-plain'
    try {
      expect(pluginBackendPlaceable(registry, 'acme-plain')).toBe(false)
      process.env.WALNUT_LEADER_SWITCH_TEST_KNOBS = '1'
      expect(pluginBackendPlaceable(registry, 'acme-plain')).toBe(true)
      expect(pluginBackendPlaceable(registry, 'acme-said')).toBe(false)
    } finally {
      delete process.env.WALNUT_PLUGIN_BACKEND_TEST_INSTALLED
      delete process.env.WALNUT_LEADER_SWITCH_TEST_KNOBS
    }
  })
})

// Review round 1, H1 (its rest): a credential saved on the leader for a plugin that runs on another
// machine does not reach it; the save's answer says so (PUT /api/config `notices`).
describe('a credential saved here for a plugin that runs elsewhere', () => {
  const names = { plugin: (id: string) => (id === 'jira' ? 'Jira' : id), host: (key: string) => (key === 'oldmac' ? 'Old Mac' : key) }
  it('is said not to reach that machine, only when its credential changed and only while it runs there', () => {
    const before = { jira: { base_url: 'https://tracker.example.test', auth: { type: 'pat', token: 'fake-token-a' } } }
    const newToken = { jira: { ...before.jira, auth: { type: 'pat', token: 'fake-token-b' } } }
    expect(credentialsNotSentWords(before, newToken, names)).toEqual([])
    away.add('jira')
    expect(credentialsNotSentWords(before, newToken, names)).toEqual([
      'Saved here. Old Mac still uses its own sign-in for Jira.',
    ])
    // Another setting of it, or a plugin with no credential in its settings: nothing to say.
    expect(credentialsNotSentWords(before, { jira: { ...before.jira, base_url: 'https://other.example.test' } }, names)).toEqual([])
    away.add('calendar')
    expect(credentialsNotSentWords({ calendar: { source_enabled: true } }, { calendar: { source_enabled: false } }, names)).toEqual([])
  })
})
