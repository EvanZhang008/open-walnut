/**
 * getConfig keeps the config merged with its hosts and hands each caller a copy whose large sections
 * are copied when first read (src/core/config-file-io.ts copyConfigDoc). With 186 machines in the
 * config each of many calls copied and walked every one of them, and a wave of calls held the event
 * loop 1.6 s (2026-12-31). A caller must see no difference: what it gets is its own to change.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import yaml from 'js-yaml'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-config-copy'))

// A machine with no ssh config: each scan answers a new empty map (ssh-config-scanner.ts scanNow).
vi.mock('../../src/lib/real-ssh-guard.js', async (original) => ({ ...await original<object>(), realSshReachAllowed: () => true }))
vi.mock('../../src/core/ssh-config-scanner.js', async (original) => ({ ...await original<object>(), scanSshConfig: async () => new Map() }))

import { CONFIG_FILE, WALNUT_HOME } from '../../src/constants.js'
import { _configMergesForTesting, getConfig, updateConfig } from '../../src/core/config-manager.js'
import { cloneYamlData, copyConfigDoc, copyPlanOf } from '../../src/core/config-file-io.js'
import { CLOUD_BOX_HOST_ALIAS, setCloudBoxState } from '../../src/core/hosts/cloud-box-host.js'

const HOSTS = 200
const hosts = () => Object.fromEntries(Array.from({ length: HOSTS }, (_, i) => [`machine-${i}`, { hostname: `10.0.0.${i}`, enabled: true, server: { port: 7000 + i } }]))
type Loose = Record<string, any>
const read = async (): Promise<Loose> => await getConfig() as unknown as Loose

beforeEach(async () => {
  setCloudBoxState(null)
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  await fs.mkdir(path.dirname(CONFIG_FILE), { recursive: true })
  await fs.writeFile(CONFIG_FILE, yaml.dump({ version: 1, user: { name: 'Ada' }, hosts: hosts(), ordering: { projects: ['garden'] } }))
})
afterAll(async () => { setCloudBoxState(null); await fs.rm(WALNUT_HOME, { recursive: true, force: true }) })

/** The keys of `doc` whose value is still to be copied. */
const late = (doc: object) => Object.entries(Object.getOwnPropertyDescriptors(doc)).filter(([, d]) => d.get).map(([k]) => k)

describe('a config read by many callers', () => {
  it('is merged with its hosts once per change, not once per caller', async () => {
    await read()
    const before = _configMergesForTesting()
    for (let i = 0; i < 40; i++) expect((await read()).user.name).toBe('Ada')
    expect(_configMergesForTesting()).toBe(before)
    await updateConfig({ user: { name: 'Bo' } } as never)
    expect((await read()).user.name).toBe('Bo')
    expect(_configMergesForTesting()).toBe(before + 1)
    // The companion's row is in the merge: its state moving makes the merge again.
    setCloudBoxState({ domain: 'cloud.example.test', secure: true, capability: 'ready', checkedAt: 1 })
    expect((await read()).hosts[CLOUD_BOX_HOST_ALIAS].hostname).toBe('cloud.example.test')
    setCloudBoxState(null)
    expect((await read()).hosts[CLOUD_BOX_HOST_ALIAS]).toBeUndefined()
  })

  it('callers that only read share one frozen config, made again when the file changes', async () => {
    const view = async (): Promise<Loose> => await getConfig({ view: true }) as unknown as Loose
    const first = await view()
    expect(await view()).toBe(first)
    expect(first).toEqual(await read())
    expect(Object.keys(first.hosts)).toHaveLength(HOSTS)
    expect(() => { first.hosts['machine-0'].hostname = 'elsewhere' }).toThrow(TypeError)
    expect(() => { first.user = {} }).toThrow(TypeError)
    // A copy made after it is still its caller's own.
    const own = await read()
    own.hosts['machine-0'].hostname = 'elsewhere'
    expect((await view()).hosts['machine-0'].hostname).toBe('10.0.0.0')
    await updateConfig({ user: { name: 'Bo' } } as never)
    expect((await view()).user.name).toBe('Bo')
    expect(first.user.name).toBe('Ada')
  })

  it('a caller of one setting copies no host', async () => {
    const config = await read()
    expect(config.user.name).toBe('Ada')
    expect(late(config)).toContain('hosts')
    expect(Object.keys(config.hosts)).toHaveLength(HOSTS)
    expect(late(config)).not.toContain('hosts')
  })

  it('what a caller changes, no other caller sees', async () => {
    const mine = await read()
    mine.hosts['machine-1'].server.port = 1
    delete mine.hosts['machine-2']
    mine.user.name = 'edited'
    mine.ordering.projects.push('pond')
    const next = await read()
    expect(next.hosts['machine-1'].server.port).toBe(7001)
    expect(next.hosts['machine-2']).toBeDefined()
    expect(next.user.name).toBe('Ada')
    expect(next.ordering.projects).toEqual(['garden'])
    // Read twice, a section is the same object: an edit made through one read shows in the next.
    expect(mine.hosts).toBe(mine.hosts)
    expect(mine.hosts['machine-1'].server.port).toBe(1)
  })
})

describe('a copy made when read', () => {
  const doc = { a: 1, big: hosts(), list: [1, { b: 2 }], none: null }

  it('reads, spreads, serializes and clones as the copy made at once', () => {
    const copy = () => copyConfigDoc(doc, copyPlanOf(doc))
    expect(late(copy())).toEqual(['big'])
    expect(Object.keys(copy())).toEqual(Object.keys(doc))
    expect(copy()).toEqual(doc)
    expect(JSON.stringify(copy())).toBe(JSON.stringify(doc))
    expect(structuredClone(copy())).toEqual(doc)
    const spread = { ...copy() }
    expect(late(spread)).toEqual([])
    expect(spread.big).not.toBe(doc.big)
  })

  it('a large section can be replaced or deleted before it is read', () => {
    const replaced = copyConfigDoc(doc, copyPlanOf(doc)) as Loose
    replaced.big = { only: 1 }
    expect(replaced.big).toEqual({ only: 1 })
    expect(Object.keys(replaced)).toEqual(Object.keys(doc))
    const deleted = copyConfigDoc(doc, copyPlanOf(doc)) as Loose
    delete deleted.big
    expect('big' in deleted).toBe(false)
    expect(Object.keys(doc.big)).toHaveLength(HOSTS)
  })

  it('a frozen copy still reads its large sections', () => {
    const frozen = Object.freeze(copyConfigDoc(doc, copyPlanOf(doc)))
    expect(frozen.big).toEqual(doc.big)
    expect(frozen.big).toBe(frozen.big)
    expect(frozen.big).not.toBe(doc.big)
  })

  it('a mapping that shares an object keeps it shared, so it is copied at once', () => {
    const one = hosts()
    const shared = { a: one, b: one }
    const copy = copyConfigDoc(shared, copyPlanOf(shared))
    expect(copy.a).toBe(copy.b)
    expect(copy.a).not.toBe(one)
    expect(copy).toEqual(cloneYamlData(shared))
  })
})
