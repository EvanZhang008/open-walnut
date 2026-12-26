/**
 * A plugin's handler still running when its plugin is stopped (a deploy, a reload, a leader switch)
 * fails on what the stop took away: its storage is closed, its writes are refused. That is the stop,
 * not a broken plugin, so it raises no error card (2026-12-26: a config.onChange handler of a plugin
 * threw "Plugin storage is closed" into the bus during a deploy, and Walnut Health rang).
 *
 * The first tests run every handler kind; the last fails when server-api.ts gets a new
 * place that runs a plugin's handler without asking stoppedUnder. A letter's answer is said once, so a
 * handler of one cut off by the stop may have lost it: that stays an error.
 */
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('plugin-handler-stopped-test'))
vi.mock('../../src/core/config-manager.js', () => ({
  getConfig: vi.fn(async () => ({ plugins: {}, defaults: {} })),
  updatePluginConfig: vi.fn(),
  patchPluginConfig: vi.fn(),
  seedConfigDefaults: vi.fn(async () => undefined),
}))
const hostConnect: Array<(alias: string) => void> = []
vi.mock('../../src/core/plugins/plugin-hosts.js', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  onPluginHostConnect: (deliver: (alias: string) => void) => { hostConnect.push(deliver); return () => {} },
}))
const upsertNotification = vi.fn(async () => ({ record: {}, outcome: 'suppressed' as const }))
vi.mock('../../src/core/notifications/store.js', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  upsertNotification: (...args: unknown[]) => upsertNotification(...(args as [])),
}))

import { WALNUT_HOME } from '../../src/constants.js'
import { bus, EventNames, _failedBusPairsForTest, _resetBusRecoveryForTest } from '../../src/core/event-bus.js'
import { IntegrationRegistry } from '../../src/core/integration-registry.js'
import { PluginContext, type PluginLogger } from '../../src/core/plugins/plugin-context.js'
import { createServerPluginApi } from '../../src/core/plugins/server-api.js'
import { SERVICE_CHANGED_EVENT } from '../../src/core/plugins/service-registry.js'
import { createTestPluginApi } from './plugin-test-utils.js'

const logger = {
  trace: vi.fn(), debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), fatal: vi.fn(), child: vi.fn(() => logger),
} as unknown as PluginLogger & { warn: ReturnType<typeof vi.fn>; error: ReturnType<typeof vi.fn> }

type Api = ReturnType<typeof createServerPluginApi>
type Handler = () => Promise<void>

/** Each way a plugin hands Walnut a handler, and what makes Walnut run it. */
const KINDS: Record<string, { register(api: Api, handler: Handler): unknown; fire?(): void }> = {
  'config.onChange': {
    register: (api, h) => api.config.onChange(h),
    fire: () => bus.emit(EventNames.CONFIG_CHANGED, {}, [], { source: 'test' }),
  },
  'events.on': {
    register: (api, h) => api.events.on('stopped-test:', h),
    fire: () => bus.emit('stopped-test:one', {}, [], { source: 'test' }),
  },
  'services.onChange': {
    register: (api, h) => api.services.onChange(h),
    fire: () => bus.emit(SERVICE_CHANGED_EVENT, {}, [], { source: 'test' }),
  },
  'sessionImports.onRun': {
    register: (api, h) => api.sessionImports.onRun(h),
    fire: () => bus.emit(EventNames.TASK_UPDATED, {}, [], { source: 'external-session-import' }),
  },
  'letters.onAnswered': {
    register: (api, h) => api.letters.onAnswered(h),
    fire: () => bus.emit('human-inbox:answered', { letterId: 'lt-1', pluginId: 'sample-plugin' }, [], { source: 'test' }),
  },
  'hosts.onConnect': {
    register: (api, h) => api.hosts.onConnect(h),
    fire: () => { for (const deliver of hostConnect) deliver('devbox') },
  },
  'timers.timeout': { register: (api, h) => api.timers.timeout(h, 1) },
  'timers.interval': { register: (api, h) => api.timers.interval(h, 1) },
}

const QUIET = Object.keys(KINDS).filter((kind) => kind !== 'letters.onAnswered')

const contexts: PluginContext[] = []

function setup(): { api: Api; context: PluginContext } {
  const context = new PluginContext({ id: 'sample-plugin', dataDir: path.join(WALNUT_HOME, 'plugin-data', 'sample-plugin'), logger })
  contexts.push(context)
  const { api: legacyApi, collected } = createTestPluginApi({ id: 'sample-plugin', name: 'Sample Plugin' })
  const api = createServerPluginApi({
    context, pluginName: 'Sample Plugin', legacyApi, contributions: collected, integrationRegistry: new IntegrationRegistry(),
  })
  return { api, context }
}

/** Register `kind`, wait until its handler runs, `during` that, then let it write to its storage or throw. */
async function run(kind: string, during: (context: PluginContext) => Promise<void>, fail: (api: Api) => Promise<void>): Promise<void> {
  const { api, context } = setup()
  let entered!: () => void
  let release!: () => void
  let left!: () => void
  const running = new Promise<void>((resolve) => { entered = resolve })
  const gate = new Promise<void>((resolve) => { release = resolve })
  const over = new Promise<void>((resolve) => { left = resolve })
  let ran = false
  KINDS[kind].register(api, async () => {
    if (ran) return
    ran = true
    entered()
    await gate
    try { await fail(api) } finally { left() }
  })
  if (kind === 'hosts.onConnect') await vi.waitFor(() => expect(hostConnect.length).toBeGreaterThan(0))
  KINDS[kind].fire?.()
  await running
  await during(context)
  release()
  await over
}

const errorsSeen = () => logger.error.mock.calls.length + upsertNotification.mock.calls.length + _failedBusPairsForTest().length

afterEach(async () => {
  for (const context of contexts.splice(0)) await context.dispose().catch(() => undefined)
  hostConnect.length = 0
  vi.clearAllMocks()
  _resetBusRecoveryForTest()
})

describe('a plugin handler stopped with its plugin', () => {
  it.each(QUIET)('%s: a write after the plugin was stopped is a warning, no error', async (kind) => {
    await run(kind, (context) => context.dispose(), (api) => api.storage.writeJson('state.json', { a: 1 }))
    await vi.waitFor(() => expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('after the plugin was stopped'), { error: 'Plugin storage is closed' }))
    expect(errorsSeen()).toBe(0)
  })

  it('letters.onAnswered: an answer cut off by the stop is still an error', async () => {
    await run('letters.onAnswered', (context) => context.dispose(), (api) => api.storage.writeJson('state.json', { a: 1 }))
    await vi.waitFor(() => expect(errorsSeen()).toBeGreaterThan(0))
  })

  it.each(Object.keys(KINDS))('%s: a live plugin\'s failure is still an error', async (kind) => {
    await run(kind, async () => {}, async () => { throw new Error('broken handler') })
    await vi.waitFor(() => expect(errorsSeen()).toBeGreaterThan(0))
  })

  it("a config handler's error is retired by the same handler's clean run in the next generation", async () => {
    await run('config.onChange', async () => {}, async () => { throw new Error('broken handler') })
    await vi.waitFor(() => expect(_failedBusPairsForTest()).toEqual(['bus:plugin:sample-plugin:config:1:config:changed']))
    await contexts.splice(0)[0].dispose()
    await run('config.onChange', async () => {}, async () => {})
    await vi.waitFor(() => expect(_failedBusPairsForTest()).toEqual([]))
  })

  it('every place that runs a plugin handler asks stoppedUnder', () => {
    const lines = fs.readFileSync(path.resolve(__dirname, '../../src/core/plugins/server-api.ts'), 'utf8').split('\n')
    const unguarded: string[] = []
    let found = 0
    lines.forEach((line, i) => {
      // Walnut's own run of a plugin's handler; an op's (`spec.handler(`) or a hook's answers its own caller.
      if (!/(?:await|void Promise\b.*)\s*\(?.*(?<!\.)\bhandler\(/.test(line)) return
      found++
      if (!lines.slice(i, i + 5).join('\n').includes('stoppedUnder(')) unguarded.push(`server-api.ts:${i + 1} ${line.trim()}`)
    })
    expect(found).toBe(QUIET.length) // a new kind joins KINDS above too
    expect(unguarded).toEqual([])
  })
})
