/**
 * A built-in plugin placed on the machine that led before (the experiment plugin_backend_on_host)
 * runs on a host replica whose config.yaml holds none of its settings: the load read them from the
 * handed-over home (plugins/backend-load.ts). A plugin that reads its settings off getConfig()
 * instead of walnut.config.get() found nothing there (2026-11-29, the plugin backend rehearsal: the
 * tracker loaded on A and never searched its service). So every built-in plugin file that reads
 * `config.plugins` off getConfig() passes it through settingsAsLoaded, and this guard fails on a new
 * one that does not.
 */
import { describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('placed-settings-test'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { bus, EventNames } from '../../../src/core/event-bus.js'
import { IntegrationRegistry } from '../../../src/core/integration-registry.js'
import { patchSourceConfig, setLoadSource, settingsAsLoaded } from '../../../src/core/plugins/backend-load.js'
import { PluginContext, type PluginLogger } from '../../../src/core/plugins/plugin-context.js'
import { createServerPluginApi } from '../../../src/core/plugins/server-api.js'
import { createTestPluginApi } from '../plugin-test-utils.js'

const ROOT = path.resolve(__dirname, '../../..')
const code = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, '').split('\n').map((l) => l.replace(/(^|\s)\/\/.*$/, '')).join('\n')

function files(dir: string): string[] {
  const out: string[] = []
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name)
    if (e.isDirectory()) out.push(...files(full))
    else if (/\.ts$/.test(e.name) && !/\.test\.ts$/.test(e.name)) out.push(full)
  }
  return out
}

describe('a placed built-in plugin reads the settings it was loaded with', () => {
  it('every built-in plugin file that reads config.plugins off getConfig() passes it through settingsAsLoaded', () => {
    const readers: string[] = []
    const missing: string[] = []
    for (const f of files(path.join(ROOT, 'src', 'integrations'))) {
      const text = code(fs.readFileSync(f, 'utf8'))
      if (!/\bgetConfig\(/.test(text) || !/\bplugins\s*\??\.\s*(\[|[A-Za-z_])/.test(text)) continue
      const rel = path.relative(ROOT, f).split(path.sep).join('/')
      readers.push(rel)
      if (!/\bsettingsAsLoaded\(/.test(text)) missing.push(rel)
    }
    expect(missing, 'read the plugin\'s settings through settingsAsLoaded(id, await getConfig())').toEqual([])
    // The ones known today: a reader that disappears or a new one shows up here.
    expect(readers.sort()).toEqual(['src/integrations/calendar/config.ts', 'src/integrations/jira/sync.ts', 'src/integrations/microsoft-todo.ts'])
  })

  it('gives the load source\'s settings on a replica that runs the plugin, and the same config object anywhere else', () => {
    const registry = new IntegrationRegistry()
    const config = { plugins: { jira: { base_url: 'https://own.example.test' } }, other: 1 }
    expect(settingsAsLoaded('jira', config, registry)).toBe(config)
    setLoadSource(registry, { configs: { jira: { base_url: 'https://handed-over.example.test' } }, only: new Set(['jira']) })
    expect(settingsAsLoaded('jira', config, registry)).toEqual({ plugins: { jira: { base_url: 'https://handed-over.example.test' } }, other: 1 })
    expect(settingsAsLoaded('calendar', config, registry)).toBe(config)
    expect(config.plugins.jira.base_url).toBe('https://own.example.test')
  })

  it('the plugin API\'s config.get and config.onChange read the settings it was loaded with, never this server\'s config.yaml', async () => {
    const block = code(fs.readFileSync(path.join(ROOT, 'src/core/plugins/server-api.ts'), 'utf8'))
    const at = block.indexOf('\n    config: {')
    const config = block.slice(at, block.indexOf('\n    },', at))
    expect(config).not.toMatch(/\bgetConfig\(/)
    expect(config.match(/pluginConfigsOf\(integrationRegistry\)/g)?.length).toBe(2)

    const logger: PluginLogger = { trace: vi.fn(), debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), fatal: vi.fn(), child: vi.fn(() => logger) }
    const registry = new IntegrationRegistry()
    setLoadSource(registry, { configs: { 'acme-board': { site: 'one.example.test' } }, only: new Set(['acme-board']) })
    const context = new PluginContext({ id: 'acme-board', dataDir: path.join(WALNUT_HOME, 'plugin-data', 'acme-board'), logger })
    const { api: legacyApi, collected } = createTestPluginApi({ id: 'acme-board', name: 'Acme Board' })
    const api = createServerPluginApi({ context, pluginName: 'Acme Board', legacyApi, contributions: collected, integrationRegistry: registry })
    const seen: Array<Record<string, unknown>> = []
    api.config.onChange((c) => { seen.push(c) })
    expect(await api.config.get()).toEqual({ site: 'one.example.test' })
    // The leader's settings changed (replica/plugin-backends.ts applySettings, as web/server.ts wires it).
    patchSourceConfig(registry, 'acme-board', { site: 'two.example.test' }, { replace: true })
    bus.emit(EventNames.CONFIG_CHANGED, { config: { plugins: { 'acme-board': { site: 'two.example.test' } } } }, [], { source: 'plugin-backend-settings' })
    await vi.waitFor(() => expect(seen).toEqual([{ site: 'two.example.test' }]))
    expect(await api.config.get()).toEqual({ site: 'two.example.test' })
    await context.dispose()
  })
})
