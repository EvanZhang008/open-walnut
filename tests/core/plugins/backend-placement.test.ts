/**
 * Where a plugin's backend may run when it is not the leader (experiment plugin_backend_on_host):
 * the leader's placement check and its words, the list a host's spec carries, and the one-runner
 * rule (src/core/plugins/backend-placement.ts, backend-runner.ts). Fake hosts and plugins only.
 */
import { describe, expect, it, vi } from 'vitest'
import {
  backendIdList, backendsPlacedOn, checkBackendPlacement, formerLeaderPlacementWords, leaderRunsBackend, type BackendHostView,
} from '../../../src/core/plugins/backend-placement.js'
import { createLeaderBackendRunner, placedBackends } from '../../../src/core/plugins/backend-runner.js'

const placeable = (id: string) => ['calendar', 'jira', 'mail', 'local'].includes(id)
const on = { experimental: { plugin_backend_on_host: true } }

describe('placement check', () => {
  it('takes the leader itself and the machine that led before, and refuses any other machine at once, copying nothing', () => {
    expect(checkBackendPlacement({ pluginName: 'Calendar', host: '', formerLeader: 'oldmac' })).toEqual({ ok: true, where: 'leader' })
    expect(checkBackendPlacement({ pluginName: 'Calendar', host: '__local__', formerLeader: null })).toEqual({ ok: true, where: 'leader' })
    expect(checkBackendPlacement({ pluginName: 'Calendar', host: 'oldmac', formerLeader: 'oldmac' })).toEqual({ ok: true, where: 'former-leader', host: 'oldmac' })
    const refused = checkBackendPlacement({ pluginName: 'Calendar', host: 'devbox', hostLabel: 'Dev box', formerLeader: 'oldmac' })
    expect(refused).toEqual({
      ok: false,
      why: 'Calendar cannot run on Dev box (devbox): its settings and credentials are not on that machine, and putting them there means copying them, which is your own decision. Nothing was copied.',
    })
    // With no switch behind this leader, no other machine holds the plugin's settings.
    expect(checkBackendPlacement({ pluginName: 'Calendar', host: 'oldmac', formerLeader: null }).ok).toBe(false)
    expect(formerLeaderPlacementWords('Calendar', 'Old Mac')).toBe('Calendar moves to Old Mac once that machine says its handed-over home holds the plugin\'s settings; until then it runs here.')
  })
})

describe('what a host\'s spec names', () => {
  const runOn = { jira: { run_on: 'oldmac' }, calendar: { run_on: 'oldmac' }, acme: { run_on: 'oldmac' }, mail: { run_on: 'devbox' }, local: { run_on: 'oldmac' } }

  it('nothing with the experiment off, for any host but the machine that led before, or with no switch behind', () => {
    expect(backendsPlacedOn('oldmac', { experimentOn: false, formerLeader: 'oldmac', runOn, placeable })).toEqual([])
    expect(backendsPlacedOn('devbox', { experimentOn: true, formerLeader: 'oldmac', runOn, placeable })).toEqual([])
    expect(backendsPlacedOn('oldmac', { experimentOn: true, formerLeader: null, runOn, placeable })).toEqual([])
    expect(backendsPlacedOn('__local__', { experimentOn: true, formerLeader: '__local__', runOn, placeable })).toEqual([])
  })

  it('the built-in plugins placed there, sorted: never `local`, never a plugin the person installed (its choice moves its jobs only)', () => {
    expect(backendsPlacedOn('oldmac', { experimentOn: true, formerLeader: 'oldmac', runOn, placeable })).toEqual(['calendar', 'jira'])
  })

  it('the id list a spec carries is valid ids only, sorted and deduplicated, so the same choice is the same bytes', () => {
    expect(backendIdList(['jira', 'calendar', 'jira', '../x', 7, 'Bad Id'])).toEqual(['calendar', 'jira'])
    expect(backendIdList([])).toEqual([])
  })

  it('placedBackends reads no disk with the experiment off, and maps each placed plugin to its host', () => {
    const formerLeader = vi.fn(() => 'oldmac')
    expect(placedBackends({ plugin_jobs: runOn }, { placeable, formerLeader }).size).toBe(0)
    expect(formerLeader).not.toHaveBeenCalled()
    expect([...placedBackends({ ...on, plugin_jobs: runOn }, { placeable, formerLeader })]).toEqual([['calendar', 'oldmac'], ['jira', 'oldmac']])
  })
})

const live = (extra: Record<string, unknown> = {}): BackendHostView => ({ phase: 'running', program: 'replica', server: { pluginBackends: { jira: { state: 'live' }, ...extra } } })

describe('one runner: the leader runs it until the host reports it live there', () => {
  it('keeps it while the report is not there yet, not fresh, from a fallback or a plain host server, or says not loaded', () => {
    expect(leaderRunsBackend('jira', null, live()).runs).toBe(true)
    expect(leaderRunsBackend('jira', 'oldmac', undefined).runs).toBe(true)
    expect(leaderRunsBackend('jira', 'oldmac', { phase: 'starting', program: 'replica', server: null }).runs).toBe(true)
    expect(leaderRunsBackend('jira', 'oldmac', { ...live(), phase: 'waiting-for-host' }).runs).toBe(true)
    expect(leaderRunsBackend('jira', 'oldmac', { ...live(), program: 'fallback' })).toEqual({ runs: true, why: 'oldmac runs its fallback program' })
    expect(leaderRunsBackend('jira', 'oldmac', { ...live(), program: 'host-server' }).runs).toBe(true)
    // An older host build reports no plugin backends at all.
    expect(leaderRunsBackend('jira', 'oldmac', { phase: 'running', program: 'replica', server: {} }).runs).toBe(true)
    const notLoaded = leaderRunsBackend('jira', 'oldmac', { phase: 'running', program: 'replica', server: { pluginBackends: { jira: { state: 'not-loaded', why: 'no settings for it in the handed-over home' } } } })
    expect(notLoaded).toEqual({ runs: true, why: 'oldmac does not run it: no settings for it in the handed-over home' })
  })

  it('skips it only while that host\'s fresh replica report says it is live', () => {
    expect(leaderRunsBackend('jira', 'oldmac', live())).toEqual({ runs: false, why: 'Its backend runs on oldmac, the machine that led before the switch.' })
    expect(leaderRunsBackend('calendar', 'oldmac', live()).runs).toBe(true)
  })

  it('holds it here once the report says live, and runs it here again as soon as the report goes', async () => {
    let view: BackendHostView | undefined
    let placed = new Map([['jira', 'oldmac']])
    const settled: Array<[string, string | null]> = []
    const runner = createLeaderBackendRunner({
      placed: async () => placed,
      view: () => view,
      // What the loader asks while it settles: the runner's answer is already the new one.
      settle: async (id) => { settled.push([id, runner.elsewhere(id)]) },
      log: () => {},
    })
    await runner.look()
    expect(settled).toEqual([])
    expect(runner.elsewhere('jira')).toBeNull()
    view = live()
    await runner.look()
    expect(settled).toEqual([['jira', 'Its backend runs on oldmac, the machine that led before the switch.']])
    // Nothing changed: nothing is settled again.
    await runner.look()
    expect(settled).toHaveLength(1)
    // The host's report goes stale: back here at once.
    view = { phase: 'starting', program: 'replica', server: null }
    await runner.look()
    expect(settled.at(-1)).toEqual(['jira', null])
    // Live again, then the person moves it back (or turns the experiment off): back here too.
    view = live()
    await runner.look()
    expect(runner.elsewhere('jira')).not.toBeNull()
    placed = new Map()
    await runner.look()
    expect(runner.elsewhere('jira')).toBeNull()
    expect(settled.map(([, why]) => why === null)).toEqual([false, true, false, true])
  })

  it('its tools are forwarded after it is held and dropped before it runs here again; a credential it wrote there is remembered while it stays placed', async () => {
    let view: BackendHostView | undefined = live()
    let placed = new Map([['jira', 'oldmac']])
    const steps: string[] = []
    const runner = createLeaderBackendRunner({
      placed: async () => placed,
      view: () => view,
      settle: async (id) => { steps.push(`settle ${id} ${runner.elsewhere(id) ? 'held' : 'here'}`) },
      held: async (id, host) => { steps.push(`forward ${id} to ${host}`) },
      released: async (id) => { steps.push(`drop ${id}`) },
      log: () => {},
    })
    await runner.look()
    expect(runner.wroteSecretOn('jira')).toBeNull()
    view = { phase: 'running', program: 'replica', server: { pluginBackends: { jira: { state: 'live', wroteSecret: true } } } }
    await runner.look()
    expect(runner.wroteSecretOn('jira')).toBe('oldmac')
    expect(runner.heldOn('jira')).toBe('oldmac')
    // The host goes away: it runs here again, and the write stays remembered.
    view = undefined
    await runner.look()
    expect(steps).toEqual(['settle jira held', 'forward jira to oldmac', 'drop jira', 'settle jira here'])
    expect(runner.wroteSecretOn('jira')).toBe('oldmac')
    // No longer placed there: forgotten.
    placed = new Map()
    await runner.look()
    expect(runner.wroteSecretOn('jira')).toBeNull()
  })

  it('a move that fails leaves the plugin where it ran, and the next look tries again', async () => {
    let fail = true
    const runner = createLeaderBackendRunner({
      placed: async () => new Map([['jira', 'oldmac']]),
      view: () => live(),
      settle: async () => { if (fail) throw new Error('still stopping') },
      log: () => {},
    })
    await runner.look()
    expect(runner.elsewhere('jira')).toBeNull()
    fail = false
    await runner.look()
    expect(runner.elsewhere('jira')).not.toBeNull()
  })
})
