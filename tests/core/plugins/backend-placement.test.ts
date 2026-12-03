/**
 * Where a plugin's backend may run when it is not the leader (experiment plugin_backend_on_host):
 * the leader's placement check and its words, the list a host's spec carries, and the one-runner
 * rule (src/core/plugins/backend-placement.ts, backend-runner.ts). Fake hosts and plugins only.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, describe, expect, it, vi } from 'vitest'
import {
  BACKEND_BOOT_GRACE_MS, BACKEND_REPORT_FRESH_MS, backendIdList, backendPlaceOf, backendsOwnPlacedOn, backendsPlacedOn, checkBackendPlacement, placementModeOn, placementReceipt, placedNowOf, signedInHereWords, leaderRunsBackend, type BackendHostView,
} from '../../../src/core/plugins/backend-placement.js'
import { hostMisfit } from '../../../src/core/plugins/backend-fit.js'
import { createLeaderBackendRunner } from '../../../src/core/plugins/backend-runner.js'
import { declaredPlainSettings, placedBackends, pluginBackendSettingsFor } from '../../../src/core/plugins/backend-places.js'
import { OWN_ROW_LEADER_SWITCH, asMachine } from '../../helpers/own-row-machine.js'
import { backendRecordFile, backendRecordOf, noteBackendSignedInHere, _forgetBackendRecordForTesting } from '../../../src/core/plugins/backend-record.js'

/** Each runner keeps its durable record in a home of its own. */
const homes: string[] = []
const freshHome = () => { const h = fs.mkdtempSync(path.join(os.tmpdir(), 'backend-record-')); homes.push(h); return h }
afterAll(() => { for (const h of homes) fs.rmSync(h, { recursive: true, force: true }) })

const placeable = (id: string) => ['calendar', 'jira', 'mail', 'local'].includes(id)
const on = { experimental: { plugin_backend_on_host: true } }

/** What a plugin running on the machine that led before says on this leader, its sign-in's rule with it. */
const AWAY_WORDS = 'Its backend runs on oldmac, the machine that led before the switch. Its sign-in renews there as usual; if its sign-in changes there (another account, a new password, or signed out), the new one is only on oldmac, and it then runs only there until you sign it in here again.'

describe('the times follow the host poll, defined once', () => {
  it('a report stands two polls and a half, a boot hold waits three', async () => {
    const { HOST_SERVER_POLL_MS } = await import('../../../src/core/host-server/manager-types.js')
    expect(HOST_SERVER_POLL_MS).toBe(30_000)
    expect(BACKEND_REPORT_FRESH_MS).toBe(2.5 * HOST_SERVER_POLL_MS)
    expect(BACKEND_BOOT_GRACE_MS).toBe(3 * HOST_SERVER_POLL_MS)
  })
})

describe('placement check', () => {
  it('takes the leader itself, the machine that led before and any other machine that can do its work, copying nothing', () => {
    expect(checkBackendPlacement({ pluginName: 'Calendar', host: '', formerLeader: 'oldmac' })).toEqual({ ok: true, where: 'leader' })
    expect(checkBackendPlacement({ pluginName: 'Calendar', host: '__local__', formerLeader: null })).toEqual({ ok: true, where: 'leader' })
    expect(checkBackendPlacement({ pluginName: 'Calendar', host: 'oldmac', formerLeader: 'oldmac' })).toEqual({ ok: true, where: 'former-leader', host: 'oldmac' })
    // Any other machine runs it with its own sign-in (no switch behind this leader is needed).
    expect(checkBackendPlacement({ pluginName: 'Calendar', host: 'devbox', hostLabel: 'Dev box', formerLeader: 'oldmac' })).toEqual({ ok: true, where: 'other-host', host: 'devbox' })
    expect(checkBackendPlacement({ pluginName: 'Calendar', host: 'oldmac', formerLeader: null })).toEqual({ ok: true, where: 'other-host', host: 'oldmac' })
    expect(placementModeOn('devbox', 'oldmac')).toBe('own')
    expect(placementModeOn('oldmac', 'oldmac')).toBe('home')
    expect(placementModeOn('oldmac', null)).toBe('own')
    // A machine without what the plugin needs is refused at once, in a clause about the machine.
    expect(checkBackendPlacement({ pluginName: 'Calendar', host: 'devbox', hostLabel: 'Dev box', formerLeader: 'oldmac', misfit: hostMisfit(['macos'], { tags: ['linux'], unknown: [] }) })).toEqual({
      ok: false, why: 'Calendar cannot run on Dev box (devbox), which lacks macOS.',
    })
    expect(hostMisfit(['macos'], { tags: [], unknown: ['system'] })).toBe('has not said yet whether it has macOS')
    expect(hostMisfit(['macos'], null)).toBe('has not said yet whether it has macOS')
    expect(hostMisfit([], { tags: [] })).toBeNull()
    // At placement the person is told, in one short line, where it really stands; the detail is what
    // a sign-in there does (review round 2, N1; review of the Runs on row, 2).
    const sign = 'Its sign-in renews there as usual; if its sign-in changes there (another account, a new password, or signed out), the new one is only on Old Mac, and Calendar then runs only there until you sign it in here again.'
    expect(placementReceipt('Calendar', 'Old Mac', { now: 'away', runsHere: true })).toEqual({ words: 'Saved. Waiting for Old Mac, which is not answering; until then it runs here.', more: sign })
    expect(placementReceipt('Calendar', 'Old Mac', { now: 'away', runsHere: false, automatic: 'none' }).words).toBe('Saved. Calendar waits for Old Mac, which is not answering.')
    expect(placementReceipt('Calendar', 'Old Mac', { now: 'starting', runsHere: false }).words).toBe('Saved. Calendar waits for Old Mac to start it.')
    expect(placementReceipt('Calendar', 'Old Mac', { now: 'running', runsHere: false }).words).toBe('Saved. Calendar runs on Old Mac.')
    // Where it stands not read in time: only that it is saved, never that it works here (review, blocker 3).
    for (const now of ['away', 'starting'] as const) expect(placementReceipt('Calendar', 'Old Mac', { now, runsHere: null }).words).toBe('Saved.')
    expect(placementReceipt('Calendar', 'Old Mac', { now: 'running', runsHere: null }).words).toBe('Saved. Calendar runs on Old Mac.')
    expect(placementReceipt('Calendar', 'Old Mac', { now: 'away', runsHere: null, automatic: 'this-machine' }).words).toBe('Saved as Automatic: this machine lacks what it needs.')
    // A pick of this machine counts as Automatic, and the way to keep it off there is named (A2).
    const mine = placementReceipt('Calendar', 'Old Mac', { now: 'away', runsHere: false, automatic: 'this-machine' })
    expect(mine.words).toBe('Saved as Automatic: this machine lacks what it needs. Calendar waits for Old Mac, which is not answering.')
    expect(mine.more).toBe(`${sign} To keep it off Old Mac, turn Calendar off.`)
    for (const r of [mine, placementReceipt('Calendar', 'Old Mac', { now: 'starting', runsHere: true })]) expect(r.words).not.toMatch(/handed-over home/)
    // Signed in here again: what changes, in one line.
    expect(signedInHereWords('Jira', 'Old Mac').words).toBe('Jira runs here again with this machine\'s own sign-in.')
    expect(signedInHereWords('Calendar', 'Old Mac', { stays: true }).words).toBe('Saved. Calendar still runs on Old Mac: this machine lacks what it needs.')
  })

  it('where a placed plugin stands, from its host\'s report', () => {
    const now = 1_000_000
    expect(placedNowOf(undefined, 'calendar', now)).toBe('away')
    expect(placedNowOf({ phase: 'running', program: 'replica', server: { pluginBackends: { calendar: { state: 'live' } } } }, 'calendar', now)).toBe('running')
    expect(placedNowOf({ phase: 'running', program: 'replica', server: { pluginBackends: {} } }, 'calendar', now)).toBe('starting')
    expect(placedNowOf({ phase: 'running', program: 'daemon', server: { pluginBackends: {} } }, 'calendar', now)).toBe('away')
    expect(placedNowOf({ phase: 'stopped', program: 'replica', server: {} }, 'calendar', now)).toBe('away')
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

  it('any other machine runs what it is picked for with its own sign-in: its own list, none for the leader, nothing with the experiment off', () => {
    expect(backendsOwnPlacedOn('devbox', { experimentOn: true, formerLeader: 'oldmac', runOn, placeable })).toEqual(['mail'])
    // With no switch behind this leader every pick is of this kind, the picked machine of a former leader's pick too.
    expect(backendsOwnPlacedOn('oldmac', { experimentOn: true, formerLeader: null, runOn, placeable })).toEqual(['calendar', 'jira'])
    // The machine that led before keeps its sign-in in its home: its list is the other one.
    expect(backendsOwnPlacedOn('oldmac', { experimentOn: true, formerLeader: 'oldmac', runOn, placeable })).toEqual([])
    expect(backendsOwnPlacedOn('devbox', { experimentOn: false, formerLeader: 'oldmac', runOn, placeable })).toEqual([])
    expect(backendsOwnPlacedOn('__local__', { experimentOn: true, formerLeader: 'oldmac', runOn, placeable })).toEqual([])
    // A plugin that cannot sign in on a machine of its own is left out there (placeableOwn).
    expect(backendsOwnPlacedOn('devbox', { experimentOn: true, formerLeader: 'oldmac', runOn, placeable, placeableOwn: () => false })).toEqual([])
    // A pick of a machine that is no longer one of Walnut's places nothing: the leader runs it again.
    expect(backendsOwnPlacedOn('devbox', { experimentOn: true, formerLeader: 'oldmac', runOn, placeable, knownHost: () => false })).toEqual([])
    expect(placementReceipt('Mail', 'Dev box', { now: 'away', runsHere: true, own: true, together: ['IMAP Mail'] })).toEqual({
      words: 'Saved. Waiting for Dev box, which is not answering; until then it runs here.',
      more: 'Mail uses Dev box\'s own sign-in: nothing is copied there. If it moves back here, it uses this machine\'s own sign-in. It moves with IMAP Mail, which it needs.',
    })
  })

  it('the id list a spec carries is valid ids only, sorted and deduplicated, so the same choice is the same bytes', () => {
    expect(backendIdList(['jira', 'calendar', 'jira', '../x', 7, 'Bad Id'])).toEqual(['calendar', 'jira'])
    expect(backendIdList([])).toEqual([])
  })

  it('a plugin turned off on the leader is placed nowhere', () => {
    expect(backendsPlacedOn('oldmac', { experimentOn: true, formerLeader: 'oldmac', runOn, plugins: { jira: { enabled: false } }, placeable })).toEqual(['calendar'])
    expect([...placedBackends({ ...on, plugin_jobs: runOn, plugins: { calendar: { enabled: false } } }, { placeable, formerLeader: () => 'oldmac' }).keys()]).toEqual(['jira', 'mail'])
  })

  it('the settings a spec carries are the leader\'s own, without `enabled` and without a credential key', () => {
    const config = { plugins: { jira: { enabled: true, site: 'acme.example.test', api_token: 'not-sent', nested: { a: 1 } }, calendar: { enabled: true } } }
    const sent = pluginBackendSettingsFor(['jira', 'calendar', 'mail'], config, (id) => (id === 'jira' ? ['api_token'] : []))
    expect(sent).toEqual({ jira: { site: 'acme.example.test', nested: { a: 1 } }, calendar: {}, mail: {} })
    // A key nested in the settings (jira's `auth.token`) is left out by its dot path, its siblings kept.
    const nested = pluginBackendSettingsFor(['jira'], { plugins: { jira: { auth: { type: 'pat', token: 'not-sent' } } } }, () => ['auth.token'])
    expect(nested).toEqual({ jira: { auth: { type: 'pat' } } })
    // A copy: changing what was sent never changes the config.
    ;(sent.jira!.nested as { a: number }).a = 2
    expect(config.plugins.jira.nested.a).toBe(1)
  })

  it('placedBackends reads no disk with the experiment off, and maps each placed plugin to its host', () => {
    const formerLeader = vi.fn(() => 'oldmac')
    expect(placedBackends({ plugin_jobs: runOn }, { placeable, formerLeader }).size).toBe(0)
    expect(formerLeader).not.toHaveBeenCalled()
    expect([...placedBackends({ ...on, plugin_jobs: runOn }, { placeable, formerLeader })]).toEqual([['jira', 'oldmac'], ['calendar', 'oldmac'], ['mail', 'devbox']])
  })

  it('a pick of the leading machine\'s own row places nothing: the backend runs here, on the leader (hosts/this-machine-row.ts)', async () => {
    const hosts = { oldmac: {}, devbox: {}, 'cloud-box': {} }
    const config = { ...on, experimental: { plugin_backend_on_host: true, switchable_leader: true }, leader_switch: OWN_ROW_LEADER_SWITCH, hosts, plugin_jobs: { ...runOn, jira: { run_on: 'cloud-box' } } }
    await asMachine('machine-b', () => {
      expect(placedBackends(config, { placeable, formerLeader: () => 'oldmac' }).get('jira')).toBeUndefined()
      expect(placedBackends(config, { placeable, formerLeader: () => 'oldmac' }).get('mail')).toBe('devbox')
    })
    // On another machine the same pick is a host as before.
    await asMachine('machine-a', () => { expect(placedBackends(config, { placeable, formerLeader: () => 'oldmac' }).get('jira')).toBe('cloud-box') })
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

  // 2026-11-29, the plugin backend rehearsal: a settings change on the leader re-checks the host
  // ('checking'), and the leader ran both placed plugins for a fifth of a second beside the old machine.
  it('a look at the host again (checking, starting) keeps a fresh report standing; a stale one or another phase does not', () => {
    const at = 1_000_000
    const view = { ...live(), lastReportAt: at }
    for (const phase of ['checking', 'starting']) {
      expect(leaderRunsBackend('jira', 'oldmac', { ...view, phase }, at + 30_000).runs).toBe(false)
      expect(leaderRunsBackend('jira', 'oldmac', { ...view, phase }, at + BACKEND_REPORT_FRESH_MS + 1).runs).toBe(true)
      expect(leaderRunsBackend('jira', 'oldmac', { ...live(), phase }, at).runs).toBe(true)
    }
    for (const phase of ['waiting-for-host', 'error', 'off', 'installing', 'unsupported']) expect(leaderRunsBackend('jira', 'oldmac', { ...view, phase }, at + 1).runs).toBe(true)
  })

  it('skips it only while that host\'s fresh replica report says it is live', () => {
    expect(leaderRunsBackend('jira', 'oldmac', live())).toEqual({ runs: false, why: AWAY_WORDS })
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
      home: freshHome(),
    })
    await runner.look()
    expect(settled).toEqual([])
    expect(runner.elsewhere('jira')).toBeNull()
    view = live()
    await runner.look()
    expect(settled).toEqual([['jira', AWAY_WORDS]])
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

  it('its tools are forwarded while that host runs it, again after a new load there, and a failed forward is tried at every look', async () => {
    let view: BackendHostView | undefined = live()
    let failForward = true
    const steps: string[] = []
    const runner = createLeaderBackendRunner({
      placed: async () => new Map([['jira', 'oldmac']]),
      view: () => view,
      settle: async (id) => { steps.push(`settle ${id} ${runner.elsewhere(id) ? 'held' : 'here'}`) },
      held: async (id, host) => { steps.push(`forward ${id} to ${host}`); if (failForward) throw new Error('the host did not answer') },
      released: async (id) => { steps.push(`drop ${id}`) },
      log: () => {},
      home: freshHome(),
    })
    await runner.look()
    expect(steps).toEqual(['settle jira held', 'forward jira to oldmac'])
    // The forward failed: the next look tries again, with nothing settled again.
    failForward = false
    await runner.look()
    expect(steps).toEqual(['settle jira held', 'forward jira to oldmac', 'forward jira to oldmac'])
    await runner.look()
    expect(steps).toHaveLength(3)
    // The host loaded it again (its replica restarted): its tools are read again.
    view = live({ jira: { state: 'live', loadedAt: '2026-11-29T10:00:00.000Z' } })
    await runner.look()
    expect(steps.at(-1)).toBe('forward jira to oldmac')
    expect(steps).toHaveLength(4)
    // The host goes away: the tools go before it runs here.
    view = undefined
    await runner.look()
    expect(steps.slice(4)).toEqual(['drop jira', 'settle jira here'])
  })

  it('once that host reported a credential it wrote there, the leader never runs it itself: host away, a plugin error there, not placed, a restart', async () => {
    const home = freshHome()
    let view: BackendHostView | undefined = live()
    let placed = new Map([['jira', 'oldmac']])
    const settled: Array<string | null> = []
    const make = () => {
      const r = createLeaderBackendRunner({ placed: async () => placed, view: () => view, settle: async (id) => { settled.push(r.elsewhere(id)) }, log: () => {}, home })
      return r
    }
    let runner = make()
    await runner.look()
    expect(backendRecordOf('jira', home)).toMatchObject({ host: 'oldmac' })
    expect(backendRecordOf('jira', home)?.wroteSecretAt).toBeUndefined()
    view = live({ jira: { state: 'live', wroteSecret: true } })
    await runner.look()
    expect(backendRecordOf('jira', home)?.wroteSecretAt).toEqual(expect.any(String))
    const words = /^Its sign-in changed on oldmac while it ran there, and the new one is only on oldmac.*Ask Walnut to sign it in here again.*copying credentials, which is your own decision\.$/
    // The host goes away: still held here, with the words.
    view = undefined
    await runner.look()
    expect(runner.elsewhere('jira')).toMatch(words)
    expect(runner.heldOn('jira')).toBeNull()
    // A plugin error there (not loaded): still held.
    view = { phase: 'running', program: 'replica', server: { pluginBackends: { jira: { state: 'not-loaded', why: 'its backend did not load', wroteSecret: true } } } }
    await runner.look()
    expect(runner.elsewhere('jira')).toMatch(words)
    // Not placed any more (moved back by hand, or the experiment off): still held.
    placed = new Map()
    await runner.look()
    expect(runner.elsewhere('jira')).toMatch(words)
    // This server restarts: the record is read from disk.
    _forgetBackendRecordForTesting()
    runner = make()
    view = undefined
    placed = new Map([['jira', 'oldmac']])
    await runner.look()
    expect(runner.elsewhere('jira')).toMatch(words)
    expect(JSON.parse(fs.readFileSync(backendRecordFile(home), 'utf8')).jira.host).toBe('oldmac')
    // Nothing ever settled it to run here.
    expect(settled.every((why) => why !== null)).toBe(true)
    // The person signs it in here again: it runs here again.
    noteBackendSignedInHere('jira', 'human', home)
    expect(backendRecordOf('jira', home)).toMatchObject({ host: 'oldmac', signedInHereBy: 'human', signedInHereAt: expect.any(String) })
    expect(backendRecordOf('jira', home)?.wroteSecretAt).toBeUndefined()
    await runner.look()
    expect(runner.elsewhere('jira')).toBeNull()
    expect(settled.at(-1)).toBeNull()
  })

  it('a plugin held at boot waits for its host\'s first report: live keeps it there, a report without it or the grace\'s end runs it here', async () => {
    let t = 0
    let view: BackendHostView | undefined
    const settled: Array<string | null> = []
    const runner = createLeaderBackendRunner({
      placed: async () => new Map([['jira', 'oldmac'], ['calendar', 'oldmac']]),
      view: () => view,
      settle: async (id) => { settled.push(`${id} ${runner.elsewhere(id) ? 'held' : 'here'}`) },
      log: () => {},
      bootHeld: new Map([['jira', 'oldmac'], ['calendar', 'oldmac']]),
      bootGraceMs: 1_000,
      now: () => t,
      home: freshHome(),
    })
    expect(runner.elsewhere('jira')).toMatch(/waits for that machine to say whether it runs it there/)
    // No report yet, within the grace: both stay held, nothing settled.
    await runner.look()
    expect(settled).toEqual([])
    // The first report: jira live there (stays held; settled once so its record says why now, not
    // the boot hold's words), calendar not named (runs here).
    view = live()
    await runner.look()
    expect(runner.heldOn('jira')).toBe('oldmac')
    expect(runner.elsewhere('jira')).toBe(AWAY_WORDS)
    expect(settled).toEqual(['jira held', 'calendar here'])
    // Nothing changed: nothing settled again.
    await runner.look()
    expect(settled).toEqual(['jira held', 'calendar here'])
  })

  it('a boot hold whose host never reports runs here once the grace is over', async () => {
    let t = 0
    const settled: string[] = []
    const runner = createLeaderBackendRunner({
      placed: async () => new Map([['jira', 'oldmac']]),
      view: () => undefined,
      settle: async (id) => { settled.push(`${id} ${runner.elsewhere(id) ? 'held' : 'here'}`) },
      log: () => {},
      bootHeld: new Map([['jira', 'oldmac']]),
      bootGraceMs: 1_000,
      now: () => t,
      home: freshHome(),
    })
    await runner.look()
    expect(settled).toEqual([])
    t = 1_001
    await runner.look()
    expect(settled).toEqual(['jira here'])
  })

  it('a move that fails leaves the plugin where it ran, and the next look tries again', async () => {
    let fail = true
    const runner = createLeaderBackendRunner({
      placed: async () => new Map([['jira', 'oldmac']]),
      view: () => live(),
      settle: async () => { if (fail) throw new Error('still stopping') },
      log: () => {},
      home: freshHome(),
    })
    await runner.look()
    expect(runner.elsewhere('jira')).toBeNull()
    fail = false
    await runner.look()
    expect(runner.elsewhere('jira')).not.toBeNull()
  })
})

describe('review 2026-11-30: what an installed plugin is sent, where it may go, and the words', () => {
  const schema = {
    type: 'object',
    properties: {
      site: { type: 'string' },
      api_key: { type: 'string' },
      pass: { type: 'string', format: 'password' },
      nested: { type: 'object', properties: { label: { type: 'string' }, client_secret: { type: 'string' } } },
    },
  } as never

  it('finding 6: an installed plugin is sent only the keys its schema declares and does not mark secret; none without a schema', () => {
    const config = { plugins: { 'acme-relay': { enabled: true, site: 'acme.example.test', api_key: 'not-sent', pass: 'not-sent', undeclared: 'not-sent', nested: { label: 'x', client_secret: 'not-sent' } } } }
    const sent = (installedSchema: (id: string) => never | null | undefined) => pluginBackendSettingsFor(['acme-relay'], config, () => [], installedSchema)
    expect(sent(() => schema)).toEqual({ 'acme-relay': { site: 'acme.example.test', nested: { label: 'x' } } })
    expect(sent(() => null)).toEqual({ 'acme-relay': {} })
    // A built-in plugin (no installed schema) keeps its own credential-key rule.
    expect(pluginBackendSettingsFor(['jira'], { plugins: { jira: { site: 's', api_token: 'not-sent' } } }, () => ['api_token'], () => undefined)).toEqual({ jira: { site: 's' } })
    expect(declaredPlainSettings({ api_key: 'a', site: 'b' }, schema)).toEqual({ site: 'b' })
    // What was sent is a copy of plain values: nothing secret is anywhere in it.
    expect(JSON.stringify(sent(() => schema))).not.toContain('not-sent')
  })

  // Review round 3, N3: only declared scalar leaves go; a free-form object or a list may hold a secret under any name.
  it('N3: free-form objects and lists are never sent, however they are declared; declared objects recurse into scalar leaves only', () => {
    const wide = {
      type: 'object',
      properties: {
        site: { type: 'string' },
        retries: { type: 'integer' },
        verbose: { type: 'boolean' },
        headers: { type: 'object', additionalProperties: { type: 'string' } },
        loose: { type: 'object', additionalProperties: true },
        tokens: { type: 'array', items: { type: 'object', properties: { token: { type: 'string' }, name: { type: 'string' } } } },
        labels: { type: 'array', items: { type: 'string' } },
        mixed: { type: 'object', properties: { name: { type: 'string' }, extra: { type: 'object', additionalProperties: true }, deep: { type: 'object', properties: { ok: { type: 'string' }, auth_token: { type: 'string' } } } }, additionalProperties: true },
        untyped: {},
        typedString: { type: 'string' },
      },
    } as never
    const config = { plugins: { 'acme-relay': { enabled: true,
      site: 'acme.example.test', retries: 3, verbose: true,
      headers: { Authorization: 'Bearer not-sent' }, loose: { anything: 'not-sent' },
      tokens: [{ token: 'not-sent', name: 'a' }], labels: ['x'],
      mixed: { name: 'n', extra: { k: 'not-sent' }, deep: { ok: 'o', auth_token: 'not-sent' }, undeclared: 'not-sent' },
      untyped: 'not-sent', typedString: { nested: 'not-sent' } } } }
    const sent = pluginBackendSettingsFor(['acme-relay'], config, () => [], () => wide)
    expect(sent).toEqual({ 'acme-relay': { site: 'acme.example.test', retries: 3, verbose: true, mixed: { name: 'n', deep: { ok: 'o' } } } })
    expect(JSON.stringify(sent)).not.toContain('not-sent')
    expect(declaredPlainSettings({ headers: { Authorization: 'x' }, site: 's' }, wide)).toEqual({ site: 's' })
    expect(declaredPlainSettings({ tokens: [{ token: 'x' }] }, wide)).toEqual({})
  })

  it('finding 8: an installed plugin is not placed on a machine that kept a handed-over home, newest or older', () => {
    const base = { experimentOn: true, formerLeader: 'newest', runOn: 'older', placeable: true, placeableOwn: true }
    expect(backendPlaceOf('acme-relay', base)).toMatchObject({ host: 'older', mode: 'own' })
    expect(backendPlaceOf('acme-relay', { ...base, ownRefused: (h: string) => ['newest', 'older'].includes(h) }).host).toBeNull()
    expect(backendPlaceOf('acme-relay', { ...base, runOn: 'never-led', ownRefused: (h: string) => ['newest', 'older'].includes(h) })).toMatchObject({ host: 'never-led', mode: 'own' })
    const runOn = { 'acme-relay': { run_on: 'older' } }
    const o = { experimentOn: true, formerLeader: 'newest', runOn, placeable: () => false, placeableOwn: () => true }
    expect(backendsOwnPlacedOn('older', o)).toEqual(['acme-relay'])
    expect(backendsOwnPlacedOn('older', { ...o, ownRefusedOn: (_id: string, h: string) => h === 'older' })).toEqual([])
  })

  it('finding 10: an installed plugin never "runs here until then": it stops here first, then starts there', () => {
    const r = placementReceipt('Acme Relay', 'Dev box', { now: 'away', runsHere: true, own: true, strict: true })
    expect(r.words).toBe('Saved. Acme Relay stops here first, then starts on Dev box once it answers.')
    expect(JSON.stringify(r)).not.toContain('until then')
    expect(placementReceipt('Acme Relay', 'Dev box', { now: 'starting', runsHere: true, own: true, strict: true }).words).toBe('Saved. Acme Relay stops here first, then starts on Dev box.')
  })

  it('finding 11: a machine that never led is told its own sign-in, never "the machine that led before the switch"', () => {
    const own = leaderRunsBackend('acme-relay', 'dev-box', { phase: 'running', program: 'replica', lastReportAt: Date.now(), server: { pluginBackends: { 'acme-relay': { state: 'live', own: true } } } } as BackendHostView)
    expect(own.runs).toBe(false)
    expect(own.why).toBe("Its backend runs on dev-box, with that machine's own sign-in.")
    const home = leaderRunsBackend('acme-relay', 'oldmac', { phase: 'running', program: 'replica', lastReportAt: Date.now(), server: { pluginBackends: { 'acme-relay': { state: 'live' } } } } as BackendHostView)
    expect(home.why).toContain('the machine that led before the switch')
    // The short line says where it stands only; the sign-in step is in Details, and only once it runs there.
    expect(placementReceipt('Mail', 'Dev box', { now: 'away', runsHere: true, own: true, signIn: 'In Walnut, open Mail and choose Add account. Walnut saves the sign-in only on Dev box' }).more).not.toContain('open Mail and choose Add account')
    const running = placementReceipt('Mail', 'Dev box', { now: 'running', runsHere: false, own: true, signIn: 'In Walnut, open Mail and choose Add account. Walnut saves the sign-in only on Dev box' })
    expect(running.words).toBe('Saved. Mail runs on Dev box.')
    expect(running.more).toContain('Mail uses Dev box\'s own sign-in: nothing is copied there.')
    expect(running.more).toContain('In Walnut, open Mail and choose Add account. Walnut saves the sign-in only on Dev box.')
    expect(JSON.stringify(running)).not.toMatch(/Sign in on|starts empty/)
  })

  // Sol round 2: the receipt of a retry, the limits and the handover live in Details, not in the short line.
  it('a retry from the fallback state says it is trying that machine again, never "Saved"', () => {
    const r = placementReceipt('Acme Relay', 'Home Mac', { now: 'starting', runsHere: true, strict: true, again: true })
    expect(r.words.startsWith('Trying Home Mac again.')).toBe(true)
    expect(r.words).not.toContain('Saved')
  })

  it('what the leader stops reading is in Details for Mail, and the handover sentence only for a plugin whose sends nothing counts', () => {
    const mail = placementReceipt('Mail', 'Dev box', { now: 'running', runsHere: false, own: true, limits: 'Mail accounts, drafts, rules and unsubscribe records stay on the machine that runs it, and a machine it moves to starts empty' })
    expect(mail.more).toContain('Mail accounts, drafts, rules and unsubscribe records stay on the machine that runs it, and a machine it moves to starts empty.')
    expect(mail.words).not.toContain('unsubscribe')
    expect(mail.more).not.toContain('before it starts on')
    const acme = placementReceipt('Acme Relay', 'Dev box', { now: 'running', runsHere: false, own: true, strict: true })
    expect(acme.more).toContain('Acme Relay stops where it runs now before it starts on Dev box, so it never runs on two machines at once. Set any password or key it needs on Dev box: none is sent there.')
    expect(acme.words).not.toContain('never runs on two')
  })
})
