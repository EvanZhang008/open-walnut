/**
 * Automatic placement of a plugin's backend (experiment plugin_backend_on_host, design 1b): with no
 * "Runs on" pick, a built-in plugin that belongs on the machine that led before by what it needs
 * (plugin-placement.ts placePlugin, rule 4: Calendar needs macOS, the leader is a Linux box) is placed
 * there through the same rule a pick of it takes (backend-placement.ts backendPlaceOf), so the same
 * hold-until-live, op ids and refusals follow. Never any other machine; a plugin that needs nothing
 * of its machine stays on the leader; the experiment off moves nothing. Fake hosts and plugins only.
 */
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('backend-automatic-test'))

import { CONFIG_FILE, WALNUT_HOME } from '../../../src/constants.js'
import { backendPlaceOf, backendsPlacedOn } from '../../../src/core/plugins/backend-placement.js'
import { automaticBackendHosts, ownCapabilityWords, readPlacedBackends, whereBackendRuns, type AutomaticDeps } from '../../../src/core/plugins/backend-places.js'
import { setPluginBackendAnswers } from '../../../src/core/plugins/backend-elsewhere.js'

const on = { experimental: { plugin_backend_on_host: true } }
const placeable = (id: string) => ['calendar', 'jira'].includes(id)
const MAC = { tags: ['macos', 'local'], os: 'macos' }
const LINUX = { tags: ['linux', 'cloud', 'always-on'], os: 'linux' }

/**
 * Calendar needs macOS; jira needs nothing of its machine (so the manifest list never names it). The
 * leader's system is its `__local__` entry's (a leader with none: the process's), as the process would say.
 */
function deps(machines: Record<string, { tags: string[]; os: string } | null>, needs = [{ id: 'calendar', requires: ['macos'] }]): AutomaticDeps & { read: ReturnType<typeof vi.fn> } {
  const read = vi.fn(async (host: string) => machines[host] ?? null)
  const system = machines.__local__?.os
  return { needs: async () => needs, capabilities: read, read, ...(system ? { system } : {}) }
}

describe('Automatic places a plugin on the machine that led before when it belongs there', () => {
  it('Calendar, with no pick, on a Linux leader whose machine before was a Mac: placed there, as a pick of it would be', async () => {
    const d = deps({ __local__: LINUX, 'home-mac': MAC })
    expect([...await automaticBackendHosts(on, 'home-mac', d)]).toEqual([['calendar', 'home-mac']])
    expect([...await readPlacedBackends(on, { placeable, formerLeader: () => 'home-mac', deps: d })]).toEqual([['calendar', 'home-mac']])
    // The one rule, as the UI reads it too: the same host, marked automatic; a pick of it is no automatic.
    expect(backendPlaceOf('calendar', { experimentOn: true, formerLeader: 'home-mac', runOn: undefined, placeable: true, automatic: 'home-mac' })).toEqual({ host: 'home-mac', automatic: true, mode: 'home' })
    expect(backendPlaceOf('calendar', { experimentOn: true, formerLeader: 'home-mac', runOn: '__local__', placeable: true, automatic: 'home-mac' })).toEqual({ host: 'home-mac', automatic: true, mode: 'home' })
    expect(backendPlaceOf('calendar', { experimentOn: true, formerLeader: 'home-mac', runOn: 'home-mac', placeable: true, automatic: null })).toEqual({ host: 'home-mac', automatic: false, mode: 'home' })
    // The host's spec names it with the picked ones, sorted.
    expect(backendsPlacedOn('home-mac', { experimentOn: true, formerLeader: 'home-mac', runOn: { jira: { run_on: 'home-mac' } }, placeable, automatic: new Map([['calendar', 'home-mac']]) })).toEqual(['calendar', 'jira'])
  })

  it('a leader whose machine never reported its system reads it from the process (this test runs on one)', async () => {
    const d = deps({ __local__: null, 'home-mac': MAC })
    const placed = await automaticBackendHosts(on, 'home-mac', d)
    expect(placed.get('calendar') ?? null).toBe(process.platform === 'darwin' ? null : 'home-mac')
  })

  // Review of the Automatic commit, A3: this machine's system is the process's, never a stored fact's.
  it('this machine\'s stored facts naming another system (a profile carried over from the Mac) never make it that system', async () => {
    expect(ownCapabilityWords({ tags: ['macos', 'ios', 'local', 'browser'], unknown: ['system', 'mcp'] }, 'linux')).toEqual({ tags: ['local', 'browser', 'linux'], unknown: ['mcp'] })
    expect(ownCapabilityWords({ tags: ['linux', 'cloud', 'ios'] }, 'macos')).toEqual({ tags: ['cloud', 'ios', 'macos'] })
    expect(ownCapabilityWords(null, 'linux')).toEqual({ tags: ['linux'] })
    // A Linux leader whose `__local__` facts say macOS: Calendar still goes to the Mac that led before.
    expect([...await automaticBackendHosts(on, 'home-mac', { ...deps({ __local__: MAC, 'home-mac': MAC }), system: 'linux' })]).toEqual([['calendar', 'home-mac']])
    // A Mac leader whose facts say Linux: it has macOS, Calendar stays.
    expect((await automaticBackendHosts(on, 'home-mac', { ...deps({ __local__: LINUX, 'home-mac': MAC }), system: 'macos' })).size).toBe(0)
    // With no system named, the process's own.
    const { system: _named, ...asProcess } = deps({ __local__: MAC, 'home-mac': MAC })
    expect((await automaticBackendHosts(on, 'home-mac', asProcess)).get('calendar') ?? null).toBe(process.platform === 'darwin' ? null : 'home-mac')
  })

  it('still the rules of a placement: a plugin turned off, one that may not be placed, or `local` is placed nowhere', () => {
    const base = { experimentOn: true, formerLeader: 'home-mac', runOn: undefined, automatic: 'home-mac' }
    expect(backendPlaceOf('calendar', { ...base, placeable: true, enabled: false })).toEqual({ host: null, automatic: false })
    expect(backendPlaceOf('mail', { ...base, placeable: false })).toEqual({ host: null, automatic: false })
    expect(backendPlaceOf('local', { ...base, placeable: true })).toEqual({ host: null, automatic: false })
  })
})

describe('Automatic never places on any other machine', () => {
  it('a Mac that is not the machine that led before is never chosen by itself; only a pick of it places the plugin there, with its own sign-in', async () => {
    // The machine before is a Linux box too: Calendar fits only the other Mac, which no one picked.
    const d = deps({ __local__: LINUX, 'old-linux': LINUX, 'other-mac': MAC })
    expect((await automaticBackendHosts(on, 'old-linux', d)).size).toBe(0)
    expect(d.read.mock.calls.map(([h]) => h).sort()).toEqual(['__local__', 'old-linux'])
    // Even an answer naming another machine is not taken, nor a pick of one.
    expect(backendPlaceOf('calendar', { experimentOn: true, formerLeader: 'old-linux', runOn: undefined, placeable: true, automatic: 'other-mac' })).toEqual({ host: null, automatic: false })
    expect(backendPlaceOf('calendar', { experimentOn: true, formerLeader: 'home-mac', runOn: 'other-mac', placeable: true, automatic: 'home-mac' })).toEqual({ host: 'other-mac', automatic: false, mode: 'own' })
    expect(backendsPlacedOn('other-mac', { experimentOn: true, formerLeader: 'home-mac', runOn: undefined, placeable, automatic: new Map([['calendar', 'home-mac']]) })).toEqual([])
    // The machine before has not reported its system yet: not a yes.
    expect((await automaticBackendHosts(on, 'home-mac', deps({ __local__: LINUX, 'home-mac': null }))).size).toBe(0)
  })
})

describe('a plugin with no macOS need stays on the leader', () => {
  it('a plugin that needs nothing of its machine, or a leader that has what it needs, keeps it here', async () => {
    const nothing = deps({ __local__: LINUX, 'home-mac': MAC }, [{ id: 'jira', requires: [] }])
    expect((await automaticBackendHosts(on, 'home-mac', nothing)).size).toBe(0)
    expect((await readPlacedBackends(on, { placeable, formerLeader: () => 'home-mac', deps: nothing })).size).toBe(0)
    // A Mac leader after a switch from another Mac: Calendar runs here, where it fits.
    expect((await automaticBackendHosts(on, 'home-mac', deps({ __local__: MAC, 'home-mac': MAC }))).size).toBe(0)
  })
})

describe('the experiment off moves nothing', () => {
  it('no plugin is placed, picked or not, and nothing is read', async () => {
    const d = deps({ __local__: LINUX, 'home-mac': MAC })
    const needs = vi.fn(d.needs!)
    const off = { plugin_jobs: { jira: { run_on: 'home-mac' } } }
    expect((await automaticBackendHosts(off, 'home-mac', { ...d, needs })).size).toBe(0)
    expect((await readPlacedBackends(off, { placeable, formerLeader: () => 'home-mac', deps: { ...d, needs } })).size).toBe(0)
    expect(needs).not.toHaveBeenCalled()
    expect(d.read).not.toHaveBeenCalled()
    expect(backendPlaceOf('calendar', { experimentOn: false, formerLeader: 'home-mac', runOn: undefined, placeable: true, automatic: 'home-mac' })).toEqual({ host: null, automatic: false })
  })
})

// The one read a page or an agent uses for where the backend really runs (whereBackendRuns): the same
// rule as the runner's, and the machine only once it runs it there (the runner holds it here).
describe('where the backend really runs', () => {
  const FACTS = () => path.join(WALNUT_HOME, 'local', 'leader-switch', 'machine-facts-sw-1.json')
  afterEach(() => { setPluginBackendAnswers(null); fs.rmSync(WALNUT_HOME, { recursive: true, force: true }) })
  const write = (experiment: boolean) => {
    fs.mkdirSync(path.dirname(FACTS()), { recursive: true })
    fs.writeFileSync(FACTS(), JSON.stringify({ done: true, oldMachine: 'm-home', oldHost: 'home-mac', at: '2026-11-29T00:00:00Z' }))
    fs.writeFileSync(CONFIG_FILE, ['version: 1', 'user:', '  name: Tester', ...(experiment ? ['experimental:', '  plugin_backend_on_host: true'] : []), 'hosts:', '  home-mac:', '    hostname: home-mac.example.test', ''].join('\n'))
  }

  it('Automatic: placed on the machine before, run here until that machine runs it, then there; the experiment off: here', async () => {
    const d = { ...deps({ __local__: LINUX, 'home-mac': MAC }), placeable }
    write(true)
    expect(await whereBackendRuns('calendar', d)).toEqual({ pluginId: 'calendar', placedOn: 'home-mac', automatic: true, runsOn: '__local__' })
    setPluginBackendAnswers({ elsewhere: (id) => (id === 'calendar' ? 'Its backend runs on home-mac.' : null), heldOn: (id) => (id === 'calendar' ? 'home-mac' : null) })
    expect(await whereBackendRuns('calendar', d)).toEqual({ pluginId: 'calendar', placedOn: 'home-mac', automatic: true, runsOn: 'home-mac' })
    expect(await whereBackendRuns('jira', d)).toEqual({ pluginId: 'jira', placedOn: null, automatic: false, runsOn: '__local__' })
    write(false)
    expect(await whereBackendRuns('calendar', d)).toEqual({ pluginId: 'calendar', placedOn: null, automatic: false, runsOn: '__local__' })
  })
})
