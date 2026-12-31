/**
 * A pod that opens, sleeps or goes writes its own row and where it was last seen. The parts that go over
 * every host at a config write do nothing for the other hosts then: with 170 hosts, each of 60 writes a
 * minute was a pass over all of them.
 *
 * Real: config.yaml in a temp Walnut home, getConfig, the event bus, the host-server wiring. The data is invented.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import yaml from 'js-yaml'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-pods-config-change', { CLOUD_MODE: false }))

import { CONFIG_FILE, WALNUT_HOME } from '../../../src/constants.js'
import { bus, EventNames } from '../../../src/core/event-bus.js'
import { getHostServerManager, _resetHostServerManagerForTesting } from '../../../src/core/host-server/index.js'
import { jobsConfigFingerprint } from '../../../src/core/plugin-jobs/index.js'
import { podsAloneChanged, rowsButPods } from '../../../src/core/pods/config-change.js'

const id = (c: string) => c.repeat(64)
const pod = (c: string, enabled = true) => ({ hostname: `pod-${c}.walnut-net.invalid`, transport: 'net', endpoint: id(c), enabled, pod: { backend: 'marina', task: `task-${c}` } })
const config = () => ({
  user: { name: 'Ann' },
  net: { enabled: true, where: { [id('a')]: { self: ['10.0.0.1:4000'] } } as Record<string, unknown> },
  plugins: { acme: { on: true } } as Record<string, unknown>,
  hosts: { shed: { hostname: 'shed.walnut-net.invalid', transport: 'net', endpoint: id('a'), enabled: true }, barn: { hostname: '10.0.0.2' }, 'pod-c': pod('c') } as Record<string, Record<string, unknown>>,
})

describe('podsAloneChanged', () => {
  it('names the pods whose rows changed, came or went, with their sightings', () => {
    const now = config()
    now.hosts['pod-c'] = pod('c', false)
    now.hosts['pod-d'] = pod('d')
    now.net.where[id('d')] = { self: ['10.0.0.9:4000'] }
    expect(podsAloneChanged(config(), now)).toEqual(['pod-c', 'pod-d'])
    expect(podsAloneChanged(now, config())).toEqual(['pod-c', 'pod-d'])
    expect(podsAloneChanged(config(), config())).toEqual([])
  })

  it('names a pod through every write of its join and its removal', () => {
    // In the order the host network writes them: marked as going, its row gone, the mark cleared.
    const marked = { ...config(), net: { ...config().net, removing: [id('c')] } }
    const gone = config()
    delete gone.hosts['pod-c']
    const goneMarked = { ...gone, net: marked.net }
    expect(podsAloneChanged(config(), marked)).toEqual([])
    expect(podsAloneChanged(marked, goneMarked)).toEqual(['pod-c'])
    expect(podsAloneChanged(goneMarked, gone)).toEqual([])
    const joined = { ...gone, net: { ...gone.net, joined: { [id('c')]: { name: 'pod-c' } } } }
    expect(podsAloneChanged(gone, joined)).toEqual([])
    expect(podsAloneChanged(joined, { ...config(), net: joined.net })).toEqual(['pod-c'])
  })

  it('says null when a machine\'s row, its sighting or any other setting changed too', () => {
    const changes: Array<(c: ReturnType<typeof config>) => void> = [
      (c) => { c.hosts.barn.server = { enabled: true } },
      (c) => { delete c.hosts.barn },
      (c) => { c.net.where[id('a')] = { self: ['10.0.0.7:4000'] } },
      (c) => { c.net.enabled = false },
      (c) => { (c.net as Record<string, unknown>).removing = [id('a')] },
      (c) => { (c.net as Record<string, unknown>).joined = { [id('a')]: { name: 'shed' } } },
      (c) => { c.hosts['pod-hub'] = { ...pod('e'), pod: { backend: 'marina', controller: true } } },
      (c) => { c.plugins.acme = { on: false } },
      (c) => { (c as Record<string, unknown>).expose = { enabled: true } },
      (c) => { delete (c as Record<string, unknown>).user },
    ]
    for (const change of changes) {
      const now = config()
      now.hosts['pod-c'] = pod('c', false)
      change(now)
      expect(podsAloneChanged(config(), now), String(change)).toBeNull()
    }
  })

  it('leaves out only the pods\' rows', () => {
    expect(Object.keys(rowsButPods(config().hosts))).toEqual(['shed', 'barn'])
    expect(rowsButPods(undefined)).toEqual({})
  })
})

describe('a config write', () => {
  const write = (c: object) => fs.writeFile(CONFIG_FILE, yaml.dump(c))
  beforeEach(async () => { await fs.mkdir(WALNUT_HOME, { recursive: true }); await write(config()) })
  afterEach(() => { _resetHostServerManagerForTesting() })

  it('of a pod\'s row passes over that pod alone; any other passes over every host', async () => {
    const m = getHostServerManager()!
    const passed: string[] = []
    vi.spyOn(m, 'reconcile').mockImplementation(async (key) => { passed.push(key) })
    const said = async (c: object, want: string[]) => {
      await write(c)
      passed.length = 0
      bus.emit(EventNames.CONFIG_CHANGED, { key: 'hosts' }, ['web-ui'], { source: 'test' })
      await vi.waitFor(() => expect([...passed].sort()).toEqual(want), { timeout: 5_000 })
    }
    await vi.waitFor(() => expect((bus as unknown as { subscribers: Map<string, unknown> }).subscribers.has('host-server-settings')).toBe(true), { timeout: 5_000 })
    const all = ['barn', 'pod-c', 'shed']
    await said(config(), all)
    const now = config()
    now.hosts['pod-c'] = pod('c', false)
    await said(now, ['pod-c'])
    now.hosts.barn.server = { enabled: true }
    await said(now, all)
    delete now.hosts['pod-c']
    await said(now, ['pod-c'])
  })

  it('of a pod\'s row changes nothing a plugin\'s jobs go by; a machine\'s or a plugin\'s does', async () => {
    const before = await jobsConfigFingerprint()
    const now = config()
    now.hosts['pod-d'] = pod('d')
    await write(now)
    expect(await jobsConfigFingerprint()).toBe(before)
    now.hosts.barn.label = 'Barn'
    await write(now)
    const labelled = await jobsConfigFingerprint()
    expect(labelled).not.toBe(before)
    now.plugins.acme = { on: false }
    await write(now)
    expect(await jobsConfigFingerprint()).not.toBe(labelled)
  })
})
