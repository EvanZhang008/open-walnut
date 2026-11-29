/**
 * The leader's plugin backend runner starts only while the experiment plugin_backend_on_host is on
 * (backend-runner.ts startLeaderBackendRunner): with it off no door route is mounted, no answer is set
 * and nothing is held; turned on it starts, turned off it gives back what it held and goes. And the
 * holds before the plugins load (holdPlacedBackendsAtBoot): a plugin placed on the machine that led
 * before is held from the first moment. A temp home; fake plugin and host names only.
 */
import fs from 'node:fs/promises'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('backend-runner-start-test'))

import { CONFIG_FILE, WALNUT_HOME } from '../../../src/constants.js'
import { bus, EventNames } from '../../../src/core/event-bus.js'
import { holdPlacedBackendsAtBoot, startLeaderBackendRunner } from '../../../src/core/plugins/backend-runner.js'
import { pluginBackendElsewhere, setPluginBackendAnswers } from '../../../src/core/plugins/backend-elsewhere.js'
import { answerBackendLeader } from '../../../src/core/plugins/backend-leader-door.js'

const FACTS = () => path.join(WALNUT_HOME, 'local', 'leader-switch', 'machine-facts-sw-1.json')

async function writeConfig(on: boolean): Promise<void> {
  await fs.mkdir(path.dirname(CONFIG_FILE), { recursive: true })
  await fs.writeFile(CONFIG_FILE, [
    'version: 1',
    'user:',
    '  name: Tester',
    ...(on ? ['experimental:', '  plugin_backend_on_host: true'] : []),
    'plugin_jobs:',
    '  jira:',
    '    run_on: oldmac',
    '',
  ].join('\n'))
}

const routeMounted = async () => (await answerBackendLeader({ hostKey: 'oldmac', machineId: 'm-old' }, 'POST', '/plugin-backend/write', async () => ({}))).status !== 404

let stop: (() => void) | null = null
afterEach(async () => {
  stop?.(); stop = null
  setPluginBackendAnswers(null)
  await fs.rm(FACTS(), { force: true })
})

describe('the runner only while the experiment is on', () => {
  it('off: no route, no answer, nothing held; on: it starts; off again: it gives back what it held and goes', { timeout: 90_000 }, async () => {
    await fs.mkdir(path.dirname(FACTS()), { recursive: true })
    await fs.writeFile(FACTS(), JSON.stringify({ done: true, oldMachine: 'm-old', oldHost: 'oldmac', at: '2026-11-29T00:00:00Z' }))
    await writeConfig(false)
    const settled: string[] = []
    const logs: string[] = []
    stop = await startLeaderBackendRunner({ settle: async (id) => { settled.push(id) }, log: (_l, m, d) => { logs.push(`${m} ${JSON.stringify(d ?? {})}`) } })
    expect(await routeMounted()).toBe(false)
    expect(pluginBackendElsewhere('jira')).toBeNull()

    await writeConfig(true)
    bus.emit(EventNames.CONFIG_CHANGED, { config: {} }, [], { source: 'test' })
    await vi.waitFor(async () => expect(await routeMounted(), logs.join(' | ')).toBe(true), { timeout: 30_000, interval: 100 })

    await writeConfig(false)
    bus.emit(EventNames.CONFIG_CHANGED, { config: {} }, [], { source: 'test' })
    await vi.waitFor(async () => expect(await routeMounted(), logs.join(' | ')).toBe(false), { timeout: 30_000, interval: 100 })
    expect(pluginBackendElsewhere('jira')).toBeNull()
  })
})

describe('holds before the plugins load', () => {
  it('a plugin placed on the machine that led before is held from the first moment; the experiment off holds nothing', async () => {
    await fs.mkdir(path.dirname(FACTS()), { recursive: true })
    await fs.writeFile(FACTS(), JSON.stringify({ done: true, oldMachine: 'm-old', oldHost: 'oldmac', at: '2026-11-29T00:00:00Z' }))
    await writeConfig(false)
    await holdPlacedBackendsAtBoot()
    expect(pluginBackendElsewhere('jira')).toBeNull()
    await writeConfig(true)
    await holdPlacedBackendsAtBoot()
    expect(pluginBackendElsewhere('jira')).toMatch(/Placed on oldmac, the machine that led before the switch: it waits/)
    expect(pluginBackendElsewhere('calendar')).toBeNull()
  })
})
