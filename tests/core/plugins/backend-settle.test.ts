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
import { disposeLoadedPlugins, loadPlugins, pluginIsBuiltin, settlePluginBackend } from '../../../src/core/integration-loader.js'
import { setPluginBackendElsewhere } from '../../../src/core/plugins/backend-elsewhere.js'

const AWAY = 'Its backend runs on oldmac, the machine that led before the switch.'
let away = new Set<string>()
const registries: IntegrationRegistry[] = []

beforeEach(() => {
  fs.rmSync(WALNUT_HOME, { recursive: true, force: true })
  fs.mkdirSync(path.dirname(TASKS_FILE), { recursive: true })
  fs.writeFileSync(TASKS_FILE, JSON.stringify({ version: 1, tasks: [] }))
  fs.writeFileSync(CONFIG_FILE, yaml.dump({ version: 1, user: { name: 'test' }, defaults: { priority: 'none' }, plugins: { jira: { base_url: 'https://tracker.example.test' } } }))
  away = new Set()
  setPluginBackendElsewhere((id) => (away.has(id) ? AWAY : null))
})

afterEach(async () => {
  setPluginBackendElsewhere(null)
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
    expect(pluginIsBuiltin(registry, 'jira')).toBe(true)
    expect(registry.get('jira')).toBeDefined()
    away.add('jira')
    const held = await settlePluginBackend(registry, 'jira')
    expect(held).toMatchObject({ id: 'jira', state: 'disabled', reason: AWAY })
    expect(registry.get('jira')).toBeUndefined()
    // Asked again with nothing changed: nothing happens.
    expect(await settlePluginBackend(registry, 'jira')).toMatchObject({ state: 'disabled', reason: AWAY })
    away.delete('jira')
    const back = await settlePluginBackend(registry, 'jira')
    expect(back).toMatchObject({ id: 'jira', state: 'active' })
    expect(registry.get('jira')).toBeDefined()
    expect(fs.readFileSync(CONFIG_FILE).equals(config)).toBe(true)
  })

  it('a load while it runs elsewhere discovers it held; `local` is never held', async () => {
    away = new Set(['jira', 'local'])
    const registry = await loaded()
    expect(registry.get('jira')).toBeUndefined()
    expect(registry.get('local')).toBeDefined()
    expect(await settlePluginBackend(registry, 'local')).toBeUndefined()
  })

  it('a plugin the person turned off stays off when its backend comes back here', async () => {
    fs.writeFileSync(CONFIG_FILE, yaml.dump({ version: 1, plugins: { jira: { enabled: false, base_url: 'https://tracker.example.test' } } }))
    const registry = await loaded()
    away.add('jira')
    expect(await settlePluginBackend(registry, 'jira')).toMatchObject({ state: 'disabled' })
    away.delete('jira')
    expect(await settlePluginBackend(registry, 'jira')).toMatchObject({ state: 'disabled' })
    expect(registry.get('jira')).toBeUndefined()
  })
})
